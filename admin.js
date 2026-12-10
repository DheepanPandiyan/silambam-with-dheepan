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
    getFirestore, doc, getDoc, getDocs, setDoc, deleteDoc, collection, query, where, serverTimestamp, writeBatch
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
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
const db = getFirestore(app);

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
function phoneLinks(phone, { message = "", showNumber = true, waText = "" } = {}) {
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
    wrap.append(link(`tel:+${digits}`, "ad-phone-call", `Call ${phone}`, ICON_CALL, showNumber ? phone : ""));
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
function setStatus(target, message, tone = "info") {
    target.textContent = message;
    target.dataset.tone = tone;
}
function friendlyError(error) {
    console.error(error);
    if (error?.code === "permission-denied") {
        return "Permission denied. Check that firestore.rules is published in Firebase and this account is in the admins collection.";
    }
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

async function loadStudents() {
    const snap = await getDocs(collection(db, "students"));
    const roll = (s) => (/^\d+$/.test(s.rollNo || "") ? Number(s.rollNo) : Infinity);
    students = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => roll(a) - roll(b) || String(a.name).localeCompare(String(b.name)));
    refillLocations();
}

// Add locations used by students to every location list, keeping what is selected.
function refillLocations() {
    for (const s of students) {
        if (s.location && !LOCATIONS.includes(s.location)) LOCATIONS.push(s.location);
    }
    const lists = [[locationFilterEl, { all: "All locations" }], [attLocationEl, {}], [feeLocationEl, { all: "All locations" }],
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
    const snap = await getDocs(query(collection(db, "fees"), where("month", "==", month)));
    const map = new Map(snap.docs.map((d) => [d.data().studentId, d.data()]));
    feeCache.set(month, map);
    return map;
}

async function attendanceFor(month, { refresh = false } = {}) {
    if (!refresh && attendanceCache.has(month)) return attendanceCache.get(month);
    const snap = await getDocs(query(collection(db, "attendance"),
        where("date", ">=", `${month}-01`), where("date", "<=", `${month}-31`)));
    const list = snap.docs.map((d) => d.data());
    attendanceCache.set(month, list);
    return list;
}

// Classes held at the student's location this month, and how many they attended.
function attendanceStats(student, records) {
    const classes = records.filter((r) => r.location === student.location);
    const present = classes.filter((r) => Array.isArray(r.present) && r.present.includes(student.id)).length;
    return { present, total: classes.length };
}

// ---------- tabs ----------
const tabs = [...document.querySelectorAll(".ad-tab")];
const panels = [...document.querySelectorAll(".ad-panel")];
function showTab(name) {
    tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === name)));
    panels.forEach((p) => { p.hidden = p.dataset.panel !== name; });
    setStatus(appStatus, "");
    if (name === "students") renderStudents();
    if (name === "attendance") loadAttendanceSheet();
    if (name === "fees") renderFees();
    if (name === "belt" && SITE.beltFees) renderBeltFees();
}
tabs.forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));
// Instructors without belt fee collection do not see the Belt Fees tab.
if (!SITE.beltFees) document.querySelector('.ad-tab[data-tab="belt"]').hidden = true;

// ---------- Students tab ----------
const searchEl = $("adStudentSearch");
const locationFilterEl = $("adStudentLocation");
const statusFilterEl = $("adStudentStatus");
fillSelect(locationFilterEl, LOCATIONS, { all: "All locations" });

function phoneCell(s) {
    const td = el("td");
    td.append(s.phone ? phoneLinks(s.phone) : el("span", "ad-sub", "—"));
    return td;
}

async function renderStudents() {
    const month = thisMonth();
    $("adFeeColHead").textContent = `${monthLabel(month, true)} fee`;
    let fees = new Map();
    let records = [];
    try {
        [fees, records] = await Promise.all([feesFor(month), attendanceFor(month)]);
    } catch (error) {
        setStatus(appStatus, friendlyError(error), "error");
    }

    const term = searchEl.value.trim().toLowerCase();
    const place = locationFilterEl.value;
    const status = statusFilterEl.value;
    const shown = students.filter((s) =>
        (!place || s.location === place)
        && (status === "all"
            || (status === "active" && s.active !== false)
            || (status === "inactive" && s.active === false)
            || ((status === "regular" || status === "irregular") && statusOf(s) === status))
        && (!term || String(s.name).toLowerCase().includes(term)
            || String(s.rollNo || "") === term
            || [s.phone, s.phone2].some((p) => p && String(p).replace(/\s/g, "").includes(term.replace(/\s/g, "")))));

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
        if (st === "discontinued") nameTd.append(el("span", "ad-badge ad-badge-muted", "Discontinued"));
        if (st === "irregular") nameTd.append(el("span", "ad-badge ad-badge-amber", "Irregular"));
        const sub = [s.belt && `${s.belt} belt`, s.batch].filter(Boolean).join(" · ");
        if (sub) nameTd.append(el("small", "ad-cell-sub", sub));

        const paid = fees.get(s.id);
        const feeTd = el("td");
        if (isFree(s) && !paid) feeTd.append(el("span", "ad-badge ad-badge-muted", "Free"));
        else feeTd.append(el("span", `ad-badge ${paid ? "ad-badge-ok" : "ad-badge-warn"}`, paid ? "Paid" : "Not paid"));

        const { present, total } = attendanceStats(s, records);
        const attTd = el("td", "", total ? `${present} / ${total} classes` : "—");

        tr.append(el("td", "ad-cell-roll", s.rollNo || "—"), nameTd, el("td", "", s.location), phoneCell(s),
            el("td", "", isFree(s) ? "Free" : rupees(s.monthlyFee)), feeTd, attTd);
        return tr;
    }));
    $("adStudentEmpty").hidden = shown.length > 0;
    $("adStudentEmpty").textContent = students.length ? "No students match these filters." : "No students yet. Choose “+ Add student” to add your first student.";
}
[searchEl, locationFilterEl, statusFilterEl].forEach((c) => c.addEventListener("input", renderStudents));

// ---------- Student drawer (add / edit / profile) ----------
const drawer = $("adDrawer");
const backdrop = $("adDrawerBackdrop");
const form = $("adStudentForm");
const formError = $("adFormError");
fillSelect(form.elements.location, LOCATIONS, { blank: "Choose…" });
form.elements.location.append(new Option("+ Add new location…", NEW_LOCATION));
form.elements.location.addEventListener("change", () => {
    const select = form.elements.location;
    if (select.value !== NEW_LOCATION) return;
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
        LOCATIONS.push(name);
        refillLocations();
    }
    select.value = existing || name;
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
form.elements.feeType.addEventListener("change", syncFeeType);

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
    form.reset();
    form.elements.status.value = "regular";
    form.elements.feeType.value = "paid";
    syncFeeType();
    form.elements.joinDate.value = todayStr();
    if (SITE.defaultFee) form.elements.monthlyFee.value = SITE.defaultFee;
    const rolls = students.map((x) => Number(x.rollNo)).filter(Number.isInteger);
    form.elements.rollNo.value = rolls.length ? String(Math.max(...rolls) + 1) : "";
    if (locationFilterEl.value) form.elements.location.value = locationFilterEl.value;
    setStatus(formError, "");
    $("adDrawerTitle").textContent = "Add student";
    $("adFormSave").textContent = "Add student";
    $("adProfileSummary").hidden = true;
    $("adStatusActions").hidden = true;
    $("adProfileHistory").hidden = true;
    openDrawer();
    form.elements.name.focus();
});

async function openStudent(id) {
    const s = studentById(id);
    if (!s) return;
    editingId = id;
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
    $("adProfileHistory").hidden = false;
    $("adProfileFees").replaceChildren(el("p", "ad-sub", "Loading…"));
    $("adProfileAttendance").textContent = "Loading…";
    openDrawer();

    try {
        const snap = await getDocs(query(collection(db, "fees"), where("studentId", "==", id)));
        const byMonth = new Map(snap.docs.map((d) => [d.data().month, d.data()]));
        if (editingId !== id) return;
        $("adProfileFees").replaceChildren(...lastMonths(6).map((m) => {
            const fee = byMonth.get(m);
            const beforeJoining = !fee && s.joinDate && m < s.joinDate.slice(0, 7);
            const box = el("div", `ad-month ${fee ? "is-paid" : beforeJoining ? "is-none" : ""}`);
            box.append(el("strong", "", monthLabel(m, true)),
                el("span", "", fee ? `${rupees(fee.amount)} · ${fee.method}` : beforeJoining ? "Not joined" : "Not paid"));
            return box;
        }));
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
    const { id: _id, ...record } = s;
    try {
        await setDoc(doc(db, "students", id), { ...record, status, active: status !== "discontinued", updatedAt: serverTimestamp() });
        await loadStudents();
        const note = status === "regular" ? "is back in attendance and fees"
            : status === "irregular" ? "is hidden from attendance and fees until marked regular"
            : "is discontinued";
        setStatus(appStatus, `${s.name} ${note}.`, "ok");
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
        const [fees, beltFees] = await Promise.all([
            getDocs(query(collection(db, "fees"), where("studentId", "==", id))),
            getDocs(query(collection(db, "beltFees"), where("studentId", "==", id)))
        ]);
        const batch = writeBatch(db);
        fees.docs.forEach((d) => batch.delete(d.ref));
        beltFees.docs.forEach((d) => batch.delete(d.ref));
        batch.delete(doc(db, "students", id));
        await batch.commit();
        feeCache.clear();
        beltCache.clear();
        await loadStudents();
        closeDrawer();
        setStatus(appStatus, `${s.name} was deleted.`, "ok");
        renderStudents();
    } catch (error) {
        setStatus(formError, friendlyError(error), "error");
    }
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
        monthlyFee: f.feeType.value === "free" ? 0 : Number(f.monthlyFee.value),
        updatedAt: serverTimestamp()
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

    const saveBtn = $("adFormSave");
    saveBtn.disabled = true;
    setStatus(formError, "Saving…", "info");
    try {
        const ref = editingId ? doc(db, "students", editingId) : doc(collection(db, "students"));
        const existing = editingId ? studentById(editingId) : null;
        data.createdAt = existing?.createdAt ?? serverTimestamp();
        await setDoc(ref, data);
        await loadStudents();
        closeDrawer();
        setStatus(appStatus, `${data.name} ${editingId ? "updated" : "added"}.`, "ok");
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
let attDirty = false;
let attLoadToken = 0;

// Only regular students are listed. Irregular and discontinued students stay in
// the database and come back here when they are marked regular again.
function attStudents() {
    return students.filter((s) => s.location === attLocationEl.value && statusOf(s) === "regular");
}

function renderAttendance() {
    const list = attStudents();
    $("adAttList").replaceChildren(...list.map((s) => {
        const btn = el("button", "ad-att-item");
        btn.type = "button";
        btn.setAttribute("aria-pressed", String(attPresent.has(s.id)));
        btn.append(el("span", "ad-att-tick", "✓"), el("span", "ad-att-name", s.name));
        if (s.batch) btn.append(el("small", "", s.batch));
        btn.addEventListener("click", () => {
            if (attPresent.has(s.id)) attPresent.delete(s.id);
            else attPresent.add(s.id);
            attDirty = true;
            renderAttendance();
        });
        return btn;
    }));
    $("adAttEmpty").hidden = list.length > 0;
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
    $("adAttSaved").textContent = "Loading…";
    renderAttendance();
    try {
        const snap = await getDoc(doc(db, "attendance", `${attDateEl.value}_${attLocationEl.value}`));
        if (token !== attLoadToken) return;
        attPresent = new Set(snap.exists() && Array.isArray(snap.data().present) ? snap.data().present : []);
        $("adAttSaved").textContent = snap.exists() ? "Saved earlier – you can change it" : "Not taken yet for this class";
        renderAttendance();
    } catch (error) {
        $("adAttSaved").textContent = "";
        setStatus(appStatus, friendlyError(error), "error");
    }
}
attDateEl.addEventListener("change", loadAttendanceSheet);
attLocationEl.addEventListener("change", loadAttendanceSheet);
$("adAttAll").addEventListener("click", () => { attStudents().forEach((s) => attPresent.add(s.id)); attDirty = true; renderAttendance(); });
$("adAttNone").addEventListener("click", () => { attStudents().forEach((s) => attPresent.delete(s.id)); attDirty = true; renderAttendance(); });

$("adAttSave").addEventListener("click", async () => {
    const date = attDateEl.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > todayStr()) {
        setStatus(appStatus, "Choose a valid class date (not in the future).", "error");
        return;
    }
    const location = attLocationEl.value;
    // Keep earlier marks for students who are not listed now (e.g. marked irregular since).
    const known = new Set(students.map((s) => s.id));
    const btn = $("adAttSave");
    btn.disabled = true;
    try {
        await setDoc(doc(db, "attendance", `${date}_${location}`), {
            date, location, present: [...attPresent].filter((id) => known.has(id)), updatedAt: serverTimestamp()
        });
        attendanceCache.delete(date.slice(0, 7));
        attDirty = false;
        $("adAttSaved").textContent = `Saved ✓ ${dateLabel(date)} · ${location}`;
        setStatus(appStatus, "Attendance saved.", "ok");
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
fillSelect(feeLocationEl, LOCATIONS, { all: "All locations" });
feeMonthEl.value = thisMonth();

async function renderFees() {
    const month = feeMonthEl.value || thisMonth();
    let fees;
    try {
        fees = await feesFor(month);
    } catch (error) {
        setStatus(appStatus, friendlyError(error), "error");
        return;
    }
    const place = feeLocationEl.value;
    // Active students, plus anyone who already paid for this month.
    // Regular paid students only; anyone who already paid this month is shown too.
    const inMonth = students.filter((s) => ((statusOf(s) === "regular" && !isFree(s)) || fees.has(s.id)) && (!place || s.location === place));
    const paidList = inMonth.filter((s) => fees.has(s.id));
    const collected = paidList.reduce((sum, s) => sum + Number(fees.get(s.id).amount || 0), 0);
    const pending = inMonth.filter((s) => !fees.has(s.id)).reduce((sum, s) => sum + Number(s.monthlyFee || 0), 0);

    const stat = (label, value, tone) => {
        const box = el("div", `ad-stat ${tone || ""}`);
        box.append(el("span", "", label), el("strong", "", value));
        return box;
    };
    $("adFeeStats").replaceChildren(
        stat("Paid", `${paidList.length} / ${inMonth.length}`),
        stat("Collected", rupees(collected), "is-ok"),
        stat("Pending", rupees(pending), pending ? "is-warn" : "")
    );

    const show = feeShowEl.value;
    const rows = inMonth.filter((s) => show === "all" || (show === "paid") === fees.has(s.id));
    $("adFeeList").replaceChildren(...rows.map((s) => feeRow(s, fees.get(s.id), month)));
    $("adFeeEmpty").hidden = rows.length > 0;
}

// WhatsApp messages on the Monthly Fees page.
// Each message is in English, then Tamil below it.
const GPAY_NUMBER = SITE.gpayNumber;
const TAMIL_MONTHS = ["ஜனவரி", "பிப்ரவரி", "மார்ச்", "ஏப்ரல்", "மே", "ஜூன்",
    "ஜூலை", "ஆகஸ்ட்", "செப்டம்பர்", "அக்டோபர்", "நவம்பர்", "டிசம்பர்"];
function feeMessage(s, fee, month) {
    const monthName = monthLabel(month).split(" ")[0]; // "December"
    const tamilMonth = TAMIL_MONTHS[Number(month.slice(5, 7)) - 1];
    if (fee) {
        const amount = rupees(fee.amount);
        return [
            `Fees received for ${s.name} for ${monthName} month, amount ${amount}, and bill given to your child. Thank you!`,
            `${s.name} – ${tamilMonth} மாத கட்டணம் ${amount} பெற்றுக்கொண்டோம். அதற்கான ரசீது உங்கள் குழந்தையிடம் கொடுக்கப்பட்டுள்ளது. நன்றி!`,
            `– ${SITE.signature}`
        ].join("\n\n");
    }
    const amount = rupees(s.monthlyFee);
    return [
        `Your ${monthName} month fees of ${amount} for ${s.name} is pending to pay. `
            + `Please give the fees with your child on the next class, or you can pay through GPay to ${GPAY_NUMBER} and share the screenshot.`,
        `${s.name} – ${tamilMonth} மாத கட்டணம் ${amount} இன்னும் செலுத்தப்படவில்லை. `
            + `அடுத்த வகுப்பிற்கு வரும்போது உங்கள் குழந்தையிடம் கட்டணத்தைக் கொடுத்து அனுப்பவும், அல்லது ${GPAY_NUMBER} என்ற எண்ணிற்கு GPay மூலம் செலுத்தி, அதன் ஸ்கிரீன்ஷாட்டை அனுப்பவும்.`,
        `– ${SITE.signature}`
    ].join("\n\n");
}

function feeRow(s, fee, month) {
    const row = el("div", `ad-fee-row ${fee ? "is-paid" : ""}`);
    const who = el("div", "ad-fee-who");
    const details = el("small", "", `${s.location} · ${rupees(s.monthlyFee)}/month`);
    who.append(el("strong", "", s.name), details);
    if (s.phone) {
        who.append(phoneLinks(s.phone, { message: feeMessage(s, fee, month) }));
    } else {
        details.append(" · no phone");
    }
    const action = el("div", "ad-fee-action");

    if (fee) {
        action.append(el("span", "ad-badge ad-badge-ok", `Paid ${rupees(fee.amount)} · ${fee.method} · ${dateLabel(fee.paidOn)}`));
        const undo = el("button", "ad-btn ad-btn-ghost ad-btn-small", "Undo");
        undo.type = "button";
        undo.addEventListener("click", async () => {
            if (!confirm(`Mark ${s.name}'s ${monthLabel(month)} fee as NOT paid?`)) return;
            undo.disabled = true;
            try {
                await deleteDoc(doc(db, "fees", `${s.id}_${month}`));
                feeCache.get(month)?.delete(s.id);
                renderFees();
            } catch (error) {
                setStatus(appStatus, friendlyError(error), "error");
                undo.disabled = false;
            }
        });
        action.append(undo);
    } else {
        const amount = el("input", "ad-input ad-input-amount");
        amount.type = "number";
        amount.min = "0";
        amount.step = "1";
        amount.value = s.monthlyFee ?? "";
        amount.setAttribute("aria-label", `Amount paid by ${s.name}`);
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
            pay.disabled = true;
            const record = { studentId: s.id, month, amount: value, method: method.value, paidOn: todayStr(), updatedAt: serverTimestamp() };
            try {
                await setDoc(doc(db, "fees", `${s.id}_${month}`), record);
                (await feesFor(month)).set(s.id, record);
                setStatus(appStatus, `${s.name}: ${monthLabel(month)} fee marked paid.`, "ok");
                renderFees();
            } catch (error) {
                setStatus(appStatus, friendlyError(error), "error");
                pay.disabled = false;
            }
        });
        action.append(el("span", "ad-badge ad-badge-warn", "Not paid"), amount, method, pay);
    }
    row.append(who, action);
    return row;
}
[feeMonthEl, feeLocationEl, feeShowEl].forEach((c) => c.addEventListener("change", renderFees));

// ---------- Belt Fees tab ----------
// Fee to move up one belt at a belt function. White belt students also buy the karate dress.
const DRESS_FEE = 800;
const BELT_STEPS = {
    White: { to: "Yellow", fee: 800, dress: true },
    Yellow: { to: "Orange", fee: 900 },
    Orange: { to: "Green", fee: 1000 },
    Green: { to: "Blue", fee: 1100 }
};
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
    return { from: currentBelt(s), to: step.to, belt: step.fee, dress: withDress, total: step.fee + (withDress ? DRESS_FEE : 0) };
}
function beltDueText(due) {
    return due.dress ? `${rupees(due.total)} (dress ${rupees(DRESS_FEE)} + belt ${rupees(due.belt)})` : rupees(due.total);
}

async function beltFeesFor(event) {
    if (beltCache.has(event)) return beltCache.get(event);
    const snap = await getDocs(query(collection(db, "beltFees"), where("event", "==", event)));
    const map = new Map(snap.docs.map((d) => [d.data().studentId, d.data()]));
    beltCache.set(event, map);
    return map;
}

async function renderBeltFees() {
    const event = beltEventEl.value || DEFAULT_BELT_EVENT;
    let paid;
    try {
        paid = await beltFeesFor(event);
    } catch (error) {
        setStatus(appStatus, friendlyError(error), "error");
        return;
    }
    const place = beltLocationEl.value;
    const beltFilter = beltFilterEl.value;
    // Students who are not discontinued and can move up a belt, plus anyone who already paid.
    const list = students.filter((s) => ((statusOf(s) !== "discontinued" && beltDue(s)) || paid.has(s.id))
        && (!place || s.location === place)
        && (!beltFilter || (paid.get(s.id)?.fromBelt || currentBelt(s)) === beltFilter));
    const paidList = list.filter((s) => paid.has(s.id));
    const collected = paidList.reduce((sum, s) => sum + Number(paid.get(s.id).amount || 0), 0);
    const pending = list.filter((s) => !paid.has(s.id)).reduce((sum, s) => sum + (beltDue(s)?.total || 0), 0);
    const stat = (label, value, tone) => {
        const box = el("div", `ad-stat ${tone || ""}`);
        box.append(el("span", "", label), el("strong", "", value));
        return box;
    };
    $("adBeltStats").replaceChildren(
        stat("Paid", `${paidList.length} / ${list.length}`),
        stat("Collected", rupees(collected), "is-ok"),
        stat("Pending", rupees(pending), pending ? "is-warn" : "")
    );
    const show = beltShowEl.value;
    const rows = list.filter((s) => show === "all" || (show === "paid") === paid.has(s.id));
    $("adBeltList").replaceChildren(...rows.map((s) => beltRow(s, paid.get(s.id), event)));
    $("adBeltEmpty").hidden = rows.length > 0;
}

// WhatsApp messages on the Belt Fees page: English, then Tamil.
function beltMessage(s, record, due, event) {
    const m = Number(event.slice(5, 7));
    const monthName = monthLabel(event.slice(0, 7)).split(" ")[0]; // "December"
    const tamilMonth = TAMIL_MONTHS[m - 1];
    const info = record
        ? { to: record.toBelt, dress: record.dress, total: record.amount }
        : { to: due.to, dress: due.dress, total: due.total };
    // Split the total into belt fee and dress fee for the message.
    const beltPart = info.dress ? Math.max(info.total - DRESS_FEE, 0) : info.total;
    const tamilBelt = TAMIL_BELTS[info.to] || info.to;
    const total = rupees(info.total);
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
    const row = el("div", `ad-fee-row ${record ? "is-paid" : ""}`);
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
        action.append(el("span", "ad-badge ad-badge-ok",
            `Paid ${rupees(record.amount)}${record.dress ? " · with dress" : ""} · ${record.method} · ${dateLabel(record.paidOn)}`));
        const undo = el("button", "ad-btn ad-btn-ghost ad-btn-small", "Undo");
        undo.type = "button";
        undo.addEventListener("click", async () => {
            if (!confirm(`Mark ${s.name}'s belt fee as NOT paid?`)) return;
            undo.disabled = true;
            try {
                await deleteDoc(doc(db, "beltFees", `${event}_${s.id}`));
                beltCache.get(event)?.delete(s.id);
                renderBeltFees();
            } catch (error) {
                setStatus(appStatus, friendlyError(error), "error");
                undo.disabled = false;
            }
        });
        action.append(undo);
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
            pay.disabled = true;
            const data = {
                studentId: s.id, event, fromBelt: current.from, toBelt: current.to, dress: current.dress,
                amount: value, method: method.value, paidOn: todayStr(), updatedAt: serverTimestamp()
            };
            try {
                await setDoc(doc(db, "beltFees", `${event}_${s.id}`), data);
                (await beltFeesFor(event)).set(s.id, data);
                setStatus(appStatus, `${s.name}: belt fee marked paid.`, "ok");
                renderBeltFees();
            } catch (error) {
                setStatus(appStatus, friendlyError(error), "error");
                pay.disabled = false;
            }
        });
        action.append(amount, method, pay);
    }
    row.append(who, action);
    return row;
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

$("adSignOut").addEventListener("click", () => signOut(auth));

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
    showGate({ signedIn: true });
    $("adUid").textContent = user.uid;

    let isAdmin = false;
    try {
        isAdmin = (await getDoc(doc(db, "admins", user.uid))).exists();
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

    try {
        await loadStudents();
    } catch (error) {
        showGate({ signedIn: true, message: friendlyError(error) });
        return;
    }
    gateEl.hidden = true;
    appEl.hidden = false;
    showTab("students");
});

window.addEventListener("beforeunload", (e) => {
    if (attDirty) e.preventDefault();
});
