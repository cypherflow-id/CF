/* =========================================================
   call you — STAR GROUP | Core Application & Shared Engine (app.js)
   Auth, Firebase RTDB Listeners, Signal Lock (BPJS/Scalp/Inv),
   CORS-Safe Live Quote Sync, Chart Modal, History, News & Admin Studio
   ========================================================= */

const FIREBASE_WEB_API_KEY = "AIzaSyD8QSMhRk9Unxab2kzND-e8AG6AcO2QIbM";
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

/* ----------------- SIGNAL LOCK STORAGE (BPJS, SCALPING, INVESTMENT) ----------------- */

function saveSignalLock(channel, dateKey, list) {
  if (!Array.isArray(list) || list.length === 0) return;
  try {
    localStorage.setItem(
      `callyou_sig_lock_${channel}`,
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
    const raw = localStorage.getItem(`callyou_sig_lock_${channel}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.list) || parsed.list.length === 0) return null;

    // Berlaku maksimal 24 jam agar sinyal EOD malam tetap terkunci sampai sore keesokan harinya
    if (Date.now() - Number(parsed.savedAt || 0) > 24 * 3600 * 1000) return null;
    if (expectedDate && expectedDate !== "-" && parsed.date && parsed.date !== "-" && parsed.date !== expectedDate) {
      // Untuk BPJS/Investment EOD malam, tanggal bursa bisa kemarin malam sementara hari ini sudah ganti tanggal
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
  ringkasan_strategi: "Seleksi saham berpotensi +50% hingga multibagger berbasis katalis akuisisi/backdoor, rights issue injeksi aset, dan pertumbuhan EPS.",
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
  if (prevUpper === "HIT TP" || prevUpper === "KENA TP") return "HIT TP";
  if (prevUpper === "HIT SL" || prevUpper === "KENA SL") return "HIT SL";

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
    ? "bg-surface border-[#00D67E]/60 text-[#00D67E]"
    : tipe === "err"
    ? "bg-surface border-rose-500/50 text-rose-300"
    : "bg-surface border-stroke text-slate-200";
  el.className = `pointer-events-auto border ${warna} px-4 py-2.5 rounded-2xl text-xs font-medium shadow-2xl animate-card`;
  el.textContent = pesan;
  box.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

/* ----------------- AUTO-PERSIST HIT TP/SL KE FIREBASE HISTORY ----------------- */

function sinkronkanHitKeFirebaseHistory(payload) {
  if (!currentUser || !firebase.apps.length || isLoggingOut) return;
  if (!payload || !payload.ticker) return;
  const statusUpper = String(payload.hasil || "").toUpperCase();
  if (!statusUpper.includes("TP") && !statusUpper.includes("SL")) return;

  const tgl = String(payload.tanggal_call || getWIBDateStr()).replace(/[^a-zA-Z0-9_-]/g, "-");
  const tk = String(payload.ticker).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const strat = String(payload.strategi || "BPJS").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const key = `${tgl}_${tk}_${strat}`;

  if (persistedHistoryKeys.has(key)) return;
  persistedHistoryKeys.add(key);

  const record = {
    ticker: tk,
    strategi: strat,
    sinyal: payload.sinyal || "CALL",
    tanggal_call: payload.tanggal_call || getWIBDateStr(),
    jam_call: payload.jam_call || formatWaktuWIB(new Date().toISOString()),
    harga_entry: Number(payload.harga_entry || 0),
    max_beli_pagi: Number(payload.max_beli_pagi || payload.harga_entry || 0),
    target_tp: Number(payload.target_tp || 0),
    cut_loss: Number(payload.cut_loss || 0),
    harga_exit: Number(payload.harga_exit || 0),
    hasil: statusUpper.includes("TP") ? "KENA TP" : "KENA SL",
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

  if (sinyalUpper === "WATCHLIST PAGI") {
    return {
      status: "WATCHLIST",
      badgeText: "Menunggu Validasi OB 09:01",
      ringkasan: ob?.ringkasan_ob || "Kandidat EOD lolos Broksum. Menunggu verifikasi Pre-Opening & Order Book pukul 09:01 WIB."
    };
  }
  if (sinyalUpper === "BATAL ORDERBOOK") {
    return {
      status: "BATAL",
      badgeText: skorOb > 0 ? `OB ${skorOb}/100 • DITAHAN` : "BATAL ORDERBOOK",
      ringkasan: ob?.ringkasan_ob || item?.status_gap || "Tidak lolos ambang validasi Order Book pembukaan."
    };
  }
  if (sinyalUpper === "LEWATI GAP") {
    return {
      status: "SKIP",
      badgeText: "LEWATI GAP",
      ringkasan: ob?.ringkasan_ob || item?.status_gap || "Harga pembukaan melewati batas Max Entry pagi."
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
  let statusGap = item.status_gap || (rawSinyalUpper === "WATCHLIST PAGI" ? "MENUNGGU OB 09:01" : "MENUNGGU OPEN 09:00");
  let selisihGapPersen = Number(item.selisih_gap_persen || 0);

  if (rawSinyalUpper === "LEWATI GAP" || rawSinyalUpper === "BATAL ORDERBOOK") {
    statusGap = item.status_gap || rawSinyalUpper;
    if (openPx > 0 && closePrev > 0) {
      selisihGapPersen = Number((((openPx - closePrev) / closePrev) * 100).toFixed(2));
    }
  } else if (openPx > 0 && closePrev > 0) {
    selisihGapPersen = Number((((openPx - closePrev) / closePrev) * 100).toFixed(2));
    statusGap = openPx <= maxEntry ? "LAYAK BELI" : "LEWATI GAP";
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
  if (rawSinyalUpper === "WATCHLIST PAGI") {
    statusLiveTpsl = "WATCHLIST PAGI";
  } else if (rawSinyalUpper === "BATAL ORDERBOOK") {
    statusLiveTpsl = "BATAL ORDERBOOK";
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
      name: "corsproxy",
      buildUrl: (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
      unwrap: (data) => data
    },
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

  // Di luar jam bursa, cukup sinkron sekali di awal lalu andalkan data Firebase RTDB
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
    pesan = `Halo Admin STAR GROUP, saya ingin aktivasi akses aplikasi *call you*.

Nama: ${nama}
Email Google: ${email}
Pilihan Paket: (Minggu / Bulan / Tahun)`;
  } else if (konteks === "perpanjang") {
    pesan = `Halo Admin STAR GROUP, masa aktif akun *call you* saya telah berakhir dan saya ingin memperpanjang.

Nama: ${nama}
Email Google: ${email}
Perpanjangan: (Minggu / Bulan / Tahun)`;
  } else {
    pesan = `Halo Admin STAR GROUP, saya pengguna *call you* (${email}) membutuhkan bantuan.`;
  }

  window.open(`https://wa.me/${ADMIN_WA_NUMBER}?text=${encodeURIComponent(pesan)}`, "_blank", "noopener");
}

/* ----------------- SPARKLINE & MODAL CHART TP/SL ----------------- */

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
  if (keyLower.startsWith("inv") || badgeUpper.includes("INVEST") || badgeUpper.includes("+50%") || payload?.target_tp_50) {
    return "INVESTMENT";
  }
  if (keyLower.startsWith("scalp") || badgeUpper.includes("SCALP") || payload?.target_tp1) {
    return "SCALPING";
  }
  return "BPJS";
}

function extractTickerFromKey(uidKey = "") {
  const parts = String(uidKey || "").toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  for (const p of parts) {
    if (p.length === 4 && /^[A-Z]{4}$/.test(p) && !["BPJS", "INV", "LIVE", "CARD", "MINI", "FULL"].includes(p)) {
      return p;
    }
  }
  return "";
}

function buatChartSinyalSVG(uidKey, opts = {}) {
  const ticker = String(opts.ticker || extractTickerFromKey(uidKey) || "IDX").toUpperCase();
  const pct = Number(opts.pct || 0);
  const tone = opts.tone || (pct < -0.5 ? "rose" : "mint");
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

  const strokeColor = tone === "rose" ? "#FB7185" : tone === "amber" ? "#FBBF24" : "#00D67E";
  const stopTop = tone === "rose" ? "rgba(251,113,133,0.34)" : tone === "amber" ? "rgba(251,191,36,0.30)" : "rgba(0,214,126,0.36)";
  const stopBot = "rgba(8,13,11,0.0)";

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
    ? `<span class="absolute top-1 right-1 z-10 px-1.5 py-0.5 rounded-md bg-surface/90 border border-stroke/80 text-[8px] font-mono font-bold text-[#00D67E] leading-none pointer-events-none">⤢</span>`
    : `<span class="absolute top-1.5 right-2 z-10 px-2 py-0.5 rounded-full bg-surface/90 border border-stroke text-[9px] font-mono ${marketOpen ? 'text-[#00D67E] border-[#00D67E]/40' : 'text-slate-300'} group-hover:text-[#00D67E] group-hover:border-[#00D67E]/40 transition pointer-events-none">
        Garis TP/SL${liveTag} ⤢
      </span>`;

  return `
    <div role="button" tabindex="0" onclick="event.stopPropagation(); bukaModalChartByKey('${escapeHtmlAttr(uidKey)}', '${escapeHtmlAttr(ticker)}')" title="Ketuk untuk melihat garis Entry, TP & SL" class="sparkline-trigger relative w-full ${heightClass} rounded-xl bg-canvas/70 border border-stroke/70 overflow-hidden px-1 pt-1 group">
      ${overlayBadge}
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="w-full h-full overflow-visible pointer-events-none">
        <defs>
          <linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="${stopTop}" />
            <stop offset="100%" stop-color="${stopBot}" />
          </linearGradient>
        </defs>
        <line x1="0" y1="${midY}" x2="${W}" y2="${midY}" stroke="rgba(148,163,184,0.14)" stroke-width="1" stroke-dasharray="4 4" />
        <path d="${areaPath}" fill="url(#${gradId})" />
        <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${lastPt.x}" cy="${lastPt.y}" r="3.5" fill="${strokeColor}" />
        <circle cx="${lastPt.x}" cy="${lastPt.y}" r="7" fill="${strokeColor}" fill-opacity="0.24" />
      </svg>
    </div>`;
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
      badge: m.status_kelayakan || "INVEST +50%",
      sinyal: m.status_kelayakan || "INVEST +50%",
      close: m.harga_close,
      live: m.harga_live,
      open: m.harga_open,
      pct: m.persen_live,
      entry: m.area_akumulasi_max || m.max_beli_pagi || m.harga_close,
      tp: m.target_tp_50 || m.target_tp,
      sl: m.batas_invalidasi_sl || m.cut_loss,
      reason: m.katalis_korporasi || "Katalis korporasi & proyeksi multibagger.",
      subtitle: `Horizon ${m.horizon_waktu || "3 - 6 Bulan"} • Target +50%`,
      intradaySeries: m.intraday_series,
      series: m.riwayat_harga
    };
  }

  if ((hint === "SCALPING" || (!hint && !bpjsItem)) && scalpItem) {
    const sc = getMergedLiveSignal(scalpItem, "SCALPING");
    return {
      ticker: tk,
      strategyType: "SCALPING",
      badge: sc.status_scalp || "SCALP READY",
      sinyal: sc.status_scalp || "SCALP READY",
      close: sc.harga_sekarang,
      live: sc.harga_sekarang,
      open: sc.harga_open,
      pct: sc.persen_harian,
      entry: sc.area_beli_max,
      tp: sc.target_tp1,
      sl: sc.cut_loss,
      reason: sc.catatan || "Momentum intraday & volume breakout.",
      subtitle: "Intraday Scalping • Level Entry, TP1 & SL",
      intradaySeries: sc.intraday_series,
      series: sc.riwayat_harga
    };
  }

  if (bpjsItem) {
    const m = getMergedLiveSignal(bpjsItem, "BPJS");
    return {
      ticker: tk,
      strategyType: "BPJS",
      badge: m.sinyal || "VALID BPJS",
      sinyal: m.sinyal || "VALID BPJS",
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
      reason: m.alasan || "Sinyal BPJS tervalidasi Broksum & Order Book.",
      subtitle: "Beli Pagi Jual Sore • Level Max Entry, TP & SL",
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

  if (statusTpsl === "HIT TP") {
    badgeEl.textContent = "HIT TP ✓";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-[#00D67E] text-[#05140E] text-[10px] font-mono font-extrabold";
  } else if (statusTpsl === "HIT SL") {
    badgeEl.textContent = "HIT SL ✕";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-rose-500 text-white text-[10px] font-mono font-extrabold";
  } else if (statusTpsl === "WATCHLIST PAGI") {
    badgeEl.textContent = "WATCHLIST OB";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-amber-400 text-[#05140E] text-[10px] font-mono font-extrabold";
  } else if (statusTpsl === "BATAL ORDERBOOK") {
    badgeEl.textContent = "BATAL OB";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-slate-700 text-slate-200 text-[10px] font-mono font-extrabold";
  } else {
    badgeEl.textContent = defaultBadgeText || "BUY";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-[#00D67E] text-[#05140E] text-[10px] font-mono font-extrabold";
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
    const pctColor = livePct >= 0 ? "text-[#00D67E]" : "text-rose-400";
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
    (badgeUpper.includes("INVEST") || badgeUpper.includes("+50%") || sinyal.target_tp_50 ? "INVESTMENT"
      : badgeUpper.includes("SCALP") || sinyal.target_tp1 ? "SCALPING"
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
  const badgeText = sinyal.badge || "BUY";
  const baseSubtitle = sinyal.subtitle || "Garis Level Entry, Target TP, & Cut Loss SL";

  setElText("chart-modal-ticker", `IDX:${ticker}`);
  terapkanBadgeStatusModal(merged.status_live_tpsl, badgeText);

  const pctText = formatPersenDinamis(livePct);
  const pctColor = livePct >= 0 ? "text-[#00D67E]" : "text-rose-400";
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
    (sinyal.reason || "Level eksekusi terukur berdasarkan analisis aliran dana & volatilitas.") + obSummaryText
  );

  const tvLinkEl = document.getElementById("chart-modal-tv-link");
  if (tvLinkEl) tvLinkEl.href = `https://www.tradingview.com/chart/?symbol=IDX:${ticker}`;

  const copyBtnEl = document.getElementById("chart-modal-copy-btn");
  if (copyBtnEl) {
    copyBtnEl.onclick = () => {
      const obNote = merged.skor_orderbook > 0 ? ` | OB ${merged.skor_orderbook}/100` : "";
      const teks = `IDX:${ticker} [${badgeText}${obNote}] | Max Entry: ${formatIdr(entry)} | Target TP: ${formatIdr(tp)} | Cut Loss SL: ${formatIdr(sl)}`;
      navigator.clipboard.writeText(teks);
      showToast(`Plan ${ticker} disalin!`, "ok");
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
        background: { color: "#080D0B" },
        textColor: "#94A3B8"
      },
      grid: {
        vertLines: { color: "#16221E" },
        horzLines: { color: "#16221E" }
      },
      rightPriceScale: { borderColor: "#1F302A" },
      timeScale: { borderColor: "#1F302A", timeVisible: true, secondsVisible: false }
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
      lineColor: "#00D67E",
      topColor: "rgba(0, 214, 126, 0.28)",
      bottomColor: "rgba(0, 214, 126, 0.0)",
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
      color: "#00D67E",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: `TP (${formatAngkaLokal(tp)})`
    });

    areaSeries.createPriceLine({
      price: entry,
      color: "#38BDF8",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Solid,
      axisLabelVisible: true,
      title: `ENTRY (${formatAngkaLokal(entry)})`
    });

    if (openPrice > 0) {
      areaSeries.createPriceLine({
        price: openPrice,
        color: "#FBBF24",
        lineWidth: 1,
        lineStyle: LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true,
        title: `OPEN (${formatAngkaLokal(openPrice)})`
      });
    }

    areaSeries.createPriceLine({
      price: sl,
      color: "#FB7185",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: `SL (${formatAngkaLokal(sl)})`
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
      <div class="w-full h-64 bg-[#080D0B] rounded-xl p-3 flex flex-col justify-between">
        <svg viewBox="0 0 560 240" class="w-full h-full overflow-visible">
          <line x1="0" y1="${toY(tp)}" x2="560" y2="${toY(tp)}" stroke="#00D67E" stroke-dasharray="5 4" stroke-width="1.5" />
          <text x="8" y="${Number(toY(tp)) - 4}" fill="#00D67E" font-size="11" font-family="monospace">TP ${formatAngkaLokal(tp)}</text>
          <line x1="0" y1="${toY(entry)}" x2="560" y2="${toY(entry)}" stroke="#38BDF8" stroke-width="1.5" />
          <text x="8" y="${Number(toY(entry)) - 4}" fill="#38BDF8" font-size="11" font-family="monospace">ENTRY ${formatAngkaLokal(entry)}</text>
          <line x1="0" y1="${toY(sl)}" x2="560" y2="${toY(sl)}" stroke="#FB7185" stroke-dasharray="5 4" stroke-width="1.5" />
          <text x="8" y="${Number(toY(sl)) - 4}" fill="#FB7185" font-size="11" font-family="monospace">SL ${formatAngkaLokal(sl)}</text>
          <polyline fill="none" stroke="#00D67E" stroke-width="2.5" points="${polyPts}" />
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
    } else if (rawScalp) {
      const m = getMergedLiveSignal(rawScalp, "SCALPING");
      activeModalChartMeta.live = m.harga_sekarang;
      activeModalChartMeta.open = m.harga_open || activeModalChartMeta.open;
      activeModalChartMeta.pct = m.persen_harian;
      activeModalChartMeta.highToday = m.high_today;
      activeModalChartMeta.lowToday = m.low_today;
      activeModalChartMeta.statusLiveTpsl = m.status_live_tpsl;
      activeModalChartMeta.intradaySeries = m.intraday_series;
    } else if (rawInv) {
      const m = getMergedLiveSignal(rawInv, "INVESTMENT");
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

  syncModalFromFirebaseState();
  modalLivePollTimer = setInterval(syncModalFromFirebaseState, 5000);
}

function tutupModalChart() {
  if (modalLivePollTimer) {
    clearInterval(modalLivePollTimer);
    modalLivePollTimer = null;
  }
  const modal = document.getElementById("modal-signal-chart");
  if (modal) modal.classList.add("hidden");
  if (activeTvResizeObserver) {
    try { activeTvResizeObserver.disconnect(); } catch (_) {}
    activeTvResizeObserver = null;
  }
  if (activeTvChart) {
    try { activeTvChart.remove(); } catch (_) {}
    activeTvChart = null;
    activeTvSeries = null;
    activeModalChartMeta = null;
  }
}

/* ----------------- ERROR & LISTENER MANAGEMENT ----------------- */

function catatClientError(modul, pesan, detail = "") {
  if (isLoggingOut || !currentUser || !firebase.apps.length || !firebase.auth().currentUser) {
    return;
  }
  const now = new Date();
  const waktuWib = now.toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }) + " WIB";
  clientRuntimeErrors.unshift({
    id: "client_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    level: "ERROR",
    modul,
    pesan,
    detail,
    waktu_wib: waktuWib,
    timestamp: Date.now(),
    source: "client"
  });
  if (clientRuntimeErrors.length > 10) clientRuntimeErrors.length = 10;
  if (isAdminUser) renderAdminMonitor();
}

function matikanRealtimeDatabaseListeners() {
  if (activeUserRef) {
    try { activeUserRef.off(); } catch (_) {}
    activeUserRef = null;
  }
  if (expiryCheckTimer) {
    clearInterval(expiryCheckTimer);
    expiryCheckTimer = null;
  }
  if (firebase.apps.length) {
    const db = firebase.database();
    [
      "bpjs_signals",
      "scalping_signals",
      "investment_signals",
      "bpjs_history",
      "bpjs_news",
      "bpjs_meta",
      "bpjs_users",
      "bpjs_errors"
    ].forEach(node => {
      try { db.ref(node).off(); } catch (_) {}
    });
  }
  listenersStarted = false;
  initialClientSyncDone = false;
}

/* ----------------- PWA INSTALLER ----------------- */

function isStandalonePWA() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    window.navigator.standalone === true ||
    document.referrer.startsWith("android-app://")
  );
}

function sinkronkanStatusPWA() {
  const sudahTerpasang = isStandalonePWA();
  document.querySelectorAll(".pwa-install-only").forEach(el => {
    if (sudahTerpasang) {
      el.classList.add("hidden");
      el.style.display = "none";
    }
  });
}

function initPWAManager() {
  sinkronkanStatusPWA();

  if (window.__deferredInstallPrompt && !deferredInstallPrompt) {
    deferredInstallPrompt = window.__deferredInstallPrompt;
  }
  if (deferredInstallPrompt) {
    const directBox = document.getElementById("modal-direct-install-box");
    if (directBox) directBox.classList.remove("hidden");
  }

  const mq = window.matchMedia("(display-mode: standalone)");
  if (mq && mq.addEventListener) {
    mq.addEventListener("change", sinkronkanStatusPWA);
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    if (isStandalonePWA()) return;
    e.preventDefault();
    deferredInstallPrompt = e;
    window.__deferredInstallPrompt = e;
    const directBox = document.getElementById("modal-direct-install-box");
    if (directBox) directBox.classList.remove("hidden");
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    window.__deferredInstallPrompt = null;
    tutupModalInstall();
    document.querySelectorAll(".pwa-install-only").forEach(el => {
      el.classList.add("hidden");
      el.style.display = "none";
    });
    showToast("Aplikasi call you — STAR GROUP berhasil dipasang.", "ok");
  });
}

async function jalankanNativePrompt() {
  if (isStandalonePWA()) return;

  let promptEvent = deferredInstallPrompt || window.__deferredInstallPrompt;

  if (!promptEvent) {
    for (let i = 0; i < 8; i++) {
      await new Promise(r => setTimeout(r, 150));
      promptEvent = deferredInstallPrompt || window.__deferredInstallPrompt;
      if (promptEvent) break;
    }
  }

  if (promptEvent) {
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      deferredInstallPrompt = null;
      window.__deferredInstallPrompt = null;
      const directBox = document.getElementById("modal-direct-install-box");
      if (directBox) directBox.classList.add("hidden");
      if (choice && choice.outcome === "accepted") {
        tutupModalInstall();
      }
      return;
    } catch (err) {
      console.warn("Prompt install gagal:", err);
    }
  }

  const ua = navigator.userAgent || "";
  if (/FBAN|FBAV|Instagram|WhatsApp|Line|TikTok/i.test(ua)) {
    showToast("Buka tautan ini di Google Chrome agar tombol Download langsung menginstal aplikasi.", "err");
    return;
  }

  bukaModalInstall();
}

function triggerInstallPWA() {
  if (isStandalonePWA()) return;
  jalankanNativePrompt();
}

function bukaModalInstall() {
  if (isStandalonePWA()) return;
  const modal = document.getElementById("modal-install-pwa");
  if (modal) modal.classList.remove("hidden");
}

function tutupModalInstall() {
  const modal = document.getElementById("modal-install-pwa");
  if (modal) modal.classList.add("hidden");
}

/* ----------------- FILTER HARGA ----------------- */

function setFilterHarga(nominal) {
  maxHargaFilter = Number(nominal) || 0;
  const inBpjs = document.getElementById("input-max-harga-bpjs");
  const inScalp = document.getElementById("input-max-harga-scalp");
  const inInv = document.getElementById("input-max-harga-inv");
  if (inBpjs) inBpjs.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  if (inScalp) inScalp.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  if (inInv) inInv.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  perbaruiTampilanFilterHarga();
  if (typeof renderKartu === "function") renderKartu();
  if (typeof renderScalping === "function") renderScalping();
  if (typeof renderInvestment === "function") renderInvestment();
}

function onInputMaxHarga(val) {
  const num = Number(val);
  maxHargaFilter = num > 0 ? num : 0;
  const inBpjs = document.getElementById("input-max-harga-bpjs");
  const inScalp = document.getElementById("input-max-harga-scalp");
  const inInv = document.getElementById("input-max-harga-inv");
  if (inBpjs && Number(inBpjs.value) !== maxHargaFilter) inBpjs.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  if (inScalp && Number(inScalp.value) !== maxHargaFilter) inScalp.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  if (inInv && Number(inInv.value) !== maxHargaFilter) inInv.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  perbaruiTampilanFilterHarga();
  if (typeof renderKartu === "function") renderKartu();
  if (typeof renderScalping === "function") renderScalping();
  if (typeof renderInvestment === "function") renderInvestment();
}

function perbaruiTampilanFilterHarga() {
  const labelText = maxHargaFilter > 0
    ? `Filter: ≤ ${formatIdr(maxHargaFilter)} (±${formatIdr(maxHargaFilter * 100)}/lot)`
    : "Filter: Semua Harga";
  setElText("label-aktif-harga-bpjs", labelText);
  setElText("label-aktif-harga-scalp", labelText);
  setElText("label-aktif-harga-inv", labelText);

  document.querySelectorAll(".price-preset-btn").forEach(btn => {
    const btnVal = Number(btn.getAttribute("data-price-btn"));
    const isActive = btnVal === maxHargaFilter;
    btn.className = isActive
      ? "price-preset-btn shrink-0 rounded-full px-4 py-1.5 text-xs font-extrabold bg-[#00D67E] text-[#05140E] border border-[#00D67E] transition"
      : "price-preset-btn shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold bg-surface hover:bg-elevated text-slate-300 border border-stroke transition";
  });
}

/* ----------------- SHARED WINRATE HELPER ----------------- */

function getStatistikWinrateEmiten(ticker) {
  const allHist = normalizeHistoryItems();
  const finished = allHist.filter(
    h => h.ticker === ticker && (h.status_kategori === "TP" || h.status_kategori === "SL")
  );
  const tp = finished.filter(h => h.status_kategori === "TP").length;
  const sl = finished.filter(h => h.status_kategori === "SL").length;
  const total = tp + sl;
  if (total === 0) {
    return { hasHistory: false, winrate: null, tp: 0, sl: 0, total: 0 };
  }
  return {
    hasHistory: true,
    winrate: Math.round((tp / total) * 100),
    tp,
    sl,
    total
  };
}

/* ----------------- FIREBASE AUTH & SUBSCRIPTION GATE ----------------- */

function tampilkanGatePending(email) {
  document.getElementById("main-app")?.classList.add("hidden");
  document.getElementById("auth-gate")?.classList.remove("hidden");
  document.getElementById("auth-state-login")?.classList.add("hidden");
  document.getElementById("auth-state-expired")?.classList.add("hidden");
  document.getElementById("auth-state-pending")?.classList.remove("hidden");
  setElText("pending-user-email", email);
}

function tampilkanGateExpired(email, expiresAt) {
  document.getElementById("main-app")?.classList.add("hidden");
  document.getElementById("auth-gate")?.classList.remove("hidden");
  document.getElementById("auth-state-login")?.classList.add("hidden");
  document.getElementById("auth-state-pending")?.classList.add("hidden");
  document.getElementById("auth-state-expired")?.classList.remove("hidden");
  setElText("expired-user-email", email);
  setElText("expired-date-label", formatTanggalJamWIB(expiresAt));
}

function evaluasiAksesMember(user, uData) {
  const status = String(uData?.status || "pending");
  const expiresAt = Number(uData?.expires_at || 0);
  const now = Date.now();

  if (status === "approved" && (expiresAt === 0 || expiresAt > now)) {
    bukaTerminalUtama(user, uData);
    return;
  }

  matikanRealtimeDatabaseListeners();

  const userRef = firebase.database().ref(`bpjs_users/${user.uid}`);
  activeUserRef = userRef;
  userRef.on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const latest = snap.val() || {};
    const st = String(latest.status || "pending");
    const exp = Number(latest.expires_at || 0);
    if (st === "approved" && (exp === 0 || exp > Date.now())) {
      try { userRef.off(); } catch (_) {}
      evaluasiAksesMember(user, latest);
    } else if (st === "approved" && exp > 0 && exp <= Date.now()) {
      tampilkanGateExpired(user.email, exp);
    } else {
      tampilkanGatePending(user.email);
    }
  });

  if (status === "approved" && expiresAt > 0 && expiresAt <= now) {
    tampilkanGateExpired(user.email, expiresAt);
  } else {
    tampilkanGatePending(user.email);
  }
}

function initFirebaseApp() {
  if (!firebase.apps.length) {
    firebase.initializeApp({
      apiKey: FIREBASE_WEB_API_KEY,
      authDomain: "signalsaham-9826a.firebaseapp.com",
      databaseURL: "https://signalsaham-9826a-default-rtdb.asia-southeast1.firebasedatabase.app",
      projectId: "signalsaham-9826a"
    });
  }

  firebase.auth().getRedirectResult().catch((err) => {
    if (err && err.code) {
      showToast("Login gagal (" + err.code + "). Pastikan domain terdaftar.", "err");
    }
  });

  firebase.auth().onAuthStateChanged(async (user) => {
    document.getElementById("boot-loader")?.classList.add("hidden");
    sinkronkanStatusPWA();

    if (!user) {
      matikanRealtimeDatabaseListeners();
      currentUser = null;
      isAdminUser = false;
      lastLoggedUid = null;
      clientRuntimeErrors = [];
      serverErrorsRaw = null;
      isLoggingOut = false;

      tutupModalSettings();
      tutupModalChart();
      gantiMenu("sinyal");
      document.getElementById("main-app")?.classList.add("hidden");
      document.getElementById("btn-admin-settings")?.classList.add("hidden");
      document.getElementById("nav-admin")?.classList.add("hidden");
      document.getElementById("view-admin")?.classList.add("hidden");
      document.getElementById("admin-sidebar-card")?.classList.add("hidden");
      document.getElementById("admin-only-modal-panel")?.classList.add("hidden");
      document.getElementById("auth-gate")?.classList.remove("hidden");
      document.getElementById("auth-state-login")?.classList.remove("hidden");
      document.getElementById("auth-state-pending")?.classList.add("hidden");
      document.getElementById("auth-state-expired")?.classList.add("hidden");
      return;
    }

    if (lastLoggedUid && lastLoggedUid !== user.uid) {
      matikanRealtimeDatabaseListeners();
      clientRuntimeErrors = [];
      serverErrorsRaw = null;
    }
    lastLoggedUid = user.uid;
    isLoggingOut = false;
    currentUser = user;

    const emailLower = (user.email || "").toLowerCase();
    isAdminUser = emailLower === ADMIN_EMAIL.toLowerCase();
    const userRef = firebase.database().ref(`bpjs_users/${user.uid}`);

    if (isAdminUser) {
      try {
        await userRef.update({
          email: user.email,
          name: user.displayName || "Admin STAR GROUP",
          status: "approved",
          role: "admin",
          last_login: Date.now()
        });
      } catch (_) {}
      bukaTerminalUtama(user, { role: "admin", status: "approved" });
      return;
    }

    try {
      const snap = await userRef.once("value");
      if (!snap.exists()) {
        const initialData = {
          email: user.email,
          name: user.displayName || "Pengguna",
          status: "pending",
          role: "member",
          expires_at: 0,
          package_label: "Menunggu Aktivasi",
          requested_at: Date.now(),
          last_login: Date.now()
        };
        await userRef.set(initialData);
        evaluasiAksesMember(user, initialData);
        return;
      } else {
        await userRef.update({ last_login: Date.now() });
        evaluasiAksesMember(user, snap.val() || {});
      }
    } catch (dbErr) {
      console.warn("Info sinkronisasi user:", dbErr.message);
      evaluasiAksesMember(user, { status: "pending" });
    }
  });
}

async function loginDenganGoogle() {
  const provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await firebase.auth().signInWithPopup(provider);
  } catch (err) {
    if (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment") {
      await firebase.auth().signInWithRedirect(provider);
    } else if (err.code === "auth/unauthorized-domain") {
      showToast("Domain belum terdaftar di Firebase Authorized Domains.", "err");
    } else {
      showToast("Login Google dibatalkan (" + (err.code || "error") + ").", "err");
    }
  }
}

async function logoutGoogle() {
  isLoggingOut = true;
  matikanRealtimeDatabaseListeners();
  clientRuntimeErrors = [];
  serverErrorsRaw = null;
  if (firebase.apps.length) {
    try {
      await firebase.auth().signOut();
    } catch (_) {}
  }
}

function bukaTerminalUtama(user, uData = {}) {
  document.getElementById("boot-loader")?.classList.add("hidden");
  document.getElementById("auth-gate")?.classList.add("hidden");
  const mainApp = document.getElementById("main-app");
  if (mainApp) {
    mainApp.classList.remove("hidden");
    mainApp.classList.add("flex");
  }
  setElText("logged-user-label", user.email);
  sinkronkanStatusPWA();

  const expiryBadge = document.getElementById("user-expiry-badge");
  const expiresAt = Number(uData.expires_at || 0);
  if (expiryBadge) {
    if (!isAdminUser && expiresAt > Date.now()) {
      const tglExp = new Date(expiresAt).toLocaleDateString("id-ID", {
        timeZone: "Asia/Jakarta",
        day: "2-digit",
        month: "short",
        year: "numeric"
      });
      expiryBadge.textContent = `Aktif s/d ${tglExp}`;
      expiryBadge.classList.remove("hidden");
    } else {
      expiryBadge.classList.add("hidden");
    }
  }

  const roleBadge = document.getElementById("role-badge");
  const navAdmin = document.getElementById("nav-admin");
  const btnAdminSettings = document.getElementById("btn-admin-settings");
  if (isAdminUser) {
    if (roleBadge) roleBadge.innerHTML = `<span class="h-1.5 w-1.5 rounded-full bg-[#00D67E] animate-pulse"></span> ADMIN`;
    if (btnAdminSettings) btnAdminSettings.classList.remove("hidden");
    document.getElementById("admin-only-modal-panel")?.classList.remove("hidden");
    document.getElementById("admin-sidebar-card")?.classList.remove("hidden");
    if (navAdmin) {
      navAdmin.classList.remove("hidden");
      navAdmin.classList.add("inline-flex");
    }
  } else {
    if (roleBadge) roleBadge.innerHTML = `<span class="h-1.5 w-1.5 rounded-full bg-[#00D67E] animate-pulse"></span> LIVE`;
    if (btnAdminSettings) btnAdminSettings.classList.add("hidden");
    document.getElementById("admin-only-modal-panel")?.classList.add("hidden");
    document.getElementById("admin-sidebar-card")?.classList.add("hidden");
    document.getElementById("view-admin")?.classList.add("hidden");
    if (navAdmin) {
      navAdmin.classList.add("hidden");
      navAdmin.classList.remove("inline-flex");
    }
  }

  if (!listenersStarted) {
    mulaiRealtimeDatabaseListeners(user);
  }
  sinkronkanLiveMarketClient(true);
  sinkronkanBeritaLiveClient(true);
  if (isAdminUser) renderAdminMonitor();
}

function mulaiRealtimeDatabaseListeners(user) {
  matikanRealtimeDatabaseListeners();
  listenersStarted = true;
  const db = firebase.database();

  if (!isAdminUser && user) {
    const userRef = db.ref(`bpjs_users/${user.uid}`);
    activeUserRef = userRef;
    userRef.on("value", (snap) => {
      if (isLoggingOut || !currentUser) return;
      const latest = snap.val() || {};
      const st = String(latest.status || "pending");
      const exp = Number(latest.expires_at || 0);
      if (st !== "approved" || (exp > 0 && exp <= Date.now())) {
        evaluasiAksesMember(user, latest);
      } else {
        const expiryBadge = document.getElementById("user-expiry-badge");
        if (expiryBadge && exp > Date.now()) {
          const tglExp = new Date(exp).toLocaleDateString("id-ID", {
            timeZone: "Asia/Jakarta",
            day: "2-digit",
            month: "short",
            year: "numeric"
          });
          expiryBadge.textContent = `Aktif s/d ${tglExp}`;
          expiryBadge.classList.remove("hidden");
        }
      }
    });

    expiryCheckTimer = setInterval(async () => {
      if (isLoggingOut || !currentUser || isAdminUser) return;
      try {
        const s = await userRef.once("value");
        const latest = s.val() || {};
        const exp = Number(latest.expires_at || 0);
        if (latest.status !== "approved" || (exp > 0 && exp <= Date.now())) {
          evaluasiAksesMember(user, latest);
        }
      } catch (_) {}
    }, 30000);
  }

  let bpjsInitialLoaded = false;
  db.ref("bpjs_signals").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const data = snap.val();
    const isFirst = !bpjsInitialLoaded;
    bpjsInitialLoaded = true;
    if (data) {
      const incomingList = Array.isArray(data.daftar_sinyal) ? data.daftar_sinyal : [];
      if (incomingList.length > 0) {
        appState = { ...data, daftar_sinyal: incomingList };
        saveSignalLock("bpjs", data.tanggal_bursa || getWIBDateStr(), incomingList);
      } else if (data.shock_halt) {
        appState = { ...data, daftar_sinyal: [] };
      } else {
        const locked = (Array.isArray(appState.daftar_sinyal) && appState.daftar_sinyal.length > 0)
          ? appState.daftar_sinyal
          : (loadSignalLock("bpjs")?.list || []);
        appState = { ...appState, ...data, daftar_sinyal: locked };
      }

      const runUpdate = () => {
        if (typeof perbaruiTampilanSinyal === "function") perbaruiTampilanSinyal();
        renderHistory();
        sinkronkanLiveMarketClient(isFirst);
        perbaruiModalChartLive();
        if (isAdminUser) renderAdminMonitor();
      };
      if (isUserTouchingRecently()) {
        setTimeout(runUpdate, 450);
      } else {
        runUpdate();
      }
    }
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("BPJS", "Gagal membaca node bpjs_signals", err.message);
  });

  let scalpInitialLoaded = false;
  db.ref("scalping_signals").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const data = snap.val();
    const isFirst = !scalpInitialLoaded;
    scalpInitialLoaded = true;
    if (data) {
      const incomingList = Array.isArray(data.daftar_scalping) ? data.daftar_scalping : [];
      if (incomingList.length > 0) {
        scalpState = { ...data, daftar_scalping: incomingList };
        saveSignalLock("scalp", data.tanggal || getWIBDateStr(), incomingList);
      } else {
        const locked = (Array.isArray(scalpState.daftar_scalping) && scalpState.daftar_scalping.length > 0)
          ? scalpState.daftar_scalping
          : (loadSignalLock("scalp", data.tanggal || getWIBDateStr())?.list || []);
        scalpState = { ...scalpState, ...data, daftar_scalping: locked };
      }
    }
    const runUpdate = () => {
      if (typeof renderScalping === "function") renderScalping();
      renderHistory();
      sinkronkanLiveMarketClient(isFirst);
      perbaruiModalChartLive();
      if (isAdminUser) renderAdminMonitor();
    };
    if (isUserTouchingRecently()) {
      setTimeout(runUpdate, 450);
    } else {
      runUpdate();
    }
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("SCALPING", "Gagal membaca node scalping_signals", err.message);
  });

  let invInitialLoaded = false;
  db.ref("investment_signals").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const data = snap.val();
    const isFirst = !invInitialLoaded;
    invInitialLoaded = true;
    if (data) {
      const incomingList = Array.isArray(data.daftar_investment) ? data.daftar_investment : [];
      if (incomingList.length > 0) {
        investmentState = { ...data, daftar_investment: incomingList };
        saveSignalLock("inv", data.tanggal_bursa || getWIBDateStr(), incomingList);
      } else if (data.shock_halt) {
        investmentState = { ...data, daftar_investment: [] };
      } else {
        const locked = (Array.isArray(investmentState.daftar_investment) && investmentState.daftar_investment.length > 0)
          ? investmentState.daftar_investment
          : (loadSignalLock("inv")?.list || []);
        investmentState = { ...investmentState, ...data, daftar_investment: locked };
      }
    }
    const runUpdate = () => {
      if (typeof renderInvestment === "function") renderInvestment();
      renderHistory();
      sinkronkanLiveMarketClient(isFirst);
      perbaruiModalChartLive();
      if (isAdminUser) renderAdminMonitor();
    };
    if (isUserTouchingRecently()) {
      setTimeout(runUpdate, 450);
    } else {
      runUpdate();
    }
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("INVESTMENT", "Gagal membaca node investment_signals", err.message);
  });

  db.ref("bpjs_history").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    historyRawData = snap.val();
    if (historyRawData && typeof historyRawData === "object" && !Array.isArray(historyRawData)) {
      Object.keys(historyRawData).forEach(k => persistedHistoryKeys.add(k));
    }
    renderHistory();
    if (!isUserTouchingRecently()) {
      if (typeof renderKartu === "function") renderKartu(true);
      if (typeof renderScalping === "function") renderScalping(true);
      if (typeof renderInvestment === "function") renderInvestment(true);
    }
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("BPJS", "Gagal membaca node bpjs_history", err.message);
  });

  db.ref("bpjs_news").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const data = snap.val();
    if (data) {
      newsState = data;
      perbaruiTampilanBeritaDanMakro();
      if (!isUserTouchingRecently()) {
        if (typeof perbaruiTampilanSinyal === "function") perbaruiTampilanSinyal();
        if (typeof renderScalping === "function") renderScalping(true);
        if (typeof renderInvestment === "function") renderInvestment(true);
      }
      if (isAdminUser) renderAdminMonitor();
    }
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("NEWS", "Gagal membaca node bpjs_news", err.message);
  });

  if (isAdminUser) {
    db.ref("bpjs_meta").on("value", (snap) => {
      if (isLoggingOut || !currentUser || !isAdminUser) return;
      const data = snap.val();
      if (data) {
        metaState = data;
        perbaruiTampilanKuotaAdmin();
        renderAdminMonitor();
      }
    }, (err) => {
      if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
      catatClientError("API", "Gagal membaca node bpjs_meta", err.message);
    });

    db.ref("bpjs_users").on("value", (snap) => {
      if (isLoggingOut || !currentUser || !isAdminUser) return;
      renderDaftarUserAdmin(snap.val() || {});
    });

    db.ref("bpjs_errors").limitToLast(25).on("value", (snap) => {
      if (isLoggingOut || !currentUser || !isAdminUser) return;
      serverErrorsRaw = snap.val();
      renderAdminMonitor();
    }, (err) => {
      if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
      catatClientError("FIREBASE", "Gagal membaca node bpjs_errors", err.message);
    });
  }
}

/* ----------------- ADMIN: ATUR DURASI MINGGU / BULAN / TAHUN ----------------- */

async function terapkanDurasiUser(uid, mode = "set", prefix = "studio") {
  if (!isAdminUser) return;
  const qtyEl = document.getElementById(`${prefix}-dur-qty-${uid}`);
  const unitEl = document.getElementById(`${prefix}-dur-unit-${uid}`);
  const qty = Math.max(1, parseInt(qtyEl?.value || "1", 10));
  const unit = unitEl?.value || "month";

  const msPerUnit = unit === "week"
    ? 7 * 24 * 60 * 60 * 1000
    : unit === "year"
    ? 365 * 24 * 60 * 60 * 1000
    : 30 * 24 * 60 * 60 * 1000;

  const unitText = unit === "week" ? "Minggu" : unit === "year" ? "Tahun" : "Bulan";
  const tambahanMs = qty * msPerUnit;

  try {
    const snap = await firebase.database().ref(`bpjs_users/${uid}/expires_at`).once("value");
    const existingExp = Number(snap.val() || 0);
    const baseTime = (mode === "extend" && existingExp > Date.now()) ? existingExp : Date.now();
    const newExpiresAt = baseTime + tambahanMs;

    await firebase.database().ref(`bpjs_users/${uid}`).update({
      status: "approved",
      expires_at: newExpiresAt,
      package_label: `${qty} ${unitText}`,
      updated_at: Date.now()
    });

    showToast(
      mode === "extend"
        ? `Masa aktif diperpanjang +${qty} ${unitText}.`
        : `Akses diaktifkan (${qty} ${unitText}).`,
      "ok"
    );
  } catch (err) {
    showToast("Gagal memperbarui durasi user (" + err.code + ").", "err");
  }
}

async function cabutAksesUser(uid) {
  if (!isAdminUser) return;
  try {
    await firebase.database().ref(`bpjs_users/${uid}`).update({
      status: "pending",
      expires_at: 0,
      package_label: "Nonaktif",
      updated_at: Date.now()
    });
    showToast("Izin akses pengguna dicabut.", "ok");
  } catch (err) {
    showToast("Gagal mencabut akses (" + err.code + ").", "err");
  }
}

function renderDaftarUserAdmin(usersObj) {
  if (!isAdminUser) return;
  const modalContainer = document.getElementById("admin-users-list");
  const studioContainer = document.getElementById("admin-studio-users-list");
  const entries = Object.entries(usersObj).filter(([, u]) => (u.email || "").toLowerCase() !== ADMIN_EMAIL.toLowerCase());
  const now = Date.now();
  const hasPending = entries.some(([, u]) => {
    const exp = Number(u.expires_at || 0);
    return u.status !== "approved" || (exp > 0 && exp <= now);
  });

  document.getElementById("pending-dot")?.classList.toggle("hidden", !hasPending);

  if (entries.length === 0) {
    const emptyHtml = `<div class="bg-surface border border-stroke rounded-2xl p-4 text-xs text-slate-400 text-center">Belum ada akun Google lain yang meminta akses.</div>`;
    if (modalContainer) modalContainer.innerHTML = emptyHtml;
    if (studioContainer) studioContainer.innerHTML = emptyHtml;
    return;
  }

  const buatKartuUserHtml = (uid, u, prefix) => {
    const isApproved = u.status === "approved";
    const exp = Number(u.expires_at || 0);
    const isExpired = isApproved && exp > 0 && exp <= now;
    const isActive = isApproved && !isExpired;

    const statusBadge = isActive
      ? `<span class="px-2 py-0.5 rounded-full bg-[#0D2B20] border border-[#1B4B39] text-[10px] font-mono font-bold text-[#00D67E]">AKTIF${u.package_label ? ` • ${escapeHtmlAttr(u.package_label)}` : ""}</span>`
      : isExpired
      ? `<span class="px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/40 text-[10px] font-mono font-bold text-rose-400">EXPIRED</span>`
      : `<span class="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-[10px] font-mono font-bold text-amber-300">PENDING</span>`;

    const expInfo = exp > 0
      ? `Berakhir: <strong class="${isExpired ? 'text-rose-400' : 'text-slate-200'}">${formatTanggalJamWIB(exp)}</strong>`
      : `Belum diatur batas waktu`;

    return `
      <div class="bg-surface border border-stroke rounded-2xl p-3.5 sm:p-4 space-y-3 animate-card">
        <div class="flex items-start justify-between gap-2.5 flex-wrap">
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <p class="text-xs sm:text-sm font-bold text-white truncate">${escapeHtmlAttr(u.name || "Pengguna")}</p>
              ${statusBadge}
            </div>
            <p class="text-[11px] font-mono text-slate-400 truncate mt-0.5">${escapeHtmlAttr(u.email)}</p>
            <p class="text-[10px] font-mono text-slate-400 mt-0.5">${expInfo}</p>
          </div>
          ${isActive
            ? `<button type="button" onclick="cabutAksesUser('${uid}')" class="bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-400 text-[10px] font-bold px-3 py-1.5 rounded-full transition shrink-0">Cabut Akses</button>`
            : ""
          }
        </div>

        <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-stroke">
          <input id="${prefix}-dur-qty-${uid}" type="number" min="1" max="60" value="1"
            class="w-16 bg-canvas border border-stroke focus:border-[#00D67E] rounded-xl px-2.5 py-1.5 text-xs font-mono font-bold text-white outline-none text-center" />
          <select id="${prefix}-dur-unit-${uid}" class="bg-canvas border border-stroke rounded-xl px-2.5 py-1.5 text-xs font-semibold text-slate-200 outline-none">
            <option value="week">Minggu</option>
            <option value="month" selected>Bulan</option>
            <option value="year">Tahun</option>
          </select>
          <button type="button" onclick="terapkanDurasiUser('${uid}', 'set', '${prefix}')" class="bg-[#00D67E] hover:bg-[#00E889] text-[#05140E] text-[11px] font-extrabold px-3.5 py-1.5 rounded-xl transition active:scale-95">
            ${isActive ? "Reset Durasi" : "Aktifkan"}
          </button>
          ${isActive
            ? `<button type="button" onclick="terapkanDurasiUser('${uid}', 'extend', '${prefix}')" class="bg-elevated hover:bg-stroke border border-stroke text-[#00D67E] text-[11px] font-bold px-3 py-1.5 rounded-xl transition">
                + Perpanjang
              </button>`
            : ""
          }
        </div>
      </div>`;
  };

  if (modalContainer) {
    modalContainer.innerHTML = entries.map(([uid, u]) => buatKartuUserHtml(uid, u, "modal")).join("");
  }
  if (studioContainer) {
    studioContainer.innerHTML = entries.map(([uid, u]) => buatKartuUserHtml(uid, u, "studio")).join("");
  }
}

/* ----------------- ADMIN STUDIO TELEMETRY ----------------- */

function perbaruiTampilanKuotaAdmin() {
  if (!isAdminUser) return;
  const used = metaState.ia_used_today || 0;
  const limit = metaState.ia_limit_daily || 5;
  const sisa = Math.max(0, limit - used);
  const groqCalls = metaState.groq_calls_today || 0;

  setElText("meta-ia-quota", `Tersisa ${sisa} / ${limit} req`);
  setElText("meta-groq-calls", `${groqCalls} panggilan hari ini`);
  setElText("sidebar-ia-quota", `${sisa} / ${limit}`);
  setElText("sidebar-groq-calls", `${groqCalls} hari ini`);

  if (metaState.last_news_sync && metaState.last_news_sync !== "-") {
    const jamNews = new Date(metaState.last_news_sync).toLocaleTimeString("id-ID", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit"
    });
    setElText("meta-sync-info", `Update berita terakhir: ${jamNews} WIB`);
  }
}

function normalizeAdminErrors() {
  const list = [...clientRuntimeErrors];
  if (serverErrorsRaw) {
    if (Array.isArray(serverErrorsRaw)) {
      serverErrorsRaw.forEach((item, idx) => {
        if (item && typeof item === "object") {
          list.push({
            id: item.id || `srv_${idx}`,
            level: String(item.level || "ERROR").toUpperCase(),
            modul: String(item.modul || "SYSTEM").toUpperCase(),
            pesan: item.pesan || item.message || "Terjadi kesalahan pada proses server.",
            detail: item.detail || "",
            waktu_wib: item.waktu_wib || formatTanggalJamWIB(item.updated_at || item.timestamp),
            timestamp: Number(item.timestamp || 0),
            source: "server"
          });
        }
      });
    } else if (typeof serverErrorsRaw === "object") {
      Object.entries(serverErrorsRaw).forEach(([key, item]) => {
        if (item && typeof item === "object") {
          list.push({
            id: key,
            level: String(item.level || "ERROR").toUpperCase(),
            modul: String(item.modul || "SYSTEM").toUpperCase(),
            pesan: item.pesan || item.message || "Terjadi kesalahan pada proses server.",
            detail: item.detail || "",
            waktu_wib: item.waktu_wib || formatTanggalJamWIB(item.updated_at || item.timestamp),
            timestamp: Number(item.timestamp || 0),
            source: "server"
          });
        }
      });
    }
  }
  return list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

async function bersihkanLogErrorAdmin() {
  if (!isAdminUser) return;
  clientRuntimeErrors = [];
  try {
    await firebase.database().ref("bpjs_errors").remove();
    serverErrorsRaw = null;
    renderAdminMonitor();
    showToast("Seluruh log error sistem berhasil dibersihkan.", "ok");
  } catch (err) {
    showToast("Gagal menghapus log di Firebase (" + err.code + ").", "err");
  }
}

function renderAdminMonitor() {
  if (!isAdminUser) return;

  const allErrors = normalizeAdminErrors();
  const hardErrorCount = allErrors.filter(e => e.level === "ERROR").length;
  const warnCount = allErrors.filter(e => e.level === "WARNING").length;

  const badgeTab = document.getElementById("badge-admin-err");
  if (badgeTab) {
    if (hardErrorCount > 0) {
      badgeTab.textContent = `${hardErrorCount} ERR`;
      badgeTab.className = "px-1.5 py-0.2 rounded-full bg-rose-500/20 text-[10px] font-mono font-bold text-rose-400 border border-rose-500/40";
    } else if (warnCount > 0) {
      badgeTab.textContent = `${warnCount} WARN`;
      badgeTab.className = "px-1.5 py-0.2 rounded-full bg-amber-500/20 text-[10px] font-mono font-bold text-amber-300 border border-amber-500/40";
    } else {
      badgeTab.textContent = "OK";
      badgeTab.className = "px-1.5 py-0.2 rounded-full bg-elevated text-[10px] font-mono font-bold text-[#00D67E] border border-stroke";
    }
  }

  const bpjsSignals = Array.isArray(appState.daftar_sinyal) ? appState.daftar_sinyal : [];
  const bpjsFunnel = Array.isArray(appState.funnel_tahap1) ? appState.funnel_tahap1 : [];
  const bpjsValidCount = bpjsSignals.filter(s => s.sinyal === "VALID BPJS").length;
  const bpjsWatchCount = bpjsSignals.filter(s => s.sinyal === "WATCHLIST PAGI").length;
  const bpjsSyncStr = formatTanggalJamWIB(metaState.last_signal_sync || appState.updated_at);
  const bpjsStatus = appState.shock_halt
    ? "HALT GUARD"
    : bpjsSignals.length > 0
    ? (bpjsWatchCount > 0 && bpjsValidCount === 0 ? "WATCHLIST OB" : "AKTIF")
    : "STANDBY";

  const updateLbl = document.getElementById("admin-last-update-label");
  if (updateLbl) {
    updateLbl.textContent = `Status update: ${bpjsSyncStr !== "-" ? bpjsSyncStr : (scalpState.updated_wib || "-")}`;
  }

  const scalpList = Array.isArray(scalpState.daftar_scalping) ? scalpState.daftar_scalping : [];
  const isScalpLive = scalpState.session_code === "SESI_1" || scalpState.session_code === "SESI_2";
  const scalpStatus = isScalpLive ? "BERJALAN" : "STANDBY";

  const newsList = Array.isArray(newsState.berita_valid) ? newsState.berita_valid : [];
  const newsWithImg = newsList.filter(b => String(b.gambar || b.image || "").startsWith("http")).length;
  const newsSyncStr = formatTanggalJamWIB(metaState.last_news_sync || newsState.updated_at);

  const iaUsed = metaState.ia_used_today || 0;
  const iaLimit = metaState.ia_limit_daily || 5;
  const iaSisa = Math.max(0, iaLimit - iaUsed);
  const iaPct = Math.round((iaSisa / Math.max(1, iaLimit)) * 100);
  const groqCalls = metaState.groq_calls_today || 0;

  const invList = Array.isArray(investmentState.daftar_investment) ? investmentState.daftar_investment : [];
  const isBroadcastOn = !(appState.shock_halt || newsState.shock_halt);

  const healthEl = document.getElementById("admin-health-cards");
  if (healthEl) {
    healthEl.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-4 space-y-2.5">
        <span class="text-xs sm:text-sm font-bold text-white block">Mesin BPJS</span>
        <div class="flex items-center justify-between gap-2">
          <span class="px-3 py-1 rounded-full text-[10px] font-mono font-bold border ${appState.shock_halt ? 'border-rose-500/50 text-rose-400 bg-rose-500/10' : 'border-[#00D67E]/60 text-[#00D67E] bg-[#0D2B20]'}">${bpjsStatus}</span>
          <span class="h-2.5 w-2.5 rounded-full ${appState.shock_halt ? 'bg-rose-400' : 'bg-[#00D67E]'}"></span>
        </div>
        <p class="text-[11px] font-mono text-slate-400 pt-1">Valid: <strong class="text-white">${bpjsValidCount}/${bpjsSignals.length}</strong>${bpjsWatchCount > 0 ? ` • Watch: <strong class="text-amber-300">${bpjsWatchCount}</strong>` : ""} • EOD ${escapeHtmlAttr(appState.tanggal_bursa || "-")}</p>
      </div>

      <div class="bg-surface border border-stroke rounded-2xl p-4 space-y-2.5">
        <span class="text-xs sm:text-sm font-bold text-white block">Radar Scalping</span>
        <div>
          <span class="px-3 py-1 rounded-full text-[10px] font-mono font-bold border ${isScalpLive ? 'border-[#00D67E]/60 text-[#00D67E] bg-[#0D2B20]' : 'border-amber-400/50 text-amber-300 bg-amber-500/10'}">${scalpStatus}</span>
        </div>
        <div class="text-[11px] font-mono text-slate-400 space-y-0.5 pt-0.5">
          <p>Kandidat Lolos: <strong class="text-white">${scalpList.length}</strong></p>
          <p>Heartbeat: <strong class="text-slate-200">${escapeHtmlAttr(scalpState.updated_wib || "-")}</strong></p>
        </div>
      </div>

      <div class="bg-surface border border-stroke rounded-2xl p-4 space-y-2">
        <span class="text-xs sm:text-sm font-bold text-white block">Kuota API</span>
        <div class="w-full h-2 rounded-full bg-canvas border border-stroke overflow-hidden">
          <div class="h-full bg-[#00D67E] rounded-full transition-all" style="width: ${iaPct}%"></div>
        </div>
        <div class="pt-0.5">
          <span class="text-xl font-mono font-extrabold text-[#00D67E] block leading-none">${iaPct}%</span>
          <span class="text-[10px] font-mono font-bold text-[#00D67E] uppercase tracking-wider mt-1 block">
            ${iaSisa > 0 ? `AMAN (${iaSisa}/${iaLimit} REQ • GROQ ${groqCalls}X)` : "QUOTA HABIS"}
          </span>
        </div>
      </div>`;
  }

  const siaranEl = document.getElementById("admin-siaran-card");
  if (siaranEl) {
    siaranEl.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-4 flex items-center justify-between gap-3">
        <div>
          <span class="text-sm font-bold text-white block">Siaran Sinyal</span>
          <span class="text-xs font-mono font-bold ${isBroadcastOn ? 'text-[#00D67E]' : 'text-rose-400'} mt-0.5 block">
            ${isBroadcastOn ? 'AKTIF (ON)' : 'DITAHAN MACRO GUARD (OFF)'}
          </span>
        </div>
        <div class="w-14 h-8 rounded-full p-1 flex items-center transition ${isBroadcastOn ? 'bg-[#00D67E] justify-end mint-glow' : 'bg-canvas border border-stroke justify-start'}">
          <span class="w-6 h-6 rounded-full ${isBroadcastOn ? 'bg-[#05140E]' : 'bg-slate-500'} shadow"></span>
        </div>
      </div>`;
  }

  const bpjsPanel = document.getElementById("admin-bpjs-transparency");
  if (bpjsPanel) {
    const terpilihTickers = bpjsFunnel.filter(x => x.dipilih_ai).map(x => x.ticker);
    const brokerChecks = metaState.bpjs_telemetry?.broker_checks || bpjsSignals.map(s => ({
      ticker: s.ticker,
      status: (s.top_buyers && s.top_buyers.length > 0) ? "OK" : "KOSONG",
      dom3: s.dominasi_top3 || 0,
      skorOb: Number(s.skor_orderbook || 0),
      sinyal: s.sinyal || "-"
    }));

    bpjsPanel.innerHTML = `
      <div class="flex items-center justify-between gap-2 border-b border-stroke pb-3">
        <div>
          <h3 class="text-sm font-bold text-white">Alur Kerja Mesin BPJS</h3>
          <p class="text-[11px] text-slate-400">Scanner → AI → Broksum & Order Book 09:01</p>
        </div>
        <span class="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-elevated text-slate-200 border border-stroke">EOD ${escapeHtmlAttr(appState.tanggal_bursa || "-")}</span>
      </div>

      <div class="space-y-2 text-xs font-mono">
        <div class="bg-canvas border border-stroke rounded-xl p-3 flex items-center justify-between">
          <span class="text-slate-400">Tahap 1 • Scanner</span>
          <strong class="text-white">${bpjsFunnel.length} kandidat likuid</strong>
        </div>
        <div class="bg-canvas border border-stroke rounded-xl p-3 flex items-center justify-between gap-2">
          <span class="text-slate-400 shrink-0">Tahap 2 • Pilihan AI</span>
          <strong class="text-white text-right">${escapeHtmlAttr(terpilihTickers.length > 0 ? terpilihTickers.join(", ") : (bpjsSignals.map(x => x.ticker).join(", ") || "-"))}</strong>
        </div>
        <div class="bg-canvas border border-stroke rounded-xl p-3 flex items-center justify-between">
          <span class="text-slate-400">Tahap 3 • Macro Risk Guard</span>
          <strong class="${appState.shock_halt ? 'text-rose-400' : 'text-[#00D67E]'}">${appState.shock_halt ? "AKTIF (DITAHAN)" : `AMAN (Risk ${newsState.risk_score || 3}/10)`}</strong>
        </div>
      </div>

      <div class="space-y-2">
        <span class="text-[11px] font-bold text-slate-300 block">Status Broksum & Order Book per Emiten:</span>
        ${brokerChecks.length === 0
          ? `<p class="text-[11px] text-slate-500 bg-canvas border border-stroke rounded-xl p-3">Belum ada data penarikan broksum hari ini.</p>`
          : `<div class="space-y-1.5">
              ${brokerChecks.map(b => `
                <div class="bg-canvas border border-stroke rounded-xl px-3 py-2 flex items-center justify-between text-xs font-mono">
                  <div class="flex items-center gap-2 flex-wrap">
                    <strong class="text-white">${escapeHtmlAttr(b.ticker)}</strong>
                    <span class="text-[10px] text-slate-400">Dom Top 3: ${Number(b.dom3 || 0)}%</span>
                    ${Number(b.skorOb || 0) > 0 ? `<span class="text-[10px] text-[#00D67E]">OB: ${Number(b.skorOb)}/100</span>` : ""}
                  </div>
                  <div class="flex items-center gap-2">
                    <span class="text-[10px] text-slate-300">${escapeHtmlAttr(b.sinyal)}</span>
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${b.status === 'OK' ? 'bg-[#0D2B20] text-[#00D67E]' : 'bg-rose-500/15 text-rose-400'}">${escapeHtmlAttr(b.status)}</span>
                  </div>
                </div>`).join("")}
            </div>`
        }
      </div>`;
  }

  const scalpNewsPanel = document.getElementById("admin-scalp-news-transparency");
  if (scalpNewsPanel) {
    const hotCount = scalpList.filter(s => s.status_scalp === "HOT BREAKOUT").length;
    const readyCount = scalpList.filter(s => s.status_scalp === "SCALP READY").length;
    const watchCount = scalpList.filter(s => s.status_scalp === "MOMENTUM WATCH").length;
    const aboveVwapCount = scalpList.filter(s => s.above_vwap).length;
    const telScalp = scalpState.admin_telemetry || {};
    const telNews = metaState.news_telemetry || {};

    const sumberAktif = Array.isArray(telNews.sources) && telNews.sources.length > 0
      ? telNews.sources.map(src => `${src.name} (${src.count})`).join(", ")
      : ([...new Set(newsList.map(b => b.sumber).filter(Boolean))].join(", ") || "-");

    scalpNewsPanel.innerHTML = `
      <div class="flex items-center justify-between gap-2 border-b border-stroke pb-3">
        <div>
          <h3 class="text-sm font-bold text-white">Scalping, Investment & Berita</h3>
          <p class="text-[11px] text-slate-400">Heartbeat intraday, katalis multibagger, & kurasi berita</p>
        </div>
        <span class="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-elevated text-slate-200 border border-stroke">${escapeHtmlAttr(scalpState.tanggal || "-")}</span>
      </div>

      <div class="space-y-2 text-xs font-mono">
        <div class="bg-canvas border border-stroke rounded-xl p-3 space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-slate-400">Sesi & Heartbeat</span>
            <strong class="text-white">${escapeHtmlAttr(scalpState.session_label || "CLOSED")} (${escapeHtmlAttr(scalpState.updated_wib || "-")})</strong>
          </div>
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-slate-400">Komposisi Sinyal</span>
            <span class="text-slate-200">Hot: <strong class="text-[#00D67E]">${hotCount}</strong> • Ready: <strong class="text-white">${readyCount}</strong> • Watch: <strong class="text-amber-300">${watchCount}</strong></span>
          </div>
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-slate-400">Di Atas VWAP</span>
            <strong class="text-[#00D67E]">${aboveVwapCount} / ${scalpList.length} emiten</strong>
          </div>
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-slate-400">Kandidat +50%</span>
            <strong class="text-white">${invList.length} emiten (${escapeHtmlAttr(invList.map(x => x.ticker).join(", ") || "-")})</strong>
          </div>
          ${telScalp.scanned_total ? `
            <div class="flex items-center justify-between text-[11px]">
              <span class="text-slate-400">Corong Scan</span>
              <strong class="text-white">${Number(telScalp.scanned_total)} dipindai → ${scalpList.length} lolos</strong>
            </div>` : ""}
        </div>

        <div class="bg-canvas border border-stroke rounded-xl p-3 space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-slate-400">Berita Bergambar</span>
            <strong class="text-white">${newsWithImg} dari ${newsList.length} artikel</strong>
          </div>
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-slate-400">Sync Berita</span>
            <strong class="text-white">${escapeHtmlAttr(newsSyncStr)}</strong>
          </div>
          <div class="text-[11px] pt-1 border-t border-stroke">
            <span class="text-slate-400 block">Sumber Aktif:</span>
            <span class="text-slate-200 font-sans text-xs">${escapeHtmlAttr(sumberAktif)}</span>
          </div>
        </div>
      </div>`;
  }

  const levelFilter = document.getElementById("filter-admin-error-level")?.value || "ALL";
  const filteredErrors = allErrors.filter(e => levelFilter === "ALL" || e.level === levelFilter);

  setElText("admin-error-total-pill", `${filteredErrors.length} catatan`);

  const errContainer = document.getElementById("admin-error-list");
  if (!errContainer) return;

  if (filteredErrors.length === 0) {
    errContainer.innerHTML = `
      <div class="bg-canvas border border-stroke rounded-2xl p-6 text-center space-y-1">
        <p class="text-xs font-bold text-[#00D67E]">✓ Tidak Ada Error Sistem Tercatat</p>
        <p class="text-[11px] text-slate-400">Seluruh modul berjalan normal.</p>
      </div>`;
    return;
  }

  errContainer.innerHTML = filteredErrors.map(err => {
    const isErr = err.level === "ERROR";
    const badgeLevel = isErr
      ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
      : "bg-amber-500/15 text-amber-300 border-amber-500/40";
    return `
      <div class="bg-canvas border ${isErr ? 'border-rose-500/40' : 'border-amber-500/35'} rounded-2xl p-3.5 space-y-1.5">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${badgeLevel}">${escapeHtmlAttr(err.level)}</span>
            <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono font-bold text-slate-200">${escapeHtmlAttr(err.modul)}</span>
          </div>
          <span class="text-[10px] font-mono text-slate-400">${escapeHtmlAttr(err.waktu_wib || "-")}</span>
        </div>
        <p class="text-xs font-bold text-white">${escapeHtmlAttr(err.pesan)}</p>
        ${err.detail ? `<p class="text-[11px] font-mono text-slate-400 bg-surface border border-stroke rounded-xl px-2.5 py-1.5 break-all">${escapeHtmlAttr(err.detail)}</p>` : ""}
      </div>`;
  }).join("");
}

/* ----------------- RENDER: BERITA & MAKRO ----------------- */

function buatBannerFallbackBerita(isShock, isPos, sumberText, hiddenAwal = false) {
  const accentColor = isShock ? "text-rose-400" : isPos ? "text-[#00D67E]" : "text-slate-300";
  const labelKategori = isShock ? "MARKET RISK ALERT" : isPos ? "BULLISH CATALYST" : "MARKET BRIEF";
  const iconSvg = isShock
    ? `<svg class="w-7 h-7 text-rose-400/80" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M13 17h8m0 0V9m0 8l-8-8-4 4-6-6"/></svg>`
    : isPos
    ? `<svg class="w-7 h-7 text-[#00D67E]/80" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"/></svg>`
    : `<svg class="w-7 h-7 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9M7 16h6M7 8h6v4H7V8z"/></svg>`;

  return `
    <div class="${hiddenAwal ? 'hidden ' : ''}w-full h-full bg-canvas flex flex-col items-center justify-center p-4 text-center relative">
      <div class="p-2.5 rounded-xl bg-surface border border-stroke mb-2">
        ${iconSvg}
      </div>
      <span class="text-[10px] font-mono font-bold tracking-widest uppercase ${accentColor}">${labelKategori}</span>
      <span class="text-[11px] font-medium text-slate-400 mt-0.5">${escapeHtmlAttr(sumberText)}</span>
    </div>`;
}

function perbaruiTampilanBeritaDanMakro() {
  const strip = document.getElementById("macro-strip");
  const quotes = newsState.macro_quotes || [];
  if (strip) {
    strip.innerHTML = quotes.map(q => {
      const pct = Number(q.change_pct || 0);
      const up = pct >= 0;
      return `
        <div class="shrink-0 bg-surface border border-stroke rounded-xl px-3.5 py-2 flex items-center justify-between gap-2.5">
          <span class="text-[11px] font-bold text-slate-300 uppercase">${escapeHtmlAttr(q.name)}</span>
          <div class="flex items-center gap-1.5 font-mono">
            <span class="text-xs font-bold text-white">${formatMacroPrice(q.name, q.price)}</span>
            <span class="text-[11px] font-bold ${up ? 'text-[#00D67E]' : 'text-rose-400'}">(${up ? '+' : ''}${pct.toFixed(2)}%)</span>
          </div>
        </div>`;
    }).join("");
  }

  const score = newsState.risk_score || 3;
  const badgeRisk = document.getElementById("badge-risk");
  if (badgeRisk) {
    badgeRisk.textContent = `Risk ${score}/10`;
    badgeRisk.className = score >= 8
      ? "ml-1 px-1.5 py-0.2 rounded-full bg-rose-500/20 text-[10px] font-mono text-rose-400 border border-rose-500/40"
      : "ml-1 px-1.5 py-0.2 rounded-full bg-elevated text-[10px] font-mono text-slate-300 border border-stroke";
  }

  const bellDot = document.getElementById("header-bell-dot");
  if (bellDot) {
    bellDot.className = score >= 7 || newsState.shock_halt
      ? "absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-rose-500 animate-ping"
      : "absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[#00D67E]";
  }

  const regimeBadge = document.getElementById("news-regime-badge");
  if (regimeBadge) {
    regimeBadge.textContent = `${newsState.regime || "NORMAL"} • RISK ${score}/10`;
    regimeBadge.className = newsState.shock_halt
      ? "px-3 py-1 rounded-full text-[11px] font-mono font-bold bg-rose-500/15 text-rose-400 border border-rose-500/40"
      : "px-3 py-1 rounded-full text-[11px] font-mono font-bold bg-[#0D2B20] text-[#00D67E] border border-[#1B4B39]";
  }

  const serverBerita = Array.isArray(newsState.berita_valid) ? newsState.berita_valid : [];
  const mergedBerita = [...serverBerita];
  const existingTitles = new Set(serverBerita.map(b => String(b.judul || "").toLowerCase().slice(0, 50)));

  for (const liveArt of clientFetchedNews) {
    const key = String(liveArt.judul || "").toLowerCase().slice(0, 50);
    if (!existingTitles.has(key)) {
      existingTitles.add(key);
      mergedBerita.push(liveArt);
    }
  }

  const headlineUtama = (newsState.headline_utama && newsState.headline_utama !== "Menunggu pembaruan data makro...")
    ? newsState.headline_utama
    : (mergedBerita[0]?.judul || "Menunggu pembaruan data makro...");

  const ringkasanMakro = (newsState.ringkasan_makro && newsState.ringkasan_makro !== "-")
    ? newsState.ringkasan_makro
    : (mergedBerita[0]?.ringkasan || "-");

  setElText("news-headline-utama", headlineUtama);
  setElText("news-ringkasan-makro", ringkasanMakro);
  setElText("sidebar-macro-headline", headlineUtama);

  const sideBadge = document.getElementById("sidebar-risk-badge");
  if (sideBadge) {
    sideBadge.textContent = `RISK ${score}/10`;
    sideBadge.className = score >= 8
      ? "text-[10px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/40"
      : "text-[10px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-elevated text-[#00D67E] border border-stroke";
  }

  const banner = document.getElementById("macro-guard-banner");
  if (banner) {
    if (newsState.shock_halt || appState.shock_halt) {
      banner.classList.remove("hidden");
      banner.className = "bg-rose-950/35 border border-rose-500/50 rounded-2xl p-4 sm:p-5 space-y-1.5 animate-card";
      banner.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-mono font-extrabold text-rose-400 uppercase tracking-wider">⚠ MACRO RISK GUARD — SINYAL DITAHAN</span>
          <span class="text-[11px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300">RISK ${score}/10</span>
        </div>
        <p class="text-sm font-bold text-white">${escapeHtmlAttr(headlineUtama || appState.shock_headline)}</p>
        <p class="text-xs text-slate-300 leading-relaxed">${escapeHtmlAttr(ringkasanMakro || appState.shock_reason)}</p>
      `;
    } else if (newsState.regime === "BULLISH_CATALYST") {
      banner.classList.remove("hidden");
      banner.className = "bg-surface border border-[#1B4B39] rounded-2xl p-4 space-y-1 animate-card";
      banner.innerHTML = `
        <span class="text-[11px] font-mono font-bold text-[#00D67E] uppercase">KATALIS MAKRO POSITIF</span>
        <p class="text-xs font-semibold text-white">${escapeHtmlAttr(headlineUtama)}</p>
      `;
    } else {
      banner.classList.add("hidden");
    }
  }

  const newsContainer = document.getElementById("container-berita");
  if (!newsContainer) return;

  if (mergedBerita.length === 0) {
    newsContainer.innerHTML = `<div class="md:col-span-2 bg-surface border border-stroke rounded-2xl p-8 text-center text-xs text-slate-400">Memuat kurasi berita pasar modal terkini...</div>`;
    return;
  }

  newsContainer.innerHTML = mergedBerita.map(b => {
    const isShock = b.dampak === "GUNCANGAN";
    const isPos = b.dampak === "POSITIF";
    const tagStyle = isShock
      ? "bg-canvas/90 text-rose-400 border-rose-500/40"
      : isPos
      ? "bg-canvas/90 text-[#00D67E] border-[#00D67E]/40"
      : "bg-canvas/90 text-slate-300 border-stroke";

    const sumberText = b.sumber || "Media Finansial";
    const imgUrl = String(b.gambar || b.image || "").trim().replace(/^http:\/\//i, "https://");
    const hasImg = imgUrl.startsWith("https://");

    const mediaHeaderHtml = hasImg
      ? `<img src="${escapeHtmlAttr(imgUrl)}"
              alt="${escapeHtmlAttr(b.judul)}"
              loading="lazy"
              referrerpolicy="no-referrer"
              onerror="this.style.display='none';if(this.nextElementSibling){this.nextElementSibling.classList.remove('hidden');}"
              class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105" />
         ${buatBannerFallbackBerita(isShock, isPos, sumberText, true)}`
      : buatBannerFallbackBerita(isShock, isPos, sumberText, false);

    return `
      <article class="group bg-surface border border-stroke rounded-2xl overflow-hidden flex flex-col justify-between">
        <div>
          <div class="relative h-44 w-full bg-canvas border-b border-stroke overflow-hidden">
            ${mediaHeaderHtml}
            <div class="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-canvas/90 via-canvas/35 to-transparent"></div>
            <span class="absolute top-3 right-3 px-2.5 py-0.5 text-[10px] font-mono font-bold rounded-full border backdrop-blur-sm ${tagStyle}">
              ${escapeHtmlAttr(b.dampak || "NETRAL")}
            </span>
            <span class="absolute bottom-2.5 left-3.5 px-2.5 py-0.5 rounded-full bg-canvas/85 border border-stroke text-[10px] font-mono font-semibold text-slate-200">
              ${escapeHtmlAttr(sumberText)}
            </span>
          </div>

          <div class="p-4 sm:p-5 space-y-2">
            <h3 class="text-sm font-bold text-white leading-snug">${escapeHtmlAttr(b.judul)}</h3>
            <p class="text-xs text-slate-300 leading-relaxed">${escapeHtmlAttr(b.ringkasan)}</p>
          </div>
        </div>

        <div class="px-4 sm:px-5 pb-4 pt-2.5 border-t border-stroke flex items-center justify-between gap-2">
          <span class="text-[10px] font-mono text-slate-400 truncate">${escapeHtmlAttr(b.waktu || "Terkini")}</span>
          <a href="${escapeHtmlAttr(b.link)}" target="_blank" rel="noopener" class="text-[11px] font-mono font-semibold text-[#00D67E] hover:underline shrink-0">Baca Sumber ↗</a>
        </div>
      </article>`;
  }).join("");
}

/* ----------------- RENDER: HISTORY ----------------- */

function normalizeHistoryItems() {
  const items = [];
  const seenKeys = new Set();

  const pushNormalized = (raw, fallbackDate = "-", fallbackType = "BPJS") => {
    if (!raw || !raw.ticker) return;
    const tanggalCall = raw.tanggal_call || raw.tanggal_bursa || raw.tanggal || fallbackDate || "-";
    const jamCall = raw.jam_call || (fallbackType === "BPJS" ? "08:00 WIB" : "-");
    const entry = Number(raw.harga_entry || raw.harga_close || raw.harga_sekarang || raw.entry || 0);
    const maxBeli = Number(raw.max_beli_pagi || raw.area_beli_max || raw.area_akumulasi_max || entry);
    const cal = kalibrasiLevelTpsl(
      maxBeli || entry,
      raw.target_tp || raw.target_tp1 || raw.target_tp_50 || raw.tp,
      raw.cut_loss || raw.batas_invalidasi_sl || raw.sl,
      fallbackType
    );
    const tp = cal.tp;
    const sl = cal.sl;
    const exitPrice = Number(raw.harga_exit || raw.exit_price || raw.close_aktual || 0);
    const rawStatus = String(raw.hasil || raw.status_hasil || raw.status_exit || raw.status_live_tpsl || raw.status || "").toUpperCase();

    let statusKategori = "ACTIVE";
    let statusLabel = "CALL AKTIF";

    if (rawStatus.includes("TP") || rawStatus.includes("PROFIT") || rawStatus.includes("WIN") || (exitPrice > 0 && tp > 0 && exitPrice >= tp)) {
      statusKategori = "TP";
      statusLabel = "KENA TP ✓";
    } else if (rawStatus.includes("SL") || rawStatus.includes("CUT") || rawStatus.includes("LOSS") || (exitPrice > 0 && sl > 0 && exitPrice <= sl)) {
      statusKategori = "SL";
      statusLabel = "KENA SL ✕";
    } else if (rawStatus.includes("EXIT") || rawStatus.includes("SELESAI") || rawStatus.includes("CLOSE") || rawStatus.includes("EXPIRED")) {
      statusKategori = "TP";
      statusLabel = rawStatus;
    }

    const key = `${tanggalCall}_${String(raw.ticker).toUpperCase()}_${fallbackType}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    items.push({
      ticker: String(raw.ticker).toUpperCase(),
      strategi: raw.strategi || fallbackType,
      sinyal: raw.sinyal || raw.status_scalp || "CALL",
      tanggal_call: tanggalCall,
      jam_call: jamCall,
      entry: cal.entry || entry,
      max_beli: cal.entry,
      tp,
      sl,
      exit_price: exitPrice,
      status_kategori: statusKategori,
      status_label: statusLabel,
      alasan: raw.alasan || raw.catatan || raw.katalis_korporasi || "-"
    });
  };

  if (Array.isArray(appState.daftar_sinyal) && appState.daftar_sinyal.length > 0) {
    const jamBpjs = formatWaktuWIB(appState.updated_at);
    appState.daftar_sinyal.forEach(s => {
      const sigUpper = String(s?.sinyal || "").toUpperCase();
      if (!s?.hasil && (sigUpper === "WATCHLIST PAGI" || sigUpper === "BATAL ORDERBOOK" || sigUpper === "LEWATI GAP")) {
        return;
      }
      const merged = getMergedLiveSignal(s, "BPJS");
      const liveHit = merged.status_live_tpsl === "HIT TP" ? "KENA TP" : merged.status_live_tpsl === "HIT SL" ? "KENA SL" : "";
      const payload = {
        ...merged,
        strategi: "BPJS",
        tanggal_call: merged.tanggal_call || appState.tanggal_bursa,
        jam_call: merged.jam_call || jamBpjs,
        hasil: merged.hasil || liveHit,
        harga_exit: merged.harga_exit || (liveHit ? merged.harga_live : 0)
      };
      if (liveHit) sinkronkanHitKeFirebaseHistory(payload);
      pushNormalized(payload, appState.tanggal_bursa, "BPJS");
    });
  }

  if (Array.isArray(scalpState.daftar_scalping) && scalpState.daftar_scalping.length > 0) {
    const tglScalp = scalpState.tanggal && scalpState.tanggal !== "-" ? scalpState.tanggal : getWIBDateStr();
    const jamScalp = scalpState.updated_wib && scalpState.updated_wib !== "-" ? scalpState.updated_wib : formatWaktuWIB(new Date().toISOString());
    scalpState.daftar_scalping.forEach(s => {
      const merged = getMergedLiveSignal(s, "SCALPING");
      const liveHit = merged.status_live_tpsl === "HIT TP" ? "KENA TP" : merged.status_live_tpsl === "HIT SL" ? "KENA SL" : "";
      if (liveHit || merged.hasil) {
        const payload = {
          ...merged,
          strategi: "SCALPING",
          sinyal: merged.status_scalp || "SCALP",
          tanggal_call: merged.tanggal_call || tglScalp,
          jam_call: merged.jam_call || jamScalp,
          harga_entry: merged.area_beli_max || merged.harga_sekarang,
          max_beli_pagi: merged.area_beli_max,
          target_tp: merged.target_tp1 || merged.target_tp,
          cut_loss: merged.cut_loss,
          hasil: merged.hasil || liveHit,
          harga_exit: merged.harga_exit || merged.harga_sekarang,
          alasan: merged.catatan || "-"
        };
        if (liveHit) sinkronkanHitKeFirebaseHistory(payload);
        pushNormalized(payload, tglScalp, "SCALPING");
      }
    });
  }

  if (Array.isArray(investmentState.daftar_investment) && investmentState.daftar_investment.length > 0) {
    const tglInv = investmentState.tanggal_bursa && investmentState.tanggal_bursa !== "-" ? investmentState.tanggal_bursa : getWIBDateStr();
    investmentState.daftar_investment.forEach(s => {
      const merged = getMergedLiveSignal(s, "INVESTMENT");
      const liveHit = merged.status_live_tpsl === "HIT TP" ? "KENA TP" : merged.status_live_tpsl === "HIT SL" ? "KENA SL" : "";
      if (liveHit || merged.hasil) {
        const payload = {
          ...merged,
          strategi: "INVESTMENT",
          sinyal: merged.status_kelayakan || "INVEST",
          tanggal_call: merged.tanggal_call || tglInv,
          jam_call: merged.jam_call || formatWaktuWIB(investmentState.updated_at),
          harga_entry: merged.area_akumulasi_max || merged.harga_close,
          target_tp: merged.target_tp_50,
          cut_loss: merged.batas_invalidasi_sl,
          hasil: merged.hasil || liveHit,
          harga_exit: merged.harga_exit || merged.harga_live,
          alasan: merged.katalis_korporasi || "-"
        };
        if (liveHit) sinkronkanHitKeFirebaseHistory(payload);
        pushNormalized(payload, tglInv, "INVESTMENT");
      }
    });
  }

  if (historyRawData) {
    if (Array.isArray(historyRawData)) {
      historyRawData.forEach(entry => {
        if (Array.isArray(entry?.daftar_sinyal)) {
          entry.daftar_sinyal.forEach(s => pushNormalized(s, entry.tanggal_bursa || entry.tanggal, "BPJS"));
        } else {
          pushNormalized(entry, entry?.tanggal_bursa || entry?.tanggal, entry?.strategi || "BPJS");
        }
      });
    } else if (typeof historyRawData === "object") {
      Object.entries(historyRawData).forEach(([k, val]) => {
        if (val && Array.isArray(val.daftar_sinyal)) {
          val.daftar_sinyal.forEach(s => pushNormalized(s, val.tanggal_bursa || val.tanggal || k, "BPJS"));
        } else if (val && Array.isArray(val.daftar_scalping)) {
          val.daftar_scalping.forEach(s => pushNormalized(s, val.tanggal || k, "SCALPING"));
        } else if (val && typeof val === "object") {
          pushNormalized(val, val.tanggal_bursa || val.tanggal || k, val.strategi || "BPJS");
        }
      });
    }
  }

  return items.sort((a, b) => String(b.tanggal_call).localeCompare(String(a.tanggal_call)));
}

function renderHistory() {
  const container = document.getElementById("container-history");
  if (!container) return;

  const allItems = normalizeHistoryItems();
  const totalCount = allItems.length;
  const tpCount = allItems.filter(x => x.status_kategori === "TP").length;
  const slCount = allItems.filter(x => x.status_kategori === "SL").length;

  setElText("badge-history", String(totalCount));
  setElText("hist-total", String(totalCount));
  setElText("hist-tp", String(tpCount));
  setElText("hist-sl", String(slCount));

  const query = (document.getElementById("search-history")?.value || "").trim().toUpperCase();
  const statusFilter = document.getElementById("filter-history-status")?.value || "ALL";

  const filtered = allItems.filter(item => {
    const matchQuery = !query || item.ticker.toUpperCase().includes(query) || String(item.tanggal_call).toUpperCase().includes(query);
    const matchStatus = statusFilter === "ALL" || item.status_kategori === statusFilter;
    return matchQuery && matchStatus;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="md:col-span-2 bg-surface border border-stroke rounded-2xl p-10 text-center space-y-2">
        <p class="text-sm font-bold text-slate-200">Belum Ada Riwayat Call Signal</p>
        <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
          Riwayat call beserta status TP / SL akan tampil di sini.
        </p>
      </div>`;
    return;
  }

  container.innerHTML = filtered.map(item => {
    const isTp = item.status_kategori === "TP";
    const isSl = item.status_kategori === "SL";
    const badgeClass = isTp
      ? "bg-[#0D2B20] text-[#00D67E] border-[#1B4B39]"
      : isSl
      ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
      : "bg-elevated text-slate-300 border-stroke";

    return `
      <article class="bg-surface border border-stroke rounded-2xl p-4 sm:p-5 space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-3">
            <div class="h-9 w-9 shrink-0 rounded-xl bg-white text-[#080D0B] font-mono font-extrabold text-[11px] flex items-center justify-center">
              ${escapeHtmlAttr(item.ticker)}
            </div>
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <h3 class="text-base font-extrabold font-mono text-white">${escapeHtmlAttr(item.ticker)}</h3>
                <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono text-slate-300">${escapeHtmlAttr(item.strategi)}</span>
              </div>
              <p class="text-[11px] font-mono text-slate-400 mt-0.5">
                Call: <strong class="text-white">${escapeHtmlAttr(item.tanggal_call)}</strong> • ${escapeHtmlAttr(item.jam_call)}
              </p>
            </div>
          </div>
          <span class="px-2.5 py-1 text-[10px] font-mono font-bold rounded-full border shrink-0 ${badgeClass}">
            ${escapeHtmlAttr(item.status_label)}
          </span>
        </div>

        <div class="grid grid-cols-3 gap-2 text-xs font-mono">
          <div class="bg-canvas border border-stroke rounded-xl p-2.5">
            <span class="text-[10px] text-slate-400 block">Entry</span>
            <strong class="text-white text-xs block mt-0.5">${formatIdr(item.entry)}</strong>
          </div>
          <div class="bg-[#0D2B20] border border-[#184E3A] rounded-xl p-2.5">
            <span class="text-[10px] text-slate-300 block">Target TP</span>
            <strong class="text-[#00E58B] text-xs block mt-0.5">${formatIdr(item.tp)}</strong>
          </div>
          <div class="bg-[#2B1218] border border-[#4C1D28] rounded-xl p-2.5">
            <span class="text-[10px] text-slate-300 block">Cut Loss SL</span>
            <strong class="text-rose-400 text-xs block mt-0.5">${formatIdr(item.sl)}</strong>
          </div>
        </div>

        ${item.exit_price > 0 ? `
          <div class="bg-canvas border border-stroke rounded-xl px-3 py-2 flex items-center justify-between text-xs font-mono">
            <span class="text-slate-400">Harga Aktual:</span>
            <strong class="${isTp ? 'text-[#00D67E]' : isSl ? 'text-rose-400' : 'text-white'}">${formatIdr(item.exit_price)}</strong>
          </div>
        ` : ""}

        <p class="text-xs text-slate-300 leading-relaxed bg-canvas px-3 py-2.5 rounded-xl border border-stroke">
          ${escapeHtmlAttr(item.alasan)}
        </p>
      </article>`;
  }).join("");
}

/* ----------------- NAVIGATION & MODAL ----------------- */

function gantiMenu(tab) {
  if (tab === "admin" && !isAdminUser) return;
  ["sinyal", "scalping", "investment", "history", "berita", "funnel", "admin"].forEach(t => {
    const viewEl = document.getElementById(`view-${t}`);
    if (!viewEl) return;
    viewEl.classList.toggle("hidden", t !== tab);

    const btn = document.getElementById(`nav-${t}`);
    if (!btn) return;
    if (t === "admin" && !isAdminUser) {
      btn.classList.add("hidden");
      return;
    }
    const extraFlex = (t === "scalping" || t === "investment" || t === "admin") ? " inline-flex items-center gap-1.5" : "";
    btn.className = t === tab
      ? `nav-tab border-b-2 border-[#00D67E] text-[#00D67E] text-xs font-bold px-3.5 py-2.5 whitespace-nowrap${extraFlex}`
      : `nav-tab border-b-2 border-transparent text-slate-400 hover:text-slate-200 text-xs font-semibold px-3.5 py-2.5 whitespace-nowrap${extraFlex}`;

    const bnav = document.getElementById(`bnav-${t}`);
    if (bnav) {
      const oldIndicator = bnav.querySelector(".bnav-indicator");
      if (oldIndicator) oldIndicator.remove();
      if (t === tab) {
        bnav.className = "bnav-item relative flex flex-col items-center gap-0.5 px-2.5 py-2 text-[#00D67E]";
        const ind = document.createElement("span");
        ind.className = "bnav-indicator absolute top-0 inset-x-2 h-0.5 bg-[#00D67E] rounded-full";
        bnav.prepend(ind);
      } else {
        bnav.className = "bnav-item relative flex flex-col items-center gap-0.5 px-2.5 py-2 text-slate-400";
      }
    }
  });
  if (tab === "sinyal") {
    if (typeof renderKartu === "function") renderKartu(true);
    sinkronkanLiveMarketClient(true);
  }
  if (tab === "scalping") {
    if (typeof renderScalping === "function") renderScalping(true);
    sinkronkanLiveMarketClient(true);
  }
  if (tab === "investment") {
    if (typeof renderInvestment === "function") renderInvestment(true);
    sinkronkanLiveMarketClient(true);
  }
  if (tab === "history") renderHistory();
  if (tab === "berita") {
    perbaruiTampilanBeritaDanMakro();
    sinkronkanBeritaLiveClient(true);
  }
  if (tab === "admin" && isAdminUser) renderAdminMonitor();
}

function bukaModalSettings() {
  if (!isAdminUser) return;
  document.getElementById("modal-settings")?.classList.remove("hidden");
}

function tutupModalSettings() {
  document.getElementById("modal-settings")?.classList.add("hidden");
}

function toggleDetailEmiten(ticker, scope = "") {
  const key = scope ? `${scope}_${ticker}` : ticker;
  if (expandedCards.has(key)) {
    expandedCards.delete(key);
  } else {
    expandedCards.add(key);
  }
  if (scope && expandedCards.has(ticker)) {
    expandedCards.delete(ticker);
  }
  if (typeof renderKartu === "function") renderKartu(true);
  if (typeof renderScalping === "function") renderScalping(true);
  if (typeof renderInvestment === "function") renderInvestment(true);
}

/* ----------------- BOOTSTRAP APP ----------------- */

window.addEventListener("DOMContentLoaded", () => {
  ["touchstart", "pointerdown"].forEach(evt => {
    document.addEventListener(evt, () => {
      lastTouchInteractionMs = Date.now();
    }, { passive: true });
  });

  window.addEventListener("error", (e) => {
    if (e && e.message && !String(e.message).includes("Script error")) {
      catatClientError("RUNTIME", e.message, `${e.filename || ""}:${e.lineno || 0}`);
    }
  });

  window.addEventListener("unhandledrejection", (e) => {
    const reason = e?.reason?.message || String(e?.reason || "");
    if (reason && !reason.includes("auth/popup-closed-by-user")) {
      catatClientError("PROMISE", "Unhandled Promise Rejection", reason);
    }
  });

  updateClockWIB();
  setInterval(() => {
    updateClockWIB();
    if (currentUser && listenersStarted) {
      sinkronkanLiveMarketClient(false);
      sinkronkanBeritaLiveClient(false);
    }
  }, 5000);
  initPWAManager();
  initFirebaseApp();
});
