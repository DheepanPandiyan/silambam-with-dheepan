// Offline use of the admin page: records stay readable without internet, and attendance can be
// marked and is sent later. Everything else (students, fees, settings) still needs internet.
//
// - admin-sw.js keeps the page's own files on the phone, so it opens without internet.
// - Firestore keeps its records in the browser (IndexedDB) and sends waiting writes by itself.
// - This file decides when to use the kept records, and remembers unsent classes in
//   localStorage, so the app can say what is waiting and check that each one really arrived.
//
// The Firestore rules still decide on the server whether a late write is accepted.
import {
    initializeFirestore, persistentLocalCache, persistentMultipleTabManager, CACHE_SIZE_UNLIMITED,
    getDocFromServer, getDocFromCache, getDocsFromServer, getDocsFromCache,
    waitForPendingWrites, terminate, clearIndexedDbPersistence
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";

let db = null;
let uid = "";
let weak = false;      // the phone says it has internet, but the database did not answer
let usedSaved = false; // something on the screen came from the phone, not the database
let onChange = () => {};
let storageWorks = true;
const memory = {};     // used instead of localStorage when IndexedDB is not available

export function openDatabase(app) {
    db = initializeFirestore(app, {
        // Unlimited: records must not quietly drop out of the kept copy. They are small.
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager(), cacheSizeBytes: CACHE_SIZE_UNLIMITED })
    });
    return db;
}

// Private windows can refuse IndexedDB. Then nothing may be promised as "saved on this phone".
const checkStorage = () => new Promise((done) => {
    try {
        const open = indexedDB.open("dma-check");
        open.onsuccess = () => { open.result.close(); done(true); };
        open.onerror = () => done(false);
    } catch {
        done(false);
    }
});

export async function startOffline(userId, changed) {
    uid = userId;
    onChange = changed;
    storageWorks = await checkStorage();
}

const problem = (code) => Object.assign(new Error(code), { code });
export const isOffline = () => navigator.onLine === false || weak;
export const showsSaved = () => usedSaved;
export const canKeep = () => storageWorks;

function readStore(name, fallback) {
    if (!storageWorks) return memory[name] ?? fallback;
    try {
        return JSON.parse(localStorage.getItem(`dma-${name}-${uid}`)) ?? fallback;
    } catch {
        return fallback;
    }
}
function writeStore(name, value) {
    memory[name] = value;
    if (!storageWorks) return;
    localStorage.setItem(`dma-${name}-${uid}`, JSON.stringify(value));
}

const within = (promise, ms) => {
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(problem("app/slow")), ms); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};
const noConnection = (error) => error?.code === "unavailable" || error?.code === "app/slow";

function setWeak(value) {
    if (weak === value) return;
    weak = value;
    onChange();
}

// ---------- reading ----------
// Asked without internet, Firestore answers with whatever records it happens to have, even if
// that is only some of them. For fees that would show paid students as unpaid. So the phone's
// copy is used only for a list (key) that was once loaded whole, and only if it is still whole.
async function read(key, fromServer, fromPhone, sizeOf) {
    const kept = readStore("kept", {});
    if (!isOffline()) {
        try {
            const snap = await within(fromServer(), kept[key] ? 8000 : 30000);
            const now = readStore("kept", {});
            now[key] = { at: Date.now(), n: sizeOf(snap) };
            try { writeStore("kept", now); } catch { /* phone storage full: this list is online only */ }
            return snap;
        } catch (error) {
            if (!noConnection(error)) throw error;
            setWeak(true);
        }
    }
    if (!kept[key]) throw problem("app/not-here");
    let snap;
    try {
        snap = await fromPhone();
    } catch {
        throw problem("app/not-here");
    }
    if (sizeOf(snap) < kept[key].n) throw problem("app/not-here");
    usedSaved = true;
    onChange();
    return snap;
}
export const readList = (key, q) => read(key, () => getDocsFromServer(q), () => getDocsFromCache(q), (s) => s.size);
export const readOne = (key, r) => read(key, () => getDocFromServer(r), () => getDocFromCache(r), (s) => (s.exists() ? 1 : 0));

// When the records on the phone were last loaded from the database.
export const keptAt = () => readStore("kept", {}).students?.at || null;

// One class. known: false means nobody can say whether it was already marked on another phone.
export async function readClass(r) {
    if (!isOffline()) {
        try {
            return { snap: await within(getDocFromServer(r), 8000), known: true };
        } catch (error) {
            if (!noConnection(error)) throw error;
            setWeak(true);
        }
    }
    try {
        return { snap: await getDocFromCache(r), known: true };
    } catch {
        return { snap: null, known: false };
    }
}

// ---------- everything except attendance needs internet ----------
export function needInternet() {
    if (isOffline()) throw problem("app/offline");
}

// ---------- attendance waiting to be sent ----------
export const waiting = () => readStore("waiting", {});
export const waitingCount = () => Object.keys(waiting()).length;

// Later marks for the same class win over earlier ones that are still waiting.
function remember(id, entry) {
    const all = waiting();
    const old = all[id];
    if (old) {
        const added = new Set([...old.added.filter((s) => !entry.removed.includes(s)), ...entry.added]);
        const removed = new Set([...old.removed.filter((s) => !entry.added.includes(s)), ...entry.removed]);
        entry = { ...entry, added: [...added], removed: [...removed] };
    }
    all[id] = { ...entry, at: Date.now(), failed: false };
    writeStore("waiting", all);
}
export function forget(id) {
    const all = waiting();
    delete all[id];
    writeStore("waiting", all);
    onChange();
}

// Saves a class. Returns "sent", or "waiting" when it is on the phone only.
export async function saveClass(id, entry, write) {
    remember(id, entry); // first, so a class is never lost if the app closes now
    const stamp = waiting()[id].at;
    const sending = write(entry);
    // Settles whenever the internet is back; if the page is closed by then, sendWaiting checks it.
    const result = sending.then(
        () => { if (waiting()[id]?.at === stamp) forget(id); },
        (error) => { if (waiting()[id]?.at === stamp) forget(id); throw error; }
    );
    if (isOffline()) {
        result.catch(() => markFailed(id, entry));
        onChange();
        return "waiting";
    }
    try {
        await within(result, 6000);
        return "sent";
    } catch (error) {
        if (error?.code !== "app/slow") throw error;
        result.catch(() => markFailed(id, entry));
        setWeak(true);
        onChange();
        return "waiting";
    }
}
function markFailed(id, entry) {
    const all = waiting();
    all[id] = { ...entry, at: Date.now(), failed: true };
    writeStore("waiting", all);
    onChange();
}

const arrived = (e, present) => e.added.every((s) => present.includes(s)) && !e.removed.some((s) => present.includes(s));

// With internet: let Firestore finish sending, then check every waiting class in the database.
// A class that is not there is sent once more; if it is refused, it is shown as failed.
let sendingNow = null;
export function sendWaiting(refOf, write) {
    sendingNow ??= (async () => {
        if (!waitingCount()) return 0;
        await within(waitForPendingWrites(db), 20000);
        let sent = 0;
        for (const [id, entry] of Object.entries(waiting())) {
            if (entry.failed) continue;
            const snap = await within(getDocFromServer(refOf(id)), 8000);
            const there = snap.exists() && arrived(entry, snap.data().present || []);
            if (!there) {
                try {
                    await within(write(entry), 8000);
                } catch (error) {
                    if (noConnection(error)) throw error;
                    markFailed(id, entry);
                    continue;
                }
            }
            if (waiting()[id]?.at === entry.at) forget(id);
            sent++;
        }
        return sent;
    })().finally(() => { sendingNow = null; });
    return sendingNow;
}

// Asks the database one small question. True when the internet really works.
export async function backOnline(r) {
    if (navigator.onLine === false) return false;
    try {
        await within(getDocFromServer(r), 8000);
        usedSaved = false;
        setWeak(false);
        return true;
    } catch (error) {
        if (noConnection(error)) setWeak(true);
        return false;
    }
}

// On sign-out, no student records stay on the phone.
export async function clearPhone() {
    try {
        localStorage.removeItem(`dma-kept-${uid}`);
        localStorage.removeItem(`dma-waiting-${uid}`);
    } catch { /* private window */ }
    await terminate(db);
    await clearIndexedDbPersistence(db);
}
