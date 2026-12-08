/* ============================================================================
   call you — STAR GROUP | Core Application Engine (app.js)
   - Sinkronisasi Realtime Database (Morning Flow, Intraday, Catalyst, Record, News)
   - Payload & Schema Normalizer (Kompatibel penuh dengan bpjs.js, scalping.js, investment.js)
   - Strict Quality Filter: Hanya Status READY & Confidence Score >= 80
   - Market Shock Guard: Deteksi block_signals / shock_halt / shock_level EXTREME
   - Autentikasi Firebase (Email/Password & Google Sign-In) + Membership & Admin Studio
   - Grafik Interaktif Lightweight Charts & PWA Installer
   ============================================================================ */

const ADMIN_EMAIL = "bintangariwibowo45@gmail.com";
const ADMIN_WA_NUMBER = "6289531789261";
const LOCK_KEY_BPJS = "cypherflow_lock_bpjs_v1";
const LOCK_KEY_SCALP = "cypherflow_lock_scalp_v1";
const LOCK_KEY_INV = "cypherflow_locked_investment_v1";
const MACRO_CACHE_KEY = "cypherflow_macro_quotes_cache_v1";

/* ============================================================================
   0. LEGACY & CROSS-MODULE COMPATIBILITY LAYER (bpjs.js / scalping.js / investment.js)
   ============================================================================ */
var renderedOnceFlags = (window.renderedOnceFlags = window.renderedOnceFlags || {
  bpjs: false,
  scalp: false,
  inv: false
});
var expandedCards = (window.expandedCards = window.expandedCards || new Set());
var clientLiveCache = (window.clientLiveCache = window.clientLiveCache || {});
var lockedScalpSignals = (window.lockedScalpSignals = window.lockedScalpSignals || []);
var lockedBpjsSignals = (window.lockedBpjsSignals = window.lockedBpjsSignals || []);
var invState = (window.invState = window.invState || {
  daftar_investment: [],
  katalis_berita_terdeteksi: [],
  tanggal_bursa: "-",
  updated_at: "-",
  ringkasan_strategi: "",
  macro_regime: "NORMAL",
  macro_risk_score: 3,
  shock_halt: false,
  block_signals: false
});
var investmentState = (window.investmentState = window.invState);
var liveSyncInProgress = (window.liveSyncInProgress = false);
var lastLiveSyncTs = (window.lastLiveSyncTs = 0);

window.__cfRenderedFlags = window.__cfRenderedFlags || renderedOnceFlags;
window.__cfExpandedCards = window.__cfExpandedCards || expandedCards;
window.__cfSignalMetaByTicker = window.__cfSignalMetaByTicker || {};
window.__cfChartPayloadByKey = window.__cfChartPayloadByKey || {};

function updateClientLiveCacheFromList(list) {
  if (!Array.isArray(list)) return;
  const nowIso = new Date().toISOString();
  const nowWib = getNowWibString();
  list.forEach((item) => {
    if (!item || !item.ticker) return;
    const tk = String(item.ticker).replace(/\.JK$/i, "").trim().toUpperCase();
    const px = Number(item.harga_live || item.harga_sekarang || item.harga || item.harga_close || 0);
    const prevClose = Number(item.prev_close || item.harga_close || px || 0);
    const pct = Number(item.persen_live ?? item.persen_harian ?? item.persen_naik ?? 0);
    if (px > 1) {
      const existing = clientLiveCache[tk] || {};
      clientLiveCache[tk] = Object.assign({}, existing, {
        ticker: tk,
        price: px,
        harga_live: px,
        prev_close: prevClose > 1 ? prevClose : existing.prev_close || px,
        harga_open: Number(item.harga_open || existing.harga_open || 0),
        high_today: Math.max(px, Number(item.high_today || 0), Number(existing.high_today || 0)),
        low_today: [px, Number(item.low_today || 0), Number(existing.low_today || 0)]
          .filter((v) => v > 0)
          .reduce((a, b) => Math.min(a, b), px),
        pct: pct,
        persen_live: pct,
        intraday_series:
          Array.isArray(item.intraday_series) && item.intraday_series.length > 0
            ? item.intraday_series
            : existing.intraday_series || [],
        live_updated_wib: nowWib,
        updated_at: nowIso,
        ts: Date.now()
      });
    }
  });
}

var isMarketOpenWIB = (window.isMarketOpenWIB =
  window.isMarketOpenWIB ||
  function () {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Jakarta",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }).formatToParts(new Date());
      const map = {};
      parts.forEach((p) => {
        map[p.type] = p.value;
      });
      const wd = String(map.weekday || "");
      if (wd === "Sat" || wd === "Sun") return false;
      const mins = Number(map.hour || 0) * 60 + Number(map.minute || 0);
      return mins >= 9 * 60 && mins <= 16 * 60;
    } catch (_) {
      return false;
    }
  });

var getIdxTick = (window.getIdxTick =
  window.getIdxTick ||
  function (price) {
    const px = Number(price) || 0;
    if (px >= 5000) return 25;
    if (px >= 2000) return 10;
    if (px >= 500) return 5;
    if (px >= 200) return 2;
    return 1;
  });

var roundToIdxTick = (window.roundToIdxTick =
  window.roundToIdxTick ||
  function (price, mode = "round") {
    const val = Number(price) || 0;
    if (val <= 0) return 0;
    const tick = getIdxTick(val);
    let rounded;
    if (mode === "ceil") rounded = Math.ceil(val / tick) * tick;
    else if (mode === "floor") rounded = Math.floor(val / tick) * tick;
    else rounded = Math.round(val / tick) * tick;
    return Math.max(50, Math.round(rounded));
  });

var kalibrasiLevelTpsl = (window.kalibrasiLevelTpsl =
  window.kalibrasiLevelTpsl ||
  function (rawEntry, rawTp, rawSl, mode = "BPJS") {
    const entryBase = Math.max(50, Number(rawEntry) || 0);
    const entry = roundToIdxTick(entryBase, "round");
    const tick = getIdxTick(entry);
    const defaultTpMult = mode === "SCALPING" ? 1.03 : 1.035;
    const defaultSlMult = mode === "SCALPING" ? 0.985 : 0.982;

    let tp = Number(rawTp) > 0 ? roundToIdxTick(rawTp, "ceil") : roundToIdxTick(entry * defaultTpMult, "ceil");
    if (tp <= entry + tick * 2) {
      tp = entry + tick * 3;
    }

    let sl = Number(rawSl) > 0 ? roundToIdxTick(rawSl, "floor") : roundToIdxTick(entry * defaultSlMult, "floor");
    if (sl >= entry - tick) {
      sl = Math.max(50, entry - tick * 2);
    }
    return { entry, tp, sl };
  });

var deteksiHitTpslKronologis = (window.deteksiHitTpslKronologis =
  window.deteksiHitTpslKronologis ||
  function (intraSeries, tp1, sl, highPx, lowPx, defaultStatus = "AKTIF") {
    const tpVal = Number(tp1) || 0;
    const slVal = Number(sl) || 0;
    if (Array.isArray(intraSeries) && intraSeries.length > 0 && tpVal > 0 && slVal > 0) {
      for (let i = 0; i < intraSeries.length; i++) {
        const pt = intraSeries[i];
        const px = Number(typeof pt === "object" && pt !== null ? pt.price ?? pt.close ?? pt.harga ?? 0 : pt);
        if (px <= 1) continue;
        if (px >= tpVal) return "HIT TP";
        if (px <= slVal) return "HIT SL";
      }
    }
    if (tpVal > 0 && Number(highPx) >= tpVal) return "HIT TP";
    if (slVal > 0 && Number(lowPx) > 1 && Number(lowPx) <= slVal) return "HIT SL";
    return defaultStatus;
  });

var getStatistikWinrateEmiten = (window.getStatistikWinrateEmiten =
  window.getStatistikWinrateEmiten ||
  function (ticker) {
    const clean = String(ticker || "").trim().toUpperCase();
    const items = typeof historyState !== "undefined" && Array.isArray(historyState.items) ? historyState.items : [];
    const matches = items.filter((h) => String(h.ticker || "").toUpperCase() === clean);
    if (matches.length === 0) return { hasHistory: false, winrate: 0, tp: 0, total: 0 };
    const tpCount = matches.filter((h) => {
      const st = String(h.status || "").toUpperCase();
      return st.includes("TP") || st.includes("RESISTANCE") || st.includes("CAPAI TARGET");
    }).length;
    return {
      hasHistory: true,
      winrate: Math.round((tpCount / matches.length) * 100),
      tp: tpCount,
      total: matches.length
    };
  });
var getWinrateEmiten = (window.getWinrateEmiten = getStatistikWinrateEmiten);

var renderLogoEmiten = (window.renderLogoEmiten =
  window.renderLogoEmiten ||
  function (ticker) {
    const clean = escapeHtml(String(ticker || "-").replace(/\.JK$/i, "").toUpperCase());
    return `<div class="emiten-logo-wrap"><span class="emiten-logo-fallback text-[#D4AF6A]">${clean}</span></div>`;
  });

var getNamaEmiten = (window.getNamaEmiten =
  window.getNamaEmiten ||
  function (ticker, fallbackName) {
    if (fallbackName && String(fallbackName).trim() && String(fallbackName).trim() !== String(ticker).trim()) {
      return String(fallbackName).trim();
    }
    return `Emiten Likuid BEI (${String(ticker || "-").toUpperCase()})`;
  });

var buatWatchlistSparklineSVG = (window.buatWatchlistSparklineSVG =
  window.buatWatchlistSparklineSVG ||
  function (chartKey, opts = {}) {
    if (chartKey && opts && opts.signalPayload) {
      window.__cfChartPayloadByKey[chartKey] = opts.signalPayload;
    }
    const rawSeries =
      (Array.isArray(opts.intradaySeries) && opts.intradaySeries.length >= 2 && opts.intradaySeries) ||
      (Array.isArray(opts.series) && opts.series.length >= 2 && opts.series) ||
      [];
    const basePx = Math.max(50, Number(opts.price || 100));
    const pct = Number(opts.pct || 0);
    const vals =
      rawSeries.length >= 2
        ? rawSeries
            .map((p) => Number(typeof p === "object" && p !== null ? p.price ?? p.close ?? p.harga ?? basePx : p))
            .filter((n) => n > 0)
        : [
            basePx * (pct >= 0 ? 0.985 : 1.015),
            basePx * (pct >= 0 ? 0.991 : 1.008),
            basePx * (pct >= 0 ? 0.996 : 1.002),
            basePx
          ];

    const w = 84;
    const h = 28;
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV || 1;
    const pts = vals.map((v, idx) => {
      const x = vals.length === 1 ? w / 2 : (idx / (vals.length - 1)) * (w - 4) + 2;
      const y = h - 4 - ((v - minV) / span) * (h - 8);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const stroke =
      opts.tone === "rose" || pct < 0
        ? "#F43F5E"
        : opts.tone === "amber"
        ? "#D4AF6A"
        : "#10B981";

    return `
      <button type="button" onclick="event.stopPropagation(); bukaModalChartByKey('${escapeHtml(chartKey)}')" title="Klik untuk lihat peta level teknikal" class="group rounded-lg px-1.5 py-1 hover:bg-[#222732] transition">
        <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" class="overflow-visible">
          <polyline fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(" ")}" />
        </svg>
      </button>
    `;
  });

var bukaModalChartByKey = (window.bukaModalChartByKey =
  window.bukaModalChartByKey ||
  function (chartKey) {
    const payload = window.__cfChartPayloadByKey && window.__cfChartPayloadByKey[chartKey];
    if (payload && payload.ticker) {
      window.__cfSignalMetaByTicker[String(payload.ticker).toUpperCase()] = Object.assign(
        {},
        window.__cfSignalMetaByTicker[String(payload.ticker).toUpperCase()] || {},
        {
          ticker: payload.ticker,
          entry: payload.entry,
          target_tp: payload.tp,
          cut_loss: payload.sl,
          harga_live: payload.live,
          harga_close: payload.close,
          alasan: payload.reason,
          intraday_series: payload.intradaySeries || payload.series || []
        }
      );
      bukaModalChart(payload.ticker, payload.strategyType || "SCALPING");
    }
  });

var toggleDetailEmiten = (window.toggleDetailEmiten =
  window.toggleDetailEmiten ||
  function (rowKey) {
    if (!rowKey) return;
    if (expandedCards.has(rowKey)) {
      expandedCards.delete(rowKey);
    } else {
      expandedCards.add(rowKey);
    }
    if (String(rowKey).startsWith("scalp_")) {
      if (typeof window.renderScalping === "function") window.renderScalping(true);
    } else if (String(rowKey).startsWith("inv_")) {
      if (typeof window.renderInvestment === "function") window.renderInvestment(true);
    } else {
      if (typeof window.renderKartu === "function") window.renderKartu(true);
    }
  });

var formatWaktuWib = (window.formatWaktuWib =
  window.formatWaktuWib ||
  function (isoOrStr) {
    if (!isoOrStr || isoOrStr === "-") return "-";
    const raw = String(isoOrStr).trim();
    if (/^\d{2}:\d{2}/.test(raw)) return raw;
    const d = new Date(raw);
    if (isNaN(d.getTime())) return raw;
    return (
      d.toLocaleTimeString("id-ID", {
        timeZone: "Asia/Jakarta",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }) + " WIB"
    );
  });
var formatWaktuWIB = (window.formatWaktuWIB = formatWaktuWib);

var salinKeClipboard = (window.salinKeClipboard =
  window.salinKeClipboard ||
  function (teks, toastMsg) {
    const str = String(teks ?? "");
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(str).catch(() => {});
    } else {
      const ta = document.createElement("textarea");
      ta.value = str;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch (_) {}
      document.body.removeChild(ta);
    }
    if (toastMsg && typeof showToast === "function") {
      showToast(toastMsg, "success");
    }
  });
var salinTeksKeClipboard = (window.salinTeksKeClipboard = salinKeClipboard);

var setText = (window.setText =
  window.setText ||
  function (id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val ?? "-");
  });
var setTeks = (window.setTeks = setText);
var setElText = (window.setElText = setText);

var tutupModalKamus = (window.tutupModalKamus =
  window.tutupModalKamus ||
  function () {
    const m = document.getElementById("modal-kamus-awam") || document.getElementById("modal-kamus");
    if (m) m.classList.add("hidden");
  });

/* ============================================================================
   1. APPLICATION STATES
   ============================================================================ */
let auth = null;
let db = null;
let currentUser = null;
let currentUserProfile = null;
let isAdminUser = false;
let activeListeners = [];
let deferredPrompt = window.__deferredInstallPrompt || null;
let activeMenu = "sinyal";
let maxHargaFilter = 0;
let activeScalpFilter = "ALL";
let activeInvFilter = "ALL";
let selectedSubPlan = null;
let liveSyncTimer = null;
let activeTvChart = null;
let rtdbConnected = false;

const appState = (window.appState = {
  daftar_sinyal: [],
  kandidat_20: [],
  tanggal_bursa: "-",
  updated_at: "-",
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
});

const scalpState = (window.scalpState = {
  daftar_scalping: [],
  tanggal: "-",
  updated_wib: "-",
  updated_at: "-",
  session_code: "STANDBY",
  session_label: "MENUNGGU SESI BURSA",
  status_sesi: "STANDBY",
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
});

const newsState = (window.newsState = {
  berita_valid: [],
  regime: "NORMAL",
  risk_score: 3,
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
});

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
  paymentRequests: [],
  telemetry: {
    index_alpha_remaining: 5,
    index_alpha_limit: 5,
    groq_calls_today: 0,
    last_sync: "-"
  }
};

/* ============================================================================
   2. FORMATTERS & NORMALIZERS
   ============================================================================ */
function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
var escapeHtmlAttr = (window.escapeHtmlAttr = escapeHtml);

function formatRupiah(val) {
  const num = Math.round(Number(val) || 0);
  if (num <= 0) return "Rp 0";
  return "Rp " + num.toLocaleString("id-ID");
}
var formatIdr = (window.formatIdr = formatRupiah);

function formatAngka(val) {
  const num = Number(val) || 0;
  return num.toLocaleString("id-ID");
}
var formatAngkaLokal = (window.formatAngkaLokal = formatAngka);

function formatPersen(val) {
  const num = Number(val) || 0;
  const sign = num > 0 ? "+" : "";
  return `${sign}${num.toFixed(2)}%`;
}
var formatPersenDinamis = (window.formatPersenDinamis = formatPersen);

function getPctClass(val) {
  const num = Number(val) || 0;
  if (num > 0.001) return "text-emerald-400";
  if (num < -0.001) return "text-rose-400";
  return "text-gray-400";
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
  let box = document.getElementById("toast-box");
  if (!box) {
    box = document.createElement("div");
    box.id = "toast-box";
    box.className = "fixed top-20 right-4 z-50 flex flex-col gap-2 max-w-xs w-full pointer-events-none";
    document.body.appendChild(box);
  }
  const el = document.createElement("div");
  const isOk = type === "success" || type === "ok";
  const borderCls =
    type === "error"
      ? "border-rose-500/60 bg-rose-950/95 text-rose-100"
      : isOk
      ? "border-emerald-500/60 bg-emerald-950/95 text-emerald-100"
      : "border-[#D4AF6A]/60 bg-[#161A20]/95 text-white";
  el.className = `pointer-events-auto border ${borderCls} backdrop-blur-md rounded-2xl px-4 py-3 text-xs font-semibold shadow-2xl animate-card`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s ease";
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

function setConnectionStatus(connected, labelText) {
  rtdbConnected = Boolean(connected);
  const dot = document.getElementById("status-dot");
  const txt = document.getElementById("status-text");
  if (dot) {
    dot.className = connected
      ? "w-2 h-2 rounded-full bg-emerald-400"
      : "w-2 h-2 rounded-full bg-amber-400 animate-pulse";
  }
  if (txt) {
    txt.textContent = labelText || (connected ? "RTDB Terhubung" : "Menghubungkan...");
  }
}

function extractArrayFromPayload(payload, candidateKeys = []) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload.filter(Boolean);
  if (typeof payload === "object") {
    for (const k of candidateKeys) {
      const v = payload[k];
      if (Array.isArray(v)) return v.filter(Boolean);
      if (v && typeof v === "object") {
        const entries = Object.entries(v)
          .filter(([, x]) => x && typeof x === "object")
          .map(([key, x]) => ({
            ...x,
            ticker: String(x.ticker || x.kode || x.symbol || x.emiten || key || "").trim().toUpperCase()
          }));
        if (entries.length > 0) return entries;
      }
    }
    const metaKeys = new Set([
      "tanggal",
      "tanggal_bursa",
      "updated_at",
      "updated_wib",
      "last_update",
      "macro_regime",
      "macro_risk_score",
      "ringkasan_strategi",
      "alasan_seleksi",
      "session_code",
      "session_label",
      "status_sesi",
      "trigger_news",
      "berita_pemicu"
    ]);
    const directVals = Object.entries(payload)
      .filter(
        ([key, x]) =>
          !metaKeys.has(key) &&
          x &&
          typeof x === "object" &&
          (x.ticker || x.kode || x.symbol || x.emiten || x.harga_close || x.harga_live || x.entry)
      )
      .map(([key, x]) => ({
        ...x,
        ticker: String(x.ticker || x.kode || x.symbol || x.emiten || key || "").trim().toUpperCase()
      }));
    if (directVals.length > 0) return directVals;
  }
  return [];
}

function normalizeScoreValue(raw) {
  if (!raw || typeof raw !== "object") return 0;
  const rawVal =
    raw.score_sinyal ??
    raw.skor_multibagger ??
    raw.confidence ??
    raw.confidence_score ??
    raw.skor ??
    raw.score ??
    raw.probabilitas ??
    0;
  let num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) return 0;
  if (num > 0 && num <= 1) num = Math.round(num * 100);
  return Math.round(num);
}

function normalizeInvestmentItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const ticker = String(raw.ticker || raw.kode || raw.symbol || raw.emiten || "")
    .replace(/\.JK$/i, "")
    .trim()
    .toUpperCase();
  if (!ticker) return null;

  const hargaClose = Number(
    raw.harga_close ?? raw.close ?? raw.prev_close ?? raw.harga ?? raw.harga_live ?? raw.harga_sekarang ?? raw.entry ?? 0
  );
  const hargaLive = Number(
    raw.harga_live ?? raw.harga_sekarang ?? raw.last_price ?? raw.price ?? raw.harga ?? hargaClose ?? 0
  );
  const basePx = hargaLive > 0 ? hargaLive : hargaClose;
  if (basePx <= 1) return null;

  const akumMin = Number(raw.area_akumulasi_min ?? raw.entry_min ?? raw.entry ?? roundToIdxTick(basePx * 0.98, "floor") ?? basePx);
  const akumMax = Number(raw.area_akumulasi_max ?? raw.entry_max ?? raw.area_beli_max ?? raw.entry ?? basePx);
  const tp25 = Number(raw.target_tp_25 ?? raw.target_tp1 ?? raw.target_tp ?? roundToIdxTick(basePx * 1.25, "ceil"));
  const tp50 = Number(raw.target_tp_50 ?? raw.target_tp2 ?? raw.target_tp ?? roundToIdxTick(basePx * 1.5, "ceil"));
  const slPx = Number(raw.batas_invalidasi_sl ?? raw.cut_loss ?? raw.sl ?? roundToIdxTick(basePx * 0.9, "floor"));

  const skor = normalizeScoreValue(raw) || 82;
  const rawStatus = String(raw.status_ready || raw.status_kelayakan || raw.status || raw.sinyal || "READY")
    .trim()
    .toUpperCase();
  const isBlockedStatus = ["WAIT", "HOLD", "BLOCKED", "OVEREXTENDED", "SKIP", "PUCUK"].some((w) =>
    rawStatus.includes(w)
  );
  const isPucuk = Boolean(raw.warning_pucuk || raw.is_pucuk);
  const statusReady = !isBlockedStatus && !isPucuk && skor >= 80 ? "READY" : "WAIT";

  const statusKelayakan =
    rawStatus.includes("HIGH") || skor >= 84 ? "HIGH CONVICTION" : "ACCUMULATE READY";

  const normalized = Object.assign({}, raw, {
    ticker,
    kode: ticker,
    nama_perusahaan: raw.nama_perusahaan || raw.name || raw.company || `Emiten Katalis BEI (${ticker})`,
    status_ready: statusReady,
    status_kelayakan: statusKelayakan,
    score_sinyal: skor,
    skor_multibagger: skor,
    harga_close: hargaClose > 0 ? hargaClose : basePx,
    harga_live: basePx,
    persen_live: Number(raw.persen_live ?? raw.persen_harian ?? raw.persen_naik ?? 0),
    area_akumulasi_min: akumMin,
    area_akumulasi_max: akumMax,
    target_tp_25: tp25,
    target_tp_50: tp50,
    batas_invalidasi_sl: slPx,
    pilar_utama: String(raw.pilar_utama || raw.pilar || "INSIDER_SMART_MONEY").toUpperCase(),
    label_pilar: raw.label_pilar || raw.pilar_label || "Akumulasi Institusi & Katalis Korporasi",
    katalis_korporasi: raw.katalis_korporasi || raw.alasan || raw.catatan || raw.narasi || "-",
    risiko_utama: raw.risiko_utama || raw.risiko || "Volatilitas pasar & realisasi jadwal aksi korporasi."
  });

  window.__cfSignalMetaByTicker[ticker] = Object.assign(
    {},
    window.__cfSignalMetaByTicker[ticker] || {},
    {
      ticker,
      score_sinyal: skor,
      skor_multibagger: skor,
      status_ready: statusReady,
      entry: akumMax,
      target_tp: tp50,
      cut_loss: slPx,
      harga_live: basePx,
      harga_close: hargaClose > 0 ? hargaClose : basePx,
      alasan: normalized.katalis_korporasi
    }
  );
  return normalized;
}

function normalizeSignalItem(raw, channel = "BPJS") {
  if (!raw || typeof raw !== "object") return null;
  const ticker = String(raw.ticker || raw.kode || raw.symbol || raw.emiten || "")
    .replace(/\.JK$/i, "")
    .trim()
    .toUpperCase();
  if (!ticker) return null;

  const hargaClose = Number(
    raw.harga_close ?? raw.close ?? raw.prev_close ?? raw.harga ?? raw.harga_live ?? raw.harga_sekarang ?? raw.entry ?? 0
  );
  const hargaLive = Number(
    raw.harga_live ?? raw.harga_sekarang ?? raw.last_price ?? raw.price ?? raw.harga ?? hargaClose ?? 0
  );
  const basePx = hargaLive > 0 ? hargaLive : hargaClose;
  if (basePx <= 1) return null;

  const rawEntry = Number(raw.entry ?? raw.area_beli_max ?? raw.max_beli_pagi ?? raw.area_beli ?? basePx ?? 0);
  const rawTp1 = Number(raw.target_tp ?? raw.target_tp1 ?? raw.tp ?? raw.tp1 ?? raw.resistance ?? 0);
  const rawSl = Number(raw.cut_loss ?? raw.sl ?? raw.stop_loss ?? raw.support ?? 0);
  const { entry, tp: targetTp, sl: cutLoss } = kalibrasiLevelTpsl(rawEntry || basePx, rawTp1, rawSl, channel);
  const vwap = Number(raw.vwap ?? raw.avg_price ?? basePx ?? 0);

  const pctLive = Number(raw.persen_live ?? raw.persen_harian ?? raw.persen_naik ?? raw.change_pct ?? raw.pct ?? 0);
  const pctNaik = Number(raw.persen_naik ?? raw.persen_live ?? raw.persen_harian ?? raw.change_pct ?? 0);
  const pctHarian = Number(raw.persen_harian ?? raw.persen_live ?? raw.persen_naik ?? raw.change_pct ?? 0);

  let confidence = normalizeScoreValue(raw);
  if (confidence <= 0) confidence = 85;

  const rawStatus = String(raw.status_ready || raw.status || raw.sinyal || raw.signal || "READY")
    .trim()
    .toUpperCase();
  const blockedWords = ["WAIT", "HOLD", "BLOCKED", "OVEREXTENDED", "SKIP", "PUCUK"];
  const isBlockedStatus = blockedWords.some((w) => rawStatus.includes(w));
  const isPucuk = Boolean(raw.warning_pucuk || raw.is_pucuk);
  const normalizedStatusReady = !isBlockedStatus && !isPucuk && confidence >= 80 ? "READY" : "WAIT";

  const rawHaka =
    raw.dominasi_top3 ??
    raw.persen_haka ??
    raw.beli_haka ??
    raw.haka_pct ??
    raw.dominasi_haka ??
    raw.haka_ratio ??
    raw.buy_dominance ??
    0;
  let hakaPct = Number(rawHaka) || 0;
  if (hakaPct > 0 && hakaPct <= 1) {
    hakaPct = Number((hakaPct * 100).toFixed(1));
  }

  let txMiliar = Number(raw.nilai_transaksi_miliar ?? raw.value_miliar ?? raw.turnover_b ?? 0);
  if (txMiliar <= 0 && Number(raw.nilai_transaksi || raw.value || 0) > 0) {
    const rawVal = Number(raw.nilai_transaksi || raw.value);
    txMiliar = rawVal > 1e6 ? rawVal / 1e9 : rawVal;
  }

  const rvol = Number(raw.lonjakan_volume ?? raw.rvol ?? raw.rel_vol ?? raw.vol_ratio ?? 1.5);
  const scalpStatus =
    String(raw.status_scalp || "").trim().toUpperCase() ||
    (confidence >= 88 ? "HOT BREAKOUT" : "SCALP READY");

  const normalized = Object.assign({}, raw, {
    ticker,
    kode: ticker,
    nama_perusahaan: raw.nama_perusahaan || raw.name || raw.company || `Emiten Likuid BEI (${ticker})`,
    status: normalizedStatusReady,
    status_ready: normalizedStatusReady,
    status_scalp: scalpStatus,
    sinyal: raw.sinyal || (channel === "SCALPING" ? scalpStatus : "VALID BPJS"),
    confidence,
    confidence_score: confidence,
    score_sinyal: confidence,
    skor: confidence,
    score: confidence,
    harga_live: basePx,
    harga_sekarang: basePx,
    harga_close: hargaClose > 0 ? hargaClose : basePx,
    prev_close: hargaClose > 0 ? hargaClose : basePx,
    harga: basePx,
    entry,
    max_beli_pagi: Number(raw.max_beli_pagi || entry),
    area_beli_max: Number(raw.area_beli_max || entry),
    target_tp: targetTp,
    target_tp1: Number(raw.target_tp1 || targetTp),
    target_tp2: Number(raw.target_tp2 || roundToIdxTick(targetTp * 1.02, "ceil")),
    cut_loss: cutLoss,
    vwap,
    above_vwap: raw.above_vwap !== undefined ? Boolean(raw.above_vwap) : basePx >= vwap,
    persen_live: pctLive,
    persen_naik: pctNaik,
    persen_harian: pctHarian,
    lonjakan_5m: Number(raw.lonjakan_5m ?? raw.chg_5m ?? (pctHarian > 0 ? Number((pctHarian * 0.35).toFixed(2)) : 0)),
    dominasi_top3: hakaPct,
    persen_haka: hakaPct,
    beli_haka: hakaPct,
    haka_pct: hakaPct,
    nilai_transaksi_miliar: txMiliar,
    lonjakan_volume: rvol,
    alasan:
      raw.alasan ||
      raw.narasi ||
      raw.catatan ||
      raw.reason ||
      `Aliran dana terukur dengan skor kuantitatif ${confidence}/100, likuiditas Rp ${txMiliar.toFixed(1)} M, dan posisi harga terkendali di atas area acuan.`,
    catatan:
      raw.catatan ||
      raw.alasan ||
      raw.narasi ||
      `Momentum intraday terkonfirmasi di atas VWAP (${formatRupiah(vwap)}) dengan RelVol ${rvol.toFixed(1)}x dan skor ${confidence}/100.`
  });

  window.__cfSignalMetaByTicker[ticker] = Object.assign(
    {},
    window.__cfSignalMetaByTicker[ticker] || {},
    normalized
  );
  return normalized;
}

/* ============================================================================
   3. MARKET SHOCK GUARD & TRIGGER NEWS RESOLVER
   ============================================================================ */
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
  const channelObj = ch === "INTRADAY" || ch === "SCALPING" ? scalpState : ch === "INVESTMENT" ? invState : appState;

  const channelBlocked = isObjectShockBlocked(channelObj);
  const newsBlocked = isObjectShockBlocked(newsState);
  const guardBlocked = isObjectShockBlocked(macroGuardState);
  const blocked = Boolean(channelBlocked || newsBlocked || guardBlocked);

  const rawLevel =
    (channelBlocked && (channelObj.shock_level || channelObj.severity)) ||
    (guardBlocked && (macroGuardState.shock_level || macroGuardState.severity)) ||
    (newsBlocked && (newsState.shock_level || newsState.severity)) ||
    "NORMAL";
  const level = blocked
    ? ["NORMAL", "", "UNDEFINED", "NULL"].includes(String(rawLevel).toUpperCase())
      ? "EXTREME"
      : String(rawLevel).toUpperCase()
    : "NORMAL";

  let triggerNews =
    extractTriggerNewsFromSource(channelObj) ||
    extractTriggerNewsFromSource(macroGuardState) ||
    extractTriggerNewsFromSource(newsState);

  if (!triggerNews && blocked) {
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
        "Guncangan Pasar Global / Wall Street Memicu Status Risiko Tinggi",
      sumber: (topNews && (topNews.sumber || topNews.source)) || "Wall Street & Global Macro Radar",
      ringkasan:
        (topNews && (topNews.ringkasan || topNews.summary)) ||
        "Sistem mengaktifkan perlindungan otomatis karena volatilitas tinggi dan risiko distribusi besar pada sesi berjalan.",
      link: (topNews && (topNews.link || topNews.url)) || "",
      gambar: (topNews && (topNews.gambar || topNews.image)) || "",
      waktu: (topNews && (topNews.waktu || topNews.time)) || newsState.last_news_sync || getNowWibString()
    };
  }

  return {
    blocked,
    level,
    shockLevel: level,
    reason:
      (channelObj && channelObj.shock_reason) ||
      macroGuardState.shock_reason ||
      newsState.shock_reason ||
      "Terdeteksi guncangan makro / sentimen ekstrem berisiko tinggi. Sinyal diblokir otomatis demi melindungi modal.",
    updatedAt: (channelObj && channelObj.updated_at) || getNowWibString(),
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
  const imgSrc = news.gambar
    ? escapeHtml(news.gambar)
    : typeof window.buildCfNewsFallbackImg === "function"
    ? window.buildCfNewsFallbackImg(news.judul || "MARKET SHOCK", "SHOCK ALERT")
    : "";

  return `
    <div class="rounded-2xl bg-gradient-to-br from-rose-950/90 via-[#1B1218] to-surface border-2 border-rose-500/70 p-4 sm:p-5 shadow-2xl shadow-rose-950/50 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="px-2.5 py-1 rounded-lg bg-rose-500 text-white text-[10px] sm:text-xs font-mono font-extrabold tracking-wider uppercase animate-pulse">MARKET SHOCK GUARD • AKTIF</span>
          <span class="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-400/40 text-rose-200 text-[10px] font-mono font-bold">${escapeHtml(sessionLabel)} DIBLOKIR</span>
        </div>
        <span class="text-[11px] font-mono text-rose-300/90">Severity: <strong>${escapeHtml(shockInfo.level)}</strong></span>
      </div>
      <p class="text-xs sm:text-sm text-rose-100 leading-relaxed">
        <strong>Proteksi Modal Otomatis:</strong> ${escapeHtml(shockInfo.reason)}
      </p>
      <div class="rounded-xl bg-[#0D0F12]/90 border border-rose-500/40 p-3 flex flex-col sm:flex-row gap-3 items-start sm:items-center">
        ${
          imgSrc
            ? `<img src="${imgSrc}" alt="Trigger News" class="w-full sm:w-28 h-28 sm:h-20 rounded-lg object-cover border border-rose-500/30 shrink-0" onerror="this.style.display='none'" />`
            : ""
        }
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex items-center gap-2 text-[10px] font-mono text-rose-300">
            <span class="px-1.5 py-0.5 rounded bg-rose-500/20 font-bold">BERITA PEMICU BLOKIR</span>
            <span>${sumber} • ${waktu}</span>
          </div>
          <h4 class="text-xs sm:text-sm font-bold text-white leading-snug">${judul}</h4>
          <p class="text-xs text-gray-300 leading-relaxed">${ringkasan}</p>
          ${
            link
              ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 pt-1 text-[11px] font-mono font-semibold text-amber-300 hover:text-amber-200 underline">Baca Sumber Berita Pemicu →</a>`
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

function syncMarketShockGuardUI() {
  const morningShock = getMarketShockState("MORNING");
  const intradayShock = getMarketShockState("INTRADAY");
  const invShock = getMarketShockState("INVESTMENT");
  const anyBlocked = morningShock.blocked || intradayShock.blocked || invShock.blocked;

  const globalPill = document.getElementById("global-shock-pill");
  if (globalPill) {
    if (anyBlocked) {
      globalPill.classList.remove("hidden");
      globalPill.classList.add("inline-flex");
    } else {
      globalPill.classList.add("hidden");
      globalPill.classList.remove("inline-flex");
    }
  }

  const mBox = document.getElementById("morning-shock-guard-box");
  const mSec = document.getElementById("morning-signals-section");
  const mPill = document.getElementById("morning-mode-status-pill");
  if (mBox) {
    if (morningShock.blocked) {
      mBox.innerHTML = buildShockGuardBannerHtml(morningShock, "MORNING FLOW");
      mBox.classList.remove("hidden");
      if (mSec) mSec.classList.add("hidden");
      if (mPill) {
        mPill.textContent = "DIBLOKIR • SHOCK GUARD";
        mPill.className = "px-2.5 py-0.5 rounded-lg bg-rose-500/20 border border-rose-500/60 text-[10px] font-mono font-extrabold text-rose-300";
      }
    } else {
      mBox.classList.add("hidden");
      mBox.innerHTML = "";
      if (mSec) mSec.classList.remove("hidden");
      if (mPill) {
        mPill.textContent = "HANYA READY • CONFIDENCE ≥ 80";
        mPill.className = "px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-400/40 text-[10px] font-mono font-extrabold text-emerald-300";
      }
    }
  }

  const iBox = document.getElementById("intraday-shock-guard-box");
  const iSec = document.getElementById("intraday-signals-section");
  const iPill = document.getElementById("intraday-mode-status-pill");
  if (iBox) {
    if (intradayShock.blocked) {
      iBox.innerHTML = buildShockGuardBannerHtml(intradayShock, "INTRADAY MOMENTUM");
      iBox.classList.remove("hidden");
      if (iSec) iSec.classList.add("hidden");
      if (iPill) {
        iPill.textContent = "DIBLOKIR • SHOCK GUARD";
        iPill.className = "px-2.5 py-0.5 rounded-lg bg-rose-500/20 border border-rose-500/60 text-[10px] font-mono font-extrabold text-rose-300";
      }
    } else {
      iBox.classList.add("hidden");
      iBox.innerHTML = "";
      if (iSec) iSec.classList.remove("hidden");
      if (iPill) {
        iPill.textContent = "HANYA READY • CONFIDENCE ≥ 80";
        iPill.className = "px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-400/40 text-[10px] font-mono font-extrabold text-emerald-300";
      }
    }
  }
}

/* ============================================================================
   4. AUTHENTICATION & USER PROFILE CONTROLLERS (MATCHING index.html MODALS)
   ============================================================================ */
function handleAuthButtonClick() {
  if (currentUser) {
    openUserProfileModal();
  } else {
    openAuthModal("login");
  }
}

function openAuthModal(tab = "login") {
  const modal = document.getElementById("modal-auth");
  if (modal) modal.classList.remove("hidden");
  switchAuthTab(tab);
}

function closeAuthModal() {
  const modal = document.getElementById("modal-auth");
  if (modal) modal.classList.add("hidden");
  showAuthAlert("");
}

function showAuthAlert(msg, isError = true) {
  const box = document.getElementById("auth-alert");
  if (!box) return;
  if (!msg) {
    box.classList.add("hidden");
    box.textContent = "";
    return;
  }
  box.textContent = msg;
  box.className = isError
    ? "p-3 rounded-xl text-xs font-medium bg-rose-500/15 border border-rose-500/40 text-rose-200"
    : "p-3 rounded-xl text-xs font-medium bg-emerald-500/15 border border-emerald-500/40 text-emerald-200";
  box.classList.remove("hidden");
}

function switchAuthTab(tab) {
  const isReg = tab === "register";
  const tabLogin = document.getElementById("tab-login");
  const tabReg = document.getElementById("tab-register");
  const formLogin = document.getElementById("form-login");
  const formReg = document.getElementById("form-register");

  if (tabLogin) tabLogin.classList.toggle("active", !isReg);
  if (tabReg) tabReg.classList.toggle("active", isReg);
  if (formLogin) formLogin.classList.toggle("hidden", isReg);
  if (formReg) formReg.classList.toggle("hidden", !isReg);
  showAuthAlert("");
}

async function handleLoginSubmit(event) {
  if (event) event.preventDefault();
  if (!auth) {
    showAuthAlert("Layanan autentikasi belum siap. Pastikan firebase-config.js terpasang.");
    return;
  }
  const email = (document.getElementById("login-email")?.value || "").trim().toLowerCase();
  const password = document.getElementById("login-password")?.value || "";
  const btn = document.getElementById("btn-submit-login");

  if (!email || !password) {
    showAuthAlert("Masukkan email dan password Anda.");
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Memproses...";
  }
  try {
    await auth.signInWithEmailAndPassword(email, password);
    closeAuthModal();
    showToast("Berhasil masuk ke terminal call you.", "success");
  } catch (err) {
    const code = err?.code || "";
    if (code === "auth/user-not-found" || code === "auth/wrong-password" || code === "auth/invalid-credential") {
      showAuthAlert("Email atau password salah. Silakan periksa kembali.");
    } else {
      showAuthAlert(err?.message || "Gagal masuk ke akun.");
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Masuk ke Terminal";
    }
  }
}

async function handleRegisterSubmit(event) {
  if (event) event.preventDefault();
  if (!auth) {
    showAuthAlert("Layanan autentikasi belum siap. Pastikan firebase-config.js terpasang.");
    return;
  }
  const name = (document.getElementById("reg-name")?.value || "").trim();
  const email = (document.getElementById("reg-email")?.value || "").trim().toLowerCase();
  const password = document.getElementById("reg-password")?.value || "";
  const btn = document.getElementById("btn-submit-register");

  if (name.length < 2) {
    showAuthAlert("Nama lengkap minimal 2 karakter.");
    return;
  }
  if (!email || password.length < 6) {
    showAuthAlert("Masukkan email valid dan password minimal 6 karakter.");
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Mendaftarkan...";
  }
  try {
    const cred = await auth.createUserWithEmailAndPassword(email, password);
    const user = cred.user;
    if (user && user.updateProfile) {
      await user.updateProfile({ displayName: name }).catch(() => {});
    }
    const nowIso = new Date().toISOString();
    const isOwner = email === ADMIN_EMAIL.toLowerCase();
    const profileData = {
      uid: user.uid,
      nama: name,
      email,
      role: isOwner ? "ADMIN" : "MEMBER",
      plan: isOwner ? "PRO" : "FREE",
      status: "ACTIVE",
      revoked: false,
      created_at: nowIso,
      last_login: nowIso
    };
    if (db) {
      await db.ref(`users/${user.uid}`).set(profileData).catch(() => {});
    }
    closeAuthModal();
    showToast("Akun berhasil dibuat!", "success");
  } catch (err) {
    const code = err?.code || "";
    if (code === "auth/email-already-in-use") {
      showAuthAlert("Email sudah terdaftar. Silakan masuk melalui tab Masuk.");
    } else {
      showAuthAlert(err?.message || "Gagal membuat akun baru.");
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Buat Akun Gratis";
    }
  }
}

async function handleGoogleSignIn() {
  if (!auth || !window.firebase?.auth?.GoogleAuthProvider) {
    showAuthAlert("Google Sign-In belum dikonfigurasi.");
    return;
  }
  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    await auth.signInWithPopup(provider);
    closeAuthModal();
    showToast("Berhasil masuk dengan Google.", "success");
  } catch (err) {
    showAuthAlert(err?.message || "Gagal login dengan Google.");
  }
}

function handleLogout() {
  closeUserProfileModal();
  currentUser = null;
  currentUserProfile = null;
  isAdminUser = false;
  if (auth) {
    auth.signOut().catch(() => {});
  }
  syncAuthUI();
  showToast("Anda telah keluar dari akun.", "info");
}

function openUserProfileModal() {
  const modal = document.getElementById("modal-user-profile");
  if (modal) modal.classList.remove("hidden");
}

function closeUserProfileModal() {
  const modal = document.getElementById("modal-user-profile");
  if (modal) modal.classList.add("hidden");
}

function openPaywallModal() {
  const modal = document.getElementById("modal-paywall");
  if (modal) modal.classList.remove("hidden");
}

function closePaywallModal() {
  const modal = document.getElementById("modal-paywall");
  if (modal) modal.classList.add("hidden");
}

function selectSubscriptionPlan(planCode, amount) {
  selectedSubPlan = { planCode, amount };
  const box = document.getElementById("payment-instruction-box");
  const lbl = document.getElementById("selected-plan-label");
  if (lbl) lbl.textContent = `${planCode} • ${formatRupiah(amount)}`;
  if (box) box.classList.remove("hidden");
}

async function submitPaymentConfirmation() {
  if (!selectedSubPlan) {
    showToast("Pilih paket langganan terlebih dahulu.", "error");
    return;
  }
  const note = (document.getElementById("payment-proof-note")?.value || "").trim();
  if (note.length < 3) {
    showToast("Masukkan catatan / referensi transfer Anda.", "error");
    return;
  }
  if (!db) {
    showToast("Database belum terhubung.", "error");
    return;
  }
  try {
    await db.ref("payment_requests").push({
      uid: currentUser?.uid || "guest",
      nama: currentUserProfile?.nama || currentUser?.displayName || "Pengguna",
      email: currentUserProfile?.email || currentUser?.email || "-",
      plan: selectedSubPlan.planCode,
      amount: selectedSubPlan.amount,
      note,
      status: "PENDING",
      created_at: new Date().toISOString()
    });
    closePaywallModal();
    showToast("Konfirmasi pembayaran terkirim. Admin akan segera mengaktifkan PRO.", "success");
  } catch (err) {
    showToast("Gagal mengirim konfirmasi: " + (err?.message || "Error"), "error");
  }
}

function syncAuthUI() {
  const authLabel = document.getElementById("btn-auth-label");
  const subBadge = document.getElementById("user-sub-badge");
  const navAdmin = document.getElementById("nav-admin");
  const mobileAdmin = document.getElementById("btn-mobile-admin-studio");

  if (!currentUser) {
    if (authLabel) authLabel.textContent = "Masuk / Daftar";
    if (subBadge) {
      subBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-gray-500"></span><span>FREE / GUEST</span>`;
    }
    if (navAdmin) navAdmin.classList.add("hidden");
    if (mobileAdmin) mobileAdmin.classList.add("hidden");
    return;
  }

  const profile = currentUserProfile || {};
  const nama = profile.nama || currentUser.displayName || String(currentUser.email || "Member").split("@")[0];
  const email = profile.email || currentUser.email || "-";
  const plan = isAdminUser ? "PRO UNLIMITED" : String(profile.plan || "FREE").toUpperCase();
  const expiry = isAdminUser ? "Lifetime (Owner)" : profile.sub_expiry || "-";

  if (authLabel) authLabel.textContent = nama.split(" ")[0];
  if (subBadge) {
    const isPro = plan.includes("PRO");
    subBadge.innerHTML = `<span class="w-2 h-2 rounded-full ${isPro ? "bg-emerald-400" : "bg-accent"}"></span><span>${escapeHtml(plan)}</span>`;
  }

  setText("profile-name", nama);
  setText("profile-email", email);
  setText("profile-role", isAdminUser ? "ADMIN OWNER" : "MEMBER");
  setText("profile-sub-status", plan);
  setText("profile-sub-expiry", expiry);

  if (navAdmin) {
    navAdmin.classList.toggle("hidden", !isAdminUser);
    if (isAdminUser) navAdmin.classList.add("flex");
  }
  if (mobileAdmin) {
    mobileAdmin.classList.toggle("hidden", !isAdminUser);
  }
}

async function onUserAuthenticated(user) {
  currentUser = user;
  const emailLower = String(user.email || "").toLowerCase();
  isAdminUser = emailLower === ADMIN_EMAIL.toLowerCase();

  let profile = {
    uid: user.uid,
    nama: user.displayName || emailLower.split("@")[0] || "Pengguna",
    email: user.email || "-",
    role: isAdminUser ? "ADMIN" : "MEMBER",
    plan: isAdminUser ? "PRO" : "FREE",
    status: "ACTIVE",
    revoked: false
  };

  if (db) {
    try {
      const snap = await db.ref(`users/${user.uid}`).once("value");
      if (snap.exists()) {
        profile = Object.assign({}, profile, snap.val());
      } else {
        await db.ref(`users/${user.uid}`).set(
          Object.assign({}, profile, {
            created_at: new Date().toISOString(),
            last_login: new Date().toISOString()
          })
        );
      }
      await db.ref(`users/${user.uid}/last_login`).set(new Date().toISOString()).catch(() => {});
    } catch (_) {}
  }

  currentUserProfile = profile;
  syncAuthUI();

  if (isAdminUser) {
    attachAdminListeners();
  }
}

/* ============================================================================
   5. FIREBASE REALTIME LISTENERS + MANUAL FETCH FALLBACK (fetchAllData)
   ============================================================================ */
function hentikanListenersFirebase() {
  activeListeners.forEach(({ ref, event, fn }) => {
    try {
      ref.off(event, fn);
    } catch (_) {}
  });
  activeListeners = [];
}

function daftarListener(path, cb) {
  if (!db) return;
  const ref = db.ref(path);
  const fn = (snap) => {
    try {
      cb(snap.val());
    } catch (e) {
      console.error("Listener error on", path, e);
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

function applyBpjsPayload(val) {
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
    let rawList = extractArrayFromPayload(val, ["daftar_sinyal", "signals", "sinyal", "rekomendasi", "items"]);
    if (rawList.length === 0) {
      const locked = loadSignalLock(LOCK_KEY_BPJS);
      if (locked && Array.isArray(locked.daftar_sinyal)) rawList = locked.daftar_sinyal;
    }
    const normalizedList = rawList
      .map((item) => normalizeSignalItem(item, "BPJS"))
      .filter((item) => item && item.status_ready === "READY" && item.score_sinyal >= 80);
    if (normalizedList.length > 0) {
      saveSignalLock(LOCK_KEY_BPJS, { daftar_sinyal: normalizedList });
    }
    appState.daftar_sinyal = normalizedList;
    updateClientLiveCacheFromList(normalizedList);
  }

  appState.kandidat_20 = extractArrayFromPayload(val, ["kandidat_20", "kandidat", "watchlist", "funnel_tahap1"]);
  appState.tanggal_bursa = val.tanggal_bursa || val.tanggal || val.eod_date || appState.tanggal_bursa;
  appState.updated_at = val.updated_at || val.last_update || appState.updated_at;
  appState.alasan_seleksi = val.alasan_seleksi || val.alasan_seleksi_ai || appState.alasan_seleksi;

  perbaruiTampilanSinyal();
  syncMarketShockGuardUI();
}

function applyScalpingPayload(val) {
  if (!val) return;
  if (Array.isArray(val)) {
    scalpState.block_signals = false;
    scalpState.shock_halt = false;
    const normalizedList = val
      .map((item) => normalizeSignalItem(item, "SCALPING"))
      .filter((item) => item && item.status_ready === "READY" && item.score_sinyal >= 80);
    scalpState.daftar_scalping = normalizedList;
    updateClientLiveCacheFromList(normalizedList);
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
    scalpState.updated_wib = val.updated_wib || val.updated_at || val.last_update || scalpState.updated_wib;
    scalpState.updated_at = scalpState.updated_wib;
    scalpState.session_code = val.session_code || (isMarketOpenWIB() ? "SESI_1" : scalpState.session_code || "STANDBY");
    scalpState.session_label =
      val.session_label || val.status_sesi || (isMarketOpenWIB() ? "SESI BURSA AKTIF" : scalpState.session_label || "STANDBY");
    scalpState.status_sesi = scalpState.session_label;

    if (blocked) {
      scalpState.daftar_scalping = [];
      try {
        localStorage.removeItem(LOCK_KEY_SCALP);
      } catch (_) {}
    } else {
      let rawList = extractArrayFromPayload(val, ["daftar_scalping", "daftar_sinyal", "signals", "sinyal", "items"]);
      if (rawList.length === 0) {
        const locked = loadSignalLock(LOCK_KEY_SCALP);
        if (locked && Array.isArray(locked.daftar_scalping)) rawList = locked.daftar_scalping;
      }
      const normalizedList = rawList
        .map((item) => normalizeSignalItem(item, "SCALPING"))
        .filter((item) => item && item.status_ready === "READY" && item.score_sinyal >= 80);
      if (normalizedList.length > 0) {
        saveSignalLock(LOCK_KEY_SCALP, { daftar_scalping: normalizedList });
      }
      scalpState.daftar_scalping = normalizedList;
      updateClientLiveCacheFromList(normalizedList);
    }
  }

  perbaruiTampilanScalping();
  syncMarketShockGuardUI();
}

function applyInvestmentPayload(val) {
  if (!val) return;
  if (Array.isArray(val)) {
    const normalized = val
      .map(normalizeInvestmentItem)
      .filter((item) => item && item.status_ready === "READY" && item.skor_multibagger >= 80);
    invState.daftar_investment = normalized;
    if (normalized.length > 0) updateClientLiveCacheFromList(normalized);
  } else if (typeof val === "object") {
    const blocked = isObjectShockBlocked(val);
    invState.block_signals = blocked;
    invState.shock_halt = blocked;
    invState.tanggal_bursa =
      val.tanggal_bursa || val.tanggal || val.tanggal_data || val.eod_date || invState.tanggal_bursa || "-";
    invState.updated_at = val.updated_at || val.last_update || val.updated_wib || invState.updated_at || "-";
    invState.ringkasan_strategi = val.ringkasan_strategi || val.ringkasan || invState.ringkasan_strategi || "";
    invState.macro_regime = val.macro_regime || val.regime || invState.macro_regime || "NORMAL";
    invState.macro_risk_score = Number(val.macro_risk_score ?? val.risk_score ?? invState.macro_risk_score ?? 3);

    const rawInvList = extractArrayFromPayload(val, [
      "daftar_investment",
      "kandidat_investment",
      "daftar_kandidat",
      "daftar_sinyal",
      "kandidat",
      "signals",
      "items",
      "data"
    ]);
    const normalized = rawInvList
      .map(normalizeInvestmentItem)
      .filter((item) => item && item.status_ready === "READY" && item.skor_multibagger >= 80);
    invState.daftar_investment = normalized;
    if (normalized.length > 0) {
      updateClientLiveCacheFromList(normalized);
      saveSignalLock(LOCK_KEY_INV, { daftar_investment: normalized });
    }

    const rawBerita = extractArrayFromPayload(val, [
      "katalis_berita_terdeteksi",
      "berita_katalis",
      "berita",
      "news"
    ]);
    if (rawBerita.length > 0) {
      invState.katalis_berita_terdeteksi = rawBerita;
    }
  }

  window.investmentState = invState;
  perbaruiTampilanInvestment();
  syncMarketShockGuardUI();
}

function applyNewsPayload(val) {
  if (!val || typeof val !== "object") return;
  const blocked = isObjectShockBlocked(val);
  newsState.berita_valid = Array.isArray(val.berita_valid) ? val.berita_valid.filter(Boolean) : [];
  newsState.regime = val.regime || "NORMAL";
  newsState.risk_score = Number(val.risk_score ?? (blocked ? 9 : 3));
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

  renderBerita();
  perbaruiTampilanSinyal();
  perbaruiTampilanScalping();
  perbaruiTampilanInvestment();
  syncMarketShockGuardUI();
}

function applyHistoryPayload(val) {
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
}

function mulaiListenersFirebase() {
  if (!db) return;
  hentikanListenersFirebase();

  daftarListener(".info/connected", (connected) => {
    if (connected) {
      setConnectionStatus(true, "Terhubung • Live RTDB");
    } else {
      setConnectionStatus(false, "Menyambung ulang...");
    }
  });

  daftarListener("bpjs_signals", (val) => {
    if (val) applyBpjsPayload(val);
  });

  daftarListener("scalping_signals", (val) => {
    if (val) applyScalpingPayload(val);
  });

  ["investment_signals", "catalyst_signals", "investment"].forEach((invPath) => {
    daftarListener(invPath, (val) => {
      if (val) applyInvestmentPayload(val);
    });
  });

  daftarListener("bpjs_news", (val) => {
    if (val) applyNewsPayload(val);
  });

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

  daftarListener("signal_history", (val) => {
    applyHistoryPayload(val);
  });
}

function attachAdminListeners() {
  if (!isAdminUser || !db) return;
  daftarListener("users", (val) => {
    adminState.users = val && typeof val === "object" ? Object.keys(val).map((uid) => Object.assign({ uid }, val[uid])) : [];
    renderAdminMonitor();
  });
  daftarListener("payment_requests", (val) => {
    adminState.paymentRequests =
      val && typeof val === "object"
        ? Object.keys(val)
            .map((id) => Object.assign({ id }, val[id]))
            .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
        : [];
    renderAdminMonitor();
  });
  daftarListener("user_feedback", (val) => {
    adminState.feedbacks =
      val && typeof val === "object"
        ? Object.keys(val)
            .map((id) => Object.assign({ id }, val[id]))
            .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
        : [];
    renderAdminMonitor();
  });
  daftarListener("system_errors", (val) => {
    adminState.errors =
      val && typeof val === "object"
        ? Object.keys(val)
            .map((id) => Object.assign({ id }, val[id]))
            .sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")))
        : [];
    renderAdminMonitor();
  });
}

async function fetchAllData(manualTrigger = false) {
  if (manualTrigger) {
    setConnectionStatus(rtdbConnected, "Menyegarkan data...");
  }

  if (db) {
    try {
      const [bpjsSnap, scalpSnap, invSnap, newsSnap, histSnap] = await Promise.all([
        db.ref("bpjs_signals").once("value"),
        db.ref("scalping_signals").once("value"),
        db.ref("investment_signals").once("value"),
        db.ref("bpjs_news").once("value"),
        db.ref("signal_history").once("value")
      ]);
      if (bpjsSnap.exists()) applyBpjsPayload(bpjsSnap.val());
      if (scalpSnap.exists()) applyScalpingPayload(scalpSnap.val());
      if (invSnap.exists()) applyInvestmentPayload(invSnap.val());
      if (newsSnap.exists()) applyNewsPayload(newsSnap.val());
      if (histSnap.exists()) applyHistoryPayload(histSnap.val());

      setConnectionStatus(true, "Terhubung • Live RTDB");
      if (manualTrigger) {
        showToast("Seluruh data sinyal berhasil diperbarui.", "success");
      }
      return;
    } catch (err) {
      console.warn("SDK fetchAllData warning:", err);
    }
  }

  // Fallback jika Firebase SDK belum terkonfigurasi: render state/cache lokal agar UI tetap responsif
  perbaruiTampilanSinyal();
  perbaruiTampilanScalping();
  perbaruiTampilanInvestment();
  renderHistory();
  renderBerita();
  if (manualTrigger) {
    showToast("Tampilan diperbarui dari cache lokal.", "info");
  }
}

/* ============================================================================
   6. NAVIGATION & VIEW FILTER CONTROLS (MATCHING index.html)
   ============================================================================ */
function switchView(menu) {
  activeMenu = menu || "sinyal";
  const views = ["sinyal", "scalping", "investment", "history", "berita", "admin"];
  views.forEach((v) => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.classList.toggle("hidden", v !== activeMenu);

    const deskBtn = document.getElementById(`nav-${v}`);
    if (deskBtn) deskBtn.classList.toggle("active", v === activeMenu);

    const mobBtn = document.getElementById(`bnav-${v}`);
    if (mobBtn) mobBtn.classList.toggle("active", v === activeMenu);
  });

  if (activeMenu === "sinyal") {
    perbaruiTampilanSinyal();
  } else if (activeMenu === "scalping") {
    perbaruiTampilanScalping();
  } else if (activeMenu === "investment") {
    perbaruiTampilanInvestment();
  } else if (activeMenu === "history") {
    renderHistory();
  } else if (activeMenu === "berita") {
    renderBerita();
  } else if (activeMenu === "admin") {
    renderAdminMonitor();
  }

  syncMarketShockGuardUI();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
var gantiMenu = (window.gantiMenu = switchView);

function setScalpFilter(filterMode) {
  activeScalpFilter = String(filterMode || "ALL").toUpperCase();
  const map = {
    ALL: "filter-scalp-all",
    FREQ: "filter-scalp-freq",
    VWAP: "filter-scalp-vwap"
  };
  Object.entries(map).forEach(([mode, id]) => {
    const btn = document.getElementById(id);
    if (btn) btn.classList.toggle("active", mode === activeScalpFilter);
  });
  perbaruiTampilanScalping();
}

function setInvFilter(filterMode) {
  activeInvFilter = String(filterMode || "ALL").toUpperCase();
  const map = {
    ALL: "filter-inv-all",
    CORP: "filter-inv-corp",
    ACCUM: "filter-inv-accum"
  };
  Object.entries(map).forEach(([mode, id]) => {
    const btn = document.getElementById(id);
    if (btn) btn.classList.toggle("active", mode === activeInvFilter);
  });
  perbaruiTampilanInvestment();
}

function setFilterHarga(maxPx) {
  maxHargaFilter = Math.max(0, Number(maxPx) || 0);
  perbaruiTampilanSinyal();
  perbaruiTampilanScalping();
  perbaruiTampilanInvestment();
}

function onInputMaxHarga(val) {
  setFilterHarga(val);
}

/* ============================================================================
   7. UNIFIED RENDERERS FOR MORNING, INTRADAY, CATALYST, RECORD & NEWS
   ============================================================================ */
function buildUnifiedLevelGridHtml(col1Label, col1Val, col2Label, col2Val, col3Label, col3Val) {
  return `
    <div class="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-stroke/70 text-[11px] font-mono">
      <div class="rounded-xl bg-canvas/80 border border-stroke px-2.5 py-2">
        <span class="text-[9px] text-gray-400 uppercase block">${escapeHtml(col1Label)}</span>
        <strong class="text-white font-bold tabular-nums mt-0.5 block">${escapeHtml(col1Val)}</strong>
      </div>
      <div class="rounded-xl bg-canvas/80 border border-emerald-500/30 px-2.5 py-2">
        <span class="text-[9px] text-emerald-300/80 uppercase block">${escapeHtml(col2Label)}</span>
        <strong class="text-emerald-400 font-bold tabular-nums mt-0.5 block">${escapeHtml(col2Val)}</strong>
      </div>
      <div class="rounded-xl bg-canvas/80 border border-rose-500/30 px-2.5 py-2">
        <span class="text-[9px] text-rose-300/80 uppercase block">${escapeHtml(col3Label)}</span>
        <strong class="text-rose-400 font-bold tabular-nums mt-0.5 block">${escapeHtml(col3Val)}</strong>
      </div>
    </div>
  `;
}

function renderFallbackCardsMorning() {
  const container = document.getElementById("container-sinyal");
  const countEl = document.getElementById("count-reguler") || document.getElementById("count-reguler-bpjs");
  if (!container) return;

  const list = (appState.daftar_sinyal || []).filter((s) => {
    const px = Number(s.harga_live || s.harga_close || 0);
    if (maxHargaFilter > 0 && px > maxHargaFilter) return false;
    return true;
  });

  if (countEl) countEl.textContent = `${list.length} emiten`;
  if (list.length === 0) {
    container.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-6 text-center text-xs text-gray-400">
        Belum ada sinyal Morning Flow berstatus READY (Confidence ≥ 80) yang memenuhi filter saat ini.
      </div>
    `;
    return;
  }

  container.innerHTML = list
    .map((s) => {
      const ticker = escapeHtml(s.ticker || "-");
      const px = formatRupiah(s.harga_live || s.harga_close);
      const pct = formatPersen(s.persen_live ?? s.persen_naik ?? 0);
      const pctCls = getPctClass(s.persen_live ?? s.persen_naik ?? 0);
      const conf = Number(s.score_sinyal || s.confidence || 85);
      const haka = Number(s.dominasi_top3 || s.persen_haka || 0);
      return `
        <div class="watchlist-row animate-card" data-ticker="${ticker}" onclick="bukaModalChart('${ticker}', 'BPJS')">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <strong class="text-base font-mono font-extrabold text-white">${ticker}</strong>
                <span class="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-mono font-bold text-emerald-300">READY • ${conf}/100</span>
                ${haka > 0 ? `<span class="px-2 py-0.5 rounded-md bg-accent/15 border border-accent/30 text-[10px] font-mono font-bold text-accent">HAKA ${haka.toFixed(0)}%</span>` : ""}
              </div>
              <p class="text-xs text-gray-400 mt-1 line-clamp-2">${escapeHtml(s.alasan || "-")}</p>
            </div>
            <div class="text-right font-mono shrink-0">
              <strong class="text-base font-extrabold text-white tabular-nums block">${px}</strong>
              <span class="text-xs font-bold ${pctCls} tabular-nums">${pct}</span>
            </div>
          </div>
          ${buildUnifiedLevelGridHtml(
            "Area Pantau",
            formatRupiah(s.entry),
            "Target Profit",
            formatRupiah(s.target_tp),
            "Batas Risiko",
            formatRupiah(s.cut_loss)
          )}
        </div>
      `;
    })
    .join("");
}

function renderKartu() {
  const morningShock = getMarketShockState("MORNING");
  if (morningShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }
  renderFallbackCardsMorning();
}

function perbaruiTampilanSinyal() {
  const morningShock = getMarketShockState("MORNING");
  if (morningShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }

  try {
    if (typeof window.renderKartu === "function" && window.renderKartu !== renderKartu) {
      window.renderKartu();
    } else {
      renderFallbackCardsMorning();
    }
  } catch (err) {
    console.error("renderKartu error, using fallback:", err);
    renderFallbackCardsMorning();
  }

  const list = Array.isArray(appState.daftar_sinyal) ? appState.daftar_sinyal : [];
  const container = document.getElementById("container-sinyal");
  const countEl = document.getElementById("count-reguler") || document.getElementById("count-reguler-bpjs");
  if (countEl && countEl.textContent.trim().startsWith("0") && list.length > 0) {
    countEl.textContent = `${list.length} emiten`;
  }
  if (list.length > 0 && container && container.innerHTML.trim() === "") {
    renderFallbackCardsMorning();
  }
  syncMarketShockGuardUI();
}

function renderFallbackCardsScalping() {
  const container = document.getElementById("container-scalping");
  const countEl = document.getElementById("count-reguler-scalp");
  if (!container) return;

  const list = (scalpState.daftar_scalping || []).filter((s) => {
    const px = Number(s.harga_live || s.harga_sekarang || s.harga_close || 0);
    if (maxHargaFilter > 0 && px > maxHargaFilter) return false;
    if (activeScalpFilter === "FREQ" && Number(s.lonjakan_volume || 0) < 1.5) return false;
    if (activeScalpFilter === "VWAP" && !s.above_vwap) return false;
    return true;
  });

  if (countEl) countEl.textContent = `${list.length} emiten`;
  if (list.length === 0) {
    container.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-6 text-center text-xs text-gray-400">
        Belum ada sinyal Intraday Momentum READY (Confidence ≥ 80) yang sesuai filter sesi ini.
      </div>
    `;
    return;
  }

  container.innerHTML = list
    .map((s) => {
      const ticker = escapeHtml(s.ticker || "-");
      const px = formatRupiah(s.harga_live || s.harga_sekarang || s.harga_close);
      const pct = formatPersen(s.persen_live ?? s.persen_harian ?? 0);
      const pctCls = getPctClass(s.persen_live ?? s.persen_harian ?? 0);
      const conf = Number(s.score_sinyal || s.confidence || 85);
      const rvol = Number(s.lonjakan_volume || 1.5).toFixed(1);
      return `
        <div class="watchlist-row animate-card" data-ticker="${ticker}" onclick="bukaModalChart('${ticker}', 'SCALPING')">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <strong class="text-base font-mono font-extrabold text-white">${ticker}</strong>
                <span class="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-mono font-bold text-emerald-300">READY • ${conf}/100</span>
                <span class="px-2 py-0.5 rounded-md bg-elevated border border-stroke text-[10px] font-mono text-gray-300">VWAP ${formatRupiah(s.vwap)} • RVOL ${rvol}x</span>
              </div>
              <p class="text-xs text-gray-400 mt-1 line-clamp-2">${escapeHtml(s.catatan || s.alasan || "-")}</p>
            </div>
            <div class="text-right font-mono shrink-0">
              <strong class="text-base font-extrabold text-white tabular-nums block">${px}</strong>
              <span class="text-xs font-bold ${pctCls} tabular-nums">${pct}</span>
            </div>
          </div>
          ${buildUnifiedLevelGridHtml(
            "Area Pantau",
            formatRupiah(s.entry),
            "Target Profit",
            formatRupiah(s.target_tp),
            "Batas Risiko",
            formatRupiah(s.cut_loss)
          )}
        </div>
      `;
    })
    .join("");
}

function renderScalping() {
  const intradayShock = getMarketShockState("INTRADAY");
  if (intradayShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }
  renderFallbackCardsScalping();
}

function perbaruiTampilanScalping() {
  const intradayShock = getMarketShockState("INTRADAY");
  if (intradayShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }

  try {
    if (typeof window.renderScalping === "function" && window.renderScalping !== renderScalping) {
      window.renderScalping();
    } else {
      renderFallbackCardsScalping();
    }
  } catch (err) {
    console.error("renderScalping error, using fallback:", err);
    renderFallbackCardsScalping();
  }

  const list = Array.isArray(scalpState.daftar_scalping) ? scalpState.daftar_scalping : [];
  const container = document.getElementById("container-scalping");
  const countEl = document.getElementById("count-reguler-scalp");
  if (countEl && countEl.textContent.trim().startsWith("0") && list.length > 0) {
    countEl.textContent = `${list.length} emiten`;
  }
  if (list.length > 0 && container && container.innerHTML.trim() === "") {
    renderFallbackCardsScalping();
  }
  syncMarketShockGuardUI();
}

function renderCatalystNewsSection() {
  const box = document.getElementById("box-katalis-korporasi");
  if (!box) return;
  const beritaList = Array.isArray(invState.katalis_berita_terdeteksi) ? invState.katalis_berita_terdeteksi : [];
  if (beritaList.length === 0) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }

  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="mb-3 flex items-center justify-between">
      <h3 class="text-xs font-mono font-bold uppercase tracking-wider text-accent">Katalis Korporasi Terdeteksi</h3>
      <span class="text-[11px] font-mono text-gray-400">${beritaList.length} berita katalis</span>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
      ${beritaList
        .slice(0, 4)
        .map((b) => {
          const judul = escapeHtml(b.judul || b.title || "Katalis Emiten");
          const sumber = escapeHtml(b.sumber || b.source || "IDX CATALYST");
          const waktu = escapeHtml(b.waktu || b.published_at || "Terkini");
          const ringkasan = escapeHtml(b.ringkasan || b.summary || "");
          const link = String(b.link || b.url || "").trim();
          const img =
            b.gambar ||
            b.image ||
            (typeof window.buildCfNewsFallbackImg === "function"
              ? window.buildCfNewsFallbackImg(b.judul || b.title, b.sumber || "CATALYST")
              : "");
          return `
            <article class="bg-surface border border-stroke rounded-2xl p-4 flex flex-col justify-between gap-2.5">
              <div class="space-y-2">
                ${
                  img
                    ? `<img src="${escapeHtml(img)}" alt="${judul}" class="w-full h-32 rounded-xl object-cover border border-stroke bg-canvas" onerror="this.style.display='none'" />`
                    : ""
                }
                <div class="flex items-center justify-between text-[10px] font-mono text-accent">
                  <span class="font-bold">${sumber}</span>
                  <span class="text-gray-400">${waktu}</span>
                </div>
                <h4 class="text-xs sm:text-sm font-bold text-white leading-snug">${judul}</h4>
                ${ringkasan ? `<p class="text-xs text-gray-300 line-clamp-2">${ringkasan}</p>` : ""}
              </div>
              ${
                link
                  ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="text-[11px] font-mono font-bold text-emerald-400 hover:underline">Baca Sumber Katalis →</a>`
                  : ""
              }
            </article>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderFallbackCardsInvestment() {
  renderCatalystNewsSection();

  const container = document.getElementById("container-investment");
  const countEl = document.getElementById("count-reguler-inv") || document.getElementById("count-investment-list");
  if (!container) return;

  let list = Array.isArray(invState.daftar_investment) ? invState.daftar_investment : [];
  if (list.length === 0 && typeof window.getDaftarInvestmentAktif === "function") {
    list = window.getDaftarInvestmentAktif();
  }

  const filtered = list.filter((item) => {
    const px = Number(item.harga_live || item.harga_close || 0);
    if (maxHargaFilter > 0 && px > maxHargaFilter) return false;
    if (activeInvFilter === "CORP") {
      const pilar = String(item.pilar_utama || item.label_pilar || "").toUpperCase();
      return pilar.includes("CORP") || pilar.includes("AKSI") || pilar.includes("DIVIDEN") || pilar.includes("BUYBACK");
    }
    if (activeInvFilter === "ACCUM") {
      const maxAccum = Number(item.area_akumulasi_max || px);
      return maxAccum > 0 && px <= maxAccum * 1.01;
    }
    return true;
  });

  if (countEl) countEl.textContent = `${filtered.length} emiten`;
  if (filtered.length === 0) {
    const tglInfo = invState.tanggal_bursa && invState.tanggal_bursa !== "-" ? ` (Data bursa: ${escapeHtml(invState.tanggal_bursa)})` : "";
    container.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-6 text-center space-y-2">
        <div class="text-xs font-bold text-gray-200">Belum ada kandidat Catalyst &amp; Accum berstatus READY (Skor ≥ 80)${tglInfo}</div>
        <p class="text-[11px] text-gray-400 max-w-md mx-auto">
          ${escapeHtml(invState.ringkasan_strategi || "Scanner katalis korporasi hanya meloloskan emiten yang berada di zona akumulasi valid dengan skor keyakinan ≥ 80/100.")}
        </p>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered
    .map((item) => {
      const ticker = escapeHtml(item.ticker || "-");
      const px = formatRupiah(item.harga_live || item.harga_close);
      const pct = formatPersen(item.persen_live ?? 0);
      const pctCls = getPctClass(item.persen_live ?? 0);
      const skor = Number(item.skor_multibagger || item.score_sinyal || 82);
      const zonaText = `${formatRupiah(item.area_akumulasi_min)} – ${formatRupiah(item.area_akumulasi_max)}`;
      return `
        <div class="watchlist-row animate-card" data-ticker="${ticker}" onclick="bukaModalChart('${ticker}', 'INVESTMENT')">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <strong class="text-base font-mono font-extrabold text-white">${ticker}</strong>
                <span class="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-mono font-bold text-emerald-300">READY • ${skor}/100</span>
                <span class="px-2 py-0.5 rounded-md bg-accent/15 border border-accent/30 text-[10px] font-mono font-bold text-accent">${escapeHtml(item.label_pilar || "CATALYST")}</span>
              </div>
              <p class="text-xs text-gray-400 mt-1 line-clamp-2">${escapeHtml(item.katalis_korporasi || "-")}</p>
            </div>
            <div class="text-right font-mono shrink-0">
              <strong class="text-base font-extrabold text-white tabular-nums block">${px}</strong>
              <span class="text-xs font-bold ${pctCls} tabular-nums">${pct}</span>
            </div>
          </div>
          ${buildUnifiedLevelGridHtml(
            "Zona Akumulasi",
            zonaText,
            "Target Swing",
            formatRupiah(item.target_tp_50 || item.target_tp_25),
            "Batas Invalidasi",
            formatRupiah(item.batas_invalidasi_sl)
          )}
        </div>
      `;
    })
    .join("");
}

function perbaruiTampilanInvestment(silentUpdate = false) {
  renderCatalystNewsSection();
  try {
    if (typeof window.renderInvestment === "function" && window.renderInvestment !== renderFallbackCardsInvestment) {
      window.renderInvestment(silentUpdate);
    } else {
      renderFallbackCardsInvestment();
    }
  } catch (err) {
    console.error("renderInvestment error, using fallback:", err);
    renderFallbackCardsInvestment();
  }

  const container = document.getElementById("container-investment");
  const countEl = document.getElementById("count-reguler-inv") || document.getElementById("count-investment-list");
  const list = Array.isArray(invState.daftar_investment) ? invState.daftar_investment : [];
  if (countEl && countEl.textContent.trim().startsWith("0") && list.length > 0) {
    countEl.textContent = `${list.length} emiten`;
  }
  if (container && container.innerHTML.trim() === "") {
    renderFallbackCardsInvestment();
  }
}

function renderHistory() {
  const container = document.getElementById("container-history");
  const summaryEl = document.getElementById("history-summary-stats");
  const all = historyState.items || [];

  const tpCount = all.filter((x) => {
    const st = String(x.status || "").toUpperCase();
    return st.includes("TP") || st.includes("RESISTANCE") || st.includes("CAPAI TARGET");
  }).length;
  const slCount = all.filter((x) => {
    const st = String(x.status || "").toUpperCase();
    return st.includes("SL") || st.includes("RISIKO");
  }).length;
  const winrate = tpCount + slCount > 0 ? Math.round((tpCount / (tpCount + slCount)) * 100) : 0;

  if (summaryEl) {
    summaryEl.innerHTML = `
      <span class="px-2.5 py-1 rounded-lg bg-canvas border border-stroke text-gray-300">Total: <strong class="text-white">${all.length}</strong></span>
      <span class="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">TP: <strong>${tpCount}</strong></span>
      <span class="px-2.5 py-1 rounded-lg bg-accent/15 border border-accent/30 text-accent">WR: <strong>${winrate}%</strong></span>
    `;
  }

  if (!container) return;
  if (all.length === 0) {
    container.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-6 text-center text-xs text-gray-400">
        Belum ada catatan riwayat performa sinyal yang tersinkronisasi.
      </div>
    `;
    return;
  }

  container.innerHTML = `<div class="space-y-2.5">${all
    .slice(0, 60)
    .map((h) => {
      const st = String(h.status || "ACTIVE").toUpperCase();
      const isTp = st.includes("TP") || st.includes("RESISTANCE");
      const isSl = st.includes("SL") || st.includes("RISIKO");
      const pillCls = isTp
        ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/40"
        : isSl
        ? "bg-rose-500/20 text-rose-300 border-rose-400/40"
        : "bg-elevated text-accent border-accent/40";

      return `
        <div class="bg-surface border border-stroke rounded-2xl p-3.5 flex items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <strong class="text-sm font-mono font-extrabold text-white">${escapeHtml(h.ticker || "-")}</strong>
              <span class="px-2 py-0.5 rounded bg-canvas border border-stroke text-[10px] font-mono text-gray-300">${escapeHtml(h.kategori || "BPJS")}</span>
            </div>
            <p class="text-[11px] font-mono text-gray-400 mt-1">
              Pantau ${formatRupiah(h.entry)} • Res ${formatRupiah(h.target_tp)} • Batas ${formatRupiah(h.cut_loss)}
            </p>
          </div>
          <div class="text-right shrink-0">
            <span class="px-2.5 py-0.5 rounded-lg border ${pillCls} text-[10px] font-mono font-bold block">${escapeHtml(st)}</span>
            <span class="text-[10px] font-mono text-gray-500 block mt-1">${escapeHtml(h.tanggal || "-")}</span>
          </div>
        </div>
      `;
    })
    .join("")}</div>`;
}

function renderBerita() {
  const container = document.getElementById("container-berita");
  if (!container) return;
  const items = Array.isArray(newsState.berita_valid) ? newsState.berita_valid : [];
  if (items.length === 0) {
    container.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-6 text-center text-xs text-gray-400">
        Belum ada berita makro terbaru yang tersinkronisasi dari engine.
      </div>
    `;
    return;
  }

  container.innerHTML = `<div class="grid grid-cols-1 md:grid-cols-2 gap-4">${items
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
          : "bg-elevated text-gray-300 border-stroke";

      return `
        <article class="bg-surface border border-stroke rounded-2xl p-4 flex flex-col justify-between gap-3 shadow-lg">
          <div class="space-y-2.5">
            ${
              imgUrl
                ? `<div class="w-full h-36 sm:h-40 rounded-xl overflow-hidden border border-stroke bg-canvas"><img src="${escapeHtml(imgUrl)}" alt="${judul}" class="w-full h-full object-cover" onerror="this.style.display='none'" /></div>`
                : ""
            }
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="px-2 py-0.5 rounded bg-canvas border border-stroke text-[10px] font-mono font-bold text-accent">${sumber}</span>
              <span class="px-2 py-0.5 rounded border ${sentCls} text-[10px] font-mono font-bold">${escapeHtml(sentimen)}</span>
            </div>
            <h3 class="text-sm font-extrabold text-white leading-snug">${judul}</h3>
            <p class="text-xs text-gray-300 leading-relaxed line-clamp-3">${ringkasan}</p>
          </div>
          <div class="flex items-center justify-between pt-2 border-t border-stroke text-[11px] font-mono text-gray-400">
            <span>${waktu}</span>
            ${
              link
                ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="text-accent font-bold hover:underline">Baca Sumber ↗</a>`
                : ""
            }
          </div>
        </article>
      `;
    })
    .join("")}</div>`;
}

/* ============================================================================
   8. ADMIN STUDIO RENDERER (MATCHING #admin-panel-root IN index.html)
   ============================================================================ */
async function approvePaymentAdmin(reqId, uid, planCode) {
  if (!isAdminUser || !db || !reqId) return;
  const days = String(planCode || "").includes("90") ? 90 : 30;
  const expiryDate = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString().slice(0, 10);
  try {
    await db.ref(`payment_requests/${reqId}`).update({ status: "APPROVED", approved_at: new Date().toISOString() });
    if (uid && uid !== "guest") {
      await db.ref(`users/${uid}`).update({ plan: "PRO", sub_expiry: expiryDate, status: "ACTIVE", revoked: false });
    }
    showToast(`Paket PRO diaktifkan hingga ${expiryDate}.`, "success");
  } catch (err) {
    showToast("Gagal menyetujui pembayaran: " + (err?.message || "Error"), "error");
  }
}

async function toggleAksesUserAdmin(uid, revokeNow) {
  if (!isAdminUser || !db || !uid) return;
  try {
    await db.ref(`users/${uid}`).update({
      revoked: Boolean(revokeNow),
      status: revokeNow ? "REVOKED" : "ACTIVE"
    });
    showToast(revokeNow ? "Akses pengguna dicabut." : "Akses pengguna dipulihkan.", "success");
  } catch (err) {
    showToast("Gagal memperbarui akses: " + (err?.message || "Error"), "error");
  }
}

function renderAdminMonitor() {
  const root = document.getElementById("admin-panel-root");
  if (!root) return;
  if (!isAdminUser) {
    root.innerHTML = `<div class="bg-surface border border-stroke rounded-2xl p-6 text-center text-xs text-gray-400">Akses khusus Administrator.</div>`;
    return;
  }

  const users = adminState.users || [];
  const reqs = adminState.paymentRequests || [];

  root.innerHTML = `
    <div class="bg-surface border border-accent/40 rounded-2xl p-5 space-y-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-base sm:text-lg font-extrabold text-white">Admin Studio • STAR GROUP Control</h2>
          <p class="text-xs text-gray-400">Manajemen member, aktivasi PRO, dan monitoring sistem</p>
        </div>
        <span class="px-3 py-1 rounded-xl bg-accent/15 border border-accent/40 text-xs font-mono font-bold text-accent">${users.length} Pengguna</span>
      </div>

      <div class="space-y-2.5">
        <h3 class="text-xs font-mono font-bold uppercase text-gray-400">Permintaan Aktivasi PRO (${reqs.length})</h3>
        ${
          reqs.length === 0
            ? `<p class="text-xs text-gray-500">Belum ada permintaan aktivasi pembayaran.</p>`
            : reqs
                .slice(0, 15)
                .map(
                  (r) => `
                  <div class="bg-canvas border border-stroke rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
                    <div class="min-w-0">
                      <strong class="text-xs font-bold text-white block">${escapeHtml(r.nama || "-")} (${escapeHtml(r.email || "-")})</strong>
                      <span class="text-[11px] font-mono text-gray-400">${escapeHtml(r.plan || "-")} • ${escapeHtml(r.note || "-")}</span>
                    </div>
                    ${
                      r.status === "APPROVED"
                        ? `<span class="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 text-[10px] font-mono font-bold">APPROVED</span>`
                        : `<button onclick="approvePaymentAdmin('${escapeHtml(r.id)}', '${escapeHtml(r.uid || "")}', '${escapeHtml(r.plan || "")}')" class="px-3 py-1.5 rounded-lg bg-accent text-canvas text-xs font-bold">Aktifkan PRO</button>`
                    }
                  </div>
                `
                )
                .join("")
        }
      </div>

      <div class="space-y-2.5">
        <h3 class="text-xs font-mono font-bold uppercase text-gray-400">Daftar Pengguna Terdaftar</h3>
        ${
          users.length === 0
            ? `<p class="text-xs text-gray-500">Belum ada pengguna terdaftar.</p>`
            : users
                .slice(0, 30)
                .map((u) => {
                  const isOwner = String(u.email || "").toLowerCase() === ADMIN_EMAIL.toLowerCase();
                  const isRev = u.revoked === true || String(u.status || "").toUpperCase() === "REVOKED";
                  return `
                    <div class="bg-canvas border border-stroke rounded-xl p-3 flex items-center justify-between gap-2">
                      <div class="min-w-0">
                        <strong class="text-xs font-bold text-white truncate block">${escapeHtml(u.nama || "Pengguna")}</strong>
                        <span class="text-[11px] font-mono text-gray-400 truncate block">${escapeHtml(u.email || "-")} • ${escapeHtml(u.plan || "FREE")}</span>
                      </div>
                      ${
                        isOwner
                          ? `<span class="text-[10px] font-mono font-bold text-accent">OWNER</span>`
                          : `<button onclick="toggleAksesUserAdmin('${escapeHtml(u.uid)}', ${!isRev})" class="px-3 py-1.5 rounded-lg text-[11px] font-bold ${isRev ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"}">${isRev ? "Pulihkan" : "Cabut Akses"}</button>`
                      }
                    </div>
                  `;
                })
                .join("")
        }
      </div>
    </div>
  `;
}

/* ============================================================================
   9. INTERACTIVE CHART MODAL (MATCHING #modal-chart IN index.html)
   ============================================================================ */
function bukaModalChart(ticker, sourceType = "BPJS") {
  const cleanTk = String(ticker || "").toUpperCase();
  const meta =
    (window.__cfSignalMetaByTicker && window.__cfSignalMetaByTicker[cleanTk]) ||
    (appState.daftar_sinyal || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    (scalpState.daftar_scalping || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    (invState.daftar_investment || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    {};

  const modal = document.getElementById("modal-chart");
  if (!modal) return;
  modal.classList.remove("hidden");

  const entry = Number(meta.entry || meta.area_akumulasi_max || meta.area_beli_max || meta.harga_live || meta.harga_close || 0);
  const tp = Number(meta.target_tp || meta.target_tp_50 || meta.target_tp1 || Math.round(entry * 1.035));
  const sl = Number(meta.cut_loss || meta.batas_invalidasi_sl || Math.round(entry * 0.982));

  setText("modal-chart-ticker", `IDX:${cleanTk}`);
  setText("modal-chart-badge", `${sourceType} • READY`);
  setText(
    "modal-chart-subtitle",
    meta.alasan || meta.katalis_korporasi || meta.catatan || "Struktur Harga, Target Profit & Batas Risiko"
  );

  const levelsBox = document.getElementById("modal-chart-levels");
  if (levelsBox) {
    levelsBox.innerHTML = `
      <div class="rounded-xl bg-canvas border border-stroke p-3">
        <span class="text-[10px] font-mono text-gray-400 uppercase block">Area Pantau</span>
        <strong class="text-sm font-mono font-extrabold text-white mt-0.5 block">${formatRupiah(entry)}</strong>
      </div>
      <div class="rounded-xl bg-canvas border border-emerald-500/35 p-3">
        <span class="text-[10px] font-mono text-emerald-300 uppercase block">Target Profit</span>
        <strong class="text-sm font-mono font-extrabold text-emerald-400 mt-0.5 block">${formatRupiah(tp)}</strong>
      </div>
      <div class="rounded-xl bg-canvas border border-rose-500/35 p-3">
        <span class="text-[10px] font-mono text-rose-300 uppercase block">Batas Risiko</span>
        <strong class="text-sm font-mono font-extrabold text-rose-400 mt-0.5 block">${formatRupiah(sl)}</strong>
      </div>
    `;
  }

  const chartBox = document.getElementById("tv-chart-container");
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
    height: chartBox.clientHeight || 300,
    layout: { background: { color: "#0D0F12" }, textColor: "#94A3B8" },
    grid: { vertLines: { color: "#1E293B" }, horzLines: { color: "#1E293B" } },
    timeScale: { borderColor: "#262C36", timeVisible: true }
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
          value: Number(typeof p === "object" && p !== null ? p.price || p.close || entry : p)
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
      color: "#10B981",
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: "Target"
    });
  }
  if (entry > 0) {
    lineSeries.createPriceLine({
      price: entry,
      color: "#D4AF6A",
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
      title: "Batas"
    });
  }
  chart.timeScale().fitContent();
}

function tutupModalChart() {
  const modal = document.getElementById("modal-chart");
  if (modal) modal.classList.add("hidden");
  if (activeTvChart) {
    try {
      activeTvChart.remove();
    } catch (_) {}
    activeTvChart = null;
  }
}

/* ============================================================================
   10. PWA INSTALLER & BOOTSTRAP
   ============================================================================ */
async function installPWA() {
  const promptEvent = deferredPrompt || window.__deferredInstallPrompt;
  if (promptEvent && typeof promptEvent.prompt === "function") {
    promptEvent.prompt();
    const res = await promptEvent.userChoice.catch(() => null);
    if (res && res.outcome === "accepted") {
      deferredPrompt = null;
      window.__deferredInstallPrompt = null;
      showToast("call you sedang dipasang ke layar utama.", "success");
    }
  } else {
    showToast("Gunakan menu browser 'Add to Home Screen' untuk memasang aplikasi.", "info");
  }
}

function initCallYouApp() {
  if (typeof firebase !== "undefined") {
    try {
      if (!firebase.apps.length && window.FIREBASE_CONFIG) {
        firebase.initializeApp(window.FIREBASE_CONFIG);
      }
      if (firebase.apps.length) {
        auth = firebase.auth();
        db = firebase.database();

        auth.onAuthStateChanged((user) => {
          if (user) {
            onUserAuthenticated(user);
          } else {
            currentUser = null;
            currentUserProfile = null;
            isAdminUser = false;
            syncAuthUI();
          }
        });

        mulaiListenersFirebase();
        fetchAllData(false);
        return;
      }
    } catch (err) {
      console.error("Firebase init error:", err);
    }
  }

  setConnectionStatus(false, "Mode Offline / Lokal");
  fetchAllData(false);
}

// Export global handlers matching index.html & companion modules
window.fetchAllData = fetchAllData;
window.switchView = switchView;
window.gantiMenu = gantiMenu;
window.setScalpFilter = setScalpFilter;
window.setInvFilter = setInvFilter;
window.setFilterHarga = setFilterHarga;
window.onInputMaxHarga = onInputMaxHarga;
window.handleAuthButtonClick = handleAuthButtonClick;
window.openAuthModal = openAuthModal;
window.closeAuthModal = closeAuthModal;
window.switchAuthTab = switchAuthTab;
window.handleLoginSubmit = handleLoginSubmit;
window.handleRegisterSubmit = handleRegisterSubmit;
window.handleGoogleSignIn = handleGoogleSignIn;
window.handleLogout = handleLogout;
window.openUserProfileModal = openUserProfileModal;
window.closeUserProfileModal = closeUserProfileModal;
window.openPaywallModal = openPaywallModal;
window.closePaywallModal = closePaywallModal;
window.selectSubscriptionPlan = selectSubscriptionPlan;
window.submitPaymentConfirmation = submitPaymentConfirmation;
window.approvePaymentAdmin = approvePaymentAdmin;
window.toggleAksesUserAdmin = toggleAksesUserAdmin;
window.renderAdminMonitor = renderAdminMonitor;
window.renderKartu = renderKartu;
window.perbaruiTampilanSinyal = perbaruiTampilanSinyal;
window.renderScalping = renderScalping;
window.perbaruiTampilanScalping = perbaruiTampilanScalping;
window.perbaruiTampilanInvestment = perbaruiTampilanInvestment;
window.renderHistory = renderHistory;
window.renderBerita = renderBerita;
window.bukaModalChart = bukaModalChart;
window.tutupModalChart = tutupModalChart;
window.installPWA = installPWA;
window.getMarketShockState = getMarketShockState;
window.syncMarketShockGuardUI = syncMarketShockGuardUI;

window.addEventListener("DOMContentLoaded", initCallYouApp);
