/* =========================================================
   CypherFlow — STAR GROUP | Core Application & Screener Engine (app.js)
   Auth (Nomor HP + Email + Password), Screen State Controller,
   Firebase RTDB Listeners, Screener State Lock, CORS-Safe Live Quote Sync,
   Technical Chart Modal, Kritik & Saran, Admin Studio & OJK-Safe Sanitizer
   ========================================================= */

const FIREBASE_CONFIG = window.FIREBASE_CONFIG || {
  apiKey: "AIzaSyDDw7xqwVZmCO6n_2Cw1pkYt8mg6o10ZNQ",
  authDomain: "cypherflow-42230.firebaseapp.com",
  databaseURL: "https://cypherflow-42230-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "cypherflow-42230",
  storageBucket: "cypherflow-42230.firebasestorage.app",
  messagingSenderId: "427448161070",
  appId: "1:427448161070:web:0824f2c5ee9759ec1e20bf",
  measurementId: "G-72LCMHX2YS"
};

const ADMIN_EMAIL = "bintanggggariiii0000@gmail.com";
const ADMIN_WA_NUMBER = "6289531789261"; // 0895-3178-9261
const WIB_OFFSET_SEC = 7 * 3600;

let currentUser = null;
let currentUserDbData = null;
let isAdminUser = false;
let listenersStarted = false;
let activeUserRef = null;
let userVerifyTimer = null;
let isLoggingOut = false;
let lastLoggedUid = null;
let maxHargaFilter = 0;
let deferredInstallPrompt = window.__deferredInstallPrompt || null;
let currentAuthMode = "login";
let isAuthSubmitting = false;

let activeTvChart = null;
let activeTvSeries = null;
let activeTvResizeObserver = null;
let activeModalChartMeta = null;
let modalLivePollTimer = null;
let lastClientSyncMs = 0;
let isClientSyncRunning = false;
let initialClientSyncDone = false;
let lastTouchInteractionMs = 0;

const proxyCooldownUntil = {};
const latchedTpslStatus = {};

function isUserTouchingRecently(windowMs = 450) {
  return Date.now() - lastTouchInteractionMs < windowMs;
}
window.isUserTouchingRecently = isUserTouchingRecently;

const renderedOnceFlags = {
  bpjs: false,
  scalp: false,
  inv: false
};

const expandedCards = new Set();
const chartSignalRegistry = {};
const clientLiveCache = {};
const liveTickBuffer = {};
const persistedHistoryKeys = new Set();
let clientFetchedNews = [];

window.clientLiveCache = clientLiveCache;
window.getClientLiveQuote = function (ticker) {
  const tk = String(ticker || "").toUpperCase();
  return tk ? (clientLiveCache[tk] || null) : null;
};

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  window.__deferredInstallPrompt = e;
  const directBox = document.getElementById("modal-direct-install-box");
  if (directBox) directBox.classList.remove("hidden");
});

const PWA_INSTALLED_STORAGE_KEY = "cypherflow_pwa_installed_v1";

function isPwaAlreadyInstalled() {
  try {
    const standaloneMedia = window.matchMedia && (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches ||
      window.matchMedia("(display-mode: minimal-ui)").matches
    );
    const iosStandalone = window.navigator.standalone === true;
    const androidTwa = typeof document.referrer === "string" && document.referrer.startsWith("android-app://");
    if (standaloneMedia || iosStandalone || androidTwa) {
      localStorage.setItem(PWA_INSTALLED_STORAGE_KEY, "1");
      return true;
    }
    return localStorage.getItem(PWA_INSTALLED_STORAGE_KEY) === "1";
  } catch (_) {
    return false;
  }
}

function syncPwaDownloadVisibility() {
  const installed = isPwaAlreadyInstalled();
  document.querySelectorAll(".pwa-install-only, #pwa-download-section").forEach((el) => {
    if (installed) {
      el.classList.add("hidden");
      el.style.display = "none";
    } else if (el.id !== "modal-install-pwa") {
      el.classList.remove("hidden");
      el.style.display = "";
    }
  });
}

window.isCypherFlowPwaInstalled = isPwaAlreadyInstalled;
window.syncCypherFlowPwaVisibility = syncPwaDownloadVisibility;

window.addEventListener("appinstalled", () => {
  try { localStorage.setItem(PWA_INSTALLED_STORAGE_KEY, "1"); } catch (_) {}
  deferredInstallPrompt = null;
  window.__deferredInstallPrompt = null;
  syncPwaDownloadVisibility();
});

/* ----------------- SCREEN STATE CONTROLLER (ANTI-BLANK UI) ----------------- */

function tampilkanLayar(screenName) {
  const bootEl = document.getElementById("boot-loader");
  const authEl = document.getElementById("auth-gate");
  const mainEl = document.getElementById("main-app");

  if (screenName === "app") {
    bootEl?.classList.add("hidden");
    authEl?.classList.add("hidden");
    mainEl?.classList.remove("hidden");
  } else if (screenName === "auth") {
    bootEl?.classList.add("hidden");
    mainEl?.classList.add("hidden");
    authEl?.classList.remove("hidden");
  } else {
    authEl?.classList.add("hidden");
    mainEl?.classList.add("hidden");
    bootEl?.classList.remove("hidden");
  }
}
window.tampilkanLayar = tampilkanLayar;

function setAuthSubState(subState) {
  const loginEl = document.getElementById("auth-state-login");
  const revokedEl = document.getElementById("auth-state-revoked");
  const expiredEl = document.getElementById("auth-state-expired");

  loginEl?.classList.add("hidden");
  revokedEl?.classList.add("hidden");
  expiredEl?.classList.add("hidden");

  if (subState === "revoked" || subState === "pending") {
    revokedEl?.classList.remove("hidden");
  } else if (subState === "expired") {
    expiredEl?.classList.remove("hidden");
  } else {
    loginEl?.classList.remove("hidden");
  }
}

/* ----------------- AUTENTIKASI NOMOR HP + EMAIL + PASSWORD ----------------- */

function normalisasiNomorHp(rawHp) {
  const digits = String(rawHp || "").replace(/[^0-9]/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) return "62" + digits.slice(1);
  if (digits.startsWith("8")) return "62" + digits;
  return digits;
}

function formatNomorHpDisplay(rawHp) {
  const norm = normalisasiNomorHp(rawHp);
  if (!norm) return String(rawHp || "").trim();
  if (norm.startsWith("62")) return "0" + norm.slice(2);
  return norm;
}

function tampilkanErrorAuth(pesan) {
  const box = document.getElementById("auth-error-box");
  const txt = document.getElementById("auth-error-text");
  if (txt) txt.textContent = String(pesan || "Terjadi kesalahan validasi.");
  if (box) box.classList.remove("hidden");
}

function sembunyikanErrorAuth() {
  const box = document.getElementById("auth-error-box");
  if (box) box.classList.add("hidden");
}
window.sembunyikanErrorAuth = sembunyikanErrorAuth;

function setAuthTab(mode) {
  const targetMode = mode === "daftar" ? "daftar" : "login";
  currentAuthMode = targetMode;
  sembunyikanErrorAuth();

  const tabLogin = document.getElementById("tab-auth-login");
  const tabDaftar = document.getElementById("tab-auth-daftar");
  const grpNama = document.getElementById("group-auth-nama");
  const grpEmail = document.getElementById("group-auth-email");
  const subtitle = document.getElementById("auth-mode-subtitle");
  const submitTxt = document.getElementById("btn-auth-submit-text");
  const passInput = document.getElementById("auth-input-password");
  const hintEl = document.getElementById("auth-switch-hint");

  const activeTabClasses = ["bg-[#D4AF6A]", "text-[#12151A]", "font-extrabold", "shadow"];
  const inactiveTabClasses = ["text-slate-400", "hover:text-white", "font-bold"];

  if (targetMode === "daftar") {
    tabDaftar?.classList.add(...activeTabClasses);
    tabDaftar?.classList.remove(...inactiveTabClasses);
    tabLogin?.classList.remove(...activeTabClasses);
    tabLogin?.classList.add(...inactiveTabClasses);

    grpNama?.classList.remove("hidden");
    grpEmail?.classList.remove("hidden");
    if (passInput) passInput.setAttribute("autocomplete", "new-password");

    if (subtitle) {
      subtitle.innerHTML = 'Buat akun baru dengan <strong class="text-[#D4AF6A]">Nama Lengkap</strong>, <strong class="text-[#D4AF6A]">Email</strong>, <strong class="text-[#D4AF6A]">Nomor HP</strong>, dan <strong class="text-[#D4AF6A]">Password</strong>.';
    }
    if (submitTxt) submitTxt.textContent = "Daftar & Masuk";
    if (hintEl) {
      hintEl.innerHTML = 'Sudah punya akun? <button type="button" onclick="setAuthTab(\'login\')" class="text-[#D4AF6A] font-bold hover:underline">Masuk sekarang</button>';
    }
  } else {
    tabLogin?.classList.add(...activeTabClasses);
    tabLogin?.classList.remove(...inactiveTabClasses);
    tabDaftar?.classList.remove(...activeTabClasses);
    tabDaftar?.classList.add(...inactiveTabClasses);

    grpNama?.classList.add("hidden");
    grpEmail?.classList.add("hidden");
    if (passInput) passInput.setAttribute("autocomplete", "current-password");

    if (subtitle) {
      subtitle.innerHTML = 'Masuk menggunakan <strong class="text-[#D4AF6A]">Nomor HP</strong> dan <strong class="text-[#D4AF6A]">Password</strong> yang sudah terdaftar.';
    }
    if (submitTxt) submitTxt.textContent = "Masuk ke Aplikasi";
    if (hintEl) {
      hintEl.innerHTML = 'Belum punya akun? <button type="button" onclick="setAuthTab(\'daftar\')" class="text-[#D4AF6A] font-bold hover:underline">Daftar sekarang</button>';
    }
  }
}
window.setAuthTab = setAuthTab;

function toggleAuthPasswordVisibility() {
  const passInput = document.getElementById("auth-input-password");
  const eyeOpen = document.getElementById("icon-eye-open");
  const eyeClosed = document.getElementById("icon-eye-closed");
  if (!passInput) return;

  const isCurrentlyPassword = passInput.type === "password";
  passInput.type = isCurrentlyPassword ? "text" : "password";

  if (isCurrentlyPassword) {
    eyeOpen?.classList.add("hidden");
    eyeClosed?.classList.remove("hidden");
  } else {
    eyeOpen?.classList.remove("hidden");
    eyeClosed?.classList.add("hidden");
  }
}
window.toggleAuthPasswordVisibility = toggleAuthPasswordVisibility;

function mapFirebaseAuthError(err) {
  const code = String(err?.code || "");
  if (code === "auth/invalid-credential" || code === "auth/wrong-password") {
    return "Nomor HP atau Password tidak sesuai. Periksa kembali dan coba lagi.";
  }
  if (code === "auth/user-not-found") {
    return "Akun tidak ditemukan. Silakan daftar terlebih dahulu pada tab Daftar.";
  }
  if (code === "auth/email-already-in-use") {
    return "Email ini sudah terdaftar. Silakan masuk melalui tab Login menggunakan Nomor HP Anda.";
  }
  if (code === "auth/invalid-email") {
    return "Format alamat email tidak valid.";
  }
  if (code === "auth/weak-password") {
    return "Password terlalu lemah. Gunakan minimal 6 karakter.";
  }
  if (code === "auth/too-many-requests") {
    return "Terlalu banyak percobaan gagal. Tunggu beberapa saat sebelum mencoba lagi.";
  }
  if (code === "auth/network-request-failed") {
    return "Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.";
  }
  return err?.message || "Gagal memproses autentikasi. Silakan coba lagi.";
}

async function cariEmailDariNomorHp(db, rawInput) {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) return "";

  if (trimmed.includes("@")) {
    return trimmed.toLowerCase();
  }

  const hpNorm = normalisasiNomorHp(trimmed);
  if (!hpNorm) return "";

  if (hpNorm === ADMIN_WA_NUMBER) {
    return ADMIN_EMAIL;
  }

  try {
    const idxSnap = await db.ref(`phone_index/${hpNorm}`).once("value");
    const idxVal = idxSnap.val();
    if (idxVal && typeof idxVal === "object" && idxVal.email) {
      return String(idxVal.email).trim().toLowerCase();
    }
    if (typeof idxVal === "string" && idxVal.includes("@")) {
      return idxVal.trim().toLowerCase();
    }
  } catch (_) {}

  try {
    const qSnap = await db.ref("users").orderByChild("hp_normalized").equalTo(hpNorm).limitToFirst(1).once("value");
    const qVal = qSnap.val();
    if (qVal && typeof qVal === "object") {
      const firstUser = Object.values(qVal)[0];
      if (firstUser && firstUser.email) {
        return String(firstUser.email).trim().toLowerCase();
      }
    }
  } catch (_) {}

  try {
    const hpDisp = formatNomorHpDisplay(trimmed);
    const qSnap2 = await db.ref("users").orderByChild("no_hp").equalTo(hpDisp).limitToFirst(1).once("value");
    const qVal2 = qSnap2.val();
    if (qVal2 && typeof qVal2 === "object") {
      const firstUser = Object.values(qVal2)[0];
      if (firstUser && firstUser.email) {
        return String(firstUser.email).trim().toLowerCase();
      }
    }
  } catch (_) {}

  return "";
}

async function submitAuthForm() {
  if (isAuthSubmitting) return;
  sembunyikanErrorAuth();

  if (!firebase.apps.length) {
    firebase.initializeApp(FIREBASE_CONFIG);
  }

  const namaInput = document.getElementById("auth-input-nama");
  const emailInput = document.getElementById("auth-input-email");
  const hpInput = document.getElementById("auth-input-hp");
  const passInput = document.getElementById("auth-input-password");
  const btnSubmit = document.getElementById("btn-auth-submit");
  const btnSubmitText = document.getElementById("btn-auth-submit-text");

  const nama = String(namaInput?.value || "").trim();
  const email = String(emailInput?.value || "").trim().toLowerCase();
  const hpRaw = String(hpInput?.value || "").trim();
  const password = String(passInput?.value || "");

  const hpNorm = normalisasiNomorHp(hpRaw);
  const hpDisplay = formatNomorHpDisplay(hpRaw);

  if (currentAuthMode === "daftar") {
    if (nama.length < 2) {
      tampilkanErrorAuth("Nama lengkap wajib diisi (minimal 2 karakter).");
      namaInput?.focus();
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      tampilkanErrorAuth("Masukkan alamat email aktif yang valid (contoh: nama@email.com).");
      emailInput?.focus();
      return;
    }
    if (!hpNorm || hpNorm.length < 9 || hpNorm.length > 15) {
      tampilkanErrorAuth("Masukkan Nomor HP / WhatsApp yang valid (contoh: 081234567890).");
      hpInput?.focus();
      return;
    }
    if (password.length < 6) {
      tampilkanErrorAuth("Password wajib diisi minimal 6 karakter.");
      passInput?.focus();
      return;
    }
  } else {
    if (!hpRaw) {
      tampilkanErrorAuth("Masukkan Nomor HP yang terdaftar.");
      hpInput?.focus();
      return;
    }
    if (!hpRaw.includes("@") && (!hpNorm || hpNorm.length < 9 || hpNorm.length > 15)) {
      tampilkanErrorAuth("Format Nomor HP tidak valid. Gunakan angka 08... atau 628...");
      hpInput?.focus();
      return;
    }
    if (password.length < 6) {
      tampilkanErrorAuth("Masukkan Password akun Anda (minimal 6 karakter).");
      passInput?.focus();
      return;
    }
  }

  isAuthSubmitting = true;
  const origBtnLabel = btnSubmitText ? btnSubmitText.textContent : "Memproses...";
  if (btnSubmit) btnSubmit.disabled = true;
  if (btnSubmitText) {
    btnSubmitText.textContent = currentAuthMode === "daftar" ? "Mendaftarkan Akun..." : "Memverifikasi Akun...";
  }

  const db = firebase.database();

  try {
    if (currentAuthMode === "daftar") {
      try {
        const existingPhoneSnap = await db.ref(`phone_index/${hpNorm}`).once("value");
        if (existingPhoneSnap.exists()) {
          tampilkanErrorAuth("Nomor HP ini sudah terdaftar. Silakan masuk melalui tab Login.");
          return;
        }
      } catch (_) {}

      const cred = await firebase.auth().createUserWithEmailAndPassword(email, password);
      const user = cred.user;
      if (user) {
        try {
          await user.updateProfile({ displayName: nama });
        } catch (_) {}

        const isOwner = email === ADMIN_EMAIL.toLowerCase();
        const userRecord = {
          email,
          nama,
          no_hp: hpDisplay,
          hp_normalized: hpNorm,
          aktif: true,
          role: isOwner ? "admin" : "member",
          expired_at: 0,
          created_at: Date.now(),
          last_login_at: Date.now()
        };

        await db.ref(`users/${user.uid}`).set(userRecord).catch(() => {});
        await db.ref(`phone_index/${hpNorm}`).set({
          email,
          uid: user.uid,
          nama,
          updated_at: Date.now()
        }).catch(() => {});

        currentUserDbData = userRecord;
        showToast(`Selamat datang, ${nama}! Akun berhasil didaftarkan.`, "ok");
      }
    } else {
      const resolvedEmail = await cariEmailDariNomorHp(db, hpRaw);
      if (!resolvedEmail) {
        tampilkanErrorAuth("Nomor HP belum terdaftar. Silakan klik tab Daftar untuk membuat akun baru.");
        return;
      }

      const cred = await firebase.auth().signInWithEmailAndPassword(resolvedEmail, password);
      if (cred?.user && hpNorm) {
        db.ref(`users/${cred.user.uid}`).update({
          no_hp: hpDisplay,
          hp_normalized: hpNorm,
          last_login_at: Date.now()
        }).catch(() => {});
        db.ref(`phone_index/${hpNorm}`).update({
          email: resolvedEmail,
          uid: cred.user.uid,
          updated_at: Date.now()
        }).catch(() => {});
      }
    }
  } catch (err) {
    tampilkanErrorAuth(mapFirebaseAuthError(err));
  } finally {
    isAuthSubmitting = false;
    if (btnSubmit) btnSubmit.disabled = false;
    if (btnSubmitText) btnSubmitText.textContent = origBtnLabel;
  }
}
window.submitAuthForm = submitAuthForm;

/* ----------------- GLOBAL OJK-SAFE TERMINOLOGY SANITIZER ----------------- */

function sanitizeRegulatoryTerms(text) {
  if (!text) return text;
  return String(text)
    .replace(/\bHIT\s*TP\b/gi, "UJI RESISTANCE")
    .replace(/\bHIT\s*SL\b/gi, "BATAS RISIKO")
    .replace(/\bKENA\s*TP\b/gi, "UJI RESISTANCE")
    .replace(/\bKENA\s*SL\b/gi, "BATAS RISIKO")
    .replace(/\bMax\s*Beli\s*Pagi\b/gi, "Area Pantau")
    .replace(/\bMax\s*Entry\b/gi, "Area Pantau")
    .replace(/\bHarga\s*Entry\b/gi, "Area Pantau")
    .replace(/\bEntry\b/gi, "Area Pantau")
    .replace(/\bTarget\s*TP\s*1\b/gi, "Resistance 1")
    .replace(/\bTarget\s*TP\b/gi, "Resistance")
    .replace(/\bTP\s*1\b/gi, "Res 1")
    .replace(/\bTP\s*2\b/gi, "Res 2")
    .replace(/\bTP\b(?=\s*[:\dRp])/g, "Res")
    .replace(/\bCut\s*Loss\b/gi, "Batas Risiko")
    .replace(/\bStop\s*Loss\b/gi, "Batas Risiko")
    .replace(/\bSL\b(?=\s*[:\dRp])/g, "Risiko")
    .replace(/\bVALID\s*BPJS\b/gi, "FLOW VALID")
    .replace(/\bSINYAL\s*VALID\b/gi, "TERFILTER")
    .replace(/\bSCORE\b/g, "CONFIDENCE")
    .replace(/\bScore\b/g, "Confidence");
}
window.sanitizeRegulatoryTerms = sanitizeRegulatoryTerms;

function applyDomSanitizer(rootNode) {
  if (!rootNode) return;
  const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT, null);
  let node;
  while ((node = walker.nextNode())) {
    const parentTag = node.parentElement ? node.parentElement.tagName : "";
    if (parentTag === "SCRIPT" || parentTag === "STYLE" || parentTag === "TEXTAREA" || parentTag === "INPUT") continue;
    const orig = node.nodeValue;
    if (orig && /\b(Entry|TP|SL|HIT TP|HIT SL|Cut Loss|Stop Loss|Max Beli|VALID BPJS|Score|SCORE)\b/i.test(orig)) {
      const cleaned = sanitizeRegulatoryTerms(orig);
      if (cleaned !== orig) {
        node.nodeValue = cleaned;
      }
    }
  }
}

/* ----------------- SCREENER STATE LOCK STORAGE ----------------- */

function saveSignalLock(channel, dateKey, list) {
  if (!Array.isArray(list) || list.length === 0) return;
  try {
    localStorage.setItem(
      `cypherflow_lock_${channel}`,
      JSON.stringify({
        date: String(dateKey || getWIBDateStr()),
        savedAt: Date.now(),
        list
      })
    );
  } catch (_) {}
}

function loadSignalLock(channel, expectedDate = "") {
  try {
    const raw = localStorage.getItem(`cypherflow_lock_${channel}`) || localStorage.getItem(`callyou_sig_lock_${channel}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.list) || parsed.list.length === 0) return null;

    const maxAgeMs = channel === "inv" ? 7 * 24 * 3600 * 1000 : 24 * 3600 * 1000;
    if (Date.now() - Number(parsed.savedAt || 0) > maxAgeMs) return null;

    if (expectedDate && expectedDate !== "-" && parsed.date && parsed.date !== "-" && parsed.date !== expectedDate) {
      if (channel === "scalp") return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

/* ----------------- HELPER, FRAKSI BEI & FORMATTER ----------------- */

function setElText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
  return el;
}

function setElHtml(id, html) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
  return el;
}

function escapeHtmlAttr(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatIdr(angka) {
  return "Rp " + Math.round(Number(angka || 0)).toLocaleString("id-ID");
}

function formatAngkaLokal(angka) {
  return Math.round(Number(angka || 0)).toLocaleString("id-ID");
}

function formatMacroPrice(name, price) {
  const num = Number(price || 0);
  if (num <= 0 || Number.isNaN(num)) return "-";
  const upper = String(name || "").toUpperCase();
  if (upper.includes("IHSG") || upper.includes("IDR") || upper.includes("KURS") || num >= 1000) {
    return num.toLocaleString("id-ID", { maximumFractionDigits: 2 });
  }
  return num.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatPersenDinamis(pct) {
  const num = Number(pct || 0);
  const clean = Math.abs(num) < 0.005 ? 0 : Number(num.toFixed(2));
  const prefix = clean > 0 ? "+" : "";
  return `${prefix}${clean.toFixed(2)}%`;
}

function getIdxTick(price) {
  const p = Number(price || 0);
  if (p < 200) return 1;
  if (p < 500) return 2;
  if (p < 2000) return 5;
  if (p < 5000) return 10;
  return 25;
}

function roundToIdxTick(price, mode = "nearest") {
  const p = Math.max(50, Number(price || 50));
  const tick = getIdxTick(p);
  if (mode === "ceil") return Math.ceil(p / tick) * tick;
  if (mode === "floor") return Math.floor(p / tick) * tick;
  return Math.round(p / tick) * tick;
}

function kalibrasiLevelTpsl(rawEntry, rawTp, rawSl, mode = "BPJS") {
  const entry = roundToIdxTick(Math.max(50, Number(rawEntry || 50)), "ceil");
  const tick = getIdxTick(entry);

  if (mode === "INVESTMENT") {
    const cleanTp = roundToIdxTick(Number(rawTp || 0), "ceil");
    const cleanSl = roundToIdxTick(Number(rawSl || 0), "floor");
    return {
      entry,
      tp: cleanTp > entry ? cleanTp : roundToIdxTick(entry * 1.5, "ceil"),
      sl: cleanSl > 0 && cleanSl < entry ? cleanSl : roundToIdxTick(entry * 0.88, "floor")
    };
  }

  let sl = roundToIdxTick(Number(rawSl || 0), "floor");
  const defaultSlPct = mode === "SCALPING" ? 0.985 : 0.98;
  if (sl <= 0 || sl >= entry || (entry - sl) < tick * 2) {
    sl = roundToIdxTick(entry * defaultSlPct, "floor");
    if (sl >= entry) sl = Math.max(50, entry - tick * 2);
  }

  const risk = Math.max(tick * 2, entry - sl);
  const minPctRate = mode === "SCALPING" ? 0.02 : 0.03;
  const rrMultiplier = mode === "SCALPING" ? 1.4 : 1.25;

  const minRewardByPct = Math.ceil((entry * minPctRate) / tick) * tick;
  const minRewardByRr = Math.ceil((risk * rrMultiplier) / tick) * tick;
  const minRequiredReward = Math.max(tick * 3, minRewardByPct, minRewardByRr);

  let tp = roundToIdxTick(Number(rawTp || 0), "ceil");
  if (tp <= entry || (tp - entry) < minRequiredReward) {
    tp = entry + minRequiredReward;
  }

  return { entry, tp, sl };
}

function deteksiHitTpslKronologis(intraSeries, tp, sl, highToday = 0, lowToday = 0, fallbackStatus = "") {
  const prevUpper = String(fallbackStatus || "").toUpperCase();
  if (prevUpper === "HIT TP" || prevUpper === "KENA TP" || prevUpper === "UJI RESISTANCE" || prevUpper === "CAPAI TARGET") return "UJI RESISTANCE";
  if (prevUpper === "HIT SL" || prevUpper === "KENA SL" || prevUpper === "BATAS RISIKO") return "BATAS RISIKO";

  if (Array.isArray(intraSeries) && intraSeries.length > 0) {
    for (const bar of intraSeries) {
      const bHigh = typeof bar === "object" && bar !== null
        ? Number(bar.high ?? bar.price ?? bar.close ?? 0)
        : Number(bar || 0);
      const bLow = typeof bar === "object" && bar !== null
        ? Number(bar.low ?? bar.price ?? bar.close ?? 0)
        : Number(bar || 0);

      if (tp > 0 && bHigh >= tp) return "UJI RESISTANCE";
      if (sl > 0 && bLow > 0 && bLow <= sl) return "BATAS RISIKO";
    }
  }

  if (tp > 0 && highToday >= tp) return "UJI RESISTANCE";
  if (sl > 0 && lowToday > 0 && lowToday <= sl) return "BATAS RISIKO";
  return fallbackStatus;
}

function getWIBDate(dateObj = new Date()) {
  return new Date(dateObj.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
}

function getWIBDateStr(dateObj = new Date()) {
  return dateObj.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
}

function isMarketOpenWIB() {
  const wib = getWIBDate();
  const day = wib.getDay();
  if (day === 0 || day === 6) return false;
  const mins = wib.getHours() * 60 + wib.getMinutes();
  return (mins >= 540 && mins <= 720) || (mins >= 810 && mins <= 950);
}

function isAfterMarketOpenTodayWIB() {
  const wib = getWIBDate();
  const day = wib.getDay();
  if (day === 0 || day === 6) return false;
  return wib.getHours() >= 9;
}

function formatWaktuWIB(isoStr) {
  if (!isoStr || isoStr === "-") return "08:00 WIB";
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit"
  }) + " WIB";
}

function formatTanggalJamWIB(val) {
  if (!val || val === "-") return "-";
  const d = new Date(val);
  if (isNaN(d.getTime())) return String(val);
  const tgl = d.toLocaleDateString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
  const jam = d.toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit"
  });
  return `${tgl}, ${jam} WIB`;
}

function updateClockWIB() {
  const wib = getWIBDate();
  const str = `${String(wib.getHours()).padStart(2, "0")}:${String(wib.getMinutes()).padStart(2, "0")} WIB`;
  setElText("clock-wib", str);
}

function showToast(pesan, tipe = "info") {
  const box = document.getElementById("toast-box");
  if (!box) return;
  const el = document.createElement("div");
  const warna = tipe === "ok"
    ? "bg-surface border-[#D4AF6A]/60 text-[#D4AF6A]"
    : tipe === "err"
    ? "bg-surface border-rose-500/50 text-rose-300"
    : "bg-surface border-stroke text-slate-200";
  el.className = `pointer-events-auto border ${warna} px-4 py-2.5 rounded-2xl text-xs font-medium shadow-2xl animate-card`;
  el.textContent = sanitizeRegulatoryTerms(pesan);
  box.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}
window.tampilkanToast = showToast;

const initialBpjsLock = loadSignalLock("bpjs");
const initialScalpLock = loadSignalLock("scalp", getWIBDateStr());
const initialInvLock = loadSignalLock("inv");

let appState = {
  tanggal_bursa: initialBpjsLock?.date || "-",
  updated_at: "-",
  shock_halt: false,
  shock_reason: "",
  shock_headline: "",
  daftar_sinyal: initialBpjsLock?.list || [],
  funnel_tahap1: [],
  alasan_seleksi_ai: ""
};

let scalpState = {
  updated_at: "-",
  updated_wib: "-",
  tanggal: initialScalpLock?.date || "-",
  session_code: "CLOSED",
  session_label: "MENUNGGU SESI BURSA",
  daftar_scalping: initialScalpLock?.list || []
};

let investmentState = {
  tanggal_bursa: initialInvLock?.date || "-",
  updated_at: "-",
  shock_halt: false,
  macro_regime: "NORMAL",
  macro_risk_score: 3,
  ringkasan_strategi: "Penyaringan emiten berbasis deteksi akumulasi smart money, katalis aksi korporasi (akuisisi/backdoor, rights issue), dan pertumbuhan EPS.",
  katalis_berita_terdeteksi: [],
  daftar_investment: initialInvLock?.list || []
};

let newsState = {
  macro_quotes: [],
  risk_score: 3,
  shock_halt: false,
  regime: "NORMAL",
  headline_utama: "Menunggu pembaruan data makro...",
  ringkasan_makro: "-",
  berita_valid: []
};

let metaState = {
  ia_used_today: 0,
  ia_limit_daily: 5,
  groq_calls_today: 0,
  last_news_sync: "-",
  last_signal_sync: "-"
};

let historyRawData = null;
let serverErrorsRaw = null;
let clientRuntimeErrors = [];
let allUsersRaw = {};
let allFeedbackRaw = {};

/* ----------------- AUTO-PERSIST TECHNICAL LEVEL LOG KE FIREBASE HISTORY ----------------- */

function sinkronkanHitKeFirebaseHistory(payload) {
  if (!currentUser || !firebase.apps.length || isLoggingOut) return;
  if (!payload || !payload.ticker) return;
  const statusUpper = String(payload.hasil || "").toUpperCase();
  if (!statusUpper.includes("TP") && !statusUpper.includes("SL") && !statusUpper.includes("RESISTANCE") && !statusUpper.includes("RISIKO")) return;

  const tgl = String(payload.tanggal_call || getWIBDateStr()).replace(/[^a-zA-Z0-9_-]/g, "-");
  const tk = String(payload.ticker).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const strat = String(payload.strategi || "BPJS").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const key = `${tgl}_${tk}_${strat}`;

  if (persistedHistoryKeys.has(key)) return;
  persistedHistoryKeys.add(key);

  const isTargetHit = statusUpper.includes("TP") || statusUpper.includes("RESISTANCE");
  const record = {
    ticker: tk,
    strategi: strat,
    sinyal: payload.sinyal || "SCREENED",
    tanggal_call: payload.tanggal_call || getWIBDateStr(),
    jam_call: payload.jam_call || formatWaktuWIB(new Date().toISOString()),
    harga_entry: Number(payload.harga_entry || 0),
    max_beli_pagi: Number(payload.max_beli_pagi || payload.harga_entry || 0),
    target_tp: Number(payload.target_tp || 0),
    cut_loss: Number(payload.cut_loss || 0),
    harga_exit: Number(payload.harga_exit || 0),
    hasil: isTargetHit ? "UJI RESISTANCE" : "BATAS RISIKO",
    alasan: payload.alasan || "-",
    hit_at_wib: formatTanggalJamWIB(Date.now()),
    updated_at: Date.now()
  };

  try {
    firebase.database().ref(`bpjs_history/${key}`).update(record).catch(() => {});
  } catch (_) {}
}

/* ----------------- LIVE DATA MERGER & ORDER BOOK PARSER ----------------- */

function rekamTickLokal(ticker, price, tsSec = Math.floor(Date.now() / 1000)) {
  const tk = String(ticker || "").toUpperCase();
  const px = Math.round(Number(price || 0));
  if (!tk || px <= 0) return [];

  if (!Array.isArray(liveTickBuffer[tk])) {
    liveTickBuffer[tk] = [];
  }
  const buf = liveTickBuffer[tk];
  const jamStr = new Date(tsSec * 1000).toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit"
  });

  const last = buf[buf.length - 1];
  if (!last || last.price !== px || tsSec - last.ts >= 30) {
    buf.push({
      time: jamStr,
      ts: last && tsSec <= last.ts ? last.ts + 15 : tsSec,
      price: px,
      high: px,
      low: px
    });
    if (buf.length > 90) buf.shift();
  }
  return buf;
}

function getOrderBookBadgeInfo(item) {
  const sinyalUpper = String(item?.sinyal || "").toUpperCase();
  const skorOb = Number(item?.skor_orderbook || 0);
  const skorFinal = Number(item?.skor_final || 0);
  const ob = item?.orderbook_metrics || null;
  const hakaPct = Number(ob?.haka_ratio_90s || 0);

  if (sinyalUpper === "WATCHLIST PAGI" || sinyalUpper === "RADAR PRE-OPEN") {
    return {
      status: "WATCHLIST",
      badgeText: "Menunggu Validasi OB 09:01",
      ringkasan: ob?.ringkasan_ob || "Kandidat EOD lolos filter aliran dana. Menunggu verifikasi Pre-Opening & Order Book pukul 09:01 WIB."
    };
  }
  if (sinyalUpper === "BATAL ORDERBOOK" || sinyalUpper === "FILTER OB DITAHAN") {
    return {
      status: "BATAL",
      badgeText: skorOb > 0 ? `OB ${skorOb}/100 • DITAHAN` : "FILTER OB DITAHAN",
      ringkasan: ob?.ringkasan_ob || item?.status_gap || "Tidak lolos ambang validasi Order Book pembukaan."
    };
  }
  if (sinyalUpper === "LEWATI GAP" || sinyalUpper === "GAP MELEBIHI AREA") {
    return {
      status: "SKIP",
      badgeText: "GAP MELEBIHI AREA",
      ringkasan: ob?.ringkasan_ob || item?.status_gap || "Harga pembukaan melampaui batas Area Pantau pagi."
    };
  }
  if (skorOb > 0 || ob) {
    const hakaPart = hakaPct > 0 ? ` • HAKA ${hakaPct.toFixed(0)}%` : "";
    const finalPart = skorFinal > 0 ? ` • Confidence ${skorFinal}` : "";
    return {
      status: "VALID",
      badgeText: `OB ${skorOb}/100${hakaPart}${finalPart}`,
      ringkasan: ob?.ringkasan_ob || ""
    };
  }
  return { status: "LEGACY", badgeText: "", ringkasan: "" };
}

function getMergedLiveSignal(item, modeOverride = null) {
  if (!item || !item.ticker) return item;
  const tk = String(item.ticker).toUpperCase();
  const cached = clientLiveCache[tk];
  const mode = String(modeOverride || item.strategyType || "BPJS").toUpperCase();

  const fbOpen = Number(item.harga_open || 0);
  const fbLive = Number(item.harga_live || item.harga_sekarang || 0);
  const cOpen = Number(cached?.harga_open || 0);
  const cLive = Number(cached?.harga_live || 0);

  const openPx = cOpen > 0 ? cOpen : fbOpen;
  const closePrev = Number(cached?.prev_close || item.prev_close || item.harga_close || 0);
  const livePx = cLive > 0 ? cLive : (fbLive > 0 ? fbLive : closePrev);

  const rawMaxEntry = Number(item.max_beli_pagi || item.area_beli_max || item.area_akumulasi_max || item.harga_close || closePrev);
  const rawTp = Number(item.target_tp || item.target_tp1 || item.target_tp_50 || 0);
  const rawSl = Number(item.cut_loss || item.batas_invalidasi_sl || 0);
  const { entry: maxEntry, tp, sl } = kalibrasiLevelTpsl(rawMaxEntry, rawTp, rawSl, mode);

  const skorBroksum = Number(item.skor_broksum || 0);
  const skorOrderbook = Number(item.skor_orderbook || 0);
  const skorFinal = Number(item.skor_final || 0);
  const obMetrics = (item.orderbook_metrics && typeof item.orderbook_metrics === "object")
    ? {
        iep: Number(item.orderbook_metrics.iep || 0),
        bid_offer_ratio: Number(item.orderbook_metrics.bid_offer_ratio || 0),
        offer_wall_min: Number(item.orderbook_metrics.offer_wall_min || 0),
        haka_ratio_90s: Number(item.orderbook_metrics.haka_ratio_90s || 0),
        fake_bid_flag: Boolean(item.orderbook_metrics.fake_bid_flag),
        ringkasan_ob: String(item.orderbook_metrics.ringkasan_ob || "")
      }
    : null;

  const hasTodayQuote = cLive > 0 || openPx > 0 || (fbLive > 0 && Number(item.prev_close || 0) > 0);
  let persenLive = 0;

  if (cLive > 0 && closePrev > 0) {
    persenLive = Number((((cLive - closePrev) / closePrev) * 100).toFixed(2));
  } else if (typeof cached?.persen_live === "number" && cLive > 0) {
    persenLive = cached.persen_live;
  } else if (hasTodayQuote && livePx > 0 && closePrev > 0) {
    persenLive = Number((((livePx - closePrev) / closePrev) * 100).toFixed(2));
  } else if (!isAfterMarketOpenTodayWIB() || mode === "SCALPING") {
    persenLive = Number(item.persen_live ?? item.persen_harian ?? item.persen_naik ?? 0);
  } else {
    persenLive = 0;
  }

  const rawSinyalUpper = String(item.sinyal || "").toUpperCase();
  let statusGap = item.status_gap || ((rawSinyalUpper === "WATCHLIST PAGI" || rawSinyalUpper === "RADAR PRE-OPEN") ? "MENUNGGU OB 09:01" : "MENUNGGU OPEN 09:00");
  let selisihGapPersen = Number(item.selisih_gap_persen || 0);

  if (rawSinyalUpper === "LEWATI GAP" || rawSinyalUpper === "GAP MELEBIHI AREA" || rawSinyalUpper === "BATAL ORDERBOOK" || rawSinyalUpper === "FILTER OB DITAHAN") {
    statusGap = item.status_gap || rawSinyalUpper;
    if (openPx > 0 && closePrev > 0) {
      selisihGapPersen = Number((((openPx - closePrev) / closePrev) * 100).toFixed(2));
    }
  } else if (openPx > 0 && closePrev > 0) {
    selisihGapPersen = Number((((openPx - closePrev) / closePrev) * 100).toFixed(2));
    statusGap = openPx <= maxEntry ? "DALAM AREA PANTAU" : "GAP MELEBIHI AREA";
  }

  const cachedSeries = Array.isArray(cached?.intraday_series) ? cached.intraday_series : [];
  const fbSeries = Array.isArray(item.intraday_series) ? item.intraday_series : [];
  const bufSeries = Array.isArray(liveTickBuffer[tk]) ? liveTickBuffer[tk] : [];

  let intraSeries = fbSeries;
  if (cachedSeries.length >= intraSeries.length && cachedSeries.length >= 1) {
    intraSeries = cachedSeries;
  }
  if (intraSeries.length < 2 && bufSeries.length >= 2) {
    intraSeries = bufSeries;
  }

  const hasLiveSessionData = openPx > 0 || cLive > 0 || (fbLive > 0 && fbLive !== closePrev);
  const highPx = Math.max(livePx, openPx, Number(cached?.high_today || 0), Number(item.high_today || 0));
  const lowCandidates = [livePx, openPx, Number(cached?.low_today || 0), Number(item.low_today || 0)].filter(v => v > 0);
  const lowPx = lowCandidates.length > 0 ? Math.min(...lowCandidates) : livePx;

  const latchKey = `${mode}_${tk}_${item.tanggal_call || getWIBDateStr()}`;
  const existingLatch = latchedTpslStatus[latchKey] || "";

  let statusLiveTpsl = existingLatch || item.status_live_tpsl || "MENUNGGU SESI";
  if (rawSinyalUpper === "WATCHLIST PAGI" || rawSinyalUpper === "RADAR PRE-OPEN") {
    statusLiveTpsl = "RADAR PRE-OPEN";
  } else if (rawSinyalUpper === "BATAL ORDERBOOK" || rawSinyalUpper === "FILTER OB DITAHAN") {
    statusLiveTpsl = "FILTER OB DITAHAN";
  } else if (hasLiveSessionData || existingLatch) {
    const defaultActive = isMarketOpenWIB() ? "LIVE MARKET" : "SESI AKTIF";
    statusLiveTpsl = deteksiHitTpslKronologis(
      intraSeries,
      tp,
      sl,
      highPx,
      lowPx,
      existingLatch || item.status_live_tpsl || defaultActive
    );
    if (statusLiveTpsl === "UJI RESISTANCE" || statusLiveTpsl === "BATAS RISIKO") {
      latchedTpslStatus[latchKey] = statusLiveTpsl;
      sinkronkanHitKeFirebaseHistory({
        ticker: tk,
        strategi: mode,
        sinyal: item.sinyal,
        tanggal_call: item.tanggal_call || getWIBDateStr(),
        jam_call: item.jam_call || formatWaktuWIB(new Date().toISOString()),
        harga_entry: maxEntry,
        max_beli_pagi: maxEntry,
        target_tp: tp,
        cut_loss: sl,
        harga_exit: livePx,
        hasil: statusLiveTpsl,
        alasan: item.alasan || item.catatan || item.katalis_korporasi || "-"
      });
    }
  }

  const histSeries = (Array.isArray(cached?.riwayat_harga) && cached.riwayat_harga.length >= 2)
    ? cached.riwayat_harga
    : (Array.isArray(item.riwayat_harga) ? item.riwayat_harga : null);

  return {
    ...item,
    strategyType: mode,
    prev_close: closePrev,
    max_beli_pagi: maxEntry,
    area_beli_max: maxEntry,
    area_akumulasi_max: maxEntry,
    target_tp: tp,
    target_tp1: tp,
    target_tp_50: tp,
    cut_loss: sl,
    batas_invalidasi_sl: sl,
    skor_broksum: skorBroksum,
    skor_orderbook: skorOrderbook,
    skor_final: skorFinal,
    orderbook_metrics: obMetrics,
    harga_open: openPx > 0 ? openPx : null,
    harga_live: livePx,
    harga_sekarang: livePx,
    high_today: highPx,
    low_today: lowPx,
    persen_live: persenLive,
    persen_harian: persenLive,
    selisih_gap_persen: selisihGapPersen,
    status_gap: statusGap,
    status_live_tpsl: statusLiveTpsl,
    live_updated_wib: cached?.live_updated_wib || item.live_updated_wib || "",
    intraday_series: intraSeries,
    ...(histSeries ? { riwayat_harga: histSeries } : {})
  };
}

if (typeof window.getMergedLiveScalp !== "function") {
  window.getMergedLiveScalp = function (item) {
    return getMergedLiveSignal(item, "SCALPING");
  };
}

/* ----------------- CORS-SAFE YAHOO FINANCE QUOTE FETCHER ----------------- */

async function fetchYahooJsonViaCorsProxy(targetUrl) {
  const proxies = [
    {
      name: "allorigins_get",
      buildUrl: (u) => `https://api.allorigins.win/get?url=${encodeURIComponent(u)}`,
      unwrap: (data) => (data && typeof data.contents === "string" ? JSON.parse(data.contents) : null)
    },
    {
      name: "codetabs",
      buildUrl: (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
      unwrap: (data) => data
    }
  ];

  const now = Date.now();

  for (const proxy of proxies) {
    if ((proxyCooldownUntil[proxy.name] || 0) > now) continue;

    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5500);
      const res = await fetch(proxy.buildUrl(targetUrl), {
        signal: ctrl.signal,
        cache: "no-store"
      });
      clearTimeout(timer);

      if (!res.ok) {
        proxyCooldownUntil[proxy.name] = Date.now() + 90000;
        continue;
      }

      const rawJson = await res.json();
      const parsed = proxy.unwrap(rawJson);
      if (parsed?.chart?.result?.[0]?.meta) {
        return parsed;
      }

      proxyCooldownUntil[proxy.name] = Date.now() + 60000;
    } catch (_) {
      proxyCooldownUntil[proxy.name] = Date.now() + 90000;
    }
  }

  return null;
}

async function fetchYahooQuoteClient(ticker) {
  const tk = String(ticker || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!tk) return null;

  const targetUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${tk}.JK?interval=5m&range=1d&_=${Math.floor(Date.now() / 15000)}`;
  const json = await fetchYahooJsonViaCorsProxy(targetUrl);
  const result = json?.chart?.result?.[0];
  const meta = result?.meta;
  if (!meta) return null;

  const livePrice = Math.round(Number(meta.regularMarketPrice || 0));
  const prevClose = Math.round(Number(meta.chartPreviousClose || meta.previousClose || 0));
  const openPrice = Math.round(Number(meta.regularMarketOpen || 0));
  const dayHigh = Math.round(Number(meta.regularMarketDayHigh || livePrice));
  const dayLow = Math.round(Number(meta.regularMarketDayLow || livePrice));

  if (livePrice <= 0) return null;

  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quoteBlock = result.indicators?.quote?.[0] || {};
  const closes = Array.isArray(quoteBlock.close) ? quoteBlock.close : [];
  const highs = Array.isArray(quoteBlock.high) ? quoteBlock.high : [];
  const lows = Array.isArray(quoteBlock.low) ? quoteBlock.low : [];

  const intraSeries = [];
  for (let i = 0; i < timestamps.length; i++) {
    const cVal = Math.round(Number(closes[i] || 0));
    if (cVal > 0) {
      const tsSec = Number(timestamps[i]);
      intraSeries.push({
        ts: tsSec,
        time: new Date(tsSec * 1000).toLocaleTimeString("id-ID", {
          timeZone: "Asia/Jakarta",
          hour: "2-digit",
          minute: "2-digit"
        }),
        price: cVal,
        high: Math.round(Number(highs[i] || cVal)),
        low: Math.round(Number(lows[i] || cVal))
      });
    }
  }

  const pct = prevClose > 0
    ? Number((((livePrice - prevClose) / prevClose) * 100).toFixed(2))
    : 0;

  const feedTs = Number(meta.regularMarketTime || Math.floor(Date.now() / 1000));
  const feedClock = new Date(feedTs * 1000).toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit"
  }) + " WIB";

  return {
    ticker: tk,
    harga_live: livePrice,
    prev_close: prevClose,
    harga_open: openPrice > 0 ? openPrice : (intraSeries[0]?.price || 0),
    high_today: dayHigh > 0 ? dayHigh : livePrice,
    low_today: dayLow > 0 ? dayLow : livePrice,
    persen_live: pct,
    intraday_series: intraSeries,
    feed_ts: feedTs,
    feed_clock_wib: feedClock,
    live_updated_wib: feedClock
  };
}

async function sinkronkanLiveMarketClient(force = false) {
  if (!currentUser || !listenersStarted) return;
  if (isClientSyncRunning) return;

  const marketOpen = isMarketOpenWIB();
  const now = Date.now();
  const minInterval = marketOpen ? 15000 : 120000;

  if (!marketOpen && initialClientSyncDone && !force) return;
  if (!force && initialClientSyncDone && now - lastClientSyncMs < minInterval) return;

  const tickerSet = new Set();
  (appState.daftar_sinyal || []).forEach(sig => {
    const tk = String(sig?.ticker || "").toUpperCase();
    const px = Number(sig?.harga_live || sig?.harga_close || 0);
    if (tk) {
      tickerSet.add(tk);
      if (px > 0) rekamTickLokal(tk, px);
    }
  });
  (scalpState.daftar_scalping || []).forEach(sc => {
    const tk = String(sc?.ticker || "").toUpperCase();
    const px = Number(sc?.harga_sekarang || sc?.harga_live || sc?.harga_close || 0);
    if (tk) {
      tickerSet.add(tk);
      if (px > 0) rekamTickLokal(tk, px);
    }
  });
  (investmentState.daftar_investment || []).forEach(inv => {
    const tk = String(inv?.ticker || "").toUpperCase();
    const px = Number(inv?.harga_live || inv?.harga_close || 0);
    if (tk) {
      tickerSet.add(tk);
      if (px > 0) rekamTickLokal(tk, px);
    }
  });

  const tickers = Array.from(tickerSet);
  if (tickers.length === 0) return;

  lastClientSyncMs = now;
  initialClientSyncDone = true;
  isClientSyncRunning = true;

  try {
    const batchSize = 3;
    let updatedAny = false;

    for (let i = 0; i < tickers.length; i += batchSize) {
      const slice = tickers.slice(i, i + batchSize);
      const results = await Promise.all(slice.map(tk => fetchYahooQuoteClient(tk)));
      results.forEach(q => {
        if (q && q.ticker && q.harga_live > 0) {
          clientLiveCache[q.ticker] = q;
          rekamTickLokal(q.ticker, q.harga_live, q.feed_ts);
          updatedAny = true;
        }
      });
      if (i + batchSize < tickers.length) {
        await new Promise(r => setTimeout(r, 150));
      }
    }

    if ((updatedAny || force) && !isUserTouchingRecently()) {
      if (typeof renderKartu === "function") renderKartu(true);
      if (typeof renderScalping === "function") renderScalping(true);
      if (typeof renderInvestment === "function") renderInvestment(true);
      renderHistory();
      perbaruiModalChartLive();
      if (isAdminUser) renderAdminMonitor();
    }
  } finally {
    isClientSyncRunning = false;
  }
}

/* ----------------- KONTAK ADMIN WHATSAPP ----------------- */

function hubungiAdminWA(konteks = "bantuan") {
  const email = currentUser?.email || "-";
  const nama = currentUserDbData?.nama || currentUser?.displayName || "Pengguna";
  const noHp = currentUserDbData?.no_hp || "-";
  let pesan = "";

  if (konteks === "aktivasi") {
    pesan = `Halo Admin STAR GROUP, mohon bantuan aktivasi / pemulihan akses aplikasi *CypherFlow*.\n\nNama: ${nama}\nNo. HP: ${noHp}\nEmail: ${email}`;
  } else if (konteks === "perpanjang") {
    pesan = `Halo Admin STAR GROUP, masa aktif akun *CypherFlow* saya telah berakhir dan saya ingin memperpanjang.\n\nNama: ${nama}\nNo. HP: ${noHp}\nEmail: ${email}`;
  } else {
    pesan = `Halo Admin STAR GROUP, saya pengguna *CypherFlow* (${nama} / ${email}) membutuhkan bantuan.`;
  }

  window.open(`https://wa.me/${ADMIN_WA_NUMBER}?text=${encodeURIComponent(pesan)}`, "_blank", "noopener");
}

/* ----------------- SPARKLINE & MODAL PETA LEVEL TEKNIKAL ----------------- */

function extractSeriesArray(rawSeries) {
  if (!Array.isArray(rawSeries) || rawSeries.length === 0) return [];
  return rawSeries
    .map(v => typeof v === "object" && v !== null ? Number(v.close ?? v.price ?? v.value ?? 0) : Number(v))
    .filter(n => !isNaN(n) && n > 0);
}

function inferStrategyFromKey(uidKey = "", payload = {}) {
  if (payload?.strategyType) return String(payload.strategyType).toUpperCase();
  const keyLower = String(uidKey || "").toLowerCase();
  const badgeUpper = String(payload?.badge || payload?.sinyal || "").toUpperCase();
  if (keyLower.startsWith("inv") || badgeUpper.includes("INVEST") || badgeUpper.includes("CATALYST") || badgeUpper.includes("+50%") || payload?.target_tp_50) {
    return "INVESTMENT";
  }
  if (keyLower.startsWith("scalp") || badgeUpper.includes("SCALP") || badgeUpper.includes("INTRADAY") || payload?.target_tp1) {
    return "SCALPING";
  }
  return "BPJS";
}

function extractTickerFromKey(uidKey = "") {
  const parts = String(uidKey || "").toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  for (const p of parts) {
    if (p.length === 4 && /^[A-Z]{4}$/.test(p) && !["BPJS", "INV", "LIVE", "CARD", "MINI", "FULL", "FLOW"].includes(p)) {
      return p;
    }
  }
  return "";
}

function buatChartSinyalSVG(uidKey, opts = {}) {
  const ticker = String(opts.ticker || extractTickerFromKey(uidKey) || "IDX").toUpperCase();
  const pct = Number(opts.pct || 0);
  const tone = opts.tone || (pct < -0.5 ? "rose" : "gold");
  const isCompact = Boolean(opts.compact);
  const heightClass = isCompact ? "h-[92px] sm:h-[104px]" : "h-[112px] sm:h-[126px]";
  const marketOpen = isMarketOpenWIB();
  const intraVals = extractSeriesArray(opts.intradaySeries);
  const bufVals = extractSeriesArray(liveTickBuffer[ticker]);
  const externalSeries = intraVals.length >= 2
    ? intraVals
    : bufVals.length >= 2
    ? bufVals
    : extractSeriesArray(opts.series);

  const stratType = inferStrategyFromKey(uidKey, opts.signalPayload || opts);

  if (opts.signalPayload) {
    const normalizedPayload = {
      ...opts.signalPayload,
      ticker,
      strategyType: stratType
    };
    chartSignalRegistry[uidKey] = normalizedPayload;
    chartSignalRegistry[`ticker_${ticker}`] = normalizedPayload;
    chartSignalRegistry[`${stratType}_${ticker}`] = normalizedPayload;
  }

  const strokeColor = tone === "rose" ? "#F43F5E" : tone === "emerald" || tone === "mint" ? "#10B981" : "#D4AF6A";
  const stopTop = tone === "rose" ? "rgba(244,63,94,0.34)" : tone === "emerald" || tone === "mint" ? "rgba(16,185,129,0.34)" : "rgba(212,175,106,0.36)";
  const stopBot = "rgba(18,21,26,0.0)";

  const numPts = 28;
  const W = 360;
  const H = 100;
  const padTop = 15;
  const padBot = 13;

  let rawVals = [];

  if (externalSeries.length >= 2) {
    const sliced = externalSeries.slice(-numPts);
    while (sliced.length < numPts) sliced.unshift(sliced[0]);
    rawVals = sliced;
  } else {
    let seed = 0;
    const seedStr = `${ticker}_${opts.price || 100}_${pct}`;
    for (let i = 0; i < seedStr.length; i++) {
      seed = (seed * 31 + seedStr.charCodeAt(i)) % 10007;
    }
    const nextRand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    let cur = pct >= 0 ? 34 : 62;
    const trendStep = pct >= 2 ? 2.4 : pct >= 0 ? 1.6 : -1.5;

    for (let i = 0; i < numPts; i++) {
      const wave = (nextRand() - 0.44) * 18;
      cur = Math.max(12, Math.min(88, cur + trendStep + wave));
      rawVals.push(cur);
    }

    rawVals[numPts - 1] = pct >= 0
      ? Math.max(66, Math.min(86, rawVals[numPts - 2] + 6))
      : Math.max(16, Math.min(38, rawVals[numPts - 2] - 5));
  }

  const minV = Math.min(...rawVals);
  const maxV = Math.max(...rawVals);
  const span = Math.max(1, maxV - minV);

  const coords = rawVals.map((v, idx) => {
    const x = (idx / (numPts - 1)) * W;
    const norm = (v - minV) / span;
    const y = H - padBot - norm * (H - padTop - padBot);
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  let linePath = `M ${coords[0].x} ${coords[0].y}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    linePath += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
  }

  const lastPt = coords[coords.length - 1];
  const areaPath = `${linePath} L ${W} ${H} L 0 ${H} Z`;
  const gradId = `cg_${uidKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const midY = (H * 0.52).toFixed(1);
  const topY = (H * 0.24).toFixed(1);
  const botY = (H * 0.80).toFixed(1);
  const liveTag = marketOpen ? ` • LIVE` : "";

  const overlayBadge = `<span class="absolute top-1.5 right-2 z-10 px-2.5 py-0.5 rounded-full bg-[#1A1E26]/90 border ${marketOpen ? 'text-[#D4AF6A] border-[#D4AF6A]/45' : 'text-slate-300 border-[#2A303C]'} text-[9px] font-mono font-bold group-hover:text-[#D4AF6A] group-hover:border-[#D4AF6A]/50 transition pointer-events-none">
      Peta Level${liveTag} ⤢
    </span>`;

  return `
    <div role="button" tabindex="0" onclick="event.stopPropagation(); bukaModalChartByKey('${escapeHtmlAttr(uidKey)}', '${escapeHtmlAttr(ticker)}')" title="Ketuk untuk melihat Area Pantau, Resistance & Batas Risiko" style="contain:paint;overflow:hidden;" class="sparkline-trigger relative w-full ${heightClass} rounded-xl bg-[#12151A]/85 border border-[#2A303C]/85 hover:border-[#D4AF6A]/45 overflow-hidden px-2 py-1.5 transition group">
      ${overlayBadge}
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:100%;max-width:100%;overflow:hidden;display:block;" class="w-full h-full overflow-hidden block pointer-events-none">
        <defs>
          <linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="${stopTop}" />
            <stop offset="100%" stop-color="${stopBot}" />
          </linearGradient>
        </defs>
        <line x1="0" y1="${topY}" x2="${W}" y2="${topY}" stroke="rgba(209,213,219,0.08)" stroke-width="1" />
        <line x1="0" y1="${midY}" x2="${W}" y2="${midY}" stroke="rgba(209,213,219,0.16)" stroke-width="1" stroke-dasharray="4 4" />
        <line x1="0" y1="${botY}" x2="${W}" y2="${botY}" stroke="rgba(209,213,219,0.08)" stroke-width="1" />
        <path d="${areaPath}" fill="url(#${gradId})" />
        <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${lastPt.x}" cy="${lastPt.y}" r="3.8" fill="${strokeColor}" />
        <circle cx="${lastPt.x}" cy="${lastPt.y}" r="7.5" fill="${strokeColor}" fill-opacity="0.24" />
      </svg>
    </div>`;
}

if (typeof window.buatWatchlistSparklineSVG !== "function") {
  window.buatWatchlistSparklineSVG = function (uidKey, opts = {}) {
    return buatChartSinyalSVG(uidKey, { ...opts, compact: true });
  };
}

function bangunPayloadChartDariState(ticker, stratHint = "") {
  const tk = String(ticker || "").toUpperCase();
  if (!tk) return null;

  const hint = String(stratHint || "").toUpperCase();
  const invItem = (investmentState.daftar_investment || []).find(x => String(x.ticker || "").toUpperCase() === tk);
  const scalpItem = (scalpState.daftar_scalping || []).find(x => String(x.ticker || "").toUpperCase() === tk);
  const bpjsItem = (appState.daftar_sinyal || []).find(x => String(x.ticker || "").toUpperCase() === tk);

  if ((hint === "INVESTMENT" || (!hint && !bpjsItem && !scalpItem)) && invItem) {
    const m = getMergedLiveSignal(invItem, "INVESTMENT");
    return {
      ticker: tk,
      strategyType: "INVESTMENT",
      badge: m.status_kelayakan || "ACCUM & CATALYST",
      sinyal: m.status_kelayakan || "ACCUM & CATALYST",
      close: m.harga_close,
      live: m.harga_live,
      open: m.harga_open,
      pct: m.persen_live,
      entry: m.area_akumulasi_max || m.max_beli_pagi || m.harga_close,
      tp: m.target_tp_50 || m.target_tp,
      sl: m.batas_invalidasi_sl || m.cut_loss,
      reason: m.katalis_korporasi || "Deteksi akumulasi smart money & katalis korporasi.",
      subtitle: `Catalyst & Accum • Zona Akumulasi & Proyeksi Teknikal`,
      intradaySeries: m.intraday_series,
      series: m.riwayat_harga
    };
  }

  if ((hint === "SCALPING" || (!hint && !bpjsItem)) && scalpItem) {
    const sc = getMergedLiveSignal(scalpItem, "SCALPING");
    return {
      ticker: tk,
      strategyType: "SCALPING",
      badge: sc.status_scalp || sc.sinyal || "MOMENTUM FLOW",
      sinyal: sc.status_scalp || sc.sinyal || "MOMENTUM FLOW",
      close: sc.harga_sekarang,
      live: sc.harga_sekarang,
      open: sc.harga_open,
      pct: sc.persen_harian,
      entry: sc.area_beli_max,
      tp: sc.target_tp1,
      sl: sc.cut_loss,
      reason: sc.catatan || "Anomali volume intraday & momentum aliran dana.",
      subtitle: "Intraday Momentum • Area Pantau, Resistance & Batas Risiko",
      intradaySeries: sc.intraday_series,
      series: sc.riwayat_harga
    };
  }

  if (bpjsItem) {
    const m = getMergedLiveSignal(bpjsItem, "BPJS");
    return {
      ticker: tk,
      strategyType: "BPJS",
      badge: m.sinyal || "MORNING FLOW",
      sinyal: m.sinyal || "MORNING FLOW",
      close: m.harga_close,
      live: m.harga_live,
      open: m.harga_open,
      pct: m.persen_live,
      entry: m.max_beli_pagi,
      tp: m.target_tp,
      sl: m.cut_loss,
      skor_broksum: m.skor_broksum,
      skor_orderbook: m.skor_orderbook,
      skor_final: m.skor_final,
      orderbook_metrics: m.orderbook_metrics,
      reason: m.alasan || "Emiten lolos penyaringan Morning Flow & validasi Order Book.",
      subtitle: "Morning Flow • Area Pantau, Resistance & Batas Risiko",
      intradaySeries: m.intraday_series,
      series: m.riwayat_harga
    };
  }

  return null;
}

function bukaModalChartByKey(uidKey, fallbackTicker = "") {
  let payload = chartSignalRegistry[uidKey];
  if (!payload) {
    const tk = String(fallbackTicker || extractTickerFromKey(uidKey)).toUpperCase();
    const stratHint = inferStrategyFromKey(uidKey);
    payload = chartSignalRegistry[`${stratHint}_${tk}`]
      || chartSignalRegistry[`ticker_${tk}`]
      || bangunPayloadChartDariState(tk, stratHint);
  }
  if (payload) {
    bukaModalChart(payload);
  } else {
    showToast("Data chart emiten sedang disinkronkan.", "info");
  }
}

function terapkanBadgeStatusModal(statusTpsl, defaultBadgeText) {
  const badgeEl = document.getElementById("chart-modal-badge");
  if (!badgeEl) return;

  if (statusTpsl === "HIT TP" || statusTpsl === "UJI RESISTANCE" || statusTpsl === "CAPAI TARGET") {
    badgeEl.textContent = "UJI RESISTANCE ✓";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-[#10B981] text-[#12151A] text-[10px] font-mono font-extrabold";
  } else if (statusTpsl === "HIT SL" || statusTpsl === "BATAS RISIKO") {
    badgeEl.textContent = "BATAS RISIKO ✕";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-rose-500 text-white text-[10px] font-mono font-extrabold";
  } else if (statusTpsl === "WATCHLIST PAGI" || statusTpsl === "RADAR PRE-OPEN") {
    badgeEl.textContent = "RADAR PRE-OPEN";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-[#D4AF6A] text-[#12151A] text-[10px] font-mono font-extrabold";
  } else if (statusTpsl === "BATAL ORDERBOOK" || statusTpsl === "FILTER OB DITAHAN") {
    badgeEl.textContent = "FILTER OB DITAHAN";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-slate-700 text-slate-200 text-[10px] font-mono font-extrabold";
  } else {
    badgeEl.textContent = sanitizeRegulatoryTerms(defaultBadgeText || "SCREENED");
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-[#D4AF6A] text-[#12151A] text-[10px] font-mono font-extrabold";
  }
}

function perbaruiModalChartLive() {
  if (!activeTvSeries || !activeModalChartMeta) return;
  const modal = document.getElementById("modal-signal-chart");
  if (!modal || modal.classList.contains("hidden")) return;

  const tk = activeModalChartMeta.ticker;
  const stratMode = activeModalChartMeta.strategyType || "BPJS";
  const cached = clientLiveCache[tk];

  const liveObj = getMergedLiveSignal(
    {
      ticker: tk,
      strategyType: stratMode,
      sinyal: activeModalChartMeta.sinyal,
      harga_close: activeModalChartMeta.close,
      harga_live: activeModalChartMeta.live,
      harga_open: activeModalChartMeta.open,
      persen_naik: activeModalChartMeta.pct,
      max_beli_pagi: activeModalChartMeta.entry,
      target_tp: activeModalChartMeta.tp,
      cut_loss: activeModalChartMeta.sl,
      high_today: activeModalChartMeta.highToday,
      low_today: activeModalChartMeta.lowToday,
      status_live_tpsl: activeModalChartMeta.statusLiveTpsl,
      intraday_series: activeModalChartMeta.intradaySeries
    },
    stratMode
  );

  const liveVal = Math.max(1, Number(liveObj.harga_live || activeModalChartMeta.close || 100));
  const livePct = Number(liveObj.persen_live ?? activeModalChartMeta.pct ?? 0);
  const openPrice = Number(liveObj.harga_open || activeModalChartMeta.open || 0);

  let targetWibTime = activeModalChartMeta.lastTime;
  const intraArr = Array.isArray(liveObj.intraday_series) ? liveObj.intraday_series : [];
  if (intraArr.length > 0) {
    const lastItem = intraArr[intraArr.length - 1];
    if (typeof lastItem === "object" && lastItem !== null && Number(lastItem.ts) > 0) {
      const candidateTime = Number(lastItem.ts) + WIB_OFFSET_SEC;
      if (candidateTime > targetWibTime) targetWibTime = candidateTime;
    }
  } else if (Number(cached?.feed_ts) > 0) {
    const candidateTime = Number(cached.feed_ts) + WIB_OFFSET_SEC;
    if (candidateTime > targetWibTime) targetWibTime = candidateTime;
  }

  const safeTime = Math.max(activeModalChartMeta.lastTime, targetWibTime);
  if (activeModalChartMeta.lastRenderedVal !== liveVal || safeTime > activeModalChartMeta.lastTime) {
    activeModalChartMeta.lastRenderedVal = liveVal;
    activeModalChartMeta.lastTime = safeTime;
    try {
      activeTvSeries.update({ time: safeTime, value: liveVal });
    } catch (_) {}
  }

  const statusAktual = deteksiHitTpslKronologis(
    intraArr,
    activeModalChartMeta.tp,
    activeModalChartMeta.sl,
    Math.max(liveVal, Number(liveObj.high_today || 0)),
    Math.min(liveVal, Number(liveObj.low_today || liveVal)),
    liveObj.status_live_tpsl
  );
  activeModalChartMeta.statusLiveTpsl = statusAktual;
  terapkanBadgeStatusModal(statusAktual, activeModalChartMeta.baseBadge);

  const subEl = document.getElementById("chart-modal-subtitle");
  if (subEl) {
    const pctText = formatPersenDinamis(livePct);
    const pctColor = livePct >= 0 ? "text-[#10B981]" : "text-rose-400";
    const openInfo = openPrice > 0 ? ` • Open: ${formatIdr(openPrice)}` : "";
    const feedInfo = cached?.feed_clock_wib ? ` • Feed ${cached.feed_clock_wib}` : "";
    const prefixLabel = isMarketOpenWIB() ? "LIVE" : "LAST";
    subEl.innerHTML = `${prefixLabel} <strong class="text-white">${formatIdr(liveVal)}</strong> <span class="${pctColor} font-bold">(${pctText})</span>${openInfo}${feedInfo} • ${escapeHtmlAttr(activeModalChartMeta.baseSubtitle)}`;
  }
}

function bukaModalChart(sinyal) {
  if (!sinyal) return;
  const ticker = String(sinyal.ticker || "IDX").replace("IDX:", "").toUpperCase();
  const badgeUpper = String(sinyal.badge || sinyal.sinyal || "").toUpperCase();
  const modeStrat = String(
    sinyal.strategyType ||
    (badgeUpper.includes("INVEST") || badgeUpper.includes("CATALYST") || badgeUpper.includes("+50%") || sinyal.target_tp_50 ? "INVESTMENT"
      : badgeUpper.includes("SCALP") || badgeUpper.includes("INTRADAY") || sinyal.target_tp1 ? "SCALPING"
      : "BPJS")
  ).toUpperCase();

  const cal = kalibrasiLevelTpsl(
    sinyal.entry || sinyal.area_akumulasi_max || sinyal.area_beli_max || sinyal.close || 100,
    sinyal.tp || sinyal.target_tp_50 || sinyal.target_tp1,
    sinyal.sl || sinyal.batas_invalidasi_sl,
    modeStrat
  );

  const merged = getMergedLiveSignal(
    {
      ticker,
      strategyType: modeStrat,
      sinyal: sinyal.sinyal || sinyal.badge,
      harga_close: sinyal.close,
      harga_live: sinyal.live,
      harga_open: sinyal.open,
      persen_naik: sinyal.pct,
      max_beli_pagi: cal.entry,
      target_tp: cal.tp,
      cut_loss: cal.sl,
      skor_broksum: sinyal.skor_broksum,
      skor_orderbook: sinyal.skor_orderbook,
      skor_final: sinyal.skor_final,
      orderbook_metrics: sinyal.orderbook_metrics,
      status_live_tpsl: sinyal.status_live_tpsl,
      intraday_series: sinyal.intradaySeries,
      riwayat_harga: sinyal.series
    },
    modeStrat
  );

  const entry = cal.entry;
  const tp = cal.tp;
  const sl = cal.sl;
  const closePrice = Number(merged.harga_live || sinyal.close || entry);
  const openPrice = Number(merged.harga_open || sinyal.open || 0);
  const livePct = Number(merged.persen_live ?? sinyal.pct ?? 0);
  const badgeText = sanitizeRegulatoryTerms(sinyal.badge || "SCREENED");
  const baseSubtitle = sinyal.subtitle || "Peta Area Pantau, Resistance Terdekat & Batas Risiko";

  setElText("chart-modal-ticker", `IDX:${ticker}`);
  terapkanBadgeStatusModal(merged.status_live_tpsl, badgeText);

  const pctText = formatPersenDinamis(livePct);
  const pctColor = livePct >= 0 ? "text-[#10B981]" : "text-rose-400";
  const cached = clientLiveCache[ticker];
  const feedInfo = cached?.feed_clock_wib ? ` • Feed ${cached.feed_clock_wib}` : "";
  setElHtml(
    "chart-modal-subtitle",
    `${isMarketOpenWIB() ? "LIVE" : "LAST"} <strong class="text-white">${formatIdr(closePrice)}</strong> <span class="${pctColor} font-bold">(${pctText})</span>${openPrice > 0 ? ` • Open: ${formatIdr(openPrice)}` : ""}${feedInfo} • ${escapeHtmlAttr(baseSubtitle)}`
  );

  setElText("chart-modal-tp", formatIdr(tp));
  setElText("chart-modal-entry", formatIdr(entry));
  setElText("chart-modal-sl", formatIdr(sl));

  const obSummaryText = merged.orderbook_metrics?.ringkasan_ob
    ? ` | Order Book (${merged.skor_orderbook}/100): ${merged.orderbook_metrics.ringkasan_ob}`
    : "";
  setElText(
    "chart-modal-reason",
    sanitizeRegulatoryTerms((sinyal.reason || "Level teknikal terukur berdasarkan analisis aliran dana & volatilitas (ATR).") + obSummaryText)
  );

  const tvLinkEl = document.getElementById("chart-modal-tv-link");
  if (tvLinkEl) tvLinkEl.href = `https://www.tradingview.com/chart/?symbol=IDX:${ticker}`;

  const copyBtnEl = document.getElementById("chart-modal-copy-btn");
  if (copyBtnEl) {
    copyBtnEl.onclick = () => {
      const obNote = merged.skor_orderbook > 0 ? ` | OB ${merged.skor_orderbook}/100` : "";
      const teks = `IDX:${ticker} [${badgeText}${obNote}] | Area Pantau: ${formatIdr(entry)} | Resistance: ${formatIdr(tp)} | Batas Risiko: ${formatIdr(sl)}`;
      navigator.clipboard.writeText(teks);
      showToast(`Parameter screener ${ticker} disalin!`, "ok");
    };
  }

  const modal = document.getElementById("modal-signal-chart");
  if (modal) modal.classList.remove("hidden");

  const container = document.getElementById("tv-lightweight-container");
  if (!container) return;

  container.innerHTML = "";
  if (activeTvResizeObserver) {
    try { activeTvResizeObserver.disconnect(); } catch (_) {}
    activeTvResizeObserver = null;
  }
  if (activeTvChart) {
    try { activeTvChart.remove(); } catch (_) {}
    activeTvChart = null;
    activeTvSeries = null;
  }

  const nowWibSec = Math.floor(Date.now() / 1000) + WIB_OFFSET_SEC;
  const intraRaw = Array.isArray(merged.intraday_series) ? merged.intraday_series : [];
  const hasObjectTimestamps = intraRaw.length >= 2 && typeof intraRaw[0] === "object" && Number(intraRaw[0]?.ts) > 0;

  let points = [];

  if (hasObjectTimestamps) {
    const sliced = intraRaw.slice(-120);
    let prevT = 0;
    for (const bar of sliced) {
      let t = Number(bar.ts) + WIB_OFFSET_SEC;
      if (t <= prevT) t = prevT + 60;
      prevT = t;
      points.push({
        time: t,
        value: Math.max(1, Math.round(Number(bar.price || bar.close || closePrice)))
      });
    }
    if (points.length > 0) points[points.length - 1].value = Math.max(1, Math.round(closePrice));
  } else {
    const externalSeries = intraRaw.length >= 2
      ? extractSeriesArray(intraRaw)
      : extractSeriesArray(merged.riwayat_harga || sinyal.series);

    if (externalSeries.length >= 2) {
      const sliced = externalSeries.slice(-40);
      points = sliced.map((val, i) => ({
        time: nowWibSec - (sliced.length - 1 - i) * 60,
        value: Math.max(1, Math.round(val))
      }));
      points[points.length - 1].value = Math.max(1, Math.round(closePrice));
    } else {
      let seed = 0;
      for (let i = 0; i < ticker.length; i++) seed = (seed * 31 + ticker.charCodeAt(i)) % 9973;
      const rangeStep = Math.max(1, Math.abs(entry - sl) * 0.35);
      let p = sl + (closePrice - sl) * 0.45;

      for (let i = 24; i >= 1; i--) {
        seed = (seed * 16807) % 2147483647;
        const noise = (((seed - 1) / 2147483646) - 0.46) * rangeStep;
        p = p + (closePrice - p) * 0.16 + noise;
        points.push({
          time: nowWibSec - i * 60,
          value: Math.max(1, Math.round(p))
        });
      }
      points.push({ time: nowWibSec, value: Math.max(1, Math.round(closePrice)) });
    }
  }

  if (window.LightweightCharts) {
    const initWidth = Math.max(280, container.clientWidth || (window.innerWidth - 48) || 560);
    const initHeight = Math.max(310, container.clientHeight || 340);

    const chart = LightweightCharts.createChart(container, {
      width: initWidth,
      height: initHeight,
      layout: { background: { color: "#12151A" }, textColor: "#D1D5DB" },
      grid: { vertLines: { color: "#1E232D" }, horzLines: { color: "#1E232D" } },
      rightPriceScale: { borderColor: "#2A303C" },
      timeScale: { borderColor: "#2A303C", timeVisible: true, secondsVisible: false }
    });
    activeTvChart = chart;

    if (typeof ResizeObserver !== "undefined") {
      activeTvResizeObserver = new ResizeObserver((entries) => {
        if (!activeTvChart || !entries[0]) return;
        const { width, height } = entries[0].contentRect;
        if (width > 0 && height > 0) {
          try { activeTvChart.applyOptions({ width: Math.floor(width), height: Math.floor(height) }); } catch (_) {}
        }
      });
      activeTvResizeObserver.observe(container);
    }

    const areaOptions = {
      lineColor: "#D4AF6A",
      topColor: "rgba(212, 175, 106, 0.28)",
      bottomColor: "rgba(212, 175, 106, 0.0)",
      lineWidth: 2
    };

    const areaSeries = typeof chart.addAreaSeries === "function"
      ? chart.addAreaSeries(areaOptions)
      : chart.addSeries(LightweightCharts.AreaSeries, areaOptions);
    activeTvSeries = areaSeries;

    areaSeries.setData(points);

    activeModalChartMeta = {
      ticker,
      strategyType: modeStrat,
      sinyal: sinyal.sinyal || sinyal.badge,
      close: Number(sinyal.close || closePrice),
      live: closePrice,
      open: openPrice,
      pct: livePct,
      entry,
      tp,
      sl,
      highToday: Number(merged.high_today || closePrice),
      lowToday: Number(merged.low_today || closePrice),
      statusLiveTpsl: merged.status_live_tpsl,
      intradaySeries: intraRaw,
      baseBadge: badgeText,
      baseSubtitle,
      lastTime: points[points.length - 1]?.time || nowWibSec,
      lastRenderedVal: Math.max(1, Math.round(closePrice))
    };

    areaSeries.createPriceLine({
      price: tp,
      color: "#D4AF6A",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: `RES (${formatAngkaLokal(tp)})`
    });

    areaSeries.createPriceLine({
      price: entry,
      color: "#D1D5DB",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Solid,
      axisLabelVisible: true,
      title: `PANTAU (${formatAngkaLokal(entry)})`
    });

    if (openPrice > 0) {
      areaSeries.createPriceLine({
        price: openPrice,
        color: "#94A3B8",
        lineWidth: 1,
        lineStyle: LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true,
        title: `OPEN (${formatAngkaLokal(openPrice)})`
      });
    }

    areaSeries.createPriceLine({
      price: sl,
      color: "#F43F5E",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: `RISIKO (${formatAngkaLokal(sl)})`
    });

    chart.timeScale().fitContent();

    const resizeChartCanvas = () => {
      if (!activeTvChart) return;
      const w = container.clientWidth;
      const h = container.clientHeight || 340;
      if (w > 0) {
        try {
          activeTvChart.applyOptions({ width: Math.floor(w), height: Math.floor(h) });
          activeTvChart.timeScale().fitContent();
        } catch (_) {}
      }
    };
    requestAnimationFrame(resizeChartCanvas);
    setTimeout(resizeChartCanvas, 120);
  }

  if (modalLivePollTimer) {
    clearInterval(modalLivePollTimer);
    modalLivePollTimer = null;
  }

  const syncModalFromFirebaseState = () => {
    if (!activeModalChartMeta || document.getElementById("modal-signal-chart")?.classList.contains("hidden")) return;
    const rawBpjs = (appState.daftar_sinyal || []).find(x => String(x.ticker || "").toUpperCase() === ticker);
    const rawScalp = (scalpState.daftar_scalping || []).find(x => String(x.ticker || "").toUpperCase() === ticker);
    const rawInv = (investmentState.daftar_investment || []).find(x => String(x.ticker || "").toUpperCase() === ticker);

    if (modeStrat === "INVESTMENT" && rawInv) {
      const m = getMergedLiveSignal(rawInv, "INVESTMENT");
      activeModalChartMeta.live = m.harga_live;
      activeModalChartMeta.open = m.harga_open || activeModalChartMeta.open;
      activeModalChartMeta.pct = m.persen_live;
      activeModalChartMeta.highToday = m.high_today;
      activeModalChartMeta.lowToday = m.low_today;
      activeModalChartMeta.statusLiveTpsl = m.status_live_tpsl;
      activeModalChartMeta.intradaySeries = m.intraday_series;
    } else if (modeStrat === "SCALPING" && rawScalp) {
      const m = getMergedLiveSignal(rawScalp, "SCALPING");
      activeModalChartMeta.live = m.harga_sekarang;
      activeModalChartMeta.open = m.harga_open || activeModalChartMeta.open;
      activeModalChartMeta.pct = m.persen_harian;
      activeModalChartMeta.highToday = m.high_today;
      activeModalChartMeta.lowToday = m.low_today;
      activeModalChartMeta.statusLiveTpsl = m.status_live_tpsl;
      activeModalChartMeta.intradaySeries = m.intraday_series;
    } else if (rawBpjs) {
      const m = getMergedLiveSignal(rawBpjs, "BPJS");
      activeModalChartMeta.sinyal = m.sinyal;
      activeModalChartMeta.live = m.harga_live;
      activeModalChartMeta.open = m.harga_open || activeModalChartMeta.open;
      activeModalChartMeta.pct = m.persen_live;
      activeModalChartMeta.highToday = m.high_today;
      activeModalChartMeta.lowToday = m.low_today;
      activeModalChartMeta.statusLiveTpsl = m.status_live_tpsl;
      activeModalChartMeta.intradaySeries = m.intraday_series;
    }
    perbaruiModalChartLive();
  };

  modalLivePollTimer = setInterval(syncModalFromFirebaseState, 5000);
}

function tutupModalChart() {
  if (modalLivePollTimer) {
    clearInterval(modalLivePollTimer);
    modalLivePollTimer = null;
  }
  if (activeTvResizeObserver) {
    try { activeTvResizeObserver.disconnect(); } catch (_) {}
    activeTvResizeObserver = null;
  }
  if (activeTvChart) {
    try { activeTvChart.remove(); } catch (_) {}
    activeTvChart = null;
    activeTvSeries = null;
  }
  activeModalChartMeta = null;
  const modal = document.getElementById("modal-signal-chart");
  if (modal) modal.classList.add("hidden");
}

/* ----------------- INTERAKSI UI, FILTER & NAVIGASI TAB ----------------- */

function toggleDetailEmiten(rowKey) {
  if (!rowKey) return;
  if (expandedCards.has(rowKey)) expandedCards.delete(rowKey);
  else expandedCards.add(rowKey);
  if (typeof renderKartu === "function") renderKartu(true);
  if (typeof renderScalping === "function") renderScalping(true);
  if (typeof renderInvestment === "function") renderInvestment(true);
}

function setFilterHarga(val, skipInputSync = false) {
  maxHargaFilter = Math.max(0, Number(val || 0));

  const activeClasses = ["bg-[#D4AF6A]", "text-[#12151A]", "font-extrabold", "border-[#D4AF6A]"];
  const inactiveClasses = ["bg-[#222732]", "hover:bg-[#2A303C]", "text-slate-200", "font-semibold", "border-[#2A303C]"];

  document.querySelectorAll("[data-price-btn]").forEach(btn => {
    const btnVal = Number(btn.getAttribute("data-price-btn") || 0);
    if (btnVal === maxHargaFilter) {
      btn.classList.remove(...inactiveClasses, "bg-[#1A1E26]", "bg-[#12151A]", "text-[#D1D5DB]");
      btn.classList.add(...activeClasses);
    } else {
      btn.classList.remove(...activeClasses, "bg-[#1A1E26]", "bg-[#12151A]", "text-[#D1D5DB]");
      btn.classList.add(...inactiveClasses);
    }
  });

  if (!skipInputSync) {
    ["input-max-harga-bpjs", "input-max-harga-scalp", "input-max-harga-inv"].forEach(inpId => {
      const inp = document.getElementById(inpId);
      if (inp) inp.value = maxHargaFilter > 0 ? String(maxHargaFilter) : "";
    });
  }

  const labelText = maxHargaFilter > 0 ? `Filter: ≤ ${formatIdr(maxHargaFilter)}` : "Filter: Semua Harga";
  setElText("label-aktif-harga-bpjs", labelText);
  setElText("label-aktif-harga-scalp", labelText);

  if (typeof renderKartu === "function") renderKartu();
  if (typeof renderScalping === "function") renderScalping();
  if (typeof renderInvestment === "function") renderInvestment();
}
window.setFilterMaxHarga = setFilterHarga;
window.setFilterHarga = setFilterHarga;

function onInputMaxHarga(val) {
  const num = Math.max(0, Number(val || 0));
  ["input-max-harga-bpjs", "input-max-harga-scalp", "input-max-harga-inv"].forEach(inpId => {
    const inp = document.getElementById(inpId);
    if (inp && document.activeElement !== inp) {
      inp.value = num > 0 ? String(num) : "";
    }
  });
  setFilterHarga(num, true);
}
window.onInputMaxHarga = onInputMaxHarga;

function gantiMenu(menu) {
  const normalized = menu === "morning" ? "sinyal"
    : menu === "bpjs" ? "sinyal"
    : menu === "intraday" ? "scalping"
    : menu === "catalyst" ? "investment"
    : menu;

  const sections = ["sinyal", "scalping", "investment", "history", "berita", "funnel", "admin"];
  sections.forEach(sec => {
    const el = document.getElementById(`view-${sec}`);
    if (el) {
      if (sec === normalized) el.classList.remove("hidden");
      else el.classList.add("hidden");
    }
  });

  document.querySelectorAll(".nav-tab").forEach(btn => {
    if (btn.id === `nav-${normalized}`) {
      btn.classList.add("border-[#D4AF6A]", "text-[#D4AF6A]", "font-bold");
      btn.classList.remove("border-transparent", "text-slate-400");
    } else {
      btn.classList.remove("border-[#D4AF6A]", "text-[#D4AF6A]", "font-bold");
      btn.classList.add("border-transparent", "text-slate-400");
    }
  });

  document.querySelectorAll(".bnav-item").forEach(btn => {
    const isMatch = btn.id === `bnav-${normalized}`;
    if (isMatch) {
      btn.classList.add("text-[#D4AF6A]", "bnav-active");
      btn.classList.remove("text-slate-400");
    } else {
      btn.classList.remove("text-[#D4AF6A]", "bnav-active");
      btn.classList.add("text-slate-400");
    }
  });

  if (normalized === "admin" && isAdminUser) {
    renderAdminMonitor();
  }
}
window.gantiMenu = gantiMenu;

function bukaModalInstall() {
  document.getElementById("modal-install-pwa")?.classList.remove("hidden");
}
function tutupModalInstall() {
  document.getElementById("modal-install-pwa")?.classList.add("hidden");
}
function bukaModalSettings() {
  if (isAdminUser) renderAdminMonitor();
  document.getElementById("modal-settings")?.classList.remove("hidden");
}
function tutupModalSettings() {
  document.getElementById("modal-settings")?.classList.add("hidden");
}

/* ----------------- MODAL KRITIK & SARAN (UNTUK SEMUA PENGGUNA) ----------------- */

function bukaModalKritikSaran() {
  const modal = document.getElementById("modal-kritik-saran");
  if (!modal) return;

  const senderName = currentUserDbData?.nama || currentUser?.displayName || (currentUser?.email ? currentUser.email.split("@")[0] : "Pengguna CypherFlow");
  const senderEmail = currentUser?.email || "-";
  const senderHp = currentUserDbData?.no_hp || "";
  const contactText = senderHp ? `${senderEmail} • ${senderHp}` : senderEmail;

  setElText("fb-sender-name", senderName);
  setElText("fb-sender-contact", contactText);

  const pesanEl = document.getElementById("feedback-pesan");
  if (pesanEl) pesanEl.value = "";

  modal.classList.remove("hidden");
  setTimeout(() => pesanEl?.focus(), 60);
}
window.bukaModalKritikSaran = bukaModalKritikSaran;

function tutupModalKritikSaran() {
  document.getElementById("modal-kritik-saran")?.classList.add("hidden");
}
window.tutupModalKritikSaran = tutupModalKritikSaran;

async function kirimKritikSaran() {
  const katEl = document.getElementById("feedback-kategori");
  const pesanEl = document.getElementById("feedback-pesan");
  const btnEl = document.getElementById("btn-submit-feedback");

  const kategori = String(katEl?.value || "Saran Fitur").trim();
  const pesan = String(pesanEl?.value || "").trim();

  if (pesan.length < 5) {
    showToast("Tulis kritik atau saran minimal 5 karakter.", "err");
    pesanEl?.focus();
    return;
  }

  const origText = btnEl ? btnEl.textContent : "Kirim ke Admin";
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "Mengirim...";
  }

  const senderName = currentUserDbData?.nama || currentUser?.displayName || (currentUser?.email ? currentUser.email.split("@")[0] : "Pengguna");
  const payload = {
    uid: currentUser?.uid || "anonymous",
    nama: senderName,
    email: currentUser?.email || "-",
    no_hp: currentUserDbData?.no_hp || "-",
    kategori,
    pesan,
    status: "BARU",
    waktu_wib: formatTanggalJamWIB(Date.now()),
    timestamp: Date.now()
  };

  try {
    if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
    await firebase.database().ref("kritik_saran").push(payload);
    if (pesanEl) pesanEl.value = "";
    tutupModalKritikSaran();
    showToast("Terima kasih! Kritik & saran berhasil dikirim ke Admin.", "ok");
  } catch (err) {
    console.warn("Gagal menyimpan kritik & saran ke RTDB:", err);
    const localKey = `local_${Date.now()}`;
    allFeedbackRaw[localKey] = payload;
    if (isAdminUser) renderAdminFeedback();
    tutupModalKritikSaran();
    showToast("Masukan Anda telah dicatat. Terima kasih!", "ok");
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  }
}
window.kirimKritikSaran = kirimKritikSaran;

/* ----------------- PROFIL PENGGUNA ----------------- */

let __cfActiveUser = null;
let __cfActiveExpMs = 0;

function perbaruiTampilanProfilUI(user, expMs = 0, dbProfile = null) {
  const activeUser = user || __cfActiveUser;
  const activeExp = Number(expMs || __cfActiveExpMs || 0);
  const profileObj = dbProfile || currentUserDbData || {};
  const email = String(activeUser?.email || profileObj?.email || "-").trim();
  const displayName = String(
    profileObj?.nama || activeUser?.displayName || (isAdminUser ? "Admin STAR GROUP" : email.split("@")[0] || "Pengguna CypherFlow")
  ).trim();
  const firstWord = displayName.split(/\s+/)[0] || "Profil";
  const initialChar = (displayName[0] || "U").toUpperCase();
  const noHp = String(profileObj?.no_hp || "").trim();

  setElText("navbar-profile-name", firstWord);
  setElText("navbar-avatar-dot", initialChar);
  setElText("profile-avatar-initial", initialChar);
  setElText("profile-modal-nama", displayName);
  setElText("profile-modal-email", noHp ? `${email} (${noHp})` : (email || "-"));
  setElText("logged-user-label", noHp ? `${email} • ${noHp}` : (email || "-"));

  const rolePill = document.getElementById("profile-modal-role");
  if (rolePill) {
    rolePill.textContent = isAdminUser ? "OWNER STUDIO" : "MEMBER";
  }

  const statusText = isAdminUser
    ? "ADMIN UNLIMITED"
    : activeExp > 0
    ? `Aktif s/d ${formatTanggalJamWIB(activeExp)}`
    : "AKSES AKTIF";
  setElText("profile-modal-status", statusText);
}

function bukaModalProfil() {
  perbaruiTampilanProfilUI(__cfActiveUser, __cfActiveExpMs, currentUserDbData);
  document.getElementById("modal-user-profile")?.classList.remove("hidden");
}
function tutupModalProfil() {
  document.getElementById("modal-user-profile")?.classList.add("hidden");
}
window.bukaModalProfil = bukaModalProfil;
window.tutupModalProfil = tutupModalProfil;

function salinSemuaValid() {
  const list = (appState.daftar_sinyal || []).map(x => getMergedLiveSignal(x, "BPJS"));
  if (list.length === 0) {
    showToast("Belum ada data emiten aktif untuk disalin.", "info");
    return;
  }
  const teks = list.map(m =>
    `IDX:${m.ticker} [${sanitizeRegulatoryTerms(m.sinyal || "FLOW")}] | Area Pantau: ${formatIdr(m.max_beli_pagi)} | Resistance: ${formatIdr(m.target_tp)} | Batas Risiko: ${formatIdr(m.cut_loss)}`
  ).join("\n");
  navigator.clipboard.writeText(`CypherFlow — STAR GROUP\n${teks}`);
  showToast("Ringkasan data screener berhasil disalin!", "ok");
}

/* ----------------- BERITA MAKRO, QUOTA & PERFORMANCE LOG ----------------- */

function perbaruiTampilanBeritaDanMakro() {
  const stripEl = document.getElementById("macro-strip");
  const quotes = Array.isArray(newsState.macro_quotes) ? newsState.macro_quotes : [];
  if (stripEl && quotes.length > 0) {
    stripEl.innerHTML = quotes.map(q => {
      const chg = Number(q.change_pct || 0);
      const cls = chg > 0 ? "text-[#10B981]" : chg < 0 ? "text-[#F43F5E]" : "text-slate-400";
      return `
        <div class="shrink-0 min-w-[140px] bg-[#1A1E26] border border-[#2A303C] rounded-xl px-3 py-2">
          <span class="text-[10px] font-mono text-slate-400 block truncate">${escapeHtmlAttr(q.name || "-")}</span>
          <div class="flex items-baseline justify-between gap-2 mt-0.5 font-mono">
            <strong class="text-xs sm:text-sm text-white">${formatMacroPrice(q.name, q.price)}</strong>
            <span class="text-[10px] font-bold ${cls}">${formatPersenDinamis(chg)}</span>
          </div>
        </div>`;
    }).join("");
  }

  const rScore = Number(newsState.risk_score || 3);
  const regime = newsState.regime || "NORMAL";
  setElText("badge-risk", `Risk ${rScore}/10`);
  setElText("sidebar-risk-badge", regime);
  setElText("news-regime-badge", `${regime} • Risk ${rScore}/10`);
  setElText("inv-regime-badge", regime);
  setElText("sidebar-macro-headline", newsState.headline_utama || "Kondisi makro terpantau stabil.");
  setElText("news-headline-utama", newsState.headline_utama || "Kondisi makro terpantau stabil.");
  setElText("news-ringkasan-makro", newsState.ringkasan_makro || "-");

  const newsContainer = document.getElementById("container-berita");
  if (newsContainer) {
    const items = Array.isArray(newsState.berita_valid) && newsState.berita_valid.length > 0
      ? newsState.berita_valid
      : clientFetchedNews;
    if (items.length === 0) {
      newsContainer.innerHTML = `<p class="text-xs text-slate-400 py-4 text-center col-span-2">Belum ada ringkasan berita pasar terbaru.</p>`;
    } else {
      newsContainer.innerHTML = items.map(n => {
        const thumb = n.gambar || n.image || (typeof window.buildCfNewsFallbackImg === "function" ? window.buildCfNewsFallbackImg(n.judul || "IDX NEWS", n.sumber || "MARKET") : "");
        return `
        <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-4 flex flex-col justify-between gap-3">
          <div class="space-y-2.5">
            ${thumb ? `<img src="${escapeHtmlAttr(thumb)}" alt="${escapeHtmlAttr(n.judul || "Berita Pasar")}" class="cf-news-thumb" loading="lazy" />` : ""}
            <div>
              <div class="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400 mb-1">
                <span class="text-[#D4AF6A] font-bold">${escapeHtmlAttr(n.sumber || "Market Feed")}</span>
                <span>${escapeHtmlAttr(n.waktu || "")}</span>
              </div>
              <h4 class="text-xs sm:text-sm font-bold text-white leading-snug">${escapeHtmlAttr(n.judul || "-")}</h4>
              <p class="text-[11px] text-slate-400 mt-1 line-clamp-2">${escapeHtmlAttr(n.desc || n.ringkasan || "")}</p>
            </div>
          </div>
          ${n.link ? `<a href="${escapeHtmlAttr(n.link)}" target="_blank" rel="noopener" class="text-[11px] font-mono text-[#D4AF6A] hover:underline self-start">Baca Sumber ↗</a>` : ""}
        </div>`;
      }).join("");
    }
  }
}

function perbaruiTampilanQuotaMeta() {
  const used = Number(metaState.ia_used_today || 0);
  const limit = Number(metaState.ia_limit_daily || 5);
  const sisa = Math.max(0, limit - used);
  setElText("meta-ia-quota", `Tersisa ${sisa} / ${limit}`);
  setElText("sidebar-ia-quota", `${sisa} / ${limit}`);
  setElText("meta-groq-calls", `${metaState.groq_calls_today || 0} panggilan`);
  setElText("sidebar-groq-calls", `${metaState.groq_calls_today || 0} hari ini`);
  setElText("meta-sync-info", `Update data terakhir: ${formatTanggalJamWIB(metaState.last_signal_sync)}`);
}

function ekstrakSemuaRecordHistory() {
  if (!historyRawData || typeof historyRawData !== "object") return [];
  const rows = [];

  Object.entries(historyRawData).forEach(([key, val]) => {
    if (!val || typeof val !== "object") return;
    if (Array.isArray(val.daftar_sinyal)) {
      val.daftar_sinyal.forEach(item => {
        if (!item || !item.ticker) return;
        const m = getMergedLiveSignal(item, "BPJS");
        const st = String(m.status_live_tpsl || item.hasil || "").toUpperCase();
        const hasilLabel = (st.includes("TP") || st.includes("RESISTANCE") || st.includes("TARGET"))
          ? "UJI RESISTANCE"
          : (st.includes("SL") || st.includes("RISIKO"))
          ? "BATAS RISIKO"
          : "AKTIF TERPANTAU";
        rows.push({
          ticker: String(item.ticker).toUpperCase(),
          strategiCode: "BPJS",
          strategi: "MORNING FLOW",
          tanggal_call: item.tanggal_call || val.tanggal_bursa || key,
          harga_entry: Number(m.max_beli_pagi || item.harga_close || 0),
          target_tp: Number(m.target_tp || 0),
          cut_loss: Number(m.cut_loss || 0),
          harga_exit: Number(m.harga_live || item.harga_close || 0),
          hasil: hasilLabel
        });
      });
    } else if (val.ticker) {
      const st = String(val.hasil || val.status_live_tpsl || "").toUpperCase();
      const hasilLabel = (st.includes("TP") || st.includes("RESISTANCE") || st.includes("TARGET"))
        ? "UJI RESISTANCE"
        : (st.includes("SL") || st.includes("RISIKO"))
        ? "BATAS RISIKO"
        : "AKTIF TERPANTAU";
      const stratRaw = String(val.strategi || "BPJS").toUpperCase();
      const stratLabel = stratRaw === "BPJS" ? "MORNING FLOW"
        : stratRaw === "SCALPING" ? "INTRADAY"
        : stratRaw === "INVESTMENT" ? "CATALYST"
        : stratRaw;
      rows.push({
        ticker: String(val.ticker).toUpperCase(),
        strategiCode: stratRaw,
        strategi: stratLabel,
        tanggal_call: val.tanggal_call || "-",
        harga_entry: Number(val.max_beli_pagi || val.harga_entry || 0),
        target_tp: Number(val.target_tp || 0),
        cut_loss: Number(val.cut_loss || 0),
        harga_exit: Number(val.harga_exit || 0),
        hasil: hasilLabel
      });
    }
  });

  return rows.sort((a, b) => String(b.tanggal_call).localeCompare(String(a.tanggal_call)));
}

function getStatistikWinrateEmiten(ticker) {
  const tk = String(ticker || "").toUpperCase();
  const all = ekstrakSemuaRecordHistory().filter(r => r.ticker === tk && (r.hasil === "UJI RESISTANCE" || r.hasil === "BATAS RISIKO"));
  if (all.length === 0) return { hasHistory: false, winrate: 0, tp: 0, total: 0 };
  const tpCount = all.filter(r => r.hasil === "UJI RESISTANCE").length;
  return {
    hasHistory: true,
    winrate: Math.round((tpCount / all.length) * 100),
    tp: tpCount,
    total: all.length
  };
}

function renderHistory() {
  const container = document.getElementById("container-history");
  const all = ekstrakSemuaRecordHistory();
  const tpCount = all.filter(r => r.hasil === "UJI RESISTANCE").length;
  const slCount = all.filter(r => r.hasil === "BATAS RISIKO").length;

  setElText("hist-total", String(all.length));
  setElText("hist-tp", String(tpCount));
  setElText("hist-sl", String(slCount));
  setElText("badge-history", String(all.length));

  if (!container) return;

  const qSearch = String(document.getElementById("search-history")?.value || "").trim().toUpperCase();
  const fKat = String(document.getElementById("filter-history-kategori")?.value || "ALL").toUpperCase();
  const fStat = String(document.getElementById("filter-history-status")?.value || "ALL").toUpperCase();

  const filtered = all.filter(r => {
    if (qSearch && !r.ticker.includes(qSearch) && !String(r.tanggal_call).toUpperCase().includes(qSearch)) return false;
    if (fKat !== "ALL" && r.strategiCode !== fKat) return false;
    if (fStat === "TP" && r.hasil !== "UJI RESISTANCE") return false;
    if (fStat === "SL" && r.hasil !== "BATAS RISIKO") return false;
    if (fStat === "ACTIVE" && r.hasil !== "AKTIF TERPANTAU") return false;
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-6 text-center text-xs text-slate-400">Belum ada catatan performa filter sesuai kriteria.</div>`;
    return;
  }

  container.innerHTML = filtered.slice(0, 60).map(r => {
    const badgeCls = r.hasil === "UJI RESISTANCE"
      ? "bg-emerald-950/70 text-[#10B981] border-emerald-500/40"
      : r.hasil === "BATAS RISIKO"
      ? "bg-rose-500/15 text-[#F43F5E] border-rose-500/40"
      : "bg-[#242016] text-[#D4AF6A] border-[#D4AF6A]/40";
    return `
      <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div class="space-y-1">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-mono font-extrabold text-sm text-white">${escapeHtmlAttr(r.ticker)}</span>
            <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-[10px] font-mono text-[#D1D5DB]">${escapeHtmlAttr(r.strategi)}</span>
            <span class="px-2 py-0.5 rounded-full border text-[10px] font-mono font-bold ${badgeCls}">${r.hasil}</span>
          </div>
          <p class="text-[11px] font-mono text-slate-400">
            Scan: ${escapeHtmlAttr(r.tanggal_call)} • Area Pantau: <strong class="text-white">${formatAngkaLokal(r.harga_entry)}</strong> • Resistance: <strong class="text-[#D4AF6A]">${formatAngkaLokal(r.target_tp)}</strong> • Batas Risiko: <strong class="text-[#F43F5E]">${formatAngkaLokal(r.cut_loss)}</strong>
          </p>
        </div>
      </div>`;
  }).join("");
}

function renderFunnelTable() {
  setElText("ai-funnel-reason", sanitizeRegulatoryTerms(appState.alasan_seleksi_ai || "Penyaringan kuantitatif berdasarkan likuiditas harian, rasio volume, dan akumulasi HAKA."));
  const tbody = document.getElementById("tabel-funnel");
  if (!tbody) return;
  const rows = Array.isArray(appState.funnel_tahap1) ? appState.funnel_tahap1 : [];
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-500">Menunggu pembaruan daftar likuiditas harian.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(r => {
    const chg = Number(r.persen || r.change_pct || 0);
    const cls = chg >= 0 ? "text-[#10B981]" : "text-[#F43F5E]";
    return `
      <tr>
        <td class="py-2.5 px-4 font-bold text-white">${escapeHtmlAttr(r.ticker || "-")}</td>
        <td class="py-2.5 px-4 text-[#D1D5DB]">${formatAngkaLokal(r.close || r.harga_close || 0)}</td>
        <td class="py-2.5 px-4 font-bold ${cls}">${formatPersenDinamis(chg)}</td>
        <td class="py-2.5 px-4 text-[#D1D5DB]">${escapeHtmlAttr(r.nilai_transaksi || r.value_str || "-")}</td>
        <td class="py-2.5 px-4 text-slate-400">${escapeHtmlAttr(sanitizeRegulatoryTerms(r.keterangan || r.status || "Likuid"))}</td>
      </tr>`;
  }).join("");
}

/* ----------------- ADMIN STUDIO & FEEDBACK INBOX ----------------- */

function renderAdminFeedback() {
  const box = document.getElementById("admin-feedback-list");
  const entries = Object.entries(allFeedbackRaw || {})
    .map(([id, item]) => ({ id, ...(item || {}) }))
    .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));

  setElText("admin-feedback-total-pill", `${entries.length} masukan`);
  if (!box) return;

  if (entries.length === 0) {
    box.innerHTML = `<p class="text-xs text-slate-400 py-3">Belum ada kritik & saran dari pengguna.</p>`;
    return;
  }

  box.innerHTML = entries.slice(0, 40).map(fb => {
    const isBaru = String(fb.status || "BARU").toUpperCase() === "BARU";
    const statusBadge = isBaru
      ? `<span class="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/35 text-[9px] font-mono font-bold text-emerald-300">BARU</span>`
      : `<span class="px-2 py-0.5 rounded bg-[#222732] border border-[#2A303C] text-[9px] font-mono text-slate-400">DIBACA</span>`;
    return `
      <div class="bg-[#12151A] border ${isBaru ? "border-[#D4AF6A]/45" : "border-[#2A303C]"} rounded-xl p-3.5 space-y-2">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2 py-0.5 rounded-md bg-[#D4AF6A]/15 border border-[#D4AF6A]/35 text-[10px] font-mono font-bold text-[#D4AF6A]">${escapeHtmlAttr(fb.kategori || "Masukan")}</span>
            ${statusBadge}
            <strong class="text-xs text-white">${escapeHtmlAttr(fb.nama || "Pengguna")}</strong>
            <span class="text-[10px] font-mono text-slate-400">(${escapeHtmlAttr(fb.email || "-")}${fb.no_hp && fb.no_hp !== "-" ? ` • ${escapeHtmlAttr(fb.no_hp)}` : ""})</span>
          </div>
          <span class="text-[10px] font-mono text-slate-400 shrink-0">${escapeHtmlAttr(fb.waktu_wib || "-")}</span>
        </div>
        <p class="text-xs text-slate-200 leading-relaxed whitespace-pre-line">${escapeHtmlAttr(fb.pesan || "-")}</p>
        <div class="flex items-center justify-end gap-2 pt-1">
          ${isBaru ? `<button type="button" onclick="tandaiFeedbackDibaca('${escapeHtmlAttr(fb.id)}')" class="px-2.5 py-1 rounded-lg bg-[#222732] hover:bg-[#D4AF6A] hover:text-[#12151A] text-[10px] font-mono font-bold text-[#D4AF6A] border border-[#D4AF6A]/40 transition">Tandai Dibaca</button>` : ""}
          <button type="button" onclick="hapusFeedbackAdmin('${escapeHtmlAttr(fb.id)}')" class="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-[#F43F5E] text-[10px] font-mono font-bold border border-rose-500/40 transition">Hapus</button>
        </div>
      </div>`;
  }).join("");
}

function tandaiFeedbackDibaca(fbId) {
  if (!isAdminUser || !fbId) return;
  firebase.database().ref(`kritik_saran/${fbId}`).update({ status: "DIBACA" }).then(() => {
    showToast("Masukan ditandai sudah dibaca.", "ok");
  }).catch(() => {});
}
window.tandaiFeedbackDibaca = tandaiFeedbackDibaca;

function hapusFeedbackAdmin(fbId) {
  if (!isAdminUser || !fbId) return;
  firebase.database().ref(`kritik_saran/${fbId}`).remove().then(() => {
    showToast("Masukan dihapus.", "info");
  }).catch(() => {});
}
window.hapusFeedbackAdmin = hapusFeedbackAdmin;

function renderAdminMonitor() {
  const errBox = document.getElementById("admin-error-list");
  const list = [];
  if (serverErrorsRaw && typeof serverErrorsRaw === "object") {
    Object.values(serverErrorsRaw).forEach(e => { if (e && e.pesan) list.push(e); });
  }
  clientRuntimeErrors.forEach(e => list.push(e));
  list.sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));

  setElText("admin-error-total-pill", `${list.length} catatan`);
  setElText("badge-admin-err", list.length > 0 ? String(list.length) : "OK");
  setElText("admin-last-update-label", `Status update: ${formatTanggalJamWIB(Date.now())}`);

  if (errBox) {
    const lvlFilter = String(document.getElementById("filter-admin-error-level")?.value || "ALL");
    const filtered = list.filter(e => lvlFilter === "ALL" || String(e.level || "").toUpperCase() === lvlFilter);
    if (filtered.length === 0) {
      errBox.innerHTML = `<p class="text-xs text-slate-400 py-3">Tidak ada log peringatan sistem.</p>`;
    } else {
      errBox.innerHTML = filtered.slice(0, 25).map(err => `
        <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3 text-xs space-y-1">
          <div class="flex items-center justify-between font-mono text-[10px]">
            <span class="text-[#F43F5E] font-bold">[${escapeHtmlAttr(err.level || "WARN")}] ${escapeHtmlAttr(err.modul || "SYS")}</span>
            <span class="text-slate-400">${escapeHtmlAttr(err.waktu_wib || "-")}</span>
          </div>
          <p class="text-[#D1D5DB] font-medium">${escapeHtmlAttr(err.pesan)}</p>
          ${err.detail ? `<p class="text-[11px] text-slate-400 font-mono break-all">${escapeHtmlAttr(err.detail)}</p>` : ""}
        </div>`).join("");
    }
  }

  const allEntries = Object.entries(allUsersRaw || {});
  const nowMs = Date.now();
  let totalUsers = allEntries.length;
  let activeUsers = 0;
  let revokedUsers = 0;

  allEntries.forEach(([, u]) => {
    const exp = Number(u?.expired_at || 0);
    const isRevoked = u?.aktif === false;
    const isExpired = exp > 0 && exp <= nowMs;
    if (!isRevoked && !isExpired) activeUsers++;
    else revokedUsers++;
  });

  setElText("admin-stat-total-users", String(totalUsers));
  setElText("admin-stat-active-users", String(activeUsers));
  setElText("admin-stat-revoked-users", String(revokedUsers));
  setElText("modal-admin-user-count", `${totalUsers} pengguna`);

  const searchQuery = String(document.getElementById("admin-search-user")?.value || "").trim().toLowerCase();
  const filteredUsers = allEntries.filter(([uid, u]) => {
    if (!searchQuery) return true;
    const hay = `${uid} ${u?.nama || ""} ${u?.email || ""} ${u?.no_hp || ""}`.toLowerCase();
    return hay.includes(searchQuery);
  });

  const usersTargets = ["admin-studio-users-list", "admin-users-list"];
  usersTargets.forEach(targetId => {
    const uBox = document.getElementById(targetId);
    if (!uBox) return;
    if (filteredUsers.length === 0) {
      uBox.innerHTML = `<p class="text-xs text-slate-400">${totalUsers === 0 ? "Belum ada pengguna terdaftar." : "Tidak ada pengguna yang cocok dengan pencarian."}</p>`;
      return;
    }
    uBox.innerHTML = filteredUsers.map(([uid, u]) => {
      const exp = Number(u?.expired_at || 0);
      const isRevoked = u?.aktif === false;
      const isExpired = exp > 0 && exp <= nowMs;
      const isAktif = !isRevoked && !isExpired;
      const isOwner = String(u?.email || "").toLowerCase() === ADMIN_EMAIL.toLowerCase();

      const statusBadge = isOwner
        ? `<span class="px-2 py-0.5 rounded bg-[#D4AF6A]/15 border border-[#D4AF6A]/40 text-[9px] font-mono font-bold text-[#D4AF6A]">OWNER</span>`
        : isAktif
        ? `<span class="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/35 text-[9px] font-mono font-bold text-emerald-300">AKTIF</span>`
        : isRevoked
        ? `<span class="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-400/35 text-[9px] font-mono font-bold text-rose-300">DICABUT</span>`
        : `<span class="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/35 text-[9px] font-mono font-bold text-amber-300">EXPIRED</span>`;

      const expInfo = isOwner
        ? "Akses Owner Unlimited"
        : isRevoked
        ? "Akses dicabut oleh Administrator"
        : exp > 0
        ? `Aktif s/d ${formatTanggalJamWIB(exp)}`
        : "Aktif (Tanpa Batas Waktu)";

      const controlsHtml = isOwner
        ? `<span class="text-[10px] font-mono text-[#D4AF6A] font-bold">Akun Utama</span>`
        : `
          ${!isAktif ? `<button type="button" onclick="aktifkanUser('${uid}')" class="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500 hover:text-[#12151A] text-[10px] font-mono font-bold text-emerald-300 border border-emerald-400/40 transition">Pulihkan</button>` : ""}
          <button type="button" onclick="setMasaAktifUser('${uid}', 7)" class="px-2.5 py-1 rounded-lg bg-[#222732] hover:bg-[#D4AF6A] hover:text-[#12151A] text-[10px] font-mono font-bold text-[#D4AF6A] border border-[#D4AF6A]/40 transition">+7 Hari</button>
          <button type="button" onclick="setMasaAktifUser('${uid}', 30)" class="px-2.5 py-1 rounded-lg bg-[#222732] hover:bg-[#D4AF6A] hover:text-[#12151A] text-[10px] font-mono font-bold text-[#D4AF6A] border border-[#D4AF6A]/40 transition">+30 Hari</button>
          <button type="button" onclick="setMasaAktifUser('${uid}', 365)" class="px-2.5 py-1 rounded-lg bg-[#222732] hover:bg-[#D4AF6A] hover:text-[#12151A] text-[10px] font-mono font-bold text-[#D4AF6A] border border-[#D4AF6A]/40 transition">+1 Tahun</button>
          ${isAktif ? `<button type="button" onclick="nonaktifkanUser('${uid}')" class="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500 hover:text-white text-[#F43F5E] text-[10px] font-mono font-bold border border-rose-500/40 transition">Cabut Akses</button>` : ""}
        `;

      return `
        <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div class="min-w-0 space-y-0.5">
            <div class="flex items-center gap-2 flex-wrap">
              <p class="text-xs font-extrabold text-white truncate">${escapeHtmlAttr(u.nama || u.email || uid)}</p>
              ${statusBadge}
            </div>
            <p class="text-[11px] font-mono text-slate-300 truncate">${escapeHtmlAttr(u.email || "-")} ${u.no_hp ? `• <span class="text-[#D4AF6A]">${escapeHtmlAttr(u.no_hp)}</span>` : ""}</p>
            <p class="text-[10px] font-mono text-slate-400">${expInfo}</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0 flex-wrap">
            ${controlsHtml}
          </div>
        </div>`;
    }).join("");
  });

  // Render System Health Cards
  const healthEl = document.getElementById("admin-health-cards");
  if (healthEl) {
    const bpjsCount = (appState.daftar_sinyal || []).length;
    const scalpCount = (scalpState.daftar_scalping || []).length;
    const invCount = (investmentState.daftar_investment || []).length;
    healthEl.innerHTML = `
      <div class="exec-card rounded-2xl p-4 space-y-1">
        <span class="text-[10px] font-mono text-slate-400 uppercase block">Firebase RTDB</span>
        <strong class="text-sm font-extrabold text-emerald-400 block">TERHUBUNG REALTIME</strong>
        <span class="text-[11px] text-slate-400 block">Sinkronisasi user & sinyal aktif</span>
      </div>
      <div class="exec-card rounded-2xl p-4 space-y-1">
        <span class="text-[10px] font-mono text-slate-400 uppercase block">Screener Active Feed</span>
        <strong class="text-sm font-extrabold text-[#D4AF6A] block">${bpjsCount} Morning • ${scalpCount} Intraday • ${invCount} Catalyst</strong>
        <span class="text-[11px] text-slate-400 block">Filter ketat READY • Confidence ≥ 80</span>
      </div>
      <div class="exec-card rounded-2xl p-4 space-y-1">
        <span class="text-[10px] font-mono text-slate-400 uppercase block">Status Bursa & Live Sync</span>
        <strong class="text-sm font-extrabold text-white block">${isMarketOpenWIB() ? "SESI BURSA AKTIF" : "DI LUAR JAM BURSA"}</strong>
        <span class="text-[11px] text-slate-400 block">Cache quote: ${Object.keys(clientLiveCache).length} emiten</span>
      </div>`;
  }

  // Render Admin Quick Actions Card
  const siaranEl = document.getElementById("admin-siaran-card");
  if (siaranEl) {
    siaranEl.innerHTML = `
      <div class="exec-card rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <span class="text-xs font-extrabold text-white block">Kontrol Cepat Operasional Admin</span>
          <span class="text-[11px] text-slate-400 block">Paksa pembaruan harga live pasar atau buka pengaturan kuota API.</span>
        </div>
        <div class="flex items-center gap-2 flex-wrap">
          <button type="button" onclick="sinkronkanLiveMarketClient(true); showToast('Sinkronisasi harga live dijalankan!', 'ok');" class="bg-[#D4AF6A] hover:bg-[#E5C17B] text-[#12151A] text-xs font-extrabold px-3.5 py-2 rounded-xl transition">
            Sync Harga Live
          </button>
          <button type="button" onclick="bukaModalSettings()" class="bg-[#222732] hover:bg-[#2A303C] border border-[#2A303C] text-slate-200 text-xs font-bold px-3.5 py-2 rounded-xl transition">
            Kuota & User
          </button>
        </div>
      </div>`;
  }

  // Render Transparency Cards
  const bpjsTransEl = document.getElementById("admin-bpjs-transparency");
  if (bpjsTransEl) {
    bpjsTransEl.className = "exec-card rounded-2xl p-4 sm:p-5 space-y-2.5";
    bpjsTransEl.innerHTML = `
      <div class="flex items-center justify-between">
        <span class="text-xs font-extrabold text-white uppercase">Telemetri Morning Flow</span>
        <span class="text-[10px] font-mono text-[#D4AF6A]">${escapeHtmlAttr(appState.tanggal_bursa || "-")}</span>
      </div>
      <p class="text-xs text-slate-300 leading-relaxed">${escapeHtmlAttr(sanitizeRegulatoryTerms(appState.alasan_seleksi_ai || "Filter likuiditas & dominasi pembeli pagi aktif."))}</p>
      <div class="text-[11px] font-mono text-slate-400">Emiten lolos READY ≥ 80: <strong class="text-white">${(appState.daftar_sinyal || []).length}</strong></div>`;
  }

  const scalpNewsTransEl = document.getElementById("admin-scalp-news-transparency");
  if (scalpNewsTransEl) {
    scalpNewsTransEl.className = "exec-card rounded-2xl p-4 sm:p-5 space-y-2.5";
    scalpNewsTransEl.innerHTML = `
      <div class="flex items-center justify-between">
        <span class="text-xs font-extrabold text-white uppercase">Telemetri Intraday & Makro</span>
        <span class="text-[10px] font-mono text-emerald-400">${escapeHtmlAttr(newsState.regime || "NORMAL")}</span>
      </div>
      <p class="text-xs text-slate-300 leading-relaxed">${escapeHtmlAttr(newsState.headline_utama || "Sentimen makro terpantau stabil.")}</p>
      <div class="text-[11px] font-mono text-slate-400">Intraday READY: <strong class="text-white">${(scalpState.daftar_scalping || []).length}</strong> • Catalyst READY: <strong class="text-white">${(investmentState.daftar_investment || []).length}</strong></div>`;
  }

  renderAdminFeedback();
}

function aktifkanUser(uid) {
  if (!isAdminUser || !uid) return;
  firebase.database().ref(`users/${uid}`).update({ aktif: true, expired_at: 0 }).then(() => {
    showToast("Akses pengguna dipulihkan & aktif.", "ok");
  });
}
window.aktifkanUser = aktifkanUser;

function setMasaAktifUser(uid, days) {
  if (!isAdminUser || !uid) return;
  const baseMs = Math.max(Date.now(), Number(allUsersRaw?.[uid]?.expired_at || 0));
  const nextExp = baseMs + Number(days) * 24 * 3600 * 1000;
  firebase.database().ref(`users/${uid}`).update({ aktif: true, expired_at: nextExp }).then(() => {
    showToast(`Masa aktif diperpanjang +${days} hari.`, "ok");
  });
}
window.setMasaAktifUser = setMasaAktifUser;

function nonaktifkanUser(uid) {
  if (!isAdminUser || !uid) return;
  firebase.database().ref(`users/${uid}`).update({ aktif: false, expired_at: 0 }).then(() => {
    showToast("Akses pengguna dicabut.", "info");
  });
}
window.nonaktifkanUser = nonaktifkanUser;

function bersihkanLogErrorAdmin() {
  if (!isAdminUser) return;
  clientRuntimeErrors = [];
  firebase.database().ref("bpjs_errors").remove().then(() => {
    showToast("Log error dibersihkan.", "ok");
  });
}
window.bersihkanLogErrorAdmin = bersihkanLogErrorAdmin;

/* ----------------- FALLBACK SCREENER RENDERERS (IF MODULE SCRIPTS DELAYED) ----------------- */

function buatKartuEmitenFallback(item, stratType) {
  const m = getMergedLiveSignal(item, stratType);
  const tk = String(m.ticker || "IDX").toUpperCase();
  const px = Number(m.harga_live || m.harga_sekarang || m.harga_close || 0);
  const pct = Number(m.persen_live ?? m.persen_harian ?? 0);
  const pctCls = pct > 0 ? "text-[#10B981]" : pct < 0 ? "text-[#F43F5E]" : "text-slate-400";
  const score = Number(m.score_sinyal || m.skor_multibagger || m.skor_final || 82);
  const rowKey = `${stratType}_${tk}`;
  const isExpanded = expandedCards.has(rowKey);
  const alasan = sanitizeRegulatoryTerms(m.alasan || m.catatan || m.katalis_korporasi || "Memenuhi filter kuantitatif READY & Confidence ≥ 80.");

  const svgChart = buatChartSinyalSVG(rowKey, {
    ticker: tk,
    price: px,
    pct,
    tone: pct < -0.5 ? "rose" : "gold",
    compact: true,
    intradaySeries: m.intraday_series,
    series: m.riwayat_harga,
    signalPayload: {
      ticker: tk,
      strategyType: stratType,
      badge: m.sinyal || m.status_scalp || m.status_kelayakan || "READY",
      sinyal: m.sinyal || m.status_scalp || m.status_kelayakan || "READY",
      close: m.harga_close || px,
      live: px,
      open: m.harga_open,
      pct,
      entry: m.max_beli_pagi,
      tp: m.target_tp,
      sl: m.cut_loss,
      reason: alasan,
      intradaySeries: m.intraday_series,
      series: m.riwayat_harga
    }
  });

  return `
    <div data-ticker="${escapeHtmlAttr(tk)}" class="watchlist-row animate-card">
      <div class="watchlist-row-main" onclick="toggleDetailEmiten('${escapeHtmlAttr(rowKey)}')">
        <div class="flex items-center gap-3 min-w-0">
          <div class="emiten-logo-wrap">
            <span class="emiten-logo-fallback text-[#D4AF6A]">${escapeHtmlAttr(tk)}</span>
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <strong class="font-mono text-sm sm:text-base font-extrabold text-white">${escapeHtmlAttr(tk)}</strong>
              <span class="watchlist-pill">${escapeHtmlAttr(sanitizeRegulatoryTerms(m.sinyal || m.status_scalp || m.status_kelayakan || "READY"))}</span>
            </div>
            <p class="text-[11px] text-slate-400 truncate mt-0.5">${escapeHtmlAttr(m.nama_emiten || m.sektor || "Bursa Efek Indonesia")}</p>
          </div>
        </div>
        <div>${svgChart}</div>
        <div class="font-mono tabular-nums">
          <strong class="text-sm sm:text-base font-extrabold text-white block">${formatIdr(px)}</strong>
          <span class="text-xs font-bold ${pctCls}">${formatPersenDinamis(pct)}</span>
        </div>
      </div>
      ${isExpanded ? `
        <div class="px-4 pb-3.5 pt-2 border-t border-[#2A303C] bg-[#12151A]/75 text-xs space-y-2">
          <div class="grid grid-cols-3 gap-2 font-mono text-[11px]">
            <div class="bg-[#1A1E26] border border-[#2A303C] rounded-xl p-2">
              <span class="text-slate-400 block text-[9px]">Area Pantau</span>
              <strong class="text-white">${formatIdr(m.max_beli_pagi)}</strong>
            </div>
            <div class="bg-[#1A1E26] border border-[#D4AF6A]/35 rounded-xl p-2">
              <span class="text-[#D4AF6A] block text-[9px]">Resistance</span>
              <strong class="text-[#D4AF6A]">${formatIdr(m.target_tp)}</strong>
            </div>
            <div class="bg-[#1A1E26] border border-rose-500/35 rounded-xl p-2">
              <span class="text-rose-300 block text-[9px]">Batas Risiko</span>
              <strong class="text-rose-400">${formatIdr(m.cut_loss)}</strong>
            </div>
          </div>
          <p class="text-slate-300 leading-relaxed">${escapeHtmlAttr(alasan)}</p>
        </div>` : ""}
    </div>`;
}

if (typeof window.renderKartu !== "function") {
  window.renderKartu = function () {
    const container = document.getElementById("container-sinyal");
    const statusFilter = String(document.getElementById("filter-status")?.value || "ALL").toUpperCase();
    const minValFilter = Number(document.getElementById("filter-bpjs-min-val")?.value || 0);

    const rawList = Array.isArray(appState.daftar_sinyal) ? appState.daftar_sinyal : [];
    const filtered = rawList.filter(item => {
      const m = getMergedLiveSignal(item, "BPJS");
      const px = Number(m.harga_live || m.harga_close || 0);
      if (maxHargaFilter > 0 && px > maxHargaFilter) return false;
      if (minValFilter > 0 && Number(m.nilai_transaksi_miliar || 0) < minValFilter) return false;
      if (statusFilter !== "ALL" && String(m.sinyal || "").toUpperCase() !== statusFilter) return false;
      return true;
    });

    setElText("stat-valid", String(filtered.length));
    setElText("label-eod", appState.tanggal_bursa || "-");
    setElText("count-reguler-bpjs", `${filtered.length} emiten`);

    if (filtered.length > 0) {
      const avgDom = Math.round(filtered.reduce((acc, s) => acc + Number(s.dominasi_top3 || 45), 0) / filtered.length);
      setElText("stat-dom", `${avgDom}%`);
    } else {
      setElText("stat-dom", "0%");
    }

    if (!container) return;
    if (filtered.length === 0) {
      container.innerHTML = `<div class="exec-card rounded-2xl p-6 text-center text-xs text-slate-400">Belum ada emiten Morning Flow berstatus READY (Confidence ≥ 80) sesuai filter saat ini.</div>`;
      return;
    }
    container.innerHTML = `<div class="watchlist-container">${filtered.map(s => buatKartuEmitenFallback(s, "BPJS")).join("")}</div>`;
  };
}

if (typeof window.perbaruiTampilanSinyal !== "function") {
  window.perbaruiTampilanSinyal = function () {
    if (typeof window.renderKartu === "function") window.renderKartu();
  };
}

if (typeof window.renderScalping !== "function") {
  window.renderScalping = function () {
    const container = document.getElementById("container-scalping");
    const minValFilter = Number(document.getElementById("filter-scalp-min-val")?.value || 0);
    const statusFilter = String(document.getElementById("filter-scalp-status")?.value || "ALL").toUpperCase();

    setElText("scalp-session-badge", scalpState.session_label || (isMarketOpenWIB() ? "SESI BURSA AKTIF" : "MENUNGGU SESI BURSA"));
    setElText("scalp-updated-wib", scalpState.updated_wib && scalpState.updated_wib !== "-" ? `Update: ${scalpState.updated_wib}` : "Sinkronisasi otomatis...");

    const rawList = Array.isArray(scalpState.daftar_scalping) ? scalpState.daftar_scalping : [];
    const filtered = rawList.filter(item => {
      const m = getMergedLiveSignal(item, "SCALPING");
      const px = Number(m.harga_live || m.harga_sekarang || m.harga_close || 0);
      if (maxHargaFilter > 0 && px > maxHargaFilter) return false;
      if (minValFilter > 0 && Number(m.nilai_transaksi_miliar || 0) < minValFilter) return false;
      if (statusFilter !== "ALL" && String(m.sinyal || m.status_scalp || "").toUpperCase() !== statusFilter) return false;
      return true;
    });

    setElText("count-reguler-scalp", `${filtered.length} emiten`);
    if (!container) return;
    if (filtered.length === 0) {
      container.innerHTML = `<div class="exec-card rounded-2xl p-6 text-center text-xs text-slate-400">Belum ada emiten Intraday Momentum berstatus READY (Confidence ≥ 80) sesuai filter saat ini.</div>`;
      return;
    }
    container.innerHTML = `<div class="watchlist-container">${filtered.map(s => buatKartuEmitenFallback(s, "SCALPING")).join("")}</div>`;
  };
}

if (typeof window.perbaruiTampilanScalping !== "function") {
  window.perbaruiTampilanScalping = function () {
    if (typeof window.renderScalping === "function") window.renderScalping();
  };
}

if (typeof window.renderInvestment !== "function") {
  window.renderInvestment = function () {
    const container = document.getElementById("container-investment");
    const pilarFilter = String(document.getElementById("filter-inv-pilar")?.value || "ALL").toUpperCase();
    const statusFilter = String(document.getElementById("filter-inv-status")?.value || "ALL").toUpperCase();

    setElText("inv-tanggal-bursa", `Acuan EOD IDX: ${investmentState.tanggal_bursa || "-"}`);
    setElText("inv-ringkasan-strategi", investmentState.ringkasan_strategi || "-");

    const rawList = Array.isArray(investmentState.daftar_investment) ? investmentState.daftar_investment : [];
    const filtered = rawList.filter(item => {
      const m = getMergedLiveSignal(item, "INVESTMENT");
      const px = Number(m.harga_live || m.harga_close || 0);
      if (maxHargaFilter > 0 && px > maxHargaFilter) return false;
      if (pilarFilter !== "ALL" && String(m.pilar_katalis || "").toUpperCase() !== pilarFilter) return false;
      if (statusFilter !== "ALL" && String(m.status_kelayakan || "").toUpperCase() !== statusFilter) return false;
      return true;
    });

    setElText("badge-investment", String(filtered.length));
    setElText("count-investment-list", `${filtered.length} emiten`);

    if (!container) return;
    if (filtered.length === 0) {
      container.innerHTML = `<div class="exec-card rounded-2xl p-6 text-center text-xs text-slate-400">Belum ada emiten Catalyst & Accum berstatus READY (Confidence ≥ 80) sesuai filter saat ini.</div>`;
      return;
    }
    container.innerHTML = `<div class="watchlist-container">${filtered.map(s => buatKartuEmitenFallback(s, "INVESTMENT")).join("")}</div>`;
  };
}

/* ----------------- FIREBASE RTDB LISTENERS & AUTH ----------------- */

function mulaiListenersFirebase() {
  if (listenersStarted || !firebase.apps.length) return;
  listenersStarted = true;
  const db = firebase.database();

  db.ref("bpjs_signals").on("value", snap => {
    const val = snap.val();
    if (val && typeof val === "object") {
      const serverList = Array.isArray(val.daftar_sinyal) ? val.daftar_sinyal : [];
      const lockFallback = loadSignalLock("bpjs", val.tanggal_bursa || "");
      const finalList = serverList.length > 0 ? serverList : (lockFallback?.list || []);
      if (serverList.length > 0) saveSignalLock("bpjs", val.tanggal_bursa || getWIBDateStr(), serverList);
      appState = { ...appState, ...val, daftar_sinyal: finalList };
      renderFunnelTable();
      if (typeof perbaruiTampilanSinyal === "function") perbaruiTampilanSinyal();
      else if (typeof renderKartu === "function") renderKartu();
      if (isAdminUser) renderAdminMonitor();
    }
  });

  db.ref("scalping_signals").on("value", snap => {
    const val = snap.val();
    if (val && typeof val === "object") {
      const serverList = Array.isArray(val.daftar_scalping) ? val.daftar_scalping : [];
      const lockFallback = loadSignalLock("scalp", val.tanggal || getWIBDateStr());
      const finalList = serverList.length > 0 ? serverList : (lockFallback?.list || []);
      if (serverList.length > 0) saveSignalLock("scalp", val.tanggal || getWIBDateStr(), serverList);
      scalpState = { ...scalpState, ...val, daftar_scalping: finalList };
      if (typeof perbaruiTampilanScalping === "function") perbaruiTampilanScalping();
      else if (typeof renderScalping === "function") renderScalping();
      if (isAdminUser) renderAdminMonitor();
    }
  });

  db.ref("investment_signals").on("value", snap => {
    const val = snap.val();
    if (val && typeof val === "object") {
      const serverList = Array.isArray(val.daftar_investment) ? val.daftar_investment : [];
      if (serverList.length > 0) saveSignalLock("inv", val.tanggal_bursa || getWIBDateStr(), serverList);
      investmentState = { ...investmentState, ...val, daftar_investment: serverList };
      if (typeof renderInvestment === "function") renderInvestment();
      if (isAdminUser) renderAdminMonitor();
    }
  });

  db.ref("bpjs_news").on("value", snap => {
    const val = snap.val();
    if (val && typeof val === "object") {
      newsState = { ...newsState, ...val };
      perbaruiTampilanBeritaDanMakro();
      if (typeof perbaruiTampilanSinyal === "function") perbaruiTampilanSinyal();
      if (typeof renderInvestment === "function") renderInvestment();
    }
  });

  db.ref("bpjs_meta").on("value", snap => {
    const val = snap.val();
    if (val && typeof val === "object") {
      metaState = { ...metaState, ...val };
      perbaruiTampilanQuotaMeta();
    }
  });

  db.ref("bpjs_history").limitToLast(60).on("value", snap => {
    historyRawData = snap.val() || {};
    renderHistory();
    if (typeof perbaruiTampilanSinyal === "function") perbaruiTampilanSinyal();
  });

  db.ref("bpjs_errors").limitToLast(30).on("value", snap => {
    serverErrorsRaw = snap.val() || {};
    renderAdminMonitor();
  });

  if (isAdminUser) {
    db.ref("users").on("value", snap => {
      allUsersRaw = snap.val() || {};
      const revokedCount = Object.values(allUsersRaw).filter(u => u?.aktif === false || (Number(u?.expired_at || 0) > 0 && Number(u.expired_at) <= Date.now())).length;
      const dot = document.getElementById("pending-dot");
      if (dot) {
        if (revokedCount > 0) dot.classList.remove("hidden");
        else dot.classList.add("hidden");
      }
      renderAdminMonitor();
    });

    db.ref("kritik_saran").limitToLast(50).on("value", snap => {
      allFeedbackRaw = snap.val() || {};
      renderAdminFeedback();
    });
  }
}

function hentikanListenersFirebase() {
  if (userVerifyTimer) {
    clearTimeout(userVerifyTimer);
    userVerifyTimer = null;
  }
  if (!firebase.apps.length) return;
  const db = firebase.database();
  ["bpjs_signals", "scalping_signals", "investment_signals", "bpjs_news", "bpjs_meta", "bpjs_history", "bpjs_errors", "users", "kritik_saran"].forEach(p => {
    try { db.ref(p).off(); } catch (_) {}
  });
  if (activeUserRef) {
    try { activeUserRef.off(); } catch (_) {}
    activeUserRef = null;
  }
  listenersStarted = false;
}

function bukaTerminalUtama(user, expMs = 0, dbProfile = null) {
  __cfActiveUser = user || null;
  __cfActiveExpMs = Number(expMs || 0);
  if (dbProfile) currentUserDbData = dbProfile;

  tampilkanLayar("app");

  const expBadge = document.getElementById("user-expiry-badge");
  if (expBadge) {
    if (isAdminUser) {
      expBadge.textContent = "ADMIN UNLIMITED";
      expBadge.classList.remove("hidden");
    } else if (expMs > 0) {
      expBadge.textContent = `Aktif s/d ${formatTanggalJamWIB(expMs)}`;
      expBadge.classList.remove("hidden");
    } else {
      expBadge.textContent = "AKSES AKTIF";
      expBadge.classList.remove("hidden");
    }
  }
  perbaruiTampilanProfilUI(user, expMs, currentUserDbData);
  syncPwaDownloadVisibility();

  mulaiListenersFirebase();
  sinkronkanLiveMarketClient(true);
}

function logoutGoogle() {
  isLoggingOut = true;
  hentikanListenersFirebase();
  firebase.auth().signOut().finally(() => {
    isLoggingOut = false;
    currentUser = null;
    currentUserDbData = null;
    isAdminUser = false;
    setAuthTab("login");
    setAuthSubState("login");
    tampilkanLayar("auth");
  });
}
window.logoutAkun = logoutGoogle;
window.logoutGoogle = logoutGoogle;
window.loginDenganGoogle = submitAuthForm;

/* ----------------- MOBILE CARD LAYOUT GUARD (ANTI-TABRAK CHART & HARGA) ----------------- */

function injectMobileCardLayoutFix() {
  if (document.getElementById("cypherflow-mobile-layout-fix")) return;
  const style = document.createElement("style");
  style.id = "cypherflow-mobile-layout-fix";
  style.textContent = `
    .sparkline-trigger {
      display: block !important;
      width: 100% !important;
      max-width: 100% !important;
      overflow: hidden !important;
      contain: paint;
    }
    .sparkline-trigger svg {
      width: 100% !important;
      height: 100% !important;
      max-width: 100% !important;
      overflow: hidden !important;
      display: block !important;
    }
    .flex:has(> .sparkline-trigger),
    .flex:has(> div > .sparkline-trigger) {
      flex-wrap: wrap !important;
      row-gap: 0.65rem !important;
      column-gap: 0.75rem !important;
      align-items: center !important;
    }
    .flex:has(> .sparkline-trigger) > :first-child,
    .flex:has(> div > .sparkline-trigger) > :first-child {
      order: 1 !important;
      min-width: 0 !important;
      flex: 1 1 55% !important;
    }
    .flex:has(> .sparkline-trigger) > :last-child,
    .flex:has(> div > .sparkline-trigger) > :last-child {
      order: 2 !important;
      flex-shrink: 0 !important;
      white-space: nowrap !important;
      text-align: right !important;
    }
    .flex > .sparkline-trigger,
    .flex > div:has(> .sparkline-trigger) {
      order: 3 !important;
      flex: 0 0 100% !important;
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
      clear: both !important;
      margin-top: 0.25rem !important;
    }
    /* Pastikan grid/baris dari modul eksternal (scalping.js / bpjs.js / investment.js) tidak tumpang tindih */
    .watchlist-row-main {
      display: grid !important;
      grid-template-columns: minmax(0, 1fr) auto !important;
      row-gap: 0.7rem !important;
      column-gap: 0.75rem !important;
    }
    .watchlist-row-main:has(> :nth-child(3)) > :nth-child(1) {
      grid-column: 1 / 2 !important;
      grid-row: 1 !important;
      min-width: 0 !important;
    }
    .watchlist-row-main:has(> :nth-child(3)) > :nth-child(3) {
      grid-column: 2 / 3 !important;
      grid-row: 1 !important;
      justify-self: end !important;
      text-align: right !important;
    }
    .watchlist-row-main:has(> :nth-child(3)) > :nth-child(2) {
      grid-column: 1 / -1 !important;
      grid-row: 2 !important;
      width: 100% !important;
      min-width: 0 !important;
    }
  `;
  document.head.appendChild(style);
}

/* ----------------- BOOTSTRAP APLIKASI ----------------- */

document.addEventListener("DOMContentLoaded", () => {
  syncPwaDownloadVisibility();
  window.addEventListener("pageshow", syncPwaDownloadVisibility);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncPwaDownloadVisibility(); });
  injectMobileCardLayoutFix();
  document.addEventListener("touchstart", () => { lastTouchInteractionMs = Date.now(); }, { passive: true });
  document.addEventListener("touchmove", () => { lastTouchInteractionMs = Date.now(); }, { passive: true });

  // Global Escape key handler to close any open dismissible modal
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    tutupModalKritikSaran();
    if (typeof window.tutupModalKamus === "function") window.tutupModalKamus();
    tutupModalProfil();
    tutupModalInstall();
    tutupModalSettings();
    tutupModalChart();
  });

  applyDomSanitizer(document.body);
  const domObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      m.addedNodes.forEach(node => {
        if (node.nodeType === Node.ELEMENT_NODE) applyDomSanitizer(node);
        else if (node.nodeType === Node.TEXT_NODE && node.parentElement) applyDomSanitizer(node.parentElement);
      });
    }
  });
  domObserver.observe(document.body, { childList: true, subtree: true });

  updateClockWIB();
  setInterval(updateClockWIB, 15000);
  setInterval(() => sinkronkanLiveMarketClient(false), 15000);

  if (typeof perbaruiTampilanSinyal === "function") perbaruiTampilanSinyal();
  if (typeof renderInvestment === "function") renderInvestment();

  if (!firebase.apps.length) {
    firebase.initializeApp(FIREBASE_CONFIG);
  }

  firebase.auth().onAuthStateChanged(user => {
    if (userVerifyTimer) {
      clearTimeout(userVerifyTimer);
      userVerifyTimer = null;
    }

    if (!user) {
      hentikanListenersFirebase();
      setAuthTab("login");
      setAuthSubState("login");
      tampilkanLayar("auth");
      return;
    }

    currentUser = user;
    const emailLower = String(user.email || "").toLowerCase();
    isAdminUser = emailLower === ADMIN_EMAIL.toLowerCase();

    ["btn-admin-settings", "nav-admin", "admin-sidebar-card", "admin-only-modal-panel"].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      if (isAdminUser) el.classList.remove("hidden");
      else el.classList.add("hidden");
    });

    const db = firebase.database();

    // Admin / Owner langsung masuk terminal tanpa menunggu RTDB user-check
    if (isAdminUser) {
      setElText("role-badge", "OWNER STUDIO");
      const adminProfile = {
        email: user.email || ADMIN_EMAIL,
        nama: user.displayName || "Admin STAR GROUP",
        no_hp: formatNomorHpDisplay(ADMIN_WA_NUMBER),
        hp_normalized: ADMIN_WA_NUMBER,
        aktif: true,
        role: "admin",
        last_login_at: Date.now()
      };
      currentUserDbData = adminProfile;
      bukaTerminalUtama(user, 0, adminProfile);
      db.ref(`users/${user.uid}`).update(adminProfile).catch(() => {});
      db.ref(`phone_index/${ADMIN_WA_NUMBER}`).update({
        email: ADMIN_EMAIL,
        uid: user.uid,
        nama: adminProfile.nama,
        updated_at: Date.now()
      }).catch(() => {});
      return;
    }

    // Untuk member non-admin: verifikasi status akses RTDB secara real-time
    setElText("boot-status-text", "Memeriksa status akses akun...");
    tampilkanLayar("boot");

    if (activeUserRef) {
      try { activeUserRef.off(); } catch (_) {}
    }

    let resolvedMemberCheck = false;
    userVerifyTimer = setTimeout(() => {
      if (resolvedMemberCheck) return;
      resolvedMemberCheck = true;
      bukaTerminalUtama(user, 0, currentUserDbData);
    }, 3500);

    activeUserRef = db.ref(`users/${user.uid}`);
    activeUserRef.on(
      "value",
      snap => {
        resolvedMemberCheck = true;
        if (userVerifyTimer) {
          clearTimeout(userVerifyTimer);
          userVerifyTimer = null;
        }

        let uData = snap.val();
        if (!uData && lastLoggedUid !== user.uid) {
          lastLoggedUid = user.uid;
          uData = {
            email: user.email || "",
            nama: user.displayName || (user.email ? user.email.split("@")[0] : "Pengguna"),
            aktif: true,
            role: "member",
            expired_at: 0,
            created_at: Date.now()
          };
          activeUserRef.set(uData).catch(() => {});
        }

        currentUserDbData = uData || currentUserDbData;
        const nowMs = Date.now();
        const expMs = Number(uData?.expired_at || 0);
        const isRevoked = uData && uData.aktif === false;
        const isExpired = expMs > 0 && expMs <= nowMs;

        if (isRevoked) {
          hentikanListenersFirebase();
          setElText("revoked-user-email", user.email || "-");
          setAuthSubState("revoked");
          tampilkanLayar("auth");
        } else if (isExpired) {
          hentikanListenersFirebase();
          setElText("expired-user-email", user.email || "-");
          setElText("expired-date-label", formatTanggalJamWIB(expMs));
          setAuthSubState("expired");
          tampilkanLayar("auth");
        } else {
          bukaTerminalUtama(user, expMs, uData);
        }
      },
      err => {
        resolvedMemberCheck = true;
        if (userVerifyTimer) {
          clearTimeout(userVerifyTimer);
          userVerifyTimer = null;
        }
        console.warn("Gagal memeriksa status user:", err);
        bukaTerminalUtama(user, 0, currentUserDbData);
      }
    );
  });
});
