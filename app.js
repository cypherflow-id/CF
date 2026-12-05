/* =========================================================
   CypherFlow — STAR GROUP | Core Application & Screener Engine (app.js)
   Auth, Firebase RTDB Listeners, Screener State Lock (Morning/Intraday/Catalyst),
   CORS-Safe Live Quote Sync, Technical Chart Modal, Performance Log & Admin Studio
   ========================================================= */

const FIREBASE_CONFIG = window.FIREBASE_CONFIG || {
  apiKey: "AIzaSyD8QSMhRk9Unxab2kzND-e8AG6AcO2QIbM",
  authDomain: "cypherflow-42230.firebaseapp.com",
  databaseURL: "https://cypherflow-42230-default-rtdb.firebaseio.com",
  projectId: "cypherflow-42230"
};

const ADMIN_EMAIL = "bintanggggariiii0000@gmail.com";
const ADMIN_WA_NUMBER = "6289531789261"; // 0895-3178-9261
const WIB_OFFSET_SEC = 7 * 3600;

let currentUser = null;
let isAdminUser = false;
let listenersStarted = false;
let activeUserRef = null;
let expiryCheckTimer = null;
let isLoggingOut = false;
let lastLoggedUid = null;
let maxHargaFilter = 0;
let deferredInstallPrompt = null;

let activeTvChart = null;
let activeTvSeries = null;
let activeTvResizeObserver = null;
let activeModalChartMeta = null;
let modalLivePollTimer = null;
let lastClientSyncMs = 0;
let isClientSyncRunning = false;
let initialClientSyncDone = false;
let lastNewsSyncClientMs = 0;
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

/* ----------------- SCREENER STATE LOCK STORAGE (MORNING, INTRADAY, CATALYST) ----------------- */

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

    // Catalyst & Accum bertahan hingga 7 hari; Morning Flow & Intraday maksimal 24 jam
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
  if (prevUpper === "HIT TP" || prevUpper === "KENA TP" || prevUpper === "CAPAI TARGET") return "HIT TP";
  if (prevUpper === "HIT SL" || prevUpper === "KENA SL" || prevUpper === "BATAS RISIKO") return "HIT SL";

  if (Array.isArray(intraSeries) && intraSeries.length > 0) {
    for (const bar of intraSeries) {
      const bHigh = typeof bar === "object" && bar !== null
        ? Number(bar.high ?? bar.price ?? bar.close ?? 0)
        : Number(bar || 0);
      const bLow = typeof bar === "object" && bar !== null
        ? Number(bar.low ?? bar.price ?? bar.close ?? 0)
        : Number(bar || 0);

      if (tp > 0 && bHigh >= tp) return "HIT TP";
      if (sl > 0 && bLow > 0 && bLow <= sl) return "HIT SL";
    }
  }

  if (tp > 0 && highToday >= tp) return "HIT TP";
  if (sl > 0 && lowToday > 0 && lowToday <= sl) return "HIT SL";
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
  const day = wib.getDay(); // 1..5 = Senin..Jumat
  if (day === 0 || day === 6) return false;
  const mins = wib.getHours() * 60 + wib.getMinutes();
  // Sesi 1: 09:00 - 12:00 (540 - 720), Sesi 2: 13:30 - 15:50 (810 - 950)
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
  el.textContent = pesan;
  box.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

/* ----------------- AUTO-PERSIST TECHNICAL LEVEL LOG KE FIREBASE HISTORY ----------------- */

function sinkronkanHitKeFirebaseHistory(payload) {
  if (!currentUser || !firebase.apps.length || isLoggingOut) return;
  if (!payload || !payload.ticker) return;
  const statusUpper = String(payload.hasil || "").toUpperCase();
  if (!statusUpper.includes("TP") && !statusUpper.includes("SL") && !statusUpper.includes("TARGET") && !statusUpper.includes("RISIKO")) return;

  const tgl = String(payload.tanggal_call || getWIBDateStr()).replace(/[^a-zA-Z0-9_-]/g, "-");
  const tk = String(payload.ticker).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const strat = String(payload.strategi || "BPJS").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const key = `${tgl}_${tk}_${strat}`;

  if (persistedHistoryKeys.has(key)) return;
  persistedHistoryKeys.add(key);

  const isTargetHit = statusUpper.includes("TP") || statusUpper.includes("TARGET");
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
    hasil: isTargetHit ? "CAPAI TARGET" : "BATAS RISIKO",
    alasan: payload.alasan || "-",
    hit_at_wib: formatTanggalJamWIB(Date.now()),
    updated_at: Date.now()
  };

  try {
    firebase.database().ref(`bpjs_history/${key}`).update(record).catch(() => {});
  } catch (_) {}
}

/* ----------------- LIVE DATA MERGER & ORDER BOOK PARSER (SHARED) ----------------- */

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

async function sinkronkanMacroQuotesClient() {
  if (Array.isArray(newsState.macro_quotes) && newsState.macro_quotes.length > 0) {
    perbaruiTampilanBeritaDanMakro();
  }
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
    const finalPart = skorFinal > 0 ? ` • Skor ${skorFinal}` : "";
    return {
      status: "VALID",
      badgeText: `OB ${skorOb}/100${hakaPart}${finalPart}`,
      ringkasan: ob?.ringkasan_ob || ""
    };
  }
  return {
    status: "LEGACY",
    badgeText: "",
    ringkasan: ""
  };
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
    if (statusLiveTpsl === "HIT TP" || statusLiveTpsl === "HIT SL") {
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

  // Jangan pernah menembak query1.finance.yahoo.com langsung dari browser (pasti diblokir CORS)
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
    }
  } finally {
    isClientSyncRunning = false;
  }
}

/* ----------------- LIVE NEWS CLIENT SYNC (FIREBASE RTDB) ----------------- */

async function sinkronkanBeritaLiveClient(force = false) {
  if (!currentUser) return;
  const now = Date.now();
  if (!force && now - lastNewsSyncClientMs < 180000) return;
  lastNewsSyncClientMs = now;

  perbaruiTampilanBeritaDanMakro();
}

/* ----------------- KONTAK ADMIN WHATSAPP ----------------- */

function hubungiAdminWA(konteks = "bantuan") {
  const email = currentUser?.email || "-";
  const nama = currentUser?.displayName || "Pengguna";
  let pesan = "";

  if (konteks === "aktivasi") {
    pesan = `Halo Admin STAR GROUP, saya ingin aktivasi akses aplikasi *CypherFlow*.\n\nNama: ${nama}\nEmail Google: ${email}\nPilihan Paket: (Minggu / Bulan / Tahun)`;
  } else if (konteks === "perpanjang") {
    pesan = `Halo Admin STAR GROUP, masa aktif akun *CypherFlow* saya telah berakhir dan saya ingin memperpanjang.\n\nNama: ${nama}\nEmail Google: ${email}\nPerpanjangan: (Minggu / Bulan / Tahun)`;
  } else {
    pesan = `Halo Admin STAR GROUP, saya pengguna *CypherFlow* (${email}) membutuhkan bantuan.`;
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
  const heightClass = isCompact ? "h-12 sm:h-14" : "h-24";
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
  const stopTop = tone === "rose" ? "rgba(244,63,94,0.34)" : tone === "emerald" || tone === "mint" ? "rgba(16,185,129,0.32)" : "rgba(212,175,106,0.36)";
  const stopBot = "rgba(18,21,26,0.0)";

  const numPts = 24;
  const W = 320;
  const H = 84;
  const padTop = 10;
  const padBot = 10;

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
  const midY = (H * 0.56).toFixed(1);
  const liveTag = marketOpen ? ` • LIVE` : "";

  const overlayBadge = isCompact
    ? `<span class="absolute top-1 right-1 z-10 px-1.5 py-0.5 rounded-md bg-surface/90 border border-stroke/80 text-[8px] font-mono font-bold text-[#D4AF6A] leading-none pointer-events-none">⤢</span>`
    : `<span class="absolute top-1.5 right-2 z-10 px-2 py-0.5 rounded-full bg-surface/90 border border-stroke text-[9px] font-mono ${marketOpen ? 'text-[#D4AF6A] border-[#D4AF6A]/40' : 'text-slate-300'} group-hover:text-[#D4AF6A] group-hover:border-[#D4AF6A]/40 transition pointer-events-none">
        Peta Level${liveTag} ⤢
      </span>`;

  return `
    <div role="button" tabindex="0" onclick="event.stopPropagation(); bukaModalChartByKey('${escapeHtmlAttr(uidKey)}', '${escapeHtmlAttr(ticker)}')" title="Ketuk untuk melihat Area Pantau, Resistance & Batas Risiko" class="sparkline-trigger relative w-full ${heightClass} rounded-xl bg-canvas/70 border border-stroke/70 overflow-hidden px-1 pt-1 group">
      ${overlayBadge}
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="w-full h-full overflow-visible pointer-events-none">
        <defs>
          <linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="${stopTop}" />
            <stop offset="100%" stop-color="${stopBot}" />
          </linearGradient>
        </defs>
        <line x1="0" y1="${midY}" x2="${W}" y2="${midY}" stroke="rgba(209,213,219,0.14)" stroke-width="1" stroke-dasharray="4 4" />
        <path d="${areaPath}" fill="url(#${gradId})" />
        <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${lastPt.x}" cy="${lastPt.y}" r="3.5" fill="${strokeColor}" />
        <circle cx="${lastPt.x}" cy="${lastPt.y}" r="7" fill="${strokeColor}" fill-opacity="0.24" />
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
      badge: sc.status_scalp || "MOMENTUM FLOW",
      sinyal: sc.status_scalp || "MOMENTUM FLOW",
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

  if (statusTpsl === "HIT TP" || statusTpsl === "CAPAI TARGET") {
    badgeEl.textContent = "CAPAI TARGET ✓";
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
    badgeEl.textContent = defaultBadgeText || "SCREENED";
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
      if (candidateTime > targetWibTime) {
        targetWibTime = candidateTime;
      }
    }
  } else if (Number(cached?.feed_ts) > 0) {
    const candidateTime = Number(cached.feed_ts) + WIB_OFFSET_SEC;
    if (candidateTime > targetWibTime) {
      targetWibTime = candidateTime;
    }
  }

  const safeTime = Math.max(activeModalChartMeta.lastTime, targetWibTime);
  if (activeModalChartMeta.lastRenderedVal !== liveVal || safeTime > activeModalChartMeta.lastTime) {
    activeModalChartMeta.lastRenderedVal = liveVal;
    activeModalChartMeta.lastTime = safeTime;
    try {
      activeTvSeries.update({
        time: safeTime,
        value: liveVal
      });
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
  const badgeText = sinyal.badge || "SCREENED";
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
    (sinyal.reason || "Level teknikal terukur berdasarkan analisis aliran dana & volatilitas (ATR).") + obSummaryText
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
    if (points.length > 0) {
      points[points.length - 1].value = Math.max(1, Math.round(closePrice));
    }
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
    const initHeight = Math.max(256, container.clientHeight || 270);

    const chart = LightweightCharts.createChart(container, {
      width: initWidth,
      height: initHeight,
      layout: {
        background: { color: "#12151A" },
        textColor: "#D1D5DB"
      },
      grid: {
        vertLines: { color: "#1E232D" },
        horzLines: { color: "#1E232D" }
      },
      rightPriceScale: { borderColor: "#2A303C" },
      timeScale: { borderColor: "#2A303C", timeVisible: true, secondsVisible: false }
    });
    activeTvChart = chart;

    if (typeof ResizeObserver !== "undefined") {
      activeTvResizeObserver = new ResizeObserver((entries) => {
        if (!activeTvChart || !entries[0]) return;
        const { width, height } = entries[0].contentRect;
        if (width > 0 && height > 0) {
          try {
            activeTvChart.applyOptions({ width: Math.floor(width), height: Math.floor(height) });
          } catch (_) {}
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
      color: "#10B981",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: `RES (${formatAngkaLokal(tp)})`
    });

    areaSeries.createPriceLine({
      price: entry,
      color: "#D4AF6A",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Solid,
      axisLabelVisible: true,
      title: `PANTAU (${formatAngkaLokal(entry)})`
    });

    if (openPrice > 0) {
      areaSeries.createPriceLine({
        price: openPrice,
        color: "#D1D5DB",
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
      const h = container.clientHeight || 270;
      if (w > 0) {
        try {
          activeTvChart.applyOptions({ width: Math.floor(w), height: Math.floor(h) });
          activeTvChart.timeScale().fitContent();
        } catch (_) {}
      }
    };
    requestAnimationFrame(resizeChartCanvas);
    setTimeout(resizeChartCanvas, 120);
  } else {
    const vals = points.map(p => p.value);
    const minV = Math.min(...vals, sl);
    const maxV = Math.max(...vals, tp);
    const span = Math.max(1, maxV - minV);
    const toY = (v) => (220 - ((v - minV) / span) * 180).toFixed(1);
    const polyPts = vals.map((v, i) => `${((i / Math.max(1, vals.length - 1)) * 560).toFixed(1)},${toY(v)}`).join(" ");
    container.innerHTML = `
      <div class="w-full h-64 bg-[#12151A] rounded-xl p-3 flex flex-col justify-between">
        <svg viewBox="0 0 560 240" class="w-full h-full overflow-visible">
          <line x1="0" y1="${toY(tp)}" x2="560" y2="${toY(tp)}" stroke="#10B981" stroke-dasharray="5 4" stroke-width="1.5" />
          <text x="8" y="${Number(toY(tp)) - 4}" fill="#10B981" font-size="11" font-family="monospace">RES ${formatAngkaLokal(tp)}</text>
          <line x1="0" y1="${toY(entry)}" x2="560" y2="${toY(entry)}" stroke="#D4AF6A" stroke-width="1.5" />
          <text x="8" y="${Number(toY(entry)) - 4}" fill="#D4AF6A" font-size="11" font-family="monospace">PANTAU ${formatAngkaLokal(entry)}</text>
          <line x1="0" y1="${toY(sl)}" x2="560" y2="${toY(sl)}" stroke="#F43F5E" stroke-dasharray="5 4" stroke-width="1.5" />
          <text x="8" y="${Number(toY(sl)) - 4}" fill="#F43F5E" font-size="11" font-family="monospace">RISIKO ${formatAngkaLokal(sl)}</text>
          <polyline fill="none" stroke="#D4AF6A" stroke-width="2.5" points="${polyPts}" />
        </svg>
      </div>`;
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
  if (expandedCards.has(rowKey)) {
    expandedCards.delete(rowKey);
  } else {
    expandedCards.add(rowKey);
  }
  if (typeof renderKartu === "function") renderKartu(true);
  if (typeof renderScalping === "function") renderScalping(true);
  if (typeof renderInvestment === "function") renderInvestment(true);
}

function setFilterMaxHarga(val) {
  maxHargaFilter = Math.max(0, Number(val || 0));
  document.querySelectorAll("[data-price-filter]").forEach(btn => {
    const btnVal = Number(btn.getAttribute("data-price-filter") || 0);
    if (btnVal === maxHargaFilter) {
      btn.classList.add("bg-[#D4AF6A]", "text-[#12151A]", "font-bold", "border-[#D4AF6A]");
      btn.classList.remove("bg-elevated", "text-slate-300", "border-stroke");
    } else {
      btn.classList.remove("bg-[#D4AF6A]", "text-[#12151A]", "font-bold", "border-[#D4AF6A]");
      btn.classList.add("bg-elevated", "text-slate-300", "border-stroke");
    }
  });
  if (typeof renderKartu === "function") renderKartu();
  if (typeof renderScalping === "function") renderScalping();
  if (typeof renderInvestment === "function") renderInvestment();
}

function gantiMenu(menu) {
  const normalized = menu === "morning" ? "bpjs"
    : menu === "intraday" ? "scalping"
    : menu === "catalyst" ? "investment"
    : menu;

  const sections = ["bpjs", "scalping", "investment", "history", "berita", "admin"];
  sections.forEach(sec => {
    const el = document.getElementById(`view-${sec}`);
    if (el) {
      if (sec === normalized) el.classList.remove("hidden");
      else el.classList.add("hidden");
    }
  });

  document.querySelectorAll("[data-nav-menu]").forEach(btn => {
    const target = btn.getAttribute("data-nav-menu");
    const isMatch = target === normalized
      || (normalized === "bpjs" && target === "morning")
      || (normalized === "scalping" && target === "intraday")
      || (normalized === "investment" && target === "catalyst");

    if (isMatch) {
      btn.classList.add("bg-[#1F1D18]", "text-[#D4AF6A]", "border-[#3E3524]", "font-bold");
      btn.classList.remove("text-slate-400", "border-transparent");
    } else {
      btn.classList.remove("bg-[#1F1D18]", "text-[#D4AF6A]", "border-[#3E3524]", "font-bold");
      btn.classList.add("text-slate-400", "border-transparent");
    }
  });
}

/* ----------------- BERITA MAKRO, QUOTA & PERFORMANCE LOG ----------------- */

function perbaruiTampilanBeritaDanMakro() {
  const quotesBox = document.getElementById("macro-quotes-grid");
  const quotes = Array.isArray(newsState.macro_quotes) ? newsState.macro_quotes : [];
  if (quotesBox && quotes.length > 0) {
    quotesBox.innerHTML = quotes.map(q => {
      const chg = Number(q.change_pct || 0);
      const cls = chg > 0 ? "text-[#10B981]" : chg < 0 ? "text-rose-400" : "text-slate-400";
      return `
        <div class="bg-surface border border-stroke rounded-xl px-3 py-2">
          <span class="text-[10px] font-mono text-slate-400 block truncate">${escapeHtmlAttr(q.name || "-")}</span>
          <div class="flex items-baseline justify-between gap-2 mt-0.5 font-mono">
            <strong class="text-xs sm:text-sm text-white">${formatMacroPrice(q.name, q.price)}</strong>
            <span class="text-[10px] font-bold ${cls}">${formatPersenDinamis(chg)}</span>
          </div>
        </div>`;
    }).join("");
  }

  const rScore = Number(newsState.risk_score || 3);
  setElText("macro-risk-score", `${rScore}/10`);
  setElText("macro-regime-label", newsState.regime || "NORMAL");
  setElText("macro-headline-main", newsState.headline_utama || "Kondisi makro terpantau stabil.");
  setElText("macro-summary-main", newsState.ringkasan_makro || "-");

  const newsContainer = document.getElementById("container-berita-valid");
  if (newsContainer) {
    const items = Array.isArray(newsState.berita_valid) && newsState.berita_valid.length > 0
      ? newsState.berita_valid
      : clientFetchedNews;
    if (items.length === 0) {
      newsContainer.innerHTML = `<p class="text-xs text-slate-400 py-4 text-center">Belum ada ringkasan berita pasar terbaru.</p>`;
    } else {
      newsContainer.innerHTML = items.map(n => `
        <div class="bg-surface border border-stroke rounded-xl p-3.5 flex flex-col justify-between gap-2">
          <div>
            <div class="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400 mb-1">
              <span class="text-[#D4AF6A] font-bold">${escapeHtmlAttr(n.sumber || "Market Feed")}</span>
              <span>${escapeHtmlAttr(n.waktu || "")}</span>
            </div>
            <h4 class="text-xs sm:text-sm font-bold text-white leading-snug">${escapeHtmlAttr(n.judul || "-")}</h4>
            <p class="text-[11px] text-slate-400 mt-1 line-clamp-2">${escapeHtmlAttr(n.desc || n.ringkasan || "")}</p>
          </div>
          ${n.link ? `<a href="${escapeHtmlAttr(n.link)}" target="_blank" rel="noopener" class="text-[11px] font-mono text-[#D4AF6A] hover:underline self-start">Baca Sumber ↗</a>` : ""}
        </div>`).join("");
    }
  }
}

function perbaruiTampilanQuotaMeta() {
  const used = Number(metaState.ia_used_today || 0);
  const limit = Number(metaState.ia_limit_daily || 5);
  setElText("meta-ia-quota", `${used}/${limit}`);
  setElText("meta-groq-calls", String(metaState.groq_calls_today || 0));
  setElText("meta-last-sync", formatTanggalJamWIB(metaState.last_signal_sync));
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
        const hasilLabel = (st.includes("TP") || st.includes("TARGET"))
          ? "CAPAI TARGET"
          : (st.includes("SL") || st.includes("RISIKO"))
          ? "BATAS RISIKO"
          : "PANTAU";
        rows.push({
          ticker: String(item.ticker).toUpperCase(),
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
      const hasilLabel = (st.includes("TP") || st.includes("TARGET"))
        ? "CAPAI TARGET"
        : (st.includes("SL") || st.includes("RISIKO"))
        ? "BATAS RISIKO"
        : "PANTAU";
      const stratRaw = String(val.strategi || "BPJS").toUpperCase();
      const stratLabel = stratRaw === "BPJS" ? "MORNING FLOW"
        : stratRaw === "SCALPING" ? "INTRADAY"
        : stratRaw === "INVESTMENT" ? "CATALYST"
        : stratRaw;
      rows.push({
        ticker: String(val.ticker).toUpperCase(),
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
  const all = ekstrakSemuaRecordHistory().filter(r => r.ticker === tk && (r.hasil === "CAPAI TARGET" || r.hasil === "BATAS RISIKO"));
  if (all.length === 0) return { hasHistory: false, winrate: 0, tp: 0, total: 0 };
  const tpCount = all.filter(r => r.hasil === "CAPAI TARGET").length;
  return {
    hasHistory: true,
    winrate: Math.round((tpCount / all.length) * 100),
    tp: tpCount,
    total: all.length
  };
}

function renderHistory() {
  const tbody = document.getElementById("tabel-history");
  const all = ekstrakSemuaRecordHistory();
  const closed = all.filter(r => r.hasil === "CAPAI TARGET" || r.hasil === "BATAS RISIKO");
  const tpCount = closed.filter(r => r.hasil === "CAPAI TARGET").length;
  const winrate = closed.length > 0 ? Math.round((tpCount / closed.length) * 100) : 0;

  setElText("hist-total-count", String(all.length));
  setElText("hist-tp-count", String(tpCount));
  setElText("hist-winrate", `${winrate}%`);

  if (!tbody) return;
  if (all.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="py-8 text-center text-slate-500">Belum ada catatan performa historis.</td></tr>`;
    return;
  }

  tbody.innerHTML = all.slice(0, 60).map(r => {
    const badgeCls = r.hasil === "CAPAI TARGET"
      ? "bg-emerald-950/70 text-[#10B981] border-emerald-500/40"
      : r.hasil === "BATAS RISIKO"
      ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
      : "bg-[#1F1D18] text-[#D4AF6A] border-[#3E3524]";
    return `
      <tr class="border-b border-stroke/60">
        <td class="py-2.5 px-3 font-mono font-bold text-white">${escapeHtmlAttr(r.ticker)}</td>
        <td class="py-2.5 px-3 text-[10px] font-mono text-slate-300">${escapeHtmlAttr(r.strategi)}</td>
        <td class="py-2.5 px-3 text-[11px] font-mono text-slate-400">${escapeHtmlAttr(r.tanggal_call)}</td>
        <td class="py-2.5 px-3 font-mono text-slate-200">${formatAngkaLokal(r.harga_entry)}</td>
        <td class="py-2.5 px-3 font-mono text-[#10B981]">${formatAngkaLokal(r.target_tp)}</td>
        <td class="py-2.5 px-3">
          <span class="px-2 py-0.5 rounded-full border text-[10px] font-mono font-bold ${badgeCls}">${r.hasil}</span>
        </td>
      </tr>`;
  }).join("");
}

function renderErrorLogs() {
  const box = document.getElementById("admin-error-logs");
  if (!box) return;
  const list = [];
  if (serverErrorsRaw && typeof serverErrorsRaw === "object") {
    Object.values(serverErrorsRaw).forEach(e => {
      if (e && e.pesan) list.push(e);
    });
  }
  clientRuntimeErrors.forEach(e => list.push(e));
  list.sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));

  if (list.length === 0) {
    box.innerHTML = `<p class="text-xs text-slate-400 py-3">Tidak ada log peringatan sistem.</p>`;
    return;
  }

  box.innerHTML = list.slice(0, 25).map(err => `
    <div class="bg-canvas border border-stroke rounded-xl p-3 text-xs space-y-1">
      <div class="flex items-center justify-between font-mono text-[10px]">
        <span class="text-rose-400 font-bold">[${escapeHtmlAttr(err.level || "WARN")}] ${escapeHtmlAttr(err.modul || "SYS")}</span>
        <span class="text-slate-400">${escapeHtmlAttr(err.waktu_wib || "-")}</span>
      </div>
      <p class="text-slate-200 font-medium">${escapeHtmlAttr(err.pesan)}</p>
      ${err.detail ? `<p class="text-[11px] text-slate-400 font-mono break-all">${escapeHtmlAttr(err.detail)}</p>` : ""}
    </div>`).join("");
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
      if (serverList.length > 0) {
        saveSignalLock("bpjs", val.tanggal_bursa || getWIBDateStr(), serverList);
      }
      appState = {
        ...appState,
        ...val,
        daftar_sinyal: finalList
      };
      if (typeof perbaruiTampilanSinyal === "function") perbaruiTampilanSinyal();
    }
  });

  db.ref("scalping_signals").on("value", snap => {
    const val = snap.val();
    if (val && typeof val === "object") {
      const serverList = Array.isArray(val.daftar_scalping) ? val.daftar_scalping : [];
      const lockFallback = loadSignalLock("scalp", val.tanggal || getWIBDateStr());
      const finalList = serverList.length > 0 ? serverList : (lockFallback?.list || []);
      if (serverList.length > 0) {
        saveSignalLock("scalp", val.tanggal || getWIBDateStr(), serverList);
      }
      scalpState = {
        ...scalpState,
        ...val,
        daftar_scalping: finalList
      };
      if (typeof perbaruiTampilanScalping === "function") perbaruiTampilanScalping();
      else if (typeof renderScalping === "function") renderScalping();
    }
  });

  db.ref("investment_signals").on("value", snap => {
    const val = snap.val();
    if (val && typeof val === "object") {
      const serverList = Array.isArray(val.daftar_investment) ? val.daftar_investment : [];
      if (serverList.length > 0) {
        saveSignalLock("inv", val.tanggal_bursa || getWIBDateStr(), serverList);
      }
      investmentState = {
        ...investmentState,
        ...val,
        daftar_investment: serverList
      };
      if (typeof renderInvestment === "function") renderInvestment();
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
    renderErrorLogs();
  });
}

function hentikanListenersFirebase() {
  if (!firebase.apps.length) return;
  const db = firebase.database();
  ["bpjs_signals", "scalping_signals", "investment_signals", "bpjs_news", "bpjs_meta", "bpjs_history", "bpjs_errors"].forEach(p => {
    try { db.ref(p).off(); } catch (_) {}
  });
  if (activeUserRef) {
    try { activeUserRef.off(); } catch (_) {}
    activeUserRef = null;
  }
  listenersStarted = false;
}

function loginDenganGoogle() {
  if (!firebase.apps.length) return;
  const provider = new firebase.auth.GoogleAuthProvider();
  firebase.auth().signInWithPopup(provider).catch(err => {
    showToast(`Gagal masuk: ${err.message || "Coba lagi"}`, "err");
  });
}

function logoutAkun() {
  isLoggingOut = true;
  hentikanListenersFirebase();
  firebase.auth().signOut().finally(() => {
    isLoggingOut = false;
    currentUser = null;
    isAdminUser = false;
    document.getElementById("main-app")?.classList.add("hidden");
    document.getElementById("expired-screen")?.classList.add("hidden");
    document.getElementById("login-screen")?.classList.remove("hidden");
  });
}

/* ----------------- FIRST-TIME OJK DISCLAIMER MODAL & STATIC FOOTER ----------------- */

function terimaDisclaimerCypherFlow() {
  try {
    localStorage.setItem("cypherflow_disclaimer_accepted_v1", "true");
  } catch (_) {}
  const modal = document.getElementById("modal-disclaimer-ojk");
  if (modal) modal.classList.add("hidden");
}

function initDisclaimerOJK() {
  let accepted = false;
  try {
    accepted = localStorage.getItem("cypherflow_disclaimer_accepted_v1") === "true";
  } catch (_) {}

  let modal = document.getElementById("modal-disclaimer-ojk");
  if (!modal && !accepted) {
    modal = document.createElement("div");
    modal.id = "modal-disclaimer-ojk";
    modal.className = "fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4";
    modal.innerHTML = `
      <div class="bg-[#1A1E26] border border-[#3E3524] rounded-2xl max-w-md w-full p-5 sm:p-6 space-y-4 shadow-2xl">
        <div class="flex items-center gap-2.5">
          <span class="px-2.5 py-1 rounded-lg bg-[#1F1D18] border border-[#3E3524] text-[#D4AF6A] font-mono text-[10px] font-bold">
            PENTING • KEPATUHAN DATA
          </span>
        </div>
        <h3 class="text-base sm:text-lg font-extrabold text-white tracking-tight">
          CypherFlow — Stock Screener & Market Telemetry
        </h3>
        <p class="text-xs text-[#D1D5DB] leading-relaxed">
          <strong>CypherFlow (STAR GROUP)</strong> adalah perangkat lunak penyaring data pasar modal (<em>stock screener</em>) berbasis indikator teknikal, volume, dan aliran dana. Aplikasi ini <strong>bukan</strong> Manajer Investasi maupun Penasihat Investasi berizin OJK, serta tidak memberikan perintah beli/jual maupun jaminan keuntungan.
        </p>
        <p class="text-[11px] text-slate-400 leading-relaxed">
          Seluruh keputusan transaksi beserta risikonya sepenuhnya menjadi tanggung jawab masing-masing pengguna.
        </p>
        <button type="button" onclick="terimaDisclaimerCypherFlow()" class="w-full bg-[#D4AF6A] hover:bg-[#E2C285] text-[#12151A] font-extrabold text-xs py-2.5 rounded-xl transition active:scale-95">
          Saya Mengerti & Lanjutkan
        </button>
      </div>`;
    document.body.appendChild(modal);
  } else if (modal) {
    if (accepted) modal.classList.add("hidden");
    else modal.classList.remove("hidden");
  }

  const mainApp = document.getElementById("main-app");
  if (mainApp && !document.getElementById("cypherflow-static-footer")) {
    const footer = document.createElement("footer");
    footer.id = "cypherflow-static-footer";
    footer.className = "max-w-6xl mx-auto px-4 sm:px-6 pt-6 pb-24 sm:pb-10 mt-8 border-t border-[#262B36] text-center space-y-1.5";
    footer.innerHTML = `
      <p class="text-[11px] font-mono font-bold text-[#D4AF6A]">CypherFlow — STAR GROUP • Institutional Market Screener</p>
      <p class="text-[10px] sm:text-[11px] text-slate-400 max-w-2xl mx-auto leading-relaxed">
        Disclaimer: CypherFlow merupakan alat bantu penyaring data pasar (stock screener) independen dan bukan penasihat investasi berizin OJK. Seluruh parameter Area Pantau, Resistance, dan Batas Risiko bersifat analitis. Keputusan investasi sepenuhnya tanggung jawab pengguna.
      </p>`;
    mainApp.appendChild(footer);
  }
}

/* ----------------- BOOTSTRAP APLIKASI ----------------- */

document.addEventListener("DOMContentLoaded", () => {
  document.addEventListener("touchstart", () => { lastTouchInteractionMs = Date.now(); }, { passive: true });
  document.addEventListener("touchmove", () => { lastTouchInteractionMs = Date.now(); }, { passive: true });

  updateClockWIB();
  setInterval(updateClockWIB, 15000);
  setInterval(() => sinkronkanLiveMarketClient(false), 15000);

  if (typeof perbaruiTampilanSinyal === "function") perbaruiTampilanSinyal();
  if (typeof renderInvestment === "function") renderInvestment();

  if (!firebase.apps.length) {
    firebase.initializeApp(FIREBASE_CONFIG);
  }

  firebase.auth().onAuthStateChanged(user => {
    if (!user) {
      hentikanListenersFirebase();
      document.getElementById("main-app")?.classList.add("hidden");
      document.getElementById("expired-screen")?.classList.add("hidden");
      document.getElementById("login-screen")?.classList.remove("hidden");
      return;
    }

    currentUser = user;
    const emailLower = String(user.email || "").toLowerCase();
    isAdminUser = emailLower === ADMIN_EMAIL.toLowerCase();

    document.querySelectorAll("[data-admin-only]").forEach(el => {
      if (isAdminUser) el.classList.remove("hidden");
      else el.classList.add("hidden");
    });

    const db = firebase.database();
    if (activeUserRef) {
      try { activeUserRef.off(); } catch (_) {}
    }

    activeUserRef = db.ref(`users/${user.uid}`);
    activeUserRef.on("value", snap => {
      const uData = snap.val();
      if (!uData && !isAdminUser && lastLoggedUid !== user.uid) {
        lastLoggedUid = user.uid;
        activeUserRef.set({
          email: user.email || "",
          nama: user.displayName || "Pengguna",
          aktif: false,
          expired_at: 0,
          created_at: Date.now()
        }).catch(() => {});
      }

      const nowMs = Date.now();
      const isValidMember = isAdminUser || (uData && uData.aktif === true && Number(uData.expired_at || 0) > nowMs);

      document.getElementById("login-screen")?.classList.add("hidden");

      if (isValidMember) {
        document.getElementById("expired-screen")?.classList.add("hidden");
        document.getElementById("main-app")?.classList.remove("hidden");
        setElText("user-email-label", user.email || "-");
        initDisclaimerOJK();
        mulaiListenersFirebase();
        sinkronkanLiveMarketClient(true);
      } else {
        hentikanListenersFirebase();
        document.getElementById("main-app")?.classList.add("hidden");
        document.getElementById("expired-screen")?.classList.remove("hidden");
        setElText("expired-user-email", user.email || "-");
      }
    });
  });
});
