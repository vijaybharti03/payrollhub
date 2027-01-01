import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
    getAuth,
    onAuthStateChanged,
    signInWithEmailAndPassword,
    signOut,
    EmailAuthProvider,
    reauthenticateWithCredential,
    updatePassword
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
    getFirestore,
    collection,
    doc,
    getDoc,
    getDocs,
    query,
    where,
    limit,
    setDoc
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
    firebaseConfig,
    DEFAULT_FALLBACK_ADMIN_ID,
    DEFAULT_EMAIL_DOMAIN,
    DEFAULT_PAYSLIP_COMPANY
} from "./firebase-config.js";
import {
    downloadPayslipPdfFile,
    openPayslipPdfInTab,
    formatWagePeriod,
    formatDateOfIssue
} from "./pdf-generator.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const DOMAIN_STORAGE_KEY = "ph_email_domain";
const THEME_STORAGE_KEY = "ph_theme_mode";

const MONTH_NAMES = [
    "", "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
];
const MONTH_SHORT = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// Exact Android theme icons
const ICON_SUN = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
const ICON_MOON = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const ICON_AUTO = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3v18"/></svg>`;

const state = {
    user: null,
    userDoc: null,
    adminId: DEFAULT_FALLBACK_ADMIN_ID,
    emailDomain: loadCachedDomain(),
    themeMode: loadThemeMode(),
    activeScreen: "home",
    identity: "",
    workerId: "",
    profileSource: "",
    foundInNormal: false,
    profileData: {},
    advances: [],
    advancesLoaded: false,
    advancesLoading: false,
    advFilterMonth: -1, // -1 = ALL TIME
    advFilterYear: new Date().getFullYear(),
    attendanceDays: [],
    attendanceFilter: "ALL",
    attendanceLoadedKey: "",
    payslips: [],
    payslipsLoadedMonths: 0,
    payslipsDetailsCache: { normal: null, govt: null, loadedForAdmin: "" },
    activePayslip: null,
    toastTimer: null
};

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function showToast(msg) {
    const el = $("toastBanner");
    el.textContent = msg;
    el.classList.remove("hidden");
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.add("hidden"), 2500);
}

function formatNowTime() {
    return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function showView(viewId) {
    ["bootLoader", "loginView", "expiredView", "dashboardView"].forEach((id) => {
        $(id).classList.toggle("hidden", id !== viewId);
    });
}

function setAlert(id, msg) {
    const el = $(id);
    if (!msg) {
        el.textContent = "";
        el.classList.add("hidden");
    } else {
        el.textContent = msg;
        el.classList.remove("hidden");
    }
}

function formatMoney(val) {
    const n = Number(val);
    return Number.isFinite(n) ? n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "0.00";
}

function formatSimpleNumber(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return "0";
    return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
}

function safeDouble(val) {
    const n = Number(val);
    return Number.isFinite(n) ? n : 0;
}

function pad2(n) {
    return String(n).padStart(2, "0");
}

function getMonthFolderKey(year, month) {
    return `${year}_${pad2(month)}`;
}

// ============================================================================
// THEME TOGGLE (Auto / Light / Dark — matches Android ThemeUtils)
// ============================================================================

function loadThemeMode() {
    try {
        const saved = localStorage.getItem(THEME_STORAGE_KEY);
        if (saved === "light" || saved === "dark" || saved === "auto") return saved;
    } catch { /* ignore */ }
    return "light";
}

function applyTheme() {
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = state.themeMode === "dark" || (state.themeMode === "auto" && prefersDark);
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");

    const icon = state.themeMode === "dark" ? ICON_MOON : (state.themeMode === "light" ? ICON_SUN : ICON_AUTO);
    document.querySelectorAll('[data-action="toggle-theme"]').forEach((btn) => {
        btn.innerHTML = icon;
        btn.title = `Theme: ${state.themeMode}`;
    });
}

function cycleTheme() {
    state.themeMode = state.themeMode === "light" ? "dark" : (state.themeMode === "dark" ? "auto" : "light");
    try { localStorage.setItem(THEME_STORAGE_KEY, state.themeMode); } catch { /* ignore */ }
    applyTheme();
    showToast(`Theme: ${state.themeMode.toUpperCase()}`);
}

// ============================================================================
// GATE PASS NO. -> EMAIL DOMAIN (matches MainActivity.kt & EmployeeLoginManagementActivity.kt)
// ============================================================================

function formatDomain(input) {
    const raw = String(input ?? "").trim().toLowerCase();
    if (!raw) return DEFAULT_EMAIL_DOMAIN;
    return raw.startsWith("@") ? raw : `@${raw}`;
}

function loadCachedDomain() {
    try {
        const saved = localStorage.getItem(DOMAIN_STORAGE_KEY);
        if (saved && saved.trim()) return formatDomain(saved);
    } catch { /* ignore */ }
    return DEFAULT_EMAIL_DOMAIN;
}

function saveCachedDomain(domain) {
    state.emailDomain = formatDomain(domain);
    try { localStorage.setItem(DOMAIN_STORAGE_KEY, state.emailDomain); } catch { /* ignore */ }
    updateEmailPreview();
}

function buildLoginEmail(rawInput) {
    const trimmed = String(rawInput ?? "").trim().toLowerCase();
    if (!trimmed) return "";
    if (trimmed.includes("@")) return trimmed;
    return trimmed.replace(/\s+/g, "") + formatDomain(state.emailDomain);
}

function updateEmailPreview() {
    const raw = $("loginEmail").value.trim();
    const el = $("emailPreviewText");
    if (!raw) {
        el.innerHTML = `Using domain: <strong id="activeDomainBadge">${escapeHtml(state.emailDomain)}</strong>`;
    } else if (raw.includes("@")) {
        el.textContent = "Full email entered";
    } else {
        el.innerHTML = `Signing in as: <strong>${escapeHtml(buildLoginEmail(raw))}</strong>`;
    }
}

async function fetchEmailDomainInBackground() {
    try {
        const adminId = await fetchFallbackAdminId();
        const snap = await getDoc(doc(db, "users", adminId));
        if (snap.exists()) {
            const d = snap.data() || {};
            const rawDomain = d.domain || d.emailDomain || d.companyDomain;
            if (rawDomain && String(rawDomain).trim()) saveCachedDomain(rawDomain);
        }
    } catch { /* fallback to @ap.com */ }
}

async function refreshAdminDomainAfterLogin(adminId) {
    try {
        const snap = await getDoc(doc(db, "users", adminId));
        if (snap.exists()) {
            const d = snap.data() || {};
            const rawDomain = d.domain || d.emailDomain || d.companyDomain;
            if (rawDomain && String(rawDomain).trim()) saveCachedDomain(rawDomain);
        }
    } catch { /* ignore */ }
}

// ============================================================================
// DATE & IMAGE HELPERS
// ============================================================================

function stripPrefix(value, prefix) {
    const trimmed = String(value ?? "").trim();
    if (!trimmed) return "";
    return trimmed.toLowerCase().startsWith(prefix.toLowerCase()) ? trimmed.slice(prefix.length).trim() : trimmed;
}

function isSafeImageUrl(url) {
    if (!url || typeof url !== "string") return false;
    const t = url.trim();
    return t.startsWith("https://") || t.startsWith("http://") || t.startsWith("data:image/");
}

function extractDriveFileId(input) {
    const trimmed = String(input ?? "").trim();
    if (!trimmed) return "";

    // Data URI or raw base64 payload (not a Drive ID)
    if (trimmed.startsWith("data:image") ||
        (trimmed.length > 200 &&
            !trimmed.startsWith("http://") &&
            !trimmed.startsWith("https://") &&
            !trimmed.startsWith("content://") &&
            !trimmed.startsWith("file://"))) {
        return "";
    }

    // Ignore Android-local URIs that browsers cannot resolve
    if (trimmed.startsWith("content://") || trimmed.startsWith("file://")) {
        return "";
    }

    // Pattern 1: /file/d/{FILE_ID}/
    const fileDMatch = trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
    if (fileDMatch) return fileDMatch[1];

    // Pattern 2: id={FILE_ID}
    const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
    if (idParamMatch) return idParamMatch[1];

    // Pattern 3: /d/{FILE_ID} (e.g. lh3.googleusercontent.com/d/FILE_ID)
    const dMatch = trimmed.match(/\/d\/([a-zA-Z0-9_-]{10,})/);
    if (dMatch) return dMatch[1];

    // Pattern 4: Other Drive / googleusercontent URLs
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
        if (!trimmed.includes("drive.google.com") && !trimmed.includes("googleusercontent.com")) {
            return "";
        }
        const withoutQuery = trimmed.split(/[?#]/)[0];
        const lastPart = withoutQuery.substring(withoutQuery.lastIndexOf("/") + 1).trim();
        if (/^[a-zA-Z0-9_-]{15,}$/.test(lastPart)) return lastPart;
        return "";
    }

    // Pattern 5: Raw Drive File ID
    return /^[a-zA-Z0-9_-]{15,}$/.test(trimmed) ? trimmed : "";
}

function appendCandidatesForSource(raw, out) {
    const t = String(raw ?? "").trim();
    if (!t || t.startsWith("content://") || t.startsWith("file://")) return;

    const addUnique = (url) => {
        if (url && !out.includes(url)) out.push(url);
    };

    // Data URI or raw base64 image payload (matches AdvanceImagePreview)
    if (t.startsWith("data:image/")) {
        addUnique(t);
        return;
    }
    if (t.length > 200 && !t.startsWith("http://") && !t.startsWith("https://")) {
        const clean = t.includes(",") ? t.substring(t.indexOf(",") + 1).trim() : t;
        if (/^[A-Za-z0-9+/=\r\n]+$/.test(clean)) {
            addUnique(`data:image/jpeg;base64,${clean.replace(/[\r\n]/g, "")}`);
        }
        return;
    }

    // Google Drive URL or raw Drive File ID: try all browser-compatible endpoints
    // (matches GoogleDriveManager.java fallback chain)
    const driveId = extractDriveFileId(t);
    if (driveId) {
        const enc = encodeURIComponent(driveId);
        addUnique(`https://drive.google.com/thumbnail?id=${enc}&sz=w2000`);
        addUnique(`https://drive.google.com/thumbnail?id=${enc}&sz=w1000`);
        addUnique(`https://lh3.googleusercontent.com/d/${enc}`);
        addUnique(`https://drive.google.com/uc?export=view&id=${enc}`);
        addUnique(`https://drive.google.com/uc?export=download&id=${enc}`);
        if (isSafeImageUrl(t) && !t.includes("/view") && !t.includes("/preview")) {
            addUnique(t);
        }
        return;
    }

    if (isSafeImageUrl(t)) {
        addUnique(t);
    }
}

function resolveImageCandidates(primary, fallback) {
    const out = [];
    appendCandidatesForSource(primary, out);
    appendCandidatesForSource(fallback, out);
    return out;
}

function applyImageWithFallback(imgEl, candidates, onLoad, onFail) {
    if (!imgEl) return;
    if (!candidates.length) {
        imgEl.classList.add("hidden");
        if (onFail) onFail();
        return;
    }
    imgEl.referrerPolicy = "no-referrer";
    let idx = 0;
    const tryNext = () => {
        if (idx >= candidates.length) {
            imgEl.classList.add("hidden");
            if (onFail) onFail();
            return;
        }
        imgEl.src = candidates[idx++];
    };
    imgEl.onload = () => {
        imgEl.classList.remove("hidden");
        if (onLoad) onLoad();
    };
    imgEl.onerror = tryNext;
    tryNext();
}

const imageViewerState = {
    scale: 1,
    tx: 0,
    ty: 0,
    startDist: 0,
    startScale: 1,
    panStartX: 0,
    panStartY: 0,
    panOriginX: 0,
    panOriginY: 0,
    moved: false,
    lastTapAt: 0,
    lastTouchEndAt: 0,
    tapTimer: null
};

function applyImageViewerTransform() {
    const modalImg = $("imageModalImg");
    if (!modalImg) return;
    if (imageViewerState.scale <= 1.01) {
        imageViewerState.scale = 1;
        imageViewerState.tx = 0;
        imageViewerState.ty = 0;
        modalImg.style.transform = "";
        modalImg.classList.remove("is-zoomed");
    } else {
        modalImg.style.transform = `translate3d(${imageViewerState.tx}px, ${imageViewerState.ty}px, 0) scale(${imageViewerState.scale})`;
        modalImg.classList.add("is-zoomed");
    }
}

function resetImageViewer() {
    if (imageViewerState.tapTimer) {
        clearTimeout(imageViewerState.tapTimer);
        imageViewerState.tapTimer = null;
    }
    imageViewerState.scale = 1;
    imageViewerState.tx = 0;
    imageViewerState.ty = 0;
    imageViewerState.startDist = 0;
    imageViewerState.moved = false;
    imageViewerState.lastTapAt = 0;
    applyImageViewerTransform();
}

function openImagePreview(title, src) {
    if (!isSafeImageUrl(src)) return;
    const modalImg = $("imageModalImg");
    resetImageViewer();
    modalImg.referrerPolicy = "no-referrer";
    modalImg.classList.toggle("is-signature", /signature/i.test(String(title || "")));
    $("imageModalTitle").textContent = title;

    const hiRes = src.includes("drive.google.com/thumbnail?") && src.includes("sz=w1000")
        ? src.replace("sz=w1000", "sz=w2000")
        : src;
    modalImg.onerror = () => {
        if (modalImg.src !== src) {
            modalImg.onerror = null;
            modalImg.src = src;
        }
    };
    modalImg.src = hiRes;
    $("imageModal").classList.remove("hidden");
}

// ============================================================================
// SCREEN NAVIGATION (matches Android Activities)
// ============================================================================

function navigateScreen(screen) {
    state.activeScreen = screen;
    ["home", "attendance", "payslips"].forEach((s) => {
        $(`screen-${s}`).classList.toggle("hidden", s !== screen);
    });

    const isHome = screen === "home";
    $("topBarBackBtn").classList.toggle("hidden", isHome);
    $("topBarEmployeeBadge").classList.toggle("hidden", screen === "payslips");
    $("logoutBtn").classList.toggle("hidden", !isHome);

    if (screen === "home") {
        $("topBarTitle").textContent = "Payroll Hub";
    } else if (screen === "attendance") {
        $("topBarTitle").textContent = "Attendance History";
        if (!state.attendanceLoadedKey) loadAttendance(false);
    } else if (screen === "payslips") {
        $("topBarTitle").textContent = "My Payslips";
        if (state.payslipsLoadedMonths === 0) loadPayslips(12, false);
    }
    window.scrollTo({ top: 0, behavior: "auto" });
}

// ============================================================================
// AUTH & ROLE GATE (EMPLOYEES ONLY)
// ============================================================================

async function handleSignedInUser(user) {
    showView("bootLoader");
    setAlert("loginError", "");

    try {
        const userSnap = await getDoc(doc(db, "users", user.uid));
        if (!userSnap.exists()) {
            await signOut(auth);
            showView("loginView");
            setAlert("loginError", "Account profile not found. Please contact your site manager.");
            return;
        }

        const userData = userSnap.data() || {};
        if (userData.isDeleted === true) {
            await signOut(auth);
            showView("loginView");
            setAlert("loginError", "This employee account has been deactivated. Please contact your employer.");
            return;
        }

        const role = String(userData.role ?? "").trim().toLowerCase();
        if (role !== "employee") {
            await signOut(auth);
            showView("loginView");
            setAlert("loginError", "This portal is for employees only. Admin accounts must use the Android app.");
            return;
        }

        const subResult = await checkEmployeeSubscriptionReadOnly(userData);
        if (!subResult.isActive) {
            $("expiredMessage").textContent = subResult.message || "Your company subscription is currently inactive or expired. Please contact your employer.";
            showView("expiredView");
            return;
        }

        resetDashboardState();
        state.user = user;
        state.userDoc = userData;
        state.adminId = String(userData.adminId ?? "").trim() || DEFAULT_FALLBACK_ADMIN_ID;
        state.identity = String(userData.linkedIdentity ?? "").trim();

        $("identityChip").textContent = `ID: ${state.identity || "--"}`;
        $("homeMetaPill").textContent = `Firebase Project: ${firebaseConfig.projectId}`;

        showView("dashboardView");
        navigateScreen("home");

        refreshAdminDomainAfterLogin(state.adminId);
        await loadEmployeeProfile(false);
        await loadAdvances(false);
    } catch (err) {
        console.error("Session validation failed:", err);
        await signOut(auth).catch(() => {});
        showView("loginView");
        setAlert("loginError", mapAuthError(err));
    }
}

function resetDashboardState() {
    state.user = null;
    state.userDoc = null;
    state.adminId = DEFAULT_FALLBACK_ADMIN_ID;
    state.identity = "";
    state.workerId = "";
    state.profileSource = "";
    state.foundInNormal = false;
    state.profileData = {};
    state.advances = [];
    state.advancesLoaded = false;
    state.advancesLoading = false;
    state.advFilterMonth = -1;
    state.advFilterYear = new Date().getFullYear();
    state.attendanceDays = [];
    state.attendanceLoadedKey = "";
    state.payslips = [];
    state.payslipsLoadedMonths = 0;
    state.payslipsDetailsCache = { normal: null, govt: null, loadedForAdmin: "" };
    state.activePayslip = null;

    $("heroName").textContent = "Employee";
    $("designationChip").classList.add("hidden");
    $("identityChip").textContent = "ID: --";
    $("profMonthlyRate").textContent = "--";
    $("profStdDays").textContent = "--";
    $("profStdHours").textContent = "--";
    $("advTotalAmount").textContent = "₹0.00";
    $("advCountBadge").textContent = "0 tx";
    $("filterDisplayText").textContent = "SHOWING: ALL TIME";
    $("heroAvatarImg").classList.add("hidden");
    $("heroAvatarIcon").classList.remove("hidden");
    $("signatureBox").classList.add("hidden");
    $("advancesList").innerHTML = "";
    $("attendanceList").innerHTML = "";
    $("payslipsList").innerHTML = "";
    setAlert("profileStatus", "");
    ["advanceFilterModal", "passwordModal", "payslipModal", "logoutModal", "imageModal", "forgotModal"].forEach(closeModal);
}

function isCompanyDocActive(data) {
    if (!data) return false;
    const status = String(data.subscription_status ?? "").trim().toUpperCase();
    if (status === "EXPIRED") return false;
    const expiry = Number(data.subscription_expiry ?? 0);
    if (expiry > 0) return Date.now() < expiry;
    return status === "ACTIVE";
}

async function verifySubscriptionByEmail(email) {
    const clean = String(email ?? "").trim().toLowerCase();
    if (!clean) return { isActive: false, message: "No company email found." };
    try {
        const snap = await getDoc(doc(db, "companies", clean));
        if (!snap.exists()) return { isActive: false, message: "Company document not found." };
        return isCompanyDocActive(snap.data())
            ? { isActive: true, message: "Subscription active." }
            : { isActive: false, message: "Company subscription expired. Please contact your employer." };
    } catch {
        return { isActive: false, message: "Unable to verify company subscription." };
    }
}

async function verifySubscriptionByAdminId(adminId) {
    const clean = String(adminId ?? "").trim();
    if (!clean) return { isActive: false, message: "Admin ID missing." };
    try {
        const adminSnap = await getDoc(doc(db, "users", clean));
        if (adminSnap.exists()) {
            const d = adminSnap.data() || {};
            const email = String(d.email ?? d.company_admin_email ?? "").trim().toLowerCase();
            if (email) {
                const emailRes = await verifySubscriptionByEmail(email);
                if (emailRes.isActive) return emailRes;
            }
            if ("subscription_expiry" in d || "subscription_status" in d) {
                if (isCompanyDocActive(d)) return { isActive: true, message: "Subscription active." };
            }
        }
        const compSnap = await getDoc(doc(db, "companies", clean));
        if (compSnap.exists() && isCompanyDocActive(compSnap.data())) {
            return { isActive: true, message: "Subscription active." };
        }
    } catch { /* fall through */ }
    return { isActive: false, message: "Company subscription expired. Please contact your employer." };
}

async function fetchFallbackAdminId() {
    try {
        const snap1 = await getDoc(doc(db, "settings", "payment_config"));
        if (snap1.exists()) {
            const d = snap1.data() || {};
            const id = String(d.default_admin_id ?? d.fallback_admin_id ?? "").trim();
            if (id) return id;
        }
    } catch { /* ignore */ }
    try {
        const snap2 = await getDoc(doc(db, "app_config", "payment_info"));
        if (snap2.exists()) {
            const d = snap2.data() || {};
            const id = String(d.default_admin_id ?? d.fallback_admin_id ?? "").trim();
            if (id) return id;
        }
    } catch { /* ignore */ }
    return DEFAULT_FALLBACK_ADMIN_ID;
}

async function checkEmployeeSubscriptionReadOnly(userData) {
    const docAdminEmail = String(userData.company_admin_email ?? "").trim().toLowerCase();
    const docAdminId = String(userData.adminId ?? "").trim();
    if (docAdminEmail) {
        const res = await verifySubscriptionByEmail(docAdminEmail);
        if (res.isActive) return res;
    }
    if (docAdminId) {
        const res = await verifySubscriptionByAdminId(docAdminId);
        if (res.isActive) return res;
    }
    const fallbackAdminId = await fetchFallbackAdminId();
    if (fallbackAdminId && fallbackAdminId !== docAdminId) {
        const res = await verifySubscriptionByAdminId(fallbackAdminId);
        if (res.isActive) return res;
    }
    return { isActive: false, message: "Company subscription expired. Please contact your employer." };
}

function mapAuthError(err) {
    const code = String(err?.code ?? "");
    if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
        return "Wrong Gate Pass No. or password.";
    }
    if (code === "auth/invalid-email") return "Enter a valid Gate Pass No. or email.";
    if (code === "auth/too-many-requests") return "Too many failed tries. Please wait a minute.";
    if (code === "auth/network-request-failed") return "No internet connection.";
    if (code === "auth/requires-recent-login") return "For security, please log out and log back in before changing your password.";
    if (code === "auth/weak-password") return "Password must be at least 6 characters.";
    if (code === "permission-denied") return "Access denied by database rules.";
    return err?.message || "Something went wrong. Please try again.";
}

// ============================================================================
// PROFILE LOOKUP (Normal priority: Regular -> Attendance -> Normal Payroll Master;
// Govt fallback ONLY if absent from all 3 Normal collections)
// ============================================================================

async function findWorkerByIdentity(colRef, identity) {
    if (!identity) return null;
    try {
        const sLower = await getDocs(query(colRef, where("identityLower", "==", identity.toLowerCase()), limit(1)));
        if (!sLower.empty) return sLower.docs[0];
    } catch { /* fallback */ }
    try {
        const sExact = await getDocs(query(colRef, where("identity", "==", identity), limit(1)));
        if (!sExact.empty) return sExact.docs[0];
    } catch { /* ignore */ }
    return null;
}

function mergeWorkerDetails(target, data) {
    if (!data) return;
    const name = String(data.workerName ?? data.name ?? "").trim();
    if (name) target.workerName = name;

    const desig = String(data.designation ?? "").trim();
    if (desig) target.designation = desig;

    const dept = String(data.department ?? "").trim();
    if (dept) target.department = dept;

    const rateVal = data.monthlyRate ?? data.rate;
    if (rateVal !== undefined && rateVal !== null && rateVal !== "") {
        const n = Number(rateVal);
        if (Number.isFinite(n)) target.monthlyRate = n;
    }

    const daysVal = data.standardDays ?? data.stdDays;
    if (daysVal !== undefined && daysVal !== null && daysVal !== "") {
        const n = parseInt(daysVal, 10);
        if (Number.isFinite(n)) target.standardDays = n;
    }

    const hrsVal = data.standardHours ?? data.stdHours;
    if (hrsVal !== undefined && hrsVal !== null && hrsVal !== "") {
        const n = parseInt(hrsVal, 10);
        if (Number.isFinite(n)) target.standardHours = n;
    }

    const photoPrimary = data.photoDriveId || data.photoUrl || data.photo || data.imageUrl || data.workerPhoto || data.avatar || data.picture || data.photoUri || data.imageUri || data.image || "";
    const photoFallback = data.photoUrl || data.photo || data.imageUrl || data.workerPhoto || data.avatar || data.picture || data.photoUri || data.imageUri || data.image || "";
    if (photoPrimary || photoFallback) {
        target.photoPrimary = String(photoPrimary || "");
        target.photoFallback = String(photoFallback || "");
    }

    const sigPrimary = data.signatureDriveId || data.signatureUrl || data.signature || data.workerSignature || data.signatureUri || data.signUrl || data.sign || "";
    const sigFallback = data.signatureUrl || data.signature || data.workerSignature || data.signatureUri || data.signUrl || data.sign || "";
    if (sigPrimary || sigFallback) {
        target.sigPrimary = String(sigPrimary || "");
        target.sigFallback = String(sigFallback || "");
    }
}

async function loadEmployeeProfile(showFeedback = false) {
    const adminId = state.adminId;
    const identity = state.identity;
    if (!identity) {
        setAlert("profileStatus", "No Gate Pass No. linked to this account.");
        return;
    }
    setAlert("profileStatus", "");

    const regCol = collection(db, "users", adminId, "workers");
    const attCol = collection(db, "attendance_module", "users", adminId, "attendance_workers", "all");
    const payrollCol = collection(db, "payroll_module", "users", adminId, "master_workers", "all");
    const govtCol = collection(db, "payroll_govt_module", "users", adminId, "master_workers", "all");

    let foundDoc = await findWorkerByIdentity(regCol, identity);
    let foundInNormal = Boolean(foundDoc);

    if (!foundDoc) {
        foundDoc = await findWorkerByIdentity(attCol, identity);
        if (foundDoc) foundInNormal = true;
    }
    if (!foundDoc) {
        foundDoc = await findWorkerByIdentity(payrollCol, identity);
        if (foundDoc) foundInNormal = true;
    }

    const merged = {};
    if (foundInNormal && foundDoc) {
        const d0 = foundDoc.data() || {};
        state.workerId = String(d0.workerId ?? "").trim() || foundDoc.id;
        state.foundInNormal = true;

        const [regRes, attRes, payRes] = await Promise.allSettled([
            getDoc(doc(db, "users", adminId, "workers", state.workerId)),
            getDoc(doc(db, "attendance_module", "users", adminId, "attendance_workers", "all", state.workerId)),
            getDoc(doc(db, "payroll_module", "users", adminId, "master_workers", "all", state.workerId))
        ]);
        const regData = regRes.status === "fulfilled" && regRes.value.exists() ? regRes.value.data() : null;
        const attData = attRes.status === "fulfilled" && attRes.value.exists() ? attRes.value.data() : null;
        const payData = payRes.status === "fulfilled" && payRes.value.exists() ? payRes.value.data() : null;

        if (!regData && !attData && !payData) mergeWorkerDetails(merged, d0);
        else {
            if (regData) mergeWorkerDetails(merged, regData);
            if (attData) mergeWorkerDetails(merged, attData);
            if (payData) mergeWorkerDetails(merged, payData);
        }
    } else {
        const govtDoc = await findWorkerByIdentity(govtCol, identity);
        if (govtDoc) {
            state.workerId = govtDoc.id;
            state.foundInNormal = false;
            mergeWorkerDetails(merged, govtDoc.data() || {});
        } else {
            state.workerId = "";
            setAlert("profileStatus", "Worker profile not found.");
        }
    }

    state.profileData = merged;
    $("profileUpdatedText").textContent = `Updated ${formatNowTime()}`;
    renderProfile();
    if (showFeedback) showToast("Refreshed");
}

function renderProfile() {
    const p = state.profileData || {};
    const name = p.workerName || state.identity || "Employee";

    $("heroName").textContent = name;
    if (p.designation) {
        $("designationChip").textContent = p.designation;
        $("designationChip").classList.remove("hidden");
        $("identityChip").textContent = `• ID: ${state.identity || "--"}`;
    } else {
        $("designationChip").classList.add("hidden");
        $("identityChip").textContent = `ID: ${state.identity || "--"}`;
    }

    $("profMonthlyRate").textContent = p.monthlyRate !== undefined ? `₹${formatMoney(p.monthlyRate)}` : "--";
    $("profStdDays").textContent = p.standardDays !== undefined ? `${p.standardDays} Days` : "--";
    $("profStdHours").textContent = p.standardHours !== undefined ? `${p.standardHours} Hrs` : "--";

    $("attProfileName").textContent = name;
    const subParts = [p.designation, p.department, state.identity ? `ID: ${state.identity}` : ""].filter(Boolean);
    $("attProfileSub").textContent = subParts.join(" • ") || "--";

    const photoCandidates = resolveImageCandidates(p.photoPrimary, p.photoFallback);
    $("heroAvatarIcon").classList.remove("hidden");
    $("heroAvatarImg").classList.add("hidden");
    if (photoCandidates.length) {
        applyImageWithFallback(
            $("heroAvatarImg"),
            photoCandidates,
            () => $("heroAvatarIcon").classList.add("hidden"),
            () => $("heroAvatarIcon").classList.remove("hidden")
        );
    }

    const sigCandidates = resolveImageCandidates(p.sigPrimary, p.sigFallback);
    if (sigCandidates.length) {
        $("signatureBox").classList.remove("hidden");
        applyImageWithFallback(
            $("profSignatureImg"),
            sigCandidates,
            null,
            () => $("signatureBox").classList.add("hidden")
        );
    } else {
        $("signatureBox").classList.add("hidden");
    }
}

// ============================================================================
// ADVANCE HISTORY (matches EmployeeDashboardActivity.kt)
// ============================================================================

function parseTransactionDateMillis(data) {
    if (!data) return 0;
    const ts = data.timestamp;
    if (ts && typeof ts.toMillis === "function") return ts.toMillis();
    if (ts && typeof ts.seconds === "number") return ts.seconds * 1000;
    if (typeof ts === "number" && ts > 0) return ts;

    const dateStr = String(data.date ?? "").trim();
    if (dateStr) {
        const dmy = dateStr.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
        if (dmy) {
            const d = parseInt(dmy[1], 10);
            const m = parseInt(dmy[2], 10) - 1;
            let y = parseInt(dmy[3], 10);
            if (y < 100) y += 2000;
            const dt = new Date(y, m, d);
            if (!Number.isNaN(dt.getTime())) return dt.getTime();
        }
        const ymd = dateStr.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
        if (ymd) {
            const dt = new Date(parseInt(ymd[1], 10), parseInt(ymd[2], 10) - 1, parseInt(ymd[3], 10));
            if (!Number.isNaN(dt.getTime())) return dt.getTime();
        }
        const parsed = Date.parse(dateStr);
        if (!Number.isNaN(parsed)) return parsed;
    }

    const addedAt = Number(data.addedAt ?? 0);
    return Number.isFinite(addedAt) ? addedAt : 0;
}

function updateAdvanceFilterText() {
    if (state.advFilterMonth === -1) {
        $("filterDisplayText").textContent = "SHOWING: ALL TIME";
    } else {
        $("filterDisplayText").textContent = `SHOWING: ${MONTH_SHORT[state.advFilterMonth] || ""} ${state.advFilterYear}`;
    }
}

async function loadAdvances(showFeedback = false) {
    if (state.advancesLoading) return;
    if (!state.workerId) {
        $("advancesLoading").classList.add("hidden");
        $("advancesEmpty").classList.remove("hidden");
        return;
    }

    state.advancesLoading = true;
    $("advancesLoading").classList.remove("hidden");
    $("advancesEmpty").classList.add("hidden");
    $("advancesList").innerHTML = "";

    try {
        const snap = await getDocs(collection(db, "workers", state.workerId, "transactions"));
        const rows = [];
        snap.forEach((docSnap) => {
            const d = docSnap.data();
            if (d && d.deleted !== true) {
                rows.push({
                    id: docSnap.id,
                    ...d,
                    _sortMs: parseTransactionDateMillis(d),
                    _addedAt: Number(d.addedAt ?? 0)
                });
            }
        });
        rows.sort((a, b) => (b._sortMs - a._sortMs) || (b._addedAt - a._addedAt));
        state.advances = rows;
        state.advancesLoaded = true;
        renderAdvances();
        if (showFeedback) showToast("Advances updated");
    } catch (err) {
        console.error("Failed to load advances:", err);
        $("advancesEmpty").classList.remove("hidden");
    } finally {
        state.advancesLoading = false;
        $("advancesLoading").classList.add("hidden");
    }
}

function renderAdvances() {
    updateAdvanceFilterText();
    const filtered = state.advFilterMonth === -1
        ? state.advances
        : state.advances.filter((r) => {
            if (r._sortMs <= 0) return false;
            const dt = new Date(r._sortMs);
            return dt.getFullYear() === state.advFilterYear && dt.getMonth() === state.advFilterMonth;
        });

    let total = 0;
    for (const r of filtered) total += safeDouble(r.amount);
    $("advTotalAmount").textContent = `₹${formatMoney(total)}`;
    $("advCountBadge").textContent = `${filtered.length} tx`;

    const listEl = $("advancesList");
    if (!filtered.length) {
        listEl.innerHTML = "";
        $("advancesEmpty").classList.remove("hidden");
        return;
    }
    $("advancesEmpty").classList.add("hidden");

    const txThumbFallbacks = [];
    listEl.innerHTML = filtered.map((r, idx) => {
        const dateLabel = r.date || (r._sortMs > 0 ? new Date(r._sortMs).toLocaleDateString("en-GB") : "N/A");
        const note = r.description || r.note || "Advance Payment";

        // Match AdvanceHistoryActivity.kt resolveImageSource & resolveSignatureSource field priority
        const imgFallback = r.imageUrl || r.image || r.photoUrl || r.attachmentUrl || r.driveUrl || r.imageUri || "";
        const imgPrimary = r.driveFileId || r.imageDriveId || imgFallback;
        const imgCandidates = resolveImageCandidates(imgPrimary, imgFallback);

        const sigFallback = r.signatureUrl || r.signature || r.signatureUri || "";
        const sigPrimary = r.signatureDriveId || sigFallback;
        const sigCandidates = resolveImageCandidates(sigPrimary, sigFallback);

        const imgHtml = imgCandidates.length
            ? `<img class="tx-thumb" data-tx-fb="${txThumbFallbacks.push(imgCandidates) - 1}" data-preview-title="Attachment Photo" data-preview-idx="${idx}" alt="Attachment" loading="lazy" referrerpolicy="no-referrer">`
            : "";
        const sigHtml = sigCandidates.length
            ? `<div class="tx-sig-wrap"><div class="tx-sig-label">Worker Signature:</div><img class="tx-sig-thumb" data-tx-fb="${txThumbFallbacks.push(sigCandidates) - 1}" data-preview-title="Worker Signature" data-preview-idx="${idx}" alt="Signature" loading="lazy" referrerpolicy="no-referrer"></div>`
            : "";

        return `
            <article class="m3-card tx-card">
                <div class="tx-main-row">
                    <div class="tx-left">
                        <div class="tx-dot-icon">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>
                        </div>
                        <div class="tx-info">
                            <div class="tx-date">${escapeHtml(dateLabel)}</div>
                            <div class="tx-note">${escapeHtml(note)}</div>
                        </div>
                    </div>
                    <div class="tx-amount">- ₹${escapeHtml(formatMoney(r.amount))}</div>
                </div>
                ${imgHtml}
                ${sigHtml}
            </article>
        `;
    }).join("");

    // Apply full Drive URL fallback chain to every rendered attachment & signature thumbnail
    listEl.querySelectorAll("img[data-tx-fb]").forEach((imgEl) => {
        const idx = parseInt(imgEl.getAttribute("data-tx-fb"), 10);
        const candidates = txThumbFallbacks[idx] || [];
        applyImageWithFallback(imgEl, candidates, null, () => {
            const sigWrap = imgEl.closest(".tx-sig-wrap");
            if (sigWrap) sigWrap.classList.add("hidden");
        });
    });
}

function initFilterDropdowns() {
    $("advFilterMonthSel").innerHTML = MONTH_SHORT.map((m, i) => `<option value="${i}">${m}</option>`).join("");
    const yrNow = new Date().getFullYear();
    const advYears = [];
    for (let y = 2024; y <= Math.max(2030, yrNow + 1); y++) advYears.push(y);
    $("advFilterYearSel").innerHTML = advYears.map((y) => `<option value="${y}">${y}</option>`).join("");

    $("attMonthSelect").innerHTML = MONTH_NAMES.slice(1).map((m, i) => `<option value="${i}" ${i === new Date().getMonth() ? "selected" : ""}>${m}</option>`).join("");
    const attYears = [];
    for (let y = yrNow + 1; y >= 2022; y--) attYears.push(y);
    $("attYearSelect").innerHTML = attYears.map((y) => `<option value="${y}" ${y === yrNow ? "selected" : ""}>${y}</option>`).join("");
}

// ============================================================================
// ATTENDANCE HISTORY (matches EmployeeAttendanceComposeActivity.kt 1:1)
// ============================================================================

function getAttendanceStatusStyle(rawStatus) {
    const s = String(rawStatus ?? ".").trim();
    const up = s.toUpperCase();
    if (up === "P" || up === "PRESENT") return { key: "PRESENT", text: "Present", bg: "#DCFCE7", fg: "#15803D", bd: "#86EFAC" };
    if (up === "A" || up === "ABSENT") return { key: "ABSENT", text: "Absent", bg: "#FEE2E2", fg: "#B91C1C", bd: "#FCA5A5" };
    if (up === "HD" || up === "HALF-DAY" || up === "P/2") return { key: "HALF_DAY", text: "Half-Day", bg: "#FEF3C7", fg: "#B45309", bd: "#FDE68A" };
    if (up === "OD" || up === "ON DUTY") return { key: "OTHER", text: "On Duty", bg: "#DBEAFE", fg: "#1D4ED8", bd: "#93C5FD" };
    if (up === "L" || up === "LEAVE") return { key: "OTHER", text: "Leave", bg: "#F3E8FF", fg: "#7E22CE", bd: "#D8B4FE" };
    if (up === "WO" || up === "W" || up === "WEEKLY OFF") return { key: "OTHER", text: "Weekly Off", bg: "#F1F5F9", fg: "#475569", bd: "#CBD5E1" };
    if (up === "H" || up === "HO" || up === "HOL" || up === "HOLIDAY") return { key: "HOLIDAY", text: "Holiday", bg: "#CCFBF1", fg: "#0F766E", bd: "#99F6E4" };
    return { key: "NONE", text: "Not Marked", bg: "#F1F5F9", fg: "#64748B", bd: "#E2E8F0" };
}

function shiftAttendanceMonth(delta) {
    let y = parseInt($("attYearSelect").value, 10);
    let m = parseInt($("attMonthSelect").value, 10) + delta;
    if (m < 0) { m = 11; y -= 1; }
    else if (m > 11) { m = 0; y += 1; }
    if (!Array.from($("attYearSelect").options).some((o) => parseInt(o.value, 10) === y)) return;
    $("attYearSelect").value = String(y);
    $("attMonthSelect").value = String(m);
    loadAttendance(false);
}

async function resolveAttendanceWorkerId() {
    if (state.identity) {
        const col = collection(db, "attendance_module", "users", state.adminId, "attendance_workers", "all");
        const snap = await findWorkerByIdentity(col, state.identity);
        if (snap) return snap.id;
    }
    return state.workerId || "";
}

async function loadAttendance(force = false) {
    const year = parseInt($("attYearSelect").value, 10);
    const monthZero = parseInt($("attMonthSelect").value, 10);
    const ym = getMonthFolderKey(year, monthZero + 1);
    if (!force && state.attendanceLoadedKey === ym) {
        renderAttendance();
        return;
    }

    $("attendanceLoading").classList.remove("hidden");
    $("attendanceError").classList.add("hidden");
    $("attendanceContent").classList.add("hidden");

    try {
        const attWorkerId = await resolveAttendanceWorkerId();
        if (!attWorkerId) {
            $("attendanceError").textContent = "Attendance profile not found.";
            $("attendanceError").classList.remove("hidden");
            return;
        }

        const snap = await getDoc(doc(db, "attendance_module", "users", state.adminId, "monthly_attendance", ym, attWorkerId));
        const data = snap.exists() ? (snap.data() || {}) : {};
        if (data.workerName) $("attProfileName").textContent = data.workerName;
        const dailyStatus = data.dailyStatus || {};
        const dailyOt = data.dailyOtDouble || {};
        const daysInMonth = new Date(year, monthZero + 1, 0).getDate();
        const today = new Date();

        const list = [];
        for (let i = 1; i <= daysInMonth; i++) {
            const kPad = pad2(i);
            const kRaw = String(i);
            const dt = new Date(year, monthZero, i);
            const status = dailyStatus[kPad] ?? dailyStatus[kRaw] ?? ".";
            const ot = safeDouble(dailyOt[kPad] ?? dailyOt[kRaw] ?? 0);
            list.push({
                day: kPad,
                weekday: WEEKDAYS[dt.getDay()],
                isSunday: dt.getDay() === 0,
                isToday: dt.getFullYear() === today.getFullYear() && dt.getMonth() === today.getMonth() && dt.getDate() === today.getDate(),
                otDouble: ot,
                style: getAttendanceStatusStyle(status)
            });
        }
        state.attendanceDays = list;
        state.attendanceLoadedKey = ym;
        $("attendanceContent").classList.remove("hidden");
        renderAttendance();
        if (force) showToast("Attendance updated");
    } catch (err) {
        console.error("Failed to load attendance:", err);
        $("attendanceError").textContent = "Failed to load attendance.";
        $("attendanceError").classList.remove("hidden");
    } finally {
        $("attendanceLoading").classList.add("hidden");
    }
}

function renderAttendance() {
    const days = state.attendanceDays;
    const totalDays = days.length;
    let present = 0, absent = 0, halfDay = 0, holiday = 0, otTotal = 0;
    for (const d of days) {
        if (d.style.key === "PRESENT") present++;
        else if (d.style.key === "ABSENT") absent++;
        else if (d.style.key === "HALF_DAY") halfDay++;
        else if (d.style.key === "HOLIDAY") holiday++;
        otTotal += d.otDouble;
    }
    const logged = present + absent + halfDay;
    const rate = logged > 0 ? Math.round(((present + 0.5 * halfDay) / logged) * 100) : 0;

    $("attTotalDays").textContent = String(totalDays);
    $("attPresent").textContent = String(present);
    $("attAbsent").textContent = String(absent);
    $("attRate").textContent = `${rate}%`;

    $("chipPresent").textContent = `Present (${present})`;
    $("chipAbsent").textContent = `Absent (${absent})`;
    $("chipHoliday").textContent = `Holiday (${holiday})`;

    const badges = [
        { label: "Days", value: String(totalDays), color: "#0284C7", bg: "rgba(2,132,199,0.12)" },
        { label: "Present", value: String(present), color: "#16A34A", bg: "rgba(22,163,74,0.12)" },
        { label: "Absent", value: String(absent), color: "#DC2626", bg: "rgba(220,38,38,0.12)" },
        { label: "Half-Day", value: String(halfDay), color: "#2563EB", bg: "rgba(37,99,235,0.12)" },
        holiday > 0
            ? { label: "Holiday", value: String(holiday), color: "#0F766E", bg: "rgba(15,118,110,0.12)" }
            : { label: "OT Hrs", value: `${otTotal.toFixed(1)}h`, color: "#D97706", bg: "rgba(217,119,6,0.12)" }
    ];
    $("attSummaryBadges").innerHTML = badges.map((b) => `
        <div class="summary-badge-item">
            <span class="summary-pill" style="background:${b.bg};color:${b.color};">${escapeHtml(b.value)}</span>
            <small>${escapeHtml(b.label)}</small>
        </div>
    `).join("");

    const f = state.attendanceFilter;
    const filtered = days.filter((d) => {
        if (f === "PRESENT") return d.style.key === "PRESENT";
        if (f === "ABSENT") return d.style.key === "ABSENT";
        if (f === "HOLIDAY") return d.style.key === "HOLIDAY";
        if (f === "HALF_DAY") return d.style.key === "HALF_DAY" || d.otDouble > 0;
        return true;
    });

    $("attLogHeading").textContent = `Daily Attendance Log (${filtered.length} days)`;
    $("attendanceList").innerHTML = filtered.map((d) => `
        <div class="att-day-card ${d.isToday ? "today-card" : ""}">
            <div class="att-day-left">
                <div class="day-num-box ${d.isSunday ? "day-sunday" : ""}">
                    <strong>${escapeHtml(d.day)}</strong>
                    <span>${escapeHtml(d.weekday)}</span>
                </div>
                <div class="att-day-meta">
                    <strong>Day ${escapeHtml(d.day)}${d.isToday ? " • Today" : ""}</strong>
                    <span>${d.otDouble > 0 ? `OT Double: ${escapeHtml(formatSimpleNumber(d.otDouble))} hrs` : (d.isSunday ? "Sunday" : "Regular Day")}</span>
                </div>
            </div>
            <span class="att-status-pill" style="background:${d.style.bg};color:${d.style.fg};border-color:${d.style.bd};">${escapeHtml(d.style.text)}</span>
        </div>
    `).join("");
}

// ============================================================================
// MY PAYSLIPS (matches EmployeePayslipsActivity.kt 1:1 + Form-V print layout)
// ============================================================================

function isActiveMasterStatus(status) {
    const s = String(status ?? "").trim().toLowerCase();
    return s !== "inactive" && s !== "left" && s !== "deactivated";
}

function recordBelongsToEmployee(recordIdentity, targetIdentity) {
    const t = String(targetIdentity ?? "").trim().toLowerCase();
    const r = String(recordIdentity ?? "").trim().toLowerCase();
    return (!t || !r) ? true : (r === t);
}

function payslipCompletenessScore(r) {
    let score = 0;
    if (r.netPayable !== undefined && r.netPayable !== null) score += 2;
    if (r.grossWages !== undefined && r.grossWages !== null) score++;
    if (r.totalEarnings !== undefined && r.totalEarnings !== null) score++;
    if (r.totalDeductions !== undefined && r.totalDeductions !== null) score++;
    if (r.presentDays !== undefined && r.presentDays !== null) score++;
    if (r.totalHours !== undefined && r.totalHours !== null) score++;
    if (r.advance !== undefined && r.advance !== null) score++;
    if (r.hourlyRate !== undefined && r.hourlyRate !== null) score++;
    if (safeDouble(r.netPayable) !== 0) score++;
    return score;
}

function shouldReplaceCandidate(existing, candidate, primaryIdsLower, targetIdentity) {
    const matchesPrimary = (c) => {
        if (!primaryIdsLower.size) return false;
        const dL = String(c.docId ?? "").trim().toLowerCase();
        const eL = String(c.record.employeeId ?? "").trim().toLowerCase();
        return (dL && primaryIdsLower.has(dL)) || (eL && primaryIdsLower.has(eL));
    };
    const cP = matchesPrimary(candidate);
    const eP = matchesPrimary(existing);
    if (cP !== eP) return cP;

    const target = String(targetIdentity ?? "").trim().toLowerCase();
    if (target) {
        const cExact = String(candidate.record.identity ?? "").trim().toLowerCase() === target;
        const eExact = String(existing.record.identity ?? "").trim().toLowerCase() === target;
        if (cExact !== eExact) return cExact;
    }

    const cUpd = Number(candidate.record.lastUpdated ?? 0);
    const eUpd = Number(existing.record.lastUpdated ?? 0);
    if (cUpd !== eUpd) return cUpd > eUpd;

    const cScore = payslipCompletenessScore(candidate.record);
    const eScore = payslipCompletenessScore(existing.record);
    if (cScore !== eScore) return cScore > eScore;

    return String(candidate.record.employeeId || candidate.docId || "").trim()
        < String(existing.record.employeeId || existing.docId || "").trim();
}

function deduplicatePayslips(candidates, primaryRegIdsLower, primaryGovtIdsLower, targetIdentity) {
    const best = new Map();
    for (const c of candidates) {
        if (!recordBelongsToEmployee(c.record.identity, targetIdentity)) continue;
        const key = `${c.isGovt ? "GOVT" : "REG"}_${c.record.year}_${c.record.month}`;
        const prev = best.get(key);
        const primarySet = c.isGovt ? primaryGovtIdsLower : primaryRegIdsLower;
        if (!prev || shouldReplaceCandidate(prev, c, primarySet, targetIdentity)) best.set(key, c);
    }
    return Array.from(best.values()).sort((a, b) =>
        (b.record.year - a.record.year) ||
        (b.record.month - a.record.month) ||
        ((a.isGovt ? 1 : 0) - (b.isGovt ? 1 : 0))
    );
}

function getEffectiveCompanySync(isGovt) {
    const raw = isGovt ? state.payslipsDetailsCache.govt : state.payslipsDetailsCache.normal;
    if (!raw || typeof raw !== "object") return { ...DEFAULT_PAYSLIP_COMPANY };
    const name = String(raw.companyName ?? "").trim();
    const phone = String(raw.phone ?? "").trim();
    const email = stripPrefix(raw.email, "Email:");
    const address = stripPrefix(raw.address, "Address:");
    if (!name && !phone && !email && !address) return { ...DEFAULT_PAYSLIP_COMPANY };
    return { companyName: name || DEFAULT_PAYSLIP_COMPANY.companyName, phone, email, address };
}

async function fetchPayslipCompanyDetails(isGovt) {
    const adminId = state.adminId;
    if (state.payslipsDetailsCache.loadedForAdmin !== adminId) {
        try {
            const snap = await getDoc(doc(db, "users", adminId));
            const data = snap.exists() ? (snap.data() || {}) : {};
            state.payslipsDetailsCache = {
                normal: data.normalPayslipDetails || null,
                govt: data.govtPayslipDetails || null,
                loadedForAdmin: adminId
            };
        } catch {
            state.payslipsDetailsCache = { normal: null, govt: null, loadedForAdmin: adminId };
        }
    }
    return getEffectiveCompanySync(isGovt);
}

async function queryIdentityDocs(colRef, targetIdentity, targetLower, includeEmpId) {
    const tasks = [];
    if (targetLower) tasks.push(getDocs(query(colRef, where("identityLower", "==", targetLower))));
    if (targetIdentity) tasks.push(getDocs(query(colRef, where("identity", "==", targetIdentity))));
    if (includeEmpId && targetIdentity) tasks.push(getDocs(query(colRef, where("employeeId", "==", targetIdentity))));
    const results = await Promise.allSettled(tasks);
    const docs = [];
    for (const res of results) {
        if (res.status === "fulfilled" && res.value) res.value.forEach((d) => docs.push(d));
    }
    return docs;
}

async function loadPayslips(monthsBack = 12, force = false) {
    const totalMonths = monthsBack + 2;
    if (!force && state.payslipsLoadedMonths >= totalMonths) {
        renderPayslips();
        return;
    }
    if (force) state.payslipsDetailsCache.loadedForAdmin = "";

    $("payslipsLoading").classList.remove("hidden");
    $("payslipsEmpty").classList.add("hidden");
    $("payslipsList").innerHTML = "";
    $("payslipsRangeText").textContent = `Checking ${totalMonths} months...`;
    $("loadMorePayslipsBtn").classList.toggle("hidden", monthsBack >= 34);

    try {
        const adminId = state.adminId;
        const targetIdentity = state.identity.trim();
        const targetLower = targetIdentity.toLowerCase();

        await Promise.allSettled([fetchPayslipCompanyDetails(false), fetchPayslipCompanyDetails(true)]);

        const regIds = new Set();
        const govtIds = new Set();
        const primaryRegIdsLower = new Set();
        const primaryGovtIdsLower = new Set();
        let resolvedIdentity = targetIdentity;

        if (state.workerId && state.foundInNormal) regIds.add(state.workerId);
        if (targetIdentity) regIds.add(targetIdentity);

        const [regDocs, govtDocs, stdDocs, attDocs, govtAttDocs] = await Promise.all([
            queryIdentityDocs(collection(db, "payroll_module", "users", adminId, "master_workers", "all"), targetIdentity, targetLower, true),
            queryIdentityDocs(collection(db, "payroll_govt_module", "users", adminId, "master_workers", "all"), targetIdentity, targetLower, true),
            queryIdentityDocs(collection(db, "users", adminId, "workers"), targetIdentity, targetLower, false),
            queryIdentityDocs(collection(db, "attendance_module", "users", adminId, "attendance_workers", "all"), targetIdentity, targetLower, false),
            queryIdentityDocs(collection(db, "attendance_govt_module", "users", adminId, "attendance_workers", "all"), targetIdentity, targetLower, false)
        ]);

        const collectIds = (docs, targetSet, primarySet) => {
            for (const d of docs) {
                const data = d.data() || {};
                const docIdty = String(data.identity ?? "").trim();
                if (targetIdentity && docIdty && docIdty.toLowerCase() !== targetLower) continue;
                if (!resolvedIdentity && docIdty) resolvedIdentity = docIdty;
                targetSet.add(d.id);
                const empId = String(data.employeeId ?? "").trim();
                if (empId) targetSet.add(empId);
                const wId = String(data.workerId ?? "").trim();
                if (wId) targetSet.add(wId);
                if (docIdty) targetSet.add(docIdty);
                const idLow = String(data.identityLower ?? "").trim();
                if (idLow) targetSet.add(idLow);
                if (primarySet && isActiveMasterStatus(data.status)) {
                    primarySet.add(d.id.toLowerCase());
                    if (empId) primarySet.add(empId.toLowerCase());
                }
            }
        };

        collectIds(regDocs, regIds, primaryRegIdsLower);
        collectIds(stdDocs, regIds, null);
        collectIds(attDocs, regIds, null);
        collectIds(govtDocs, govtIds, primaryGovtIdsLower);
        collectIds(govtAttDocs, govtIds, null);

        if (!govtIds.size && !primaryRegIdsLower.size && state.workerId) govtIds.add(state.workerId);
        if (targetIdentity && govtIds.size) govtIds.add(targetIdentity);

        const resolvedLower = resolvedIdentity.toLowerCase();
        const months = [];
        const cursor = new Date();
        cursor.setDate(1);
        cursor.setMonth(cursor.getMonth() + 1);
        for (let i = 0; i < totalMonths; i++) {
            months.push({ year: cursor.getFullYear(), month: cursor.getMonth() + 1 });
            cursor.setMonth(cursor.getMonth() - 1);
        }

        const candidates = [];
        const scanTasks = [];
        const scanModule = (rootCol, isGovt, idSet) => {
            for (const { year, month } of months) {
                const mk = getMonthFolderKey(year, month);
                const colRef = collection(db, rootCol, "users", adminId, "monthly_records", mk);
                for (const id of idSet) {
                    if (!id || id.includes("/")) continue;
                    scanTasks.push(
                        getDoc(doc(colRef, id)).then((snap) => {
                            if (snap.exists()) {
                                const data = { ...snap.data(), year, month };
                                if (!data.employeeId) data.employeeId = snap.id;
                                candidates.push({ docId: snap.id, record: data, isGovt });
                            }
                        }).catch(() => {})
                    );
                }
                if (resolvedIdentity) {
                    scanTasks.push(
                        getDocs(query(colRef, where("identityLower", "==", resolvedLower))).then((qs) => {
                            qs.forEach((snap) => {
                                const data = { ...snap.data(), year, month };
                                if (!data.employeeId) data.employeeId = snap.id;
                                candidates.push({ docId: snap.id, record: data, isGovt });
                            });
                        }).catch(() => {})
                    );
                    scanTasks.push(
                        getDocs(query(colRef, where("identity", "==", resolvedIdentity))).then((qs) => {
                            qs.forEach((snap) => {
                                const data = { ...snap.data(), year, month };
                                if (!data.employeeId) data.employeeId = snap.id;
                                candidates.push({ docId: snap.id, record: data, isGovt });
                            });
                        }).catch(() => {})
                    );
                }
            }
        };

        scanModule("payroll_module", false, regIds);
        scanModule("payroll_govt_module", true, govtIds);

        await Promise.allSettled(scanTasks);
        state.payslips = deduplicatePayslips(candidates, primaryRegIdsLower, primaryGovtIdsLower, resolvedIdentity);
        state.payslipsLoadedMonths = totalMonths;
        $("payslipsRangeText").textContent = `Recent ${totalMonths} months • Updated ${formatNowTime()}`;
        renderPayslips();
        if (force) showToast("Payslips updated");
    } catch (err) {
        console.error("Failed to load payslips:", err);
        $("payslipsEmpty").classList.remove("hidden");
    } finally {
        $("payslipsLoading").classList.add("hidden");
    }
}

function getEffectiveHourlyRate(r) {
    const stored = safeDouble(r.hourlyRate);
    if (stored > 0) return stored;
    const rate = safeDouble(r.currentMonthRate ?? r.monthlyRate);
    const d = safeDouble(r.currentMonthStandardDays ?? r.standardDays);
    const h = safeDouble(r.currentMonthStandardHours ?? r.standardHours);
    return (rate > 0 && d > 0 && h > 0) ? (rate / (d * h)) : 0;
}

function computeNormalSlipNumbers(r) {
    const hrRate = getEffectiveHourlyRate(r);
    const totalHours = safeDouble(r.totalHours);
    const otDoubleHrs = safeDouble(r.otDouble);
    let otDoubleAmt = safeDouble(r.otDoubleAmount);
    if (otDoubleAmt <= 0 && otDoubleHrs > 0 && hrRate > 0) otDoubleAmt = otDoubleHrs * hrRate * 2;
    const storedGross = safeDouble(r.grossWages);
    const stdGross = totalHours * hrRate;
    const displayGross = stdGross > 0 ? stdGross : storedGross;

    const earnings = [{ label: "Gross Wages", amount: displayGross }];
    if (otDoubleAmt > 0) earnings.push({ label: "OT Double Earnings (2x)", amount: otDoubleAmt });
    [["DA", r.da], ["HRA", r.hra], ["Special Allowance", r.specialAllowance], ["Bonus", r.bonus],
     ["Leave With Wages", r.leaveWithWages], ["Holiday Wages", r.holidayWages], ["Other Earnings", r.otherEarnings], ["Room Rent", r.roomRent]
    ].forEach(([l, v]) => { const n = safeDouble(v); if (n > 0) earnings.push({ label: l, amount: n }); });

    const adj = safeDouble(r.adjustmentPreviousMonth);
    if (adj < 0) earnings.push({ label: "Adjustment (-)", amount: adj });

    let extraESum = 0;
    if (Array.isArray(r.additionalEarnings)) {
        for (const item of r.additionalEarnings) {
            const amt = safeDouble(item?.amount);
            if (amt > 0) { earnings.push({ label: item?.name || "Earning", amount: amt }); extraESum += amt; }
        }
    }

    const deductions = [];
    let dedSum = 0;
    [["PF", r.pf], ["ESIC", r.esic], ["PT", r.pt], ["Advance", r.advance], ["1st Wages", r.firstWages], ["2nd Wages", r.secondWages]]
        .forEach(([l, v]) => { const n = safeDouble(v); if (n > 0) { deductions.push({ label: l, amount: n }); dedSum += n; } });
    if (Array.isArray(r.additionalDeductions)) {
        for (const item of r.additionalDeductions) {
            const amt = safeDouble(item?.amount);
            if (amt > 0) { deductions.push({ label: item?.name || "Deduction", amount: amt }); dedSum += amt; }
        }
    }

    const displayEarnings = displayGross + otDoubleAmt
        + safeDouble(r.da) + safeDouble(r.hra) + safeDouble(r.specialAllowance)
        + safeDouble(r.bonus) + safeDouble(r.leaveWithWages) + safeDouble(r.holidayWages)
        + safeDouble(r.otherEarnings) + adj + safeDouble(r.roomRent) + extraESum;
    const displayDeductions = (r.totalDeductions !== undefined && r.totalDeductions !== null) ? safeDouble(r.totalDeductions) : dedSum;
    return { earnings, deductions, displayEarnings, displayDeductions, displayNet: displayEarnings - displayDeductions, otDoubleHrs };
}

function buildGovtFormVRows(r) {
    const addNZ = (arr, label, val) => { const n = safeDouble(val); if (Math.abs(n) > 0.0001) arr.push({ label, amount: n }); };
    const earnings = [
        { label: "Rate of wages payable: (a) Basic", amount: safeDouble(r.grossWages) },
        { label: "Rate of wages payable: (b) D.A.", amount: safeDouble(r.da) }
    ];
    const eEx = [];
    addNZ(eEx, "HRA", r.hra);
    addNZ(eEx, "Special Allowance", r.specialAllowance);
    addNZ(eEx, "Bonus", r.bonus);
    addNZ(eEx, "Leave With Wages", r.leaveWithWages);
    addNZ(eEx, "Holiday Wages", r.holidayWages);
    addNZ(eEx, "Other Earnings", r.otherEarnings);
    addNZ(eEx, "Room Rent", r.roomRent);
    if (Array.isArray(r.additionalEarnings)) for (const x of r.additionalEarnings) addNZ(eEx, x?.name || "Extra Earning", x?.amount);
    if (safeDouble(r.adjustmentPreviousMonth) < -0.001) eEx.push({ label: "Prev. Month Adjustment (-)", amount: safeDouble(r.adjustmentPreviousMonth) });
    if (!eEx.length) earnings.push({ label: "Rate of wages payable: (c) other allowances", amount: 0 });
    else eEx.forEach((x, i) => earnings.push({ label: `Rate of wages payable: (${String.fromCharCode(99 + i)}) ${x.label}`, amount: x.amount }));

    const deductions = [
        { label: "Total deductions : (a) PF", amount: safeDouble(r.pf) },
        { label: "Total deductions : (b) ESI", amount: safeDouble(r.esic) }
    ];
    const dEx = [];
    addNZ(dEx, "PT", r.pt);
    addNZ(dEx, "Advance", r.advance);
    addNZ(dEx, "1st Wages", r.firstWages);
    addNZ(dEx, "2nd Wages", r.secondWages);
    if (Array.isArray(r.additionalDeductions)) for (const x of r.additionalDeductions) addNZ(dEx, x?.name || "Extra Deduction", x?.amount);
    if (!dEx.length) deductions.push({ label: "Total deductions : (c) Others (Tax/Adv/Fine/Loss)", amount: 0 });
    else dEx.forEach((x, i) => deductions.push({ label: `Total deductions : (${String.fromCharCode(99 + i)}) ${x.label}`, amount: x.amount }));

    const overtimeWages = safeDouble(r.otDoubleAmount);
    const eSum = overtimeWages + earnings.reduce((s, x) => s + x.amount, 0);
    const dSum = deductions.reduce((s, x) => s + x.amount, 0);
    const grossPayable = (r.totalEarnings !== undefined && r.totalEarnings !== null) ? safeDouble(r.totalEarnings) : eSum;
    const totalDeductions = (r.totalDeductions !== undefined && r.totalDeductions !== null) ? safeDouble(r.totalDeductions) : dSum;
    const netPaid = (r.netPayable !== undefined && r.netPayable !== null) ? safeDouble(r.netPayable) : (grossPayable - totalDeductions);
    return { earnings, deductions, overtimeWages, grossPayable, totalDeductions, netPaid };
}

function renderPayslipHtml(item, company) {
    const r = item.record;
    const period = formatWagePeriod(r.month, r.year);
    const issueDate = formatDateOfIssue(r.month, r.year);

    if (item.isGovt) {
        const g = buildGovtFormVRows(r);
        return `
            <div class="slip-paper">
                <div class="slip-formv-title">FORM-V — WAGE SLIP</div>
                <div class="slip-formv-sub">[See rule 43 of the Code on Wages (Chhattisgarh) Rules, 2026]</div>
                <table class="slip-table">
                    <tr>
                        <th style="width:18%;text-align:left;background:#fff;color:#000;">Name of the Establishment:</th>
                        <td style="width:36%;">${escapeHtml(company.companyName)}</td>
                        <th style="width:14%;text-align:left;background:#fff;color:#000;">Period:</th>
                        <td style="width:32%;">${escapeHtml(period)}</td>
                    </tr>
                    <tr>
                        <th style="text-align:left;background:#fff;color:#000;">Address:</th>
                        <td colspan="3">${escapeHtml(stripPrefix(company.address, "Address:"))}</td>
                    </tr>
                </table>
                <table class="slip-table">
                    <thead>
                        <tr>
                            <th style="width:12%;">Sl. No.</th>
                            <th style="width:58%;">Particulars (As per Form-V)</th>
                            <th style="width:30%;">Details / Amount (INR)</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr><td class="text-center"><strong>1.</strong></td><td>Name of employee :</td><td>${escapeHtml(r.workerName || "")}</td></tr>
                        <tr><td class="text-center"><strong>2.</strong></td><td>Father's/Mother's/Spouse name:</td><td>${escapeHtml(r.fatherSpouseName || "")}</td></tr>
                        <tr><td class="text-center"><strong>3.</strong></td><td>Designation :</td><td>${escapeHtml(r.designation || "")}</td></tr>
                        <tr><td class="text-center"><strong>4.</strong></td><td>UAN:</td><td>${escapeHtml(r.uanPf || "")}</td></tr>
                        <tr><td class="text-center"><strong>5.</strong></td><td>Bank Account No.:</td><td>${escapeHtml(r.bankAccount || "")}</td></tr>
                        <tr><td class="text-center"><strong>6.</strong></td><td>Wage period:</td><td>${escapeHtml(period)}</td></tr>
                        ${g.earnings.map((row, idx) => `<tr><td class="text-center"><strong>${idx === 0 ? "7." : ""}</strong></td><td>${escapeHtml(row.label)}</td><td class="text-right">${escapeHtml(formatMoney(row.amount))}</td></tr>`).join("")}
                        <tr><td class="text-center"><strong>8.</strong></td><td>Total attendance/unit of work done:</td><td>${escapeHtml(formatSimpleNumber(r.presentDays))}</td></tr>
                        <tr><td class="text-center"><strong>9.</strong></td><td>Overtime wages:</td><td class="text-right">${escapeHtml(formatMoney(g.overtimeWages))}</td></tr>
                        <tr class="highlight-row"><td class="text-center"><strong>10.</strong></td><td>Gross wages payable :</td><td class="text-right">${escapeHtml(formatMoney(g.grossPayable))}</td></tr>
                        ${g.deductions.map((row, idx) => `<tr><td class="text-center"><strong>${idx === 0 ? "11." : ""}</strong></td><td>${escapeHtml(row.label)}</td><td class="text-right">${escapeHtml(formatMoney(row.amount))}</td></tr>`).join("")}
                        <tr class="highlight-row"><td class="text-center"><strong>12.</strong></td><td>Net wages paid:</td><td class="text-right">${escapeHtml(formatMoney(g.netPaid))}</td></tr>
                    </tbody>
                </table>
                <div class="slip-footer-row">
                    <div><strong>Date of issue:</strong> ${escapeHtml(issueDate)}</div>
                    <div><strong>Employer/Pay-in-charge signature</strong></div>
                </div>
                <div class="slip-note">* This is a system generated document and does not require a physical signature.</div>
            </div>
        `;
    }

    const n = computeNormalSlipNumbers(r);
    return `
        <div class="slip-paper">
            <div class="normal-slip-header">
                <h4>${escapeHtml(company.companyName)}</h4>
                ${company.phone ? `<p>${escapeHtml(company.phone)}</p>` : ""}
                ${company.email ? `<p>Email: ${escapeHtml(company.email)}</p>` : ""}
                ${company.address ? `<p>Address: ${escapeHtml(company.address)}</p>` : ""}
            </div>
            <div class="normal-slip-title-row">
                <span>WAGE / PAYMENT SLIP</span>
                <span>Month/Year: ${escapeHtml(period)}</span>
            </div>
            <div class="normal-slip-grid">
                <div><strong>Name:</strong> ${escapeHtml(r.workerName || "")}</div>
                <div><strong>Employee ID:</strong> ${escapeHtml(r.employeeId || "")}</div>
                ${r.fatherSpouseName ? `<div><strong>Father/Mother/Spouse:</strong> ${escapeHtml(r.fatherSpouseName)}</div>` : ""}
                <div><strong>Identity:</strong> ${escapeHtml(r.identity || "N/A")}</div>
                <div><strong>Designation:</strong> ${escapeHtml(r.designation || "N/A")}</div>
                ${r.uanPf ? `<div><strong>UAN:</strong> ${escapeHtml(r.uanPf)}</div>` : ""}
                ${r.bankAccount ? `<div><strong>Bank A/C:</strong> ${escapeHtml(r.bankAccount)}</div>` : ""}
                <div><strong>Site:</strong> ${escapeHtml(r.siteId || "")}</div>
                ${r.section ? `<div><strong>Section:</strong> ${escapeHtml(r.section)}</div>` : ""}
                <div><strong>Monthly Rate:</strong> ₹${escapeHtml(formatMoney(safeDouble(r.currentMonthRate) > 0 ? r.currentMonthRate : r.monthlyRate))}</div>
                <div><strong>Hourly Rate:</strong> ₹${escapeHtml(r.hourlyRate === undefined || r.hourlyRate === null ? "" : formatMoney(r.hourlyRate))}</div>
                <div><strong>Present Days:</strong> ${escapeHtml(formatSimpleNumber(r.presentDays))}</div>
                <div><strong>Total Hours:</strong> ${escapeHtml(formatSimpleNumber(r.totalHours))}</div>
                ${safeDouble(r.currentMonthStandardDays ?? r.standardDays) > 0 ? `<div><strong>Std Days:</strong> ${escapeHtml(formatSimpleNumber(safeDouble(r.currentMonthStandardDays) > 0 ? r.currentMonthStandardDays : r.standardDays))}</div>` : ""}
                ${safeDouble(r.currentMonthStandardHours ?? r.standardHours) > 0 ? `<div><strong>Std Hours/Day:</strong> ${escapeHtml(formatSimpleNumber(safeDouble(r.currentMonthStandardHours) > 0 ? r.currentMonthStandardHours : r.standardHours))}</div>` : ""}
                <div><strong>Overtime Hours (1x):</strong> ${escapeHtml(formatSimpleNumber(r.overtimeHours))}</div>
                ${n.otDoubleHrs > 0 ? `<div><strong>OT Double (2x):</strong> ${escapeHtml(formatSimpleNumber(n.otDoubleHrs))} hrs</div>` : ""}
            </div>
            <div class="normal-slip-cols">
                <table class="slip-table">
                    <thead><tr><th colspan="2">Earnings</th></tr></thead>
                    <tbody>
                        ${n.earnings.map((e) => `<tr><td>${escapeHtml(e.label)}</td><td class="text-right">₹${escapeHtml(formatMoney(e.amount))}</td></tr>`).join("")}
                        <tr class="highlight-row"><td>Total Earnings</td><td class="text-right">₹${escapeHtml(formatMoney(n.displayEarnings))}</td></tr>
                    </tbody>
                </table>
                <table class="slip-table">
                    <thead><tr><th colspan="2">Deductions</th></tr></thead>
                    <tbody>
                        ${n.deductions.length
                            ? n.deductions.map((d) => `<tr><td>${escapeHtml(d.label)}</td><td class="text-right">₹${escapeHtml(formatMoney(d.amount))}</td></tr>`).join("")
                            : `<tr><td colspan="2" class="text-center">No deductions</td></tr>`}
                        <tr class="highlight-row"><td>Total Deductions</td><td class="text-right">₹${escapeHtml(formatMoney(n.displayDeductions))}</td></tr>
                    </tbody>
                </table>
            </div>
            <div class="normal-slip-net">
                <span>NET PAYABLE</span>
                <span>₹${escapeHtml(formatMoney(n.displayNet))}</span>
            </div>
            <div class="slip-footer-row">
                <div><strong>Date of issue:</strong> ${escapeHtml(issueDate)}</div>
            </div>
            <div class="slip-note">* This is a computer generated document and does not require a physical signature.</div>
        </div>
    `;
}

function renderPayslips() {
    const listEl = $("payslipsList");
    if (!state.payslips.length) {
        listEl.innerHTML = "";
        $("payslipsEmpty").classList.remove("hidden");
        return;
    }
    $("payslipsEmpty").classList.add("hidden");

    listEl.innerHTML = state.payslips.map((item, idx) => {
        const r = item.record;
        const mShort = MONTH_NAMES[r.month] || String(r.month);
        const calc = item.isGovt ? buildGovtFormVRows(r) : computeNormalSlipNumbers(r);
        const net = item.isGovt ? calc.netPaid : calc.displayNet;
        const gross = item.isGovt ? calc.grossPayable : calc.displayEarnings;
        return `
            <article class="m3-card payslip-card">
                <div class="ps-top-row">
                    <div class="ps-title-left">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="14" y2="17"/></svg>
                        <span class="ps-title-text">${escapeHtml(mShort)} ${escapeHtml(r.year)}</span>
                        ${item.isGovt ? `<span class="ps-govt-tag">GOVT</span>` : ""}
                    </div>
                    <span class="ps-net-chip">Net: ₹${escapeHtml(formatMoney(net))}</span>
                </div>
                <div class="ps-strip">
                    <span>Gross Wages: <strong>₹${escapeHtml(formatMoney(gross))}</strong></span>
                    <span>Days Present: <strong>${escapeHtml(formatSimpleNumber(r.presentDays))}</strong></span>
                </div>
                <div class="m3-divider" style="margin:10px 0 6px;"></div>
                <div class="ps-actions-row">
                    <button type="button" class="m3-btn-tonal" data-view-slip="${idx}">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                        DETAILS
                    </button>
                    <button type="button" class="m3-btn-primary m3-btn-sm" data-open-pdf="${idx}">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                        OPEN PDF
                    </button>
                    <button type="button" class="m3-btn-green" data-download-pdf="${idx}">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                        SAVE PDF
                    </button>
                </div>
            </article>
        `;
    }).join("");
}

async function openPayslipModal(idx) {
    const item = state.payslips[idx];
    if (!item) return;
    state.activePayslip = item;
    const company = await fetchPayslipCompanyDetails(item.isGovt);
    const html = renderPayslipHtml(item, company);
    const title = `Payslip: ${MONTH_NAMES[item.record.month] || ""} ${item.record.year}${item.isGovt ? " (Govt)" : ""}`;
    $("payslipModalTitle").textContent = title;
    $("payslipModalBody").innerHTML = html;
    $("printPayslipRoot").innerHTML = html;
    $("payslipModal").classList.remove("hidden");
}

function handleOpenPayslipPdf(idx) {
    const item = idx !== undefined ? state.payslips[idx] : state.activePayslip;
    if (!item) return;
    try {
        const company = getEffectiveCompanySync(item.isGovt);
        const res = openPayslipPdfInTab(item.record, item.isGovt, company);
        showToast(res.opened ? `Opened ${res.fileName}` : `Saved ${res.fileName}`);
    } catch (err) {
        console.error("Failed to open PDF:", err);
        showToast(err?.message || "Could not open PDF.");
    }
}

function handleDownloadPayslipPdf(idx) {
    const item = idx !== undefined ? state.payslips[idx] : state.activePayslip;
    if (!item) return;
    try {
        const company = getEffectiveCompanySync(item.isGovt);
        const fileName = downloadPayslipPdfFile(item.record, item.isGovt, company);
        showToast(`Downloaded ${fileName}`);
    } catch (err) {
        console.error("Failed to download PDF:", err);
        showToast(err?.message || "Could not download PDF.");
    }
}

function closeModal(id) {
    $(id).classList.add("hidden");
    if (id === "imageModal") {
        resetImageViewer();
        const modalImg = $("imageModalImg");
        if (modalImg) {
            modalImg.onerror = null;
            modalImg.removeAttribute("src");
        }
    }
}

// ============================================================================
// EVENTS
// ============================================================================

initFilterDropdowns();
applyTheme();
updateEmailPreview();
fetchEmailDomainInBackground();

// Theme toggle buttons across screens
document.querySelectorAll('[data-action="toggle-theme"]').forEach((btn) => {
    btn.addEventListener("click", cycleTheme);
});

// TopAppBar navigation & refresh
$("topBarBackBtn").addEventListener("click", () => navigateScreen("home"));
$("topBarRefreshBtn").addEventListener("click", async () => {
    if (state.activeScreen === "home") {
        await loadEmployeeProfile(true);
        await loadAdvances(false);
    } else if (state.activeScreen === "attendance") {
        await loadAttendance(true);
    } else if (state.activeScreen === "payslips") {
        await loadPayslips(Math.max(12, state.payslipsLoadedMonths - 2), true);
    }
});

// Action tiles (Attendance & Payslips)
document.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => navigateScreen(btn.dataset.nav));
});

// Password toggles
document.querySelectorAll("[data-toggle-pwd]").forEach((btn) => {
    btn.addEventListener("click", () => {
        const input = $(btn.dataset.togglePwd);
        if (!input) return;
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.textContent = show ? "Hide" : "Show";
    });
});

// Gate Pass / Domain helper
$("loginEmail").addEventListener("input", updateEmailPreview);
$("toggleDomainEditorBtn").addEventListener("click", () => {
    const row = $("domainEditorRow");
    const open = row.classList.contains("hidden");
    row.classList.toggle("hidden", !open);
    if (open) { $("domainInput").value = state.emailDomain; $("domainInput").focus(); }
});
$("saveDomainBtn").addEventListener("click", () => {
    saveCachedDomain($("domainInput").value);
    $("domainEditorRow").classList.add("hidden");
    showToast(`Domain set to ${state.emailDomain}`);
});

// Forgot password modal
$("forgotPasswordBtn").addEventListener("click", () => $("forgotModal").classList.remove("hidden"));
$("closeForgotModalBtn").addEventListener("click", () => closeModal("forgotModal"));

// Login submit
$("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawId = $("loginEmail").value.trim();
    const password = $("loginPassword").value;
    if (!rawId || !password) {
        setAlert("loginError", "Enter Gate Pass No. and password");
        return;
    }
    const email = buildLoginEmail(rawId);
    const btn = $("loginSubmitBtn");
    btn.disabled = true;
    btn.querySelector(".btn-label").textContent = "SIGNING IN...";
    setAlert("loginError", "");
    try {
        await signInWithEmailAndPassword(auth, email, password);
        $("loginPassword").value = "";
    } catch (err) {
        setAlert("loginError", mapAuthError(err));
    } finally {
        btn.disabled = false;
        btn.querySelector(".btn-label").textContent = "LOGIN";
    }
});

// Logout confirmation modal
$("logoutBtn").addEventListener("click", () => $("logoutModal").classList.remove("hidden"));
$("cancelLogoutBtn").addEventListener("click", () => closeModal("logoutModal"));
$("confirmLogoutBtn").addEventListener("click", () => { closeModal("logoutModal"); signOut(auth); });
$("expiredLogoutBtn").addEventListener("click", () => signOut(auth));

// Profile photo & signature click preview
$("heroAvatar").addEventListener("click", () => {
    const img = $("heroAvatarImg");
    if (!img.classList.contains("hidden") && img.src) openImagePreview("Worker Photo", img.src);
});
$("profSignatureImg").addEventListener("click", () => {
    const img = $("profSignatureImg");
    if (img.src) openImagePreview("Worker Signature", img.src);
});
$("advancesList").addEventListener("click", (e) => {
    const img = e.target.closest(".tx-thumb, .tx-sig-thumb");
    if (img && img.src) openImagePreview(img.dataset.previewTitle || "Preview", img.src);
});
$("closeImageModalBtn").addEventListener("click", () => closeModal("imageModal"));

// Fullscreen image viewer gestures (pinch-to-zoom, pan when zoomed, double-tap zoom, tap anywhere to close)
const imageModalStageEl = $("imageModalStage");
const imageModalImgEl = $("imageModalImg");

function touchDistance(t0, t1) {
    const dx = t0.clientX - t1.clientX;
    const dy = t0.clientY - t1.clientY;
    return Math.hypot(dx, dy);
}

imageModalStageEl.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2) {
        if (imageViewerState.tapTimer) {
            clearTimeout(imageViewerState.tapTimer);
            imageViewerState.tapTimer = null;
        }
        imageViewerState.startDist = touchDistance(e.touches[0], e.touches[1]);
        imageViewerState.startScale = imageViewerState.scale;
        imageViewerState.moved = true;
    } else if (e.touches.length === 1) {
        imageViewerState.panStartX = e.touches[0].clientX;
        imageViewerState.panStartY = e.touches[0].clientY;
        imageViewerState.panOriginX = imageViewerState.tx;
        imageViewerState.panOriginY = imageViewerState.ty;
        imageViewerState.moved = false;
    }
}, { passive: true });

imageModalStageEl.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2 && imageViewerState.startDist > 0) {
        e.preventDefault();
        const dist = touchDistance(e.touches[0], e.touches[1]);
        imageViewerState.scale = Math.min(4, Math.max(1, imageViewerState.startScale * (dist / imageViewerState.startDist)));
        imageViewerState.moved = true;
        applyImageViewerTransform();
    } else if (e.touches.length === 1 && imageViewerState.scale > 1.01) {
        e.preventDefault();
        const dx = e.touches[0].clientX - imageViewerState.panStartX;
        const dy = e.touches[0].clientY - imageViewerState.panStartY;
        if (Math.hypot(dx, dy) > 4) imageViewerState.moved = true;
        imageViewerState.tx = imageViewerState.panOriginX + dx;
        imageViewerState.ty = imageViewerState.panOriginY + dy;
        applyImageViewerTransform();
    } else if (e.touches.length === 1) {
        const dx = e.touches[0].clientX - imageViewerState.panStartX;
        const dy = e.touches[0].clientY - imageViewerState.panStartY;
        if (Math.hypot(dx, dy) > 8) imageViewerState.moved = true;
    }
}, { passive: false });

imageModalStageEl.addEventListener("touchend", (e) => {
    imageViewerState.lastTouchEndAt = Date.now();
    if (e.touches.length < 2) {
        imageViewerState.startDist = 0;
    }
    if (e.touches.length === 0 && !imageViewerState.moved) {
        const now = Date.now();
        if (now - imageViewerState.lastTapAt < 260) {
            if (imageViewerState.tapTimer) {
                clearTimeout(imageViewerState.tapTimer);
                imageViewerState.tapTimer = null;
            }
            imageViewerState.lastTapAt = 0;
            imageViewerState.scale = imageViewerState.scale > 1.2 ? 1 : 2.5;
            if (imageViewerState.scale === 1) {
                imageViewerState.tx = 0;
                imageViewerState.ty = 0;
            }
            applyImageViewerTransform();
        } else {
            imageViewerState.lastTapAt = now;
            if (e.target === imageModalStageEl || (e.target === imageModalImgEl && imageViewerState.scale <= 1.01)) {
                imageViewerState.tapTimer = window.setTimeout(() => {
                    imageViewerState.tapTimer = null;
                    closeModal("imageModal");
                }, 260);
            }
        }
    }
});

// Desktop / mouse click fallback (double-click zooms, single-click closes when unzoomed)
imageModalStageEl.addEventListener("click", (e) => {
    if (Date.now() - imageViewerState.lastTouchEndAt < 500) return;
    if (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return;
    if (e.target !== imageModalStageEl && e.target !== imageModalImgEl) return;
    if (imageViewerState.scale > 1.01) return;
    if (imageViewerState.tapTimer) return;
    imageViewerState.tapTimer = window.setTimeout(() => {
        imageViewerState.tapTimer = null;
        closeModal("imageModal");
    }, 220);
});

imageModalImgEl.addEventListener("dblclick", (e) => {
    if (Date.now() - imageViewerState.lastTouchEndAt < 500) return;
    e.stopPropagation();
    if (imageViewerState.tapTimer) {
        clearTimeout(imageViewerState.tapTimer);
        imageViewerState.tapTimer = null;
    }
    imageViewerState.scale = imageViewerState.scale > 1.2 ? 1 : 2.5;
    if (imageViewerState.scale === 1) {
        imageViewerState.tx = 0;
        imageViewerState.ty = 0;
    }
    applyImageViewerTransform();
});

document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("imageModal").classList.contains("hidden")) {
        closeModal("imageModal");
    }
});

// Advance Month/Year Filter Dialog
$("openAdvanceFilterBtn").addEventListener("click", () => {
    $("advFilterMonthSel").value = String(state.advFilterMonth === -1 ? new Date().getMonth() : state.advFilterMonth);
    $("advFilterYearSel").value = String(state.advFilterYear);
    $("advanceFilterModal").classList.remove("hidden");
});
$("advFilterCancelBtn").addEventListener("click", () => closeModal("advanceFilterModal"));
$("advFilterShowAllBtn").addEventListener("click", () => {
    state.advFilterMonth = -1;
    closeModal("advanceFilterModal");
    renderAdvances();
});
$("advFilterApplyBtn").addEventListener("click", () => {
    state.advFilterMonth = parseInt($("advFilterMonthSel").value, 10);
    state.advFilterYear = parseInt($("advFilterYearSel").value, 10);
    closeModal("advanceFilterModal");
    renderAdvances();
});

// Attendance controls
$("attPrevMonthBtn").addEventListener("click", () => shiftAttendanceMonth(-1));
$("attNextMonthBtn").addEventListener("click", () => shiftAttendanceMonth(1));
$("attMonthSelect").addEventListener("change", () => loadAttendance(false));
$("attYearSelect").addEventListener("change", () => loadAttendance(false));
$("attFilterRow").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-filter]");
    if (!btn) return;
    state.attendanceFilter = btn.dataset.filter;
    document.querySelectorAll("#attFilterRow .m3-chip").forEach((c) => c.classList.toggle("active", c === btn));
    renderAttendance();
});

// Payslips controls
$("loadMorePayslipsBtn").addEventListener("click", () => loadPayslips(34, true));
$("payslipsList").addEventListener("click", (e) => {
    const viewBtn = e.target.closest("[data-view-slip]");
    if (viewBtn) { openPayslipModal(parseInt(viewBtn.dataset.viewSlip, 10)); return; }
    const openBtn = e.target.closest("[data-open-pdf]");
    if (openBtn) { handleOpenPayslipPdf(parseInt(openBtn.dataset.openPdf, 10)); return; }
    const dlBtn = e.target.closest("[data-download-pdf]");
    if (dlBtn) handleDownloadPayslipPdf(parseInt(dlBtn.dataset.downloadPdf, 10));
});
$("closePayslipModalBtn").addEventListener("click", () => closeModal("payslipModal"));
$("closePayslipModalBtn2").addEventListener("click", () => closeModal("payslipModal"));
$("openPayslipPdfBtn").addEventListener("click", () => handleOpenPayslipPdf());
$("downloadPayslipPdfBtn").addEventListener("click", () => handleDownloadPayslipPdf());

// Change Password modal
$("openPasswordModalBtn").addEventListener("click", () => {
    $("passwordForm").reset();
    setAlert("passwordError", "");
    setAlert("passwordSuccess", "");
    $("passwordModal").classList.remove("hidden");
});
$("cancelPasswordBtn").addEventListener("click", () => closeModal("passwordModal"));
$("passwordForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAlert("passwordError", "");
    setAlert("passwordSuccess", "");

    const currentPwd = $("currentPassword").value;
    const newPwd = $("newPassword").value;
    const confirmPwd = $("confirmPassword").value;
    if (!currentPwd) { setAlert("passwordError", "Enter current password."); return; }
    if (newPwd.length < 6) { setAlert("passwordError", "New password must be at least 6 characters."); return; }
    if (newPwd !== confirmPwd) { setAlert("passwordError", "Passwords do not match."); return; }

    const user = auth.currentUser;
    if (!user || !user.email) { setAlert("passwordError", "Not authenticated."); return; }

    const btn = $("savePasswordBtn");
    btn.disabled = true;
    btn.textContent = "Saving...";
    try {
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPwd));
        await updatePassword(user, newPwd);
        try {
            await setDoc(doc(db, "users", user.uid), {
                customPasswordSet: true,
                lastPasswordUpdate: Date.now()
            }, { merge: true });
        } catch (metaErr) {
            if (metaErr?.code !== "permission-denied") console.warn("Metadata stamp skipped:", metaErr);
        }
        $("passwordForm").reset();
        setAlert("passwordSuccess", "Personal password updated successfully!");
        showToast("Password updated");
    } catch (err) {
        setAlert("passwordError", mapAuthError(err));
    } finally {
        btn.disabled = false;
        btn.textContent = "Save Password";
    }
});

// Close dialogs on backdrop tap
["advanceFilterModal", "passwordModal", "payslipModal", "logoutModal", "imageModal", "forgotModal"].forEach((id) => {
    $(id).addEventListener("click", (e) => { if (e.target === $(id)) closeModal(id); });
});

onAuthStateChanged(auth, (user) => {
    if (user) handleSignedInUser(user);
    else { resetDashboardState(); showView("loginView"); }
});
