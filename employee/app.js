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

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const DOMAIN_STORAGE_KEY = "ph_email_domain";
const MONTH_NAMES = [
    "", "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
];
const MONTH_SHORT = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// App state
const state = {
    user: null,
    userDoc: null,
    adminId: DEFAULT_FALLBACK_ADMIN_ID,
    emailDomain: loadCachedDomain(),
    identity: "",
    workerId: "",
    profileSource: "",
    foundInNormal: false,
    profileData: {},
    advances: [],
    advancesLoaded: false,
    advancesLoading: false,
    attendanceDays: [],
    attendanceFilter: "ALL",
    attendanceLoadedKey: "",
    payslips: [],
    payslipsLoadedMonths: 0,
    payslipsDetailsCache: { normal: null, govt: null, loadedForAdmin: "" },
    activePayslip: null,
    toastTimer: null
};

// DOM helper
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
    state.toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
}

function formatNowTime() {
    return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function getGreeting() {
    const hr = new Date().getHours();
    if (hr < 12) return "Good morning,";
    if (hr < 17) return "Good afternoon,";
    return "Good evening,";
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
// GATE PASS NO. -> EMAIL DOMAIN HANDLING (matches MainActivity.kt & EmployeeLoginManagementActivity.kt)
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
    } catch { /* ignore storage errors */ }
    return DEFAULT_EMAIL_DOMAIN;
}

function saveCachedDomain(domain) {
    const formatted = formatDomain(domain);
    state.emailDomain = formatted;
    try {
        localStorage.setItem(DOMAIN_STORAGE_KEY, formatted);
    } catch { /* ignore */ }
    updateEmailPreview();
}

function buildLoginEmail(rawInput) {
    const trimmed = String(rawInput ?? "").trim().toLowerCase();
    if (!trimmed) return "";
    if (trimmed.includes("@")) return trimmed;
    const compact = trimmed.replace(/\s+/g, "");
    return compact + formatDomain(state.emailDomain);
}

function updateEmailPreview() {
    const raw = $("loginEmail").value.trim();
    const preview = $("emailPreviewText");
    if (!raw) {
        preview.innerHTML = `Using domain: <strong id="activeDomainBadge">${escapeHtml(state.emailDomain)}</strong>`;
        return;
    }
    if (raw.includes("@")) {
        preview.textContent = "Full email entered";
        return;
    }
    preview.innerHTML = `Signing in as: <strong>${escapeHtml(buildLoginEmail(raw))}</strong>`;
}

async function fetchEmailDomainInBackground() {
    try {
        const adminId = await fetchFallbackAdminId();
        const snap = await getDoc(doc(db, "users", adminId));
        if (snap.exists()) {
            const d = snap.data() || {};
            const rawDomain = d.domain || d.emailDomain || d.companyDomain;
            if (rawDomain && String(rawDomain).trim()) {
                saveCachedDomain(rawDomain);
            }
        }
    } catch {
        // Silently keep cached or default @ap.com when rules block unauthenticated reads
    }
}

async function refreshAdminDomainAfterLogin(adminId) {
    try {
        const snap = await getDoc(doc(db, "users", adminId));
        if (snap.exists()) {
            const d = snap.data() || {};
            const rawDomain = d.domain || d.emailDomain || d.companyDomain;
            if (rawDomain && String(rawDomain).trim()) {
                saveCachedDomain(rawDomain);
            }
        }
    } catch { /* ignore */ }
}

// Always 1st of the following month (dd/MM/yyyy), matching Android PdfSlipGenerator & GovtPdfSlipGenerator
function formatDateOfIssue(month, year) {
    if (month >= 1 && month <= 12 && year > 0) {
        const nextMonth = month === 12 ? 1 : month + 1;
        const nextYear = month === 12 ? year + 1 : year;
        return `01/${pad2(nextMonth)}/${String(nextYear).padStart(4, "0")}`;
    }
    const now = new Date();
    return `${pad2(now.getDate())}/${pad2(now.getMonth() + 1)}/${now.getFullYear()}`;
}

function formatWagePeriod(month, year) {
    if (month >= 1 && month <= 12 && year > 0) {
        return `${MONTH_NAMES[month]} ${year}`;
    }
    return `${month}/${year}`;
}

function stripPrefix(value, prefix) {
    const trimmed = String(value ?? "").trim();
    if (!trimmed) return "";
    if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
        return trimmed.slice(prefix.length).trim();
    }
    return trimmed;
}

function isSafeImageUrl(url) {
    if (!url || typeof url !== "string") return false;
    const trimmed = url.trim();
    return trimmed.startsWith("https://") || trimmed.startsWith("http://") || trimmed.startsWith("data:image/");
}

function resolveImageCandidates(primary, fallback) {
    const candidates = [];
    const p = String(primary ?? "").trim();
    const f = String(fallback ?? "").trim();
    if (isSafeImageUrl(p)) {
        candidates.push(p);
    } else if (/^[a-zA-Z0-9_-]{15,}$/.test(p)) {
        candidates.push(`https://drive.google.com/thumbnail?id=${encodeURIComponent(p)}&sz=w240`);
    }
    if (isSafeImageUrl(f) && !candidates.includes(f)) {
        candidates.push(f);
    }
    return candidates;
}

function applyImageWithFallback(imgEl, candidates, onLoad, onFail) {
    if (!candidates.length) {
        imgEl.classList.add("hidden");
        if (onFail) onFail();
        return;
    }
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

        $("heroGreeting").textContent = getGreeting();
        $("profEmail").textContent = user.email || "--";
        $("heroIdentity").textContent = state.identity || "Employee";
        $("profIdentity").textContent = state.identity || "--";

        showView("dashboardView");
        switchTab("profile");

        refreshAdminDomainAfterLogin(state.adminId);
        await loadEmployeeProfile(false);
        // Warm advances + current month attendance rate for the hero banner in background
        Promise.allSettled([loadAdvances(false), loadAttendance(false, true)]);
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
    state.attendanceDays = [];
    state.attendanceLoadedKey = "";
    state.payslips = [];
    state.payslipsLoadedMonths = 0;
    state.payslipsDetailsCache = { normal: null, govt: null, loadedForAdmin: "" };
    state.activePayslip = null;

    $("heroName").textContent = "Employee";
    $("heroSubtitle").textContent = "Loading your details...";
    $("heroIdentity").textContent = "--";
    $("heroAdvanceTotal").textContent = "₹0.00";
    $("heroMonthRate").textContent = "--";
    $("heroAvatarImg").classList.add("hidden");
    $("heroAvatarInitials").classList.remove("hidden");
    $("heroAvatarInitials").textContent = "E";
    $("signatureBox").classList.add("hidden");
    $("advancesList").innerHTML = "";
    $("attendanceGrid").innerHTML = "";
    $("payslipsList").innerHTML = "";
    setAlert("profileStatus", "");
    closeModal("payslipModal");
    closeModal("passwordModal");
    closeModal("logoutModal");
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
    } catch {
        // Fall through
    }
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
        return "Wrong Gate Pass No. or password. Please check and try again.";
    }
    if (code === "auth/invalid-email") return "Please enter a valid Gate Pass No. or email address.";
    if (code === "auth/too-many-requests") return "Too many failed tries. Please wait a minute and try again.";
    if (code === "auth/network-request-failed") return "No internet connection. Please check your network.";
    if (code === "auth/requires-recent-login") return "Please sign out and sign back in, then try changing your password again.";
    if (code === "auth/weak-password") return "Please choose a password with at least 6 characters.";
    if (code === "permission-denied") return "Access denied by database rules. Please contact your site manager.";
    return err?.message || "Something went wrong. Please try again.";
}

// ============================================================================
// PROFILE LOOKUP (Normal priority: Regular -> Attendance -> Normal Payroll Master;
// Govt fallback ONLY if absent from all 3 Normal collections)
// ============================================================================

async function findWorkerByIdentity(colRef, identity) {
    if (!identity) return null;
    try {
        const qLower = query(colRef, where("identityLower", "==", identity.toLowerCase()), limit(1));
        const sLower = await getDocs(qLower);
        if (!sLower.empty) return sLower.docs[0];
    } catch { /* fallback */ }
    try {
        const qExact = query(colRef, where("identity", "==", identity), limit(1));
        const sExact = await getDocs(qExact);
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

    const sigPrimary = data.signatureDriveId || data.signatureUrl || data.signature || data.signUrl || data.sign || "";
    const sigFallback = data.signatureUrl || data.signature || data.signUrl || data.sign || "";
    if (sigPrimary || sigFallback) {
        target.sigPrimary = String(sigPrimary || "");
        target.sigFallback = String(sigFallback || "");
    }
}

async function loadEmployeeProfile(showFeedback = false) {
    const adminId = state.adminId;
    const identity = state.identity;
    if (!identity) {
        setAlert("profileStatus", "Your account does not have a Gate Pass No. linked yet. Please contact your site manager.");
        return;
    }
    setAlert("profileStatus", "");

    const regCol = collection(db, "users", adminId, "workers");
    const attCol = collection(db, "attendance_module", "users", adminId, "attendance_workers", "all");
    const payrollCol = collection(db, "payroll_module", "users", adminId, "master_workers", "all");
    const govtCol = collection(db, "payroll_govt_module", "users", adminId, "master_workers", "all");

    let foundDoc = await findWorkerByIdentity(regCol, identity);
    let sourceLabel = "Worker Advance";
    let foundInNormal = Boolean(foundDoc);

    if (!foundDoc) {
        foundDoc = await findWorkerByIdentity(attCol, identity);
        if (foundDoc) {
            sourceLabel = "Attendance";
            foundInNormal = true;
        }
    }
    if (!foundDoc) {
        foundDoc = await findWorkerByIdentity(payrollCol, identity);
        if (foundDoc) {
            sourceLabel = "Normal Payroll";
            foundInNormal = true;
        }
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

        if (!regData && !attData && !payData) {
            mergeWorkerDetails(merged, d0);
        } else {
            if (regData) mergeWorkerDetails(merged, regData);
            if (attData) mergeWorkerDetails(merged, attData);
            if (payData) {
                mergeWorkerDetails(merged, payData);
                sourceLabel = "Normal Payroll";
            } else if (attData) {
                sourceLabel = "Attendance";
            }
        }
    } else {
        const govtDoc = await findWorkerByIdentity(govtCol, identity);
        if (govtDoc) {
            state.workerId = govtDoc.id;
            state.foundInNormal = false;
            sourceLabel = "Govt Payroll";
            mergeWorkerDetails(merged, govtDoc.data() || {});
        } else {
            state.workerId = "";
            setAlert("profileStatus", "Worker profile not found in your employer's records.");
        }
    }

    state.profileData = merged;
    state.profileSource = state.workerId ? sourceLabel : "--";
    $("profileUpdatedText").textContent = `Updated at ${formatNowTime()}`;
    renderProfile();
    if (showFeedback) showToast("Profile updated");
}

function renderProfile() {
    const p = state.profileData || {};
    const name = p.workerName || state.identity || "Employee";
    const desig = p.designation || "Worker";

    $("heroName").textContent = name;
    $("heroSubtitle").textContent = p.department ? `${desig} · ${p.department}` : desig;
    $("heroAvatarInitials").textContent = name.charAt(0).toUpperCase() || "E";

    const photoCandidates = resolveImageCandidates(p.photoPrimary, p.photoFallback);
    $("heroAvatarInitials").classList.remove("hidden");
    $("heroAvatarImg").classList.add("hidden");
    if (photoCandidates.length) {
        applyImageWithFallback(
            $("heroAvatarImg"),
            photoCandidates,
            () => $("heroAvatarInitials").classList.add("hidden"),
            () => $("heroAvatarInitials").classList.remove("hidden")
        );
    }

    $("profName").textContent = name;
    $("profIdentity").textContent = state.identity || "--";
    $("profWorkerId").textContent = state.workerId || "--";
    $("profDesignation").textContent = p.designation || "--";
    $("profDepartment").textContent = p.department || "--";
    $("profMonthlyRate").textContent = p.monthlyRate !== undefined ? `₹${formatMoney(p.monthlyRate)}` : "--";
    $("profStdDays").textContent = p.standardDays !== undefined ? `${p.standardDays} Days` : "--";
    $("profStdHours").textContent = p.standardHours !== undefined ? `${p.standardHours} Hrs` : "--";
    $("profSource").textContent = state.profileSource || "--";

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
// ADVANCE HISTORY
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

        populateAdvanceMonthFilter(rows);
        renderAdvances();
        if (showFeedback) showToast("Advances updated");
    } catch (err) {
        console.error("Failed to load advances:", err);
        $("advancesEmpty").innerHTML = `<strong>Unable to load advances</strong><span>Please tap Refresh and try again.</span>`;
        $("advancesEmpty").classList.remove("hidden");
    } finally {
        state.advancesLoading = false;
        $("advancesLoading").classList.add("hidden");
    }
}

function populateAdvanceMonthFilter(rows) {
    const select = $("advanceMonthFilter");
    const prev = select.value || "ALL";
    const months = new Set();
    for (const r of rows) {
        if (r._sortMs > 0) {
            const dt = new Date(r._sortMs);
            months.add(`${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`);
        }
    }
    const sorted = Array.from(months).sort((a, b) => b.localeCompare(a));
    select.innerHTML = `<option value="ALL">All Time</option>` + sorted.map((ym) => {
        const [y, m] = ym.split("-");
        const label = `${MONTH_SHORT[parseInt(m, 10) - 1] || m} ${y}`;
        return `<option value="${escapeHtml(ym)}">${escapeHtml(label)}</option>`;
    }).join("");
    if (sorted.includes(prev) || prev === "ALL") select.value = prev;
}

function renderAdvances() {
    const filter = $("advanceMonthFilter").value || "ALL";
    let allTotal = 0;
    for (const r of state.advances) allTotal += safeDouble(r.amount);
    $("heroAdvanceTotal").textContent = `₹${formatMoney(allTotal)}`;

    const filtered = filter === "ALL" ? state.advances : state.advances.filter((r) => {
        if (r._sortMs <= 0) return false;
        const dt = new Date(r._sortMs);
        return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}` === filter;
    });

    let total = 0;
    for (const r of filtered) total += safeDouble(r.amount);

    if (filter === "ALL") {
        $("advanceFilterLabel").textContent = `Showing: All Time · Updated ${formatNowTime()}`;
    } else {
        const [y, m] = filter.split("-");
        $("advanceFilterLabel").textContent = `Showing: ${MONTH_SHORT[parseInt(m, 10) - 1] || m} ${y}`;
    }
    $("advTotalAmount").textContent = `₹${formatMoney(total)}`;
    $("advCount").textContent = String(filtered.length);

    const listEl = $("advancesList");
    if (!filtered.length) {
        listEl.innerHTML = "";
        $("advancesEmpty").innerHTML = `<strong>No advances yet</strong><span>No advance payments were recorded for this selection.</span>`;
        $("advancesEmpty").classList.remove("hidden");
        return;
    }
    $("advancesEmpty").classList.add("hidden");
    listEl.innerHTML = filtered.map((r) => {
        const dateLabel = r.date || (r._sortMs > 0 ? new Date(r._sortMs).toLocaleDateString("en-GB") : "N/A");
        const note = r.description || r.note || "Advance payment";
        return `
            <div class="advance-row">
                <div class="advance-info">
                    <h4>${escapeHtml(dateLabel)}</h4>
                    <p>${escapeHtml(note)}</p>
                </div>
                <div class="advance-amount">- ₹${escapeHtml(formatMoney(r.amount))}</div>
            </div>
        `;
    }).join("");
}

// ============================================================================
// MONTHLY ATTENDANCE
// ============================================================================

function initAttendanceControls() {
    const now = new Date();
    const mSel = $("attMonthSelect");
    const ySel = $("attYearSelect");

    mSel.innerHTML = MONTH_SHORT.map((name, idx) =>
        `<option value="${idx}" ${idx === now.getMonth() ? "selected" : ""}>${name}</option>`
    ).join("");

    const years = [];
    for (let y = now.getFullYear() + 1; y >= now.getFullYear() - 5; y--) years.push(y);
    ySel.innerHTML = years.map((y) =>
        `<option value="${y}" ${y === now.getFullYear() ? "selected" : ""}>${y}</option>`
    ).join("");
}

function shiftAttendanceMonth(delta) {
    let y = parseInt($("attYearSelect").value, 10);
    let m = parseInt($("attMonthSelect").value, 10) + delta;
    if (m < 0) {
        m = 11;
        y -= 1;
    } else if (m > 11) {
        m = 0;
        y += 1;
    }
    const ySel = $("attYearSelect");
    const hasYear = Array.from(ySel.options).some((opt) => parseInt(opt.value, 10) === y);
    if (!hasYear) return;
    ySel.value = String(y);
    $("attMonthSelect").value = String(m);
    loadAttendance(false, false);
}

function classifyAttendanceStatus(rawStatus) {
    const s = String(rawStatus ?? ".").trim();
    const up = s.toUpperCase();
    if (up === "P" || up === "PRESENT") return { code: "P", label: "Present" };
    if (up === "A" || up === "ABSENT") return { code: "A", label: "Absent" };
    if (up === "HD" || up === "HALF-DAY" || up === "P/2") return { code: "HD", label: "Half-Day" };
    if (up === "H" || up === "HO" || up === "HOL" || up === "HOLIDAY") return { code: "H", label: "Holiday" };
    return { code: "none", label: s === "." || !s ? "-" : s };
}

async function resolveAttendanceWorkerId() {
    const adminId = state.adminId;
    if (state.identity) {
        const col = collection(db, "attendance_module", "users", adminId, "attendance_workers", "all");
        const docSnap = await findWorkerByIdentity(col, state.identity);
        if (docSnap) return docSnap.id;
    }
    return state.workerId || "";
}

async function loadAttendance(force = false, silent = false) {
    const year = parseInt($("attYearSelect").value, 10);
    const monthZero = parseInt($("attMonthSelect").value, 10);
    const ym = getMonthFolderKey(year, monthZero + 1);
    if (!force && state.attendanceLoadedKey === ym) {
        renderAttendance();
        return;
    }

    if (!silent) {
        $("attendanceLoading").classList.remove("hidden");
        $("attendanceError").classList.add("hidden");
        $("attendanceGrid").innerHTML = "";
    }

    try {
        const attWorkerId = await resolveAttendanceWorkerId();
        if (!attWorkerId) {
            if (!silent) {
                $("attendanceError").innerHTML = `<strong>No attendance record found</strong><span>Ask your site manager if your attendance is kept separately.</span>`;
                $("attendanceError").classList.remove("hidden");
            }
            state.attendanceDays = [];
            renderAttendanceSummary([], year, monthZero);
            return;
        }

        const snap = await getDoc(doc(db, "attendance_module", "users", state.adminId, "monthly_attendance", ym, attWorkerId));
        const data = snap.exists() ? (snap.data() || {}) : {};
        const dailyStatus = data.dailyStatus || {};
        const dailyOt = data.dailyOtDouble || {};
        const daysInMonth = new Date(year, monthZero + 1, 0).getDate();
        const today = new Date();

        const days = [];
        for (let i = 1; i <= daysInMonth; i++) {
            const keyPadded = pad2(i);
            const keyPlain = String(i);
            const dt = new Date(year, monthZero, i);
            const rawStatus = dailyStatus[keyPadded] ?? dailyStatus[keyPlain] ?? ".";
            const ot = safeDouble(dailyOt[keyPadded] ?? dailyOt[keyPlain] ?? 0);
            const isToday = dt.getFullYear() === today.getFullYear()
                && dt.getMonth() === today.getMonth()
                && dt.getDate() === today.getDate();
            days.push({
                day: keyPadded,
                weekday: WEEKDAYS[dt.getDay()],
                isSunday: dt.getDay() === 0,
                isToday,
                rawStatus: String(rawStatus ?? "."),
                statusInfo: classifyAttendanceStatus(rawStatus),
                otDouble: ot
            });
        }

        state.attendanceDays = days;
        state.attendanceLoadedKey = ym;
        $("attendanceSubtitle").textContent = `${MONTH_NAMES[monthZero + 1]} ${year} · Updated ${formatNowTime()}`;
        renderAttendance();
        if (force && !silent) showToast("Attendance updated");
    } catch (err) {
        console.error("Failed to load attendance:", err);
        if (!silent) {
            $("attendanceError").innerHTML = `<strong>Unable to load attendance</strong><span>Please tap Refresh and try again.</span>`;
            $("attendanceError").classList.remove("hidden");
        }
    } finally {
        if (!silent) $("attendanceLoading").classList.add("hidden");
    }
}

function renderAttendanceSummary(days, year, monthZero) {
    let p = 0, a = 0, hd = 0, h = 0, ot = 0;
    for (const d of days) {
        if (d.statusInfo.code === "P") p++;
        else if (d.statusInfo.code === "A") a++;
        else if (d.statusInfo.code === "HD") hd++;
        else if (d.statusInfo.code === "H") h++;
        ot += d.otDouble;
    }
    const logged = p + a + hd;
    const rate = logged > 0 ? Math.round(((p + 0.5 * hd) / logged) * 100) : 0;

    $("attPresent").textContent = String(p);
    $("attAbsent").textContent = String(a);
    $("attHalfDay").textContent = String(hd);
    $("attHoliday").textContent = String(h);
    $("attOt").textContent = formatSimpleNumber(ot);
    $("attRate").textContent = `${rate}%`;

    const now = new Date();
    if (year === now.getFullYear() && monthZero === now.getMonth()) {
        $("heroMonthRate").textContent = logged > 0 ? `${rate}%` : `${p}d`;
    }
}

function renderAttendance() {
    const year = parseInt($("attYearSelect").value, 10);
    const monthZero = parseInt($("attMonthSelect").value, 10);
    renderAttendanceSummary(state.attendanceDays, year, monthZero);

    const filter = state.attendanceFilter;
    const filtered = state.attendanceDays.filter((d) => {
        if (filter === "PRESENT") return d.statusInfo.code === "P";
        if (filter === "ABSENT") return d.statusInfo.code === "A";
        if (filter === "HOLIDAY") return d.statusInfo.code === "H";
        if (filter === "HALF_DAY") return d.statusInfo.code === "HD" || d.otDouble > 0;
        return true;
    });

    const grid = $("attendanceGrid");
    if (!filtered.length) {
        grid.innerHTML = "";
        $("attendanceError").innerHTML = `<strong>No days match this filter</strong><span>Tap <b>All Days</b> to view the full month.</span>`;
        $("attendanceError").classList.remove("hidden");
        return;
    }
    $("attendanceError").classList.add("hidden");

    grid.innerHTML = filtered.map((d) => `
        <div class="day-card ${d.isSunday ? "sunday" : ""} ${d.isToday ? "today" : ""}">
            <div class="day-top">
                <span class="day-num">${escapeHtml(d.day)}</span>
                <span>${d.isToday ? "Today" : escapeHtml(d.weekday)}</span>
            </div>
            <span class="status-badge status-${escapeHtml(d.statusInfo.code)}">${escapeHtml(d.statusInfo.label)}</span>
            ${d.otDouble > 0 ? `<div class="ot-tag">OT: ${escapeHtml(formatSimpleNumber(d.otDouble))}h</div>` : ""}
        </div>
    `).join("");
}

// ============================================================================
// PAYSLIPS (Normal + Govt, Form-V print layout, custom header, 1st-of-next-month issue date)
// ============================================================================

function isActiveMasterStatus(status) {
    const s = String(status ?? "").trim().toLowerCase();
    return s !== "inactive" && s !== "left" && s !== "deactivated";
}

function recordBelongsToEmployee(recordIdentity, targetIdentity) {
    const t = String(targetIdentity ?? "").trim().toLowerCase();
    const r = String(recordIdentity ?? "").trim().toLowerCase();
    if (!t || !r) return true;
    return r === t;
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
        const docL = String(c.docId ?? "").trim().toLowerCase();
        const empL = String(c.record.employeeId ?? "").trim().toLowerCase();
        return (docL && primaryIdsLower.has(docL)) || (empL && primaryIdsLower.has(empL));
    };

    const candPrimary = matchesPrimary(candidate);
    const existPrimary = matchesPrimary(existing);
    if (candPrimary !== existPrimary) return candPrimary;

    const target = String(targetIdentity ?? "").trim().toLowerCase();
    if (target) {
        const candExact = String(candidate.record.identity ?? "").trim().toLowerCase() === target;
        const existExact = String(existing.record.identity ?? "").trim().toLowerCase() === target;
        if (candExact !== existExact) return candExact;
    }

    const candUpd = Number(candidate.record.lastUpdated ?? 0);
    const existUpd = Number(existing.record.lastUpdated ?? 0);
    if (candUpd !== existUpd) return candUpd > existUpd;

    const candScore = payslipCompletenessScore(candidate.record);
    const existScore = payslipCompletenessScore(existing.record);
    if (candScore !== existScore) return candScore > existScore;

    const candKey = String(candidate.record.employeeId || candidate.docId || "").trim();
    const existKey = String(existing.record.employeeId || existing.docId || "").trim();
    return candKey < existKey;
}

function deduplicatePayslips(candidates, primaryRegIdsLower, primaryGovtIdsLower, targetIdentity) {
    const best = new Map();
    for (const c of candidates) {
        if (!recordBelongsToEmployee(c.record.identity, targetIdentity)) continue;
        const key = `${c.isGovt ? "GOVT" : "REG"}_${c.record.year}_${c.record.month}`;
        const prev = best.get(key);
        const primarySet = c.isGovt ? primaryGovtIdsLower : primaryRegIdsLower;
        if (!prev || shouldReplaceCandidate(prev, c, primarySet, targetIdentity)) {
            best.set(key, c);
        }
    }
    return Array.from(best.values()).sort((a, b) =>
        (b.record.year - a.record.year) ||
        (b.record.month - a.record.month) ||
        ((a.isGovt ? 1 : 0) - (b.isGovt ? 1 : 0))
    );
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
    const raw = isGovt ? state.payslipsDetailsCache.govt : state.payslipsDetailsCache.normal;
    if (!raw || typeof raw !== "object") return { ...DEFAULT_PAYSLIP_COMPANY };

    const name = String(raw.companyName ?? "").trim();
    const phone = String(raw.phone ?? "").trim();
    const email = stripPrefix(raw.email, "Email:");
    const address = stripPrefix(raw.address, "Address:");
    if (!name && !phone && !email && !address) return { ...DEFAULT_PAYSLIP_COMPANY };

    return {
        companyName: name || DEFAULT_PAYSLIP_COMPANY.companyName,
        phone,
        email,
        address
    };
}

async function queryIdentityDocs(colRef, targetIdentity, targetLower, includeEmpId) {
    const tasks = [];
    if (targetLower) tasks.push(getDocs(query(colRef, where("identityLower", "==", targetLower))));
    if (targetIdentity) tasks.push(getDocs(query(colRef, where("identity", "==", targetIdentity))));
    if (includeEmpId && targetIdentity) tasks.push(getDocs(query(colRef, where("employeeId", "==", targetIdentity))));
    const results = await Promise.allSettled(tasks);
    const docs = [];
    for (const res of results) {
        if (res.status === "fulfilled" && res.value) {
            res.value.forEach((d) => docs.push(d));
        }
    }
    return docs;
}

async function loadPayslips(monthsBack = 12, force = false) {
    const totalMonths = monthsBack + 2;
    if (!force && state.payslipsLoadedMonths >= totalMonths) {
        renderPayslips();
        return;
    }
    if (force) {
        state.payslipsDetailsCache.loadedForAdmin = "";
    }

    $("payslipsLoading").classList.remove("hidden");
    $("payslipsEmpty").classList.add("hidden");
    $("payslipsList").innerHTML = "";
    $("payslipsRangeText").textContent = `Checking recent ${totalMonths} months...`;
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

        const scanMonthModule = (rootCol, isGovt, idSet) => {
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

        scanMonthModule("payroll_module", false, regIds);
        scanMonthModule("payroll_govt_module", true, govtIds);

        await Promise.allSettled(scanTasks);
        state.payslips = deduplicatePayslips(candidates, primaryRegIdsLower, primaryGovtIdsLower, resolvedIdentity);
        state.payslipsLoadedMonths = totalMonths;
        $("payslipsRangeText").textContent = `Recent ${totalMonths} months · Updated ${formatNowTime()}`;
        renderPayslips();
        if (force) showToast("Payslips updated");
    } catch (err) {
        console.error("Failed to load payslips:", err);
        $("payslipsEmpty").innerHTML = `<strong>Unable to load payslips</strong><span>Please tap Refresh and try again.</span>`;
        $("payslipsEmpty").classList.remove("hidden");
    } finally {
        $("payslipsLoading").classList.add("hidden");
    }
}

function getEffectiveHourlyRate(record) {
    const stored = safeDouble(record.hourlyRate);
    if (stored > 0) return stored;
    const rate = safeDouble(record.currentMonthRate ?? record.monthlyRate);
    const stdDays = safeDouble(record.currentMonthStandardDays ?? record.standardDays);
    const stdHrs = safeDouble(record.currentMonthStandardHours ?? record.standardHours);
    if (rate > 0 && stdDays > 0 && stdHrs > 0) return rate / (stdDays * stdHrs);
    return 0;
}

function computeNormalSlipNumbers(r) {
    const hrRate = getEffectiveHourlyRate(r);
    const totalHours = safeDouble(r.totalHours);
    const otDoubleHrs = safeDouble(r.otDouble);
    let otDoubleAmt = safeDouble(r.otDoubleAmount);
    if (otDoubleAmt <= 0 && otDoubleHrs > 0 && hrRate > 0) {
        otDoubleAmt = otDoubleHrs * hrRate * 2;
    }
    const storedGross = safeDouble(r.grossWages);
    const stdGross = totalHours * hrRate;
    const displayGross = stdGross > 0 ? stdGross : storedGross;

    const earnings = [{ label: "Gross Wages", amount: displayGross }];
    if (otDoubleAmt > 0) earnings.push({ label: "OT Double Earnings (2x)", amount: otDoubleAmt });
    const eFields = [
        ["DA", r.da], ["HRA", r.hra], ["Special Allowance", r.specialAllowance],
        ["Bonus", r.bonus], ["Leave With Wages", r.leaveWithWages], ["Holiday Wages", r.holidayWages],
        ["Other Earnings", r.otherEarnings], ["Room Rent", r.roomRent]
    ];
    for (const [label, val] of eFields) {
        const n = safeDouble(val);
        if (n > 0) earnings.push({ label, amount: n });
    }
    const adj = safeDouble(r.adjustmentPreviousMonth);
    if (adj < 0) earnings.push({ label: "Adjustment (-)", amount: adj });

    let extraEarningSum = 0;
    if (Array.isArray(r.additionalEarnings)) {
        for (const item of r.additionalEarnings) {
            const amt = safeDouble(item?.amount);
            if (amt > 0) {
                earnings.push({ label: item?.name || "Earning", amount: amt });
                extraEarningSum += amt;
            }
        }
    }

    const deductions = [];
    const dFields = [
        ["PF", r.pf], ["ESIC", r.esic], ["PT", r.pt],
        ["Advance", r.advance], ["1st Wages", r.firstWages], ["2nd Wages", r.secondWages]
    ];
    let dedSum = 0;
    for (const [label, val] of dFields) {
        const n = safeDouble(val);
        if (n > 0) {
            deductions.push({ label, amount: n });
            dedSum += n;
        }
    }
    if (Array.isArray(r.additionalDeductions)) {
        for (const item of r.additionalDeductions) {
            const amt = safeDouble(item?.amount);
            if (amt > 0) {
                deductions.push({ label: item?.name || "Deduction", amount: amt });
                dedSum += amt;
            }
        }
    }

    const displayEarnings = displayGross + otDoubleAmt
        + safeDouble(r.da) + safeDouble(r.hra) + safeDouble(r.specialAllowance)
        + safeDouble(r.bonus) + safeDouble(r.leaveWithWages) + safeDouble(r.holidayWages)
        + safeDouble(r.otherEarnings) + adj + safeDouble(r.roomRent) + extraEarningSum;

    const displayDeductions = r.totalDeductions !== undefined && r.totalDeductions !== null
        ? safeDouble(r.totalDeductions) : dedSum;
    const displayNet = displayEarnings - displayDeductions;

    return { earnings, deductions, displayEarnings, displayDeductions, displayNet, otDoubleHrs };
}

function buildGovtFormVRows(r) {
    const earnings = [
        { label: "Rate of wages payable: (a) Basic", amount: safeDouble(r.grossWages) },
        { label: "Rate of wages payable: (b) D.A.", amount: safeDouble(r.da) }
    ];
    const eExtras = [];
    const addNonZero = (arr, label, val) => {
        const n = safeDouble(val);
        if (Math.abs(n) > 0.0001) arr.push({ label, amount: n });
    };
    addNonZero(eExtras, "HRA", r.hra);
    addNonZero(eExtras, "Special Allowance", r.specialAllowance);
    addNonZero(eExtras, "Bonus", r.bonus);
    addNonZero(eExtras, "Leave With Wages", r.leaveWithWages);
    addNonZero(eExtras, "Holiday Wages", r.holidayWages);
    addNonZero(eExtras, "Other Earnings", r.otherEarnings);
    addNonZero(eExtras, "Room Rent", r.roomRent);
    if (Array.isArray(r.additionalEarnings)) {
        for (const item of r.additionalEarnings) {
            addNonZero(eExtras, item?.name || "Extra Earning", item?.amount);
        }
    }
    if (safeDouble(r.adjustmentPreviousMonth) < -0.001) {
        eExtras.push({ label: "Prev. Month Adjustment (-)", amount: safeDouble(r.adjustmentPreviousMonth) });
    }
    if (!eExtras.length) {
        earnings.push({ label: "Rate of wages payable: (c) other allowances", amount: 0 });
    } else {
        eExtras.forEach((x, idx) => {
            const letter = String.fromCharCode(99 + idx);
            earnings.push({ label: `Rate of wages payable: (${letter}) ${x.label}`, amount: x.amount });
        });
    }

    const deductions = [
        { label: "Total deductions : (a) PF", amount: safeDouble(r.pf) },
        { label: "Total deductions : (b) ESI", amount: safeDouble(r.esic) }
    ];
    const dExtras = [];
    addNonZero(dExtras, "PT", r.pt);
    addNonZero(dExtras, "Advance", r.advance);
    addNonZero(dExtras, "1st Wages", r.firstWages);
    addNonZero(dExtras, "2nd Wages", r.secondWages);
    if (Array.isArray(r.additionalDeductions)) {
        for (const item of r.additionalDeductions) {
            addNonZero(dExtras, item?.name || "Extra Deduction", item?.amount);
        }
    }
    if (!dExtras.length) {
        deductions.push({ label: "Total deductions : (c) Others (Tax/Adv/Fine/Loss)", amount: 0 });
    } else {
        dExtras.forEach((x, idx) => {
            const letter = String.fromCharCode(99 + idx);
            deductions.push({ label: `Total deductions : (${letter}) ${x.label}`, amount: x.amount });
        });
    }

    const overtimeWages = safeDouble(r.otDoubleAmount);
    const eSum = overtimeWages + earnings.reduce((s, x) => s + x.amount, 0);
    const dSum = deductions.reduce((s, x) => s + x.amount, 0);
    const grossPayable = r.totalEarnings !== undefined && r.totalEarnings !== null ? safeDouble(r.totalEarnings) : eSum;
    const totalDeductions = r.totalDeductions !== undefined && r.totalDeductions !== null ? safeDouble(r.totalDeductions) : dSum;
    const netPaid = r.netPayable !== undefined && r.netPayable !== null ? safeDouble(r.netPayable) : (grossPayable - totalDeductions);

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
                        ${g.earnings.map((row, idx) => `
                            <tr>
                                <td class="text-center"><strong>${idx === 0 ? "7." : ""}</strong></td>
                                <td>${escapeHtml(row.label)}</td>
                                <td class="text-right">${escapeHtml(formatMoney(row.amount))}</td>
                            </tr>
                        `).join("")}
                        <tr><td class="text-center"><strong>8.</strong></td><td>Total attendance/unit of work done:</td><td>${escapeHtml(formatSimpleNumber(r.presentDays))}</td></tr>
                        <tr><td class="text-center"><strong>9.</strong></td><td>Overtime wages:</td><td class="text-right">${escapeHtml(formatMoney(g.overtimeWages))}</td></tr>
                        <tr class="highlight-row"><td class="text-center"><strong>10.</strong></td><td>Gross wages payable :</td><td class="text-right">${escapeHtml(formatMoney(g.grossPayable))}</td></tr>
                        ${g.deductions.map((row, idx) => `
                            <tr>
                                <td class="text-center"><strong>${idx === 0 ? "11." : ""}</strong></td>
                                <td>${escapeHtml(row.label)}</td>
                                <td class="text-right">${escapeHtml(formatMoney(row.amount))}</td>
                            </tr>
                        `).join("")}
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
                <div><strong>Gate Pass No.:</strong> ${escapeHtml(r.identity || "N/A")}</div>
                <div><strong>Designation:</strong> ${escapeHtml(r.designation || "N/A")}</div>
                ${r.uanPf ? `<div><strong>UAN / PF:</strong> ${escapeHtml(r.uanPf)}</div>` : ""}
                ${r.bankAccount ? `<div><strong>Bank A/C:</strong> ${escapeHtml(r.bankAccount)}</div>` : ""}
                <div><strong>Present Days:</strong> ${escapeHtml(formatSimpleNumber(r.presentDays))}</div>
                <div><strong>Total Hours:</strong> ${escapeHtml(formatSimpleNumber(r.totalHours))}</div>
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
        $("payslipsEmpty").innerHTML = `<strong>No payslips found yet</strong><span>Tap <b>Load 36 Months</b> to check older records or ask your site manager.</span>`;
        $("payslipsEmpty").classList.remove("hidden");
        return;
    }
    $("payslipsEmpty").classList.add("hidden");

    listEl.innerHTML = state.payslips.map((item, idx) => {
        const r = item.record;
        const period = formatWagePeriod(r.month, r.year);
        const calc = item.isGovt ? buildGovtFormVRows(r) : computeNormalSlipNumbers(r);
        const net = item.isGovt ? calc.netPaid : calc.displayNet;
        const earn = item.isGovt ? calc.grossPayable : calc.displayEarnings;
        const ded = item.isGovt ? calc.totalDeductions : calc.displayDeductions;
        return `
            <article class="payslip-card">
                <div class="payslip-head">
                    <div>
                        <div class="payslip-period">${escapeHtml(period)}</div>
                        <div class="muted-text">Days: ${escapeHtml(formatSimpleNumber(r.presentDays))} · Issue: ${escapeHtml(formatDateOfIssue(r.month, r.year))}</div>
                    </div>
                    <span class="module-badge ${item.isGovt ? "module-govt" : "module-normal"}">${item.isGovt ? "GOVT FORM-V" : "REGULAR"}</span>
                </div>
                <div class="payslip-metrics">
                    <div><span>Gross Earnings</span><strong>₹${escapeHtml(formatMoney(earn))}</strong></div>
                    <div><span>Deductions</span><strong>₹${escapeHtml(formatMoney(ded))}</strong></div>
                </div>
                <div class="payslip-net">
                    <span>Net Payable</span>
                    <strong>₹${escapeHtml(formatMoney(net))}</strong>
                </div>
                <div class="payslip-actions">
                    <button type="button" class="btn btn-outline btn-sm" data-view-slip="${idx}">View</button>
                    <button type="button" class="btn btn-primary btn-sm" data-print-slip="${idx}">Print / PDF</button>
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
    $("payslipModalTitle").textContent = `${formatWagePeriod(item.record.month, item.record.year)} · ${item.isGovt ? "Govt Form-V" : "Wage Slip"}`;
    $("payslipModalBody").innerHTML = html;
    $("printPayslipRoot").innerHTML = html;
    $("payslipModal").classList.remove("hidden");
}

async function printPayslip(idx) {
    const item = idx !== undefined ? state.payslips[idx] : state.activePayslip;
    if (!item) return;
    const company = await fetchPayslipCompanyDetails(item.isGovt);
    $("printPayslipRoot").innerHTML = renderPayslipHtml(item, company);
    window.print();
}

function closeModal(id) {
    $(id).classList.add("hidden");
}

// ============================================================================
// TABS & EVENTS
// ============================================================================

function switchTab(tabName) {
    document.querySelectorAll(".tab-btn, .bnav-btn").forEach((btn) => {
        const active = btn.dataset.tab === tabName;
        btn.classList.toggle("active", active);
        if (btn.getAttribute("role") === "tab") {
            btn.setAttribute("aria-selected", active ? "true" : "false");
        }
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
        panel.classList.toggle("hidden", panel.id !== `tab-${tabName}`);
    });

    if (tabName === "advances" && !state.advancesLoaded) loadAdvances(false);
    if (tabName === "attendance" && !state.attendanceLoadedKey) loadAttendance(false, false);
    if (tabName === "payslips" && state.payslipsLoadedMonths === 0) loadPayslips(12, false);
}

// Password visibility toggles (login + modal)
document.querySelectorAll("[data-toggle-pwd]").forEach((btn) => {
    btn.addEventListener("click", () => {
        const input = $(btn.dataset.togglePwd);
        if (!input) return;
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.textContent = show ? "Hide" : "Show";
    });
});

// Gate Pass / Domain helper events
$("loginEmail").addEventListener("input", updateEmailPreview);
$("toggleDomainEditorBtn").addEventListener("click", () => {
    const row = $("domainEditorRow");
    const isHidden = row.classList.contains("hidden");
    row.classList.toggle("hidden", !isHidden);
    if (isHidden) {
        $("domainInput").value = state.emailDomain;
        $("domainInput").focus();
    }
});
$("saveDomainBtn").addEventListener("click", () => {
    saveCachedDomain($("domainInput").value);
    $("domainEditorRow").classList.add("hidden");
    showToast(`Domain set to ${state.emailDomain}`);
});

// Login form
$("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawId = $("loginEmail").value.trim();
    const password = $("loginPassword").value;
    if (!rawId || !password) {
        setAlert("loginError", "Please enter both your Gate Pass No. and password.");
        return;
    }

    const formattedEmail = buildLoginEmail(rawId);
    const btn = $("loginSubmitBtn");
    btn.disabled = true;
    btn.querySelector(".btn-label").textContent = "Signing In...";
    setAlert("loginError", "");

    try {
        await signInWithEmailAndPassword(auth, formattedEmail, password);
        $("loginPassword").value = "";
    } catch (err) {
        setAlert("loginError", mapAuthError(err));
    } finally {
        btn.disabled = false;
        btn.querySelector(".btn-label").textContent = "Sign In";
    }
});

// Logout confirmation modal
$("logoutBtn").addEventListener("click", () => $("logoutModal").classList.remove("hidden"));
$("closeLogoutModalBtn").addEventListener("click", () => closeModal("logoutModal"));
$("cancelLogoutBtn").addEventListener("click", () => closeModal("logoutModal"));
$("confirmLogoutBtn").addEventListener("click", () => {
    closeModal("logoutModal");
    signOut(auth);
});
$("logoutModal").addEventListener("click", (e) => {
    if (e.target === $("logoutModal")) closeModal("logoutModal");
});
$("expiredLogoutBtn").addEventListener("click", () => signOut(auth));

// Tabs + quick jump cards
document.querySelectorAll(".tab-btn, .bnav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
        switchTab(btn.dataset.tab);
        window.scrollTo({ top: 0, behavior: "smooth" });
    });
});
document.querySelectorAll("[data-jump-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
        switchTab(btn.dataset.jumpTab);
        window.scrollTo({ top: 0, behavior: "smooth" });
    });
});

// Profile refresh
$("refreshProfileBtn").addEventListener("click", () => loadEmployeeProfile(true));

// Advances controls
$("advanceMonthFilter").addEventListener("change", renderAdvances);
$("refreshAdvancesBtn").addEventListener("click", () => loadAdvances(true));

// Attendance controls
initAttendanceControls();
$("attPrevMonthBtn").addEventListener("click", () => shiftAttendanceMonth(-1));
$("attNextMonthBtn").addEventListener("click", () => shiftAttendanceMonth(1));
$("attMonthSelect").addEventListener("change", () => loadAttendance(false, false));
$("attYearSelect").addEventListener("change", () => loadAttendance(false, false));
$("refreshAttendanceBtn").addEventListener("click", () => loadAttendance(true, false));
$("attFilterRow").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-filter]");
    if (!btn) return;
    state.attendanceFilter = btn.dataset.filter;
    document.querySelectorAll("#attFilterRow .chip").forEach((c) => c.classList.toggle("active", c === btn));
    renderAttendance();
});

// Payslips controls
$("loadMorePayslipsBtn").addEventListener("click", () => loadPayslips(34, true));
$("refreshPayslipsBtn").addEventListener("click", () => loadPayslips(Math.max(12, state.payslipsLoadedMonths - 2), true));
$("payslipsList").addEventListener("click", (e) => {
    const viewBtn = e.target.closest("[data-view-slip]");
    if (viewBtn) {
        openPayslipModal(parseInt(viewBtn.dataset.viewSlip, 10));
        return;
    }
    const printBtn = e.target.closest("[data-print-slip]");
    if (printBtn) {
        printPayslip(parseInt(printBtn.dataset.printSlip, 10));
    }
});

// Payslip modal
$("closePayslipModalBtn").addEventListener("click", () => closeModal("payslipModal"));
$("closePayslipModalBtn2").addEventListener("click", () => closeModal("payslipModal"));
$("printPayslipBtn").addEventListener("click", () => printPayslip());
$("payslipModal").addEventListener("click", (e) => {
    if (e.target === $("payslipModal")) closeModal("payslipModal");
});

// Change Password modal
$("openPasswordModalBtn").addEventListener("click", () => {
    $("passwordForm").reset();
    setAlert("passwordError", "");
    setAlert("passwordSuccess", "");
    $("passwordModal").classList.remove("hidden");
});
$("closePasswordModalBtn").addEventListener("click", () => closeModal("passwordModal"));
$("cancelPasswordBtn").addEventListener("click", () => closeModal("passwordModal"));
$("passwordModal").addEventListener("click", (e) => {
    if (e.target === $("passwordModal")) closeModal("passwordModal");
});

$("passwordForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAlert("passwordError", "");
    setAlert("passwordSuccess", "");

    const currentPwd = $("currentPassword").value;
    const newPwd = $("newPassword").value;
    const confirmPwd = $("confirmPassword").value;

    if (!currentPwd) {
        setAlert("passwordError", "Please enter your current password.");
        return;
    }
    if (newPwd.length < 6) {
        setAlert("passwordError", "New password must be at least 6 characters long.");
        return;
    }
    if (newPwd !== confirmPwd) {
        setAlert("passwordError", "New password and confirmation do not match.");
        return;
    }

    const user = auth.currentUser;
    if (!user || !user.email) {
        setAlert("passwordError", "No authenticated employee session found.");
        return;
    }

    const btn = $("savePasswordBtn");
    btn.disabled = true;
    btn.textContent = "Updating...";

    try {
        const cred = EmailAuthProvider.credential(user.email, currentPwd);
        await reauthenticateWithCredential(user, cred);
        await updatePassword(user, newPwd);

        // Optional metadata stamp: ignore permission-denied when strict read-only employee rules are active.
        try {
            await setDoc(doc(db, "users", user.uid), {
                customPasswordSet: true,
                lastPasswordUpdate: Date.now()
            }, { merge: true });
        } catch (metaErr) {
            if (metaErr?.code !== "permission-denied") {
                console.warn("Password metadata update skipped:", metaErr);
            }
        }

        $("passwordForm").reset();
        setAlert("passwordSuccess", "Your password has been updated.");
        showToast("Password updated");
    } catch (err) {
        setAlert("passwordError", mapAuthError(err));
    } finally {
        btn.disabled = false;
        btn.textContent = "Update Password";
    }
});

// Init domain preview + boot auth observer
updateEmailPreview();
fetchEmailDomainInBackground();

onAuthStateChanged(auth, (user) => {
    if (user) {
        handleSignedInUser(user);
    } else {
        resetDashboardState();
        showView("loginView");
    }
});
