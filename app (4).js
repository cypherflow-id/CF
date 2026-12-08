/* ============================================================================
   CypherFlow — STAR GROUP | Core Application Engine (app.js)
   - Autentikasi Firebase Email/Password berbasis Nomor HP + Email + Nama
   - Sinkronisasi Realtime Database (Morning Flow, Intraday, Catalyst, Log, Makro)
   - Persistent Timestamped Live Price Cache (Anti-Stale Refresh & Vault Sync)
   - Parallel Multi-Source Live Quote Engine (Makro + Emiten *.JK Real-Time)
   - Legacy & Cross-Module Compatibility Layer (bpjs.js, scalping.js, investment.js)
   - Market Shock Guard: Deteksi block_signals / shock_halt / shock_level EXTREME
   - Admin Studio: Manajemen Pengguna & Kotak Masuk Kritik/Saran
   - Grafik Interaktif Lightweight Charts & PWA Installer
   ============================================================================ */

const ADMIN_EMAIL = "bintangariwibowo45@gmail.com";
const ADMIN_WA_NUMBER = "6289531789261";
const LOCK_KEY_BPJS = "cypherflow_lock_bpjs_v1";
const LOCK_KEY_SCALP = "cypherflow_lock_scalp_v1";
const SCALP_VAULT_KEY = "cypherflow_locked_intraday_v1";
const INV_VAULT_KEY = "cypherflow_locked_investment_v1";
const MACRO_CACHE_KEY = "cypherflow_macro_quotes_cache_v2";
const CLIENT_LIVE_CACHE_KEY = "cypherflow_client_live_cache_v2";
const LIVE_CACHE_MAX_AGE_MS = 18 * 60 * 60 * 1000;

/* ============================================================================
   0. LEGACY & CROSS-MODULE COMPATIBILITY LAYER (scalping.js / bpjs.js / investment.js)
   Menggunakan `var` top-level + `window.*` agar referensi global langsung
   maupun properti window tidak pernah melempar ReferenceError.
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

function resolveItemTimestampMs(item, fallbackTs = 0) {
  if (!item || typeof item !== "object") return fallbackTs;
  const numTs = Number(item.live_updated_ts || item.ts || 0);
  if (numTs > 1e11) return numTs;
  if (numTs > 1e9) return numTs * 1000;
  const iso = item.live_price_updated_at || item.updated_at || item.last_update;
  if (iso && iso !== "-") {
    const parsed = Date.parse(String(iso));
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallbackTs;
}

function loadClientLiveCache() {
  try {
    const raw = localStorage.getItem(CLIENT_LIVE_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    const now = Date.now();
    const todayWib = getTodayWibDateStr();
    Object.keys(parsed).forEach((tk) => {
      const entry = parsed[tk];
      if (!entry || typeof entry !== "object") return;
      const ts = Number(entry.ts || 0);
      if (ts > 0 && now - ts > LIVE_CACHE_MAX_AGE_MS) return;
      if (entry.date_wib && entry.date_wib !== todayWib && isMarketOpenWIB()) return;
      if (Number(entry.price || entry.harga_live || 0) > 1) {
        clientLiveCache[tk] = entry;
      }
    });
  } catch (_) {}
}

function saveClientLiveCache() {
  try {
    const now = Date.now();
    const clean = {};
    Object.keys(clientLiveCache).forEach((tk) => {
      const entry = clientLiveCache[tk];
      if (!entry || Number(entry.price || entry.harga_live || 0) <= 1) return;
      if (entry.ts && now - Number(entry.ts) > LIVE_CACHE_MAX_AGE_MS) return;
      clean[tk] = {
        ticker: tk,
        price: Number(entry.price || entry.harga_live),
        harga_live: Number(entry.harga_live || entry.price),
        prev_close: Number(entry.prev_close || 0),
        harga_open: Number(entry.harga_open || 0),
        high_today: Number(entry.high_today || 0),
        low_today: Number(entry.low_today || 0),
        pct: Number(entry.pct ?? entry.persen_live ?? 0),
        persen_live: Number(entry.persen_live ?? entry.pct ?? 0),
        intraday_series: Array.isArray(entry.intraday_series) ? entry.intraday_series.slice(-45) : [],
        live_updated_wib: entry.live_updated_wib || "",
        updated_at: entry.updated_at || "",
        date_wib: entry.date_wib || getTodayWibDateStr(),
        ts: Number(entry.ts || now)
      };
    });
    localStorage.setItem(CLIENT_LIVE_CACHE_KEY, JSON.stringify(clean));
  } catch (_) {}
}

function updateClientLiveCacheFromList(list, sourceTs = 0) {
  if (!Array.isArray(list)) return;
  const nowIso = new Date().toISOString();
  const nowWib = getNowWibString();
  const todayWib = getTodayWibDateStr();
  let mutated = false;

  list.forEach((item) => {
    if (!item || !item.ticker) return;
    const tk = String(item.ticker).replace(/\.JK$/i, "").trim().toUpperCase();
    const px = Number(item.harga_live || item.harga_sekarang || item.harga || item.harga_close || 0);
    if (px <= 1) return;

    const existing = clientLiveCache[tk] || {};
    const existingTs = Number(existing.ts || 0);
    const incomingTs = resolveItemTimestampMs(item, sourceTs);

    // Lindungi data live terbaru di cache agar tidak tertimpa snapshot lama saat refresh
    if (Number(existing.price || 0) > 1 && existingTs > 0 && incomingTs > 0 && incomingTs < existingTs) {
      return;
    }

    const prevClose = Number(item.prev_close || item.harga_close || existing.prev_close || px || 0);
    let pct = Number(item.persen_live ?? item.persen_harian ?? item.persen_naik ?? 0);
    if (prevClose > 1 && px !== prevClose && pct === 0) {
      pct = Number((((px - prevClose) / prevClose) * 100).toFixed(2));
    }

    const effectiveTs = incomingTs > 0 ? incomingTs : existingTs || Date.now();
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
      live_updated_wib: item.live_updated_wib || existing.live_updated_wib || nowWib,
      updated_at: item.updated_at || nowIso,
      date_wib: todayWib,
      ts: effectiveTs
    });
    mutated = true;
  });

  if (mutated) {
    saveClientLiveCache();
  }
}

var mergeItemWithClientLiveCache = (window.mergeItemWithClientLiveCache =
  window.mergeItemWithClientLiveCache ||
  function (rawItem) {
    if (!rawItem || typeof rawItem !== "object") return rawItem;
    const tk = String(rawItem.ticker || rawItem.kode || rawItem.symbol || rawItem.emiten || "")
      .replace(/\.JK$/i, "")
      .trim()
      .toUpperCase();
    if (!tk) return rawItem;

    const cached = clientLiveCache[tk];
    if (!cached || Number(cached.price || cached.harga_live || 0) <= 1) return rawItem;

    const itemTs = resolveItemTimestampMs(rawItem, 0);
    const cacheTs = Number(cached.ts || 0);
    const itemPx = Number(rawItem.harga_live || rawItem.harga_sekarang || rawItem.harga || 0);

    // Pakai cache jika cache lebih baru atau harga item masih kosong
    if (itemPx > 1 && itemTs > 0 && cacheTs > 0 && cacheTs < itemTs) {
      return rawItem;
    }

    const livePx = Number(cached.harga_live || cached.price);
    const closePrev = Number(rawItem.prev_close || rawItem.harga_close || cached.prev_close || livePx);
    let pct = Number(cached.persen_live ?? cached.pct ?? rawItem.persen_live ?? 0);
    if (closePrev > 1 && livePx > 1 && livePx !== closePrev) {
      pct = Number((((livePx - closePrev) / closePrev) * 100).toFixed(2));
    }

    return Object.assign({}, rawItem, {
      harga_live: livePx,
      harga_sekarang: livePx,
      harga: livePx,
      price: livePx,
      harga_close: closePrev > 1 ? closePrev : rawItem.harga_close,
      prev_close: closePrev > 1 ? closePrev : rawItem.prev_close,
      harga_open: Number(cached.harga_open || rawItem.harga_open || 0),
      high_today: Math.max(livePx, Number(cached.high_today || 0), Number(rawItem.high_today || 0)),
      low_today: [livePx, Number(cached.low_today || 0), Number(rawItem.low_today || 0)]
        .filter((v) => v > 0)
        .reduce((a, b) => Math.min(a, b), livePx),
      persen_live: pct,
      persen_naik: pct,
      persen_harian: pct,
      live_updated_wib: cached.live_updated_wib || rawItem.live_updated_wib || "",
      live_updated_ts: cacheTs || itemTs,
      intraday_series:
        Array.isArray(cached.intraday_series) && cached.intraday_series.length > 0
          ? cached.intraday_series
          : rawItem.intraday_series || []
    });
  });

function persistLiveCacheIntoStorageVaults() {
  const todayWib = getTodayWibDateStr();
  // 1. Update LOCK_KEY_BPJS
  try {
    const rawBpjs = localStorage.getItem(LOCK_KEY_BPJS);
    if (rawBpjs) {
      const parsed = JSON.parse(rawBpjs);
      if (parsed && parsed.date === todayWib && parsed.payload && Array.isArray(parsed.payload.daftar_sinyal)) {
        parsed.payload.daftar_sinyal = parsed.payload.daftar_sinyal.map((it) => mergeItemWithClientLiveCache(it));
        localStorage.setItem(LOCK_KEY_BPJS, JSON.stringify(parsed));
      }
    }
  } catch (_) {}

  // 2. Update LOCK_KEY_SCALP
  try {
    const rawScalp = localStorage.getItem(LOCK_KEY_SCALP);
    if (rawScalp) {
      const parsed = JSON.parse(rawScalp);
      if (parsed && parsed.date === todayWib && parsed.payload && Array.isArray(parsed.payload.daftar_scalping)) {
        parsed.payload.daftar_scalping = parsed.payload.daftar_scalping.map((it) => mergeItemWithClientLiveCache(it));
        localStorage.setItem(LOCK_KEY_SCALP, JSON.stringify(parsed));
      }
    }
  } catch (_) {}

  // 3. Update SCALP_VAULT_KEY (map ticker -> item)
  try {
    const rawVaultSc = localStorage.getItem(SCALP_VAULT_KEY);
    if (rawVaultSc) {
      const mapSc = JSON.parse(rawVaultSc);
      if (mapSc && typeof mapSc === "object" && !Array.isArray(mapSc)) {
        let changed = false;
        Object.keys(mapSc).forEach((tk) => {
          if (mapSc[tk] && typeof mapSc[tk] === "object") {
            mapSc[tk] = mergeItemWithClientLiveCache(mapSc[tk]);
            changed = true;
          }
        });
        if (changed) localStorage.setItem(SCALP_VAULT_KEY, JSON.stringify(mapSc));
      }
    }
  } catch (_) {}

  // 4. Update INV_VAULT_KEY (map ticker -> item)
  try {
    const rawVaultInv = localStorage.getItem(INV_VAULT_KEY);
    if (rawVaultInv) {
      const mapInv = JSON.parse(rawVaultInv);
      if (mapInv && typeof mapInv === "object" && !Array.isArray(mapInv)) {
        let changed = false;
        Object.keys(mapInv).forEach((tk) => {
          if (mapInv[tk] && typeof mapInv[tk] === "object") {
            mapInv[tk] = mergeItemWithClientLiveCache(mapInv[tk]);
            changed = true;
          }
        });
        if (changed) localStorage.setItem(INV_VAULT_KEY, JSON.stringify(mapInv));
      }
    }
  } catch (_) {}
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
      return mins >= 8 * 60 + 50 && mins <= 16 * 60 + 5;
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
      <button type="button" onclick="bukaModalChartByKey('${escapeHtml(chartKey)}')" title="Klik untuk lihat peta level teknikal" class="group rounded-lg px-1.5 py-1 hover:bg-[#222732] transition">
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
  ihsg: { label: "IHSG (IDX)", price: 0, pct: 0, prefix: "", ts: 0 },
  usdidr: { label: "USD / IDR", price: 0, pct: 0, prefix: "Rp ", ts: 0 },
  gold: { label: "GOLD (XAU)", price: 0, pct: 0, prefix: "$", ts: 0 },
  oil: { label: "CRUDE OIL", price: 0, pct: 0, prefix: "$", ts: 0 },
  nikkei: { label: "NIKKEI 225", price: 0, pct: 0, prefix: "", ts: 0 }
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
    last_sync: "-"
  }
};

/* ----------------------------------------------------------------------------
   1. FORMATTER & SCHEMA NORMALIZATION HELPERS
   ---------------------------------------------------------------------------- */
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
  if (num > 0.001) return "pct-up";
  if (num < -0.001) return "pct-down";
  return "pct-flat";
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
    const directVals = Object.entries(payload)
      .filter(([, x]) => x && typeof x === "object" && (x.ticker || x.kode || x.symbol || x.emiten || x.harga_close || x.harga_live))
      .map(([key, x]) => ({
        ...x,
        ticker: String(x.ticker || x.kode || x.symbol || x.emiten || key || "").trim().toUpperCase()
      }));
    if (directVals.length > 0) return directVals;
  }
  return [];
}

function normalizeInvestmentItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const mergedRaw = mergeItemWithClientLiveCache(raw);
  const ticker = String(mergedRaw.ticker || mergedRaw.kode || mergedRaw.symbol || mergedRaw.emiten || "")
    .replace(/\.JK$/i, "")
    .trim()
    .toUpperCase();
  if (!ticker) return null;

  const hargaClose = Number(
    mergedRaw.harga_close ?? mergedRaw.close ?? mergedRaw.prev_close ?? mergedRaw.harga ?? mergedRaw.harga_live ?? mergedRaw.harga_sekarang ?? mergedRaw.entry ?? 0
  );
  const hargaLive = Number(
    mergedRaw.harga_live ?? mergedRaw.harga_sekarang ?? mergedRaw.last_price ?? mergedRaw.price ?? mergedRaw.harga ?? hargaClose ?? 0
  );
  const basePx = hargaLive > 0 ? hargaLive : hargaClose;

  const akumMin = Number(mergedRaw.area_akumulasi_min ?? mergedRaw.entry_min ?? mergedRaw.entry ?? Math.round(basePx * 0.98) ?? basePx);
  const akumMax = Number(mergedRaw.area_akumulasi_max ?? mergedRaw.entry_max ?? mergedRaw.area_beli_max ?? mergedRaw.entry ?? basePx);
  const tp25 = Number(mergedRaw.target_tp_25 ?? mergedRaw.target_tp1 ?? mergedRaw.target_tp ?? roundToIdxTick(basePx * 1.25, "ceil"));
  const tp50 = Number(mergedRaw.target_tp_50 ?? mergedRaw.target_tp2 ?? mergedRaw.target_tp ?? roundToIdxTick(basePx * 1.5, "ceil"));
  const slPx = Number(mergedRaw.batas_invalidasi_sl ?? mergedRaw.cut_loss ?? mergedRaw.sl ?? roundToIdxTick(basePx * 0.9, "floor"));

  let computedPct = Number(mergedRaw.persen_live ?? mergedRaw.persen_harian ?? mergedRaw.persen_naik ?? 0);
  if (hargaClose > 1 && basePx > 1 && basePx !== hargaClose) {
    computedPct = Number((((basePx - hargaClose) / hargaClose) * 100).toFixed(2));
  }

  const skor = Number(mergedRaw.skor_multibagger ?? mergedRaw.score_sinyal ?? mergedRaw.confidence ?? mergedRaw.skor ?? 78);
  const rawKelayakan = String(mergedRaw.status_kelayakan || mergedRaw.status || mergedRaw.sinyal || "").trim().toUpperCase();
  const statusKelayakan =
    rawKelayakan.includes("HIGH") || skor >= 82
      ? rawKelayakan || "HIGH CONVICTION"
      : rawKelayakan || "ACCUMULATE WATCH";

  const normalized = Object.assign({}, mergedRaw, {
    ticker,
    kode: ticker,
    nama_perusahaan: mergedRaw.nama_perusahaan || mergedRaw.name || mergedRaw.company || `Emiten Katalis BEI (${ticker})`,
    status_kelayakan: statusKelayakan,
    skor_multibagger: Math.round(skor),
    harga_close: hargaClose > 0 ? hargaClose : basePx,
    harga_live: basePx,
    persen_live: computedPct,
    area_akumulasi_min: akumMin,
    area_akumulasi_max: akumMax,
    target_tp_25: tp25,
    target_tp_50: tp50,
    batas_invalidasi_sl: slPx,
    pilar_utama: String(mergedRaw.pilar_utama || mergedRaw.pilar || "INSIDER_SMART_MONEY").toUpperCase(),
    label_pilar: mergedRaw.label_pilar || mergedRaw.pilar_label || "Akumulasi Smart Money & Katalis",
    katalis_korporasi: mergedRaw.katalis_korporasi || mergedRaw.alasan || mergedRaw.catatan || mergedRaw.narasi || "-",
    risiko_utama: mergedRaw.risiko_utama || mergedRaw.risiko || "Volatilitas pasar & realisasi katalis korporasi."
  });

  window.__cfSignalMetaByTicker[ticker] = Object.assign(
    {},
    window.__cfSignalMetaByTicker[ticker] || {},
    {
      ticker,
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
  const mergedRaw = mergeItemWithClientLiveCache(raw);
  const ticker = String(mergedRaw.ticker || mergedRaw.kode || mergedRaw.symbol || mergedRaw.emiten || "")
    .replace(/\.JK$/i, "")
    .trim()
    .toUpperCase();
  if (!ticker) return null;

  const hargaClose = Number(
    mergedRaw.harga_close ?? mergedRaw.close ?? mergedRaw.prev_close ?? mergedRaw.harga ?? mergedRaw.harga_live ?? mergedRaw.harga_sekarang ?? mergedRaw.entry ?? 0
  );
  const hargaLive = Number(
    mergedRaw.harga_live ?? mergedRaw.harga_sekarang ?? mergedRaw.last_price ?? mergedRaw.price ?? mergedRaw.harga ?? hargaClose ?? 0
  );
  const basePx = hargaLive > 0 ? hargaLive : hargaClose;

  const rawEntry = Number(mergedRaw.entry ?? mergedRaw.area_beli_max ?? mergedRaw.max_beli_pagi ?? mergedRaw.area_beli ?? basePx ?? 0);
  const rawTp1 = Number(mergedRaw.target_tp ?? mergedRaw.target_tp1 ?? mergedRaw.tp ?? mergedRaw.tp1 ?? mergedRaw.resistance ?? 0);
  const rawSl = Number(mergedRaw.cut_loss ?? mergedRaw.sl ?? mergedRaw.stop_loss ?? mergedRaw.support ?? 0);
  const { entry, tp: targetTp, sl: cutLoss } = kalibrasiLevelTpsl(rawEntry || basePx, rawTp1, rawSl, channel);
  const vwap = Number(mergedRaw.vwap ?? mergedRaw.avg_price ?? basePx ?? 0);

  let computedPct = Number(mergedRaw.persen_live ?? mergedRaw.persen_harian ?? mergedRaw.persen_naik ?? mergedRaw.change_pct ?? mergedRaw.pct ?? 0);
  if (hargaClose > 1 && basePx > 1 && basePx !== hargaClose) {
    computedPct = Number((((basePx - hargaClose) / hargaClose) * 100).toFixed(2));
  }

  const rawConfVal =
    mergedRaw.score_sinyal ?? mergedRaw.confidence ?? mergedRaw.confidence_score ?? mergedRaw.skor ?? mergedRaw.score ?? mergedRaw.probabilitas;
  let confidence = Number(rawConfVal);
  if (!Number.isFinite(confidence) || confidence <= 0) {
    confidence = 85;
  } else if (confidence > 0 && confidence <= 1) {
    confidence = Math.round(confidence * 100);
  } else {
    confidence = Math.round(confidence);
  }

  const rawStatus = String(mergedRaw.status_ready || mergedRaw.status || mergedRaw.sinyal || mergedRaw.signal || "")
    .trim()
    .toUpperCase();
  const readyAliases = [
    "READY",
    "VALID",
    "VALID BPJS",
    "MORNING FLOW",
    "HOT BREAKOUT",
    "SCALP READY",
    "TAPE SURGE",
    "INTRA READY",
    "BUY",
    "BELI",
    "SIAP",
    "ACTIVE",
    "STRONG BUY",
    "HIGH PROB",
    ""
  ];
  const normalizedStatusReady =
    readyAliases.includes(rawStatus) && confidence >= 80
      ? "READY"
      : rawStatus === "READY"
      ? "READY"
      : confidence >= 80
      ? "READY"
      : "WAIT";

  const rawHaka =
    mergedRaw.dominasi_top3 ??
    mergedRaw.persen_haka ??
    mergedRaw.beli_haka ??
    mergedRaw.haka_pct ??
    mergedRaw.dominasi_haka ??
    mergedRaw.haka_ratio ??
    mergedRaw.buy_dominance ??
    0;
  let hakaPct = Number(rawHaka) || 0;
  if (hakaPct > 0 && hakaPct <= 1) {
    hakaPct = Number((hakaPct * 100).toFixed(1));
  }

  let txMiliar = Number(mergedRaw.nilai_transaksi_miliar ?? mergedRaw.value_miliar ?? mergedRaw.turnover_b ?? 0);
  if (txMiliar <= 0 && Number(mergedRaw.nilai_transaksi || mergedRaw.value || 0) > 0) {
    const rawVal = Number(mergedRaw.nilai_transaksi || mergedRaw.value);
    txMiliar = rawVal > 1e6 ? rawVal / 1e9 : rawVal;
  }

  const rvol = Number(mergedRaw.lonjakan_volume ?? mergedRaw.rvol ?? mergedRaw.rel_vol ?? mergedRaw.vol_ratio ?? 1.5);
  const scalpStatus =
    String(mergedRaw.status_scalp || "").trim().toUpperCase() ||
    (confidence >= 88 ? "HOT BREAKOUT" : "SCALP READY");

  const normalized = Object.assign({}, mergedRaw, {
    ticker,
    kode: ticker,
    nama_perusahaan: mergedRaw.nama_perusahaan || mergedRaw.name || mergedRaw.company || `Emiten Likuid BEI (${ticker})`,
    status: normalizedStatusReady,
    status_ready: normalizedStatusReady,
    status_scalp: scalpStatus,
    sinyal:
      mergedRaw.sinyal ||
      (channel === "SCALPING" ? scalpStatus : "VALID BPJS"),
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
    max_beli_pagi: Number(mergedRaw.max_beli_pagi || entry),
    area_beli_max: Number(mergedRaw.area_beli_max || entry),
    target_tp: targetTp,
    target_tp1: Number(mergedRaw.target_tp1 || targetTp),
    target_tp2: Number(mergedRaw.target_tp2 || roundToIdxTick(targetTp * 1.02, "ceil")),
    cut_loss: cutLoss,
    vwap,
    above_vwap: mergedRaw.above_vwap !== undefined ? Boolean(mergedRaw.above_vwap) : basePx >= vwap,
    persen_live: computedPct,
    persen_naik: computedPct,
    persen_harian: computedPct,
    lonjakan_5m: Number(mergedRaw.lonjakan_5m ?? mergedRaw.chg_5m ?? (computedPct > 0 ? Number((computedPct * 0.35).toFixed(2)) : 0)),
    dominasi_top3: hakaPct,
    persen_haka: hakaPct,
    beli_haka: hakaPct,
    haka_pct: hakaPct,
    nilai_transaksi_miliar: txMiliar,
    lonjakan_volume: rvol,
    alasan:
      mergedRaw.alasan ||
      mergedRaw.narasi ||
      mergedRaw.catatan ||
      mergedRaw.reason ||
      `Aliran dana terukur dengan skor kuantitatif ${confidence}/100, likuiditas Rp ${txMiliar.toFixed(1)} M, dan posisi harga terkendali di atas area acuan.`,
    catatan:
      mergedRaw.catatan ||
      mergedRaw.alasan ||
      mergedRaw.narasi ||
      `Momentum intraday terkonfirmasi di atas VWAP (${formatRupiah(vwap)}) dengan RelVol ${rvol.toFixed(1)}x dan skor ${confidence}/100.`
  });

  window.__cfSignalMetaByTicker[ticker] = Object.assign(
    {},
    window.__cfSignalMetaByTicker[ticker] || {},
    normalized
  );
  return normalized;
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
  const isOk = type === "success" || type === "ok";
  const borderCls =
    type === "error"
      ? "border-rose-500/60 bg-rose-950/90 text-rose-100"
      : isOk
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

function syncMarketShockGuardUI() {
  const morningShock = getMarketShockState("MORNING");
  const intradayShock = getMarketShockState("INTRADAY");
  const anyShock = morningShock.blocked || intradayShock.blocked;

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

  const intradayBox = document.getElementById("intraday-shock-guard-box");
  const intradayTopPicks = document.getElementById("box-rekomendasi-scalp");
  const intradayListSec = document.getElementById("intraday-signals-section");
  const intradayPill = document.getElementById("intraday-mode-status-pill");
  const scalpSessionBadge = document.getElementById("scalp-session-badge");
  const navBadgeScalp = document.getElementById("badge-scalp");

  if (intradayShock.blocked) {
    try {
      localStorage.removeItem(LOCK_KEY_SCALP);
      localStorage.removeItem(SCALP_VAULT_KEY);
    } catch (_) {}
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
      const count = Array.isArray(scalpState.daftar_scalping) ? scalpState.daftar_scalping.length : 0;
      navBadgeScalp.textContent = count > 0 ? `${count} READY` : "READY • ≥80";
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
      subtitle.innerHTML = 'Buat akun baru menggunakan <strong class="text-[#D4AF6A]">Nama Lengkap</strong>, <strong class="text-[#D4AF6A]">Email</strong>, <strong class="text-[#D4AF6A]">Nomor HP</strong>, dan <strong class="text-[#D4AF6A]">Password</strong>.';
    }
    if (submitText) submitText.textContent = "Daftar & Masuk ke Aplikasi";
    if (switchHint) {
      switchHint.innerHTML = 'Sudah punya akun? <button type="button" onclick="setAuthTab(\'login\')" class="text-[#D4AF6A] font-bold hover:underline">Masuk di sini</button>';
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
      subtitle.innerHTML = 'Masuk menggunakan <strong class="text-[#D4AF6A]">Nomor HP</strong> (atau Email) dan <strong class="text-[#D4AF6A]">Password</strong> yang sudah terdaftar.';
    }
    if (submitText) submitText.textContent = "Masuk ke Aplikasi";
    if (switchHint) {
      switchHint.innerHTML = 'Belum punya akun? <button type="button" onclick="setAuthTab(\'daftar\')" class="text-[#D4AF6A] font-bold hover:underline">Daftar sekarang</button>';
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
      const hpSnap = await db.ref(`phone_lookup/${hpNorm}`).once("value");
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

      await db.ref(`users/${user.uid}`).set(profileData);
      await db.ref(`phone_lookup/${hpNorm}`).set({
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
      const lookupSnap = await db.ref(`phone_lookup/${hpNorm}`).once("value");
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

function scheduleAdaptiveLiveSync() {
  if (liveSyncTimer) clearTimeout(liveSyncTimer);
  const intervalMs = isMarketOpenWIB() ? 12000 : 30000;
  liveSyncTimer = setTimeout(async () => {
    await sinkronkanLiveMarketClient(false);
    scheduleAdaptiveLiveSync();
  }, intervalMs);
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
  await sinkronkanLiveMarketClient(true);
  scheduleAdaptiveLiveSync();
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
    "admin-only-modal-panel"
  ];
  adminElements.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("hidden", !isAdminUser);
  });
}

function logoutGoogle() {
  hentikanListenersFirebase();
  if (liveSyncTimer) {
    clearTimeout(liveSyncTimer);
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

function applyInvestmentPayload(val) {
  if (!val) return;
  const payloadTs = resolveItemTimestampMs(val, 0);
  if (Array.isArray(val)) {
    updateClientLiveCacheFromList(val, payloadTs);
    const normalized = val.map(normalizeInvestmentItem).filter(Boolean);
    if (normalized.length > 0) {
      invState.daftar_investment = normalized;
    }
  } else if (typeof val === "object") {
    const blocked = isObjectShockBlocked(val);
    invState.block_signals = blocked;
    invState.shock_halt = blocked;
    invState.tanggal_bursa =
      val.tanggal_bursa ||
      val.tanggal ||
      val.tanggal_data ||
      val.eod_date ||
      invState.tanggal_bursa ||
      "-";
    invState.updated_at = val.live_updated_wib || val.updated_at || val.last_update || val.updated_wib || invState.updated_at || "-";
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
    updateClientLiveCacheFromList(rawInvList, payloadTs);
    const normalized = rawInvList.map(normalizeInvestmentItem).filter(Boolean);
    if (normalized.length > 0) {
      invState.daftar_investment = normalized;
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
  persistLiveCacheIntoStorageVaults();
  perbaruiTampilanInvestment(true);
}

function mulaiListenersFirebase() {
  hentikanListenersFirebase();

  daftarListener("bpjs_signals", (val) => {
    if (!val || typeof val !== "object") return;
    const payloadTs = resolveItemTimestampMs(val, 0);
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
      let rawList = extractArrayFromPayload(val, [
        "daftar_sinyal",
        "signals",
        "sinyal",
        "rekomendasi",
        "items"
      ]);
      if (rawList.length === 0) {
        const locked = loadSignalLock(LOCK_KEY_BPJS);
        if (locked && Array.isArray(locked.daftar_sinyal)) rawList = locked.daftar_sinyal;
      }
      updateClientLiveCacheFromList(rawList, payloadTs);
      const normalizedList = rawList
        .map((item) => normalizeSignalItem(item, "BPJS"))
        .filter(Boolean);
      if (normalizedList.length > 0) {
        saveSignalLock(LOCK_KEY_BPJS, { daftar_sinyal: normalizedList });
      }
      appState.daftar_sinyal = normalizedList;
    }

    appState.kandidat_20 = extractArrayFromPayload(val, ["kandidat_20", "kandidat", "watchlist", "funnel_tahap1"]);
    appState.tanggal_bursa =
      val.tanggal_bursa ||
      val.tanggal ||
      val.tanggal_data ||
      val.eod_date ||
      appState.tanggal_bursa;
    appState.updated_at = val.live_updated_wib || val.updated_at || val.last_update || appState.updated_at;
    appState.alasan_seleksi = val.alasan_seleksi || val.alasan_seleksi_ai || appState.alasan_seleksi;

    perbaruiTampilanSinyal(true);
    if (typeof window.renderFunnel === "function") {
      window.renderFunnel();
    } else {
      renderFunnel();
    }
    syncMarketShockGuardUI();
    // Jika masih ada ticker baru yang belum ada di clientLiveCache, segera tarik harga live
    if (!blocked && appState.daftar_sinyal.some((s) => !clientLiveCache[s.ticker])) {
      sinkronkanLiveMarketClient(true);
    }
  });

  daftarListener("scalping_signals", (val) => {
    if (!val) return;
    const payloadTs = resolveItemTimestampMs(val, 0);
    if (Array.isArray(val)) {
      scalpState.block_signals = false;
      scalpState.shock_halt = false;
      updateClientLiveCacheFromList(val, payloadTs);
      const normalizedList = val
        .map((item) => normalizeSignalItem(item, "SCALPING"))
        .filter(Boolean);
      scalpState.daftar_scalping = normalizedList;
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
      scalpState.session_code =
        val.session_code || (isMarketOpenWIB() ? "SESI_1" : scalpState.session_code || "STANDBY");
      scalpState.session_label =
        val.session_label ||
        val.status_sesi ||
        (isMarketOpenWIB() ? "SESI BURSA AKTIF" : scalpState.session_label || "STANDBY");
      scalpState.status_sesi = scalpState.session_label;

      if (blocked) {
        scalpState.daftar_scalping = [];
        try {
          localStorage.removeItem(LOCK_KEY_SCALP);
          localStorage.removeItem(SCALP_VAULT_KEY);
        } catch (_) {}
      } else {
        let rawList = extractArrayFromPayload(val, [
          "daftar_scalping",
          "daftar_sinyal",
          "signals",
          "sinyal",
          "items"
        ]);
        if (rawList.length === 0) {
          const locked = loadSignalLock(LOCK_KEY_SCALP);
          if (locked && Array.isArray(locked.daftar_scalping)) rawList = locked.daftar_scalping;
        }
        updateClientLiveCacheFromList(rawList, payloadTs);
        const normalizedList = rawList
          .map((item) => normalizeSignalItem(item, "SCALPING"))
          .filter(Boolean);
        if (normalizedList.length > 0) {
          saveSignalLock(LOCK_KEY_SCALP, { daftar_scalping: normalizedList });
        }
        scalpState.daftar_scalping = normalizedList;
      }
    }

    persistLiveCacheIntoStorageVaults();
    perbaruiTampilanScalping(true);
    syncMarketShockGuardUI();
  });

  ["investment_signals", "catalyst_signals", "investment"].forEach((invPath) => {
    daftarListener(invPath, (val) => {
      if (val) applyInvestmentPayload(val);
    });
  });

  perbaruiTampilanInvestment(true);

  daftarListener("bpjs_news", (val) => {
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
    perbaruiTampilanSinyal(true);
    perbaruiTampilanScalping(true);
    perbaruiTampilanInvestment(true);
    syncMarketShockGuardUI();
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

  daftarListener("macro_quotes", (val) => {
    if (!val || typeof val !== "object") return;
    const nodeTs = resolveItemTimestampMs(val, 0);
    let changed = false;
    ["ihsg", "usdidr", "gold", "oil", "nikkei"].forEach((k) => {
      const item = val[k];
      if (!item || Number(item.price) <= 0) return;
      const itemTs = resolveItemTimestampMs(item, nodeTs);
      const localTs = Number(macroQuoteState[k].ts || 0);
      // Jangan timpa data makro client terbaru jika snapshot RTDB lebih tua
      if (macroQuoteState[k].price > 0 && localTs > 0 && itemTs > 0 && itemTs < localTs) {
        return;
      }
      macroQuoteState[k].price = Number(item.price);
      macroQuoteState[k].pct = Number(item.pct || 0);
      macroQuoteState[k].ts = itemTs || Date.now();
      changed = true;
    });
    if (changed) {
      saveCachedMacroQuotes();
      renderMacroStrip();
    }
  });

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
    historyState.items.sort((a, b) => String(b.timestamp || b.tanggal || "").localeCompare(String(a.timestamp || a.tanggal || "")));
    renderHistory();
  });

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

  if (menu === "sinyal") {
    perbaruiTampilanSinyal(true);
    syncMarketShockGuardUI();
  } else if (menu === "scalping") {
    perbaruiTampilanScalping(true);
    syncMarketShockGuardUI();
  } else if (menu === "investment") {
    perbaruiTampilanInvestment(true);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function setFilterHarga(maxPx) {
  maxHargaFilter = Math.max(0, Number(maxPx) || 0);
  const labelText = maxHargaFilter > 0 ? `Filter: ≤ ${formatRupiah(maxHargaFilter)}` : "Filter: Semua Harga";

  ["label-aktif-harga-bpjs", "label-aktif-harga-scalp"].forEach((id) => {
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

  if (typeof window.renderKartu === "function") window.renderKartu(true);
  if (typeof window.renderScalping === "function") window.renderScalping(true);
  if (typeof window.renderInvestment === "function") window.renderInvestment(true);
}

function onInputMaxHarga(val) {
  maxHargaFilter = Math.max(0, Number(val) || 0);
  const labelText = maxHargaFilter > 0 ? `Filter: ≤ ${formatRupiah(maxHargaFilter)}` : "Filter: Semua Harga";
  ["label-aktif-harga-bpjs", "label-aktif-harga-scalp"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = labelText;
  });
  if (typeof window.renderKartu === "function") window.renderKartu(true);
  if (typeof window.renderScalping === "function") window.renderScalping(true);
  if (typeof window.renderInvestment === "function") window.renderInvestment(true);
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
    await db.ref("user_feedback").push({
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
   6. MACRO STRIP & REAL-TIME EQUITY QUOTES (PARALLEL MULTI-PROXY + CACHE)
   ---------------------------------------------------------------------------- */
function loadCachedMacroQuotes() {
  try {
    const raw = localStorage.getItem(MACRO_CACHE_KEY) || localStorage.getItem("cypherflow_macro_quotes_cache_v1");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    ["ihsg", "usdidr", "gold", "oil", "nikkei"].forEach((k) => {
      if (parsed[k] && Number(parsed[k].price) > 0) {
        macroQuoteState[k].price = Number(parsed[k].price);
        macroQuoteState[k].pct = Number(parsed[k].pct || 0);
        macroQuoteState[k].ts = Number(parsed[k].ts || 0);
      }
    });
  } catch (_) {}
}

function saveCachedMacroQuotes() {
  try {
    const out = {};
    ["ihsg", "usdidr", "gold", "oil", "nikkei"].forEach((k) => {
      out[k] = {
        price: Number(macroQuoteState[k].price || 0),
        pct: Number(macroQuoteState[k].pct || 0),
        ts: Number(macroQuoteState[k].ts || Date.now())
      };
    });
    localStorage.setItem(MACRO_CACHE_KEY, JSON.stringify(out));
  } catch (_) {}
}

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

async function fetchWithTimeout(url, timeoutMs = 4200) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

const cfProxyFailUntil = {};

async function fetchDirectCorsMacroQuotes() {
  const status = { usdidr: false, gold: false };
  const fxUrls = [
    "https://open.er-api.com/v6/latest/USD",
    "https://api.frankfurter.app/latest?from=USD&to=IDR"
  ];
  for (const fxUrl of fxUrls) {
    try {
      const res = await fetchWithTimeout(fxUrl, 3600);
      if (!res || !res.ok) continue;
      const data = await res.json();
      const idr = Number(data?.rates?.IDR || 0);
      if (idr > 1000) {
        const prev = Number(macroQuoteState.usdidr.price || 0);
        macroQuoteState.usdidr.price = idr;
        if (prev > 1000 && prev !== idr && macroQuoteState.usdidr.pct === 0) {
          macroQuoteState.usdidr.pct = Number((((idr - prev) / prev) * 100).toFixed(2));
        }
        macroQuoteState.usdidr.ts = Date.now();
        status.usdidr = true;
        break;
      }
    } catch (_) {}
  }

  const goldUrls = [
    "https://api.binance.com/api/v3/ticker/24hr?symbol=PAXGUSDT",
    "https://data-api.binance.vision/api/v3/ticker/24hr?symbol=PAXGUSDT"
  ];
  for (const gUrl of goldUrls) {
    try {
      const res = await fetchWithTimeout(gUrl, 3600);
      if (!res || !res.ok) continue;
      const data = await res.json();
      const px = Number(data?.lastPrice || 0);
      const pct = Number(data?.priceChangePercent || 0);
      if (px > 500) {
        macroQuoteState.gold.price = px;
        macroQuoteState.gold.pct = Number(pct.toFixed(2));
        macroQuoteState.gold.ts = Date.now();
        status.gold = true;
        break;
      }
    } catch (_) {}
  }
  return status;
}

async function fetchYahooQuote(symbol, isIdxStock = false) {
  const cacheBust = Math.floor(Date.now() / 10000);
  const targetUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1m&range=1d&_cb=${cacheBust}`;
  const proxyRoutes = [
    {
      id: "corsproxy",
      url: `https://corsproxy.io/?${encodeURIComponent(targetUrl)}`,
      wrapped: false
    },
    {
      id: "allorigins_raw",
      url: `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
      wrapped: false
    },
    {
      id: "allorigins_get",
      url: `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`,
      wrapped: true
    },
    {
      id: "codetabs",
      url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`,
      wrapped: false
    }
  ];

  const now = Date.now();
  for (const proxy of proxyRoutes) {
    if ((cfProxyFailUntil[proxy.id] || 0) > now) continue;
    try {
      const res = await fetchWithTimeout(proxy.url, 4000);
      if (!res || !res.ok) {
        cfProxyFailUntil[proxy.id] = Date.now() + 45000;
        continue;
      }
      let data = await res.json();
      if (proxy.wrapped && data && typeof data.contents === "string") {
        data = JSON.parse(data.contents);
      }
      const res0 = data?.chart?.result?.[0];
      const meta = res0?.meta;
      if (!meta || !meta.regularMarketPrice) continue;

      const quote = res0?.indicators?.quote?.[0] || {};
      const closes = (quote.close || []).filter((n) => typeof n === "number" && n > 0);
      const lastCloseBar = closes.length > 0 ? closes[closes.length - 1] : 0;

      const rawPrice = Number(meta.regularMarketPrice || lastCloseBar || 0);
      const price = isIdxStock ? Math.round(rawPrice) : rawPrice;
      const rawPrev = Number(meta.chartPreviousClose || meta.previousClose || price);
      const prevClose = isIdxStock ? Math.round(rawPrev) : rawPrev;
      const pct = prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : 0;

      if (price > 0) {
        const series = [];
        const tsArr = res0?.timestamp || [];
        const closeArr = quote.close || [];
        for (let i = Math.max(0, closeArr.length - 30); i < closeArr.length; i++) {
          const cVal = Number(closeArr[i] || 0);
          if (cVal > 1) {
            series.push({
              ts: Number(tsArr[i] || Math.floor(Date.now() / 1000)),
              price: isIdxStock ? Math.round(cVal) : cVal
            });
          }
        }
        return {
          price,
          prevClose,
          open: isIdxStock ? Math.round(Number(meta.regularMarketOpen || 0)) : Number(meta.regularMarketOpen || 0),
          high: isIdxStock ? Math.round(Number(meta.regularMarketDayHigh || price)) : Number(meta.regularMarketDayHigh || price),
          low: isIdxStock ? Math.round(Number(meta.regularMarketDayLow || price)) : Number(meta.regularMarketDayLow || price),
          pct,
          series
        };
      }
    } catch (_) {
      cfProxyFailUntil[proxy.id] = Date.now() + 45000;
    }
  }
  return null;
}

function collectActiveIdxTickers() {
  const set = new Set();
  const addFromList = (list) => {
    if (!Array.isArray(list)) return;
    list.forEach((item) => {
      const tk = String(item?.ticker || item?.kode || item?.symbol || "")
        .replace(/\.JK$/i, "")
        .trim()
        .toUpperCase();
      if (tk && /^[A-Z]{4}$/.test(tk)) set.add(tk);
    });
  };

  addFromList(appState.daftar_sinyal);
  addFromList(scalpState.daftar_scalping);
  addFromList(invState.daftar_investment);

  // Sertakan juga ticker yang tersimpan di vault localStorage agar selalu segar
  [SCALP_VAULT_KEY, INV_VAULT_KEY].forEach((k) => {
    try {
      const raw = localStorage.getItem(k);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        Object.keys(parsed).forEach((tk) => {
          const clean = String(tk).replace(/\.JK$/i, "").trim().toUpperCase();
          if (/^[A-Z]{4}$/.test(clean)) set.add(clean);
        });
      }
    } catch (_) {}
  });

  return Array.from(set).slice(0, 24);
}

async function sinkronkanLiveMarketClient(force = false) {
  if (liveSyncInProgress) return;
  const now = Date.now();
  if (!force && now - lastLiveSyncTs < 7000) return;

  liveSyncInProgress = true;
  window.liveSyncInProgress = true;

  try {
    const directPromise = fetchDirectCorsMacroQuotes();

    const macroPairs = [
      ["ihsg", "^JKSE"],
      ["usdidr", "IDR=X"],
      ["gold", "GC=F"],
      ["oil", "CL=F"],
      ["nikkei", "^N225"]
    ];

    const macroPromises = macroPairs.map(async ([key, sym]) => {
      const q = await fetchYahooQuote(sym, false);
      if (q && q.price > 0) {
        macroQuoteState[key].price = q.price;
        macroQuoteState[key].pct = q.pct;
        macroQuoteState[key].ts = Date.now();
      }
    });

    const tickers = collectActiveIdxTickers();
    const stockUpdates = [];

    // Fetch paralel dalam batch 6 ticker per gelombang agar cepat & bebas rate-limit
    const batchSize = 6;
    const stockBatchesPromise = (async () => {
      for (let i = 0; i < tickers.length; i += batchSize) {
        const batch = tickers.slice(i, i + batchSize);
        await Promise.allSettled(
          batch.map(async (tk) => {
            const q = await fetchYahooQuote(`${tk}.JK`, true);
            if (q && q.price >= 50) {
              stockUpdates.push({
                ticker: tk,
                harga_live: q.price,
                harga_sekarang: q.price,
                prev_close: q.prevClose >= 50 ? q.prevClose : undefined,
                harga_open: q.open >= 50 ? q.open : undefined,
                high_today: q.high >= 50 ? q.high : q.price,
                low_today: q.low >= 50 ? q.low : q.price,
                persen_live: q.pct,
                persen_naik: q.pct,
                persen_harian: q.pct,
                intraday_series: q.series,
                live_updated_wib: getNowWibString(),
                live_updated_ts: Date.now()
              });
            }
          })
        );
      }
    })();

    await Promise.allSettled([directPromise, ...macroPromises, stockBatchesPromise]);

    saveCachedMacroQuotes();
    renderMacroStrip();

    if (stockUpdates.length > 0) {
      const syncTs = Date.now();
      updateClientLiveCacheFromList(stockUpdates, syncTs);
      persistLiveCacheIntoStorageVaults();

      if (Array.isArray(appState.daftar_sinyal) && appState.daftar_sinyal.length > 0) {
        appState.daftar_sinyal = appState.daftar_sinyal
          .map((item) => normalizeSignalItem(item, "BPJS"))
          .filter(Boolean);
        perbaruiTampilanSinyal(true);
      }
      if (Array.isArray(scalpState.daftar_scalping) && scalpState.daftar_scalping.length > 0) {
        scalpState.daftar_scalping = scalpState.daftar_scalping
          .map((item) => normalizeSignalItem(item, "SCALPING"))
          .filter(Boolean);
        perbaruiTampilanScalping(true);
      }
      if (Array.isArray(invState.daftar_investment) && invState.daftar_investment.length > 0) {
        invState.daftar_investment = invState.daftar_investment
          .map((item) => normalizeInvestmentItem(item))
          .filter(Boolean);
        perbaruiTampilanInvestment(true);
      }
    }

    lastLiveSyncTs = Date.now();
    window.lastLiveSyncTs = lastLiveSyncTs;
  } finally {
    liveSyncInProgress = false;
    window.liveSyncInProgress = false;
  }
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
                ? `<img src="${escapeHtml(imgUrl)}" alt="${judul}" class="cf-news-thumb" onerror="this.onerror=null;this.src=window.buildCfNewsFallbackImg('${judul.slice(0, 24)}','IDX NEWS')" />`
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
   7. FALLBACK SIGNAL RENDERERS & POST-RENDER SAFETY NETS
   ---------------------------------------------------------------------------- */
function renderFallbackCardsMorning() {
  const container = document.getElementById("container-sinyal");
  const countEl = document.getElementById("count-reguler-bpjs");
  if (!container) return;

  const list = (appState.daftar_sinyal || []).map((s) => mergeItemWithClientLiveCache(s)).filter((s) => {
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
      const conf = Number(s.score_sinyal || s.confidence || 85);
      return `
        <div class="watchlist-row" data-ticker="${ticker}">
          <div class="watchlist-row-main" onclick="bukaModalChart('${ticker}', 'BPJS')">
            <div>
              <div class="flex items-center gap-2">
                <strong class="text-sm font-mono font-extrabold text-white">${ticker}</strong>
                <span class="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-mono font-bold text-emerald-300">READY • ${conf}</span>
              </div>
              <span class="text-[11px] text-slate-400 block mt-0.5">Area Pantau ${formatRupiah(s.entry)} • Res ${formatRupiah(s.target_tp)}</span>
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

function renderKartu(silentUpdate = false) {
  const morningShock = getMarketShockState("MORNING");
  if (morningShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }
  renderFallbackCardsMorning();
}

function perbaruiTampilanSinyal(silentUpdate = false) {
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
        ? list.reduce((acc, item) => acc + (Number(item.dominasi_top3 ?? item.persen_haka ?? 0) || 0), 0) / list.length
        : 0;
    statDom.textContent = `${avgDom.toFixed(1)}%`;
  }

  try {
    if (typeof window.renderKartu === "function") {
      window.renderKartu(silentUpdate);
    } else {
      renderFallbackCardsMorning();
    }
  } catch (err) {
    console.error("renderKartu error, using fallback:", err);
    renderFallbackCardsMorning();
  }

  const matchingByPrice = list.filter((s) => {
    const px = Number(s.harga_live || s.harga_close || 0);
    return maxHargaFilter <= 0 || px <= maxHargaFilter;
  });
  const container = document.getElementById("container-sinyal");
  const countEl = document.getElementById("count-reguler-bpjs");
  if (
    matchingByPrice.length > 0 &&
    container &&
    (container.innerHTML.trim() === "" || (countEl && countEl.textContent.trim().startsWith("0")))
  ) {
    renderFallbackCardsMorning();
  }

  syncMarketShockGuardUI();
}

function renderFallbackCardsScalping() {
  const container = document.getElementById("container-scalping");
  const countEl = document.getElementById("count-reguler-scalp");
  if (!container) return;

  const list = (scalpState.daftar_scalping || []).map((s) => mergeItemWithClientLiveCache(s)).filter((s) => {
    const px = Number(s.harga_live || s.harga_sekarang || s.harga_close || 0);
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
      const px = formatRupiah(s.harga_live || s.harga_sekarang || s.harga_close);
      const pct = formatPersen(s.persen_live ?? s.persen_harian ?? 0);
      const pctCls = getPctClass(s.persen_live ?? s.persen_harian ?? 0);
      const conf = Number(s.score_sinyal || s.confidence || 85);
      return `
        <div class="watchlist-row" data-ticker="${ticker}">
          <div class="watchlist-row-main" onclick="bukaModalChart('${ticker}', 'SCALPING')">
            <div>
              <div class="flex items-center gap-2">
                <strong class="text-sm font-mono font-extrabold text-white">${ticker}</strong>
                <span class="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-mono font-bold text-emerald-300">READY • ${conf}</span>
              </div>
              <span class="text-[11px] text-slate-400 block mt-0.5">VWAP ${formatRupiah(s.vwap)} • RVOL ${Number(s.lonjakan_volume || 1).toFixed(1)}x</span>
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

function renderScalping(silentUpdate = false) {
  const intradayShock = getMarketShockState("INTRADAY");
  if (intradayShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }
  renderFallbackCardsScalping();
}

function perbaruiTampilanScalping(silentUpdate = false) {
  const updEl = document.getElementById("scalp-updated-wib");
  if (updEl) updEl.textContent = `Update: ${scalpState.updated_at || scalpState.updated_wib || "-"}`;

  const intradayShock = getMarketShockState("INTRADAY");
  if (intradayShock.blocked) {
    syncMarketShockGuardUI();
    return;
  }

  try {
    if (typeof window.renderScalping === "function") {
      window.renderScalping(silentUpdate);
    } else {
      renderFallbackCardsScalping();
    }
  } catch (err) {
    console.error("renderScalping error, using fallback:", err);
    renderFallbackCardsScalping();
  }

  const list = Array.isArray(scalpState.daftar_scalping) ? scalpState.daftar_scalping : [];
  const matchingByPrice = list.filter((s) => {
    const px = Number(s.harga_live || s.harga_sekarang || s.harga_close || 0);
    return maxHargaFilter <= 0 || px <= maxHargaFilter;
  });
  const container = document.getElementById("container-scalping");
  const countEl = document.getElementById("count-reguler-scalp");
  if (
    matchingByPrice.length > 0 &&
    container &&
    (container.innerHTML.trim() === "" || (countEl && countEl.textContent.trim().startsWith("0")))
  ) {
    renderFallbackCardsScalping();
  }

  syncMarketShockGuardUI();
}

function renderFallbackCardsInvestment() {
  const container = document.getElementById("container-investment");
  const badgeEl = document.getElementById("badge-investment");
  const countEl = document.getElementById("count-investment-list");
  if (!container) return;

  let list = [];
  if (typeof window.getDaftarInvestmentAktif === "function") {
    list = window.getDaftarInvestmentAktif();
  } else {
    try {
      const raw = localStorage.getItem(INV_VAULT_KEY) || localStorage.getItem("callyou_locked_investment_v1");
      const parsed = raw ? JSON.parse(raw) : {};
      list = Object.values(parsed || {});
    } catch (_) {}
    if (list.length === 0 && Array.isArray(invState.daftar_investment)) {
      list = invState.daftar_investment;
    }
  }

  list = list.map((it) => mergeItemWithClientLiveCache(it));

  if (badgeEl) badgeEl.textContent = String(list.length);
  if (countEl) countEl.textContent = `${list.length} emiten`;
  if (list.length === 0) return;

  container.innerHTML = `<div class="watchlist-container">${list
    .map((item) => {
      const ticker = escapeHtml(item.ticker || "-");
      const px = formatRupiah(item.harga_live || item.harga_close);
      const pct = formatPersen(item.persen_live ?? 0);
      const pctCls = getPctClass(item.persen_live ?? 0);
      const skor = Number(item.skor_multibagger || 75);
      return `
        <div class="watchlist-row" data-ticker="${ticker}">
          <div class="watchlist-row-main" onclick="bukaModalChart('${ticker}', 'INVESTMENT')">
            <div>
              <div class="flex items-center gap-2">
                <strong class="text-sm font-mono font-extrabold text-white">${ticker}</strong>
                <span class="px-1.5 py-0.5 rounded bg-[#1F1D18] border border-[#3E3524] text-[10px] font-mono font-bold text-[#D4AF6A]">CATALYST • ${skor}</span>
              </div>
              <span class="text-[11px] text-slate-400 block mt-0.5">Zona ${formatRupiah(item.area_akumulasi_min)}–${formatRupiah(item.area_akumulasi_max)} • Res ${formatRupiah(item.target_tp_50)}</span>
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

function perbaruiTampilanInvestment(silentUpdate = false) {
  try {
    if (typeof window.renderInvestment === "function") {
      window.renderInvestment(silentUpdate);
    } else {
      renderFallbackCardsInvestment();
    }
  } catch (err) {
    console.error("renderInvestment error, using fallback:", err);
    renderFallbackCardsInvestment();
  }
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
      const merged = mergeItemWithClientLiveCache(r);
      const pct = Number(merged.persen_naik || merged.persen_live || 0);
      return `
        <tr class="hover:bg-[#222732]/60">
          <td class="py-2.5 px-4 font-bold text-white">${escapeHtml(merged.ticker || "-")}</td>
          <td class="py-2.5 px-4">${formatRupiah(merged.harga_live || merged.harga_close)}</td>
          <td class="py-2.5 px-4 ${getPctClass(pct)}">${formatPersen(pct)}</td>
          <td class="py-2.5 px-4">Rp ${Number(merged.nilai_transaksi_miliar || 0).toFixed(1)} M</td>
          <td class="py-2.5 px-4 text-slate-300">${escapeHtml(merged.status || merged.sinyal || "TERPANTAU")}</td>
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
      all.filter((x) => String(x.status || "").toUpperCase().includes("TP") || String(x.status || "").toUpperCase().includes("RESISTANCE")).length
    );
  }
  if (slEl) {
    slEl.textContent = String(
      all.filter((x) => String(x.status || "").toUpperCase().includes("SL") || String(x.status || "").toUpperCase().includes("RISIKO")).length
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
    await db.ref(`users/${uid}`).update({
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
    await db.ref("system_errors").remove();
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
  const rawMeta =
    (window.__cfSignalMetaByTicker && window.__cfSignalMetaByTicker[cleanTk]) ||
    (appState.daftar_sinyal || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    (scalpState.daftar_scalping || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    (invState.daftar_investment || []).find((x) => String(x.ticker || "").toUpperCase() === cleanTk) ||
    {};
  const meta = mergeItemWithClientLiveCache(rawMeta);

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

  const entry = Number(meta.entry || meta.area_akumulasi_max || meta.area_beli_max || meta.harga_live || meta.harga_close || 0);
  const tp = Number(meta.target_tp || meta.target_tp_50 || meta.target_tp1 || Math.round(entry * 1.035));
  const sl = Number(meta.cut_loss || meta.batas_invalidasi_sl || Math.round(entry * 0.982));

  if (tkEl) tkEl.textContent = `IDX:${cleanTk}`;
  if (badgeEl) badgeEl.textContent = `${sourceType} • READY`;
  if (tpEl) tpEl.textContent = formatRupiah(tp);
  if (entryEl) entryEl.textContent = formatRupiah(entry);
  if (slEl) slEl.textContent = formatRupiah(sl);
  if (reasonEl) {
    reasonEl.textContent =
      meta.alasan ||
      meta.katalis_korporasi ||
      meta.catatan ||
      meta.narasi ||
      `Pemetaan level kuantitatif ${cleanTk}: Area Pantau ${formatRupiah(entry)}, Resistance Terdekat ${formatRupiah(tp)}, Batas Risiko ATR ${formatRupiah(sl)}.`;
  }
  if (tvLink) {
    tvLink.href = `https://www.tradingview.com/chart/?symbol=IDX%3A${encodeURIComponent(cleanTk)}`;
  }
  if (copyBtn) {
    copyBtn.onclick = () => {
      const txt = `CypherFlow IDX:${cleanTk} | Pantau: ${formatRupiah(entry)} | Resistance: ${formatRupiah(tp)} | Batas Risiko: ${formatRupiah(sl)}`;
      salinKeClipboard(txt, "Data level teknikal disalin.");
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
  loadClientLiveCache();
  loadCachedMacroQuotes();
  renderMacroStrip();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && currentUser) {
      sinkronkanLiveMarketClient(true);
    }
  });
  window.addEventListener("online", () => {
    if (currentUser) sinkronkanLiveMarketClient(true);
  });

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
window.perbaruiTampilanInvestment = perbaruiTampilanInvestment;
window.renderFunnel = renderFunnel;
window.renderHistory = renderHistory;
window.toggleAksesUserAdmin = toggleAksesUserAdmin;
window.bersihkanLogErrorAdmin = bersihkanLogErrorAdmin;
window.renderAdminMonitor = renderAdminMonitor;
window.bukaModalChart = bukaModalChart;
window.tutupModalChart = tutupModalChart;
window.getMarketShockState = getMarketShockState;
window.syncMarketShockGuardUI = syncMarketShockGuardUI;
window.sinkronkanLiveMarketClient = sinkronkanLiveMarketClient;
window.updateClientLiveCacheFromList = updateClientLiveCacheFromList;
window.mergeItemWithClientLiveCache = mergeItemWithClientLiveCache;

window.addEventListener("DOMContentLoaded", initCypherFlowApp);
