// DMA Silambam admin panel (admin.html).
// Admins sign in with a mobile number and password (Firebase Email/Password
// sign-in). Only accounts listed in Firestore `admins/{uid}` can use it; the Firestore
// rules enforce the same check, so other accounts cannot read or change data.
//
// Data:
//   students/{autoId}               – one student record
//   fees/{studentId}_{YYYY-MM}      – a paid monthly fee (no document = not paid)
//   attendance/{YYYY-MM-DD}_{place} – who was present at one class
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import {
    doc, collection, query, where, serverTimestamp, arrayUnion, arrayRemove, orderBy, limit,
    writeBatch as newBatch
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import * as offline from "./offline.js";
import { firebaseConfig, SITE } from "./firebase-config.js";

// Class locations: the site's own list, plus any added by an admin (saved on students).
const LOCATIONS = [...SITE.locations];
const NEW_LOCATION = "__new__";
const BELTS = ["White", "Yellow", "Orange", "Green", "Blue", "Purple", "Brown", "Black", "Other"];
const PAY_METHODS = ["Cash", "UPI", "Bank"];
const PHONE_PATTERN = /^[+0-9 ()-]{7,20}$/;
// Student form fields that are copied straight from a record into the form.
const FORM_FIELDS = ["name", "rollNo", "location", "batch", "phone", "phone2", "parentName", "age", "belt",
    "monthlyFee", "joinDate", "dateOfBirth", "school", "tshirtSize", "address", "notes"];

const $ = (id) => document.getElementById(id);
const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = offline.openDatabase(app);

// Everything the user changes goes through saveChange or writeClass (below), so it can wait for the
// internet. A plain batch is only for what the page does by itself, and never without internet.
function writeBatch() {
    const batch = newBatch(db);
    const send = batch.commit.bind(batch);
    batch.commit = async () => { offline.needInternet(); return send(); };
    return batch;
}

// ---------- small helpers ----------
const pad = (n) => String(n).padStart(2, "0");
function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const thisMonth = () => todayStr().slice(0, 7);
function monthLabel(month, short = false) {
    const [y, m] = month.split("-").map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: short ? "short" : "long", year: short ? "2-digit" : "numeric" });
}
function dateLabel(date) {
    const [y, m, d] = date.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}
function lastMonths(count) {
    const out = [];
    const d = new Date();
    d.setDate(1);
    for (let i = 0; i < count; i++) {
        out.unshift(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
        d.setMonth(d.getMonth() - 1);
    }
    return out;
}
// The given month and the (count - 1) months before it, oldest first.
function monthsEnding(month, count) {
    const [y, m] = month.split("-").map(Number);
    const out = [];
    for (let i = count - 1; i >= 0; i--) {
        const d = new Date(y, m - 1 - i, 1);
        out.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
    }
    return out;
}
function nextMonth(month) {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(y, m, 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
const shortMonth = (month) => monthLabel(month).split(" ")[0].slice(0, 3); // "Dec"
const rupees = (n) => `₹${Number(n || 0).toLocaleString("en-IN")}`;

// ---------- tap to call / WhatsApp ----------
const ICON_CALL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/></svg>';
const ICON_WA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.15l-.3-.18-3 .78.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.25-.12-1.47-.72-1.7-.8-.22-.09-.39-.13-.55.12-.17.25-.64.8-.78.97-.15.16-.29.18-.54.06a6.7 6.7 0 0 1-3.34-2.92c-.25-.43.25-.4.72-1.34.08-.16.04-.3-.02-.43-.06-.12-.55-1.33-.76-1.82-.2-.48-.4-.41-.55-.42h-.47a.9.9 0 0 0-.65.3 2.7 2.7 0 0 0-.85 2.02 4.7 4.7 0 0 0 1 2.5 10.8 10.8 0 0 0 4.13 3.65c1.54.66 2.14.72 2.9.6.47-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.15-1.18-.06-.1-.22-.16-.47-.28z"/></svg>';

// "+91 98765 43210" → "919876543210" (WhatsApp) and "+919876543210" (call).
function phoneDigits(phone) {
    let d = String(phone || "").replace(/\D/g, "");
    if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    if (d.length === 10) d = `91${d}`;
    return d.length >= 11 && d.length <= 15 ? d : "";
}

// Which WhatsApp app opens on Android phones: "normal" or "business" (saved on this device).
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const WA_APP_KEY = "dma-wa-app";
const WA_PACKAGES = { normal: "com.whatsapp", business: "com.whatsapp.w4b" };
function waApp() {
    try {
        return localStorage.getItem(WA_APP_KEY) === "business" ? "business" : "normal";
    } catch {
        return "normal";
    }
}
function waHref(digits, message) {
    const web = `https://wa.me/${digits}${message ? `?text=${encodeURIComponent(message)}` : ""}`;
    if (!IS_ANDROID) return web;
    const query = `phone=${digits}${message ? `&text=${encodeURIComponent(message)}` : ""}`;
    return `intent://send?${query}#Intent;scheme=whatsapp;package=${WA_PACKAGES[waApp()]};S.browser_fallback_url=${encodeURIComponent(web)};end`;
}

// Number with Call and WhatsApp buttons. `message` pre-fills the WhatsApp chat.
function phoneLinks(phone, { message = "", showNumber = true, waText = "", call = true } = {}) {
    const wrap = el("span", "ad-phone");
    const digits = phoneDigits(phone);
    if (!digits) {
        wrap.append(el("span", "ad-sub", phone || "—"));
        return wrap;
    }
    const link = (href, cls, label, icon, text) => {
        const a = el("a", cls);
        a.href = href;
        a.setAttribute("aria-label", label);
        a.title = label;
        a.innerHTML = icon;
        if (text) a.append(el("span", "", text));
        // Links inside a clickable table row must not also open the profile.
        a.addEventListener("click", (e) => e.stopPropagation());
        a.addEventListener("keydown", (e) => e.stopPropagation());
        return a;
    };
    if (call) wrap.append(link(`tel:+${digits}`, "ad-phone-call", `Call ${phone}`, ICON_CALL, showNumber ? phone : ""));
    const wa = link(waHref(digits, message), "ad-phone-wa", `WhatsApp ${phone}`, ICON_WA, waText);
    // Pick up a change of WhatsApp app without redrawing the list.
    wa.addEventListener("click", () => { wa.href = waHref(digits, message); });
    if (!IS_ANDROID) {
        wa.target = "_blank";
        wa.rel = "noopener";
    }
    wrap.append(wa);
    return wrap;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}
function fillSelect(select, values, { all, blank } = {}) {
    select.replaceChildren();
    if (all) select.append(new Option(all, ""));
    if (blank !== undefined) select.append(new Option(blank, ""));
    values.forEach((v) => select.append(new Option(v, v)));
}
let toastTimer = 0;
function setStatus(target, message, tone = "info") {
    target.textContent = message;
    target.dataset.tone = tone;
    if (target.id !== "adAppStatus") return;
    clearTimeout(toastTimer);
    if (message && tone !== "info") toastTimer = setTimeout(() => { target.textContent = ""; }, tone === "error" ? 10000 : 5000);
}
function friendlyError(error) {
    console.error(error);
    if (error?.code === "permission-denied") {
        return "Permission denied. Check that firestore.rules is published in Firebase and this account is in the admins collection.";
    }
    if (error?.code === "app/offline") return "No internet, and this browser cannot keep changes, so nothing was saved.";
    if (error?.code === "app/changed") return "This was changed on another phone just now, so nothing was saved. Check it and try again.";
    if (error?.code === "app/no-student") return "This student was deleted on another phone, so nothing was saved.";
    if (error?.code === "app/not-here") return "This is not saved on this phone. Connect to the internet to see it.";
    if (error?.code === "unavailable") return "No connection to the database. Check your internet and try again.";
    return "Something went wrong. Please try again.";
}

// ---------- state ----------
let students = [];                 // [{ id, ...fields }]
const feeCache = new Map();        // month -> Map(studentId -> fee doc)
const attendanceCache = new Map(); // month -> [attendance docs]
const appStatus = $("adAppStatus");

function studentById(id) {
    return students.find((s) => s.id === id);
}
// regular / irregular / discontinued (older records only have `active`).
const statusOf = (s) => s.status || (s.active === false ? "discontinued" : "regular");
const isFree = (s) => s.feeType === "free";
function ageOf(s) {
    if (s.dateOfBirth) {
        const [y, m, d] = s.dateOfBirth.split("-").map(Number);
        const now = new Date();
        return now.getFullYear() - y - ((now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) ? 1 : 0);
    }
    return Number.isInteger(s.age) ? s.age : null;
}

const FIELD_NAMES = { rollNo: "roll no.", phone2: "second number", parentName: "parent", monthlyFee: "monthly fee", feeType: "fee type",
    joinDate: "joining date", dateOfBirth: "date of birth", tshirtSize: "T-shirt size" };
// Only the fields that differ from the record, with what they were before.
function patchOf(kind, id, record, wanted) {
    const text = (v) => JSON.stringify(v ?? null);
    const keys = Object.keys(wanted).filter((k) => text(wanted[k]) !== text(record[k]));
    return { op: "patch", kind, id, set: Object.fromEntries(keys.map((k) => [k, wanted[k]])),
        was: Object.fromEntries(keys.map((k) => [k, record[k] ?? null])) };
}
// Saves now, or keeps it on this phone until the internet is back ("sent" / "waiting").
async function saveChange(change) {
    let result;
    try {
        result = await offline.saveChange(change);
    } catch (error) {
        // Something changed on another phone: read it, so the next try starts from what is there now.
        if (/\/(changed|no-student)$/.test(error?.code || "")) await rereadRecords().catch((e) => console.error(e));
        throw error;
    }
    if (result === "waiting" && !offline.isOffline()) setTimeout(reconnect, 1000);
    return result;
}
async function rereadRecords() {
    forgetLoadedFees();
    beltSkipCache.clear();
    await loadStudents();
}
// Adds fee changes that are not sent yet to a loaded list.
function addUnsent(map, kind, wanted, key) {
    for (const f of offline.unsentFees(kind).filter(wanted)) {
        if (f.after) map.set(f[key], f.after);
        else map.delete(f[key]);
    }
}

async function loadStudents() {
    const snap = await offline.readList("students", collection(db, "students"));
    const roll = (s) => (/^\d+$/.test(s.rollNo || "") ? Number(s.rollNo) : Infinity);
    students = offline.studentsWithUnsent(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
        .sort((a, b) => roll(a) - roll(b) || String(a.name).localeCompare(String(b.name)));
    refillLocations();
}

// Add locations used by students to every location list, keeping what is selected.
function refillLocations() {
    for (const s of students) {
        if (s.location && !LOCATIONS.includes(s.location)) LOCATIONS.push(s.location);
    }
    const lists = [[locationFilterEl, { all: "All branches" }], [attLocationEl, {}], [feeLocationEl, { all: "All branches" }],
        [beltLocationEl, { all: "All locations" }], [form.elements.location, { blank: "Choose…" }]];
    for (const [select, options] of lists) {
        const value = select.value;
        fillSelect(select, LOCATIONS, options);
        if (LOCATIONS.includes(value)) select.value = value;
    }
    form.elements.location.append(new Option("+ Add new location…", NEW_LOCATION));
}

async function feesFor(month, { refresh = false } = {}) {
    if (!refresh && feeCache.has(month)) return feeCache.get(month);
    const snap = await offline.readList(`fees ${month}`, query(collection(db, "fees"), where("month", "==", month)));
    const map = new Map(snap.docs.map((d) => [d.data().studentId, d.data()]));
    addUnsent(map, "fees", (f) => f.slot === month, "studentId");
    feeCache.set(month, map);
    return map;
}

async function attendanceFor(month, { refresh = false } = {}) {
    if (!refresh && attendanceCache.has(month)) return attendanceCache.get(month);
    const snap = await offline.readList(`classes ${month}`, query(collection(db, "attendance"),
        where("date", ">=", `${month}-01`), where("date", "<=", `${month}-31`)));
    const list = snap.docs.map((d) => d.data());
    attendanceCache.set(month, list);
    return list;
}

// Every class ever held at a location (for full histories and missed-class counts).
const locationAttendanceCache = new Map(); // location -> [attendance docs]
async function attendanceAt(location) {
    if (locationAttendanceCache.has(location)) return locationAttendanceCache.get(location);
    const snap = await offline.readList(`classes at ${location}`, query(collection(db, "attendance"), where("location", "==", location)));
    const list = snap.docs.map((d) => d.data());
    locationAttendanceCache.set(location, list);
    return list;
}

// Classes missed in a row, counting back from the latest class at the student's location.
// neverCame: not marked present at any class since joining.
function missedInARow(s, records, since = "") {
    const joined = [s.joinDate ? String(s.joinDate) : "", since].sort().pop();
    const classes = records.filter((r) => r.location === s.location && r.date >= joined)
        .sort((a, b) => b.date.localeCompare(a.date));
    let missed = 0;
    for (const r of classes) {
        if (Array.isArray(r.present) && r.present.includes(s.id)) return { missed, neverCame: false };
        missed++;
    }
    return { missed, neverCame: classes.length > 0 };
}

// Regular students who miss this many classes in a row are marked irregular automatically.
const AUTO_IRREGULAR_AFTER = 8;
async function autoMarkIrregular() {
    const regular = students.filter((s) => statusOf(s) === "regular");
    const places = [...new Set(regular.map((s) => s.location))];
    const byPlace = new Map();
    await Promise.all(places.map(async (p) => byPlace.set(p, await attendanceAt(p))));
    // Only classes after the student was last edited count, so someone just marked
    // regular again is not switched straight back to irregular.
    const editedOn = (s) => {
        const t = s.updatedAt?.toDate ? s.updatedAt.toDate() : s.updatedAt instanceof Date ? s.updatedAt : null;
        return t ? `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}` : "";
    };
    const absent = regular.filter((s) => missedInARow(s, byPlace.get(s.location) || [], editedOn(s)).missed >= AUTO_IRREGULAR_AFTER);
    if (!absent.length) return false;
    for (let i = 0; i < absent.length; i += 400) {
        const batch = writeBatch(db);
        absent.slice(i, i + 400).forEach((s) => batch.update(doc(db, "students", s.id), { status: "irregular", updatedAt: serverTimestamp() }));
        await batch.commit();
    }
    await loadStudents();
    const names = absent.map((s) => s.name);
    setStatus(appStatus, `Marked irregular after missing ${AUTO_IRREGULAR_AFTER} classes in a row: `
        + `${names.slice(0, 10).join(", ")}${names.length > 10 ? ` and ${names.length - 10} more` : ""}.`, "info");
    return true;
}
// Returns true when any student was changed.
async function runAutoIrregular() {
    // Never judge who missed classes from records that may be old or not all sent yet.
    if (offline.isOffline() || offline.showsSaved() || offline.waitingCount() || offline.toSend()) return false;
    try {
        return await autoMarkIrregular();
    } catch (error) {
        setStatus(appStatus, friendlyError(error), "error");
        return false;
    }
}

// WhatsApp message for an irregular student's parent, English then Tamil.
function irregularMessage(s, records) {
    const { missed, neverCame } = missedInARow(s, records);
    const en = [`Hi, this is about ${s.name}.`];
    const ta = [`வணக்கம், ${s.name} பற்றி ஒரு தகவல்.`];
    let enLine = `${s.name} has not been coming to class regularly.`;
    let taLine = `${s.name} வகுப்பிற்கு தொடர்ந்து வருவதில்லை.`;
    if (neverCame) {
        enLine += " They have not attended any class since joining.";
        taLine += " சேர்ந்ததிலிருந்து எந்த வகுப்பிற்கும் வரவில்லை.";
    } else if (missed > 0) {
        enLine += ` They have missed the last ${missed} ${missed === 1 ? "class" : "classes"}.`;
        taLine += ` கடந்த ${missed} ${missed === 1 ? "வகுப்பிற்கு" : "வகுப்புகளுக்கு"} வரவில்லை.`;
    }
    en.push(enLine,
        `Silambam gives the best results only with regular practice. It builds strength, focus, discipline and confidence. `
            + `${s.name} can still catch up quickly. Please send ${s.name} for the next class.`,
        "If you have any queries, please let me know.");
    ta.push(taLine,
        "தொடர்ந்து பயிற்சி செய்தால் தான் சிலம்பத்தில் நல்ல முன்னேற்றம் கிடைக்கும். உடல் வலிமை, கவனம், ஒழுக்கம், தன்னம்பிக்கை வளரும். "
            + "இப்போதும் எளிதாகத் தொடர முடியும். அடுத்த வகுப்பிற்கு அவசியம் அனுப்பி வைக்கவும்.",
        "ஏதேனும் சந்தேகம் இருந்தால் தயங்காமல் தொடர்பு கொள்ளவும்.");
    return [...en, ...ta, `– ${SITE.signature}`].join("\n\n");
}

// Classes held at the student's location this month, and how many they attended.
function attendanceStats(student, records) {
    const classes = records.filter((r) => r.location === student.location);
    const present = classes.filter((r) => Array.isArray(r.present) && r.present.includes(student.id)).length;
    return { present, total: classes.length };
}

// Unpaid months are counted over the last 6 months.
const DUE_WINDOW = 6;

// Fees are only expected from the month a student joined.
const joinedBy = (s, month) => !s.joinDate || String(s.joinDate).slice(0, 7) <= month;

// The first month any fee was recorded in this app. Months before it have no records
// at all (fees were collected on paper), so they are never counted as pending.
let feeStartMonth = null;
async function loadFeeStart() {
    if (feeStartMonth) return feeStartMonth;
    const snap = await offline.readList("first fee", query(collection(db, "fees"), orderBy("month"), limit(1)));
    feeStartMonth = snap.empty ? thisMonth() : snap.docs[0].data().month;
    return feeStartMonth;
}
const tracked = (month) => !feeStartMonth || month >= feeStartMonth;

// Fees are owed from the later of the joining month and the first month fees were recorded.
const owes = (s, month) => joinedBy(s, month) && tracked(month);

// How many of these months the student has not paid for (free and discontinued students owe nothing).
function unpaidCount(s, months, feeMaps) {
    if (statusOf(s) === "discontinued") return 0;
    return duesOf(s, months, feeMaps).length;
}

// A part payment saves the month's full fee in `due`; the rest is still to pay.
// Older records have no `due` and count as fully paid.
const feeBalance = (r) => (r && Number.isInteger(r.due) ? Math.max(r.due - Number(r.amount || 0), 0) : 0);
const monthPaid = (r) => Boolean(r) && feeBalance(r) === 0;

// Months still owed, oldest first: [{ month, owed, record }]. record is set for a part-paid month.
function duesOf(s, months, feeMaps) {
    if (isFree(s)) return [];
    const fee = Number(s.monthlyFee || 0);
    return months.flatMap((m, i) => {
        if (!owes(s, m)) return [];
        const record = feeMaps[i].get(s.id);
        if (!record) return [{ month: m, owed: fee, record: null }];
        const owed = feeBalance(record);
        return owed ? [{ month: m, owed, record }] : [];
    });
}
const owedTotal = (dues) => dues.reduce((sum, d) => sum + d.owed, 0);

// ---------- tabs ----------
const tabs = [...document.querySelectorAll(".ad-tab")];
const panels = [...document.querySelectorAll(".ad-panel")];
function showTab(name) {
    tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === name)));
    panels.forEach((p) => { p.hidden = p.dataset.panel !== name; });
    setStatus(appStatus, "");
    window.scrollTo(0, 0);
    if (name === "students") renderStudents();
    if (name === "attendance") loadAttendanceSheet();
    if (name === "fees") renderFees();
    if (name === "belt" && SITE.beltFees) renderBeltFees();
}
tabs.forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));
// Instructors without the course website: the logo opens the Students list
// (or reloads the sign-in page) instead of the public home page.
if (SITE.publicSite === false) {
    const brand = document.querySelector(".ad-brand");
    brand.href = location.pathname + location.search;
    brand.setAttribute("aria-label", "Admin home");
    brand.addEventListener("click", (e) => {
        if (appEl.hidden) return; // not signed in: plain reload
        e.preventDefault();
        showTab("students");
        window.scrollTo({ top: 0, behavior: "smooth" });
    });
}
// Instructors without belt fee collection do not see the Belt Fees tab.
if (!SITE.beltFees) document.querySelector('.ad-tab[data-tab="belt"]').hidden = true;

// ---------- layout ----------
const topbar = document.querySelector(".ad-topbar");
const setTopbarHeight = () => document.documentElement.style.setProperty("--topbar-h", `${topbar.offsetHeight}px`);
setTopbarHeight();
window.addEventListener("resize", setTopbarHeight);

// ---------- sheets and filters ----------
// Sheets (menu, filters) close with their ✕ / "Show" button or a tap outside.
document.querySelectorAll("dialog.ad-sheet").forEach((d) => {
    d.addEventListener("click", (e) => {
        const r = d.getBoundingClientRect();
        const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        if ((outside && e.clientX !== 0) || e.target.closest("[data-close]")) d.close();
    });
});
// A Filter button opens a sheet of choices. Each choice that is not the default shows
// under the search box as a chip; tapping the chip's ✕ removes that filter.
// fields: [{ el, def, prefix }]
function setupFilters({ sheet, button, chips, fields, onChange }) {
    const dialog = $(sheet);
    const btn = $(button);
    const chipBox = $(chips);
    const count = btn.querySelector(".ad-filter-count");
    function update() {
        const active = fields.filter((f) => f.el.value !== f.def);
        count.textContent = String(active.length);
        count.hidden = !active.length;
        btn.classList.toggle("is-active", active.length > 0);
        chipBox.replaceChildren(...active.map((f) => {
            const text = (f.prefix || "") + (f.el.selectedOptions[0]?.textContent || f.el.value);
            const chip = el("button", "ad-chip");
            chip.type = "button";
            chip.setAttribute("aria-label", `Remove filter: ${text}`);
            chip.append(el("span", "", text), el("span", "ad-chip-x", "✕"));
            chip.addEventListener("click", () => { f.el.value = f.def; update(); onChange(); });
            return chip;
        }));
        chipBox.hidden = !active.length;
    }
    btn.addEventListener("click", () => dialog.showModal());
    dialog.querySelector("[data-clear]").addEventListener("click", () => {
        fields.forEach((f) => { f.el.value = f.def; });
        update();
        onChange();
    });
    fields.forEach((f) => f.el.addEventListener("change", () => { update(); onChange(); }));
    update();
    return update;
}
// Search: name, roll no. or phone number.
function matchesSearch(s, term) {
    if (!term) return true;
    const digits = term.replace(/\s/g, "");
    return String(s.name).toLowerCase().includes(term)
        || String(s.rollNo || "").toLowerCase() === term
        || (digits.length >= 3 && [s.phone, s.phone2].some((p) => p && String(p).replace(/\s/g, "").includes(digits)));
}

// ---------- Students tab ----------
const searchEl = $("adStudentSearch");
const locationFilterEl = $("adStudentLocation");
const statusFilterEl = $("adStudentStatus");
const studentBeltEl = $("adStudentBelt");
const feeFilterEl = $("adStudentFee");
const sortEl = $("adStudentSort");
fillSelect(locationFilterEl, LOCATIONS, { all: "All branches" });
fillSelect(studentBeltEl, BELTS, { all: "All belts" });

function phoneCell(s, message = "") {
    const td = el("td", "ad-hide-mobile");
    td.append(s.phone ? phoneLinks(s.phone, { message }) : el("span", "ad-sub", "—"));
    return td;
}

// Branch; on phones the roll no. comes first (the roll column is hidden there).
function placeCell(s) {
    const td = el("td", "ad-cell-place");
    if (s.rollNo) td.append(el("span", "ad-only-mobile", `#${s.rollNo} · `));
    td.append(s.location || "");
    return td;
}

async function renderStudents() {
    const month = thisMonth();
    $("adFeeColHead").textContent = `${monthLabel(month, true)} fee`;
    const dueMonths = monthsEnding(month, DUE_WINDOW);
    let feeMaps = dueMonths.map(() => new Map());
    let records = [];
    try {
        [records, ...feeMaps] = await Promise.all([attendanceFor(month), ...dueMonths.map((m) => feesFor(m))]);
    } catch (error) {
        setStatus(appStatus, friendlyError(error), "error");
    }

    // Irregular students' WhatsApp messages count missed classes across all months.
    const irregularPlaces = [...new Set(students.filter((s) => statusOf(s) === "irregular").map((s) => s.location))];
    const placeRecords = new Map();
    try {
        await Promise.all(irregularPlaces.map(async (p) => placeRecords.set(p, await attendanceAt(p))));
    } catch (error) {
        setStatus(appStatus, friendlyError(error), "error");
    }

    const term = searchEl.value.trim().toLowerCase();
    const place = locationFilterEl.value;
    const status = statusFilterEl.value;
    const belt = studentBeltEl.value;
    const feeKind = feeFilterEl.value;
    const thisMonthFees = feeMaps[feeMaps.length - 1];
    const dueNow = (s) => !isFree(s) && statusOf(s) !== "discontinued" && owes(s, month) && !monthPaid(thisMonthFees.get(s.id));
    const shown = students.filter((s) =>
        (!place || s.location === place)
        && (status === "all"
            || (status === "active" && s.active !== false)
            || (status === "inactive" && s.active === false)
            || ((status === "regular" || status === "irregular") && statusOf(s) === status))
        && (!belt || (s.belt || "") === belt)
        && (!feeKind || (feeKind === "free" ? isFree(s) : feeKind === "paid" ? !isFree(s) : dueNow(s)))
        && matchesSearch(s, term));
    // Students are kept in roll-number order; sort by name or branch when asked.
    if (sortEl.value === "name") shown.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    if (sortEl.value === "branch") shown.sort((a, b) => String(a.location).localeCompare(String(b.location)));

    const n = (st) => students.filter((s) => statusOf(s) === st).length;
    $("adStudentCount").textContent = `${n("regular")} regular · ${n("irregular")} irregular · ${n("discontinued")} discontinued`;

    $("adStudentRows").replaceChildren(...shown.map((s) => {
        const tr = el("tr");
        tr.tabIndex = 0;
        tr.addEventListener("click", () => openStudent(s.id));
        tr.addEventListener("keydown", (e) => { if (e.key === "Enter") openStudent(s.id); });

        const nameTd = el("td");
        nameTd.append(el("strong", "", s.name));
        const st = statusOf(s);
        if (st === "discontinued") nameTd.append(el("span", "ad-badge ad-badge-muted ad-hide-mobile", "Discontinued"));
        if (st === "irregular") nameTd.append(el("span", "ad-badge ad-badge-amber ad-hide-mobile", "Irregular"));
        const sub = [s.belt && `${s.belt} belt`, s.batch].filter(Boolean).join(" · ");
        if (sub) nameTd.append(el("small", "ad-cell-sub", sub));

        const paid = monthPaid(feeMaps[feeMaps.length - 1].get(s.id));
        const feeTd = el("td", "ad-hide-mobile");
        const due = unpaidCount(s, dueMonths, feeMaps);
        if (isFree(s) && !paid) feeTd.append(el("span", "ad-badge ad-badge-muted", "Free"));
        else if (due < 2) feeTd.append(el("span", `ad-badge ${paid ? "ad-badge-ok" : "ad-badge-warn"}`, paid ? "Paid" : "Not paid"));
        else {
            // Two or more of the last 6 months unpaid: a red count.
            const badge = el("span", "ad-badge ad-badge-due", `${due} months due`);
            badge.title = `Not paid for ${due} of ${dueMonths.map(shortMonth).join(", ")}`;
            if (paid) feeTd.append(el("span", "ad-badge ad-badge-ok", "Paid"));
            feeTd.append(badge);
        }

        const { present, total } = attendanceStats(s, records);
        const attTd = el("td", `ad-cell-att${total ? "" : " is-none"}`, total ? `${present}/${total}` : "—");
        if (total) attTd.title = `Present ${present} of ${total} classes this month`;

        // Phones only: fees due, Irregular / Discontinued (regular needs no label) and WhatsApp.
        const mobileTd = el("td", "ad-show-mobile ad-cell-status");
        const flags = el("span", "ad-cell-flags");
        if (!paid && !isFree(s) && st !== "discontinued" && due) {
            flags.append(el("span", `ad-badge ${due > 1 ? "ad-badge-due" : "ad-badge-warn"}`, due > 1 ? `${due} months due` : "Fee due"));
        }
        if (st !== "regular") flags.append(el("span", `ad-badge ${st === "irregular" ? "ad-badge-amber" : "ad-badge-muted"}`, st === "irregular" ? "Irregular" : "Discontinued"));
        mobileTd.append(flags);
        const waMessage = st === "irregular" ? irregularMessage(s, placeRecords.get(s.location) || []) : "";
        if (s.phone) mobileTd.append(phoneLinks(s.phone, { showNumber: false, call: false, message: waMessage }));

        tr.append(el("td", "ad-cell-roll ad-hide-mobile", s.rollNo || "—"), nameTd, placeCell(s), phoneCell(s, waMessage),
            el("td", "ad-hide-mobile", isFree(s) ? "Free" : rupees(s.monthlyFee)), feeTd, mobileTd, attTd);
        return tr;
    }));
    $("adStudentEmpty").hidden = shown.length > 0;
    $("adStudentEmpty").textContent = students.length ? "No students match these filters." : "No students yet. Choose “+ Add student” to add your first student.";
}
searchEl.addEventListener("input", renderStudents);
setupFilters({
    sheet: "adStudentFilters", button: "adStudentFilterBtn", chips: "adStudentChips", onChange: renderStudents,
    fields: [{ el: locationFilterEl, def: "" }, { el: statusFilterEl, def: "active" }, { el: studentBeltEl, def: "" },
        { el: feeFilterEl, def: "" }, { el: sortEl, def: "roll", prefix: "Sort: " }]
});

// ---------- Student drawer (add / edit / profile) ----------
const drawer = $("adDrawer");
const backdrop = $("adDrawerBackdrop");
const form = $("adStudentForm");
const formError = $("adFormError");
fillSelect(form.elements.location, LOCATIONS, { blank: "Choose…" });
form.elements.location.append(new Option("+ Add new location…", NEW_LOCATION));
// Each branch's monthly fee: the fee most of its paying students are on.
// A branch added just now uses the fee typed when it was created.
const newLocationFees = new Map(); // location -> fee, until its first student is saved
function locationFee(location) {
    const counts = new Map();
    for (const s of students) {
        if (s.location !== location || isFree(s) || statusOf(s) === "discontinued") continue;
        const fee = Number(s.monthlyFee);
        if (Number.isInteger(fee) && fee > 0) counts.set(fee, (counts.get(fee) || 0) + 1);
    }
    if (counts.size) return [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
    return newLocationFees.get(location) ?? SITE.defaultFee ?? null;
}
// Adding a student: fill in the chosen branch's fee.
function fillLocationFee() {
    if (editingId || form.elements.feeType.value === "free") return;
    const fee = locationFee(form.elements.location.value);
    if (fee !== null) form.elements.monthlyFee.value = String(fee);
}

// Ask for a new branch's monthly fee. Returns the fee, or null if cancelled.
function askLocationFee(name) {
    for (;;) {
        const answer = prompt(`Monthly fee for ${name} (₹)?\nNew students at ${name} will get this fee.`, String(SITE.defaultFee ?? ""));
        if (answer === null) return null;
        const fee = Number(answer.replace(/[₹,\s]/g, ""));
        if (answer.trim() !== "" && Number.isInteger(fee) && fee >= 0 && fee <= 100000) {
            if (confirm(`Set the monthly fee for ${name} to ${rupees(fee)}?`)) return fee;
        } else {
            alert("Enter the fee as a whole number of rupees, for example 300.");
        }
    }
}

form.elements.location.addEventListener("change", () => {
    const select = form.elements.location;
    if (select.value !== NEW_LOCATION) {
        fillLocationFee();
        return;
    }
    const name = (prompt("New location name:") || "").trim().replace(/\s+/g, " ");
    if (!name) {
        select.value = "";
        return;
    }
    if (name.length > 40) {
        alert("Location name must be 40 letters or fewer.");
        select.value = "";
        return;
    }
    const existing = LOCATIONS.find((l) => l.toLowerCase() === name.toLowerCase());
    if (!existing) {
        const fee = askLocationFee(name);
        if (fee === null) {
            select.value = "";
            return;
        }
        newLocationFees.set(name, fee);
        LOCATIONS.push(name);
        refillLocations();
    }
    select.value = existing || name;
    fillLocationFee();
});
fillSelect(form.elements.belt, BELTS, { blank: "—" });
let editingId = null;
let lastFocus = null;

// Free students pay nothing: lock the fee box at 0.
function syncFeeType() {
    const free = form.elements.feeType.value === "free";
    form.elements.monthlyFee.disabled = free;
    if (free) form.elements.monthlyFee.value = "0";
}
form.elements.feeType.addEventListener("change", () => {
    syncFeeType();
    if (form.elements.feeType.value !== "free" && form.elements.monthlyFee.value === "0") fillLocationFee();
});

function closeDrawer() {
    drawer.hidden = true;
    backdrop.hidden = true;
    document.body.classList.remove("ad-no-scroll");
    if (lastFocus) lastFocus.focus();
}
$("adDrawerClose").addEventListener("click", closeDrawer);
backdrop.addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !drawer.hidden) closeDrawer(); });

function openDrawer() {
    lastFocus = document.activeElement;
    drawer.hidden = false;
    backdrop.hidden = false;
    document.body.classList.add("ad-no-scroll");
    drawer.querySelector(".ad-drawer-body").scrollTop = 0;
}

$("adAddStudent").addEventListener("click", () => {
    editingId = null;
    dupAllowed = "";
    hideDuplicate();
    form.reset();
    form.elements.status.value = "regular";
    form.elements.feeType.value = "paid";
    syncFeeType();
    form.elements.joinDate.value = todayStr();
    if (SITE.defaultFee) form.elements.monthlyFee.value = SITE.defaultFee;
    const rolls = students.map((x) => Number(x.rollNo)).filter(Number.isInteger);
    form.elements.rollNo.value = rolls.length ? String(Math.max(...rolls) + 1) : "";
    if (locationFilterEl.value) {
        form.elements.location.value = locationFilterEl.value;
        fillLocationFee();
    }
    setStatus(formError, "");
    $("adDrawerTitle").textContent = "Add student";
    $("adFormSave").textContent = "Add student";
    $("adProfileSummary").hidden = true;
    $("adStatusActions").hidden = true;
    $("adProfileHistory").hidden = true;
    $("adProfileCollect").hidden = true;
    form.hidden = false;
    openDrawer();
    form.elements.name.focus();
});

async function openStudent(id) {
    const s = studentById(id);
    if (!s) return;
    editingId = id;
    dupAllowed = "";
    hideDuplicate();
    form.reset();
    for (const name of FORM_FIELDS) {
        form.elements[name].value = s[name] ?? "";
    }
    form.elements.status.value = statusOf(s);
    form.elements.feeType.value = isFree(s) ? "free" : "paid";
    syncFeeType();
    setStatus(formError, "");
    $("adDrawerTitle").textContent = s.name;
    $("adFormSave").textContent = "Save changes";

    const summary = $("adProfileSummary");
    const st = statusOf(s);
    const age = ageOf(s);
    summary.replaceChildren(
        el("span", "ad-badge ad-badge-muted", s.rollNo ? `Roll ${s.rollNo}` : "No roll no."),
        el("span", "ad-badge ad-badge-muted", s.location),
        el("span", `ad-badge ${st === "regular" ? "ad-badge-ok" : st === "irregular" ? "ad-badge-amber" : "ad-badge-muted"}`, st[0].toUpperCase() + st.slice(1)),
        el("span", "ad-badge ad-badge-muted", isFree(s) ? "Free" : `${rupees(s.monthlyFee)}/month`),
        el("span", "ad-sub", [age !== null && `${age} yrs`, s.joinDate && `Joined ${dateLabel(s.joinDate)} ${s.joinDate.slice(0, 4)}`].filter(Boolean).join(" · "))
    );
    const numbers = [s.phone, s.phone2].filter(Boolean);
    if (numbers.length) {
        const contact = el("div", "ad-profile-phones");
        numbers.forEach((p) => contact.append(phoneLinks(p)));
        summary.append(contact);
    }
    summary.hidden = false;
    renderStatusActions(s);
    renderDetails(s);
    form.hidden = true;
    $("adProfileCollect").hidden = true;
    $("adProfileHistory").hidden = false;
    $("adProfileFees").replaceChildren(el("p", "ad-sub", "Loading…"));
    $("adProfileAttendance").textContent = "Loading…";
    openDrawer();

    try {
        const shownMonths = lastMonths(6);
        const shownMaps = await Promise.all(shownMonths.map((m) => feesFor(m)));
        const byMonth = new Map(shownMonths.map((m, i) => [m, shownMaps[i].get(id)]));
        if (editingId !== id) return;
        $("adProfileFees").replaceChildren(...lastMonths(6).map((m) => {
            const fee = byMonth.get(m);
            const beforeJoining = !fee && s.joinDate && m < s.joinDate.slice(0, 7);
            const noRecord = !fee && !beforeJoining && !tracked(m);
            const box = el("div", `ad-month ${fee ? "is-paid" : beforeJoining || noRecord ? "is-none" : ""}`);
            box.append(el("strong", "", monthLabel(m, true)),
                el("span", "", fee ? `${rupees(fee.amount)} · ${fee.method}${feeBalance(fee) ? ` · balance ${rupees(feeBalance(fee))}` : ""}` : beforeJoining ? "Not joined" : noRecord ? "No record" : "Not paid"));
            return box;
        }));
        // Collect fee: everything still due over the last 6 months.
        const window6 = monthsEnding(thisMonth(), DUE_WINDOW);
        const maps = await Promise.all(window6.map((m) => feesFor(m)));
        if (editingId !== id) return;
        renderProfileCollect(s, statusOf(s) === "discontinued" ? [] : duesOf(s, window6, maps));
        const records = await attendanceFor(thisMonth());
        if (editingId !== id) return;
        const { present, total } = attendanceStats(s, records);
        const dates = records.filter((r) => r.location === s.location && r.present?.includes(id)).map((r) => r.date).sort();
        $("adProfileAttendance").textContent = total
            ? `${present} of ${total} classes in ${monthLabel(thisMonth())}${dates.length ? ` · ${dates.map(dateLabel).join(", ")}` : ""}`
            : `No classes recorded at ${s.location} in ${monthLabel(thisMonth())} yet.`;
    } catch (error) {
        $("adProfileFees").replaceChildren(el("p", "ad-sub", friendlyError(error)));
        $("adProfileAttendance").textContent = "";
    }
}

// Profile details as plain text; "Edit details" opens the form.
function renderDetails(s) {
    const age = ageOf(s);
    const rows = [
        ["Batch / timing", s.batch], ["Belt / level", s.belt], ["Parent / guardian", s.parentName],
        ["Date of birth", s.dateOfBirth && `${dateLabel(s.dateOfBirth)} ${s.dateOfBirth.slice(0, 4)}${age !== null ? ` (${age} yrs)` : ""}`],
        ["Age", !s.dateOfBirth && s.age], ["School", s.school], ["Second number", s.phone2],
        ["Joined on", s.joinDate && `${dateLabel(s.joinDate)} ${s.joinDate.slice(0, 4)}`], ["Address", s.address], ["Notes", s.notes]
    ].filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== false);
    const dl = $("adProfileDetails");
    dl.replaceChildren(...rows.flatMap(([k, v]) => [el("dt", "", k), el("dd", "", String(v))]));
    if (!rows.length) dl.append(el("dd", "ad-sub", "No other details yet."));
    dl.hidden = false;
    document.querySelector(".ad-details-head").hidden = false;
}
$("adEditDetails").addEventListener("click", () => {
    $("adProfileDetails").hidden = true;
    document.querySelector(".ad-details-head").hidden = true;
    form.hidden = false;
    form.scrollIntoView({ block: "start", behavior: "smooth" });
});

// Profile: what is still due, with the same Cash / UPI / Bank buttons as the Fees tab.
function renderProfileCollect(s, due) {
    const box = $("adProfileCollect");
    if (!due.length) {
        box.hidden = true;
        return;
    }
    const head = el("div", "ad-collect-head");
    head.append(el("strong", "", `${rupees(owedTotal(due))} due`),
        el("span", "ad-sub", due.map((d) => `${shortMonth(d.month)}${d.record ? " (balance)" : ""}`).join(", ")));
    box.replaceChildren(head, payForm(s, due, {
        onDone: () => { renderStudents(); if (editingId === s.id) openStudent(s.id); }
    }));
    box.hidden = false;
}

// One-tap status changes, and permanent delete for discontinued students.
function renderStatusActions(s) {
    const box = $("adStatusActions");
    const st = statusOf(s);
    const button = (label, cls, onClick) => {
        const b = el("button", `ad-btn ad-btn-small ${cls}`, label);
        b.type = "button";
        b.addEventListener("click", onClick);
        return b;
    };
    const actions = [];
    if (st !== "regular") actions.push(button(st === "irregular" ? "Back to regular" : "Mark regular", "ad-btn-primary", () => changeStatus(s.id, "regular")));
    if (st !== "irregular") actions.push(button("Mark irregular", "ad-btn-ghost", () => changeStatus(s.id, "irregular")));
    if (st !== "discontinued") actions.push(button("Mark discontinued", "ad-btn-ghost", () => changeStatus(s.id, "discontinued")));
    if (st === "discontinued") actions.push(button("Delete student", "ad-btn-danger", () => deleteStudent(s.id)));
    box.replaceChildren(...actions);
    box.hidden = false;
}

async function changeStatus(id, status) {
    const s = studentById(id);
    if (!s) return;
    try {
        const result = await saveChange({
            type: "edit", studentId: id, name: s.name, label: `Marked ${status}`,
            parts: [patchOf("students", id, s, { status, active: status !== "discontinued" })]
        });
        await loadStudents();
        const note = status === "regular" ? "is back in attendance and fees"
            : status === "irregular" ? "is hidden from attendance and fees until marked regular"
            : "is discontinued";
        setStatus(appStatus, `${s.name} ${note}.${notSentNote(result)}`, "ok");
        renderStudents();
        openStudent(id);
    } catch (error) {
        setStatus(formError, friendlyError(error), "error");
    }
}

async function deleteStudent(id) {
    const s = studentById(id);
    if (!s || statusOf(s) !== "discontinued") return;
    if (!confirm(`Permanently delete ${s.name} and their fee records? This cannot be undone.`)) return;
    try {
        const result = await saveChange({
            type: "erase", studentId: id, name: s.name, label: "Deleted, with their fee records",
            parts: [{ op: "erase", kind: "students", id }]
        });
        feeCache.clear();
        beltCache.clear();
        historyCache.delete(id);
        await loadStudents();
        closeDrawer();
        setStatus(appStatus, `${s.name} was deleted.${notSentNote(result)}`, "ok");
        renderStudents();
    } catch (error) {
        setStatus(formError, friendlyError(error), "error");
    }
}

// ---------- duplicate students ----------
// A student counts as a duplicate when another student has the same name (ignoring
// capitals and extra spaces), the same WhatsApp number and the same branch.
const sameName = (name) => String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
function duplicateOf(data, exceptId) {
    const digits = phoneDigits(data.phone);
    if (!digits) return null;
    return students.find((s) => s.id !== exceptId && s.location === data.location
        && sameName(s.name) === sameName(data.name) && phoneDigits(s.phone) === digits) || null;
}
let dupAllowed = "";
const dupBox = $("adDuplicate");
function hideDuplicate() {
    dupBox.hidden = true;
    dupBox.replaceChildren();
}
function showDuplicate(twin, key) {
    const st = statusOf(twin);
    const title = el("strong", "", `${twin.name}${twin.rollNo ? ` (Roll no. ${twin.rollNo})` : ""} is already in ${twin.location} with this WhatsApp number.`);
    const note = el("p", "", "Is this the same student? "
        + (st === "discontinued" ? "They are marked discontinued: open them and mark them regular instead of adding them again."
            : st === "irregular" ? "They are marked irregular." : ""));
    const actions = el("div", "ad-duplicate-actions");
    const open = el("button", "ad-btn ad-btn-primary", `Same student: open ${twin.name}`);
    open.type = "button";
    open.addEventListener("click", () => { hideDuplicate(); openStudent(twin.id); });
    const save = el("button", "ad-btn ad-btn-ghost", editingId ? "Different student: save changes" : "Different student: add anyway");
    save.type = "button";
    save.addEventListener("click", () => {
        dupAllowed = key;
        hideDuplicate();
        form.requestSubmit();
    });
    actions.append(open, save);
    dupBox.replaceChildren(title, note, actions);
    dupBox.hidden = false;
    setStatus(formError, "");
    dupBox.scrollIntoView({ block: "center", behavior: "smooth" });
}

form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const f = form.elements;
    const text = (name) => f[name].value.trim();
    const data = {
        name: text("name"),
        location: f.location.value,
        status: f.status.value,
        active: f.status.value !== "discontinued",
        feeType: f.feeType.value,
        monthlyFee: f.feeType.value === "free" ? 0 : Number(f.monthlyFee.value)
    };
    for (const name of ["rollNo", "phone", "phone2", "batch", "parentName", "belt", "joinDate", "dateOfBirth", "school", "tshirtSize", "address", "notes"]) {
        if (text(name)) data[name] = text(name);
    }
    if (f.age.value !== "") data.age = Number(f.age.value);

    const problem = !data.name ? "Enter the student's name."
        : !LOCATIONS.includes(data.location) ? "Choose a location."
        : (data.phone && !PHONE_PATTERN.test(data.phone)) ? "Enter a valid WhatsApp number (digits, spaces, + or -)."
        : (data.phone2 && !PHONE_PATTERN.test(data.phone2)) ? "Enter a valid second number (digits, spaces, + or -)."
        : (data.rollNo && !/^[0-9A-Za-z-]{1,10}$/.test(data.rollNo)) ? "Roll no. can only have letters, numbers or -."
        : (data.feeType === "paid" && (f.monthlyFee.value === "" || !Number.isInteger(data.monthlyFee) || data.monthlyFee < 0)) ? "Enter the monthly fee as a whole number of rupees."
        : (data.age !== undefined && (!Number.isInteger(data.age) || data.age < 3 || data.age > 100)) ? "Age must be between 3 and 100."
        : (data.dateOfBirth && data.dateOfBirth > todayStr()) ? "Date of birth can't be in the future."
        : "";
    if (problem) {
        setStatus(formError, problem, "error");
        return;
    }

    // Same name, same WhatsApp number and same branch as another student: ask first.
    const twin = duplicateOf(data, editingId);
    const dupKey = twin ? `${twin.id}|${sameName(data.name)}|${phoneDigits(data.phone)}|${data.location}` : "";
    if (twin && dupAllowed !== dupKey) {
        showDuplicate(twin, dupKey);
        return;
    }
    hideDuplicate();

    const saveBtn = $("adFormSave");
    saveBtn.disabled = true;
    setStatus(formError, "Saving…", "info");
    try {
        const existing = editingId ? studentById(editingId) : null;
        let result = "sent";
        if (existing) {
            // Only what was changed is saved, so an edit on another phone is not undone by this one.
            const cleared = Object.fromEntries(FORM_FIELDS.filter((k) => !(k in data) && f[k]).map((k) => [k, null]));
            const patch = patchOf("students", editingId, existing, { ...data, ...cleared });
            const fields = Object.keys(patch.set).filter((k) => k !== "active");
            if (fields.length) {
                result = await saveChange({
                    type: "edit", studentId: editingId, name: data.name, parts: [patch],
                    label: `Changed ${fields.map((k) => FIELD_NAMES[k] || k).join(", ")}`
                });
            }
        } else {
            const id = doc(collection(db, "students")).id;
            result = await saveChange({ type: "add", studentId: id, name: data.name, label: "New student", parts: [{ op: "create", kind: "students", id, after: data }] });
        }
        await loadStudents();
        closeDrawer();
        setStatus(appStatus, `${data.name} ${existing ? "updated" : "added"}.${notSentNote(result)}`, "ok");
        renderStudents();
    } catch (error) {
        setStatus(formError, friendlyError(error), "error");
    } finally {
        saveBtn.disabled = false;
    }
});

// ---------- Attendance tab ----------
const attDateEl = $("adAttDate");
const attLocationEl = $("adAttLocation");
fillSelect(attLocationEl, LOCATIONS);
attDateEl.value = todayStr();
attDateEl.max = todayStr();
let attPresent = new Set();
let attBefore = new Set(); // as it was when the class was opened: only the differences are saved
let attDirty = false;
let attLoadToken = 0;

// Only regular students are listed. Irregular and discontinued students stay in
// the database and come back here when they are marked regular again.
function attStudents() {
    return students.filter((s) => s.location === attLocationEl.value && statusOf(s) === "regular");
}

function renderAttendance() {
    const list = attStudents();
    const term = $("adAttSearch").value.trim().toLowerCase();
    const shownList = list.filter((s) => matchesSearch(s, term));
    $("adAttList").replaceChildren(...shownList.map((s) => {
        const btn = el("button", "ad-att-item");
        btn.type = "button";
        btn.setAttribute("aria-pressed", String(attPresent.has(s.id)));
        btn.append(el("span", "ad-att-tick", "✓"), el("span", "ad-att-name", s.name));
        const sub = [s.rollNo && `#${s.rollNo}`, s.batch].filter(Boolean).join(" · ");
        if (sub) btn.append(el("small", "", sub));
        btn.addEventListener("click", () => {
            if (attPresent.has(s.id)) attPresent.delete(s.id);
            else attPresent.add(s.id);
            attDirty = true;
            renderAttendance();
        });
        return btn;
    }));
    $("adAttEmpty").hidden = shownList.length > 0;
    $("adAttEmpty").textContent = list.length ? "No student matches the search." : "No regular students at this branch.";
    const present = list.filter((s) => attPresent.has(s.id)).length;
    $("adAttSummary").textContent = `${present} present · ${list.length - present} absent`;
    $("adAttSave").disabled = !list.length;
    if (attDirty) $("adAttSaved").textContent = "Not saved yet";
}

async function loadAttendanceSheet() {
    if (attDirty && !confirm("You have attendance that is not saved. Discard it?")) return;
    const token = ++attLoadToken;
    attDirty = false;
    attPresent = new Set();
    attBefore = new Set();
    $("adAttSaved").textContent = "Loading…";
    renderAttendance();
    try {
        const id = `${attDateEl.value}_${attLocationEl.value}`;
        const { snap, known } = await offline.readClass(doc(db, "attendance", id));
        if (token !== attLoadToken) return;
        const present = snap?.exists() && Array.isArray(snap.data().present) ? snap.data().present : [];
        attBefore = new Set(present);
        // Taps made while it was loading are kept on top of what was saved.
        attPresent = attDirty ? new Set([...present, ...attPresent]) : new Set(present);
        $("adAttSaved").textContent = offline.waiting()[id] ? "Saved on this phone, not sent yet"
            : !known ? "No internet: cannot check if this class was already marked"
                : snap.exists() ? "Saved earlier – you can change it" : "Not taken yet for this class";
        renderAttendance();
    } catch (error) {
        $("adAttSaved").textContent = "";
        setStatus(appStatus, friendlyError(error), "error");
    }
}
attDateEl.addEventListener("change", loadAttendanceSheet);
$("adAttSearch").addEventListener("input", renderAttendance);
function shiftAttDate(days) {
    const d = new Date(`${attDateEl.value || todayStr()}T12:00:00`);
    d.setDate(d.getDate() + days);
    const next = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    if (next > todayStr()) return;
    attDateEl.value = next;
    loadAttendanceSheet();
}
$("adAttPrev").addEventListener("click", () => shiftAttDate(-1));
$("adAttNext").addEventListener("click", () => shiftAttDate(1));
attLocationEl.addEventListener("change", loadAttendanceSheet);
$("adAttAll").addEventListener("click", () => { attStudents().forEach((s) => attPresent.add(s.id)); attDirty = true; renderAttendance(); });
$("adAttNone").addEventListener("click", () => { attStudents().forEach((s) => attPresent.delete(s.id)); attDirty = true; renderAttendance(); });

// Adds and removes only the marks that changed, so two phones marking the same class do not
// wipe out each other's marks.
function writeClass({ date, location, added, removed }) {
    const batch = newBatch(db);
    const r = doc(db, "attendance", `${date}_${location}`);
    batch.set(r, { date, location, present: arrayUnion(...added), updatedAt: serverTimestamp() }, { merge: true });
    if (removed.length) batch.update(r, { present: arrayRemove(...removed), updatedAt: serverTimestamp() });
    return batch.commit();
}

$("adAttSave").addEventListener("click", async () => {
    const date = attDateEl.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > todayStr()) {
        setStatus(appStatus, "Choose a valid class date (not in the future).", "error");
        return;
    }
    const location = attLocationEl.value;
    // Marks for students who are not listed now (e.g. marked irregular since) stay as they are.
    const entry = { date, location,
        added: [...attPresent].filter((id) => !attBefore.has(id)),
        removed: [...attBefore].filter((id) => !attPresent.has(id)) };
    const btn = $("adAttSave");
    btn.disabled = true;
    try {
        const result = await offline.saveClass(`${date}_${location}`, entry, writeClass);
        attBefore = new Set(attPresent);
        attendanceCache.delete(date.slice(0, 7));
        locationAttendanceCache.clear();
        attDirty = false;
        if (result === "waiting") {
            $("adAttSaved").textContent = "Saved on this phone, not sent yet";
            setStatus(appStatus, offline.canKeep()
                ? "Saved on this phone. Open this page when you have internet to send it."
                : "Not sent yet, and this browser cannot keep it. Leave this page open until the internet is back.", offline.canKeep() ? "ok" : "error");
            return;
        }
        $("adAttSaved").textContent = `Saved ✓ ${dateLabel(date)} · ${location}`;
        setStatus(appStatus, "Attendance saved.", "ok");
        if (await runAutoIrregular()) renderAttendance();
    } catch (error) {
        setStatus(appStatus, friendlyError(error), "error");
    } finally {
        btn.disabled = false;
    }
});

// ---------- Fees tab ----------
const feeMonthEl = $("adFeeMonth");
const feeLocationEl = $("adFeeLocation");
const feeShowEl = $("adFeeShow");
fillSelect(feeLocationEl, LOCATIONS, { all: "All branches" });
feeMonthEl.value = thisMonth();
const feeSearchEl = $("adFeeSearch");

async function renderFees() {
    const month = feeMonthEl.value || thisMonth();
    const window6 = monthsEnding(month, DUE_WINDOW);
    let feeMaps;
    try {
        feeMaps = await Promise.all(window6.map((m) => feesFor(m)));
    } catch (error) {
        setStatus(appStatus, friendlyError(error), "error");
        return;
    }
    const fees = feeMaps[feeMaps.length - 1];
    const dueOf = (s) => duesOf(s, window6, feeMaps);
    const place = feeLocationEl.value;
    // Regular paid students only; anyone who already paid this month is shown too.
    const inMonth = students.filter((s) => ((statusOf(s) === "regular" && !isFree(s)) || fees.has(s.id)) && (!place || s.location === place));
    const paidList = inMonth.filter((s) => monthPaid(fees.get(s.id)));
    const collected = inMonth.filter((s) => fees.has(s.id)).reduce((sum, s) => sum + Number(fees.get(s.id).amount || 0), 0);
    // Everything still owed over the last 6 months (part payments count their balance).
    const pending = inMonth.reduce((sum, s) => sum + owedTotal(dueOf(s)), 0);

    const stat = (label, value, tone) => {
        const box = el("div", `ad-stat ${tone || ""}`);
        box.append(el("span", "", label), el("strong", "", value));
        return box;
    };
    $("adFeeStats").replaceChildren(
        stat("Paid", `${paidList.length} / ${inMonth.length}`),
        stat("Collected", rupees(collected), "is-ok"),
        stat("Pending (6 mo)", rupees(pending), pending ? "is-warn" : "")
    );

    const show = feeShowEl.value;
    const term = feeSearchEl.value.trim().toLowerCase();
    const rows = inMonth.filter((s) => (show === "all" || (show === "paid") === monthPaid(fees.get(s.id))) && matchesSearch(s, term));
    // Not paid first; paid students are grouped at the end.
    const unpaidRows = rows.filter((s) => !monthPaid(fees.get(s.id)));
    const paidRows = rows.filter((s) => monthPaid(fees.get(s.id)));
    const weekAgo = daysAgo(7);
    const recentOf = (s) => window6.map((m, i) => feeMaps[i].get(s.id) && { month: m, amount: feeMaps[i].get(s.id).amount, paidOn: feeMaps[i].get(s.id).paidOn })
        .filter((r) => r && r.paidOn >= weekAgo);
    const card = (s) => feeRow(s, fees.get(s.id), month, dueOf(s), recentOf(s));
    $("adFeeList").replaceChildren(
        ...(unpaidRows.length && paidRows.length ? [el("h3", "ad-list-divider", `Not paid · ${unpaidRows.length}`)] : []),
        ...unpaidRows.map(card),
        ...(paidRows.length && unpaidRows.length ? [el("h3", "ad-list-divider", `Paid · ${paidRows.length}`)] : []),
        ...paidRows.map(card));
    $("adFeeEmpty").hidden = rows.length > 0;
    $("adFeeEmpty").textContent = inMonth.length ? "No student matches." : "No students to show.";
}

// WhatsApp messages on the Monthly Fees page.
// Each message is in English, then Tamil below it.
const GPAY_NUMBER = SITE.gpayNumber;
const TAMIL_MONTHS = ["ஜனவரி", "பிப்ரவரி", "மார்ச்", "ஏப்ரல்", "மே", "ஜூன்",
    "ஜூலை", "ஆகஸ்ட்", "செப்டம்பர்", "அக்டோபர்", "நவம்பர்", "டிசம்பர்"];
const longMonth = (m) => monthLabel(m).split(" ")[0];              // "December"
const tamilMonthOf = (m) => TAMIL_MONTHS[Number(m.slice(5, 7)) - 1];
const joinList = (items, and) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${and} ${items[items.length - 1]}`);

// Payments recorded in the last 7 days count as "just received".
function daysAgo(n) {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// recent: [{ month, amount }] paid in the last 7 days; due: unpaid months, oldest first.
function feeMessage(s, fee, month, due = [], recent = []) {
    const fee1 = Number(s.monthlyFee || 0);
    const howToPay = `Please give the fees with your child on the next class, or you can pay through GPay to ${GPAY_NUMBER} and share the screenshot.`;
    const howToPayTa = `அடுத்த வகுப்பிற்கு வரும்போது உங்கள் குழந்தையிடம் கட்டணத்தைக் கொடுத்து அனுப்பவும், அல்லது ${GPAY_NUMBER} என்ற எண்ணிற்கு GPay மூலம் செலுத்தி, அதன் ஸ்கிரீன்ஷாட்டை அனுப்பவும்.`;
    const list = (dues, name, balance) => dues.map((d) => `• ${name(d.month)} – ${rupees(d.owed)}${d.record ? ` ${balance}` : ""}`).join("\n");
    const total = (dues) => rupees(owedTotal(dues));
    let en;
    let ta;

    if (due.length && recent.length) {
        // Part paid: what was received, then each month still remaining.
        const got = rupees(recent.reduce((sum, r) => sum + Number(r.amount || 0), 0));
        const paidMonths = recent.map((r) => r.month);
        en = [`Hi, we received ${got} for ${s.name}'s fees for ${joinList(paidMonths.map(longMonth), "and")}. Thank you!`,
            `Still pending:\n${list(due, longMonth, "(balance)")}`,
            `Total pending: ${total(due)}`,
            `Please give the balance with your child on the next class, or pay through GPay to ${GPAY_NUMBER} and share the screenshot.`];
        ta = [`வணக்கம், ${s.name} – ${paidMonths.map(tamilMonthOf).join(", ")} மாத கட்டணம் ${got} பெற்றுக்கொண்டோம். நன்றி!`,
            `இன்னும் நிலுவையில் உள்ளவை:\n${list(due, tamilMonthOf, "(மீதி)")}`,
            `மொத்த நிலுவை: ${total(due)}`,
            `மீதமுள்ள கட்டணத்தை அடுத்த வகுப்பிற்கு உங்கள் குழந்தையிடம் கொடுத்து அனுப்பவும், அல்லது ${GPAY_NUMBER} என்ற எண்ணிற்கு GPay மூலம் செலுத்தி, அதன் ஸ்கிரீன்ஷாட்டை அனுப்பவும்.`];
    } else if (due.length > 1) {
        // Several months pending: each month and the total.
        en = [`Hi, ${s.name}'s fees are pending for ${due.length} months:\n${list(due, longMonth, "(balance)")}`,
            `Total pending: ${total(due)}`, howToPay];
        ta = [`வணக்கம், ${s.name} – ${due.length} மாத கட்டணம் நிலுவையில் உள்ளது:\n${list(due, tamilMonthOf, "(மீதி)")}`,
            `மொத்த நிலுவை: ${total(due)}`, howToPayTa];
    } else if (due.length && due[0].record) {
        // One month, part paid: the balance.
        const d = due[0];
        en = [`Your ${longMonth(d.month)} month fees balance of ${rupees(d.owed)} for ${s.name} is pending to pay `
            + `(paid ${rupees(d.record.amount)} of ${rupees(d.record.due)}). ${howToPay}`];
        ta = [`${s.name} – ${tamilMonthOf(d.month)} மாத கட்டணம் ${rupees(d.record.due)} இல் ${rupees(d.record.amount)} பெற்றுக்கொண்டோம். `
            + `மீதி ${rupees(d.owed)} இன்னும் செலுத்தப்படவில்லை. ${howToPayTa}`];
    } else if (due.length || !fee) {
        const m = due[0]?.month || month;
        en = [`Your ${longMonth(m)} month fees of ${rupees(fee1)} for ${s.name} is pending to pay. ${howToPay}`];
        ta = [`${s.name} – ${tamilMonthOf(m)} மாத கட்டணம் ${rupees(fee1)} இன்னும் செலுத்தப்படவில்லை. ${howToPayTa}`];
    } else {
        // All paid. If several months were paid together this week, name them all.
        const paid = recent.length > 1 ? recent : [{ month, amount: fee.amount }];
        const amount = rupees(paid.reduce((sum, r) => sum + Number(r.amount || 0), 0));
        const months = paid.map((r) => r.month);
        en = [`Fees received for ${s.name} for ${joinList(months.map(longMonth), "and")} month, amount ${amount}, and bill given to your child. Thank you!`];
        ta = [`${s.name} – ${months.map(tamilMonthOf).join(", ")} மாத கட்டணம் ${amount} பெற்றுக்கொண்டோம். அதற்கான ரசீது உங்கள் குழந்தையிடம் கொடுக்கப்பட்டுள்ளது. நன்றி!`];
    }
    return [...en, ...ta, `– ${SITE.signature}`].join("\n\n");
}

// Split one payment over the months owed, oldest first.
// ₹900 at ₹300/month against 5 months due pays the 3 oldest; the 2 latest stay due.
// Returns { parts: [{ month, add, record, owed }], short } where short is the
// last part when it does not cover that month in full.
function splitPayment(value, dues) {
    const parts = [];
    let left = value;
    for (const d of dues) {
        if (left <= 0) break;
        const add = Math.min(left, d.owed);
        parts.push({ ...d, add });
        left -= add;
    }
    if (!parts.length && dues.length) parts.push({ ...dues[0], add: 0 }); // ₹0: waive the oldest month
    if (left > 0 && parts.length) parts[parts.length - 1].add += left;   // paid more than owed
    const last = parts[parts.length - 1];
    return { parts, short: last && last.add > 0 && last.add < last.owed ? last : null };
}

function feeRow(s, fee, month, due, recent = []) {
    const paidInFull = monthPaid(fee);
    const notSent = offline.unsentFee("fees", `${s.id}_${month}`) ? " · not sent yet" : "";
    const row = el("div", `ad-fee-row ${paidInFull ? "is-paid" : fee ? "is-partial" : ""}`);
    const head = el("div", "ad-fee-head");
    const who = el("div", "ad-fee-who");
    who.append(el("strong", "", s.name),
        el("small", "", [s.rollNo && `#${s.rollNo}`, s.location, `${rupees(s.monthlyFee)}/month`, !s.phone && "no phone"].filter(Boolean).join(" · ")));
    head.append(who);
    const bar = el("div", "ad-fee-bar");
    const contact = el("div", "ad-fee-contact");
    if (s.phone) contact.append(phoneLinks(s.phone, { showNumber: false, message: feeMessage(s, fee, month, due, recent) }));
    bar.append(contact);
    const dueBadge = () => {
        const b = el("span", "ad-badge ad-badge-due", `${due.length} ${due.length === 1 ? "month" : "months"} due · ${rupees(owedTotal(due))}`);
        b.title = `Not paid: ${due.map((d) => shortMonth(d.month)).join(", ")}`;
        return b;
    };
    const undoButton = () => {
        const undo = el("button", "ad-btn ad-btn-ghost ad-btn-small", "Undo");
        undo.type = "button";
        undo.addEventListener("click", async () => {
            if (undoUnsent("fees", `${s.id}_${month}`)) return;
            if (!confirm(`Mark ${s.name}'s ${monthLabel(month)} fee as NOT paid?`)) return;
            undo.disabled = true;
            try {
                const result = await saveChange({
                    type: "unpay", studentId: s.id, name: s.name, label: `${shortMonth(month)} fee undone (${rupees(fee.amount)})`,
                    parts: [{ op: "fee", kind: "fees", id: `${s.id}_${month}`, slot: month, before: fee, after: null }]
                });
                if (result === "waiting") setStatus(appStatus, `${s.name}: ${shortMonth(month)} marked not paid.${notSentNote(result)}`, "ok");
                feeCache.delete(month); // load the month again, so the copy on this phone is right too
                historyCache.delete(s.id);
                renderFees();
            } catch (error) {
                feeProblem(error, renderFees);
                undo.disabled = false;
            }
        });
        return undo;
    };
    // "Collect ₹X" opens the amount and the Cash / UPI / Bank buttons.
    let pay = null;
    const collectButton = (dues) => {
        const b = el("button", "ad-btn ad-btn-primary ad-collect", `Collect ${rupees(owedTotal(dues))}`);
        b.type = "button";
        b.setAttribute("aria-expanded", "false");
        pay = payForm(s, dues);
        pay.hidden = true;
        b.addEventListener("click", () => {
            pay.hidden = !pay.hidden;
            b.setAttribute("aria-expanded", String(!pay.hidden));
            b.textContent = pay.hidden ? `Collect ${rupees(owedTotal(dues))}` : "Close";
            b.classList.toggle("ad-btn-primary", pay.hidden);
            b.classList.toggle("ad-btn-ghost", !pay.hidden);
        });
        return b;
    };

    if (paidInFull) {
        head.append(el("span", "ad-badge ad-badge-ok", `Paid ${rupees(fee.amount)}`));
        bar.append(el("span", "ad-sub ad-fee-when", `${fee.method} · ${dateLabel(fee.paidOn)}${notSent}`), undoButton());
        // Paid this month but older months still due: show them and let them be paid here.
        if (due.length) {
            head.append(dueBadge());
            bar.append(collectButton(due));
        }
    } else {
        if (!due.length) due = [{ month, owed: fee ? feeBalance(fee) : Number(s.monthlyFee || 0), record: fee || null }];
        if (due.length > 1) head.append(dueBadge());
        else if (fee) head.append(el("span", "ad-badge ad-badge-amber", `Balance ${rupees(feeBalance(fee))}`));
        else head.append(el("span", "ad-badge ad-badge-warn", "Not paid"));
        if (fee) {
            who.append(el("small", "ad-fee-part", `Paid ${rupees(fee.amount)} of ${rupees(fee.due)} · ${fee.method} · ${dateLabel(fee.paidOn)}${notSent}`));
            bar.append(undoButton());
        }
        bar.append(collectButton(due));
    }
    // Status badges stack in the card's top-right corner.
    const flags = el("div", "ad-fee-flags");
    flags.append(...head.querySelectorAll(":scope > .ad-badge"));
    head.append(flags);
    row.append(head, bar);
    if (pay) row.append(pay);
    row.append(feeHistory(s, month));
    return row;
}

// Amount, then Cash / UPI / Bank: tapping how they paid saves it. The amount starts at the total due.
function payForm(s, due, { onDone = renderFees } = {}) {
    const fee = Number(s.monthlyFee || 0);
    const amount = el("input", "ad-input ad-input-amount");
    amount.type = "number";
    amount.min = "0";
    amount.step = "1";
    amount.value = String(owedTotal(due) || "");
    amount.inputMode = "numeric";
    amount.setAttribute("aria-label", `Amount paid by ${s.name}`);
    const box = el("div", "ad-pay");
    const amountLabel = el("label", "ad-pay-amount");
    amountLabel.append(el("span", "", "Amount ₹"), amount);
    const methods = el("div", "ad-pay-methods");
    const buttons = PAY_METHODS.map((m) => {
        const b = el("button", "ad-btn ad-pay-method", m);
        b.type = "button";
        b.addEventListener("click", () => save(m));
        return b;
    });
    methods.append(...buttons);
    box.append(amountLabel, el("span", "ad-sub ad-pay-hint", "Tap how they paid to save:"), methods);
    const method = { value: "" };
    const pay = { set disabled(v) { buttons.forEach((b) => { b.disabled = v; }); } };
    async function save(chosen) {
        method.value = chosen;
        const value = Number(amount.value);
        if (amount.value === "" || !Number.isInteger(value) || value < 0) {
            setStatus(appStatus, "Enter the amount as a whole number of rupees.", "error");
            amount.focus();
            return;
        }
        const { parts, short } = splitPayment(value, due);
        let keepBalance = false;
        if (short) {
            // Less than that month needs: part payment, or the full (reduced) fee?
            const full = parts.slice(0, -1).map((p) => shortMonth(p.month));
            const left = short.owed - short.add;
            keepBalance = confirm(`${s.name}: ${full.length ? `${rupees(value)} pays ${joinList(full, "and")} in full. The remaining ` : ""}`
                + `${rupees(short.add)} is less than ${longMonth(short.month)}'s ${rupees(short.owed)}.\n\n`
                + `Is this a part payment for ${longMonth(short.month)}?\n\n`
                + `OK = Yes, keep ${rupees(left)} as balance to pay\n`
                + `Cancel = No, count ${longMonth(short.month)} as fully paid`);
        } else if (due.length > 1) {
            const paidMonths = parts.map((p) => shortMonth(p.month));
            const rest = due.slice(parts.length);
            if (!confirm(`${s.name}: ${rupees(value)} will be marked paid for ${joinList(paidMonths, "and")}.`
                + (rest.length ? `\n\nStill due: ${joinList(rest.map((d) => shortMonth(d.month)), "and")} (${rupees(owedTotal(rest))}).` : "\n\nNothing will be left due."))) return;
        }
        pay.disabled = true;
        const paidOn = todayStr();
        try {
            const records = parts.map((p) => {
                const r = { studentId: s.id, month: p.month, amount: Number(p.record?.amount || 0) + p.add, method: method.value, paidOn };
                const fullFee = p.record?.due ?? fee;
                // Keep the full fee while a balance is left; otherwise the month is paid.
                if (p === short ? keepBalance : (Number.isInteger(p.record?.due) && r.amount < fullFee)) r.due = fullFee;
                return r;
            });
            const result = await saveChange({
                type: "pay", studentId: s.id, name: s.name, amount: value, method: method.value, on: paidOn,
                label: joinList(records.map((r) => shortMonth(r.month)), "and"),
                parts: records.map((r, i) => ({ op: "fee", kind: "fees", id: `${s.id}_${r.month}`, slot: r.month, before: parts[i].record || null, after: r }))
            });
            for (const r of records) (await feesFor(r.month)).set(s.id, r);
            historyCache.delete(s.id);
            const paidMonths = records.filter((r) => !r.due).map((r) => shortMonth(r.month));
            const partMonth = records.find((r) => r.due);
            const rest = due.slice(parts.length).map((d) => shortMonth(d.month));
            setStatus(appStatus, `${s.name}: `
                + (paidMonths.length ? `fees marked paid for ${joinList(paidMonths, "and")}.` : "")
                + (partMonth ? ` ${shortMonth(partMonth.month)} part paid, balance ${rupees(partMonth.due - partMonth.amount)}.` : "")
                + (rest.length ? ` Still due: ${joinList(rest, "and")}.` : "")
                + notSentNote(result), "ok");
            onDone();
        } catch (error) {
            feeProblem(error, onDone);
            pay.disabled = false;
        }
    }
    return box;
}

// Drop-down at the end of each fee row: attendance and fees for the last 3 months,
// and "Show full history" for every month since the student joined.
//   Oct   6/8 present   Fees paid ₹300
const historyCache = new Map();           // studentId -> Map(month -> fee doc)

async function studentFeeHistory(id) {
    if (historyCache.has(id)) return historyCache.get(id);
    const snap = await offline.readList(`fees of ${id}`, query(collection(db, "fees"), where("studentId", "==", id)));
    const map = new Map(snap.docs.map((d) => [d.data().month, d.data()]));
    addUnsent(map, "fees", (f) => f.studentId === id, "slot");
    historyCache.set(id, map);
    return map;
}

function historyLine(s, m, fee, records) {
    const line = el("div", "ad-history-row");
    const { present, total } = attendanceStats(s, records);
    const label = m.slice(0, 4) === thisMonth().slice(0, 4) ? shortMonth(m) : `${shortMonth(m)} ${m.slice(2, 4)}`;
    line.append(el("span", "ad-history-month", label),
        el("span", "ad-history-att", total ? `${present}/${total} present` : "No classes"));
    if (fee && feeBalance(fee)) line.append(el("span", "ad-badge ad-badge-amber", `Paid ${rupees(fee.amount)} · balance ${rupees(feeBalance(fee))}`));
    else if (fee) line.append(el("span", "ad-badge ad-badge-ok", `Fees paid ${rupees(fee.amount)}`));
    else if (!joinedBy(s, m)) line.append(el("span", "ad-badge ad-badge-muted", "Not joined"));
    else if (!tracked(m)) line.append(el("span", "ad-badge ad-badge-muted", "No record"));
    else if (isFree(s)) line.append(el("span", "ad-badge ad-badge-muted", "Free"));
    else line.append(el("span", "ad-badge ad-badge-warn", "Fees not paid"));
    return line;
}

function feeHistory(s, month) {
    const box = el("details", "ad-fee-history");
    box.append(el("summary", "", "Last 3 months"));
    const list = el("div", "ad-history-list");
    const more = el("button", "ad-btn ad-btn-ghost ad-btn-small ad-history-more", "Show full history");
    more.type = "button";
    box.append(list, more);
    let loaded = false;
    box.addEventListener("toggle", async () => {
        if (!box.open || loaded) return;
        loaded = true;
        list.replaceChildren(el("span", "ad-sub", "Loading…"));
        const months = monthsEnding(month, 3);
        try {
            const [feeMaps, attMaps] = await Promise.all([
                Promise.all(months.map((m) => feesFor(m))),
                Promise.all(months.map((m) => attendanceFor(m)))
            ]);
            list.replaceChildren(...months.map((m, i) => historyLine(s, m, feeMaps[i].get(s.id), attMaps[i])));
        } catch (error) {
            loaded = false;
            list.replaceChildren(el("span", "ad-sub", friendlyError(error)));
        }
    });
    more.addEventListener("click", async () => {
        more.disabled = true;
        more.textContent = "Loading…";
        try {
            const [fees, records] = await Promise.all([studentFeeHistory(s.id), attendanceAt(s.location)]);
            // From the month they joined (or their first payment / class) up to this month.
            const firsts = [
                s.joinDate && String(s.joinDate).slice(0, 7),
                ...fees.keys(),
                ...records.filter((r) => Array.isArray(r.present) && r.present.includes(s.id)).map((r) => r.date.slice(0, 7))
            ].filter((m) => m && m <= month).sort();
            const first = firsts[0] || month;
            const months = [];
            for (let m = first; m <= month; m = nextMonth(m)) months.push(m);
            list.replaceChildren(...months.map((m) => historyLine(s, m, fees.get(m),
                records.filter((r) => r.date.startsWith(m)))));
            box.querySelector("summary").textContent = `Full history · ${months.length} months`;
            more.remove();
        } catch (error) {
            more.disabled = false;
            more.textContent = "Show full history";
            setStatus(appStatus, friendlyError(error), "error");
        }
    });
    return box;
}
feeMonthEl.addEventListener("change", renderFees);
feeSearchEl.addEventListener("input", renderFees);
setupFilters({
    sheet: "adFeeFilters", button: "adFeeFilterBtn", chips: "adFeeChips", onChange: renderFees,
    fields: [{ el: feeLocationEl, def: "" }, { el: feeShowEl, def: "all" }]
});
function shiftFeeMonth(step) {
    const [y, m] = (feeMonthEl.value || thisMonth()).split("-").map(Number);
    const d = new Date(y, m - 1 + step, 1);
    feeMonthEl.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    renderFees();
}
$("adFeePrev").addEventListener("click", () => shiftFeeMonth(-1));
$("adFeeNext").addEventListener("click", () => shiftFeeMonth(1));

// ---------- Belt Fees tab ----------
// Fee to move up one belt at a belt function. White belt students also buy the karate dress.
const DRESS_FEE = 800;
const BELT_STEPS = {
    White: { to: "Yellow", fee: 800, dress: true },
    Yellow: { to: "Orange", fee: 900 },
    Orange: { to: "Green", fee: 1000 },
    Green: { to: "Blue", fee: 1100 }
};
// Belt fees that differ at one location: { location: { fromBelt: fee } }.
// Onangudi: White → Yellow belt is ₹700 (+ dress ₹800 = ₹1,500).
const BELT_LOCATION_FEES = { Onangudi: { White: 700 } };
const TAMIL_BELTS = { White: "வெள்ளை", Yellow: "மஞ்சள்", Orange: "ஆரஞ்சு", Green: "பச்சை", Blue: "நீல" };
const DEFAULT_BELT_EVENT = "2026-12-25";
const beltCache = new Map();        // event date -> Map(studentId -> belt fee doc)
const beltEventEl = $("adBeltEvent");
const beltLocationEl = $("adBeltLocation");
const beltFilterEl = $("adBeltFilter");
const beltShowEl = $("adBeltShow");
beltEventEl.value = DEFAULT_BELT_EVENT;
fillSelect(beltLocationEl, LOCATIONS, { all: "All locations" });
Object.keys(BELT_STEPS).forEach((b) => beltFilterEl.append(new Option(`${b} → ${BELT_STEPS[b].to}`, b)));

// A student with no belt recorded is counted as White.
const currentBelt = (s) => s.belt || "White";
function beltDue(s, { dress } = {}) {
    const step = BELT_STEPS[currentBelt(s)];
    if (!step) return null;
    const withDress = Boolean(step.dress) && dress !== false;
    const fee = BELT_LOCATION_FEES[s.location]?.[currentBelt(s)] ?? step.fee;
    return { from: currentBelt(s), to: step.to, belt: fee, dress: withDress, total: fee + (withDress ? DRESS_FEE : 0) };
}
function beltDueText(due) {
    return due.dress ? `${rupees(due.total)} (dress ${rupees(DRESS_FEE)} + belt ${rupees(due.belt)})` : rupees(due.total);
}

// A part payment saves the full fee in `due`; the rest is still to pay.
// Older records have no `due` and count as fully paid.
const beltBalance = (record) => (record && Number.isInteger(record.due) ? Math.max(record.due - Number(record.amount || 0), 0) : 0);
const beltFullyPaid = (record) => Boolean(record) && beltBalance(record) === 0;

async function beltFeesFor(event) {
    if (beltCache.has(event)) return beltCache.get(event);
    const snap = await offline.readList(`belt fees ${event}`, query(collection(db, "beltFees"), where("event", "==", event)));
    const map = new Map(snap.docs.map((d) => [d.data().studentId, d.data()]));
    addUnsent(map, "beltFees", (f) => f.slot === event, "studentId");
    beltCache.set(event, map);
    return map;
}

// Students not going to a belt function: beltSkips/{date of the function} = { event, students: [ids], updatedAt }.
// It is kept for that one function only; the student's own record does not change.
const beltSkipCache = new Map();    // event date -> Set(studentId)
async function beltSkipsFor(event) {
    if (beltSkipCache.has(event)) return beltSkipCache.get(event);
    try {
        const snap = await offline.readOne(`belt skips ${event}`, doc(db, "beltSkips", event));
        const skips = new Set(snap.exists() ? snap.data().students || [] : []);
        for (const x of offline.unsentSkips(event)) {
            if (x.going) skips.delete(x.studentId);
            else skips.add(x.studentId);
        }
        beltSkipCache.set(event, skips);
        return skips;
    } catch (error) {
        // Rules without beltSkips are still published: the tab works, with nobody removed.
        if (error?.code === "permission-denied") return new Set();
        throw error;
    }
}

function beltSkipButton(s, event, skip) {
    const btn = el("button", "ad-btn ad-btn-ghost ad-btn-small", skip ? "Not going" : "Add back");
    btn.type = "button";
    btn.setAttribute("aria-label", skip ? `${s.name} is not going to this belt function` : `Add ${s.name} back to this belt function`);
    btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
            const result = await saveChange({
                type: "skip", studentId: s.id, name: s.name, label: skip ? "Not going to the belt function" : "Going to the belt function again",
                parts: [{ op: "skip", kind: "beltSkips", id: event, studentId: s.id, going: !skip }]
            });
            const skips = await beltSkipsFor(event);
            if (skip) skips.add(s.id);
            else skips.delete(s.id);
            setStatus(appStatus, skip
                ? `${s.name} removed from this belt function. To undo, choose “Not going” in the list filter.${notSentNote(result)}`
                : `${s.name} is back in this belt function.${notSentNote(result)}`, "ok");
            renderBeltFees();
        } catch (error) {
            setStatus(appStatus, error?.code === "permission-denied"
                ? "Could not save. Publish the latest firestore.rules in Firebase Console, then try again."
                : friendlyError(error), "error");
            btn.disabled = false;
        }
    });
    return btn;
}

async function renderBeltFees() {
    const event = beltEventEl.value || DEFAULT_BELT_EVENT;
    let paid;
    let skips;
    try {
        [paid, skips] = await Promise.all([beltFeesFor(event), beltSkipsFor(event)]);
    } catch (error) {
        setStatus(appStatus, friendlyError(error), "error");
        return;
    }
    const place = beltLocationEl.value;
    const beltFilter = beltFilterEl.value;
    // Regular students who can move up a belt, plus anyone who already paid.
    const everyone = students.filter((s) => ((statusOf(s) === "regular" && beltDue(s)) || paid.has(s.id))
        && (!place || s.location === place)
        && (!beltFilter || (paid.get(s.id)?.fromBelt || currentBelt(s)) === beltFilter));
    // Students marked "Not going" are left out of the list, the totals and the messages.
    const notGoing = (s) => skips.has(s.id) && !paid.has(s.id);
    const list = everyone.filter((s) => !notGoing(s));
    const skipped = everyone.filter(notGoing);
    const paidList = list.filter((s) => beltFullyPaid(paid.get(s.id)));
    const partList = list.filter((s) => beltBalance(paid.get(s.id)) > 0);
    const collected = list.filter((s) => paid.has(s.id)).reduce((sum, s) => sum + Number(paid.get(s.id).amount || 0), 0);
    // Not paid at all, plus the balance of part payments.
    const pending = list.reduce((sum, s) => sum + (paid.has(s.id) ? beltBalance(paid.get(s.id)) : (beltDue(s)?.total || 0)), 0);
    const stat = (label, value, tone) => {
        const box = el("div", `ad-stat ${tone || ""}`);
        box.append(el("span", "", label), el("strong", "", value));
        return box;
    };
    $("adBeltStats").replaceChildren(
        stat(partList.length ? `Paid (${partList.length} part paid)` : "Paid", `${paidList.length} / ${list.length}`),
        stat("Collected", rupees(collected), "is-ok"),
        stat("Pending", rupees(pending), pending ? "is-warn" : "")
    );
    const show = beltShowEl.value;
    // "Not paid" includes part-paid students who still have a balance.
    const rows = show === "skipped" ? skipped
        : list.filter((s) => show === "all" || (show === "paid") === beltFullyPaid(paid.get(s.id)));
    beltShowEl.querySelector('option[value="skipped"]').textContent = `Not going (${skipped.length})`;
    $("adBeltList").replaceChildren(...rows.map((s) => (show === "skipped" ? beltSkippedRow(s, event) : beltRow(s, paid.get(s.id), event))));
    $("adBeltEmpty").hidden = rows.length > 0;
    renderBeltGroupMessages(event, paid, place, skips);
}

// One message per location listing the regular students who still need to pay,
// to send to that location's parents' WhatsApp group.
function beltGroupMessage(location, pending, event, paid) {
    const [y, m, d] = event.split("-").map(Number);
    const dateEn = `${d} ${monthLabel(event.slice(0, 7)).split(" ")[0]} ${y}`;
    const dateTa = `${d} ${TAMIL_MONTHS[m - 1]} ${y}`;
    const lines = pending.map((s, i) => {
        const record = paid.get(s.id);
        if (record) {
            return `${i + 1}. ${s.name} – ${record.toBelt} belt / ${TAMIL_BELTS[record.toBelt] || record.toBelt} பெல்ட் – `
                + `balance ${rupees(beltBalance(record))} (paid ${rupees(record.amount)})`;
        }
        const due = beltDue(s);
        const extra = due.dress ? ` (belt ${rupees(due.belt)} + dress ${rupees(DRESS_FEE)})` : "";
        return `${i + 1}. ${s.name} – ${due.to} belt / ${TAMIL_BELTS[due.to] || due.to} பெல்ட் – ${rupees(due.total)}${extra}`;
    });
    return [
        `Belt function – ${dateEn}\nபெல்ட் விழா – ${dateTa}`,
        `${location} – students who still need to pay belt fees\nபெல்ட் கட்டணம் இன்னும் செலுத்த வேண்டிய மாணவர்கள்:`,
        lines.join("\n"),
        `Total: ${pending.length} ${pending.length === 1 ? "student" : "students"}\nமொத்தம்: ${pending.length} மாணவர்கள்`,
        `Please give the belt fees with your child on the next class, or you can pay through GPay to ${GPAY_NUMBER} and share the screenshot.`,
        `அடுத்த வகுப்பிற்கு வரும்போது பெல்ட் கட்டணத்தை உங்கள் குழந்தையிடம் கொடுத்து அனுப்பவும், அல்லது ${GPAY_NUMBER} என்ற எண்ணிற்கு GPay மூலம் செலுத்தி, அதன் ஸ்கிரீன்ஷாட்டை அனுப்பவும்.`,
        `– ${SITE.signature}`
    ].join("\n\n");
}

// WhatsApp link with no number: WhatsApp asks which chat or group to send it to.
function waShareHref(message) {
    const web = `https://wa.me/?text=${encodeURIComponent(message)}`;
    if (!IS_ANDROID) return web;
    return `intent://send?text=${encodeURIComponent(message)}#Intent;scheme=whatsapp;package=${WA_PACKAGES[waApp()]};S.browser_fallback_url=${encodeURIComponent(web)};end`;
}

function renderBeltGroupMessages(event, paid, place, skips) {
    const box = $("adBeltGroup");
    const places = place ? [place] : LOCATIONS.filter((l) => students.some((s) => s.location === l));
    const cards = places.map((location) => {
        const pending = students.filter((s) => s.location === location && statusOf(s) === "regular" && beltDue(s)
            && !beltFullyPaid(paid.get(s.id)) && (paid.has(s.id) || !skips.has(s.id)));
        const card = el("div", "ad-group-msg");
        card.append(el("strong", "", location),
            el("span", "ad-sub", pending.length ? `${pending.length} still to pay` : "No one left to pay"));
        if (!pending.length) return card;
        const message = beltGroupMessage(location, pending, event, paid);
        const wa = el("a", "ad-btn ad-btn-primary ad-btn-small", "Send list on WhatsApp");
        wa.href = waShareHref(message);
        wa.addEventListener("click", () => { wa.href = waShareHref(message); });
        if (!IS_ANDROID) {
            wa.target = "_blank";
            wa.rel = "noopener";
        }
        const copy = el("button", "ad-btn ad-btn-ghost ad-btn-small", "Copy");
        copy.type = "button";
        copy.addEventListener("click", async () => {
            try {
                await navigator.clipboard.writeText(message);
                copy.textContent = "Copied ✓";
                setTimeout(() => { copy.textContent = "Copy"; }, 2000);
            } catch {
                setStatus(appStatus, "Could not copy. Use “Send list on WhatsApp” instead.", "error");
            }
        });
        const actions = el("div", "ad-group-msg-actions");
        actions.append(wa, copy);
        card.append(actions);
        return card;
    });
    box.replaceChildren(el("h3", "", "Pending list for parents' groups"), ...cards);
}

// WhatsApp messages on the Belt Fees page: English, then Tamil.
function beltMessage(s, record, due, event) {
    const m = Number(event.slice(5, 7));
    const monthName = monthLabel(event.slice(0, 7)).split(" ")[0]; // "December"
    const tamilMonth = TAMIL_MONTHS[m - 1];
    const info = record
        ? { to: record.toBelt, dress: record.dress, total: Math.max(Number(record.due) || 0, Number(record.amount) || 0) }
        : { to: due.to, dress: due.dress, total: due.total };
    // Split the total into belt fee and dress fee for the message.
    const beltPart = info.dress ? Math.max(info.total - DRESS_FEE, 0) : info.total;
    const tamilBelt = TAMIL_BELTS[info.to] || info.to;
    const total = rupees(info.total);
    if (record && beltBalance(record) > 0) {
        const got = rupees(record.amount);
        const left = rupees(beltBalance(record));
        return [
            `We received ${got} for ${s.name}'s ${info.to} belt fees (total ${total}). Balance ${left} is still pending. `
                + `Please give the balance with your child on the next class, or you can pay through GPay to ${GPAY_NUMBER} and share the screenshot.`,
            `${s.name} – ${tamilBelt} பெல்ட் கட்டணம் (மொத்தம் ${total}) இல் ${got} பெற்றுக்கொண்டோம். மீதி ${left} இன்னும் செலுத்தப்படவில்லை. `
                + `மீதமுள்ள கட்டணத்தை அடுத்த வகுப்பிற்கு உங்கள் குழந்தையிடம் கொடுத்து அனுப்பவும், அல்லது ${GPAY_NUMBER} என்ற எண்ணிற்கு GPay மூலம் செலுத்தி, அதன் ஸ்கிரீன்ஷாட்டை அனுப்பவும்.`,
            `– ${SITE.signature}`
        ].join("\n\n");
    }
    if (record) {
        return [
            info.dress
                ? `${s.name}'s ${info.to} belt fees ${rupees(beltPart)} and karate dress fees ${rupees(DRESS_FEE)} received, total ${total}. Thank you!`
                : `${s.name}'s ${info.to} belt fees ${total} received. Thank you!`,
            info.dress
                ? `${s.name} – ${tamilBelt} பெல்ட் கட்டணம் ${rupees(beltPart)} மற்றும் கராத்தே உடை கட்டணம் ${rupees(DRESS_FEE)}, மொத்தம் ${total} பெற்றுக்கொண்டோம். நன்றி!`
                : `${s.name} – ${tamilBelt} பெல்ட் கட்டணம் ${total} பெற்றுக்கொண்டோம். நன்றி!`,
            `– ${SITE.signature}`
        ].join("\n\n");
    }
    const bill = info.dress
        ? ` (${info.to} belt fees ${rupees(beltPart)} + karate dress fees ${rupees(DRESS_FEE)})`
        : ` (${info.to} belt fees)`;
    const tamilBill = info.dress
        ? ` (${tamilBelt} பெல்ட் கட்டணம் ${rupees(beltPart)} + கராத்தே உடை கட்டணம் ${rupees(DRESS_FEE)})`
        : ` (${tamilBelt} பெல்ட் கட்டணம்)`;
    return [
        `Your ${monthName} month belt fees for ${s.name} is still pending. You need to pay ${total}${bill}. `
            + `Please give the fees with your child on the next class, or you can pay through GPay to ${GPAY_NUMBER} and share the screenshot.`,
        `${s.name} – ${tamilMonth} மாத பெல்ட் கட்டணம் இன்னும் செலுத்தப்படவில்லை. நீங்கள் செலுத்த வேண்டிய தொகை ${total}${tamilBill}. `
            + `அடுத்த வகுப்பிற்கு வரும்போது உங்கள் குழந்தையிடம் கட்டணத்தைக் கொடுத்து அனுப்பவும், அல்லது ${GPAY_NUMBER} என்ற எண்ணிற்கு GPay மூலம் செலுத்தி, அதன் ஸ்கிரீன்ஷாட்டை அனுப்பவும்.`,
        `– ${SITE.signature}`
    ].join("\n\n");
}

function beltRow(s, record, event) {
    const balance = beltBalance(record);
    const row = el("div", `ad-fee-row ${record ? (balance ? "is-partial" : "is-paid") : ""}`);
    const who = el("div", "ad-fee-who");
    const due = beltDue(s);
    const details = el("small");
    const phoneSlot = el("span");
    who.append(el("strong", "", s.name), details, phoneSlot);
    const showDetails = (d) => {
        const step = record ? `${record.fromBelt} → ${record.toBelt}` : `${d.from} → ${d.to}${s.belt ? "" : " (no belt set)"}`;
        details.textContent = `${s.location} · ${step}${record ? "" : ` · ${beltDueText(d)}`}`;
        if (s.phone) phoneSlot.replaceChildren(phoneLinks(s.phone, { message: beltMessage(s, record, d, event), waText: "WhatsApp" }));
        else details.append(" · no phone");
    };
    showDetails(due);
    const action = el("div", "ad-fee-action");

    if (record) {
        const notSent = offline.unsentFee("beltFees", `${event}_${s.id}`) ? " · not sent yet" : "";
        action.append(balance
            ? el("span", "ad-badge ad-badge-amber", `Part paid ${rupees(record.amount)} · Balance ${rupees(balance)}${notSent}`)
            : el("span", "ad-badge ad-badge-ok",
                `Paid ${rupees(record.amount)}${record.dress ? " · with dress" : ""} · ${record.method} · ${dateLabel(record.paidOn)}${notSent}`));
        const undo = el("button", "ad-btn ad-btn-ghost ad-btn-small", "Undo");
        undo.type = "button";
        undo.addEventListener("click", async () => {
            if (undoUnsent("beltFees", `${event}_${s.id}`)) return;
            if (!confirm(`Mark ${s.name}'s belt fee as NOT paid?${balance ? ` This removes the ${rupees(record.amount)} already paid.` : ""}`)) return;
            undo.disabled = true;
            try {
                const result = await saveChange({
                    type: "unpay", studentId: s.id, name: s.name, label: `Belt fee undone (${rupees(record.amount)})`,
                    parts: [{ op: "fee", kind: "beltFees", id: `${event}_${s.id}`, slot: event, before: record, after: null }]
                });
                if (result === "waiting") setStatus(appStatus, `${s.name}: belt fee marked not paid.${notSentNote(result)}`, "ok");
                beltCache.delete(event);
                renderBeltFees();
            } catch (error) {
                feeProblem(error, renderBeltFees);
                undo.disabled = false;
            }
        });
        action.append(undo);
        if (balance) action.append(...beltBalanceForm(s, record, event, balance));
    } else {
        let current = due;
        const amount = el("input", "ad-input ad-input-amount");
        amount.type = "number";
        amount.min = "0";
        amount.step = "1";
        amount.value = due.total;
        amount.setAttribute("aria-label", `Amount paid by ${s.name}`);
        action.append(el("span", "ad-badge ad-badge-warn", "Not paid"));
        if (BELT_STEPS[due.from].dress) {
            // Untick if the student already has a karate dress.
            const label = el("label", "ad-check ad-belt-dress");
            const box = el("input");
            box.type = "checkbox";
            box.checked = true;
            label.append(box, ` Dress ${rupees(DRESS_FEE)}`);
            box.addEventListener("change", () => {
                current = beltDue(s, { dress: box.checked });
                amount.value = current.total;
                showDetails(current);
            });
            action.append(label);
        }
        const method = el("select", "ad-input ad-input-method");
        method.setAttribute("aria-label", "Payment method");
        PAY_METHODS.forEach((m) => method.append(new Option(m, m)));
        const pay = el("button", "ad-btn ad-btn-primary ad-btn-small", "Mark paid");
        pay.type = "button";
        pay.addEventListener("click", async () => {
            const value = Number(amount.value);
            if (amount.value === "" || !Number.isInteger(value) || value < 0) {
                setStatus(appStatus, "Enter the amount as a whole number of rupees.", "error");
                amount.focus();
                return;
            }
            // Less than the fee: ask whether the rest is still to be paid.
            let fullFee = value;
            if (value < current.total) {
                const left = current.total - value;
                const partial = confirm(`${s.name} paid ${rupees(value)}, but the belt fee is ${rupees(current.total)}.\n\n`
                    + `Is this a part payment?\n\nOK = Yes, keep ${rupees(left)} as balance to pay\n`
                    + `Cancel = No, ${rupees(value)} is the full amount`);
                if (partial) fullFee = current.total;
            }
            pay.disabled = true;
            const data = {
                studentId: s.id, event, fromBelt: current.from, toBelt: current.to, dress: current.dress,
                amount: value, due: fullFee, method: method.value, paidOn: todayStr()
            };
            try {
                const result = await saveChange({
                    type: "pay", studentId: s.id, name: s.name, amount: value, method: data.method, on: data.paidOn, label: "belt fee",
                    parts: [{ op: "fee", kind: "beltFees", id: `${event}_${s.id}`, slot: event, before: null, after: data }]
                });
                (await beltFeesFor(event)).set(s.id, data);
                setStatus(appStatus, fullFee > value
                    ? `${s.name}: ${rupees(value)} saved. Balance ${rupees(fullFee - value)} still to pay.${notSentNote(result)}`
                    : `${s.name}: belt fee marked paid.${notSentNote(result)}`, "ok");
                renderBeltFees();
            } catch (error) {
                feeProblem(error, renderBeltFees);
                pay.disabled = false;
            }
        });
        action.append(amount, method, pay, beltSkipButton(s, event, true));
    }
    row.append(who, action);
    return row;
}
// A student removed from this function, with a button to add them back.
function beltSkippedRow(s, event) {
    const row = el("div", "ad-fee-row is-skipped");
    const who = el("div", "ad-fee-who");
    const due = beltDue(s);
    who.append(el("strong", "", s.name), el("small", "", `${s.location} · ${due.from} → ${due.to}`));
    const action = el("div", "ad-fee-action");
    action.append(el("span", "ad-badge", "Not going"), beltSkipButton(s, event, false));
    row.append(who, action);
    return row;
}
// Pay the rest of a part-paid belt fee. The amount starts at the balance.
function beltBalanceForm(s, record, event, balance) {
    const amount = el("input", "ad-input ad-input-amount");
    amount.type = "number";
    amount.min = "1";
    amount.step = "1";
    amount.value = String(balance);
    amount.setAttribute("aria-label", `Balance paid by ${s.name}`);
    const method = el("select", "ad-input ad-input-method");
    method.setAttribute("aria-label", "Payment method");
    PAY_METHODS.forEach((m) => method.append(new Option(m, m)));
    const pay = el("button", "ad-btn ad-btn-primary ad-btn-small", "Add payment");
    pay.type = "button";
    pay.addEventListener("click", async () => {
        const value = Number(amount.value);
        if (amount.value === "" || !Number.isInteger(value) || value <= 0) {
            setStatus(appStatus, "Enter the amount as a whole number of rupees.", "error");
            amount.focus();
            return;
        }
        pay.disabled = true;
        const total = Number(record.amount || 0) + value;
        const data = { ...record, amount: total, method: method.value, paidOn: todayStr() };
        delete data.updatedAt; // set again when it is sent
        try {
            const result = await saveChange({
                type: "pay", studentId: s.id, name: s.name, amount: value, method: data.method, on: data.paidOn, label: "belt fee balance",
                parts: [{ op: "fee", kind: "beltFees", id: `${event}_${s.id}`, slot: event, before: record, after: data }]
            });
            (await beltFeesFor(event)).set(s.id, data);
            const left = beltBalance(data);
            setStatus(appStatus, left ? `${s.name}: ${rupees(value)} added. Balance ${rupees(left)} still to pay.${notSentNote(result)}`
                : `${s.name}: belt fee fully paid (${rupees(total)}).${notSentNote(result)}`, "ok");
            renderBeltFees();
        } catch (error) {
            feeProblem(error, renderBeltFees);
            pay.disabled = false;
        }
    });
    return [amount, method, pay];
}
[beltEventEl, beltLocationEl, beltFilterEl, beltShowEl].forEach((c) => c.addEventListener("change", renderBeltFees));

// ---------- sign in / admin check ----------
// Admins sign in with a mobile number and password. Firebase Authentication
// (Email/Password provider) stores the password securely; the mobile number is
// turned into the account's login name: <10-digit number>@admin.dma-silambam.firebaseapp.com
const ADMIN_LOGIN_DOMAIN = "admin.dma-silambam.firebaseapp.com";
const gateEl = $("adGate");
const appEl = $("adApp");
const gateStatus = $("adGateStatus");
const loginForm = $("adLoginForm");
const mobileEl = $("adMobile");
const passwordEl = $("adPassword");
const showPasswordBtn = $("adShowPassword");

// Accepts "98765 43210", "+91 98765 43210", "09876543210" → "9876543210".
function normaliseMobile(value) {
    let digits = String(value).replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
    return /^[6-9]\d{9}$/.test(digits) ? digits : "";
}
const mobileFromEmail = (email) => (email && email.endsWith(`@${ADMIN_LOGIN_DOMAIN}`) ? `+91 ${email.split("@")[0]}` : email || "");

function describeLoginError(error) {
    const code = error?.code || "";
    if (["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email"].includes(code)) {
        return "Mobile number or password is wrong.";
    }
    if (code === "auth/too-many-requests") return "Too many tries. Wait a few minutes and try again.";
    if (code === "auth/user-disabled") return "This admin account has been turned off.";
    if (code === "auth/operation-not-allowed") return "Email/Password sign-in is not enabled in Firebase Authentication yet.";
    if (code === "auth/network-request-failed") return "Could not connect. Check your internet and try again.";
    // Firebase sends this code with stray punctuation, so match the start.
    if (code.startsWith("auth/permission-denied-on-the-service") || code.startsWith("auth/requests-from-referer")) {
        return "Firebase blocked sign-in from this website address. In Google Cloud Console → APIs & Services → Credentials, add this site to the API key's allowed websites.";
    }
    console.error(error);
    return "Could not sign in. Please try again.";
}

showPasswordBtn.addEventListener("click", () => {
    const show = passwordEl.type === "password";
    passwordEl.type = show ? "text" : "password";
    showPasswordBtn.textContent = show ? "Hide" : "Show";
    showPasswordBtn.setAttribute("aria-pressed", String(show));
});

loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const mobile = normaliseMobile(mobileEl.value);
    if (!mobile) {
        setStatus(gateStatus, "Enter a valid 10-digit mobile number.", "error");
        mobileEl.focus();
        return;
    }
    if (!passwordEl.value) {
        setStatus(gateStatus, "Enter the password.", "error");
        passwordEl.focus();
        return;
    }
    const submit = $("adLoginSubmit");
    submit.disabled = true;
    setStatus(gateStatus, "Signing in…");
    try {
        await signInWithEmailAndPassword(auth, `${mobile}@${ADMIN_LOGIN_DOMAIN}`, passwordEl.value);
        passwordEl.value = "";
    } catch (error) {
        setStatus(gateStatus, describeLoginError(error), "error");
    } finally {
        submit.disabled = false;
    }
});

// Reload after signing out so no student records stay on the page.
$("adSignOut").addEventListener("click", async () => {
    const kept = notSentText(offline.waitingCount(), offline.changes());
    if (kept && !confirm(`${kept} not sent yet. Signing out deletes this from this phone for good. Sign out anyway?`)) return;
    leaving = true;
    await signOut(auth);
    await offline.clearPhone().catch((error) => console.error(error)); // e.g. the page is open in another tab
    location.reload();
});

const waAppEl = $("adWaApp");
if (IS_ANDROID) {
    waAppEl.value = waApp();
    waAppEl.addEventListener("change", () => {
        try {
            localStorage.setItem(WA_APP_KEY, waAppEl.value);
        } catch {
            // Private mode: the choice lasts until the page is closed.
        }
    });
} else {
    waAppEl.closest("label").hidden = true;
}
$("adCopyUid").addEventListener("click", async () => {
    try {
        await navigator.clipboard.writeText($("adUid").textContent);
        $("adCopyUid").textContent = "Copied";
    } catch {
        $("adCopyUid").textContent = "Select and copy";
    }
});

// ---------- without internet ----------
let adminRef = null; // the signed-in admin's admins/{uid} record
let leaving = false; // signing out: show no more student records
const classLabel = ({ date, location }) => `${dateLabel(date)} · ${location}`;

const countOf = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// "2 classes, 1 payment (₹500) and 3 other changes", or "" when nothing is waiting.
function notSentText(classes, list) {
    const pays = list.filter((c) => c.type === "pay");
    const others = list.length - pays.length;
    return joinList([classes && countOf(classes, "class", "classes"),
        pays.length && `${countOf(pays.length, "payment", "payments")} (${rupees(pays.reduce((sum, c) => sum + c.amount, 0))})`,
        others && countOf(others, pays.length || classes ? "other change" : "change", pays.length || classes ? "other changes" : "changes")]
        .filter(Boolean), "and");
}
const notSentNote = (result) => (result !== "waiting" ? ""
    : offline.canKeep() ? " Saved on this phone, not sent yet." : " Not sent yet: leave this page open until the internet is back.");

function forgetLoadedFees() {
    feeCache.clear();
    historyCache.clear();
    beltCache.clear();
}
// A payment or undo that was not saved. If the fee changed on another phone, show it as it is now.
function feeProblem(error, redraw) {
    const text = friendlyError(error);
    if (/\/(changed|no-student)$/.test(error?.code || "")) {
        Promise.resolve(redraw()).then(() => setStatus(appStatus, text, "error"));
    }
    setStatus(appStatus, text, "error");
}
// Undo of a payment that is only on this phone. True when it was handled here.
function undoUnsent(kind, id) {
    const c = offline.unsentFee(kind, id);
    if (!c) return false;
    takeBack(c);
    return true;
}
async function takeBack(c) {
    const what = c.type === "pay" ? `payment of ${rupees(c.amount)} (${c.label})` : `change (${c.label})`;
    if (!confirm(`Remove ${c.name}'s ${what}? It is only on this phone.`)) return;
    if (!offline.undoChange(c.key)) {
        setStatus(appStatus, "This cannot be removed now: it may already be sent, or a later change was made on top of it.", "error");
        return;
    }
    await showFresh();
}
// Read everything again and redraw the open tab.
async function showFresh() {
    forgetLoadedFees();
    beltSkipCache.clear();
    await loadStudents();
    const tab = tabs.find((t) => t.getAttribute("aria-selected") === "true")?.dataset.tab;
    if (attDirty || !tab) return;
    const y = window.scrollY;
    showTab(tab);
    window.scrollTo(0, y);
}

// Every change that is only on this phone. The ones that could not be saved stay until removed by hand.
const CHANGE_PROBLEMS = {
    changed: "Not saved: this was changed on another phone meanwhile. Check it, make the change again if it is still needed, then remove it here.",
    refused: "Not accepted by the database.",
    "no-student": "Not saved: this student is not in the records any more."
};
function renderUnsent() {
    const box = $("adUnsent");
    const all = offline.changes();
    box.hidden = !all.length;
    if (!all.length) return;
    if (all.some((c) => c.state !== "waiting")) box.open = true;
    $("adUnsentTitle").textContent = `Only on this phone (${all.length})`;
    $("adUnsentList").replaceChildren(...all.map((c) => {
        const row = el("div", "ad-unsent-row");
        const text = el("div");
        text.append(el("strong", "", c.type === "pay" ? `${c.name} · ${rupees(c.amount)}` : c.name),
            el("small", "", c.type === "pay" ? `${c.label} · ${c.method} · ${dateLabel(c.on)}` : c.label));
        const button = (label, action) => {
            const b = el("button", "ad-btn ad-btn-ghost ad-btn-small", label);
            b.type = "button";
            b.addEventListener("click", action);
            return b;
        };
        const actions = el("div", "ad-unsent-actions");
        if (c.state === "waiting") {
            actions.append(el("span", "ad-badge ad-badge-amber", "Not sent yet"), button("Undo", () => takeBack(c)));
        } else {
            text.append(el("small", "ad-unsent-problem", CHANGE_PROBLEMS[c.state]));
            if (c.state === "refused") actions.append(button("Send again", () => { offline.sendAgain(c.key); renderOffline(); reconnect({ asked: true }); }));
            actions.append(button("Remove", () => {
                if (confirm(`Remove this from the phone? ${c.name}: ${c.type === "pay" ? `${rupees(c.amount)}, ` : ""}${c.label}. It is not in the records.`)) offline.forgetChange(c.key);
            }));
        }
        row.append(text, actions);
        return row;
    }));
}

function renderOffline() {
    renderUnsent();
    const bar = $("adOffline");
    const all = Object.entries(offline.waiting());
    const failed = all.find(([, e]) => e.failed);
    const pending = offline.changes();
    const problems = pending.filter((c) => c.state !== "waiting").length;
    const unsent = notSentText(failed ? 0 : all.length, pending.filter((c) => c.state === "waiting"));
    const saved = offline.isOffline() || offline.showsSaved();
    bar.hidden = !(saved || failed || problems || unsent);
    if (bar.hidden) return;
    bar.dataset.tone = failed || problems ? "over" : "";
    const at = offline.keptAt();
    const lines = [];
    if (failed) {
        lines.push(`Attendance for ${classLabel(failed[1])} was not accepted. Open that class and mark it again.`);
    }
    if (problems) lines.push(`${countOf(problems, "change was", "changes were")} not saved. Check below.`);
    if (unsent) lines.push(`On this phone, not sent yet: ${unsent}.`);
    if (saved) {
        lines.push(`${offline.isOffline() ? "No internet." : "These records may be old."} Showing records saved on this phone`
            + `${at ? ` on ${new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : ""}. What you save is sent when the internet is back.`);
    }
    $("adOfflineText").textContent = lines.join(" ");
    $("adOfflineBtn").hidden = !failed && !saved && !unsent; // only changes to check: nothing to try
    $("adOfflineBtn").textContent = failed ? "Open that class" : "Try again";
}

$("adOfflineBtn").addEventListener("click", async () => {
    const failed = Object.entries(offline.waiting()).find(([, e]) => e.failed);
    if (!failed) return reconnect({ asked: true });
    if (attDirty && !confirm("You have attendance that is not saved. Discard it?")) return;
    attDirty = false;
    attDateEl.value = failed[1].date;
    if (LOCATIONS.includes(failed[1].location)) attLocationEl.value = failed[1].location;
    offline.forget(failed[0]);
    showTab("attendance");
});

// The internet is back: send what is waiting, then load everything fresh.
let reconnecting = false;
async function reconnect({ asked = false } = {}) {
    if (reconnecting || !adminRef || leaving) return;
    if (!offline.isOffline() && !offline.showsSaved() && !offline.toSend()) return;
    reconnecting = true;
    $("adOfflineBtn").disabled = true;
    try {
        if (!await offline.backOnline(adminRef)) {
            if (asked) setStatus(appStatus, "Still no internet. Nothing is lost.", "error");
            return;
        }
        const classes = await offline.sendWaiting(writeClass);
        const before = offline.changes().filter((c) => c.state === "waiting");
        await offline.sendChanges();
        const left = new Set(offline.changes().map((c) => c.key));
        const sent = notSentText(classes, before.filter((c) => !left.has(c.key)));
        feeCache.clear();
        attendanceCache.clear();
        locationAttendanceCache.clear();
        historyCache.clear();
        beltCache.clear();
        beltSkipCache.clear();
        await loadStudents();
        // Leave a class that is being marked, or an amount that is being typed, alone.
        const tab = tabs.find((t) => t.getAttribute("aria-selected") === "true")?.dataset.tab;
        if (!attDirty && tab && !document.querySelector(".ad-pay:not([hidden])") && !document.activeElement?.matches(".ad-input")) {
            const y = window.scrollY;
            showTab(tab);
            window.scrollTo(0, y);
        }
        if (sent) setStatus(appStatus, `Internet is back. Sent: ${sent}.`, "ok");
        if (await runAutoIrregular()) renderStudents();
        keepForOffline();
    } catch (error) {
        console.error(error); // the connection dropped again: what is waiting stays waiting
    } finally {
        reconnecting = false;
        $("adOfflineBtn").disabled = false;
        renderOffline();
    }
}
window.addEventListener("online", () => reconnect());
window.addEventListener("offline", () => { if (adminRef) renderOffline(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reconnect(); });
setInterval(() => { if (document.visibilityState === "visible" && navigator.onLine) reconnect(); }, 30000);

// Load what the tabs need, so it is on the phone before the internet goes.
function keepForOffline() {
    Promise.all([...lastMonths(3).map((m) => attendanceFor(m)), ...monthsEnding(thisMonth(), DUE_WINDOW).map((m) => feesFor(m)),
        ...(SITE.beltFees ? [beltFeesFor(DEFAULT_BELT_EVENT), beltSkipsFor(DEFAULT_BELT_EVENT)] : [])]).catch(() => {});
}
if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("admin-sw.js", { scope: "admin.html" }).catch((error) => console.warn("Offline use is off:", error));
}

function showGate({ signedIn, notAdmin, message }) {
    appEl.hidden = true;
    gateEl.hidden = false;
    loginForm.hidden = signedIn;
    $("adNotAdmin").hidden = !notAdmin;
    $("adGateText").textContent = signedIn ? "Checking admin access…" : "Sign in with your admin mobile number and password.";
    if (notAdmin) $("adGateText").textContent = "";
    setStatus(gateStatus, message || "", message ? "error" : "info");
}

onAuthStateChanged(auth, async (user) => {
    $("adUser").hidden = !user;
    $("adUserEmail").textContent = mobileFromEmail(user?.email);
    if (!user) {
        showGate({ signedIn: false });
        return;
    }
    if (leaving) return;
    showGate({ signedIn: true });
    $("adUid").textContent = user.uid;

    let isAdmin = false;
    try {
        await offline.startOffline(user.uid, renderOffline, (kind, id) => doc(db, kind, id),
            (kind, id) => query(collection(db, kind), where("studentId", "==", id)));
        isAdmin = (await offline.readOne("admin", doc(db, "admins", user.uid))).exists();
    } catch (error) {
        if (error?.code !== "permission-denied") {
            showGate({ signedIn: true, message: friendlyError(error) });
            return;
        }
    }
    if (!isAdmin) {
        showGate({ signedIn: true, notAdmin: true });
        return;
    }

    adminRef = doc(db, "admins", user.uid);
    try {
        await loadStudents();
        await loadFeeStart();
    } catch (error) {
        showGate({ signedIn: true, message: friendlyError(error) });
        return;
    }
    gateEl.hidden = true;
    appEl.hidden = false;
    showTab("students");
    renderOffline();
    if (offline.isOffline() || offline.showsSaved()) return;
    if (offline.toSend()) await reconnect();
    keepForOffline();
    // Runs after the page shows, so its notice is not cleared by opening the tab.
    if (await runAutoIrregular()) renderStudents();
});

window.addEventListener("beforeunload", (e) => {
    if (attDirty) e.preventDefault();
});
// Menu (☰): WhatsApp app and sign out.
const menu = $("adMenu");
$("adMenuBtn").addEventListener("click", () => {
    $("adMenuAcademy").textContent = $("adUserEmail").textContent;
    menu.showModal();
});

