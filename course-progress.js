// Per-student course progress: which lessons are finished, how many lessons
// a course has, and where the student stopped.
// Saved in this browser right away and in Firestore `studentProgress/{uid}`
// so it follows the student to other devices.
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";

const COURSE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{6,20}$/;
const MAX_LESSONS = 500;
const SAVE_DELAY_MS = 1500;

function cleanEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    const completed = Array.isArray(raw.completed)
        ? [...new Set(raw.completed.filter((id) => typeof id === "string" && VIDEO_ID_PATTERN.test(id)))].slice(0, MAX_LESSONS)
        : [];
    const num = (value) => (Number.isInteger(value) && value >= 0 && value <= MAX_LESSONS ? value : 0);
    return {
        completed,
        total: num(raw.total),
        lastIndex: num(raw.lastIndex),
        started: raw.started === true || completed.length > 0,
        at: Number.isFinite(raw.at) ? raw.at : 0
    };
}

function cleanAll(raw) {
    const out = {};
    if (!raw || typeof raw !== "object") return out;
    for (const [id, entry] of Object.entries(raw)) {
        const clean = COURSE_ID_PATTERN.test(id) ? cleanEntry(entry) : null;
        if (clean) out[id] = clean;
    }
    return out;
}

// Keeps every finished lesson from both copies; the newer copy decides the position.
function mergeEntry(a, b) {
    if (!a) return b;
    if (!b) return a;
    const newer = b.at > a.at ? b : a;
    return {
        completed: [...new Set([...a.completed, ...b.completed])].slice(0, MAX_LESSONS),
        total: Math.max(a.total, b.total),
        lastIndex: newer.lastIndex,
        started: a.started || b.started,
        at: newer.at
    };
}

export function createProgressStore(db, uid) {
    const storageKey = `dma-course-progress-${uid}`;
    const ref = doc(db, "studentProgress", uid);
    let courses = {};
    let saveTimer = null;

    try {
        courses = cleanAll(JSON.parse(localStorage.getItem(storageKey) || "{}"));
    } catch {
        courses = {};
    }

    function saveLocal() {
        try {
            localStorage.setItem(storageKey, JSON.stringify(courses));
        } catch {
            // Private mode or storage full: Firestore still keeps the progress.
        }
    }

    function scheduleRemoteSave() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            setDoc(ref, { courses, updatedAt: serverTimestamp() }).catch((error) => {
                console.warn("Could not save course progress online:", error?.code || error);
            });
        }, SAVE_DELAY_MS);
    }

    function update(courseId, change) {
        if (!COURSE_ID_PATTERN.test(courseId)) return;
        const entry = courses[courseId] || { completed: [], total: 0, lastIndex: 0, started: false, at: 0 };
        change(entry);
        entry.at = Date.now();
        courses[courseId] = entry;
        saveLocal();
        scheduleRemoteSave();
    }

    return {
        async load() {
            try {
                const snap = await getDoc(ref);
                if (snap.exists()) {
                    const remote = cleanAll(snap.data().courses);
                    for (const id of new Set([...Object.keys(courses), ...Object.keys(remote)])) {
                        courses[id] = mergeEntry(courses[id], remote[id]);
                    }
                    saveLocal();
                }
            } catch (error) {
                console.warn("Could not load course progress online:", error?.code || error);
            }
        },

        // { percent, done, total, lastIndex, started, finished }
        get(courseId, fallbackTotal = 0) {
            const entry = courses[courseId];
            const total = entry?.total || fallbackTotal || 0;
            // Capped so lessons removed from a playlist never show "12 of 10".
            const done = entry ? (total ? Math.min(entry.completed.length, total) : entry.completed.length) : 0;
            const percent = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
            return {
                percent,
                done,
                total,
                lastIndex: entry ? Math.min(entry.lastIndex, Math.max(total - 1, 0)) : 0,
                started: Boolean(entry?.started),
                finished: total > 0 && done >= total
            };
        },

        setPosition(courseId, index, total) {
            update(courseId, (entry) => {
                entry.started = true;
                if (Number.isInteger(index) && index >= 0 && index < MAX_LESSONS) entry.lastIndex = index;
                if (Number.isInteger(total) && total > 0 && total <= MAX_LESSONS) entry.total = total;
            });
        },

        markComplete(courseId, videoId) {
            if (!VIDEO_ID_PATTERN.test(videoId)) return;
            if (courses[courseId]?.completed.includes(videoId)) return;
            update(courseId, (entry) => {
                entry.started = true;
                if (entry.completed.length < MAX_LESSONS) entry.completed.push(videoId);
            });
        }
    };
}
