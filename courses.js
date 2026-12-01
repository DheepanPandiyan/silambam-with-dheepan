// Course page "Your Courses":
// - Signed out: a locked free-course card with a Google sign-in button.
// - Signed in: course cards (free course + any courses assigned to an approved
//   student) with progress bars; Continue opens the player at the saved lesson.
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js";
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import { getFirestore, doc, getDoc } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { createCoursePlayer } from "./course-player.js";
import { createProgressStore } from "./course-progress.js";

// The free course every signed-in student gets.
const FREE_COURSE = {
    id: "free",
    title: "Free Silambam Tutorials in English",
    youtubePlaylistId: "PLBGvJdSRBQ8k"
};

const PLAYLIST_ID_PATTERN = /^[a-zA-Z0-9_-]{10,80}$/;
const DOC_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

const GOOGLE_ICON = `<svg viewBox="0 0 48 48" aria-hidden="true" width="20" height="20">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.05 13.24l7.98 6.19C11.96 13.72 17.49 9.5 24 9.5z" transform="translate(0 4)"/>
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.75 7.18l7.7 5.98c4.5-4.15 7.09-10.25 7.09-17.63z"/>
    <path fill="#FBBC05" d="M10.03 28.57a14.4 14.4 0 0 1 0-9.14l-7.98-6.2a24 24 0 0 0 0 21.54l7.98-6.2z"/>
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.9-5.82l-7.7-5.98c-2.13 1.43-4.87 2.28-8.2 2.28-6.51 0-12.04-4.22-14.02-10.08l-7.98 6.2C6.51 42.62 14.62 48 24 48z"/>
</svg>`;

const LOCK_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18"><path fill="currentColor" d="M18 8h-1V6A5 5 0 0 0 7 6v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zM9 6a3 3 0 0 1 6 0v2H9zm3 11a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"/></svg>`;

// Cover colours, picked by card position when a course has no cover image.
const COVER_THEMES = ["gold", "red", "green", "blue"];

const section = document.getElementById("my-courses");
const titleEl = document.getElementById("my-courses-title");
const statusEl = document.getElementById("myCoursesStatus");
const noteEl = document.getElementById("myCoursesNote");
const toolbarEl = document.getElementById("myCoursesToolbar");
const searchEl = document.getElementById("myCoursesSearch");
const filterBtns = [...document.querySelectorAll(".mc-filter")];
const gridEl = document.getElementById("myCoursesGrid");
const emptyEl = document.getElementById("myCoursesEmpty");
const playerViewEl = document.getElementById("myCoursesPlayerView");
const backBtn = document.getElementById("myCoursesBack");
const playerTitleEl = document.getElementById("myCoursesPlayerTitle");
const playerBarEl = document.getElementById("myCoursesPlayerBar");
const playerProgressEl = document.getElementById("myCoursesPlayerProgress");
const playerRoot = document.getElementById("myCoursesPlayer");

let coursePlayer = null;
let progress = null;      // progress store for the signed-in student
let myCourses = [];
let activeCourse = null;  // course open in the player
let activeFilter = "all";

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function setNote(message, link) {
    noteEl.replaceChildren();
    if (!message) {
        noteEl.hidden = true;
        return;
    }
    noteEl.append(message);
    if (link) {
        const a = document.createElement("a");
        a.href = link.href;
        a.textContent = link.text;
        noteEl.append(" ", a);
    }
    noteEl.hidden = false;
}

function lessonCountOf(course) {
    return Number.isInteger(course.lessonCount) && course.lessonCount > 0 ? course.lessonCount : 0;
}

function courseState(course) {
    const p = progress
        ? progress.get(course.id, lessonCountOf(course))
        : { percent: 0, done: 0, total: lessonCountOf(course), started: false, finished: false, lastIndex: 0 };
    const status = p.finished ? "done" : p.started ? "progress" : "new";
    return { ...p, status };
}

function buildCover(course, index) {
    const cover = el("div", `mc-cover mc-cover-${COVER_THEMES[index % COVER_THEMES.length]}`);
    if (typeof course.coverImage === "string" && /^https:\/\//.test(course.coverImage)) {
        const img = el("img", "mc-cover-img");
        img.src = course.coverImage;
        img.alt = "";
        img.loading = "lazy";
        cover.append(img);
    } else {
        const logo = el("img", "mc-cover-logo");
        logo.src = "logo.png";
        logo.alt = "";
        cover.append(logo, el("span", "mc-cover-title", course.title));
    }
    if (course.id === FREE_COURSE.id) cover.append(el("span", "mc-tag", "Free"));
    return cover;
}

function buildProgress(percent) {
    const row = el("div", "mc-progress-row");
    const bar = el("div", "mc-progress");
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", String(percent));
    bar.setAttribute("aria-label", "Course progress");
    const fill = el("span");
    fill.style.width = `${percent}%`;
    if (percent >= 100) fill.classList.add("is-done");
    bar.append(fill);
    row.append(bar, el("span", "mc-percent", `${percent}%`));
    return row;
}

function buildCourseCard(course, index) {
    const state = courseState(course);
    const card = el("article", "mc-card");
    card.dataset.status = state.status;
    card.dataset.title = course.title.toLowerCase();

    const body = el("div", "mc-body");
    body.append(el("h3", "", course.title), el("p", "mc-author", "DMA Silambam"));
    body.append(el("p", "mc-meta", state.total ? `${state.total} video lessons` : "Video lessons"));
    body.append(buildProgress(state.percent));

    const button = el("button", "mc-continue",
        state.status === "done" ? "Watch again" : state.status === "progress" ? "Continue" : "Start course");
    button.type = "button";
    button.addEventListener("click", () => openCourse(course));
    body.append(button);
    card.append(buildCover(course, index), body);

    let footText = "Not started yet";
    if (state.status === "done") footText = "✓ Course completed";
    else if (state.status === "progress") {
        footText = state.total
            ? `Up next: Lesson ${Math.min(state.lastIndex + 1, state.total)} of ${state.total}`
            : "In progress";
    }
    card.append(el("p", `mc-foot${state.status === "done" ? " is-done" : ""}`, footText));
    return card;
}

function applyFilters() {
    const term = searchEl.value.trim().toLowerCase();
    let shown = 0;
    gridEl.querySelectorAll(".mc-card[data-status]").forEach((card) => {
        const match = (activeFilter === "all" || card.dataset.status === activeFilter)
            && (!term || card.dataset.title.includes(term));
        card.hidden = !match;
        if (match) shown += 1;
    });
    emptyEl.textContent = term ? "No courses match your search." : "No courses here yet.";
    emptyEl.hidden = shown > 0;
}

function renderCourseGrid() {
    gridEl.replaceChildren(...myCourses.map(buildCourseCard));
    // Search and filters only help once there is more than one course.
    toolbarEl.hidden = myCourses.length < 2;
    if (toolbarEl.hidden) {
        activeFilter = "all";
        searchEl.value = "";
        filterBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.filter === "all")));
    }
    applyFilters();
}

function showGrid() {
    if (coursePlayer) coursePlayer.pause();
    activeCourse = null;
    playerViewEl.hidden = true;
    gridEl.hidden = false;
    renderCourseGrid();
}

function updatePlayerHeader() {
    if (!activeCourse) return;
    const state = courseState(activeCourse);
    playerTitleEl.textContent = activeCourse.title;
    playerBarEl.style.width = `${state.percent}%`;
    playerProgressEl.textContent = state.total
        ? `${state.done} of ${state.total} lessons complete · ${state.percent}%`
        : "Your progress is saved as you watch.";
}

function openCourse(course) {
    activeCourse = course;
    const state = courseState(course);
    const startIndex = state.finished ? 0 : state.lastIndex;

    gridEl.hidden = true;
    toolbarEl.hidden = true;
    emptyEl.hidden = true;
    playerViewEl.hidden = false;
    updatePlayerHeader();

    if (!coursePlayer) {
        coursePlayer = createCoursePlayer(playerRoot, {
            playlistId: course.youtubePlaylistId,
            startIndex,
            label: "Course video player",
            onLessonChange: ({ index, total }) => {
                if (!activeCourse || !progress) return;
                progress.setPosition(activeCourse.id, index, total);
                updatePlayerHeader();
            },
            onLessonComplete: ({ videoId }) => {
                if (!activeCourse || !progress) return;
                progress.markComplete(activeCourse.id, videoId);
                updatePlayerHeader();
            }
        });
    } else {
        coursePlayer.loadPlaylist(course.youtubePlaylistId, startIndex);
    }
    section.scrollIntoView({ behavior: "smooth", block: "start" });
    backBtn.focus({ preventScroll: true });
}

function showSignedOut(onSignIn) {
    myCourses = [];
    progress = null;
    activeCourse = null;
    if (coursePlayer) coursePlayer.pause();
    titleEl.textContent = "Your Courses";
    statusEl.textContent = "Sign in with Google to unlock your free Silambam course and track your progress.";
    setNote("");
    toolbarEl.hidden = true;
    emptyEl.hidden = true;
    playerViewEl.hidden = true;
    gridEl.hidden = false;

    // A locked preview of the free course.
    const card = el("article", "mc-card mc-card-locked");
    const body = el("div", "mc-body");
    body.append(el("h3", "", FREE_COURSE.title), el("p", "mc-author", "DMA Silambam"),
        el("p", "mc-meta", "Free for every signed-in student"));
    const button = el("button", "courses-google-button");
    button.type = "button";
    button.innerHTML = `${GOOGLE_ICON}<span>Continue with Google</span>`;
    button.addEventListener("click", () => onSignIn(button));
    body.append(button);
    const cover = buildCover(FREE_COURSE, 0);
    const lock = el("span", "mc-lock");
    lock.innerHTML = `${LOCK_ICON}<span>Sign in to unlock</span>`;
    cover.append(lock);
    card.append(cover, body);
    gridEl.replaceChildren(card);
}

function showCourses(courses) {
    myCourses = courses;
    titleEl.textContent = "Your Courses";
    statusEl.textContent = courses.length === 1
        ? "Your free course is ready. Your progress is saved as you watch."
        : `You have ${courses.length} courses. Pick up where you left off.`;
    if (activeCourse) {
        // Keep the open course playing; refresh the grid behind it.
        renderCourseGrid();
        gridEl.hidden = true;
        toolbarEl.hidden = true;
        emptyEl.hidden = true;
    } else {
        showGrid();
    }
}

if (section) {
    searchEl.addEventListener("input", applyFilters);
    filterBtns.forEach((btn) => btn.addEventListener("click", () => {
        activeFilter = btn.dataset.filter;
        filterBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        applyFilters();
    }));
    backBtn.addEventListener("click", () => {
        showGrid();
        section.scrollIntoView({ behavior: "smooth", block: "start" });
    });
}

// Assigned courses for an approved student (skips any that repeat the free course).
async function loadAssignedCourses(db, profile) {
    const ids = Array.isArray(profile.allowedPlaylists)
        ? [...new Set(profile.allowedPlaylists.filter((id) => typeof id === "string" && DOC_ID_PATTERN.test(id)))]
        : [];
    if (!ids.length) return [];
    const snaps = await Promise.all(ids.map((id) => getDoc(doc(db, "tutorialPlaylists", id))));
    return snaps
        .filter((snap) => snap.exists())
        .map((snap) => ({ id: snap.id, ...snap.data() }))
        .filter((c) => typeof c.title === "string" && typeof c.youtubePlaylistId === "string"
            && PLAYLIST_ID_PATTERN.test(c.youtubePlaylistId)
            && c.youtubePlaylistId !== FREE_COURSE.youtubePlaylistId);
}

const configured = ["apiKey", "authDomain", "projectId", "appId"].every((key) =>
    typeof firebaseConfig[key] === "string" && firebaseConfig[key].length > 0 && !firebaseConfig[key].startsWith("REPLACE_"));

if (section && !configured) {
    statusEl.textContent = "Student sign-in is not available right now.";
} else if (section) {
    const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
    const auth = getAuth(app);
    const db = getFirestore(app);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });

    async function signIn(button) {
        button.disabled = true;
        statusEl.textContent = "Opening Google sign-in…";
        try {
            await signInWithPopup(auth, provider);
        } catch (error) {
            if (error?.code === "auth/popup-blocked") {
                await signInWithRedirect(auth, provider).catch(() => {});
                return;
            }
            statusEl.textContent = (error?.code === "auth/popup-closed-by-user" || error?.code === "auth/cancelled-popup-request")
                ? "Sign-in was cancelled. Choose Continue with Google to unlock your free course."
                : "Could not sign in. Please try again, or use the Student Login page.";
            button.disabled = false;
        }
    }

    onAuthStateChanged(auth, async (user) => {
        if (!user) {
            showSignedOut(signIn);
            return;
        }

        // Every signed-in student gets the free course straight away.
        progress = createProgressStore(db, user.uid);
        showCourses([FREE_COURSE]);
        const store = progress;
        store.load().then(() => {
            if (progress !== store) return; // signed out meanwhile
            if (activeCourse) updatePlayerHeader();
            else renderCourseGrid();
        });

        try {
            const profileSnap = await getDoc(doc(db, "studentProfiles", user.uid));
            if (!profileSnap.exists()) {
                setNote("Please fill in your student details so DMA Silambam knows you.", { href: "profile.html", text: "Fill in My Profile →" });
                return;
            }
            const profile = profileSnap.data();
            setNote("");
            if (profile.approved !== true) return;
            const assigned = await loadAssignedCourses(db, profile);
            if (assigned.length) showCourses([FREE_COURSE, ...assigned]);
        } catch (error) {
            // The free course still works; only the extra courses could not be loaded.
            console.error("Could not load assigned courses:", error);
        }
    });
}
