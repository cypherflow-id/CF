/* ============================================================================
   CypherFlow — STAR GROUP | Core Application Engine (app.js)
   - Isolasi Jalur RTDB & Cache Lokal khusus CypherFlow (anti-bentrok lintas repo)
   - Autentikasi Firebase Email/Password berbasis Nomor HP + Email + Nama
   - Sinkronisasi Realtime Database (Morning Flow, Intraday, Catalyst/Investment, Log, Makro)
   - Market Shock Guard: Deteksi block_signals / shock_halt / shock_level EXTREME
     dan blokir otomatis tampilan trade plan Morning & Intraday + kotak berita pemicu
   - Admin Studio Lengkap: Health Cards, Siaran, Transparansi Sinyal, Kuota IA,
     Manajemen Pengguna & Kotak Masuk Kritik/Saran
   - Grafik Interaktif Lightweight Charts & PWA Installer
   ============================================================================ */

const ADMIN_EMAIL = "bintangariwibowo45@gmail.com";
const ADMIN_WA_NUMBER = "6289531789261";
const LOCK_KEY_BPJS = "cypherflow_lock_bpjs_v1";
const LOCK_KEY_SCALP = "cypherflow_lock_scalp_v1";
const LOCK_KEY_SCALP_V2 = "cypherflow_locked_intraday_v2";
const LOCK_KEY_INV = "cypherflow_lock_inv_v1";

let auth = null;
let db = null;
let currentUser = null;
let currentUserProfile = null;
let isAdminUser = false;
let activeListeners = [];
let deferredPrompt = window.__deferredInstallPrompt || null;
let currentAuthMode = "login";
let activeMenu = "sinyal";
let maxHargaFilter = 0;
let liveSyncTimer = null;
let activeTvChart = null;

const appState = {
  daftar_sinyal: [],
  kandidat_20: [],
  tanggal_bursa: "-",
  alasan_seleksi: "",
  block_signals: false,
  shock_halt: false,
  shock_level: "NORMAL",
  shock_headline: "",
  shock_reason: "",
  shock_source: "",
  shock_summary: "",
  shock_link: "",
  shock_image: "",
  shock_time: "",
  trigger_news: null
};

const scalpState = {
  daftar_scalping: [],
  status_sesi: "STANDBY",
  session_code: "",
  session_label: "STANDBY",
  tanggal: "-",
  updated_at: "-",
  updated_wib: "-",
  block_signals: false,
  shock_halt: false,
  shock_level: "NORMAL",
  shock_headline: "",
  shock_reason: "",
  shock_source: "",
  shock_summary: "",
  shock_link: "",
  shock_image: "",
  shock_time: "",
  trigger_news: null
};

const investmentState = {
  daftar_investment: [],
  daftar_sinyal: [],
  status_sesi: "STANDBY",
  tanggal_bursa: "-",
  updated_at: "-",
  updated_wib: "-"
};

const newsState = {
  berita_valid: [],
  regime: "NORMAL",
  headline_utama: "Memuat ringkasan kondisi makro...",
  ringkasan_makro: "-",
  shock_halt: false,
  block_signals: false,
  shock_level: "NORMAL",
  shock_headline: "",
  shock_reason: "",
  shock_source: "",
  shock_summary: "",
  shock_link: "",
  shock_image: "",
  shock_time: "",
  trigger_news: null,
  last_news_sync: "-"
};

const macroGuardState = {
  block_signals: false,
  shock_halt: false,
  shock_level: "NORMAL",
  shock_headline: "",
  shock_reason: "",
  shock_source: "",
  shock_summary: "",
  shock_link: "",
  shock_image: "",
  shock_time: "",
  trigger_news: null
};

const macroQuoteState = {
  ihsg: { label: "IHSG (IDX)", price: 0, pct: 0, prefix: "" },
  usdidr: { label: "USD / IDR", price: 0, pct: 0, prefix: "Rp " },
  gold: { label: "GOLD (XAU)", price: 0, pct: 0, prefix: "$" },
  oil: { label: "CRUDE OIL", price: 0, pct: 0, prefix: "$" },
  nikkei: { label: "NIKKEI 225", price: 0, pct: 0, prefix: "" }
};

const historyState = {
  items: []
};

const adminState = {
  users: [],
  feedbacks: [],
  errors: [],
  telemetry: {
    index_alpha_remaining: 5,
    index_alpha_limit: 5,
    groq_calls_today: 0,
    last_sync: "-",
    broadcast_status: "STANDBY",
    last_broadcast: "-"
  }
};

// Expose state objects globally so modular scripts (bpjs.js, scalping.js, investment.js) share exact references
window.appState = appState;
window.scalpState = scalpState;
window.investmentState = investmentState;
window.newsState = newsState;
window.macroGuardState = macroGuardState;
window.macroQuoteState = macroQuoteState;
window.historyState = historyState;
window.adminState = adminState;

/* ----------------------------------------------------------------------------
   1. FORMATTER, RTDB PATH ISOLATION & UTILITY HELPERS
   ---------------------------------------------------------------------------- */
function rtdbPath(subpath) {
  const clean = String(subpath || "").replace(/^\/+/, "");
  const rawPrefix =
    (typeof window !== "undefined" && (window.CF_RTDB_PREFIX || window.FIREBASE_CONFIG?.rtdbPrefix)) || "";
  const prefix = String(rawPrefix).replace(/^\/+|\/+$/g, "");
  return prefix ? `${prefix}/${clean}` : clean;
}

function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatRupiah(val) {
  const num = Math.round(Number(val) || 0);
  if (num <= 0) return "Rp 0";
  return "Rp " + num.toLocaleString("id-ID");
}

function formatAngka(val) {
  const num = Number(val) || 0;
  return num.toLocaleString("id-ID");
}

function formatPersen(val) {
  const num = Number(val) || 0;
  const sign = num > 0 ? "+" : "";
  return `${sign}${num.toFixed(2)}%`;
}

function getPctClass(val) {
  const num = Number(val) || 0;
  if (num > 0.001) return "pct-up";
  if (num < -0.001) return "pct-down";
  return "pct-flat";
}

function normalizePhone(raw) {
  let digits = String(raw || "").replace(/[^0-9]/g, "");
  if (!digits) return "";
  if (digits.startsWith("62")) digits = "0" + digits.slice(2);
  if (!digits.startsWith("0") && digits.length >= 8) digits = "0" + digits;
  return digits;
}

function phoneToSyntheticEmail(phone) {
  const clean = normalizePhone(phone);
  return `u${clean}@cypherflow.id`;
}

function getTodayWibDateStr() {
  const now = new Date();
  const wib = new Date(now.getTime() + 7 * 3600 * 1000);
  return wib.toISOString().slice(0, 10);
}

function getNowWibString() {
  try {
    return (
      new Intl.DateTimeFormat("id-ID", {
        timeZone: "Asia/Jakarta",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      }).format(new Date()) + " WIB"
    );
  } catch (_) {
    return new Date().toTimeString().slice(0, 8) + " WIB";
  }
}

function showToast(msg, type = "info") {
  const box = document.getElementById("toast-box");
  if (!box) return;
  const el = document.createElement("div");
  const borderCls =
    type === "error"
      ? "border-rose-500/60 bg-rose-950/90 text-rose-100"
      : type === "success"
      ? "border-emerald-500/60 bg-emerald-950/90 text-emerald-100"
      : "border-[#D4AF6A]/60 bg-[#1A1E26]/95 text-white";
  el.className = `pointer-events-auto border ${borderCls} backdrop-blur-md rounded-2xl px-4 py-3 text-xs font-semibold shadow-2xl animate-card`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s ease";
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

/* ----------------------------------------------------------------------------
   2. MARKET SHOCK GUARD & TRIGGER NEWS RESOLVER (MORNING & INTRADAY BLOCK)
   ---------------------------------------------------------------------------- */
function isObjectShockBlocked(obj) {
  if (!obj || typeof obj !== "object") return false;
  const sev = String(obj.shock_level || obj.severity || "").toUpperCase();
  return (
    obj.block_signals === true ||
    String(obj.block_signals).toLowerCase() === "true" ||
    Number(obj.block_signals) === 1 ||
    obj.shock_halt === true ||
    String(obj.shock_halt).toLowerCase() === "true" ||
    Number(obj.shock_halt) === 1 ||
    sev === "EXTREME" ||
    sev === "CRITICAL" ||
    sev === "HALT" ||
    sev === "BLOCKED"
  );
}

function extractTriggerNewsFromSource(srcObj) {
  if (!srcObj || typeof srcObj !== "object") return null;
  const nested =
    (srcObj.trigger_news && typeof srcObj.trigger_news === "object" && srcObj.trigger_news) ||
    (srcObj.berita_pemicu && typeof srcObj.berita_pemicu === "object" && srcObj.berita_pemicu) ||
    null;

  const judul = String(
    (nested && (nested.judul || nested.title || nested.headline)) ||
      srcObj.shock_headline ||
      srcObj.trigger_headline ||
      srcObj.trigger_title ||
      ""
  ).trim();

  const sumber = String(
    (nested && (nested.sumber || nested.source || nested.publisher)) ||
      srcObj.shock_source ||
      srcObj.trigger_source ||
      ""
  ).trim();

  const ringkasan = String(
    (nested && (nested.ringkasan || nested.summary || nested.desc || nested.description || nested.reason)) ||
      srcObj.shock_summary ||
      srcObj.shock_reason ||
      srcObj.trigger_summary ||
      ""
  ).trim();

  const link = String(
    (nested && (nested.link || nested.url)) ||
      srcObj.shock_link ||
      srcObj.trigger_link ||
      ""
  ).trim();

  const gambar = String(
    (nested && (nested.gambar || nested.image || nested.thumbnail)) ||
      srcObj.shock_image ||
      srcObj.trigger_image ||
      ""
  ).trim();

  const waktu = String(
    (nested && (nested.waktu || nested.time || nested.published_at)) ||
      srcObj.shock_time ||
      srcObj.updated_at ||
      srcObj.last_news_sync ||
      ""
  ).trim();

  if (!judul && !ringkasan) return null;
  return {
    judul: judul || "Volatilitas Tinggi & Sentimen Risiko Ekstrem Pasar Global / Wall Street",
    sumber: sumber || "Global & Wall Street Macro Feed",
    ringkasan:
      ringkasan ||
      "Terdeteksi berita makro atau penutupan Wall Street dengan tingkat risiko ekstrem yang berpotensi memicu guncangan pembukaan IHSG.",
    link,
    gambar,
    waktu
  };
}

function getMarketShockState(channel = "MORNING") {
  const ch = String(channel || "MORNING").toUpperCase();
  const channelObj = ch === "INTRADAY" ? scalpState : appState;

  const channelBlocked = isObjectShockBlocked(channelObj);
  const newsBlocked = isObjectShockBlocked(newsState);
  const guardBlocked = isObjectShockBlocked(macroGuardState);
  const blocked = Boolean(channelBlocked || newsBlocked || guardBlocked);

  const rawLevel =
    (channelBlocked && (channelObj.shock_level || channelObj.severity)) ||
    (guardBlocked && (macroGuardState.shock_level || macroGuardState.severity)) ||
    (newsBlocked && (newsState.shock_level || newsState.severity)) ||
    "NORMAL";
  const shockLevel = blocked
    ? ["NORMAL", "", "UNDEFINED", "NULL"].includes(String(rawLevel).toUpperCase())
      ? "EXTREME"
      : String(rawLevel).toUpperCase()
    : "NORMAL";

  let triggerNews =
    extractTriggerNewsFromSource(channelObj) ||
    extractTriggerNewsFromSource(macroGuardState) ||
    extractTriggerNewsFromSource(newsState);

  if (!triggerNews && blocked) {
    const fallbackHeadline = String(newsState.headline_utama || "").trim();
    const fallbackSummary = String(newsState.ringkasan_makro || "").trim();
    const validList = Array.isArray(newsState.berita_valid) ? newsState.berita_valid : [];
    const topNews =
      validList.find(
        (b) =>
          b &&
          ["NEGATIF", "NEGATIVE", "BEARISH", "RISK", "EXTREME"].includes(
            String(b.sentimen || b.sentiment || "").toUpperCase()
          )
      ) || validList[0];

    triggerNews = {
      judul:
        (topNews && (topNews.judul || topNews.title)) ||
        (fallbackHeadline && fallbackHeadline !== "Memuat ringkasan kondisi makro..."
          ? fallbackHeadline
          : "Guncangan Pasar Global / Wall Street Memicu Status Risiko Tinggi"),
      sumber: (topNews && (topNews.sumber || topNews.source)) || "Wall Street & Global Macro Radar",
      ringkasan:
        (topNews && (topNews.ringkasan || topNews.summary)) ||
        (fallbackSummary && fallbackSummary !== "-"
          ? fallbackSummary
          : "Sistem mengaktifkan perlindungan otomatis karena volatilitas tinggi dan risiko distribusi besar pada pembukaan maupun sesi berjalan."),
      link: (topNews && (topNews.link || topNews.url)) || "",
      gambar: (topNews && (topNews.gambar || topNews.image)) || "",
      waktu: (topNews && (topNews.waktu || topNews.time)) || newsState.last_news_sync || getNowWibString()
    };
  }

  return {
    blocked,
    shockLevel,
    triggerNews
  };
}

function buildShockGuardBannerHtml(shockInfo, sessionLabel) {
  const news = shockInfo.triggerNews || {};
  const judul = escapeHtml(news.judul || "Sentimen Risiko Ekstrem Terdeteksi di Pasar Global");
  const sumber = escapeHtml(news.sumber || "Wall Street / Global Feed");
  const ringkasan = escapeHtml(
    news.ringkasan ||
      "Seluruh sinyal dan rencana transaksi ditangguhkan sementara untuk melindungi modal dari gejolak pasar."
  );
  const waktu = escapeHtml(news.waktu || getNowWibString());
  const link = String(news.link || "").trim();
  const hasImg = Boolean(news.gambar);
  const imgSrc = hasImg
    ? escapeHtml(news.gambar)
    : typeof window.buildCfNewsFallbackImg === "function"
    ? window.buildCfNewsFallbackImg(news.judul || "MARKET SHOCK", "SHOCK ALERT")
    : "";

  return `
    <div class="cf-shock-banner-card rounded-2xl p-4 sm:p-5 space-y-4">
      <div class="flex items-start gap-3.5">
        <div class="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-rose-500/20 border border-rose-400/50 text-rose-300 flex items-center justify-center shrink-0 shadow-lg">
          <svg class="w-6 h-6 text-rose-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>
        </div>
        <div class="min-w-0 flex-1 space-y-1.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2.5 py-0.5 rounded-md bg-rose-500/25 border border-rose-400/50 text-[10px] font-mono font-extrabold text-rose-200 uppercase tracking-wider">
              MARKET SHOCK GUARD • ${escapeHtml(shockInfo.shockLevel)}
            </span>
            <span class="px-2 py-0.5 rounded-md bg-[#12151A] border border-[#2A303C] text-[10px] font-mono font-bold text-[#D4AF6A] uppercase">
              ${escapeHtml(sessionLabel)} DIBLOKIR
            </span>
          </div>
          <h3 class="text-base sm:text-lg font-extrabold text-white leading-snug">
            Tidak bisa eksekusi trade plan, market sedang terguncang
          </h3>
          <p class="text-xs text-rose-100/90 leading-relaxed">
            Daftar sinyal, area entry, target profit, dan cut loss otomatis disembunyikan karena sistem mendeteksi risiko tinggi pada sentimen pasar global / Wall Street.
          </p>
        </div>
      </div>

      <!-- Kotak Berita Pemicu Tepat di Bawah Pesan Peringatan -->
      <div class="cf-trigger-news-box rounded-2xl p-3.5 sm:p-4 space-y-2.5">
        <div class="flex items-center justify-between gap-2 flex-wrap border-b border-[#2A303C] pb-2">
          <div class="flex items-center gap-2">
            <span class="h-2 w-2 rounded-full bg-rose-500 animate-ping"></span>
            <span class="text-[10px] font-mono font-extrabold uppercase tracking-wider text-rose-300">
              BERITA PEMICU GUNCANGAN PASAR
            </span>
          </div>
          <div class="flex items-center gap-2 text-[10px] font-mono text-slate-400">
            <span class="px-2 py-0.5 rounded bg-[#1A1E26] border border-[#2A303C] text-[#D4AF6A] font-bold">${sumber}</span>
            <span>${waktu}</span>
          </div>
        </div>

        <div class="flex flex-col sm:flex-row gap-3 items-start">
          ${
            hasImg && imgSrc
              ? `<img src="${imgSrc}" alt="${judul}" onerror="this.style.display='none'" class="w-full sm:w-32 h-24 sm:h-20 object-cover rounded-xl border border-[#2A303C] bg-[#1A1E26] shrink-0" />`
              : ""
          }
          <div class="min-w-0 flex-1 space-y-1.5">
            <h4 class="text-xs sm:text-sm font-extrabold text-white leading-snug">
              ${judul}
            </h4>
            <p class="text-xs text-slate-300 leading-relaxed">
              ${ringkasan}
            </p>
            ${
              link
                ? `<div class="pt-1">
                    <a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 text-[11px] font-mono font-bold text-[#D4AF6A] hover:underline">
                      Baca Sumber Berita Pemicu ↗
                    </a>
                  </div>`
                : ""
            }
          </div>
        </div>
      </div>
    </div>
  `;
}

function clearIntradayVaultLocks() {
  try {
    localStorage.removeItem(LOCK_KEY_SCALP);
    localStorage.removeItem(LOCK_KEY_SCALP_V2);
  } catch (_) {}
}

function syncMarketShockGuardUI() {
  const morningShock = getMarketShockState("MORNING");
  const intradayShock = getMarketShockState("INTRADAY");
  const anyShock = morningShock.blocked || intradayShock.blocked;

  // 1. Top Global Macro Guard Banner
  const topBanner = document.getElementById("macro-guard-banner");
  if (topBanner) {
    if (anyShock) {
      const activeShock = morningShock.blocked ? morningShock : intradayShock;
      const tNews = activeShock.triggerNews || {};
      topBanner.className =
        "rounded-2xl p-4 sm:p-5 border border-rose-500/60 bg-rose-950/65 text-rose-100 space-y-1.5 animate-card shadow-xl";
      topBanner.innerHTML = `
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="px-2.5 py-0.5 rounded-md bg-rose-500/25 border border-rose-400/50 text-[10px] font-mono font-extrabold text-rose-200 uppercase">
            SHOCK HALT AKTIF • LEVEL ${escapeHtml(activeShock.shockLevel)}
          </span>
          <span class="text-[10px] font-mono text-rose-300 font-bold">TRADE PLAN MORNING & INTRADAY DITANGGUHKAN</span>
        </div>
        <p class="text-xs sm:text-sm font-extrabold text-white">
          Tidak bisa eksekusi trade plan, market sedang terguncang — ${escapeHtml(tNews.judul || "Sentimen Risiko Ekstrem Wall Street / Global")}
        </p>
      `;
      topBanner.classList.remove("hidden");
    } else if (String(newsState.regime || "").toUpperCase() === "DEFENSIVE") {
      topBanner.className =
        "rounded-2xl p-4 border border-amber-500/45 bg-amber-950/50 text-amber-100 space-y-1 animate-card";
      topBanner.innerHTML = `
        <span class="text-[10px] font-mono font-extrabold uppercase text-amber-300">MODE DEFENSIVE • PERHATIAN VOLATILITAS</span>
        <p class="text-xs text-amber-100 leading-relaxed">${escapeHtml(newsState.headline_utama || "Sentimen global cenderung berhati-hati. Gunakan ukuran posisi ketat.")}</p>
      `;
      topBanner.classList.remove("hidden");
    } else {
      topBanner.classList.add("hidden");
    }
  }

  // 2. Morning Flow Card & Signal List Guard
  const morningBox = document.getElementById("morning-shock-guard-box");
  const morningTopPicks = document.getElementById("box-rekomendasi-bpjs");
  const morningListSec = document.getElementById("morning-signals-section");
  const morningPill = document.getElementById("morning-mode-status-pill");
  const statValidEl = document.getElementById("stat-valid");
  const statValidSubEl = document.getElementById("stat-valid-sub");

  if (morningShock.blocked) {
    try {
      localStorage.removeItem(LOCK_KEY_BPJS);
    } catch (_) {}
    if (morningBox) {
      morningBox.innerHTML = buildShockGuardBannerHtml(morningShock, "MORNING FLOW");
      morningBox.classList.remove("hidden");
    }
    if (morningTopPicks) morningTopPicks.classList.add("hidden");
    if (morningListSec) morningListSec.classList.add("hidden");
    if (morningPill) {
      morningPill.textContent = "DIBLOKIR • MARKET SHOCK";
      morningPill.className =
        "px-2.5 py-0.5 rounded-lg bg-rose-500/20 border border-rose-400/50 text-[10px] font-mono font-extrabold text-rose-300";
    }
    if (statValidEl) statValidEl.textContent = "0";
    if (statValidSubEl) {
      statValidSubEl.textContent = "DIBLOKIR • SHOCK";
      statValidSubEl.className =
        "hidden sm:inline text-[10px] font-mono px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold";
    }
  } else {
    if (morningBox) {
      morningBox.classList.add("hidden");
      morningBox.innerHTML = "";
    }
    if (morningTopPicks) morningTopPicks.classList.remove("hidden");
    if (morningListSec) morningListSec.classList.remove("hidden");
    if (morningPill) {
      morningPill.textContent = "HANYA READY • CONFIDENCE ≥ 80";
      morningPill.className =
        "px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-400/40 text-[10px] font-mono font-extrabold text-emerald-300";
    }
    if (statValidSubEl) {
      statValidSubEl.textContent = "CONFIDENCE ≥ 80";
      statValidSubEl.className =
        "hidden sm:inline text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-bold";
    }
  }

  // 3. Intraday Momentum Card & Signal List Guard
  const intradayBox = document.getElementById("intraday-shock-guard-box");
  const intradayTopPicks = document.getElementById("box-rekomendasi-scalp");
  const intradayListSec = document.getElementById("intraday-signals-section");
  const intradayPill = document.getElementById("intraday-mode-status-pill");
  const scalpSessionBadge = document.getElementById("scalp-session-badge");
  const navBadgeScalp = document.getElementById("badge-scalp");

  if (intradayShock.blocked) {
    clearIntradayVaultLocks();
    if (intradayBox) {
      intradayBox.innerHTML = buildShockGuardBannerHtml(intradayShock, "INTRADAY MOMENTUM");
      intradayBox.classList.remove("hidden");
    }
    if (intradayTopPicks) intradayTopPicks.classList.add("hidden");
    if (intradayListSec) intradayListSec.classList.add("hidden");
    if (intradayPill) {
      intradayPill.textContent = "DIBLOKIR • MARKET SHOCK";
      intradayPill.className =
        "px-2.5 py-0.5 rounded-lg bg-rose-500/20 border border-rose-400/50 text-[10px] font-mono font-extrabold text-rose-300";
    }
    if (scalpSessionBadge) {
      scalpSessionBadge.textContent = "TRADE PLAN DIBLOKIR • SHOCK";
      scalpSessionBadge.className =
        "px-3 py-1 rounded-xl text-[10px] font-mono font-bold bg-rose-500/20 text-rose-300 border border-rose-400/50";
    }
    if (navBadgeScalp) {
      navBadgeScalp.textContent = "DIBLOKIR";
      navBadgeScalp.className =
        "px-2 py-0.5 rounded-md bg-rose-500/20 text-[10px] font-mono font-bold text-rose-300 border border-rose-400/40";
    }
  } else {
    if (intradayBox) {
      intradayBox.classList.add("hidden");
      intradayBox.innerHTML = "";
    }
    if (intradayTopPicks) intradayTopPicks.classList.remove("hidden");
    if (intradayListSec) intradayListSec.classList.remove("hidden");
    if (intradayPill) {
      intradayPill.textContent = "HANYA READY • CONFIDENCE ≥ 80";
      intradayPill.className =
        "px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-400/40 text-[10px] font-mono font-extrabold text-emerald-300";
    }
    if (scalpSessionBadge) {
      scalpSessionBadge.textContent = scalpState.session_label || scalpState.status_sesi || "STANDBY";
      scalpSessionBadge.className =
        "px-3 py-1 rounded-xl text-[10px] font-mono font-bold bg-[#D4AF6A]/15 text-[#D4AF6A] border border-[#D4AF6A]/35";
    }
    if (navBadgeScalp) {
      navBadgeScalp.textContent = "READY • ≥80";
      navBadgeScalp.className =
        "px-2 py-0.5 rounded-md bg-emerald-500/15 text-[10px] font-mono font-bold text-emerald-300 border border-emerald-400/30";
    }
  }
}

/* ----------------------------------------------------------------------------
   3. SCREEN & AUTHENTICATION FLOW (NOMOR HP + EMAIL + PASSWORD)
   ---------------------------------------------------------------------------- */
function tampilkanLayar(screenName) {
  const boot = document.getElementById("boot-loader");
  const authGate = document.getElementById("auth-gate");
  const mainApp = document.getElementById("main-app");

  if (screenName === "app") {
    if (authGate) authGate.classList.add("hidden");
    if (mainApp) {
      mainApp.classList.remove("hidden");
      mainApp.classList.add("flex");
    }
    if (boot) boot.classList.add("hidden");
    if (typeof window.tampilkanTermsJikaBelum === "function") {
      window.tampilkanTermsJikaBelum();
    }
  } else if (screenName === "auth") {
    if (mainApp) {
      mainApp.classList.add("hidden");
      mainApp.classList.remove("flex");
    }
    if (authGate) authGate.classList.remove("hidden");
    if (boot) boot.classList.add("hidden");
  } else {
    if (authGate) authGate.classList.add("hidden");
    if (mainApp) mainApp.classList.add("hidden");
    if (boot) boot.classList.remove("hidden");
  }
}

function tampilkanAuthState(stateName) {
  const loginBox = document.getElementById("auth-state-login");
  const revokedBox = document.getElementById("auth-state-revoked");
  const expiredBox = document.getElementById("auth-state-expired");
  if (loginBox) loginBox.classList.toggle("hidden", stateName !== "login");
  if (revokedBox) revokedBox.classList.toggle("hidden", stateName !== "revoked");
  if (expiredBox) expiredBox.classList.toggle("hidden", stateName !== "expired");
}

function setAuthTab(mode) {
  currentAuthMode = mode === "daftar" ? "daftar" : "login";
  sembunyikanErrorAuth();

  const tabLogin = document.getElementById("tab-auth-login");
  const tabDaftar = document.getElementById("tab-auth-daftar");
  const grpNama = document.getElementById("group-auth-nama");
  const grpEmail = document.getElementById("group-auth-email");
  const subtitle = document.getElementById("auth-mode-subtitle");
  const submitText = document.getElementById("btn-auth-submit-text");
  const switchHint = document.getElementById("auth-switch-hint");

  if (currentAuthMode === "daftar") {
    if (tabDaftar) {
      tabDaftar.className = "py-2.5 px-3 rounded-xl text-xs font-extrabold bg-[#D4AF6A] text-[#12151A] shadow transition";
    }
    if (tabLogin) {
      tabLogin.className = "py-2.5 px-3 rounded-xl text-xs font-bold text-slate-400 hover:text-white transition";
    }
    if (grpNama) grpNama.classList.remove("hidden");
    if (grpEmail) grpEmail.classList.remove("hidden");
    if (subtitle) {
      subtitle.innerHTML =
        'Buat akun baru menggunakan <strong class="text-[#D4AF6A]">Nama Lengkap</strong>, <strong class="text-[#D4AF6A]">Email</strong>, <strong class="text-[#D4AF6A]">Nomor HP</strong>, dan <strong class="text-[#D4AF6A]">Password</strong>.';
    }
    if (submitText) submitText.textContent = "Daftar & Masuk ke Aplikasi";
    if (switchHint) {
      switchHint.innerHTML =
        'Sudah punya akun? <button type="button" onclick="setAuthTab(\'login\')" class="text-[#D4AF6A] font-bold hover:underline">Masuk di sini</button>';
    }
  } else {
    if (tabLogin) {
      tabLogin.className = "py-2.5 px-3 rounded-xl text-xs font-extrabold bg-[#D4AF6A] text-[#12151A] shadow transition";
    }
    if (tabDaftar) {
      tabDaftar.className = "py-2.5 px-3 rounded-xl text-xs font-bold text-slate-400 hover:text-white transition";
    }
    if (grpNama) grpNama.classList.add("hidden");
    if (grpEmail) grpEmail.classList.add("hidden");
    if (subtitle) {
      subtitle.innerHTML =
        'Masuk menggunakan <strong class="text-[#D4AF6A]">Nomor HP</strong> (atau Email) dan <strong class="text-[#D4AF6A]">Password</strong> yang sudah terdaftar.';
    }
    if (submitText) submitText.textContent = "Masuk ke Aplikasi";
    if (switchHint) {
      switchHint.innerHTML =
        'Belum punya akun? <button type="button" onclick="setAuthTab(\'daftar\')" class="text-[#D4AF6A] font-bold hover:underline">Daftar sekarang</button>';
    }
  }
}

function tampilkanErrorAuth(msg) {
  const box = document.getElementById("auth-error-box");
  const txt = document.getElementById("auth-error-text");
  if (txt) txt.textContent = msg;
  if (box) box.classList.remove("hidden");
}

function sembunyikanErrorAuth() {
  const box = document.getElementById("auth-error-box");
  if (box) box.classList.add("hidden");
}

function toggleAuthPasswordVisibility() {
  const input = document.getElementById("auth-input-password");
  const eyeOpen = document.getElementById("icon-eye-open");
  const eyeClosed = document.getElementById("icon-eye-closed");
  if (!input) return;
  const isPwd = input.type === "password";
  input.type = isPwd ? "text" : "password";
  if (eyeOpen) eyeOpen.classList.toggle("hidden", isPwd);
  if (eyeClosed) eyeClosed.classList.toggle("hidden", !isPwd);
}

async function submitAuthForm() {
  sembunyikanErrorAuth();
  if (!auth || !db) {
    tampilkanErrorAuth("Koneksi layanan autentikasi belum siap. Muat ulang halaman.");
    return;
  }

  const rawHp = (document.getElementById("auth-input-hp")?.value || "").trim();
  const rawPass = document.getElementById("auth-input-password")?.value || "";
  const rawNama = (document.getElementById("auth-input-nama")?.value || "").trim();
  const rawEmail = (document.getElementById("auth-input-email")?.value || "").trim().toLowerCase();

  const btn = document.getElementById("btn-auth-submit");
  const btnTxt = document.getElementById("btn-auth-submit-text");
  const origLabel = btnTxt ? btnTxt.textContent : "Proses...";

  const setLoading = (loading) => {
    if (btn) btn.disabled = loading;
    if (btnTxt) btnTxt.textContent = loading ? "Memproses..." : origLabel;
  };

  if (currentAuthMode === "daftar") {
    if (rawNama.length < 2) {
      tampilkanErrorAuth("Nama lengkap wajib diisi minimal 2 karakter.");
      return;
    }
    if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      tampilkanErrorAuth("Masukkan alamat email yang valid.");
      return;
    }
    const hpNorm = normalizePhone(rawHp);
    if (hpNorm.length < 9 || hpNorm.length > 15) {
      tampilkanErrorAuth("Masukkan nomor HP / WhatsApp yang valid (9–15 digit).");
      return;
    }
    if (rawPass.length < 6) {
      tampilkanErrorAuth("Password wajib minimal 6 karakter.");
      return;
    }

    setLoading(true);
    try {
      const hpSnap = await db.ref(rtdbPath(`phone_lookup/${hpNorm}`)).once("value");
      if (hpSnap.exists()) {
        setLoading(false);
        tampilkanErrorAuth("Nomor HP ini sudah terdaftar. Silakan pindah ke tab Login.");
        return;
      }

      const cred = await auth.createUserWithEmailAndPassword(rawEmail, rawPass);
      const user = cred.user;
      if (user && user.updateProfile) {
        await user.updateProfile({ displayName: rawNama }).catch(() => {});
      }

      const nowIso = new Date().toISOString();
      const isOwner = rawEmail === ADMIN_EMAIL.toLowerCase();
      const profileData = {
        uid: user.uid,
        nama: rawNama,
        email: rawEmail,
        no_hp: hpNorm,
        role: isOwner ? "ADMIN" : "MEMBER",
        status: "ACTIVE",
        revoked: false,
        created_at: nowIso,
        last_login: nowIso
      };

      await db.ref(rtdbPath(`users/${user.uid}`)).set(profileData);
      await db.ref(rtdbPath(`phone_lookup/${hpNorm}`)).set({
        uid: user.uid,
        email: rawEmail,
        nama: rawNama
      });
    } catch (err) {
      setLoading(false);
      const code = err?.code || "";
      if (code === "auth/email-already-in-use") {
        tampilkanErrorAuth("Email ini sudah terdaftar. Silakan masuk melalui tab Login.");
      } else if (code === "auth/weak-password") {
        tampilkanErrorAuth("Password terlalu lemah. Gunakan minimal 6 karakter.");
      } else {
        tampilkanErrorAuth(err?.message || "Gagal mendaftarkan akun.");
      }
    }
    return;
  }

  // MODE LOGIN
  if (!rawHp) {
    tampilkanErrorAuth("Masukkan Nomor HP atau Email yang terdaftar.");
    return;
  }
  if (!rawPass) {
    tampilkanErrorAuth("Masukkan Password Anda.");
    return;
  }

  setLoading(true);
  try {
    let loginEmail = "";
    if (rawHp.includes("@")) {
      loginEmail = rawHp.toLowerCase();
    } else {
      const hpNorm = normalizePhone(rawHp);
      if (hpNorm.length < 9) {
        setLoading(false);
        tampilkanErrorAuth("Nomor HP tidak valid.");
        return;
      }
      const lookupSnap = await db.ref(rtdbPath(`phone_lookup/${hpNorm}`)).once("value");
      if (lookupSnap.exists() && lookupSnap.val()?.email) {
        loginEmail = String(lookupSnap.val().email).toLowerCase();
      } else {
        loginEmail = phoneToSyntheticEmail(hpNorm);
      }
    }

    await auth.signInWithEmailAndPassword(loginEmail, rawPass);
  } catch (err) {
    setLoading(false);
    const code = err?.code || "";
    if (
      code === "auth/user-not-found" ||
      code === "auth/wrong-password" ||
      code === "auth/invalid-credential"
    ) {
      tampilkanErrorAuth("Nomor HP / Email atau Password salah. Silakan periksa kembali.");
    } else if (code === "auth/too-many-requests") {
      tampilkanErrorAuth("Terlalu banyak percobaan login. Tunggu beberapa saat lalu coba lagi.");
    } else {
      tampilkanErrorAuth(err?.message || "Gagal masuk ke aplikasi.");
    }
  }
}

async function verifikasiDanMasukApp(user) {
  currentUser = user;
  const emailLower = String(user.email || "").toLowerCase();
  isAdminUser = emailLower === ADMIN_EMAIL.toLowerCase();

  let profile = {
    uid: user.uid,
    nama: user.displayName || emailLower.split("@")[0] || "Pengguna",
    email: user.email || "-",
    no_hp: "-",
    role: isAdminUser ? "ADMIN" : "MEMBER",
    status: "ACTIVE",
    revoked: false
  };

  try {
    const snap = await db.ref(rtdbPath(`users/${user.uid}`)).once("value");
    if (snap.exists()) {
      profile = Object.assign({}, profile, snap.val());
    } else {
      await db.ref(rtdbPath(`users/${user.uid}`)).set(
        Object.assign({}, profile, {
          created_at: new Date().toISOString(),
          last_login: new Date().toISOString()
        })
      );
    }
    await db.ref(rtdbPath(`users/${user.uid}/last_login`)).set(new Date().toISOString()).catch(() => {});
  } catch (_) {}

  currentUserProfile = profile;

  if (!isAdminUser && (profile.revoked === true || String(profile.status || "").toUpperCase() === "REVOKED")) {
    const revEmail = document.getElementById("revoked-user-email");
    if (revEmail) revEmail.textContent = profile.email || profile.no_hp || "-";
    tampilkanAuthState("revoked");
    tampilkanLayar("auth");
    return;
  }

  terapkanProfilKeUI(profile);
  tampilkanLayar("app");
  mulaiListenersFirebase();
  sinkronkanLiveMarketClient();
  if (liveSyncTimer) clearInterval(liveSyncTimer);
  liveSyncTimer = setInterval(sinkronkanLiveMarketClient, 45000);
}

function memastikanMobileAdminPill() {
  let pill = document.getElementById("mobile-admin-pill");
  if (!pill) {
    const profileBtn = document.querySelector("header button[onclick*='bukaModalProfil']");
    if (profileBtn && profileBtn.parentElement) {
      pill = document.createElement("button");
      pill.id = "mobile-admin-pill";
      pill.type = "button";
      pill.onclick = () => gantiMenu("admin");
      pill.className =
        "hidden lg:hidden items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#D4AF6A]/15 border border-[#D4AF6A]/45 text-[11px] font-mono font-extrabold text-[#D4AF6A] hover:bg-[#D4AF6A]/25 transition";
      pill.textContent = "ADMIN";
      profileBtn.parentElement.insertBefore(pill, profileBtn);
    }
  }
  if (pill) {
    pill.classList.toggle("hidden", !isAdminUser);
    if (isAdminUser) pill.classList.add("inline-flex");
    else pill.classList.remove("inline-flex");
  }
}

function terapkanProfilKeUI(profile) {
  const nama = profile.nama || "Pengguna";
  const initial = nama.trim().charAt(0).toUpperCase() || "U";

  const navAvatar = document.getElementById("navbar-avatar-dot");
  const navName = document.getElementById("navbar-profile-name");
  const modalAvatar = document.getElementById("profile-avatar-initial");
  const modalNama = document.getElementById("profile-modal-nama");
  const modalRole = document.getElementById("profile-modal-role");
  const modalLabel = document.getElementById("logged-user-label");
  const modalEmail = document.getElementById("profile-modal-email");
  const modalStatus = document.getElementById("profile-modal-status");

  if (navAvatar) navAvatar.textContent = initial;
  if (navName) navName.textContent = nama.split(" ")[0];
  if (modalAvatar) modalAvatar.textContent = initial;
  if (modalNama) modalNama.textContent = nama;
  if (modalRole) modalRole.textContent = isAdminUser ? "ADMIN OWNER" : "MEMBER";
  if (modalLabel) modalLabel.textContent = profile.no_hp && profile.no_hp !== "-" ? `HP: ${profile.no_hp}` : profile.email;
  if (modalEmail) modalEmail.textContent = profile.email || "-";
  if (modalStatus) modalStatus.textContent = isAdminUser ? "Owner Unlimited" : "Aktif";

  const adminElements = [
    "btn-admin-settings",
    "nav-admin",
    "admin-sidebar-card",
    "admin-only-modal-panel",
    "mobile-admin-pill"
  ];
  adminElements.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("hidden", !isAdminUser);
  });
  memastikanMobileAdminPill();
}

function logoutGoogle() {
  hentikanListenersFirebase();
  if (liveSyncTimer) {
    clearInterval(liveSyncTimer);
    liveSyncTimer = null;
  }
  currentUser = null;
  currentUserProfile = null;
  isAdminUser = false;
  if (auth) {
    auth.signOut().catch(() => {});
  }
  tampilkanAuthState("login");
  tampilkanLayar("auth");
}

function hubungiAdminWA(topik = "bantuan") {
  const userIdent = currentUserProfile?.email || currentUserProfile?.no_hp || "-";
  const text = encodeURIComponent(
    `Halo Admin STAR GROUP (CypherFlow), saya butuh ${topik} untuk akun saya (${userIdent}).`
  );
  window.open(`https://wa.me/${ADMIN_WA_NUMBER}?text=${text}`, "_blank", "noopener");
}

/* ----------------------------------------------------------------------------
   4. FIREBASE REALTIME LISTENERS & SIGNAL LOCK CACHE
   ---------------------------------------------------------------------------- */
function hentikanListenersFirebase() {
  activeListeners.forEach(({ ref, event, fn }) => {
    try {
      ref.off(event, fn);
    } catch (_) {}
  });
  activeListeners = [];
}

function daftarListener(subpath, cb) {
  if (!db) return;
  const fullPath = rtdbPath(subpath);
  const ref = db.ref(fullPath);
  const fn = (snap) => {
    try {
      cb(snap.val());
    } catch (e) {
      console.error("Listener error on", fullPath, e);
    }
  };
  ref.on("value", fn);
  activeListeners.push({ ref, event: "value", fn });
}

function saveSignalLock(storageKey, payload) {
  try {
    if (!payload || isObjectShockBlocked(payload)) return;
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        date: getTodayWibDateStr(),
        payload
      })
    );
  } catch (_) {}
}

function loadSignalLock(storageKey) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.date === getTodayWibDateStr() && parsed.payload) {
      return parsed.payload;
    }
    localStorage.removeItem(storageKey);
  } catch (_) {}
  return null;
}

function mulaiListenersFirebase() {
  hentikanListenersFirebase();

  // 1. Morning Flow (/bpjs_signals)
  daftarListener("bpjs_signals", (val) => {
    if (!val || typeof val !== "object") return;
    const blocked = isObjectShockBlocked(val);
    appState.block_signals = blocked;
    appState.shock_halt = blocked;
    appState.shock_level = String(val.shock_level || val.severity || (blocked ? "EXTREME" : "NORMAL")).toUpperCase();
    appState.shock_headline = val.shock_headline || "";
    appState.shock_reason = val.shock_reason || "";
    appState.shock_source = val.shock_source || "";
    appState.shock_summary = val.shock_summary || "";
    appState.shock_link = val.shock_link || "";
    appState.shock_image = val.shock_image || "";
    appState.shock_time = val.shock_time || val.updated_at || "";
    appState.trigger_news = val.trigger_news || val.berita_pemicu || null;

    if (blocked) {
      appState.daftar_sinyal = [];
      try {
        localStorage.removeItem(LOCK_KEY_BPJS);
      } catch (_) {}
    } else {
      let list = Array.isArray(val.daftar_sinyal) ? val.daftar_sinyal.filter(Boolean) : [];
      if (list.length === 0) {
        const locked = loadSignalLock(LOCK_KEY_BPJS);
        if (locked && Array.isArray(locked.daftar_sinyal)) list = locked.daftar_sinyal;
      } else {
        saveSignalLock(LOCK_KEY_BPJS, { daftar_sinyal: list });
      }
      appState.daftar_sinyal = list;
    }

    appState.kandidat_20 = Array.isArray(val.kandidat_20) ? val.kandidat_20.filter(Boolean) : [];
    appState.tanggal_bursa = val.tanggal_bursa || appState.tanggal_bursa;
    appState.alasan_seleksi = val.alasan_seleksi || appState.alasan_seleksi;

    perbaruiTampilanSinyal();
    renderFunnel();
    syncMarketShockGuardUI();
    if (isAdminUser) renderAdminMonitor();
  });

  // 2. Intraday Momentum (/scalping_signals)
  daftarListener("scalping_signals", (val) => {
    if (!val) return;
    if (Array.isArray(val)) {
      scalpState.block_signals = false;
      scalpState.shock_halt = false;
      scalpState.daftar_scalping = val.filter(Boolean);
    } else if (typeof val === "object") {
      const blocked = isObjectShockBlocked(val);
      scalpState.block_signals = blocked;
      scalpState.shock_halt = blocked;
      scalpState.shock_level = String(val.shock_level || val.severity || (blocked ? "EXTREME" : "NORMAL")).toUpperCase();
      scalpState.shock_headline = val.shock_headline || "";
      scalpState.shock_reason = val.shock_reason || "";
      scalpState.shock_source = val.shock_source || "";
      scalpState.shock_summary = val.shock_summary || "";
      scalpState.shock_link = val.shock_link || "";
      scalpState.shock_image = val.shock_image || "";
      scalpState.shock_time = val.shock_time || val.updated_at || "";
      scalpState.trigger_news = val.trigger_news || val.berita_pemicu || null;
      scalpState.tanggal = val.tanggal || val.tanggal_bursa || scalpState.tanggal || getTodayWibDateStr();
      scalpState.status_sesi = val.status_sesi || val.session_label || scalpState.status_sesi;
      scalpState.session_code = val.session_code || val.kode_sesi || scalpState.session_code;
      scalpState.session_label = val.session_label || val.status_sesi || scalpState.session_label;
      scalpState.updated_at = val.updated_at || val.updated_wib || scalpState.updated_at;
      scalpState.updated_wib = val.updated_wib || val.updated_at || scalpState.updated_wib;

      if (blocked) {
        scalpState.daftar_scalping = [];
        clearIntradayVaultLocks();
      } else {
        let list =
          (Array.isArray(val.daftar_scalping) && val.daftar_scalping) ||
          (Array.isArray(val.daftar_sinyal) && val.daftar_sinyal) ||
          (Array.isArray(val.signals) && val.signals) ||
          [];
        list = list.filter(Boolean);
        if (list.length === 0) {
          const locked = loadSignalLock(LOCK_KEY_SCALP);
          if (locked && Array.isArray(locked.daftar_scalping)) list = locked.daftar_scalping;
        } else {
          saveSignalLock(LOCK_KEY_SCALP, { daftar_scalping: list });
        }
        scalpState.daftar_scalping = list;
      }
    }

    perbaruiTampilanScalping();
    syncMarketShockGuardUI();
    if (isAdminUser) renderAdminMonitor();
  });

  // 3. Catalyst & Accum / Investment (/investment_signals)
  daftarListener("investment_signals", (val) => {
    if (!val) return;
    if (Array.isArray(val)) {
      const cleanList = val.filter(Boolean);
      investmentState.daftar_investment = cleanList;
      investmentState.daftar_sinyal = cleanList;
    } else if (typeof val === "object") {
      investmentState.status_sesi = val.status_sesi || investmentState.status_sesi;
      investmentState.tanggal_bursa = val.tanggal_bursa || val.tanggal || investmentState.tanggal_bursa;
      investmentState.updated_at = val.updated_at || val.updated_wib || investmentState.updated_at;
      investmentState.updated_wib = val.updated_wib || val.updated_at || investmentState.updated_wib;

      let list =
        (Array.isArray(val.daftar_investment) && val.daftar_investment) ||
        (Array.isArray(val.daftar_sinyal) && val.daftar_sinyal) ||
        (Array.isArray(val.signals) && val.signals) ||
        [];
      list = list.filter(Boolean);
      if (list.length === 0) {
        const locked = loadSignalLock(LOCK_KEY_INV);
        if (locked && Array.isArray(locked.daftar_investment)) list = locked.daftar_investment;
      } else {
        saveSignalLock(LOCK_KEY_INV, { daftar_investment: list });
      }
      investmentState.daftar_investment = list;
      investmentState.daftar_sinyal = list;
    }

    perbaruiTampilanInvestment();
    if (isAdminUser) renderAdminMonitor();
  });

  // 4. Berita & Makro (/bpjs_news)
  daftarListener("bpjs_news", (val) => {
    if (!val || typeof val !== "object") return;
    const blocked = isObjectShockBlocked(val);
    newsState.berita_valid = Array.isArray(val.berita_valid) ? val.berita_valid.filter(Boolean) : [];
    newsState.regime = val.regime || "NORMAL";
    newsState.headline_utama = val.headline_utama || newsState.headline_utama;
    newsState.ringkasan_makro = val.ringkasan_makro || newsState.ringkasan_makro;
    newsState.block_signals = blocked;
    newsState.shock_halt = blocked;
    newsState.shock_level = String(val.shock_level || val.severity || (blocked ? "EXTREME" : "NORMAL")).toUpperCase();
    newsState.shock_headline = val.shock_headline || "";
    newsState.shock_reason = val.shock_reason || "";
    newsState.shock_source = val.shock_source || "";
    newsState.shock_summary = val.shock_summary || "";
    newsState.shock_link = val.shock_link || "";
    newsState.shock_image = val.shock_image || "";
    newsState.shock_time = val.shock_time || val.last_news_sync || "";
    newsState.trigger_news = val.trigger_news || val.berita_pemicu || null;
    newsState.last_news_sync = val.last_news_sync || "-";

    // Terapkan macro quotes dari Firebase bila tersedia
    if (val.quotes && typeof val.quotes === "object") {
      ["ihsg", "usdidr", "gold", "oil", "nikkei"].forEach((k) => {
        if (val.quotes[k] && Number(val.quotes[k].price) > 0) {
          macroQuoteState[k].price = Number(val.quotes[k].price);
          macroQuoteState[k].pct = Number(val.quotes[k].pct || 0);
        }
      });
      renderMacroStrip();
    }

    renderBerita();
    perbaruiTampilanSinyal();
    perbaruiTampilanScalping();
    syncMarketShockGuardUI();
    if (isAdminUser) renderAdminMonitor();
  });

  // 5. Dedicated Macro Guard Node (/macro_guard)
  daftarListener("macro_guard", (val) => {
    if (!val || typeof val !== "object") {
      macroGuardState.block_signals = false;
      macroGuardState.shock_halt = false;
      macroGuardState.shock_level = "NORMAL";
      macroGuardState.trigger_news = null;
    } else {
      const blocked = isObjectShockBlocked(val);
      macroGuardState.block_signals = blocked;
      macroGuardState.shock_halt = blocked;
      macroGuardState.shock_level = String(val.shock_level || val.severity || (blocked ? "EXTREME" : "NORMAL")).toUpperCase();
      macroGuardState.shock_headline = val.shock_headline || "";
      macroGuardState.shock_reason = val.shock_reason || "";
      macroGuardState.shock_source = val.shock_source || "";
      macroGuardState.shock_summary = val.shock_summary || "";
      macroGuardState.shock_link = val.shock_link || "";
      macroGuardState.shock_image = val.shock_image || "";
      macroGuardState.shock_time = val.shock_time || val.updated_at || "";
      macroGuardState.trigger_news = val.trigger_news || val.berita_pemicu || null;
    }
    syncMarketShockGuardUI();
  });

  // 6. Optional Live Macro Quotes Node (/macro_quotes)
  daftarListener("macro_quotes", (val) => {
    if (!val || typeof val !== "object") return;
    ["ihsg", "usdidr", "gold", "oil", "nikkei"].forEach((k) => {
      if (val[k] && Number(val[k].price) > 0) {
        macroQuoteState[k].price = Number(val[k].price);
        macroQuoteState[k].pct = Number(val[k].pct || 0);
      }
    });
    renderMacroStrip();
  });

  // 7. Log Performa Historis (/signal_history)
  daftarListener("signal_history", (val) => {
    if (!val) {
      historyState.items = [];
    } else if (Array.isArray(val)) {
      historyState.items = val.filter(Boolean);
    } else if (typeof val === "object") {
      historyState.items = Object.keys(val)
        .map((k) => Object.assign({ id: k }, val[k]))
        .filter((x) => x && typeof x === "object");
    }
    historyState.items.sort((a, b) =>
      String(b.timestamp || b.tanggal || "").localeCompare(String(a.timestamp || a.tanggal || ""))
    );
    renderHistory();
  });

  // 8. Admin Telemetry & Users (Owner Only)
  if (isAdminUser) {
    daftarListener("users", (val) => {
      if (!val || typeof val !== "object") {
        adminState.users = [];
      } else {
        adminState.users = Object.keys(val).map((uid) => Object.assign({ uid }, val[uid]));
      }
      renderAdminMonitor();
    });

    daftarListener("user_feedback", (val) => {
      if (!val || typeof val !== "object") {
        adminState.feedbacks = [];
      } else {
        adminState.feedbacks = Object.keys(val)
          .map((id) => Object.assign({ id }, val[id]))
          .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      }
      renderAdminMonitor();
    });

    daftarListener("system_errors", (val) => {
      if (!val || typeof val !== "object") {
        adminState.errors = [];
      } else {
        adminState.errors = Object.keys(val)
          .map((id) => Object.assign({ id }, val[id]))
          .sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
      }
      renderAdminMonitor();
    });

    daftarListener("system_telemetry", (val) => {
      if (val && typeof val === "object") {
        adminState.telemetry = Object.assign({}, adminState.telemetry, val);
        renderAdminMonitor();
      }
    });
  }
}

/* ----------------------------------------------------------------------------
   5. NAVIGATION, FILTERS & MODAL CONTROLS
   ---------------------------------------------------------------------------- */
function gantiMenu(menu) {
  activeMenu = menu;
  const views = ["sinyal", "scalping", "investment", "history", "berita", "funnel", "admin"];
  views.forEach((v) => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.classList.toggle("hidden", v !== menu);

    const navBtn = document.getElementById(`nav-${v}`);
    if (navBtn) {
      if (v === menu) {
        navBtn.classList.add("border-[#D4AF6A]", "bg-[#222732]", "text-[#D4AF6A]");
        navBtn.classList.remove("border-transparent", "text-slate-300");
      } else {
        navBtn.classList.remove("border-[#D4AF6A]", "bg-[#222732]", "text-[#D4AF6A]");
        navBtn.classList.add("border-transparent", "text-slate-300");
      }
    }
  });

  if (menu === "sinyal" || menu === "scalping") {
    syncMarketShockGuardUI();
  } else if (menu === "investment") {
    perbaruiTampilanInvestment();
  } else if (menu === "admin" && isAdminUser) {
    renderAdminMonitor();
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function setFilterHarga(maxPx) {
  maxHargaFilter = Math.max(0, Number(maxPx) || 0);
  const labelText = maxHargaFilter > 0 ? `Filter: ≤ ${formatRupiah(maxHargaFilter)}` : "Filter: Semua Harga";

  ["label-aktif-harga-bpjs", "label-aktif-harga-scalp", "label-aktif-harga-inv"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = labelText;
  });

  ["input-max-harga-bpjs", "input-max-harga-scalp", "input-max-harga-inv"].forEach((id) => {
    const inp = document.getElementById(id);
    if (inp) inp.value = maxHargaFilter > 0 ? String(maxHargaFilter) : "";
  });

  document.querySelectorAll(".price-preset-btn").forEach((btn) => {
    const val = Number(btn.getAttribute("data-price-btn") || 0);
    if (val === maxHargaFilter) {
      btn.className =
        "price-preset-btn shrink-0 rounded-xl px-3.5 py-2 text-xs font-extrabold bg-[#D4AF6A] text-[#12151A] border border-[#D4AF6A] transition";
    } else {
      btn.className =
        "price-preset-btn shrink-0 rounded-xl px-3.5 py-2 text-xs font-semibold bg-[#222732] hover:bg-[#2A303C] text-slate-200 border border-[#2A303C] transition";
    }
  });

  if (typeof window.renderKartu === "function") window.renderKartu();
  if (typeof window.renderScalping === "function") window.renderScalping();
  if (typeof window.renderInvestment === "function") window.renderInvestment();
}

function onInputMaxHarga(val) {
  maxHargaFilter = Math.max(0, Number(val) || 0);
  const labelText = maxHargaFilter > 0 ? `Filter: ≤ ${formatRupiah(maxHargaFilter)}` : "Filter: Semua Harga";
  ["label-aktif-harga-bpjs", "label-aktif-harga-scalp", "label-aktif-harga-inv"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = labelText;
  });
  if (typeof window.renderKartu === "function") window.renderKartu();
  if (typeof window.renderScalping === "function") window.renderScalping();
  if (typeof window.renderInvestment === "function") window.renderInvestment();
}

function bukaModalProfil() {
  const m = document.getElementById("modal-user-profile");
  if (m) m.classList.remove("hidden");
}

function tutupModalProfil() {
  const m = document.getElementById("modal-user-profile");
  if (m) m.classList.add("hidden");
}

function bukaModalKritikSaran() {
  const senderName = document.getElementById("fb-sender-name");
  const senderContact = document.getElementById("fb-sender-contact");
  if (senderName) senderName.textContent = currentUserProfile?.nama || "Pengguna";
  if (senderContact) senderContact.textContent = `${currentUserProfile?.email || "-"} • ${currentUserProfile?.no_hp || "-"}`;
  const m = document.getElementById("modal-kritik-saran");
  if (m) m.classList.remove("hidden");
}

function tutupModalKritikSaran() {
  const m = document.getElementById("modal-kritik-saran");
  if (m) m.classList.add("hidden");
}

async function kirimKritikSaran() {
  const kat = document.getElementById("feedback-kategori")?.value || "Saran Fitur";
  const pesanEl = document.getElementById("feedback-pesan");
  const pesan = (pesanEl?.value || "").trim();
  if (pesan.length < 5) {
    showToast("Tulis kritik & saran minimal 5 karakter.", "error");
    return;
  }
  if (!db) {
    showToast("Database belum terhubung.", "error");
    return;
  }
  try {
    await db.ref(rtdbPath("user_feedback")).push({
      uid: currentUser?.uid || "-",
      nama: currentUserProfile?.nama || "Pengguna",
      email: currentUserProfile?.email || "-",
      no_hp: currentUserProfile?.no_hp || "-",
      kategori: kat,
      pesan,
      created_at: new Date().toISOString()
    });
    if (pesanEl) pesanEl.value = "";
    tutupModalKritikSaran();
    showToast("Terima kasih! Masukan Anda terkirim ke Admin.", "success");
  } catch (err) {
    showToast("Gagal mengirim masukan: " + (err?.message || "Error"), "error");
  }
}

function bukaModalSettings() {
  const m = document.getElementById("modal-settings");
  if (m) m.classList.remove("hidden");
}

function tutupModalSettings() {
  const m = document.getElementById("modal-settings");
  if (m) m.classList.add("hidden");
}

function bukaModalInstall() {
  const m = document.getElementById("modal-install-pwa");
  if (m) m.classList.remove("hidden");
}

function tutupModalInstall() {
  const m = document.getElementById("modal-install-pwa");
  if (m) m.classList.add("hidden");
}

async function triggerInstallPWA() {
  const promptEvent = deferredPrompt || window.__deferredInstallPrompt;
  if (promptEvent && typeof promptEvent.prompt === "function") {
    promptEvent.prompt();
    const res = await promptEvent.userChoice.catch(() => null);
    if (res && res.outcome === "accepted") {
      deferredPrompt = null;
      window.__deferredInstallPrompt = null;
      showToast("CypherFlow sedang dipasang ke layar utama.", "success");
      return;
    }
  }
  bukaModalInstall();
}

function jalankanNativePrompt() {
  tutupModalInstall();
  triggerInstallPWA();
}

/* ----------------------------------------------------------------------------
   6. MACRO STRIP & BERITA RENDERERS
   ---------------------------------------------------------------------------- */
function renderMacroStrip() {
  const strip = document.getElementById("macro-strip");
  if (!strip) return;
  const keys = ["ihsg", "usdidr", "gold", "oil", "nikkei"];
  strip.innerHTML = keys
    .map((k) => {
      const item = macroQuoteState[k];
      const hasPx = Number(item.price) > 0;
      const pxText = hasPx
        ? `${item.prefix}${Number(item.price).toLocaleString("id-ID", { maximumFractionDigits: 2 })}`
        : "Memuat...";
      const pctCls = getPctClass(item.pct);
      return `
        <div class="shrink-0 min-w-[138px] lg:min-w-0 bg-[#1A1E26] border border-[#2A303C] rounded-xl px-3 py-2.5 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <span class="text-[10px] font-mono font-bold text-slate-400 block truncate">${escapeHtml(item.label)}</span>
            <strong class="text-xs font-mono font-extrabold text-white tabular-nums block mt-0.5">${escapeHtml(pxText)}</strong>
          </div>
          <span class="text-[10px] font-mono font-bold ${pctCls} tabular-nums shrink-0">${hasPx ? formatPersen(item.pct) : "-"}</span>
        </div>
      `;
    })
    .join("");
}

async function fetchYahooQuote(symbol) {
  const targetUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=1d`;
  const gateways = [
    `https://corsproxy.io/?${encodeURIComponent(targetUrl)}`,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`
  ];

  for (const proxyUrl of gateways) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 6000) : null;
    try {
      const res = await fetch(proxyUrl, controller ? { signal: controller.signal } : undefined);
      if (timer) clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      const meta = data?.chart?.result?.[0]?.meta;
      if (!meta || !meta.regularMarketPrice) continue;
      const price = Number(meta.regularMarketPrice);
      const prev = Number(meta.chartPreviousClose || meta.previousClose || price);
      const pct = prev > 0 ? ((price - prev) / prev) * 100 : 0;
      return { price, pct };
    } catch (_) {
      if (timer) clearTimeout(timer);
    }
  }
  return null;
}

async function sinkronkanLiveMarketClient() {
  const pairs = [
    ["ihsg", "^JKSE"],
    ["usdidr", "IDR=X"],
    ["gold", "GC=F"],
    ["oil", "CL=F"],
    ["nikkei", "^N225"]
  ];
  await Promise.all(
    pairs.map(async ([key, sym]) => {
      const q = await fetchYahooQuote(sym);
      if (q && q.price > 0) {
        macroQuoteState[key].price = q.price;
        macroQuoteState[key].pct = q.pct;
      }
    })
  );
  renderMacroStrip();
}

function renderBerita() {
  const regBadge = document.getElementById("news-regime-badge");
  const sideBadge = document.getElementById("sidebar-risk-badge");
  const navRisk = document.getElementById("badge-risk");
  const headEl = document.getElementById("news-headline-utama");
  const sideHeadEl = document.getElementById("sidebar-macro-headline");
  const sumEl = document.getElementById("news-ringkasan-makro");
  const container = document.getElementById("container-berita");

  const shockBlocked = isObjectShockBlocked(newsState) || isObjectShockBlocked(macroGuardState);
  const regimeLabel = shockBlocked ? "SHOCK HALT" : String(newsState.regime || "NORMAL").toUpperCase();

  [regBadge, sideBadge, navRisk].forEach((el) => {
    if (!el) return;
    el.textContent = regimeLabel;
    if (shockBlocked) {
      el.className =
        "px-2.5 py-0.5 rounded-lg text-[10px] font-mono font-extrabold bg-rose-500/25 text-rose-200 border border-rose-400/50";
    }
  });

  if (headEl) headEl.textContent = newsState.headline_utama || "-";
  if (sideHeadEl) sideHeadEl.textContent = newsState.headline_utama || "-";
  if (sumEl) sumEl.textContent = newsState.ringkasan_makro || "-";

  if (!container) return;
  const items = Array.isArray(newsState.berita_valid) ? newsState.berita_valid : [];
  if (items.length === 0) {
    container.innerHTML = `
      <div class="md:col-span-2 bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-6 text-center text-xs text-slate-400">
        Belum ada berita makro terbaru yang tersinkronisasi dari engine.
      </div>
    `;
    return;
  }

  container.innerHTML = items
    .map((b) => {
      const judul = escapeHtml(b.judul || b.title || "Berita Pasar");
      const sumber = escapeHtml(b.sumber || b.source || "IDX / Global News");
      const ringkasan = escapeHtml(b.ringkasan || b.summary || "");
      const waktu = escapeHtml(b.waktu || b.time || "");
      const sentimen = String(b.sentimen || b.sentiment || "NETRAL").toUpperCase();
      const link = String(b.link || b.url || "").trim();
      const imgUrl =
        b.gambar ||
        b.image ||
        (typeof window.buildCfNewsFallbackImg === "function"
          ? window.buildCfNewsFallbackImg(b.judul || b.title, b.sumber || "IDX NEWS")
          : "");

      const sentCls =
        sentimen.includes("NEGATIF") || sentimen.includes("BEAR") || sentimen.includes("RISK")
          ? "bg-rose-500/20 text-rose-300 border-rose-400/40"
          : sentimen.includes("POSITIF") || sentimen.includes("BULL")
          ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/40"
          : "bg-[#222732] text-slate-300 border-[#2A303C]";

      return `
        <article class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-4 flex flex-col justify-between gap-3 shadow-lg">
          <div class="space-y-2.5">
            ${
              imgUrl
                ? `<img src="${escapeHtml(imgUrl)}" alt="${judul}" class="cf-news-thumb" onerror="this.onerror=null;if(window.buildCfNewsFallbackImg)this.src=window.buildCfNewsFallbackImg('${judul.slice(0, 24)}','IDX NEWS')" />`
                : ""
            }
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="px-2 py-0.5 rounded bg-[#12151A] border border-[#2A303C] text-[10px] font-mono font-bold text-[#D4AF6A]">${sumber}</span>
              <span class="px-2 py-0.5 rounded border ${sentCls} text-[10px] font-mono font-bold">${escapeHtml(sentimen)}</span>
            </div>
            <h3 class="text-sm font-extrabold text-white leading-snug">${judul}</h3>
            <p class="text-xs text-slate-300 leading-relaxed line-clamp-3">${ringkasan}</p>
          </div>
          <div class="flex items-center justify-between pt-2 border-t border-[#2A303C] text-[11px] font-mono text-slate-400">
            <span>${waktu}</span>
            ${
              link
                ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="text-[#D4AF6A] font-bold hover:underline">Baca Sumber ↗</a>`
                : ""
            }
          </div>
        </article>
      `;
    })
    .join("");
}

/* ----------------------------------------------------------------------------
   7. FALLBACK SIGNAL RENDERERS (OVERRIDDEN BY bpjs.js, scalping.js & investment.js)
   ---------------------------------------------------------------------------- */
function perbaruiTampilanSinyal() {
  const eodEl = document.getElementById("label-eod");
  if (eodEl) eodEl.textContent = appState.tanggal_bursa || "-";

  const statValid = document.getElementById("stat-valid");
  const statDom = document.getElementById("stat-dom");
  const morningShock = getMarketShockState("MORNING");

  if (morningShock.blocked) {
    if (statValid) statValid.textContent = "0";
    if (statDom) statDom.textContent = "0%";
    syncMarketShockGuardUI();
    return;
  }

  const list = Array.isArray(appState.daftar_sinyal) ? appState.daftar_sinyal : [];
  if (statValid) statValid.textContent = String(list.length);
  if (statDom) {
    const avgDom =
      list.length > 0
        ? list.reduce((acc, item) => acc + (Number(item.dominasi_top3) || 0), 0) / list.length
        : 0;
    statDom.textContent = `${avgDom.toFixed(1)}%`;
  }

  if (typeof window.renderKartu === "function") {
    window.renderKartu();
  }
  syncMarketShockGuardUI();
}

function renderKartu() {
  const morningShock = getMarketShockState("MORNING");
  if (morningShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }
  const container = document.getElementById("container-sinyal");
  const countEl = document.getElementById("count-reguler-bpjs");
  if (!container) return;

  const list = (appState.daftar_sinyal || []).filter((s) => {
    const px = Number(s.harga_live || s.harga_close || 0);
    if (maxHargaFilter > 0 && px > maxHargaFilter) return false;
    return true;
  });

  if (countEl) countEl.textContent = `${list.length} emiten`;
  if (list.length === 0) {
    container.innerHTML = `
      <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-6 text-center text-xs text-slate-400">
        Belum ada sinyal Morning Flow berstatus READY (Confidence ≥ 80) yang memenuhi filter saat ini.
      </div>
    `;
    return;
  }

  container.innerHTML = `<div class="watchlist-container">${list
    .map((s) => {
      const ticker = escapeHtml(s.ticker || "-");
      const px = formatRupiah(s.harga_live || s.harga_close);
      const pct = formatPersen(s.persen_live ?? s.persen_naik ?? 0);
      const pctCls = getPctClass(s.persen_live ?? s.persen_naik ?? 0);
      return `
        <div class="watchlist-row" data-ticker="${ticker}">
          <div class="watchlist-row-main" onclick="bukaModalChart('${ticker}', 'BPJS')">
            <div>
              <strong class="text-sm font-mono font-extrabold text-white">${ticker}</strong>
              <span class="text-[11px] text-slate-400 block">Area Pantau ${formatRupiah(s.entry)} • Res ${formatRupiah(s.target_tp)}</span>
            </div>
            <div class="text-right font-mono">
              <strong class="text-sm font-extrabold text-white block">${px}</strong>
              <span class="text-xs font-bold ${pctCls}">${pct}</span>
            </div>
          </div>
        </div>
      `;
    })
    .join("")}</div>`;
}

function perbaruiTampilanScalping() {
  const updEl = document.getElementById("scalp-updated-wib");
  if (updEl) updEl.textContent = `Update: ${scalpState.updated_wib || scalpState.updated_at || "-"}`;

  const intradayShock = getMarketShockState("INTRADAY");
  if (intradayShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }

  if (typeof window.renderScalping === "function") {
    window.renderScalping();
  }
  syncMarketShockGuardUI();
}

function renderScalping() {
  const intradayShock = getMarketShockState("INTRADAY");
  if (intradayShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }
  const container = document.getElementById("container-scalping");
  const countEl = document.getElementById("count-reguler-scalp");
  if (!container) return;

  const list = (scalpState.daftar_scalping || []).filter((s) => {
    const px = Number(s.harga_live || s.harga_close || 0);
    if (maxHargaFilter > 0 && px > maxHargaFilter) return false;
    return true;
  });

  if (countEl) countEl.textContent = `${list.length} emiten`;
  if (list.length === 0) {
    container.innerHTML = `
      <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-6 text-center text-xs text-slate-400">
        Belum ada sinyal Intraday Momentum READY (Confidence ≥ 80) aktif pada sesi ini.
      </div>
    `;
    return;
  }

  container.innerHTML = `<div class="watchlist-container">${list
    .map((s) => {
      const ticker = escapeHtml(s.ticker || "-");
      const px = formatRupiah(s.harga_live || s.harga_close);
      const pct = formatPersen(s.persen_live ?? s.persen_harian ?? 0);
      const pctCls = getPctClass(s.persen_live ?? s.persen_harian ?? 0);
      return `
        <div class="watchlist-row" data-ticker="${ticker}">
          <div class="watchlist-row-main" onclick="bukaModalChart('${ticker}', 'SCALPING')">
            <div>
              <strong class="text-sm font-mono font-extrabold text-white">${ticker}</strong>
              <span class="text-[11px] text-slate-400 block">VWAP ${formatRupiah(s.vwap)} • RVOL ${Number(s.lonjakan_volume || 1).toFixed(1)}x</span>
            </div>
            <div class="text-right font-mono">
              <strong class="text-sm font-extrabold text-white block">${px}</strong>
              <span class="text-xs font-bold ${pctCls}">${pct}</span>
            </div>
          </div>
        </div>
      `;
    })
    .join("")}</div>`;
}

function perbaruiTampilanInvestment() {
  const list = Array.isArray(investmentState.daftar_investment) ? investmentState.daftar_investment : [];
  const badgeInv = document.getElementById("badge-inv");
  if (badgeInv) badgeInv.textContent = `${list.length} EMITEN`;

  if (typeof window.renderInvestment === "function") {
    window.renderInvestment();
  }
}

function renderInvestment() {
  const container = document.getElementById("container-investment");
  const countEl = document.getElementById("count-investment");
  if (!container) return;

  const list = (investmentState.daftar_investment || []).filter((s) => {
    const px = Number(s.harga_live || s.harga_close || 0);
    if (maxHargaFilter > 0 && px > maxHargaFilter) return false;
    return true;
  });

  if (countEl) countEl.textContent = `${list.length} emiten`;
  if (list.length === 0) {
    container.innerHTML = `
      <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-6 text-center text-xs text-slate-400">
        Belum ada kandidat Catalyst & Akumulasi yang tersinkronisasi saat ini.
      </div>
    `;
    return;
  }

  container.innerHTML = `<div class="watchlist-container">${list
    .map((s) => {
      const ticker = escapeHtml(s.ticker || "-");
      const px = formatRupiah(s.harga_live || s.harga_close);
      const pct = formatPersen(s.persen_live ?? s.persen_naik ?? 0);
      const pctCls = getPctClass(s.persen_live ?? s.persen_naik ?? 0);
      return `
        <div class="watchlist-row" data-ticker="${ticker}">
          <div class="watchlist-row-main" onclick="bukaModalChart('${ticker}', 'INVESTMENT')">
            <div>
              <strong class="text-sm font-mono font-extrabold text-white">${ticker}</strong>
              <span class="text-[11px] text-slate-400 block">Akumulasi ${formatRupiah(s.entry)} • Target ${formatRupiah(s.target_tp)}</span>
            </div>
            <div class="text-right font-mono">
              <strong class="text-sm font-extrabold text-white block">${px}</strong>
              <span class="text-xs font-bold ${pctCls}">${pct}</span>
            </div>
          </div>
        </div>
      `;
    })
    .join("")}</div>`;
}

/* ----------------------------------------------------------------------------
   8. FUNNEL, HISTORY & ADMIN STUDIO RENDERERS
   ---------------------------------------------------------------------------- */
function renderFunnel() {
  const reasonEl = document.getElementById("ai-funnel-reason");
  const tbody = document.getElementById("tabel-funnel");
  if (reasonEl) {
    reasonEl.textContent =
      appState.alasan_seleksi ||
      "Penyaringan kuantitatif bertahap: 15 saham likuid harian disaring berdasarkan dominasi pembeli HAKA, posisi di atas VWAP, dan confidence score ≥ 80/100.";
  }
  if (!tbody) return;
  const rows = Array.isArray(appState.kandidat_20) ? appState.kandidat_20 : [];
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="py-5 px-4 text-center text-slate-400">Belum ada data kandidat likuid.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows
    .slice(0, 15)
    .map((r) => {
      const pct = Number(r.persen_naik || r.persen_live || 0);
      return `
        <tr class="hover:bg-[#222732]/60">
          <td class="py-2.5 px-4 font-bold text-white">${escapeHtml(r.ticker || "-")}</td>
          <td class="py-2.5 px-4">${formatRupiah(r.harga_close || r.harga_live)}</td>
          <td class="py-2.5 px-4 ${getPctClass(pct)}">${formatPersen(pct)}</td>
          <td class="py-2.5 px-4">Rp ${Number(r.nilai_transaksi_miliar || 0).toFixed(1)} M</td>
          <td class="py-2.5 px-4 text-slate-300">${escapeHtml(r.status || r.sinyal || "TERPANTAU")}</td>
        </tr>
      `;
    })
    .join("");
}

function renderHistory() {
  const container = document.getElementById("container-history");
  const badge = document.getElementById("badge-history");
  const totalEl = document.getElementById("hist-total");
  const tpEl = document.getElementById("hist-tp");
  const slEl = document.getElementById("hist-sl");

  const searchQ = (document.getElementById("search-history")?.value || "").trim().toUpperCase();
  const katFilter = document.getElementById("filter-history-kategori")?.value || "ALL";
  const stFilter = document.getElementById("filter-history-status")?.value || "ALL";

  const all = historyState.items || [];
  if (badge) badge.textContent = String(all.length);
  if (totalEl) totalEl.textContent = String(all.length);
  if (tpEl) {
    tpEl.textContent = String(
      all.filter(
        (x) =>
          String(x.status || "").toUpperCase().includes("TP") ||
          String(x.status || "").toUpperCase().includes("RESISTANCE")
      ).length
    );
  }
  if (slEl) {
    slEl.textContent = String(
      all.filter(
        (x) =>
          String(x.status || "").toUpperCase().includes("SL") ||
          String(x.status || "").toUpperCase().includes("RISIKO")
      ).length
    );
  }

  if (!container) return;
  const filtered = all.filter((item) => {
    const tk = String(item.ticker || "").toUpperCase();
    const dt = String(item.tanggal || item.timestamp || "").toUpperCase();
    const kat = String(item.kategori || "BPJS").toUpperCase();
    const st = String(item.status || "ACTIVE").toUpperCase();
    if (searchQ && !tk.includes(searchQ) && !dt.includes(searchQ)) return false;
    if (katFilter !== "ALL" && kat !== katFilter) return false;
    if (stFilter === "TP" && !st.includes("TP") && !st.includes("RESISTANCE")) return false;
    if (stFilter === "SL" && !st.includes("SL") && !st.includes("RISIKO")) return false;
    if (stFilter === "ACTIVE" && (st.includes("TP") || st.includes("SL"))) return false;
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-6 text-center text-xs text-slate-400">
        Belum ada catatan riwayat performa yang sesuai dengan filter.
      </div>
    `;
    return;
  }

  container.innerHTML = filtered
    .slice(0, 60)
    .map((h) => {
      const st = String(h.status || "ACTIVE").toUpperCase();
      const isTp = st.includes("TP") || st.includes("RESISTANCE");
      const isSl = st.includes("SL") || st.includes("RISIKO");
      const pillCls = isTp
        ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/40"
        : isSl
        ? "bg-rose-500/20 text-rose-300 border-rose-400/40"
        : "bg-[#222732] text-[#D4AF6A] border-[#D4AF6A]/40";

      return `
        <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-3.5 flex items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <strong class="text-sm font-mono font-extrabold text-white">${escapeHtml(h.ticker || "-")}</strong>
              <span class="px-2 py-0.5 rounded bg-[#12151A] border border-[#2A303C] text-[10px] font-mono text-slate-300">${escapeHtml(h.kategori || "BPJS")}</span>
            </div>
            <p class="text-[11px] font-mono text-slate-400 mt-1">
              Pantau ${formatRupiah(h.entry)} • Res ${formatRupiah(h.target_tp)} • ATR ${formatRupiah(h.cut_loss)}
            </p>
          </div>
          <div class="text-right shrink-0">
            <span class="px-2.5 py-0.5 rounded-lg border ${pillCls} text-[10px] font-mono font-bold block">${escapeHtml(st)}</span>
            <span class="text-[10px] font-mono text-slate-500 block mt-1">${escapeHtml(h.tanggal || "-")}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

async function toggleAksesUserAdmin(uid, revokeNow) {
  if (!isAdminUser || !db || !uid) return;
  try {
    await db.ref(rtdbPath(`users/${uid}`)).update({
      revoked: Boolean(revokeNow),
      status: revokeNow ? "REVOKED" : "ACTIVE"
    });
    showToast(revokeNow ? "Akses pengguna berhasil dicabut." : "Akses pengguna dipulihkan.", "success");
  } catch (err) {
    showToast("Gagal memperbarui akses: " + (err?.message || "Error"), "error");
  }
}

async function bersihkanLogErrorAdmin() {
  if (!isAdminUser || !db) return;
  try {
    await db.ref(rtdbPath("system_errors")).remove();
    showToast("Log error sistem dibersihkan.", "success");
  } catch (err) {
    showToast("Gagal membersihkan log: " + (err?.message || "Error"), "error");
  }
}

function renderAdminMonitor() {
  if (!isAdminUser) return;
  const users = adminState.users || [];
  const totalUsers = users.length;
  const revokedUsers = users.filter((u) => u.revoked === true || String(u.status || "").toUpperCase() === "REVOKED").length;
  const activeUsers = Math.max(0, totalUsers - revokedUsers);

  const elTot = document.getElementById("admin-stat-total-users");
  const elAct = document.getElementById("admin-stat-active-users");
  const elRev = document.getElementById("admin-stat-revoked-users");
  if (elTot) elTot.textContent = String(totalUsers);
  if (elAct) elAct.textContent = String(activeUsers);
  if (elRev) elRev.textContent = String(revokedUsers);

  // Kuota API Telemetry (Sidebar & Admin Meta)
  const tel = adminState.telemetry || {};
  const rem = tel.index_alpha_remaining ?? 5;
  const lim = tel.index_alpha_limit ?? 5;
  const quotaText = `${rem}/${lim} Kuota`;
  const sideQuota = document.getElementById("sidebar-ia-quota");
  const metaQuota = document.getElementById("meta-ia-quota");
  if (sideQuota) sideQuota.textContent = quotaText;
  if (metaQuota) metaQuota.textContent = `${quotaText} • Sync ${tel.last_sync || "-"}`;

  // Admin Health Cards
  const healthCards = document.getElementById("admin-health-cards");
  if (healthCards) {
    const mCount = (appState.daftar_sinyal || []).length;
    const sCount = (scalpState.daftar_scalping || []).length;
    const iCount = (investmentState.daftar_investment || []).length;
    const shockNow = getMarketShockState("MORNING").blocked || getMarketShockState("INTRADAY").blocked;
    healthCards.innerHTML = `
      <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3">
        <span class="text-[10px] font-mono text-slate-400 block">MORNING FLOW</span>
        <strong class="text-sm font-mono font-extrabold text-white block mt-1">${mCount} Sinyal</strong>
        <span class="text-[10px] font-mono text-emerald-400">${escapeHtml(appState.tanggal_bursa || "-")}</span>
      </div>
      <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3">
        <span class="text-[10px] font-mono text-slate-400 block">INTRADAY RADAR</span>
        <strong class="text-sm font-mono font-extrabold text-white block mt-1">${sCount} Sinyal</strong>
        <span class="text-[10px] font-mono text-[#D4AF6A]">${escapeHtml(scalpState.status_sesi || "STANDBY")}</span>
      </div>
      <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3">
        <span class="text-[10px] font-mono text-slate-400 block">CATALYST & ACCUM</span>
        <strong class="text-sm font-mono font-extrabold text-white block mt-1">${iCount} Emiten</strong>
        <span class="text-[10px] font-mono text-sky-400">${escapeHtml(investmentState.tanggal_bursa || "-")}</span>
      </div>
      <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3">
        <span class="text-[10px] font-mono text-slate-400 block">SHOCK GUARD</span>
        <strong class="text-sm font-mono font-extrabold ${shockNow ? "text-rose-400" : "text-emerald-400"} block mt-1">
          ${shockNow ? "BLOCKED" : "AMAN"}
        </strong>
        <span class="text-[10px] font-mono text-slate-400">Regime: ${escapeHtml(newsState.regime || "NORMAL")}</span>
      </div>
    `;
  }

  // Admin Siaran Card
  const siaranCard = document.getElementById("admin-siaran-card");
  if (siaranCard) {
    siaranCard.innerHTML = `
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <span class="text-[10px] font-mono font-bold text-[#D4AF6A] uppercase">STATUS ENGINE & SIARAN OTOMATIS</span>
          <p class="text-xs text-slate-300 mt-1">
            Last Sync: <strong class="text-white font-mono">${escapeHtml(tel.last_sync || newsState.last_news_sync || "-")}</strong> •
            Groq Calls Hari Ini: <strong class="text-white font-mono">${escapeHtml(String(tel.groq_calls_today ?? 0))}</strong>
          </p>
        </div>
        <span class="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-400/40 text-[10px] font-mono font-extrabold text-emerald-300">
          ${escapeHtml(tel.broadcast_status || "ONLINE")}
        </span>
      </div>
    `;
  }

  // Admin BPJS / Morning Transparency
  const bpjsTrans = document.getElementById("admin-bpjs-transparency");
  if (bpjsTrans) {
    const list = appState.daftar_sinyal || [];
    bpjsTrans.innerHTML =
      list.length === 0
        ? `<p class="text-xs text-slate-400">Belum ada sinyal Morning Flow aktif untuk diaudit.</p>`
        : list
            .map(
              (s) => `
              <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-2.5 flex items-center justify-between gap-2 text-xs font-mono">
                <strong class="text-white">${escapeHtml(s.ticker || "-")}</strong>
                <span class="text-slate-400">Conf: ${Number(s.confidence || s.skor || 0)}</span>
                <span class="text-[#D4AF6A]">Dom: ${Number(s.dominasi_top3 || 0).toFixed(1)}%</span>
              </div>
            `
            )
            .join("");
  }

  // Admin Scalp & News Transparency
  const scalpNewsTrans = document.getElementById("admin-scalp-news-transparency");
  if (scalpNewsTrans) {
    const sList = scalpState.daftar_scalping || [];
    const nList = newsState.berita_valid || [];
    scalpNewsTrans.innerHTML = `
      <div class="space-y-2 text-xs">
        <p class="font-mono text-slate-300">
          Intraday Aktif: <strong class="text-white">${sList.length} emiten</strong> • Berita Valid: <strong class="text-white">${nList.length} artikel</strong>
        </p>
        <p class="text-slate-400 leading-relaxed">${escapeHtml(newsState.headline_utama || "-")}</p>
      </div>
    `;
  }

  const searchQ = (document.getElementById("admin-search-user")?.value || "").trim().toLowerCase();
  const filteredUsers = users.filter((u) => {
    if (!searchQ) return true;
    return (
      String(u.nama || "").toLowerCase().includes(searchQ) ||
      String(u.email || "").toLowerCase().includes(searchQ) ||
      String(u.no_hp || "").toLowerCase().includes(searchQ)
    );
  });

  const userHtml =
    filteredUsers.length === 0
      ? `<p class="text-xs text-slate-400">Tidak ada data pengguna.</p>`
      : filteredUsers
          .map((u) => {
            const isOwner = String(u.email || "").toLowerCase() === ADMIN_EMAIL.toLowerCase();
            const isRev = u.revoked === true || String(u.status || "").toUpperCase() === "REVOKED";
            return `
              <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3 flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="flex items-center gap-2">
                    <strong class="text-xs font-extrabold text-white truncate">${escapeHtml(u.nama || "Pengguna")}</strong>
                    <span class="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold ${isRev ? "bg-rose-500/20 text-rose-300" : "bg-emerald-500/20 text-emerald-300"}">
                      ${isOwner ? "OWNER" : isRev ? "REVOKED" : "ACTIVE"}
                    </span>
                  </div>
                  <p class="text-[11px] font-mono text-slate-400 truncate">${escapeHtml(u.email || "-")} • ${escapeHtml(u.no_hp || "-")}</p>
                </div>
                ${
                  isOwner
                    ? `<span class="text-[10px] font-mono text-[#D4AF6A] font-bold">OWNER</span>`
                    : `<button type="button" onclick="toggleAksesUserAdmin('${escapeHtml(u.uid)}', ${!isRev})" class="px-3 py-1.5 rounded-lg text-[11px] font-bold ${
                        isRev
                          ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                          : "bg-rose-500/20 text-rose-300 border border-rose-400/40"
                      }">
                        ${isRev ? "Pulihkan" : "Cabut Akses"}
                      </button>`
                }
              </div>
            `;
          })
          .join("");

  const studioUsersEl = document.getElementById("admin-studio-users-list");
  const modalUsersEl = document.getElementById("admin-users-list");
  const modalCountEl = document.getElementById("modal-admin-user-count");
  if (studioUsersEl) studioUsersEl.innerHTML = userHtml;
  if (modalUsersEl) modalUsersEl.innerHTML = userHtml;
  if (modalCountEl) modalCountEl.textContent = `${totalUsers} pengguna`;

  // Feedbacks
  const fbList = document.getElementById("admin-feedback-list");
  const fbPill = document.getElementById("admin-feedback-total-pill");
  if (fbPill) fbPill.textContent = `${adminState.feedbacks.length} masukan`;
  if (fbList) {
    fbList.innerHTML =
      adminState.feedbacks.length === 0
        ? `<p class="text-xs text-slate-400">Belum ada kritik & saran masuk.</p>`
        : adminState.feedbacks
            .slice(0, 25)
            .map(
              (f) => `
              <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3 space-y-1">
                <div class="flex items-center justify-between gap-2 text-[10px] font-mono">
                  <span class="text-[#D4AF6A] font-bold">${escapeHtml(f.kategori || "Masukan")} — ${escapeHtml(f.nama || "-")}</span>
                  <span class="text-slate-500">${escapeHtml(String(f.created_at || "").slice(0, 16).replace("T", " "))}</span>
                </div>
                <p class="text-xs text-slate-200 leading-relaxed">${escapeHtml(f.pesan || "-")}</p>
              </div>
            `
            )
            .join("");
  }

  // Errors
  const errList = document.getElementById("admin-error-list");
  const errPill = document.getElementById("admin-error-total-pill");
  const lvlFilter = document.getElementById("filter-admin-error-level")?.value || "ALL";
  const errs = (adminState.errors || []).filter((e) => {
    if (lvlFilter === "ALL") return true;
    return String(e.level || "ERROR").toUpperCase() === lvlFilter;
  });
  if (errPill) errPill.textContent = `${errs.length} catatan`;
  if (errList) {
    errList.innerHTML =
      errs.length === 0
        ? `<p class="text-xs text-emerald-400 font-mono">Tidak ada error sistem tercatat.</p>`
        : errs
            .slice(0, 25)
            .map(
              (e) => `
              <div class="bg-[#12151A] border border-rose-500/30 rounded-xl p-3 text-xs font-mono space-y-1">
                <div class="flex items-center justify-between text-[10px]">
                  <span class="text-rose-400 font-bold">${escapeHtml(e.source || "SYSTEM")}</span>
                  <span class="text-slate-500">${escapeHtml(e.timestamp || "-")}</span>
                </div>
                <p class="text-slate-200 break-words">${escapeHtml(e.message || "-")}</p>
              </div>
            `
            )
            .join("");
  }
}

/* ----------------------------------------------------------------------------
   9. INTERACTIVE CHART MODAL (LIGHTWEIGHT CHARTS)
   ---------------------------------------------------------------------------- */
function bukaModalChart(ticker, sourceType = "BPJS") {
  const cleanTk = String(ticker || "").toUpperCase();
  const invList =
    typeof window.getDaftarInvestmentAktif === "function"
      ? window.getDaftarInvestmentAktif()
      : investmentState.daftar_investment || [];

  const meta =
    (window.__cfSignalMetaByTicker && window.__cfSignalMetaByTicker[cleanTk]) ||
    (appState.daftar_sinyal || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    (scalpState.daftar_scalping || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    (invList || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    (appState.kandidat_20 || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    {};

  const modal = document.getElementById("modal-signal-chart");
  if (!modal) return;
  modal.classList.remove("hidden");

  const tkEl = document.getElementById("chart-modal-ticker");
  const badgeEl = document.getElementById("chart-modal-badge");
  const tpEl = document.getElementById("chart-modal-tp");
  const entryEl = document.getElementById("chart-modal-entry");
  const slEl = document.getElementById("chart-modal-sl");
  const reasonEl = document.getElementById("chart-modal-reason");
  const tvLink = document.getElementById("chart-modal-tv-link");
  const copyBtn = document.getElementById("chart-modal-copy-btn");

  const entry = Number(meta.entry || meta.harga_live || meta.harga_close || 0);
  const tp = Number(meta.target_tp || Math.round(entry * 1.035));
  const sl = Number(meta.cut_loss || Math.round(entry * 0.982));

  if (tkEl) tkEl.textContent = `IDX:${cleanTk}`;
  if (badgeEl) badgeEl.textContent = `${sourceType} • READY`;
  if (tpEl) tpEl.textContent = formatRupiah(tp);
  if (entryEl) entryEl.textContent = formatRupiah(entry);
  if (slEl) slEl.textContent = formatRupiah(sl);
  if (reasonEl) {
    reasonEl.textContent =
      meta.alasan ||
      meta.narasi ||
      `Pemetaan level kuantitatif ${cleanTk}: Area Pantau ${formatRupiah(entry)}, Resistance Terdekat ${formatRupiah(tp)}, Batas Risiko ATR ${formatRupiah(sl)}.`;
  }
  if (tvLink) {
    tvLink.href = `https://www.tradingview.com/chart/?symbol=IDX%3A${encodeURIComponent(cleanTk)}`;
  }
  if (copyBtn) {
    copyBtn.onclick = () => {
      const txt = `CypherFlow IDX:${cleanTk} | Pantau: ${formatRupiah(entry)} | Resistance: ${formatRupiah(tp)} | Batas Risiko: ${formatRupiah(sl)}`;
      if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
      showToast("Data level teknikal disalin.", "success");
    };
  }

  const chartBox = document.getElementById("tv-lightweight-container");
  if (!chartBox || typeof LightweightCharts === "undefined") return;
  chartBox.innerHTML = "";
  if (activeTvChart) {
    try {
      activeTvChart.remove();
    } catch (_) {}
    activeTvChart = null;
  }

  const chart = LightweightCharts.createChart(chartBox, {
    width: chartBox.clientWidth || 600,
    height: chartBox.clientHeight || 340,
    layout: { background: { color: "#12151A" }, textColor: "#94A3B8" },
    grid: { vertLines: { color: "#1E293B" }, horzLines: { color: "#1E293B" } },
    timeScale: { borderColor: "#2A303C", timeVisible: true }
  });
  activeTvChart = chart;

  const lineSeries = chart.addAreaSeries({
    lineColor: "#D4AF6A",
    topColor: "rgba(212, 175, 106, 0.28)",
    bottomColor: "rgba(212, 175, 106, 0.02)",
    lineWidth: 2
  });

  const baseTs = Math.floor(Date.now() / 1000) - 3600;
  const rawSeries = Array.isArray(meta.intraday_series) ? meta.intraday_series : [];
  const points =
    rawSeries.length >= 2
      ? rawSeries.map((p, idx) => ({
          time: baseTs + idx * 300,
          value: Number(p.price || p.close || entry)
        }))
      : [
          { time: baseTs, value: Math.max(50, Math.round(entry * 0.992)) },
          { time: baseTs + 900, value: Math.max(50, Math.round(entry * 0.997)) },
          { time: baseTs + 1800, value: entry || 100 },
          { time: baseTs + 2700, value: Number(meta.harga_live || entry || 100) }
        ];

  lineSeries.setData(points);

  if (tp > 0) {
    lineSeries.createPriceLine({
      price: tp,
      color: "#D4AF6A",
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: "Resistance"
    });
  }
  if (entry > 0) {
    lineSeries.createPriceLine({
      price: entry,
      color: "#F8FAFC",
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Solid,
      axisLabelVisible: true,
      title: "Pantau"
    });
  }
  if (sl > 0) {
    lineSeries.createPriceLine({
      price: sl,
      color: "#F43F5E",
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: "Batas ATR"
    });
  }
  chart.timeScale().fitContent();
}

function tutupModalChart() {
  const modal = document.getElementById("modal-signal-chart");
  if (modal) modal.classList.add("hidden");
  if (activeTvChart) {
    try {
      activeTvChart.remove();
    } catch (_) {}
    activeTvChart = null;
  }
}

/* ----------------------------------------------------------------------------
   10. CLOCK & INITIALIZATION BOOTSTRAP
   ---------------------------------------------------------------------------- */
function mulaiJamWib() {
  const updateClock = () => {
    const el = document.getElementById("clock-wib");
    if (el) el.textContent = getNowWibString();
  };
  updateClock();
  setInterval(updateClock, 1000);
}

function initCypherFlowApp() {
  mulaiJamWib();
  renderMacroStrip();

  if (typeof firebase === "undefined" || !window.FIREBASE_CONFIG) {
    if (typeof window.paksaBukaAuthGate === "function") window.paksaBukaAuthGate();
    return;
  }

  try {
    if (!firebase.apps.length) {
      firebase.initializeApp(window.FIREBASE_CONFIG);
    }
    auth = firebase.auth();
    db = firebase.database();

    auth.onAuthStateChanged((user) => {
      if (user) {
        verifikasiDanMasukApp(user);
      } else {
        tampilkanAuthState("login");
        tampilkanLayar("auth");
      }
    });
  } catch (err) {
    console.error("Firebase init error:", err);
    if (typeof window.paksaBukaAuthGate === "function") window.paksaBukaAuthGate();
  }
}

// Export global handlers
window.rtdbPath = rtdbPath;
window.tampilkanLayar = tampilkanLayar;
window.setAuthTab = setAuthTab;
window.sembunyikanErrorAuth = sembunyikanErrorAuth;
window.toggleAuthPasswordVisibility = toggleAuthPasswordVisibility;
window.submitAuthForm = submitAuthForm;
window.logoutGoogle = logoutGoogle;
window.hubungiAdminWA = hubungiAdminWA;
window.gantiMenu = gantiMenu;
window.setFilterHarga = setFilterHarga;
window.onInputMaxHarga = onInputMaxHarga;
window.bukaModalProfil = bukaModalProfil;
window.tutupModalProfil = tutupModalProfil;
window.bukaModalKritikSaran = bukaModalKritikSaran;
window.tutupModalKritikSaran = tutupModalKritikSaran;
window.kirimKritikSaran = kirimKritikSaran;
window.bukaModalSettings = bukaModalSettings;
window.tutupModalSettings = tutupModalSettings;
window.bukaModalInstall = bukaModalInstall;
window.tutupModalInstall = tutupModalInstall;
window.triggerInstallPWA = triggerInstallPWA;
window.jalankanNativePrompt = jalankanNativePrompt;
window.renderKartu = renderKartu;
window.perbaruiTampilanSinyal = perbaruiTampilanSinyal;
window.renderScalping = renderScalping;
window.perbaruiTampilanScalping = perbaruiTampilanScalping;
window.renderInvestment = renderInvestment;
window.perbaruiTampilanInvestment = perbaruiTampilanInvestment;
window.renderHistory = renderHistory;
window.toggleAksesUserAdmin = toggleAksesUserAdmin;
window.bersihkanLogErrorAdmin = bersihkanLogErrorAdmin;
window.renderAdminMonitor = renderAdminMonitor;
window.bukaModalChart = bukaModalChart;
window.tutupModalChart = tutupModalChart;
window.getMarketShockState = getMarketShockState;
window.syncMarketShockGuardUI = syncMarketShockGuardUI;

window.addEventListener("DOMContentLoaded", initCypherFlowApp);
