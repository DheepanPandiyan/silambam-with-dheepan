// Offline use of the admin page: records stay readable without internet, and everything the admin
// changes is kept on the phone and sent later.
//
// - admin-sw.js keeps the page's own files on the phone, so it opens without internet.
// - Firestore keeps its records in the browser (IndexedDB) and sends waiting writes by itself.
// - This file decides when to use the kept records, and remembers unsent classes and
//   changes in localStorage, so the app can say what is waiting and check that each one arrived.
//
// The Firestore rules still decide on the server whether a late write is accepted.
import {
    initializeFirestore, persistentLocalCache, persistentMultipleTabManager, CACHE_SIZE_UNLIMITED,
    getDocFromServer, getDocFromCache, getDocsFromServer, getDocsFromCache,
    runTransaction, serverTimestamp, arrayUnion, arrayRemove, waitForPendingWrites, terminate, clearIndexedDbPersistence
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";

let db = null;
let uid = "";
let weak = false;      // the phone says it has internet, but the database did not answer
let usedSaved = false; // something on the screen came from the phone, not the database
let onChange = () => {};
let refOf = null;      // (collection, id) -> the document
let recordsOf = null;  // (collection, student id) -> query for that student's records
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

export async function startOffline(userId, changed, ref, recordsQuery) {
    uid = userId;
    refOf = ref;
    recordsOf = recordsQuery;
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

// ---------- for the few things that cannot wait ----------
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

const classArrived = (e, present) => e.added.every((s) => present.includes(s)) && !e.removed.some((s) => present.includes(s));

// With internet: let Firestore finish sending, then check every waiting class in the database.
// A class that is not there is sent once more; if it is refused, it is shown as failed.
let sendingNow = null;
export function sendWaiting(write) {
    sendingNow ??= (async () => {
        if (!waitingCount()) return 0;
        await within(waitForPendingWrites(db), 20000);
        let sent = 0;
        for (const [id, entry] of Object.entries(waiting())) {
            if (entry.failed) continue;
            const snap = await within(getDocFromServer(refOf("attendance", id)), 8000);
            const there = snap.exists() && classArrived(entry, snap.data().present || []);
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

// ---------- changes waiting to be sent (everything except attendance) ----------
// A change is never sent blindly. It is kept here with how things were before, and is saved only
// if the database still says so. If another phone changed the same thing meanwhile, nothing is
// overwritten: the admin is asked to check it. Changes are sent in the order they were made.
//   { key, type, studentId, name, label, amount, method, on, parts, tried,
//     state: "waiting" | "changed" | "refused" | "no-student" }
// parts, one per document { op, kind, id, ... }:
//   fee    { slot, before, after }  a fee record as it was and will be (null = not paid)
//   create { after }                a new student
//   patch  { was, set }             only the fields that changed (null = empty)
//   erase  {}                       a discontinued student with all their fee records
//   skip   { going, studentId }     belt function: not going / going again
const sorted = (v) => (v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : Array.isArray(v) ? v.map(sorted) : v ?? null);
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const PAID_FIELDS = ["amount", "due", "method", "paidOn"];
const paidPart = (r) => (r ? Object.fromEntries(PAID_FIELDS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]])) : null);
const sameFee = (a, b) => same(paidPart(a), paidPart(b));

export const changes = () => readStore("changes", []);
const writeChanges = (list) => writeStore("changes", list);
const markChange = (key, change) => writeChanges(changes().map((c) => (c.key === key ? { ...c, ...change } : c)));
const waitingChanges = () => changes().filter((c) => c.state === "waiting");
export function forgetChange(key) {
    writeChanges(changes().filter((c) => c.key !== key));
    onChange();
}
// How many classes and changes can still be sent (not the ones that need the admin first).
export const toSend = () => Object.values(waiting()).filter((e) => !e.failed).length + waitingChanges().length;

const touches = (c) => [c.studentId && `students/${c.studentId}`, ...c.parts.map((x) => `${x.kind}/${x.id}`)].filter(Boolean);
const related = (a, b) => touches(a).some((t) => touches(b).includes(t));

// ----- unsent changes, shown on top of the records from the database -----
export const unsentFee = (kind, id) => waitingChanges().filter((c) => c.parts.some((x) => x.op === "fee" && x.kind === kind && x.id === id)).pop();
export const unsentFees = (kind) => waitingChanges().flatMap((c) => c.parts.filter((x) => x.op === "fee" && x.kind === kind)
    .map((x) => ({ studentId: c.studentId, slot: x.slot, after: x.after })));
export const unsentSkips = (event) => waitingChanges().flatMap((c) => c.parts.filter((x) => x.op === "skip" && x.id === event));
function patched(record, set) {
    const out = { ...record, ...set };
    for (const k of Object.keys(set)) if (set[k] === null) delete out[k];
    return out;
}
export function withUnsent(kind, id, record) {
    return waitingChanges().flatMap((c) => c.parts).filter((x) => x.op === "patch" && x.kind === kind && x.id === id)
        .reduce((r, x) => patched(r, x.set), record);
}
export function studentsWithUnsent(list) {
    const all = new Map(list.map((s) => [s.id, s]));
    for (const x of waitingChanges().flatMap((c) => c.parts)) {
        if (x.kind !== "students") continue;
        if (x.op === "create" && !all.has(x.id)) all.set(x.id, { id: x.id, ...x.after });
        if (x.op === "patch" && all.has(x.id)) all.set(x.id, patched(all.get(x.id), x.set));
        if (x.op === "erase") all.delete(x.id);
    }
    return [...all.values()];
}

// ----- sending -----
// One at a time, also when the app is open in two tabs.
let line = Promise.resolve();
function inLine(work) {
    if (navigator.locks) return navigator.locks.request("dma-changes", work);
    const mine = line.then(work);
    line = mine.catch(() => {});
    return mine;
}

// Is this part already in the database, and if not, may it be saved over what is there now?
const arrived = {
    fee: (x, now) => sameFee(now, x.after),
    create: (x, now) => Boolean(now),
    patch: (x, now) => Boolean(now) && Object.keys(x.set).every((k) => same(now[k], x.set[k])),
    erase: (x, now) => !now,
    skip: () => false // saving it twice changes nothing
};
const allowed = {
    fee: (x, now) => sameFee(now, x.before),
    create: () => true,
    patch: (x, now) => Object.keys(x.set).every((k) => same(now[k], x.was[k]) || same(now[k], x.set[k])),
    erase: (x, now) => now.status === "discontinued" || now.active === false,
    skip: () => true
};
function put(tx, r, x, now, extra) {
    const updatedAt = serverTimestamp();
    if (x.op === "fee") return x.after ? tx.set(r, { ...x.after, updatedAt }) : tx.delete(r);
    if (x.op === "create") return tx.set(r, { ...x.after, createdAt: serverTimestamp(), updatedAt });
    if (x.op === "skip") return tx.set(r, { event: x.id, students: x.going ? arrayRemove(x.studentId) : arrayUnion(x.studentId), updatedAt }, { merge: true });
    if (x.op === "erase") {
        extra.forEach((d) => tx.delete(d));
        return tx.delete(r);
    }
    if (x.kind !== "students") return tx.update(r, x.set);
    return tx.set(r, { createdAt: updatedAt, ...patched(now, x.set), updatedAt });
}

async function sendChange(key) {
    const c = changes().find((x) => x.key === key);
    if (!c) return;
    const refs = c.parts.map((x) => refOf(x.kind, x.id));
    // A payment needs its student to be there still.
    const student = c.type === "pay" ? refOf("students", c.studentId) : null;
    // Deleting a student takes their fee records too, also the ones added on other phones.
    const extra = c.type !== "erase" ? [] : (await within(Promise.all(["fees", "beltFees"]
        .map((kind) => getDocsFromServer(recordsOf(kind, c.studentId)))), 8000)).flatMap((s) => s.docs.map((d) => d.ref));
    markChange(key, { tried: true }); // from here on it may be in the database even if no answer comes
    let runs = 0;
    await within(runTransaction(db, async (tx) => {
        const who = student && await tx.get(student);
        const now = [];
        for (const r of refs) now.push((await tx.get(r)).data() || null);
        const mayBeOurs = c.tried || runs++ > 0;
        if (mayBeOurs && c.parts.every((x, i) => arrived[x.op](x, now[i]))) return;
        if (student && !who.exists()) throw problem("app/no-student");
        c.parts.forEach((x, i) => {
            if ((x.op === "patch" || x.op === "erase") && !now[i]) throw problem("app/no-student");
            if (!allowed[x.op](x, now[i])) throw problem("app/changed");
        });
        c.parts.forEach((x, i) => put(tx, refs[i], x, now[i], extra));
    }), 8000);
    // Fetch it once, so the kept copy on this phone has the change too.
    await within(Promise.all(refs.map((r) => getDocFromServer(r))), 8000);
}
const REASONS = { "app/changed": "changed", "app/no-student": "no-student", "permission-denied": "refused", "invalid-argument": "refused" };

// Returns "sent", or "waiting" when it is on the phone only. Throws when it was not saved at all.
export async function saveChange(change) {
    if (isOffline() && !storageWorks) throw problem("app/offline");
    const queued = waitingChanges().some((c) => related(c, change));
    const key = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    writeChanges([...changes(), { ...change, key, tried: false, state: "waiting" }]);
    if (isOffline() || queued) { // an earlier change to the same student goes first
        onChange();
        return "waiting";
    }
    try {
        await inLine(() => sendChange(key));
    } catch (error) {
        if (REASONS[error?.code]) {
            forgetChange(key);
            throw error;
        }
        setWeak(true);
        onChange();
        return "waiting";
    }
    forgetChange(key);
    return "sent";
}

export async function sendChanges() {
    for (const { key } of waitingChanges()) {
        try {
            await inLine(() => sendChange(key));
        } catch (error) {
            if (!REASONS[error?.code]) throw error; // no connection: it stays waiting
            markChange(key, { state: REASONS[error.code] });
            continue;
        }
        forgetChange(key);
    }
}
export const sendAgain = (key) => markChange(key, { state: "waiting" });

// Takes back a change that was never sent. False when it may already be in the database, or
// when a later change was made on top of it.
export function undoChange(key) {
    const all = changes();
    const i = all.findIndex((c) => c.key === key);
    if (i < 0 || all[i].tried || all.slice(i + 1).some((c) => c.state === "waiting" && related(c, all[i]))) return false;
    forgetChange(key);
    return true;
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
        localStorage.removeItem(`dma-changes-${uid}`);
    } catch { /* private window */ }
    await terminate(db);
    await clearIndexedDbPersistence(db);
}
