// Firebase web app configuration and per-instructor settings.
// Each instructor's website address uses that instructor's own Firebase project,
// so their students, attendance and fees are kept completely separate.
// Client web configuration is public by design. Never put a service account/private key here.

const SITES = {
    // https://silambam-dheepan1.vercel.app (and every other address)
    dheepan: {
        firebase: {
            apiKey: "AIzaSyCw0YY5kh0UHGHA8Dx42EZ-GzO7_lve02g",
            authDomain: "dma-silambam.firebaseapp.com",
            projectId: "dma-silambam",
            appId: "1:601295439456:web:1c7f592731747255136505"
        },
        signature: "Dheepan Master",   // last line of WhatsApp messages
        gpayNumber: "9994008694",
        locations: ["Arimalam", "Keelapaniyour", "Onangudi", "Online", "Other"],
        beltFees: true                 // show the Belt Fees tab
    },
    // https://silambam-renga.vercel.app
    renga: {
        firebase: {
            apiKey: "AIzaSyA7M9wpf3xwzWG7bpg1a_6YJ3_N3rbrZW8",
            authDomain: "silambam-renga.firebaseapp.com",
            projectId: "silambam-renga",
            appId: "1:1092063191709:web:35dabdf85e0e75eaeeaa74"
        },
        signature: "Renga Master",
        gpayNumber: "8940235872",
        locations: ["Pudukkottai"],   // more can be added from the admin page
        defaultFee: 300,               // pre-filled for new students
        beltFees: false,
        publicSite: false             // no course website: the logo stays on the admin page
    }
};

function siteKey() {
    const host = window.location.hostname;
    if (host === "silambam-renga.vercel.app" || host.startsWith("silambam-renga-")) return "renga";
    // Local testing only: http://localhost:5500/admin.html?site=renga
    const local = host === "localhost" || host === "127.0.0.1";
    const asked = new URLSearchParams(window.location.search).get("site");
    if (local && asked && SITES[asked]) return asked;
    return "dheepan";
}

export const SITE = SITES[siteKey()];
export const firebaseConfig = SITE.firebase;
