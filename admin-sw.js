// Keeps the admin page's own files on the phone, so it opens without internet.
// It is registered for admin.html only (admin.js), so the course website never goes through it.
// With internet the newest files are always used; the kept ones are only a fallback.
// Only the files listed here are touched. Records are kept by Firestore, not here (offline.js).
//
// To remove offline use from every phone: publish this file with only the lines
//   self.addEventListener("install", () => self.skipWaiting());
//   self.addEventListener("activate", (e) => e.waitUntil(caches.keys()
//     .then((k) => Promise.all(k.map((n) => caches.delete(n)))).then(() => self.registration.unregister())));
// Do not just delete the file: phones that have it would keep the old one.
const CACHE = "dma-admin-1";
const SDK = "https://www.gstatic.com/firebasejs/13.1.0/";
const HOME = new URL("admin.html", self.location).href;
const FILES = ["admin.css", "admin.js", "offline.js", "firebase-config.js", "logo.png"].map((f) => new URL(f, self.location).href);
const LIBRARY = ["firebase-app.js", "firebase-auth.js", "firebase-firestore.js"].map((f) => SDK + f);

self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(CACHE)
        .then((cache) => Promise.all([HOME, ...FILES, ...LIBRARY].map((url) => cache.add(new Request(url, { cache: "no-cache" })))))
        .then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
    event.waitUntil(caches.keys()
        .then((names) => Promise.all(names.filter((n) => n.startsWith("dma-admin-") && n !== CACHE).map((n) => caches.delete(n))))
        .then(() => self.clients.claim()));
});

let failedAt = 0; // after one failure, use the kept files at once for a while instead of waiting each time

async function newest(request, key) {
    const cache = await caches.open(CACHE);
    const kept = await cache.match(key);
    if (kept && (navigator.onLine === false || Date.now() - failedAt < 20000)) return kept;
    const fresh = fetch(request).then(async (res) => {
        if (res.ok && !res.redirected) await cache.put(key, res.clone());
        return res;
    });
    if (!kept) return fresh;
    try {
        const res = await Promise.race([fresh, new Promise((_, no) => setTimeout(() => no(new Error("slow")), 4000))]);
        return res.status >= 500 ? kept : res;
    } catch {
        failedAt = Date.now();
        fresh.catch(() => {});
        return kept;
    }
}
async function keptFirst(request) {
    const cache = await caches.open(CACHE);
    const kept = await cache.match(request.url);
    if (kept) return kept;
    const res = await fetch(request);
    if (res.ok || res.type === "opaque") await cache.put(request.url, res.clone());
    return res;
}

self.addEventListener("fetch", (event) => {
    const { request } = event;
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    const plain = url.origin + url.pathname;
    if (request.mode === "navigate") {
        if (plain === HOME) event.respondWith(newest(request, HOME));
        return;
    }
    if (FILES.includes(plain)) event.respondWith(newest(request, plain));
    else if (LIBRARY.includes(plain) || ["fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname)) event.respondWith(keptFirst(request));
});
