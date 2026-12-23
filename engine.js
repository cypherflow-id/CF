(async () => {
  const crypto = require("crypto");

  const DB = (process.env.FIREBASE_DB_URL || "https://cypherflow-42230-default-rtdb.asia-southeast1.firebasedatabase.app").replace(/\/+$/, "");
  const FIREBASE_SERVICE_ACCOUNT = (process.env.FIREBASE_SERVICE_ACCOUNT || "").trim();
  const FIREBASE_LEGACY_SECRET = (process.env.FIREBASE_DB_SECRET || process.env.FIREBASE_AUTH || "").trim();
  const GROQ_API_KEY = (process.env.GROQ_API_KEY || "").trim();
  const CUSTOM_GROQ_MODEL = (process.env.GROQ_MODEL || "qwen/qwen3.8-27b,openai/gpt-oss-20b,openai/gpt-oss-120b").trim();
  const OB_API_URL = (process.env.OB_API_URL || "").trim();
  const OB_COOKIE = (process.env.OB_COOKIE || "").trim();
  const rawMinSignal = Number(process.env.MIN_SIGNAL_SCORE);
  const MIN_HIGH_SCORE = Math.max(65, Math.min(95, Number.isFinite(rawMinSignal) && rawMinSignal > 0 ? rawMinSignal : 70));
  const PUBLIC_BPJS_NODE = (process.env.PUBLIC_BPJS_NODE || "bpjs_signals").trim().replace(/^\/+|\/+$/g, "");
  const ADMIN_BPJS_NODE = (process.env.ADMIN_BPJS_NODE || "admin_bpjs_signals").trim().replace(/^\/+|\/+$/g, "");
  const rawMorningMin = Number(process.env.MORNING_MIN_SCORE);
  const MORNING_MIN_SCORE = Math.max(65, Math.min(100, Number.isFinite(rawMorningMin) && rawMorningMin > 0 ? rawMorningMin : 80));
  const rawMorningPrio = Number(process.env.MORNING_PRIORITY_SCORE);
  const MORNING_PRIORITY_SCORE = Math.max(MORNING_MIN_SCORE, Math.min(100, Number.isFinite(rawMorningPrio) && rawMorningPrio > 0 ? rawMorningPrio : 85));

  const PUBLIC_SCORE_FIELDS = [
    "score_sinyal", "skor_multibagger", "confidence", "confidence_score",
    "skor", "score", "probabilitas", "probabilitas_label", "winrate_est",
    "skor_broksum", "skor_orderbook", "skor_ob", "skor_final",
    "orderbook_score", "ob_score", "alasan_admin",
    "is_priority", "tier", "min_score_required", "priority_score_required", "filter_policy"
  ];
function stripPublicScores(item) {
  if (!item || typeof item !== "object") return item;
  const clean = { ...item };
  for (const k of PUBLIC_SCORE_FIELDS) delete clean[k];
  if (clean.ob_metrics && typeof clean.ob_metrics === "object") {
    clean.ob_metrics = { ...clean.ob_metrics };
    for (const k of Object.keys(clean.ob_metrics)) {
      if (["skor", "score", "skor_ob", "ob_score"].includes(k.toLowerCase())) {
        delete clean.ob_metrics[k];
      }
    }
  }
  return clean;
}

  const BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7"
  };

  // =========================================================================
  // FIREBASE REALTIME DATABASE OAUTH2 AUTHENTICATION (SERVICE ACCOUNT)
  // =========================================================================
  let cachedFirebaseToken = null;
  let cachedFirebaseTokenExpiry = 0;

  function base64UrlEncode(input) {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
    return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  async function getFirebaseAccessToken() {
    if (!FIREBASE_SERVICE_ACCOUNT) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (cachedFirebaseToken && nowSec < cachedFirebaseTokenExpiry - 60) {
      return cachedFirebaseToken;
    }

    let sa;
    try {
      sa = JSON.parse(FIREBASE_SERVICE_ACCOUNT);
    } catch (e) {
      throw new Error(`FIREBASE_SERVICE_ACCOUNT bukan JSON valid: ${e.message}`);
    }

    if (!sa.client_email || !sa.private_key) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT tidak memiliki client_email atau private_key.");
    }

    const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
    const header = { alg: "RS256", typ: "JWT" };
    const claimSet = {
      iss: sa.client_email,
      sub: sa.client_email,
      aud: tokenUri,
      scope: "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email",
      iat: nowSec,
      exp: nowSec + 3600
    };

    const unsignedJwt = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(claimSet))}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(unsignedJwt);
    signer.end();
    const signature = signer.sign(sa.private_key);
    const signedJwt = `${unsignedJwt}.${base64UrlEncode(signature)}`;

    const resp = await fetchWithTimeout(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(signedJwt)}`
    }, 12000);

    const tokenData = await resp.json().catch(() => null);
    if (!resp.ok || !tokenData?.access_token) {
      throw new Error(`Gagal mendapatkan OAuth2 token Firebase (HTTP ${resp.status}): ${tokenData?.error_description || tokenData?.error || "unknown"}`);
    }

    cachedFirebaseToken = tokenData.access_token;
    cachedFirebaseTokenExpiry = nowSec + Number(tokenData.expires_in || 3600);
    return cachedFirebaseToken;
  }

  async function buildFirebaseRequest(pathWithQuery) {
    const cleanPath = String(pathWithQuery || "").replace(/^\/+/, "");
    const qIndex = cleanPath.indexOf("?");
    const nodePath = qIndex >= 0 ? cleanPath.slice(0, qIndex) : cleanPath;
    const existingQuery = qIndex >= 0 ? cleanPath.slice(qIndex + 1) : "";

    const urlObj = new URL(`${DB}/${nodePath}.json`);
    if (existingQuery) {
      for (const [k, v] of new URLSearchParams(existingQuery).entries()) {
        urlObj.searchParams.set(k, v);
      }
    }

    const headers = { "Content-Type": "application/json" };
    const oauthToken = await getFirebaseAccessToken();
    if (oauthToken) {
      headers["Authorization"] = `Bearer ${oauthToken}`;
    } else if (FIREBASE_LEGACY_SECRET) {
      urlObj.searchParams.set("auth", FIREBASE_LEGACY_SECRET);
    }

    return { url: urlObj.toString(), headers };
  }

  async function fbGet(pathWithQuery, timeoutMs = 10000) {
    const { url, headers } = await buildFirebaseRequest(pathWithQuery);
    const res = await fetchWithTimeout(url, { method: "GET", headers }, timeoutMs);
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Firebase GET ${pathWithQuery} gagal (HTTP ${res.status}): ${errText}`);
    }
    return res.json().catch(() => null);
  }

  async function fbWrite(path, method, data, timeoutMs = 15000) {
    const { url, headers } = await buildFirebaseRequest(path);
    const reqInit = { method, headers };
    if (method !== "DELETE" && data !== undefined) {
      reqInit.body = JSON.stringify(data);
    }
    const res = await fetchWithTimeout(url, reqInit, timeoutMs);
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Firebase ${method} ${path} gagal (HTTP ${res.status}): ${errText}`);
    }
    return res.json().catch(() => null);
  }

  // Daftar Tokoh & Pengendali Bereputasi Bersih untuk Radar Insider / Smart Money Investment
  const TRUSTED_INSIDERS_FIGURES = [
    {
      nama: "Lo Kheng Hong",
      alias: ["lo kheng hong", "pak lo", "lkh"],
      kategori: "INSIDER_KSEI_VALUE",
      role: "Value Investor (>5% KSEI)",
      emiten_utama: ["ABMM", "GJTL", "BMTR", "NISP", "CFIN", "INTP"],
      bobot_trust: 95
    },
    {
      nama: "Prajogo Pangestu (Barito Group)",
      alias: ["prajogo pangestu", "barito pacific", "barito renewables"],
      kategori: "PENGENDALI_KONGLOMERASI",
      role: "Pengendali Konglomerasi",
      emiten_utama: ["BREN", "TPIA", "CUAN", "PTRO", "BRPT"],
      bobot_trust: 92
    },
    {
      nama: "Boy Thohir",
      alias: ["boy thohir", "garibaldi thohir", "alamtri"],
      kategori: "PENGENDALI_KONGLOMERASI",
      role: "Pengendali & Strategis",
      emiten_utama: ["ADRO", "AADI", "ESSA", "MBMA", "TRIM"],
      bobot_trust: 92
    },
    {
      nama: "Anthoni Salim (Salim Group)",
      alias: ["anthoni salim", "salim group", "grup salim"],
      kategori: "PENGENDALI_KONGLOMERASI",
      role: "Pengendali & Turnaround",
      emiten_utama: ["INDF", "ICBP", "AMMN", "DNET", "BUMI", "META"],
      bobot_trust: 93
    },
    {
      nama: "Happy Hapsoro",
      alias: ["happy hapsoro", "hapsoro sukmonohadi"],
      kategori: "PENGENDALI_KONGLOMERASI",
      role: "Pengendali & Aksi Korporasi",
      emiten_utama: ["RAJA", "RATU", "BUVA", "MINA", "UANG"],
      bobot_trust: 88
    },
    {
      nama: "Hermanto Tanoko (Tancorp)",
      alias: ["hermanto tanoko", "tancorp"],
      kategori: "PENGENDALI_KONGLOMERASI",
      role: "Pengendali & Ekspansi",
      emiten_utama: ["AVIA", "CLEO", "RISE", "DEPO", "PEVE"],
      bobot_trust: 91
    },
    {
      nama: "Grup Djarum (Hartono)",
      alias: ["grup djarum", "djarum", "budi hartono", "michael hartono"],
      kategori: "PENGENDALI_KONGLOMERASI",
      role: "Institusi Konservatif",
      emiten_utama: ["BBCA", "TOWR", "BELI", "RANC", "SUPR"],
      bobot_trust: 96
    },
    {
      nama: "Aguan (Agung Sedayu)",
      alias: ["aguan", "sugianto kusuma", "agung sedayu"],
      kategori: "PENGENDALI_KONGLOMERASI",
      role: "Pengendali Properti",
      emiten_utama: ["PANI", "CBDK"],
      bobot_trust: 90
    },
    {
      nama: "Andry Hakim",
      alias: ["andry hakim"],
      kategori: "ANALIS_FUNDAMENTAL_PUBLIK",
      role: "Fundamental & Growth Catalyst",
      emiten_utama: [],
      bobot_trust: 80
    },
    {
      nama: "Rivan Kurniawan",
      alias: ["rivan kurniawan"],
      kategori: "ANALIS_FUNDAMENTAL_PUBLIK",
      role: "Value & Fundamental Analyst",
      emiten_utama: [],
      bobot_trust: 82
    },
    {
      nama: "Ellen May",
      alias: ["ellen may"],
      kategori: "ANALIS_FUNDAMENTAL_PUBLIK",
      role: "Trend & Institutional Flow",
      emiten_utama: [],
      bobot_trust: 80
    }
  ];

  const INSIDER_ACTION_REGEX = /borong saham|tambah kepemilikan|beli saham|akumulasi|masuk ke saham|pengendali baru|akuisisi|pemegang saham di atas 5|ksei|direksi|komisaris|injeksi aset|rights issue|hmetd/i;

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  async function mapWithConcurrency(items, limit, fn) {
    const results = new Array(items.length);
    let cursor = 0;
    async function worker() {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await fn(items[idx], idx);
      }
    }
    const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
    await Promise.all(workers);
    return results;
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  // Perhitungan waktu WIB deterministik (UTC + 7 jam)
  const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
  const BULAN_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

  function getWIBParts(dateObj = new Date()) {
    const d = new Date(dateObj.getTime() + WIB_OFFSET_MS);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      dayOfWeek: d.getUTCDay(),
      shiftedDate: d
    };
  }

  function getWIBDateStr(dateObj = new Date()) {
    const p = getWIBParts(dateObj);
    return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  }

  function formatShiftedWIBDateStr(shiftedWibDate) {
    const y = shiftedWibDate.getUTCFullYear();
    const m = String(shiftedWibDate.getUTCMonth() + 1).padStart(2, "0");
    const d = String(shiftedWibDate.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function formatWaktuLogWIB(dateObj = new Date()) {
    const p = getWIBParts(dateObj);
    const tgl = `${String(p.day).padStart(2, "0")} ${BULAN_ID[p.month - 1]}`;
    const jam = `${String(p.hour).padStart(2, "0")}.${String(p.minute).padStart(2, "0")}`;
    return `${tgl}, ${jam} WIB`;
  }

  function formatJamWIB(dateObj = new Date()) {
    const p = getWIBParts(dateObj);
    return `${String(p.hour).padStart(2, "0")}.${String(p.minute).padStart(2, "0")} WIB`;
  }

  function isPreOpeningWindowWIB(dateObj = new Date()) {
    const p = getWIBParts(dateObj);
    const isWeekday = p.dayOfWeek >= 1 && p.dayOfWeek <= 5;
    if (!isWeekday) return true;
    return p.hour < 9 || (p.hour === 9 && p.minute < 2);
  }

  function isMorningObWatcherWindowWIB(dateObj = new Date()) {
    const p = getWIBParts(dateObj);
    const isWeekday = p.dayOfWeek >= 1 && p.dayOfWeek <= 5;
    if (!isWeekday) return false;
    const totalMinutes = p.hour * 60 + p.minute;
    return totalMinutes >= (8 * 60 + 53) && totalMinutes <= (9 * 60 + 2);
  }

  // =========================================================================
  // STOCKBIT ORDERBOOK & TRADE BOOK FETCHER (TOTAL HAKA VS TOTAL HAKI)
    // =========================================================================
  // STOCKBIT ORDERBOOK & TRADE BOOK FETCHER (TOTAL HAKA VS TOTAL HAKI)
  // =========================================================================
  let obAuthErrorLogged = false;

  function buildStockbitObUrl(rawTemplate, ticker) {
    const tk = encodeURIComponent(String(ticker || "").toUpperCase());
    let url = String(rawTemplate || "").trim();
    if (!url) return "";

    if (/\{ticker\}|\$\{ticker\}|:ticker|\{symbol\}|\$\{symbol\}|:symbol/i.test(url)) {
      return url.replace(/\{ticker\}|\$\{ticker\}|:ticker|\{symbol\}|\$\{symbol\}|:symbol/gi, tk);
    }

    try {
      const u = new URL(url);
      if (u.searchParams.has("symbol")) {
        u.searchParams.set("symbol", tk);
        return u.toString();
      }
      if (u.searchParams.has("ticker")) {
        u.searchParams.set("ticker", tk);
        return u.toString();
      }
      if (/\/[A-Z]{4}\/?$/.test(u.pathname)) {
        u.pathname = u.pathname.replace(/\/[A-Z]{4}\/?$/, `/${tk}`);
        return u.toString();
      }
      u.pathname = u.pathname.replace(/\/+$/, "") + `/${tk}`;
      return u.toString();
    } catch (_) {
      return url.replace(/\/+$/, "") + `/${tk}`;
    }
  }

  function extractNumericByKeys(obj, keys, depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 4) return 0;
    for (const k of keys) {
      if (obj[k] !== undefined && obj[k] !== null && !isNaN(Number(obj[k]))) {
        const val = Number(obj[k]);
        if (val > 0) return val;
      }
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const found = extractNumericByKeys(val, keys, depth + 1);
        if (found > 0) return found;
      }
    }
    return 0;
  }

  function sumOrderbookLevels(levels) {
    if (!Array.isArray(levels)) return 0;
    return levels.reduce((acc, row) => {
      const vol = Number(row?.volume ?? row?.lot ?? row?.que ?? row?.total ?? 0);
      return acc + (isNaN(vol) ? 0 : vol);
    }, 0);
  }

  async function fetchStockbitOrderbookFlow(ticker, gapOk = true) {
    if (!OB_API_URL || !OB_COOKIE) return null;
    const targetUrl = buildStockbitObUrl(OB_API_URL, ticker);
    if (!targetUrl) return null;

    const isBearer = /^Bearer\s+/i.test(OB_COOKIE) || /^eyJ[A-Za-z0-9_-]+\./.test(OB_COOKIE);
    const headers = {
      "User-Agent": BROWSER_HEADERS["User-Agent"],
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
      "Origin": "https://stockbit.com",
      "Referer": "https://stockbit.com/",
      ...(isBearer
        ? { "Authorization": /^Bearer\s+/i.test(OB_COOKIE) ? OB_COOKIE : `Bearer ${OB_COOKIE}` }
        : { "Cookie": OB_COOKIE })
    };

    try {
      const resp = await fetchWithTimeout(targetUrl, { method: "GET", headers }, 9000);
      if (resp.status === 401 || resp.status === 403) {
        if (!obAuthErrorLogged) {
          obAuthErrorLogged = true;
          await logSystemError(
            "WARNING",
            "ORDERBOOK",
            `OB_COOKIE Stockbit kedaluwarsa atau ditolak (HTTP ${resp.status})`,
            "Perbarui secret OB_COOKIE di GitHub Settings > Secrets and variables > Actions."
          );
        }
        return null;
      }
      if (!resp.ok) return null;

      const json = await resp.json().catch(() => null);
      const root = json?.data || json;
      if (!root || typeof root !== "object") return null;

      let hakaVol = extractNumericByKeys(root, [
        "haka", "haka_vol", "haka_lot", "total_haka",
        "total_buy", "buy_volume", "buy_lot", "buy_total"
      ]);
      let hakiVol = extractNumericByKeys(root, [
        "haki", "haki_vol", "haki_lot", "total_haki",
        "total_sell", "sell_volume", "sell_lot", "sell_total"
      ]);

      const bidTotal = extractNumericByKeys(root, ["total_bid", "bid_total", "bid_volume"]) || sumOrderbookLevels(root.bid || root.bids);
      const offerTotal = extractNumericByKeys(root, ["total_offer", "offer_total", "ask_total", "offer_volume"]) || sumOrderbookLevels(root.offer || root.offers || root.ask);

      const isPreOpen = isPreOpeningWindowWIB();
      let modeOb = "HAKA_HAKI";

      if (hakaVol + hakiVol <= 0 && bidTotal + offerTotal > 0) {
        hakaVol = bidTotal;
        hakiVol = offerTotal;
        modeOb = "BID_OFFER";
      }

      const totalFlow = hakaVol + hakiVol;
      if (totalFlow <= 0) return null;

      const hakaPct = Math.round((hakaVol / totalFlow) * 100);
      const hakiPct = 100 - hakaPct;

      let dominan = "NETRAL";
      let konfirmasi = "NETRAL";
      let labelOb = `NETRAL • ${modeOb === "BID_OFFER" ? "BID" : "HAKA"} ${hakaPct}%`;

      if (!gapOk) {
        konfirmasi = "DITAHAN";
        labelOb = `DITAHAN • GAP LEWATI AREA`;
      } else if (isPreOpen) {
        dominan = hakaPct >= 56 ? "HAKA" : (hakiPct >= 56 ? "HAKI" : "NETRAL");
        konfirmasi = hakaPct >= 56 ? "PRE-OPEN" : "NETRAL";
        labelOb = hakaPct >= 56
          ? `PRE-OPEN • BID DOMINAN ${hakaPct}%`
          : `PRE-OPEN • ANTIAN SEIMBANG (${hakaPct}%)`;
      } else if (hakaPct >= 58) {
        dominan = "HAKA";
        konfirmasi = "TERKONFIRMASI";
        labelOb = `TERKONFIRMASI • HAKA ${hakaPct}%`;
      } else if (hakiPct >= 55) {
        dominan = "HAKI";
        konfirmasi = "DITAHAN";
        labelOb = `DITAHAN • HAKI DOMINAN ${hakiPct}%`;
      }

      return {
        ob_source: "stockbit",
        ob_mode: modeOb,
        ob_updated_wib: formatJamWIB(),
        haka_vol: Math.round(hakaVol),
        haki_vol: Math.round(hakiVol),
        haka_pct: hakaPct,
        haki_pct: hakiPct,
        dominasi_top3: hakaPct,
        ob_dominan: dominan,
        ob_konfirmasi: konfirmasi,
        ob_label: labelOb,
        sumber_data: "stockbit",
        detail_sumber: {
          harga: "publik",
          volume: "publik",
          gap: "publik",
          orderbook: "stockbit",
          haka: "stockbit",
          broksum: "est."
        }
      };
    } catch (_) {
      return null;
    }
  }

  // Thumbnail fallback SVG bersih agar kartu berita selalu memiliki visual yang rapi
  function buildMarketFallbackThumbnail(label = "MARKET UPDATE", tag = "IDX") {
    const safeLabel = String(label || "MARKET UPDATE").replace(/[<>&"']/g, "").slice(0, 34).toUpperCase();
    const safeTag = String(tag || "IDX").replace(/[<>&"']/g, "").slice(0, 12).toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#12151A"/><stop offset="100%" stop-color="#1F2530"/></linearGradient><linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#B48A3E"/><stop offset="50%" stop-color="#D4AF6A"/><stop offset="100%" stop-color="#F3E5AB"/></linearGradient></defs><rect width="800" height="450" fill="url(#bg)"/><g stroke="#2A303C" stroke-width="1"><line x1="0" y1="90" x2="800" y2="90"/><line x1="0" y1="180" x2="800" y2="180"/><line x1="0" y1="270" x2="800" y2="270"/><line x1="0" y1="360" x2="800" y2="360"/></g><path d="M60 330 L210 280 L340 305 L510 190 L640 215 L740 125" fill="none" stroke="url(#gold)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="740" cy="125" r="8" fill="#10B981"/><rect x="48" y="44" width="140" height="34" rx="8" fill="#D4AF6A" fill-opacity="0.18" stroke="#D4AF6A"/><text x="118" y="66" text-anchor="middle" fill="#D4AF6A" font-family="sans-serif" font-size="14" font-weight="bold">${safeTag}</text><text x="48" y="395" fill="#F8FAFC" font-family="sans-serif" font-size="22" font-weight="bold">${safeLabel}</text><text x="752" y="395" text-anchor="end" fill="#D4AF6A" font-family="sans-serif" font-size="14" font-weight="bold">CYPHERFLOW • STAR GROUP</text></svg>`;
    return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  }

  async function logSystemError(level, modul, pesan, detail = "") {
    try {
      await fbWrite("bpjs_errors", "POST", {
        level: String(level || "ERROR").toUpperCase(),
        modul: String(modul || "SYSTEM").toUpperCase(),
        pesan: String(pesan || "Terjadi kendala pada sistem."),
        detail: String(detail || "").slice(0, 400),
        waktu_wib: formatWaktuLogWIB(),
        timestamp: Date.now()
      });

      const allErr = await fbGet("bpjs_errors?shallow=true", 8000).catch(() => null);
      if (allErr && typeof allErr === "object") {
        const keys = Object.keys(allErr).sort();
        if (keys.length > 40) {
          const toDelete = keys.slice(0, keys.length - 40);
          await Promise.all(
            toDelete.map(k => fbWrite(`bpjs_errors/${k}`, "DELETE", undefined, 8000).catch(() => null))
          );
        }
      }
    } catch (e) {
      console.warn("Gagal menulis log error ke Firebase:", e.message);
    }
  }

  function detectInsiderMention(title = "", desc = "") {
    const raw = `${title} ${desc}`;
    const lower = raw.toLowerCase();
    const matchedFigures = [];

    for (const fig of TRUSTED_INSIDERS_FIGURES) {
      if (fig.alias.some(a => lower.includes(a))) {
        matchedFigures.push(fig);
      }
    }

    const hasOfficialInsiderAction = INSIDER_ACTION_REGEX.test(lower);
    const tickerMatches = Array.from(new Set(
      (raw.match(/\(([A-Z]{4})\)|\b([A-Z]{4})\b/g) || [])
        .map(m => m.replace(/[()]/g, ""))
        .filter(t => !["IHSG", "KSEI", "HMETD", "RUPS", "OJK", "YOY", "QOQ", "TTM", "EBITDA", "PER", "PBV", "EPS", "WIB", "USD", "IDR", "PT", "TBK"].includes(t))
    ));

    return {
      hasMatch: matchedFigures.length > 0 || hasOfficialInsiderAction,
      figures: matchedFigures,
      hasOfficialInsiderAction,
      tickers: tickerMatches
    };
  }

  // Pilih harga valid pertama (>= 50 untuk saham reguler BEI, fallback > 1)
  function pickValidPrice(...vals) {
    for (const v of vals) {
      const n = Math.round(Number(v) || 0);
      if (n >= 50) return n;
    }
    for (const v of vals) {
      const n = Math.round(Number(v) || 0);
      if (n > 1) return n;
    }
    return 0;
  }

  function getFraksiBEI(harga) {
    const h = Math.round(Number(harga) || 0);
    if (h >= 5000) return 25;
    if (h >= 2000) return 10;
    if (h >= 500) return 5;
    if (h >= 200) return 2;
    return 1;
  }

  function bulatkanFraksiBEI(harga) {
    const h = Math.round(Number(harga) || 0);
    if (h <= 0) return 0;
    const f = getFraksiBEI(h);
    return Math.max(50, Math.round(h / f) * f);
  }

  // Hitung ATR 14-hari dari array high, low, close harian
  function computeATR14(highs = [], lows = [], closes = []) {
    const len = Math.min(highs.length, lows.length, closes.length);
    if (len < 2) return 0;
    const trList = [];
    for (let i = 1; i < len; i++) {
      const h = Number(highs[i] || 0);
      const l = Number(lows[i] || 0);
      const prevC = Number(closes[i - 1] || 0);
      if (h < 50 || l < 50 || prevC < 50) continue;
      const tr = Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
      if (tr > 0) trList.push(tr);
    }
    if (trList.length === 0) return 0;
    const recent = trList.slice(-14);
    const sum = recent.reduce((acc, v) => acc + v, 0);
    return Math.round(sum / recent.length);
  }

  // Hitung VWAP, RVOL, BOP, AD, & MFI14 dari array candle { open, high, low, close, volume }
  function computeAdvancedIndicators(candles = []) {
    if (!Array.isArray(candles) || candles.length < 2) {
      return { vwap: 0, rvol: 1, bop: 0, ad_rising: false, mfi: 50, mfi_valid: false };
    }

    // 1. VWAP
    let cumPV = 0;
    let cumVol = 0;
    for (const c of candles) {
      const tp = (c.high + c.low + c.close) / 3;
      cumPV += tp * c.volume;
      cumVol += c.volume;
    }
    const vwap = cumVol > 0 ? Math.round(cumPV / cumVol) : 0;

    // 2. RVOL (Relative Volume vs rata-rata 10 bar sebelumnya)
    const last = candles[candles.length - 1];
    const prevSlice = candles.slice(Math.max(0, candles.length - 11), candles.length - 1);
    const avgVol = prevSlice.length > 0
      ? prevSlice.reduce((s, c) => s + c.volume, 0) / prevSlice.length
      : 0;
    const rvol = avgVol > 0 ? Number((last.volume / avgVol).toFixed(2)) : 1;

    // 3. BOP (Balance of Power)
    const hlLast = last.high - last.low;
    const bop = hlLast > 0 ? Number(((last.close - last.open) / hlLast).toFixed(3)) : 0;

    // 4. AD (Accumulation/Distribution) naik sampai penutupan sore
    let ad = 0;
    const adSeries = [];
    for (const c of candles) {
      const hl = c.high - c.low;
      const clv = hl > 0 ? ((c.close - c.low) - (c.high - c.close)) / hl : 0;
      ad += clv * c.volume;
      adSeries.push(ad);
    }
    const n = adSeries.length;
    const adRising = n >= 4 && adSeries[n - 1] > adSeries[n - 2] && adSeries[n - 1] > adSeries[n - 4];

    // 5. MFI 14 (> 50 & menguat sampai penutupan)
    const calcMfiAt = (endIdx, period = 14) => {
      let posMF = 0;
      let negMF = 0;
      const start = Math.max(1, endIdx - period + 1);
      for (let i = start; i <= endIdx; i++) {
        const tpCur = (candles[i].high + candles[i].low + candles[i].close) / 3;
        const tpPrev = (candles[i - 1].high + candles[i - 1].low + candles[i - 1].close) / 3;
        const rmf = tpCur * candles[i].volume;
        if (tpCur > tpPrev) posMF += rmf;
        else if (tpCur < tpPrev) negMF += rmf;
      }
      if (negMF === 0) return 100;
      return Number((100 - (100 / (1 + posMF / negMF))).toFixed(2));
    };

    const mfiNow = candles.length >= 15 ? calcMfiAt(candles.length - 1) : 50;
    const mfiPrev = candles.length >= 16 ? calcMfiAt(candles.length - 2) : 50;
    const mfiValid = mfiNow > 50 && mfiNow >= mfiPrev;

    return { vwap, rvol, bop, ad_rising: adRising, mfi: mfiNow, mfi_valid: mfiValid };
  }

  // Perhitungan Level Dinamis Berbasis ATR14 & Fraksi BEI (Anti-50/53/50)
  function hitungPlanDinamisBEI(hargaEntry, atr14 = 0, mode = "scalping") {
    const rawEntry = pickValidPrice(hargaEntry);
    if (rawEntry <= 1) return null;

    const tick = getFraksiBEI(rawEntry);
    const baseEntry = bulatkanFraksiBEI(rawEntry);

    // Untuk Morning Flow (BPJS), batas maksimum beli pagi memberi ruang +1.5% di atas close agar tidak mudah tertinggal open
    const maxBeliPagi = mode === "morning"
      ? Math.max(baseEntry + tick, bulatkanFraksiBEI(rawEntry * 1.015))
      : baseEntry;

    const pctTp = mode === "morning" ? 0.042 : 0.035;
    const pctSl = mode === "morning" ? 0.020 : 0.018;

    const tpRaw = atr14 > tick
      ? baseEntry + Math.max(atr14 * (mode === "morning" ? 1.45 : 1.30), baseEntry * pctTp)
      : baseEntry * (1 + pctTp);

    const slRaw = atr14 > tick
      ? baseEntry - Math.max(atr14 * (mode === "morning" ? 0.90 : 0.85), baseEntry * pctSl)
      : baseEntry * (1 - pctSl);

    const targetTp = Math.max(baseEntry + tick * 3, bulatkanFraksiBEI(tpRaw));
    let cutLoss = bulatkanFraksiBEI(slRaw);
    if (cutLoss >= baseEntry - tick) {
      cutLoss = Math.max(50, baseEntry - tick * 2);
    }

    const rrRatio = (baseEntry - cutLoss) > 0
      ? Number(((targetTp - baseEntry) / (baseEntry - cutLoss)).toFixed(2))
      : 1.8;

    return {
      entry: baseEntry,
      max_beli_pagi: maxBeliPagi,
      harga_close: rawEntry,
      close: rawEntry,
      prev_close: rawEntry,
      harga_live: rawEntry,
      harga: rawEntry,
      price: rawEntry,
      last_price: rawEntry,
      harga_sekarang: rawEntry,
      target_tp: targetTp,
      tp: targetTp,
      cut_loss: cutLoss,
      sl: cutLoss,
      atr_value: atr14 > 0 ? atr14 : Math.max(tick * 2, Math.round(rawEntry * 0.02)),
      risk_reward_ratio: rrRatio
    };
  }

  function hitungPlanScalpingIntraday(hargaEntry, atr14 = 0) {
    return hitungPlanDinamisBEI(hargaEntry, atr14, "scalping") || {
      entry: 50,
      max_beli_pagi: 50,
      harga_close: 50,
      close: 50,
      prev_close: 50,
      harga_live: 50,
      harga: 50,
      price: 50,
      last_price: 50,
      harga_sekarang: 50,
      target_tp: 53,
      tp: 53,
      cut_loss: 50,
      sl: 50,
      atr_value: 2,
      risk_reward_ratio: 1.5
    };
  }

  // Pencocokan Berita Bergambar dengan Kode Emiten
  function findRelatedNewsForTicker(ticker, newsPool = []) {
    const tk = String(ticker || "").toUpperCase();
    if (!tk || !Array.isArray(newsPool) || newsPool.length === 0) return null;

    const tickerRegex = new RegExp(`\\b${tk}\\b`);
    const matched =
      newsPool.find(n => tickerRegex.test(String(n.title || n.judul || ""))) ||
      newsPool.find(n => Array.isArray(n.insiderInfo?.tickers) && n.insiderInfo.tickers.includes(tk)) ||
      newsPool.find(n => tickerRegex.test(String(n.desc || n.ringkasan || "")));

    if (!matched) return null;
    const judul = matched.title || matched.judul || "";
    const sumber = matched.sumber || "Berita Pasar";
    const rawImg = matched.image || matched.gambar || "";
    return {
      judul,
      sumber,
      waktu: matched.waktu || "Terkini",
      link: matched.link || "",
      gambar: rawImg && !rawImg.startsWith("data:image/svg+xml") ? rawImg : "",
      dampak: matched.dampak || "POSITIF"
    };
  }
  
  // =========================================================================
  // SCORING & READINESS ENGINE MORNING FLOW (STRICT: READY + SCORE >= 80)
  // =========================================================================
function evaluateMorningReadinessAndScore(cand, relatedNews = null) {
    const dom3 = Number(cand.dominasi_top3 || 45);
    const rvol = Number(cand.lonjakan_volume || cand.rvol || 1);
    const chg = Number(cand.persen_naik ?? cand.change_pct ?? 0);
    const valMiliar = Number(cand.nilai_transaksi_miliar || cand.val_miliar || 0);
    const rr = Number(cand.risk_reward_ratio || 1.8);
    const px = pickValidPrice(cand.harga_live, cand.harga_close, cand.close, cand.entry);
    const maxEntry = pickValidPrice(cand.max_beli_pagi, cand.entry, px);
    const openPx = pickValidPrice(cand.harga_open);
    const adRising = cand.ad_rising !== false;
    const mfiVal = Number(cand.mfi ?? 55);
    const mfiOk = mfiVal > 50;

    // 1. Dominasi Pembeli + AD Line Naik (Maks 40 poin)
    let scoreDom = 16;
    if (dom3 >= 52) scoreDom = 34;
    else if (dom3 >= 46) scoreDom = 30;
    else if (dom3 >= 40) scoreDom = 26;
    else if (dom3 >= 35) scoreDom = 22;
    if (adRising) scoreDom = Math.min(40, scoreDom + 6);

    // 2. Relative Volume > 1 & MFI > 50 (Maks 25 poin)
    let scoreVol = 8;
    if (rvol >= 2.8) scoreVol = 20;
    else if (rvol >= 2.0) scoreVol = 17;
    else if (rvol >= 1.4) scoreVol = 14;
    else if (rvol > 1.0) scoreVol = 11;
    if (mfiOk) scoreVol = Math.min(25, scoreVol + 5);

    // 3. Momentum Penutupan Sehat (Maks 20 poin)
    let scoreMom = 10;
    if (chg >= 2.0 && chg <= 7.5) scoreMom = 20;
    else if (chg > 7.5 && chg <= 10.5) scoreMom = 16;
    else if (chg >= 1.2 && chg < 2.0) scoreMom = 15;
    else if (chg > 10.5) scoreMom = 8;

    // 4. Likuiditas, Risk-Reward & Katalis Berita (Maks 15 poin)
    let scoreExtra = 6;
    if (valMiliar >= 20) scoreExtra += 4;
    else if (valMiliar >= 8) scoreExtra += 2;
    if (rr >= 1.8) scoreExtra += 3;
    if (relatedNews && relatedNews.dampak !== "GUNCANGAN") scoreExtra += 2;
    scoreExtra = Math.min(15, scoreExtra);

    const calcScore = Math.min(100, Math.round(scoreDom + scoreVol + scoreMom + scoreExtra));
    const hasPostObComposite = Number(cand.skor_final || 0) > 0;
    const totalScore = hasPostObComposite ? Math.round(Number(cand.skor_final)) : calcScore;

    const existingSinyal = String(cand.sinyal || "").toUpperCase();
    const isRejectedByOb = ["FILTER OB DITAHAN", "BATAL ORDERBOOK", "GAP MELEBIHI AREA", "LEWATI GAP"].includes(existingSinyal);
    const isDowngradedByOb = hasPostObComposite && existingSinyal === "WATCHLIST";
    const isPreOpenRadar = !hasPostObComposite && (existingSinyal === "RADAR PRE-OPEN" || existingSinyal === "WATCHLIST PAGI" || isPreOpeningWindowWIB());

    const gapOk = openPx > 1 ? openPx <= maxEntry : String(cand.status_gap || "") !== "LEWATI GAP";
    const liveOk = !isRejectedByOb && !isDowngradedByOb && String(cand.status_live_tpsl || "") !== "HIT SL" && String(cand.status_live_tpsl || "") !== "BATAS RISIKO";
    const isReady = px >= 50 && totalScore >= MORNING_MIN_SCORE && adRising && mfiOk && gapOk && liveOk;
    const isPriority = isReady && totalScore >= MORNING_PRIORITY_SCORE;

    let resolvedSinyal = isReady ? "MORNING FLOW" : "WATCHLIST";
    if (isRejectedByOb) {
      resolvedSinyal = existingSinyal;
    } else if (isPreOpenRadar && isReady) {
      resolvedSinyal = "RADAR PRE-OPEN";
    } else if (existingSinyal === "MORNING FLOW" || existingSinyal === "VALID BPJS") {
      resolvedSinyal = isReady ? existingSinyal : "WATCHLIST";
    }

    const probLabel = isRejectedByOb
      ? `FILTERED OB (${totalScore}/100)`
      : isDowngradedByOb
        ? `WATCHLIST OB (${totalScore}/100)`
        : isPreOpenRadar && isReady
          ? `RADAR OB • SCORE ${totalScore}/100`
          : isReady
            ? `READY • SCORE ${totalScore}/100`
            : `FILTERED (${totalScore}/100)`;

    return {
      score_sinyal: totalScore,
      skor_broksum: Number(cand.skor_broksum || calcScore),
      ...(hasPostObComposite ? { skor_final: totalScore } : {}),
      status_ready: isReady ? "READY" : "WAIT",
      sinyal: resolvedSinyal,
      probabilitas_label: probLabel,
      is_priority: isPriority,
    tier: isPriority ? "PRIORITY" : (isReady ? "READY" : "BELOW_MIN"),
      ...(relatedNews ? { berita_terkait: relatedNews, berita_gambar: relatedNews.gambar } : {})
    };
  }
  
  // =========================================================================
  // SCORING & READINESS ENGINE INTRADAY (STRICT: HANYA READY + SCORE >= 80)
  // =========================================================================
  function evaluateIntradayReadinessAndScore(cand, relatedNews = null) {
    const rvol = Number(cand.lonjakan_volume || cand.rvol || 1);
    const chg = Number(cand.persen_live ?? cand.persen_naik ?? cand.change_pct ?? 0);
    const valMiliar = Number(cand.nilai_transaksi_miliar || cand.val_miliar || 0);
    const px = pickValidPrice(cand.harga_live, cand.harga, cand.price, cand.harga_close, cand.close, cand.entry);
    const vwap = pickValidPrice(cand.vwap, px);
    const aboveVwap = vwap > 0 ? px >= vwap : true;
    const distFromVwapPct = vwap > 0 ? ((px - vwap) / vwap) * 100 : 0;
    const bopVal = Number(cand.bop ?? 0.15);
    const bopOk = bopVal >= 0;
    const rvolOk = rvol > 1.0;

    // 1. Relative Volume Intraday > 1.0 (Maks 35 poin)
    let scoreVol = 10;
    if (rvol >= 3.2) scoreVol = 35;
    else if (rvol >= 2.4) scoreVol = 30;
    else if (rvol >= 1.8) scoreVol = 25;
    else if (rvol > 1.0) scoreVol = 19;

    // 2. Harga di Atas VWAP (Maks 25 poin)
    let scoreVwap = 6;
    if (aboveVwap && distFromVwapPct >= 0 && distFromVwapPct <= 2.5) scoreVwap = 25;
    else if (aboveVwap && distFromVwapPct > 2.5 && distFromVwapPct <= 4.5) scoreVwap = 19;
    else if (aboveVwap) scoreVwap = 14;

    // 3. Balance of Power (BOP > 0) & Momentum Intraday (Maks 25 poin)
    let scoreMom = 8;
    if (chg >= 2.0 && chg <= 7.5) scoreMom = 19;
    else if (chg > 7.5 && chg <= 9.5) scoreMom = 14;
    else if (chg >= 1.2 && chg < 2.0) scoreMom = 13;
    else if (chg > 9.5) scoreMom = 7;
    if (bopVal >= 0.35) scoreMom = Math.min(25, scoreMom + 6);
    else if (bopOk) scoreMom = Math.min(25, scoreMom + 4);

    // 4. Likuiditas & Katalis Berita (Maks 15 poin)
    let scoreLiq = 6;
    if (valMiliar >= 25) scoreLiq += 6;
    else if (valMiliar >= 10) scoreLiq += 4;
    if (relatedNews && relatedNews.dampak !== "GUNCANGAN") scoreLiq += 3;
    scoreLiq = Math.min(15, scoreLiq);

    const totalScore = Math.min(99, Math.round(scoreVol + scoreVwap + scoreMom + scoreLiq));
    const liveOk = String(cand.status_live_tpsl || "") !== "HIT SL";
    const notOverextended = chg <= 9.5;

    const isReady = px >= 50 && totalScore >= MIN_HIGH_SCORE && aboveVwap && rvolOk && bopOk && notOverextended && liveOk;

    return {
      score_sinyal: totalScore,
      status_ready: isReady ? "READY" : "WAIT",
      sinyal: totalScore >= 88 ? "HOT BREAKOUT" : "SCALP READY",
      probabilitas_label: isReady ? `READY • SCORE ${totalScore}/100` : `FILTERED (${totalScore}/100)`,
      ...(relatedNews ? { berita_terkait: relatedNews, berita_gambar: relatedNews.gambar } : {})
    };
  }
  
  // Tarik data harian (1mo) + ATR14 + intraday real-time (1d/5m)
  // Tarik data harian (1mo) + ATR14 + AD + MFI14 + intraday real-time (1d/5m) + VWAP + BOP
  async function fetchLiveStockData(ticker, fallbackClose = 0) {
    const sym = encodeURIComponent(ticker + ".JK");
    const headers = { ...BROWSER_HEADERS, "Accept": "application/json" };

    const [dailyRes, intraRes] = await Promise.all([
      fetchWithTimeout(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=1mo&interval=1d`, { headers }, 10000)
        .then(r => r.json())
        .catch(() => null),
      fetchWithTimeout(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=1d&interval=5m`, { headers }, 10000)
        .then(r => r.json())
        .catch(() => null)
    ]);

    const d0 = dailyRes?.chart?.result?.[0];
    const dMeta = d0?.meta || {};
    const dQuote = d0?.indicators?.quote?.[0] || {};
    const rawDOpens = dQuote.open || [];
    const rawDHighs = dQuote.high || [];
    const rawDLows = dQuote.low || [];
    const rawDCloses = dQuote.close || [];
    const rawDVols = dQuote.volume || [];

    const dailyCandles = [];
    for (let i = 0; i < rawDCloses.length; i++) {
      const c = Number(rawDCloses[i] || 0);
      const o = Number(rawDOpens[i] || c);
      const h = Number(rawDHighs[i] || c);
      const l = Number(rawDLows[i] || c);
      const v = Number(rawDVols[i] || 0);
      if (c >= 50 && h >= l) {
        dailyCandles.push({ open: o, high: h, low: l, close: c, volume: v });
      }
    }
    const recentDaily = dailyCandles.slice(-24);
    const dailyCloses = recentDaily.map(c => Math.round(c.close));
    const dailyHighs = recentDaily.map(c => Math.round(c.high));
    const dailyLows = recentDaily.map(c => Math.round(c.low));

    const atr14 = computeATR14(dailyHighs, dailyLows, dailyCloses);
    const dailyInd = computeAdvancedIndicators(recentDaily);

    const wibNow = getWIBParts();
    const todayWIB = getWIBDateStr();
    const isWeekday = wibNow.dayOfWeek >= 1 && wibNow.dayOfWeek <= 5;
    const isAfterOpen = isWeekday && wibNow.hour >= 9;

    const i0 = intraRes?.chart?.result?.[0];
    const iMeta = i0?.meta || {};
    const iTimestamps = i0?.timestamp || [];
    const iOpens = i0?.indicators?.quote?.[0]?.open || [];
    const iCloses = i0?.indicators?.quote?.[0]?.close || [];
    const iHighs = i0?.indicators?.quote?.[0]?.high || [];
    const iLows = i0?.indicators?.quote?.[0]?.low || [];
    const iVolumes = i0?.indicators?.quote?.[0]?.volume || [];

    const todayIntraday = [];
    let firstCandleOpenToday = 0;
    let highToday = 0;
    let lowToday = 0;
    let intraCumPV = 0;
    let intraCumVol = 0;

    for (let idx = 0; idx < iTimestamps.length; idx++) {
      const candleDateObj = new Date(iTimestamps[idx] * 1000);
      const tsDate = getWIBDateStr(candleDateObj);
      if (tsDate !== todayWIB) continue;

      const cClose = Number(iCloses[idx] || 0);
      const cOpen = Number(iOpens[idx] || 0);
      const cHigh = Number(iHighs[idx] || 0);
      const cLow = Number(iLows[idx] || 0);
      const cVol = Number(iVolumes[idx] || 0);

      if (firstCandleOpenToday <= 0 && cOpen >= 50) {
        firstCandleOpenToday = Math.round(cOpen);
      }
      if (cHigh > highToday && cHigh >= 50) highToday = Math.round(cHigh);
      if (cLow >= 50 && (lowToday === 0 || cLow < lowToday)) lowToday = Math.round(cLow);

      if (cClose >= 50) {
        if (cVol > 0) {
          const tp = ((cHigh >= 50 ? cHigh : cClose) + (cLow >= 50 ? cLow : cClose) + cClose) / 3;
          intraCumPV += tp * cVol;
          intraCumVol += cVol;
        }
        const pTime = getWIBParts(candleDateObj);
        const jamStr = `${String(pTime.hour).padStart(2, "0")}.${String(pTime.minute).padStart(2, "0")}`;
        todayIntraday.push({
          time: jamStr,
          ts: iTimestamps[idx],
          price: Math.round(cClose)
        });
      }
    }

    const metaMarketDate = iMeta.regularMarketTime
      ? getWIBDateStr(new Date(iMeta.regularMarketTime * 1000))
      : "";
    const hasTodaySession = isAfterOpen && (todayIntraday.length > 0 || metaMarketDate === todayWIB);

    const safeFallback = pickValidPrice(
      fallbackClose,
      dailyCloses[dailyCloses.length - 1],
      dMeta.regularMarketPrice,
      iMeta.regularMarketPrice,
      iMeta.chartPreviousClose,
      iMeta.previousClose,
      dMeta.chartPreviousClose,
      dMeta.previousClose
    );

    let hargaOpen = null;
    let hargaLive = safeFallback;

    if (hasTodaySession) {
      const rawOpen = pickValidPrice(iMeta.regularMarketOpen, firstCandleOpenToday);
      if (rawOpen >= 50) hargaOpen = rawOpen;

      const rawLive = pickValidPrice(
        iMeta.regularMarketPrice,
        todayIntraday.length > 0 ? todayIntraday[todayIntraday.length - 1].price : 0,
        safeFallback
      );
      if (rawLive >= 50) hargaLive = rawLive;
    } else {
      const latestMarketPx = pickValidPrice(
        iMeta.regularMarketPrice,
        dMeta.regularMarketPrice,
        dailyCloses[dailyCloses.length - 1],
        safeFallback
      );
      if (latestMarketPx >= 50) hargaLive = latestMarketPx;
    }

    const basePrev = pickValidPrice(
      fallbackClose,
      iMeta.chartPreviousClose,
      iMeta.previousClose,
      dMeta.chartPreviousClose,
      dMeta.previousClose,
      dailyCloses.length >= 2 ? dailyCloses[dailyCloses.length - 2] : 0,
      hargaLive
    );

    const prevDailyClose = dailyCloses.length >= 2 ? dailyCloses[dailyCloses.length - 2] : 0;
    let prevCloseForPct = pickValidPrice(
      hasTodaySession ? iMeta.chartPreviousClose : 0,
      hasTodaySession ? iMeta.previousClose : 0,
      !hasTodaySession ? prevDailyClose : 0,
      iMeta.chartPreviousClose,
      iMeta.previousClose,
      prevDailyClose,
      fallbackClose,
      hargaLive
    );

    if (!hasTodaySession && prevCloseForPct === hargaLive && prevDailyClose >= 50 && prevDailyClose !== hargaLive) {
      prevCloseForPct = prevDailyClose;
    }

    const persenLive = prevCloseForPct >= 50 && hargaLive >= 50
      ? Number((((hargaLive - prevCloseForPct) / prevCloseForPct) * 100).toFixed(2))
      : 0;

    // Hitung VWAP intraday & BOP sesi berjalan (fallback ke BOP harian saat bursa tutup)
    const vwapIntraday = intraCumVol > 0 ? Math.round(intraCumPV / intraCumVol) : dailyInd.vwap;
    const sessionOpen = hargaOpen || firstCandleOpenToday;
    const sessionRange = highToday - lowToday;
    const bopLive = (hasTodaySession && sessionOpen >= 50 && sessionRange > 0)
      ? Number(((hargaLive - sessionOpen) / sessionRange).toFixed(3))
      : dailyInd.bop;
    const atrPct = hargaLive > 0 && atr14 > 0
      ? Number(((atr14 / hargaLive) * 100).toFixed(2))
      : 0;

    let combinedSeries = [...dailyCloses];
    if (todayIntraday.length > 0) {
      const intraPrices = todayIntraday.slice(-24).map(p => p.price);
      combinedSeries = [...dailyCloses.slice(-16), ...intraPrices];
    } else if (hargaLive >= 50 && combinedSeries.length > 0) {
      combinedSeries[combinedSeries.length - 1] = hargaLive;
    }

    return {
      has_today_session: hasTodaySession,
      harga_open: hargaOpen,
      harga_live: hargaLive,
      harga_close: basePrev >= 50 ? basePrev : hargaLive,
      persen_live: persenLive,
      high_today: highToday >= 50 ? highToday : hargaLive,
      low_today: lowToday >= 50 ? lowToday : hargaLive,
      atr_value: atr14,
      atr_pct: atrPct,
      vwap_intraday: vwapIntraday,
      bop: bopLive,
      ad_rising: dailyInd.ad_rising,
      mfi: dailyInd.mfi,
      mfi_valid: dailyInd.mfi_valid,
      riwayat_harga: combinedSeries.length >= 2 ? combinedSeries : null,
      intraday_series: todayIntraday.slice(-40),
      live_updated_wib: formatJamWIB()
    };
  }
  
  function evaluateGapAndLiveStatus(sig, liveInfo, mode = "morning") {
    const closePrev = pickValidPrice(
      sig.harga_close,
      sig.close,
      sig.prev_close,
      sig.previous_close,
      liveInfo?.harga_close,
      sig.vwap,
      sig.entry
    );
    const livePx = pickValidPrice(
      liveInfo?.harga_live,
      sig.harga_live,
      sig.harga,
      sig.price,
      closePrev,
      sig.vwap
    );
    const validClose = closePrev >= 50 ? closePrev : livePx;
    const atrVal = Number(liveInfo?.atr_value || sig.atr_value || 0);

    let maxEntry = pickValidPrice(sig.max_beli_pagi, sig.entry, validClose);
    let tp = pickValidPrice(sig.target_tp, sig.tp);
    let sl = pickValidPrice(sig.cut_loss, sig.sl);

    // Self-healing jika level teknikal lama terkunci di 50 / 53 / 50 padahal harga saham > 50
    if (livePx > 50 && (maxEntry <= 50 || tp <= 53 || sl <= 50)) {
      const rebuiltPlan = hitungPlanDinamisBEI(livePx, atrVal, mode);
      if (rebuiltPlan) {
        maxEntry = rebuiltPlan.max_beli_pagi;
        tp = rebuiltPlan.target_tp;
        sl = rebuiltPlan.cut_loss;
      }
    }

    const openPx = pickValidPrice(liveInfo?.harga_open, sig.harga_open);
    const highPx = pickValidPrice(liveInfo?.high_today, livePx);
    const lowPx = pickValidPrice(liveInfo?.low_today, livePx);
    const sinyalUpper = String(sig.sinyal || "").toUpperCase();

    const isPreOpenWatch = sinyalUpper === "WATCHLIST PAGI" || sinyalUpper === "RADAR PRE-OPEN";
    const isRejectedByOb = sinyalUpper === "BATAL ORDERBOOK" || sinyalUpper === "FILTER OB DITAHAN" || sinyalUpper === "LEWATI GAP" || sinyalUpper === "GAP MELEBIHI AREA";

    let statusGap = sig.status_gap || (isPreOpenWatch ? "MENUNGGU OB 09:01" : "MENUNGGU OPEN 09:00");
    let selisihGapPersen = Number(sig.selisih_gap_persen || 0);

    if (!isPreOpenWatch && !isRejectedByOb && openPx >= 50 && validClose >= 50) {
      selisihGapPersen = Number((((openPx - validClose) / validClose) * 100).toFixed(2));
      statusGap = openPx <= maxEntry ? "LAYAK BELI" : "LEWATI GAP";
    }

    const isRejected = isRejectedByOb || statusGap === "LEWATI GAP";
    const prevStatus = String(sig.status_live_tpsl || sig.status || "").toUpperCase();
    let statusLiveTpsl = isPreOpenWatch ? "RADAR PRE-OPEN" : (isRejected ? (statusGap === "LEWATI GAP" ? "LEWATI GAP" : sinyalUpper) : "MENUNGGU SESI");

    if (prevStatus === "HIT TP" || prevStatus === "HIT SL") {
      statusLiveTpsl = prevStatus;
    } else if (!isPreOpenWatch && !isRejected && (openPx >= 50 || livePx >= 50)) {
      if (tp >= 50 && (highPx >= tp || livePx >= tp)) statusLiveTpsl = "HIT TP";
      else if (sl >= 50 && ((lowPx >= 50 && lowPx <= sl) || (livePx >= 50 && livePx <= sl))) statusLiveTpsl = "HIT SL";
      else if (openPx >= 50) statusLiveTpsl = "LIVE MARKET";
    }

    return {
      harga_open: openPx >= 50 ? openPx : null,
      harga_live: livePx,
      harga: livePx,
      price: livePx,
      last_price: livePx,
      harga_sekarang: livePx,
      harga_close: validClose,
      close: validClose,
      prev_close: validClose,
      entry: maxEntry,
      max_beli_pagi: maxEntry,
      target_tp: tp,
      tp: tp,
      cut_loss: sl,
      sl: sl,
      ...(atrVal > 0 ? { atr_value: atrVal } : {}),
      persen_live: liveInfo?.persen_live ?? sig.persen_naik ?? 0,
      persen_naik: liveInfo?.persen_live ?? sig.persen_naik ?? 0,
      selisih_gap_persen: selisihGapPersen,
      status_gap: statusGap,
      status_live_tpsl: statusLiveTpsl,
      live_updated_wib: liveInfo?.live_updated_wib || formatJamWIB(),
      ...(liveInfo?.riwayat_harga ? { riwayat_harga: liveInfo.riwayat_harga } : {}),
      ...(Array.isArray(liveInfo?.intraday_series) ? { intraday_series: liveInfo.intraday_series } : {})
    };
  }

  async function archiveHitScalpingToHistory(todayStr, hitItems) {
    if (!Array.isArray(hitItems) || hitItems.length === 0) return;
    try {
      const histToday = await fbGet(`bpjs_history/${todayStr}`, 9000).catch(() => null);

      const baseHist = histToday && typeof histToday === "object"
        ? histToday
        : {
            tanggal_bursa: todayStr,
            updated_at: new Date().toISOString(),
            daftar_sinyal: []
          };

      const existingList = Array.isArray(baseHist.daftar_sinyal) ? [...baseHist.daftar_sinyal] : [];
      const existingScalpList = Array.isArray(baseHist.scalping_sinyal) ? [...baseHist.scalping_sinyal] : [];

      for (const item of hitItems) {
        const tk = String(item.ticker || "").toUpperCase();
        if (!tk) continue;

        const st = String(item.status_live_tpsl || item.status || "").toUpperCase();
        const isTp = st === "HIT TP";
        const hasilText = isTp ? "KENA TP (PROFIT)" : "KENA SL (CUT LOSS)";
        const exitPx = isTp
          ? pickValidPrice(item.target_tp, item.tp, item.harga_live)
          : pickValidPrice(item.cut_loss, item.sl, item.harga_live);
        const validClose = pickValidPrice(item.harga_close, item.entry, item.close, item.harga_live);

        const archivedEntry = {
          ...item,
          ticker: tk,
          tipe_sinyal: "SCALPING",
          sinyal: item.sinyal || "SCALPING INTRADAY",
          tanggal_call: item.tanggal_call || todayStr,
          jam_call: item.jam_call || formatJamWIB(),
          harga_close: validClose,
          max_beli_pagi: pickValidPrice(item.max_beli_pagi, item.entry, validClose),
          target_tp: pickValidPrice(item.target_tp, item.tp),
          cut_loss: pickValidPrice(item.cut_loss, item.sl),
          status_live_tpsl: st,
          hasil: hasilText,
          harga_exit: exitPx,
          tgl_exit: todayStr,
          archived_at_wib: formatJamWIB()
        };

        const idxMain = existingList.findIndex(x => String(x?.ticker || "").toUpperCase() === tk && x?.tipe_sinyal === "SCALPING");
        if (idxMain >= 0) existingList[idxMain] = archivedEntry;
        else existingList.unshift(archivedEntry);

        const idxScalp = existingScalpList.findIndex(x => String(x?.ticker || "").toUpperCase() === tk);
        if (idxScalp >= 0) existingScalpList[idxScalp] = archivedEntry;
        else existingScalpList.unshift(archivedEntry);
      }

      await fbWrite(`bpjs_history/${todayStr}`, "PATCH", {
        tanggal_bursa: todayStr,
        updated_at: new Date().toISOString(),
        daftar_sinyal: existingList,
        scalping_sinyal: existingScalpList
      });
      console.log(`Arsip Riwayat Scalping: ${hitItems.map(x => `${x.ticker} (${x.status_live_tpsl})`).join(", ")} dipindahkan ke bpjs_history/${todayStr}.`);
    } catch (e) {
      console.warn("Gagal mengarsipkan HIT TP/SL Scalping ke bpjs_history:", e.message);
    }
  }

  // =========================================================================
  // MODUL 1: MORNING FLOW SCANNER (BPJS_SIGNALS + FUNNEL 15 -> 5)
  // Menyiapkan kandidat RADAR PRE-OPEN sebelum 09:01 WIB agar dievaluasi Order Book
  // =========================================================================
  async function runMorningFlowScan(targetEod, macroResult, newsPool = [], forceOverwrite = false) {
    try {
     const bpjsOld = await fbGet(PUBLIC_BPJS_NODE, 10000).catch(() => null);
    const existingSignals = Array.isArray(bpjsOld?.daftar_sinyal) ? bpjsOld.daftar_sinyal.filter(Boolean) : [];
    const hasValidExistingForEod =
      bpjsOld?.tanggal_bursa === targetEod &&
      existingSignals.length > 0 &&
      (bpjsOld?.locked === true || existingSignals.some(s => pickValidPrice(s.harga_live, s.harga_close, s.entry) > 50));

      if (!forceOverwrite && isMorningObWatcherWindowWIB()) {
        console.log("Window 08:53–09:02 WIB aktif (Morning OB Watcher): runMorningFlowScan dilewati agar tidak menimpa hasil Order Book.");
        return hasValidExistingForEod;
      }

      if (hasValidExistingForEod && !forceOverwrite) {
        console.log(`Morning Flow untuk EOD ${targetEod} sudah tersedia (${existingSignals.length} emiten).`);
        return true;
      }

      const tvRes = await fetchWithTimeout("https://scanner.tradingview.com/indonesia/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...BROWSER_HEADERS },
        body: JSON.stringify({
          filter: [
            { left: "Value.Traded", operation: "in_range", right: [8000000000, 1000000000000] },
            { left: "change", operation: "in_range", right: [1.0, 12.0] },
            { left: "relative_volume_10d_calc", operation: "greater", right: 1.35 },
            { left: "close", operation: "in_range", right: [60, 15000] }
          ],
          symbols: { query: { types: ["stock"] }, tickers: [] },
          columns: ["name", "close", "change", "Value.Traded", "relative_volume_10d_calc", "VWAP", "high", "low"],
          sort: { sortBy: "relative_volume_10d_calc", sortOrder: "desc" },
          range: [0, 30]
        })
      }, 12000).then(r => r.json()).catch(() => ({ data: [] }));

      const rawRows = (tvRes.data || [])
        .map(r => {
          const d = r.d || [];
          const closePx = Math.round(Number(d[1] || 0));
          const highPx = Math.round(Number(d[6] || closePx));
          const lowPx = Math.round(Number(d[7] || closePx));
          const rangeHl = Math.max(1, highPx - lowPx);
          const closeStrength = Math.min(1, Math.max(0, (closePx - lowPx) / rangeHl));
          const rvolVal = Number((d[4] || 1).toFixed(2));
          const estDomTop3 = Math.min(68, Math.max(38, Math.round(36 + closeStrength * 18 + Math.min(14, rvolVal * 4))));

          return {
            ticker: String(d[0] || "").toUpperCase(),
            harga_close: closePx,
            persen_naik: Number((d[2] || 0).toFixed(2)),
            nilai_transaksi_miliar: Number(((d[3] || 0) / 1e9).toFixed(2)),
            lonjakan_volume: rvolVal,
            vwap: Math.round(Number(d[5] || closePx)) || closePx,
            dominasi_top3: estDomTop3
          };
        })
        .filter(item => item.ticker && item.harga_close >= 55);

      if (rawRows.length === 0) {
        await logSystemError(
          "WARNING",
          "MORNING_FLOW",
          "Scanner kandidat Morning Flow tidak mengembalikan data emiten",
          "Periksa konektivitas ke scanner.tradingview.com."
        );
        return false;
      }

      const funnelTop15 = rawRows.slice(0, 15).map(c => ({
        ticker: c.ticker,
        harga_close: c.harga_close,
        persen_naik: c.persen_naik,
        nilai_transaksi_miliar: c.nilai_transaksi_miliar,
        lonjakan_volume: c.lonjakan_volume,
        keterangan: `RVOL ${c.lonjakan_volume}x • Est. HAKA ${c.dominasi_top3}%`
      }));

      const preOpenMode = isPreOpeningWindowWIB();
    const trendMap = {};
    const readyMorningList = [];

    for (const cand of rawRows) {
      if (readyMorningList.length >= 6) break;
        const liveInfo = await fetchLiveStockData(cand.ticker, cand.harga_close);
        const refPx = pickValidPrice(liveInfo.harga_close, cand.harga_close, liveInfo.harga_live);
        if (refPx < 55) continue;

        const plan = hitungPlanDinamisBEI(refPx, liveInfo.atr_value, "morning");
        if (!plan) continue;

        const relatedNews = findRelatedNewsForTicker(cand.ticker, newsPool);
        const livePx = pickValidPrice(liveInfo.harga_live, refPx);

        const draftSignal = {
          ticker: cand.ticker,
          tanggal_call: targetEod,
          jam_call: formatJamWIB(),
          ...plan,
          harga_open: liveInfo.harga_open,
          harga_live: livePx,
          harga: livePx,
          price: livePx,
          last_price: livePx,
          harga_sekarang: livePx,
          harga_close: refPx,
          close: refPx,
          prev_close: refPx,
          persen_naik: cand.persen_naik,
          persen_live: liveInfo.persen_live || cand.persen_naik,
          lonjakan_volume: cand.lonjakan_volume,
          nilai_transaksi_miliar: cand.nilai_transaksi_miliar,
          dominasi_top3: cand.dominasi_top3,
          vwap: pickValidPrice(cand.vwap, refPx),
          ad_rising: liveInfo.ad_rising,
          mfi: liveInfo.mfi,
          mfi_valid: liveInfo.mfi_valid,
          bop: liveInfo.bop,
          atr_pct: liveInfo.atr_pct,
          sinyal: preOpenMode ? "RADAR PRE-OPEN" : "MORNING FLOW",
          status_gap: preOpenMode
            ? "MENUNGGU OB 09:01"
            : (liveInfo.harga_open ? (liveInfo.harga_open <= plan.max_beli_pagi ? "LAYAK BELI" : "LEWATI GAP") : "MENUNGGU OPEN 09:00"),
          status_live_tpsl: preOpenMode ? "RADAR PRE-OPEN" : (liveInfo.harga_open ? "LIVE MARKET" : "MENUNGGU SESI"),
          live_updated_wib: liveInfo.live_updated_wib,
          ...(liveInfo.riwayat_harga ? { riwayat_harga: liveInfo.riwayat_harga } : {}),
          ...(Array.isArray(liveInfo.intraday_series) ? { intraday_series: liveInfo.intraday_series } : {})
        };

        const readiness = evaluateMorningReadinessAndScore(draftSignal, relatedNews);
        if (readiness.status_ready !== "READY" || readiness.score_sinyal < MORNING_MIN_SCORE) {
          continue;
        }

        const gapIsOk = draftSignal.status_gap !== "LEWATI GAP";
        const obData = await fetchStockbitOrderbookFlow(cand.ticker, gapIsOk);
        if (obData?.ob_konfirmasi === "DITAHAN") {
          continue;
        }

        readyMorningList.push({
          ...draftSignal,
          ...readiness,
          ...(obData || {}),
          skor_broksum: readiness.score_sinyal,
          sumber_data: obData ? "stockbit" : "est.",
          detail_sumber: obData
            ? obData.detail_sumber
            : { harga: "publik", volume: "publik", gap: "publik", orderbook: "est.", haka: "est.", broksum: "est." },
          fitur_tren: trendMap[cand.ticker] || null,
          alasan: `[${obData ? obData.ob_label : (preOpenMode ? "RADAR OB" : "READY")}] AD Line naik, MFI14 ${liveInfo.mfi} (>50), RVOL ${cand.lonjakan_volume}x, ATR14 Rp ${plan.atr_value.toLocaleString("id-ID")} (${liveInfo.atr_pct}%, RR ${plan.risk_reward_ratio}x).`,
          alasan_admin: `[${obData ? obData.ob_label : (preOpenMode ? "RADAR OB" : "READY")} • Score ${readiness.score_sinyal}/100] AD Line naik, MFI14 ${liveInfo.mfi} (>50), RVOL ${cand.lonjakan_volume}x, ATR14 Rp ${plan.atr_value.toLocaleString("id-ID")} (${liveInfo.atr_pct}%, RR ${plan.risk_reward_ratio}x).`
        });
      }

      readyMorningList.sort((a, b) => (b.score_sinyal || 0) - (a.score_sinyal || 0));
      const finalMorning = readyMorningList.slice(0, 5);

      if (finalMorning.length === 0) {
        console.warn(`Morning Flow: 0 emiten lolos filter ketat READY + Score >= ${MORNING_MIN_SCORE}.`);
        return false;
      }

      if (isMorningObWatcherWindowWIB()) {
        console.log("Window 08:53–09:02 WIB aktif tepat sebelum simpan: write Morning Flow dibatalkan.");
        return hasValidExistingForEod;
      }

      const nowIso = new Date().toISOString();
      const alasanSeleksiPublik = `Menyaring ${funnelTop15.length} saham likuid BEI menjadi ${finalMorning.length} kandidat Morning Flow berstatus ${preOpenMode ? "RADAR PRE-OPEN" : "READY"} berdasarkan dominasi beli, relative volume, dan level ATR14 dinamis.`;
      const alasanSeleksiAdmin = `Seleksi Morning: ${finalMorning.length} dari ${funnelTop15.length} emiten lolos skor >= ${MORNING_MIN_SCORE} (Prioritas >= ${MORNING_PRIORITY_SCORE}).`;
      const isMacroShock = false;
      const publicMorning = finalMorning.map(stripPublicScores);

      const publicBpjsPayload = {
        tanggal_bursa: targetEod,
        updated_at: nowIso,
        locked: true,
        locked_at: nowIso,
        block_signals: isMacroShock,
        shock_halt: isMacroShock,
        shock_level: isMacroShock ? "EXTREME" : "NORMAL",
        daftar_sinyal: publicMorning,
        funnel_tahap1: funnelTop15,
        alasan_seleksi_ai: alasanSeleksiPublik
      };
      const adminBpjsPayload = {
        tanggal_bursa: targetEod,
        updated_at: nowIso,
        locked: true,
        locked_at: nowIso,
        min_score_required: MORNING_MIN_SCORE,
        priority_score_required: MORNING_PRIORITY_SCORE,
        filter_policy: `MORNING_MIN_${MORNING_MIN_SCORE}_PRIORITY_${MORNING_PRIORITY_SCORE}`,
        daftar_sinyal: finalMorning.map(x => ({ ...x, alasan: x.alasan_admin || x.alasan })),
        funnel_tahap1: funnelTop15,
        alasan_seleksi_ai: alasanSeleksiAdmin
      };

      await Promise.all([
        fbWrite(PUBLIC_BPJS_NODE, "PUT", publicBpjsPayload),
        fbWrite(ADMIN_BPJS_NODE, "PUT", adminBpjsPayload)
      ]);

      const histNode = await fbGet(`bpjs_history/${targetEod}`, 8000).catch(() => null);
      const preservedScalp = Array.isArray(histNode?.daftar_sinyal)
        ? histNode.daftar_sinyal.filter(x => x && x.tipe_sinyal === "SCALPING")
        : [];
      await fbWrite(`bpjs_history/${targetEod}`, "PATCH", {
        tanggal_bursa: targetEod,
        updated_at: nowIso,
        daftar_sinyal: [...publicMorning, ...preservedScalp]
      });

      console.log(`SUKSES FIREBASE: ${finalMorning.length} sinyal Morning Flow terkunci (Min ${MORNING_MIN_SCORE} / Prioritas ${MORNING_PRIORITY_SCORE}) untuk EOD ${targetEod}.`);
      return true;
    } catch (e) {
      console.warn("runMorningFlowScan gagal:", e.message);
      await logSystemError("WARNING", "MORNING_FLOW", "Gagal memindai kandidat Morning Flow", e.message);
      return false;
    }
  }

  // Scan kandidat baru Intraday Momentum: HANYA meloloskan yang READY + Score >= MIN_HIGH_SCORE (80)
  async function scanFreshScalpingCandidates(excludeTickersSet, neededCount = 5, newsPool = []) {
    if (neededCount <= 0) return [];
    try {
      const res = await fetchWithTimeout("https://scanner.tradingview.com/indonesia/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...BROWSER_HEADERS },
        body: JSON.stringify({
          filter: [
            { left: "Value.Traded", operation: "in_range", right: [10000000000, 800000000000] },
            { left: "change", operation: "in_range", right: [1.8, 9.5] },
            { left: "relative_volume_10d_calc", operation: "greater", right: 1.6 },
            { left: "close", operation: "in_range", right: [60, 10000] }
          ],
          symbols: { query: { types: ["stock"] }, tickers: [] },
          columns: ["name", "close", "change", "Value.Traded", "relative_volume_10d_calc", "VWAP"],
          sort: { sortBy: "relative_volume_10d_calc", sortOrder: "desc" },
          range: [0, 30]
        })
      }, 12000)
        .then(async r => {
          if (!r.ok) {
            await logSystemError("WARNING", "SCALPING", `TradingView scanner HTTP ${r.status}`, "Gagal mengambil kandidat scalping.");
            return { data: [] };
          }
          return r.json();
        })
        .catch(async e => {
          await logSystemError("WARNING", "SCALPING", "TradingView scanner gagal diakses", e?.message || String(e));
          return { data: [] };
        });

      const rawRows = (res.data || [])
        .map(r => {
          const closePx = Math.round(Number(r.d?.[1] || 0));
          const vwapPx = r.d?.[5] ? Math.round(Number(r.d[5])) : 0;
          return {
            ticker: String(r.d?.[0] || "").toUpperCase(),
            close: closePx,
            change_pct: Number((r.d?.[2] || 0).toFixed(2)),
            val_miliar: Number(((r.d?.[3] || 0) / 1e9).toFixed(2)),
            rvol: Number((r.d?.[4] || 1).toFixed(2)),
            vwap: vwapPx >= 50 ? vwapPx : closePx
          };
        })
        .filter(item => item.ticker && item.close >= 55 && !excludeTickersSet.has(item.ticker));

      const freshList = [];
      for (const cand of rawRows) {
        if (freshList.length >= neededCount) break;
        const liveInfo = await fetchLiveStockData(cand.ticker, cand.close);
        const refPx = pickValidPrice(liveInfo.harga_live, cand.close, cand.vwap);
        if (refPx < 55) continue;

        const plan = hitungPlanScalpingIntraday(refPx, liveInfo.atr_value);
        const relatedNews = findRelatedNewsForTicker(cand.ticker, newsPool);
        const validClose = pickValidPrice(cand.close, liveInfo.harga_close, refPx);

        const draftSignal = {
          ticker: cand.ticker,
          tanggal_call: getWIBDateStr(),
          jam_call: formatJamWIB(),
          ...plan,
          harga_open: liveInfo.harga_open,
          harga_live: refPx,
          harga: refPx,
          price: refPx,
          last_price: refPx,
          harga_sekarang: refPx,
          harga_close: validClose,
          close: validClose,
          prev_close: validClose,
          persen_naik: cand.change_pct,
          persen_live: liveInfo.persen_live || cand.change_pct,
          lonjakan_volume: cand.rvol,
          nilai_transaksi_miliar: cand.val_miliar,
          vwap: pickValidPrice(liveInfo.vwap_intraday, cand.vwap, refPx),
          bop: liveInfo.bop,
          ad_rising: liveInfo.ad_rising,
          mfi: liveInfo.mfi,
          atr_pct: liveInfo.atr_pct,
          status_live_tpsl: "LIVE MARKET",
          status_gap: "LAYAK BELI",
          live_updated_wib: liveInfo.live_updated_wib,
          ...(liveInfo.riwayat_harga ? { riwayat_harga: liveInfo.riwayat_harga } : {}),
          ...(Array.isArray(liveInfo.intraday_series) ? { intraday_series: liveInfo.intraday_series } : {})
        };

        const readiness = evaluateIntradayReadinessAndScore(draftSignal, relatedNews);
      if (readiness.status_ready !== "READY" || readiness.score_sinyal < MIN_HIGH_SCORE) {
        continue;
      }

        const bopFmt = Number(liveInfo.bop || 0) >= 0 ? `+${liveInfo.bop}` : `${liveInfo.bop}`;
        freshList.push({
          ...draftSignal,
          ...readiness,
          alasan: `[READY • Score ${readiness.score_sinyal}/100] Harga di atas VWAP (Rp ${draftSignal.vwap.toLocaleString("id-ID")}), RVOL ${cand.rvol}x (>1), BOP ${bopFmt} (>0), ATR14 ${liveInfo.atr_pct}% dengan transaksi Rp ${cand.val_miliar} M.`
        });
      }

      freshList.sort((a, b) => (b.score_sinyal || 0) - (a.score_sinyal || 0));
      return freshList;
    } catch (e) {
      console.warn("Scan kandidat baru Scalping gagal:", e.message);
      return [];
    }
  }

  // Sinkronkan harga live Intraday, pertahankan HANYA yang READY + Score >= 80, arsipkan HIT TP/SL
  async function syncAndRotateScalpingSignals(isMarketHours, todayStr, newsPool = []) {
    try {
      const scalpObj = await fbGet("scalping_signals", 10000).catch(() => null);

      let scalpKey = "daftar_scalping";
      let currentList = [];

      if (Array.isArray(scalpObj)) {
        scalpKey = null;
        currentList = scalpObj.filter(Boolean);
      } else if (scalpObj && typeof scalpObj === "object") {
        if (Array.isArray(scalpObj.daftar_scalping)) {
          scalpKey = "daftar_scalping";
          currentList = scalpObj.daftar_scalping.filter(Boolean);
        } else if (Array.isArray(scalpObj.daftar_sinyal)) {
          scalpKey = "daftar_sinyal";
          currentList = scalpObj.daftar_sinyal.filter(Boolean);
        } else if (Array.isArray(scalpObj.signals)) {
          scalpKey = "signals";
          currentList = scalpObj.signals.filter(Boolean);
        }
      }

      const activeRemaining = [];
      const newlyHitItems = [];
      const excludeTickers = new Set();

      if (currentList.length > 0) {
        const evaluated = await mapWithConcurrency(currentList, 3, async (sc) => {
          if (!sc || !sc.ticker) return null;
          const tk = String(sc.ticker).toUpperCase();
          const prevSt = String(sc.status_live_tpsl || sc.status || "").toUpperCase();

          if (prevSt === "HIT TP" || prevSt === "HIT SL") {
            return { ...sc, ticker: tk, status_live_tpsl: prevSt };
          }

          const refFallback = pickValidPrice(sc.harga_close, sc.close, sc.prev_close, sc.vwap, sc.entry);
          const liveInfo = await fetchLiveStockData(tk, refFallback);
          const patch = evaluateGapAndLiveStatus(sc, liveInfo, "scalping");
          if (patch.harga_live < 50) return null;

          const merged = {
            ...sc,
            ticker: tk,
            vwap: (liveInfo.has_today_session && liveInfo.vwap_intraday >= 50)
              ? liveInfo.vwap_intraday
              : pickValidPrice(sc.vwap, patch.harga_live),
            bop: liveInfo.has_today_session ? liveInfo.bop : (sc.bop ?? liveInfo.bop),
            ad_rising: liveInfo.ad_rising,
            mfi: liveInfo.mfi,
            mfi_valid: liveInfo.mfi_valid,
            atr_pct: liveInfo.atr_pct || sc.atr_pct || 0,
            ...patch
          };
          const relatedNews = sc.berita_terkait || findRelatedNewsForTicker(tk, newsPool);
          const readiness = evaluateIntradayReadinessAndScore(merged, relatedNews);
          const pxNow = Number(merged.harga_live || 0);
          const vwapNow = Number(merged.vwap || 0);
          const rvolNow = Number(merged.lonjakan_volume || 1);
          const bopNow = Number(merged.bop || 0);
          const bopFmt = bopNow >= 0 ? `+${bopNow}` : `${bopNow}`;
          const alasanBaru = `[${readiness.status_ready} • Score ${readiness.score_sinyal}/100] Harga ${pxNow >= vwapNow ? "di atas" : "di bawah"} VWAP (Rp ${vwapNow.toLocaleString("id-ID")}), RVOL ${rvolNow}x (${rvolNow > 1 ? ">1" : "≤1"}), BOP ${bopFmt} (${bopNow >= 0 ? ">0" : "<0"}), ATR14 ${merged.atr_pct || 0}% dengan transaksi Rp ${merged.nilai_transaksi_miliar || 0} M.`;
          return { ...merged, ...readiness, alasan: alasanBaru };
        });

        for (const item of evaluated.filter(Boolean)) {
          excludeTickers.add(item.ticker);
          const st = String(item.status_live_tpsl || "").toUpperCase();
          if (st === "HIT TP" || st === "HIT SL") {
            newlyHitItems.push(item);
          } else if (item.status_ready === "READY" && Number(item.score_sinyal || 0) >= MIN_HIGH_SCORE) {
            activeRemaining.push(item);
          }
        }
      }

      if (newlyHitItems.length > 0) {
        await archiveHitScalpingToHistory(todayStr, newlyHitItems);
      }

      const histToday = await fbGet(`bpjs_history/${todayStr}/scalping_sinyal`, 8000).catch(() => null);
      if (Array.isArray(histToday)) {
        for (const h of histToday) {
          if (h?.ticker) excludeTickers.add(String(h.ticker).toUpperCase());
        }
      }

      let finalScalpList = [...activeRemaining];
      if ((isMarketHours || finalScalpList.length === 0) && finalScalpList.length < 5) {
        const replacements = await scanFreshScalpingCandidates(excludeTickers, 5 - finalScalpList.length, newsPool);
        if (replacements.length > 0) {
          finalScalpList = [...finalScalpList, ...replacements].slice(0, 5);
          console.log(`Intraday diisi ${replacements.length} sinyal READY (Score >= ${MIN_HIGH_SCORE}): ${replacements.map(r => `${r.ticker}(${r.score_sinyal})`).join(", ")}`);
        }
      }

      finalScalpList.sort((a, b) => (b.score_sinyal || 0) - (a.score_sinyal || 0));

      if (finalScalpList.length > 0 || newlyHitItems.length > 0) {
        if (scalpKey === null && Array.isArray(scalpObj)) {
          await fbWrite("scalping_signals", "PUT", finalScalpList);
        } else {
          await fbWrite("scalping_signals", "PATCH", {
            [scalpKey]: finalScalpList,
            min_score_required: MIN_HIGH_SCORE,
            filter_policy: `READY_AND_SCORE_${MIN_HIGH_SCORE}_PLUS`,
            updated_at: new Date().toISOString(),
            live_price_updated_at: new Date().toISOString()
          });
        }
      } else {
        console.warn("Scalping: hasil scan kosong, data lama dipertahankan agar tidak terhapus.");
      }

      return { activeCount: finalScalpList.length, movedToHistory: newlyHitItems.length };
    } catch (e) {
      console.warn("Sinkronisasi & rotasi Scalping gagal:", e.message);
      return { activeCount: 0, movedToHistory: 0 };
    }
  }

  // Update cepat Harga Open 09:00 WIB & Chart Intraday Real-Time untuk Morning Flow, Catalyst, & Intraday
  async function refreshIntradayLivePrices(isMarketHours, todayStr, newsPool = []) {
    try {
      const [bpjsObj, adminBpjsObj, invObj] = await Promise.all([
  fbGet(PUBLIC_BPJS_NODE, 10000).catch(() => null),
  fbGet(ADMIN_BPJS_NODE, 10000).catch(() => null),
  fbGet("investment_signals", 10000).catch(() => null)
]);

     let updatedCount = 0;

      const bpjsList = Array.isArray(bpjsObj?.daftar_sinyal)
        ? bpjsObj.daftar_sinyal
        : (bpjsObj?.daftar_sinyal && typeof bpjsObj.daftar_sinyal === "object" ? Object.values(bpjsObj.daftar_sinyal) : []);

      if (bpjsList.length > 0 && !isMorningObWatcherWindowWIB()) {
  const adminRawList =
    adminBpjsObj?.tanggal_bursa && bpjsObj?.tanggal_bursa && adminBpjsObj.tanggal_bursa !== bpjsObj.tanggal_bursa
      ? []
      : (Array.isArray(adminBpjsObj?.daftar_sinyal) ? adminBpjsObj.daftar_sinyal : []);
  const adminByTicker = new Map(
    adminRawList.filter(x => x && x.ticker).map(x => [String(x.ticker).toUpperCase(), x])
  );

  const refreshedAdminSignals = await mapWithConcurrency(bpjsList, 2, async (sig) => {
    if (!sig || !sig.ticker) return sig;
    const tk = String(sig.ticker).toUpperCase();
    const admPrev = adminByTicker.get(tk) || {};
    const refFallback = pickValidPrice(sig.harga_close, sig.close, sig.entry);
    const liveInfo = await fetchLiveStockData(tk, refFallback);
    const patch = evaluateGapAndLiveStatus(sig, liveInfo, "morning");
    const gapStatus = sig.ob_checked ? (sig.status_gap || patch.status_gap) : patch.status_gap;
    const gapIsOk = gapStatus !== "LEWATI GAP" && gapStatus !== "GAP MELEBIHI AREA";
    const obData = await fetchStockbitOrderbookFlow(tk, gapIsOk);
    const relatedNews = sig.berita_terkait || findRelatedNewsForTicker(tk, newsPool);

    const lockedSinyal =
      String(sig.sinyal || "").toUpperCase() === "RADAR PRE-OPEN" && !isPreOpeningWindowWIB()
        ? "MORNING FLOW"
        : (sig.sinyal || "MORNING FLOW");
    const lockedPriority = Boolean(admPrev.is_priority ?? sig.is_priority ?? false);
    const obTag = obData ? obData.ob_label : (sig.ob_label || "READY");
    const isRejected =
      ["FILTER OB DITAHAN", "BATAL ORDERBOOK", "GAP MELEBIHI AREA", "LEWATI GAP"].includes(String(lockedSinyal).toUpperCase()) ||
      gapStatus === "LEWATI GAP" ||
      gapStatus === "GAP MELEBIHI AREA" ||
      obData?.ob_konfirmasi === "DITAHAN";
    const mfiVal = Number(liveInfo.mfi ?? sig.mfi ?? 0);
    const alasanPublik = `[${obTag}] AD Line ${liveInfo.ad_rising ? "naik" : "datar"}, MFI14 ${liveInfo.mfi ?? "-"} (${mfiVal > 50 ? ">50" : "≤50"}), RVOL ${sig.lonjakan_volume || 1}x, ATR14 Rp ${Number(patch.atr_value || sig.atr_value || 0).toLocaleString("id-ID")} (${liveInfo.atr_pct || sig.atr_pct || 0}%, RR ${sig.risk_reward_ratio || "-"}x).`;

    updatedCount++;
    return {
      ...admPrev,
      ...sig,
      ...patch,
      ...(obData || {}),
      sinyal: lockedSinyal,
      status_ready: isRejected ? "WAIT" : "READY",
      is_priority: lockedPriority,
      status_gap: gapStatus,
      ad_rising: liveInfo.ad_rising,
      mfi: liveInfo.mfi,
      mfi_valid: liveInfo.mfi_valid,
      bop: liveInfo.bop,
      atr_pct: liveInfo.atr_pct || sig.atr_pct || 0,
      ...(relatedNews ? { berita_terkait: relatedNews, berita_gambar: relatedNews.gambar } : {}),
      alasan: alasanPublik
    };
  });

  const nowIso = new Date().toISOString();
  const refreshedPublicSignals = refreshedAdminSignals.map(stripPublicScores);

  if (!isMorningObWatcherWindowWIB()) {
    await Promise.all([
      fbWrite(PUBLIC_BPJS_NODE, "PATCH", {
        daftar_sinyal: refreshedPublicSignals,
        live_price_updated_at: nowIso,
        locked: true,
        min_score_required: null,
        priority_score_required: null,
        filter_policy: null
      }),
      fbWrite(ADMIN_BPJS_NODE, "PATCH", {
        ...(bpjsObj.tanggal_bursa ? { tanggal_bursa: bpjsObj.tanggal_bursa } : {}),
        daftar_sinyal: refreshedAdminSignals,
        live_price_updated_at: nowIso,
        locked: true
      })
    ]);

    if (bpjsObj.tanggal_bursa) {
      const histNode = await fbGet(`bpjs_history/${bpjsObj.tanggal_bursa}`, 8000).catch(() => null);
      const prevHistList = Array.isArray(histNode?.daftar_sinyal) ? histNode.daftar_sinyal : [];
      const preservedScalp = prevHistList.filter(x => x && x.tipe_sinyal === "SCALPING");
      const prevMorningMap = new Map(
        prevHistList
          .filter(x => x && x.tipe_sinyal !== "SCALPING" && x.ticker)
          .map(x => [String(x.ticker).toUpperCase(), x])
      );
      const mergedMorningHistory = refreshedPublicSignals.map(item => {
        const prev = prevMorningMap.get(String(item.ticker || "").toUpperCase());
        return prev?.hasil
          ? { ...item, hasil: prev.hasil, harga_exit: prev.harga_exit, tgl_exit: prev.tgl_exit }
          : item;
      });
      await fbWrite(`bpjs_history/${bpjsObj.tanggal_bursa}`, "PATCH", {
        daftar_sinyal: [...mergedMorningHistory, ...preservedScalp],
        updated_at: nowIso
      });
    }
  } else {
    console.log("Window 08:53–09:02 WIB aktif tepat sebelum write: PATCH bpjs_signals dibatalkan.");
  }
      }

      const invList = Array.isArray(invObj?.daftar_investment)
        ? invObj.daftar_investment
        : (invObj?.daftar_investment && typeof invObj.daftar_investment === "object" ? Object.values(invObj.daftar_investment) : []);

      if (invList.length > 0) {
        const updatedInv = await mapWithConcurrency(invList, 3, async (inv) => {
          if (!inv || !inv.ticker) return null;
          const refFallback = pickValidPrice(inv.harga_close, inv.close, inv.harga_live);
          const liveInfo = await fetchLiveStockData(inv.ticker, refFallback);
          const safeLive = pickValidPrice(liveInfo.harga_live, refFallback);
          const accMax = pickValidPrice(inv.area_akumulasi_max, safeLive);
          const slInv = Number(inv.batas_invalidasi_sl || 0);
          const skor = Number(inv.skor_multibagger || inv.score_sinyal || 80);
          const inZone = accMax > 0 ? safeLive <= bulatkanFraksiBEI(accMax * 1.05) : true;
          const aboveSl = slInv > 0 ? safeLive > slInv : true;
          const isReady = safeLive >= 50 && skor >= MIN_HIGH_SCORE && !inv.warning_pucuk && inZone && aboveSl;

          return {
            ...inv,
            score_sinyal: skor,
            skor_multibagger: skor,
            status_ready: isReady ? "READY" : "WAIT",
            probabilitas_label: isReady ? `READY • SCORE ${skor}/100` : `WAIT (${skor}/100)`,
            harga_open: liveInfo.harga_open || inv.harga_open || null,
            harga_live: safeLive,
            harga: safeLive,
            price: safeLive,
            harga_sekarang: safeLive,
            harga_close: refFallback >= 50 ? refFallback : safeLive,
            persen_live: (!liveInfo.has_today_session && liveInfo.persen_live === 0 && Number(inv.persen_naik || 0) !== 0)
              ? Number(inv.persen_naik)
              : liveInfo.persen_live,
            mfi: liveInfo.mfi,
            mfi_valid: liveInfo.mfi_valid,
            ad_rising: liveInfo.ad_rising,
            bop: liveInfo.bop,
            vwap: liveInfo.vwap_intraday || inv.vwap || 0,
            atr_value: liveInfo.atr_value || inv.atr_value || 0,
            atr_pct: liveInfo.atr_pct || inv.atr_pct || 0,
            live_updated_wib: liveInfo.live_updated_wib,
            ...(liveInfo.riwayat_harga ? { riwayat_harga: liveInfo.riwayat_harga } : {}),
            ...(Array.isArray(liveInfo.intraday_series) ? { intraday_series: liveInfo.intraday_series } : {})
          };
        });

        const readyInv = updatedInv
          .filter(Boolean)
          .filter(x => x.status_ready === "READY" && Number(x.skor_multibagger || 0) >= MIN_HIGH_SCORE)
          .sort((a, b) => (b.skor_multibagger || 0) - (a.skor_multibagger || 0));

       if (readyInv.length > 0) {
          await fbWrite("investment_signals", "PATCH", {
            daftar_investment: readyInv,
            min_score_required: MIN_HIGH_SCORE,
            filter_policy: `READY_AND_SCORE_${MIN_HIGH_SCORE}_PLUS`,
            live_price_updated_at: new Date().toISOString()
          });
        } else {
          console.warn("Catalyst refresh: 0 emiten dalam zona, data lama dipertahankan.");
        }
      }

      const scalpRes = await syncAndRotateScalpingSignals(isMarketHours, todayStr, newsPool);
      console.log(`Live intraday diperbarui (${updatedCount} Morning + Catalyst | Intraday READY: ${scalpRes.activeCount}, Riwayat: ${scalpRes.movedToHistory}).`);
    } catch (e) {
      console.warn("Refresh intraday gagal:", e.message);
      await logSystemError("WARNING", "LIVE_CHART", "Gagal memperbarui harga Open & chart intraday", e.message);
    }
  }

  try {
    const wibNow = getWIBParts();
    const todayStr = getWIBDateStr();
    const hariIni = wibNow.dayOfWeek;
    const wibHour = wibNow.hour;
    const isWeekday = hariIni >= 1 && hariIni <= 5;
    const isMarketHours = isWeekday && wibHour >= 9 && wibHour <= 16;
    const isObActiveWindow = isWeekday && ((wibHour === 8 && wibNow.minute >= 35) || (wibHour >= 9 && wibHour <= 16));
    const inputMode = (process.env.INPUT_MODE || "auto").trim();
    const isManualRun = process.env.IS_MANUAL === "true";

    const authModeLabel = FIREBASE_SERVICE_ACCOUNT
      ? "Service Account OAuth2"
      : (FIREBASE_LEGACY_SECRET ? "Legacy Auth Secret" : "Unauthenticated");

    console.log(`Start Engine (CypherFlow BEI + Groq) | WIB: ${formatWaktuLogWIB()} | Auth: ${authModeLabel} | Mode: ${inputMode} | MinScore: ${MIN_HIGH_SCORE} | Manual: ${isManualRun}`);

    if (!FIREBASE_SERVICE_ACCOUNT) {
      console.warn("Peringatan: FIREBASE_SERVICE_ACCOUNT belum diatur di environment. Gunakan FIREBASE_SERVICE_ACCOUNT untuk akses database terproteksi.");
    }

    if (!GROQ_API_KEY) {
      await logSystemError(
        "WARNING",
        "CONFIG",
        "GROQ_API_KEY belum diatur di GitHub Secrets",
        "Tambahkan secret GROQ_API_KEY pada Settings > Secrets and variables > Actions."
      );
    } else if (!CUSTOM_GROQ_MODEL) {
      await logSystemError(
        "WARNING",
        "CONFIG",
        "GROQ_MODEL belum diatur di GitHub Secrets",
        "Tambahkan secret GROQ_MODEL (nama model aktif dari console.groq.com/docs/models) pada Settings > Secrets and variables > Actions."
      );
    }

    if (inputMode === "intraday") {
      const cachedNews = await fbGet("bpjs_news/berita_valid", 8000).catch(() => []);
      await refreshIntradayLivePrices(isMarketHours, todayStr, Array.isArray(cachedNews) ? cachedNews : []);
      await fbWrite("bpjs_meta", "PATCH", {
        last_live_chart_sync: new Date().toISOString()
      });
      return;
    }

    function getTglBursa(mundur = 0) {
      const p = getWIBParts();
      const wib = p.shiftedDate;
      const hari = wib.getUTCDay();
      if (hari === 6) wib.setUTCDate(wib.getUTCDate() - 1);
      else if (hari === 0) wib.setUTCDate(wib.getUTCDate() - 2);
      else if (wib.getUTCHours() < 18) wib.setUTCDate(wib.getUTCDate() - (hari === 1 ? 3 : 1));
      if (mundur > 0) {
        wib.setUTCDate(wib.getUTCDate() - mundur);
        while (wib.getUTCDay() === 0 || wib.getUTCDay() === 6) wib.setUTCDate(wib.getUTCDate() - 1);
      }
      return formatShiftedWIBDateStr(wib);
    }

    function decodeHtmlEntities(str) {
      return String(str || "")
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;|&#039;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&nbsp;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }

    function isValidNewsImage(url) {
      if (!url || typeof url !== "string" || !url.startsWith("http")) return false;
      if (url.length < 20) return false;
      return !/gstatic\.com|news\.google\.com|googleusercontent\.com\/proxy|favicon|J6_coFbogxhRI9iM864NL|logo-small|spacer\.gif|pixel\.gif|1x1|default-image/i.test(url);
    }

    function cleanRedirectLink(rawLink) {
      const clean = decodeHtmlEntities(rawLink);
      try {
        if (clean.includes("bing.com/news/apiclick.aspx")) {
          const u = new URL(clean);
          const target = u.searchParams.get("url");
          if (target && target.startsWith("http")) return target;
        }
      } catch (_) {}
      return clean;
    }

    function extractRssImage(itemXml) {
      const decodedXml = decodeHtmlEntities(itemXml);
      const patterns = [
        /<News:Image[^>]*>([\s\S]*?)<\/News:Image>/i,
        /<enclosure[^>]+url=["']([^"']+)["']/i,
        /<media:content[^>]+url=["']([^"']+)["']/i,
        /<media:thumbnail[^>]+url=["']([^"']+)["']/i,
        /<img[^>]+(?:src|data-src)=["']([^"']+)["']/i
      ];
      for (const source of [itemXml, decodedXml]) {
        for (const re of patterns) {
          const m = source.match(re);
          if (m && m[1]) {
            let imgUrl = decodeHtmlEntities(m[1]);
            if (imgUrl.startsWith("//")) imgUrl = "https:" + imgUrl;
            if (isValidNewsImage(imgUrl)) return imgUrl;
          }
        }
      }
      return "";
    }

    function extractRssDescription(itemXml) {
      const rawDesc =
        itemXml.match(/<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/i)?.[1] ||
        itemXml.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ||
        "";
      const clean = decodeHtmlEntities(rawDesc.replace(/<[^>]+>/g, " "));
      return clean.length > 220 ? clean.slice(0, 217) + "..." : clean;
    }

    function formatPubDateWIB(pubDate) {
      if (!pubDate) return "Hari Ini";
      const d = new Date(pubDate);
      if (isNaN(d.getTime())) return pubDate.slice(0, 22);
      const p = getWIBParts(d);
      const jam = `${String(p.hour).padStart(2, "0")}.${String(p.minute).padStart(2, "0")}`;
      const tgl = `${String(p.day).padStart(2, "0")} ${BULAN_ID[p.month - 1]} ${p.year}`;
      return `${jam} ${tgl}`;
    }

    function classifyNewsSentiment(title, desc = "") {
      const text = `${title} ${desc}`.toLowerCase();
      if (/halt|anjlok|ambruk|krisis|resesi|perang|outflow besar|guncangan|turun tajam|melemah tajam/.test(text)) {
        return "GUNCANGAN";
      }
      if (/menguat|melesat|borong|inflow|net buy|laba naik|dividen|rekor|surplus|melompat|bangkit|positif|tumbuh|akuisisi|rights issue|hmetd|injeksi aset|tambah kepemilikan/.test(text)) {
        return "POSITIF";
      }
      return "NETRAL";
    }

    function isCorporateCatalystNews(title, desc = "") {
      const text = `${title} ${desc}`.toLowerCase();
      return /akuisisi|diakuisisi|pengendali|backdoor|rights issue|hmetd|private placement|injeksi aset|setoran modal|ekspansi|merger|restrukturisasi|laba bersih|eps|borong saham|tambah kepemilikan|ksei|pemegang saham|lo kheng hong|prajogo|boy thohir|anthoni salim|hapsoro|hermanto tanoko|djarum|aguan|andry hakim|rivan kurniawan|ellen may/.test(text);
    }

    async function fetchOgImage(articleUrl) {
      if (!articleUrl || !articleUrl.startsWith("http") || articleUrl.includes("news.google.com")) return "";
      try {
        const parsed = new URL(articleUrl);
        if (!["http:", "https:"].includes(parsed.protocol)) return "";
        const host = parsed.hostname.toLowerCase();
        if (host === "localhost" || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) return "";

        const resp = await fetchWithTimeout(articleUrl, {
          headers: BROWSER_HEADERS,
          redirect: "follow"
        }, 6500);
        if (!resp.ok) return "";
        const ct = String(resp.headers.get("content-type") || "").toLowerCase();
        if (!ct.includes("text/html")) return "";

        const html = await resp.text();
        const headSlice = html.slice(0, 120000);
        const metaPatterns = [
          /<meta[^>]+(?:property|name|itemprop)=["'](?:og:image|og:image:secure_url|og:image:url|twitter:image|twitter:image:src|image)["'][^>]+content=["']([^"']+)["']/i,
          /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name|itemprop)=["'](?:og:image|og:image:secure_url|og:image:url|twitter:image|twitter:image:src|image)["']/i,
          /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i,
          /"image"\s*:\s*\[\s*"(https?:\/\/[^"]+)"/i,
          /"image"\s*:\s*\{\s*"@type"\s*:\s*"ImageObject"\s*,\s*"url"\s*:\s*"(https?:\/\/[^"]+)"/i
        ];

        for (const re of metaPatterns) {
          const m = headSlice.match(re);
          if (m && m[1]) {
            let imgUrl = decodeHtmlEntities(m[1]);
            if (imgUrl.startsWith("//")) imgUrl = "https:" + imgUrl;
            else if (imgUrl.startsWith("/")) {
              const base = new URL(resp.url || articleUrl);
              imgUrl = base.origin + imgUrl;
            }
            if (isValidNewsImage(imgUrl)) return imgUrl;
          }
        }
      } catch (_) {}
      return "";
    }

    async function findBingNewsThumbnail(title) {
      if (!title) return "";
      try {
        const q = encodeURIComponent(title.slice(0, 80));
        const url = `https://www.bing.com/news/search?q=${q}&setlang=id&cc=ID&format=rss`;
        const resp = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, 7000);
        if (!resp.ok) return "";
        const xml = await resp.text();
        const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
        for (const it of items.slice(0, 3)) {
          const img = extractRssImage(it);
          if (img) return img;
        }
      } catch (_) {}
      return "";
    }

    const [metaOldRaw, newsOldRaw, invOldRaw] = await Promise.all([
      fbGet("bpjs_meta", 10000).catch(() => ({})),
      fbGet("bpjs_news", 10000).catch(() => ({})),
      fbGet("investment_signals", 10000).catch(() => ({}))
    ]);

    const metaOld = metaOldRaw || {};
    const newsOld = newsOldRaw || {};
    const invOld = invOldRaw || {};
    const targetEod = getTglBursa(0);

    let aiCallsToday = metaOld.quota_date === todayStr
      ? Number(metaOld.ai_calls_today ?? metaOld.groq_calls_today ?? 0)
      : 0;

    const hasLockedInvForEod =
      (metaOld.last_inv_scan_date === targetEod || invOld.tanggal_bursa === targetEod) &&
      Array.isArray(invOld.daftar_investment) &&
      invOld.daftar_investment.length > 0;

    const invRetryAllowed = (Date.now() - Number(metaOld.last_inv_attempt_ts || 0)) > 60 * 60 * 1000;
    const isFullRun =
      (isManualRun && (inputMode === "full" || inputMode === "investment" || inputMode === "morning" || inputMode === "bpjs_eod" || inputMode === "auto")) ||
      (!hasLockedInvForEod && invRetryAllowed && (inputMode === "full" || inputMode === "investment" || inputMode === "morning" || inputMode === "auto"));
    console.log(`Target EOD: ${targetEod} | LockedINV: ${hasLockedInvForEod} | isFullRun: ${isFullRun}`);

    // 1. TARIK DATA MAKRO GLOBAL & KURS
    const macroSymbols = [
      { sym: "^JKSE", name: "IHSG" },
      { sym: "IDR=X", name: "USD/IDR" },
      { sym: "^GSPC", name: "S&P 500" },
      { sym: "^N225", name: "Nikkei 225" },
      { sym: "^HSI", name: "Hang Seng" }
    ];

    const oldQuotesMap = new Map(
      (Array.isArray(newsOld.macro_quotes) ? newsOld.macro_quotes : []).map(q => [q.name, q])
    );

    async function fetchYahooQuote(sym) {
      const endpoints = [
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5d&interval=1d`,
        `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5d&interval=1d`
      ];
      for (const url of endpoints) {
        try {
          const r = await fetchWithTimeout(url, { headers: { ...BROWSER_HEADERS, "Accept": "application/json" } }, 9000);
          if (!r.ok) continue;
          const res = await r.json();
          const result = res?.chart?.result?.[0];
          if (!result) continue;

          const meta = result.meta || {};
          const closes = (result.indicators?.quote?.[0]?.close || []).filter(v => typeof v === "number" && v > 0);
          const last = meta.regularMarketPrice || closes[closes.length - 1] || 0;
          const prev = (closes.length >= 2 ? closes[closes.length - 2] : 0) || meta.chartPreviousClose || meta.previousClose || last;

          if (last > 0) {
            const chg = prev > 0 ? Number((((last - prev) / prev) * 100).toFixed(2)) : 0;
            return { price: last, change_pct: chg };
          }
        } catch (_) {}
      }
      return null;
    }

    const macroQuotes = [];
    const failedMacro = [];
    for (const m of macroSymbols) {
      const fresh = await fetchYahooQuote(m.sym);
      if (fresh) {
        macroQuotes.push({
          name: m.name,
          price: m.sym === "IDR=X" ? Math.round(fresh.price) : Number(fresh.price.toFixed(2)),
          change_pct: fresh.change_pct
        });
      } else {
        failedMacro.push(m.name);
        if (oldQuotesMap.has(m.name)) {
          macroQuotes.push(oldQuotesMap.get(m.name));
        }
      }
    }
    if (failedMacro.length > 0) {
      await logSystemError(
        "WARNING",
        "NEWS",
        `Sebagian indeks makro memakai data cache (${failedMacro.join(", ")})`,
        "Endpoint Yahoo Finance mengalami pembatasan akses sementara."
      );
    }

    // 2. BING NEWS RSS + RSS MEDIA LOKAL + GOOGLE NEWS RSS (DENGAN EKSTRAKSI GAMBAR)
    const rssUrls = [
      { url: "https://www.bing.com/news/search?q=IHSG+saham+BEI&setlang=id&cc=ID&format=rss", sumber: "Berita Pasar" },
      { url: "https://www.bing.com/news/search?q=ekonomi+Indonesia+Bank+Indonesia+rupiah&setlang=id&cc=ID&format=rss", sumber: "Ekonomi RI" },
      { url: "https://www.bing.com/news/search?q=akuisisi+rights+issue+saham+BEI&setlang=id&cc=ID&format=rss", sumber: "Aksi Korporasi" },
      { url: "https://www.bing.com/news/search?q=(Lo+Kheng+Hong+OR+Prajogo+Pangestu+OR+Boy+Thohir+OR+Salim+Group+OR+Hapsoro+OR+Hermanto+Tanoko+OR+Andry+Hakim)+saham&setlang=id&cc=ID&format=rss", sumber: "Radar Insider & Tokoh" },
      { url: "https://www.cnbcindonesia.com/market/rss", sumber: "CNBC Indonesia" },
      { url: "https://investasi.kontan.co.id/rss", sumber: "Kontan Investasi" },
      { url: "https://www.antaranews.com/rss/ekonomi.xml", sumber: "ANTARA Ekonomi" },
      { url: "https://news.google.com/rss/search?q=IHSG+OR+saham+OR+BEI+when:2d&hl=id&gl=ID&ceid=ID:id", sumber: "Google News Saham" },
      { url: "https://news.google.com/rss/search?q=(akuisisi+OR+rights+issue+OR+backdoor+OR+laba+bersih+OR+kepemilikan+saham+KSEI)+BEI+when:7d&hl=id&gl=ID&ceid=ID:id", sumber: "Google News Korporasi" }
    ];

    let rawNews = [];
    const rssSourceTelemetry = [];
    const failedRssFeeds = [];

    await mapWithConcurrency(rssUrls, 4, async (feed) => {
      try {
        const resp = await fetchWithTimeout(feed.url, { headers: BROWSER_HEADERS }, 10000);
        if (!resp.ok) {
          failedRssFeeds.push(`${feed.sumber} (HTTP ${resp.status})`);
          return;
        }
        const xml = await resp.text();
        const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
        let validCount = 0;

        for (const item of items.slice(0, 6)) {
          const rawTitle = item.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "";
          const rawLink = item.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || "";
          const pubDate = (item.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || "").trim();
          const sourceTag = decodeHtmlEntities(
            item.match(/<News:Source[^>]*>([\s\S]*?)<\/News:Source>/i)?.[1] ||
            item.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] ||
            ""
          );
          const rssImage = extractRssImage(item);
          const descText = extractRssDescription(item);

          let title = decodeHtmlEntities(rawTitle.replace(/<[^>]+>/g, ""));
          if (sourceTag && title.endsWith(` - ${sourceTag}`)) {
            title = title.slice(0, -(` - ${sourceTag}`.length)).trim();
          }

          const link = cleanRedirectLink(rawLink);
          if (title && link && link.startsWith("http")) {
            validCount++;
            const insiderInfo = detectInsiderMention(title, descText);
            rawNews.push({
              title,
              link,
              pubDate,
              waktu: formatPubDateWIB(pubDate),
              sumber: sourceTag || feed.sumber,
              image: rssImage,
              desc: descText,
              isCorporateCatalyst: isCorporateCatalystNews(title, descText) || insiderInfo.hasMatch,
              insiderInfo
            });
          }
        }
        if (validCount > 0) {
          rssSourceTelemetry.push({ name: feed.sumber, count: validCount });
        }
      } catch (e) {
        failedRssFeeds.push(`${feed.sumber} (${e.message})`);
      }
    });

    if (failedRssFeeds.length >= 4) {
      await logSystemError(
        "WARNING",
        "NEWS",
        `${failedRssFeeds.length} sumber RSS gagal diakses`,
        failedRssFeeds.join(" | ")
      );
    }

    rawNews.sort((a, b) => (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0));

    const seenTitles = new Set();
    const dedupedNews = rawNews.filter(n => {
      const key = n.title.toLowerCase().slice(0, 45);
      if (seenTitles.has(key)) return false;
      seenTitles.add(key);
      return true;
    });

    const corporateNewsRaw = dedupedNews.filter(n => n.isCorporateCatalyst).slice(0, 10);
    const corporateNewsPool = await mapWithConcurrency(corporateNewsRaw, 4, async (item) => {
      let img = item.image || "";
      if (!img) img = await fetchOgImage(item.link);
      if (!img) img = await findBingNewsThumbnail(item.title);
      return { ...item, image: img || "" };
    });
    corporateNewsPool.sort((a, b) => {
      const aRealImg = a.image && !a.image.startsWith("data:image") ? 1 : 0;
      const bRealImg = b.image && !b.image.startsWith("data:image") ? 1 : 0;
      if (bRealImg !== aRealImg) return bRealImg - aRealImg;
      return (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0);
    });

    const curatedNewsBase = dedupedNews.slice(0, 12);
    const enrichedNews = await mapWithConcurrency(curatedNewsBase, 4, async (item, idx) => {
      let img = item.image || "";
      if (!img) img = await fetchOgImage(item.link);
      if (!img) img = await findBingNewsThumbnail(item.title);
      if (!img) img = buildMarketFallbackThumbnail(item.title, item.sumber || "IDX NEWS");
      return { ...item, id: idx, image: img };
    });

    enrichedNews.sort((a, b) => {
      const aRealImg = a.image && !a.image.startsWith("data:image") ? 1 : 0;
      const bRealImg = b.image && !b.image.startsWith("data:image") ? 1 : 0;
      if (bRealImg !== aRealImg) return bRealImg - aRealImg;
      return (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0);
    });
    const finalRawNews = enrichedNews.map((item, idx) => ({ ...item, id: idx }));
    const combinedNewsPool = [...corporateNewsPool, ...finalRawNews];

    console.log(`Total berita RSS terkumpul: ${finalRawNews.length} artikel (100% bergambar) | Katalis korporasi & insider: ${corporateNewsPool.length}`);

    // =========================================================================
    // GROQ API CLIENT (OpenAI-Compatible Chat Completions)
    // =========================================================================
    function getGroqModels() {
      return CUSTOM_GROQ_MODEL
        .split(",")
        .map(m => m.trim())
        .filter(Boolean);
    }

    async function callGroqJSON(modelList, systemPrompt, userPayload, temperature = 0.15) {
      if (!GROQ_API_KEY || !Array.isArray(modelList) || modelList.length === 0) return null;
      const errLogs = [];
      const maxAttempts = Math.min(3, Math.max(1, modelList.length));

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const model = modelList[attempt % modelList.length];
        try {
          aiCallsToday++;
          const resp = await fetchWithTimeout("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${GROQ_API_KEY}`
            },
            body: JSON.stringify({
            model,
            temperature,
            max_completion_tokens: model.startsWith("qwen/") ? 2000 : 2500,
            ...(model.startsWith("qwen/qwen3.8")
              ? { reasoning_effort: "none" }
              : (model.includes("gpt-oss") ? { reasoning_effort: "low" } : {})),
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: typeof userPayload === "string" ? userPayload : JSON.stringify(userPayload) }
            ]
          })
          }, 45000);

          const res = await resp.json().catch(() => null);
          if (!resp.ok) {
            const errMsg = String(res?.error?.message || `HTTP ${resp.status}`).slice(0, 90);
            const fg = res?.error?.failed_generation
              ? ` | fg:${String(res.error.failed_generation).replace(/\s+/g, " ").slice(0, 60)}`
              : "";
            errLogs.push(`[${model} ${resp.status}] ${errMsg}${fg}`);
            if (resp.status === 401 || resp.status === 403) break;
            await sleep(1200);
            continue;
          }

          const choice = res?.choices?.[0];
          const finishReason = choice?.finish_reason || "-";
          const content = String(choice?.message?.content || "")
            .replace(/<think>[\s\S]*?<\/think>/gi, "")
            .replace(/```json|```/gi, "")
            .trim();
          if (!content) {
            errLogs.push(`[${model}] empty (finish=${finishReason})`);
            await sleep(1200);
            continue;
          }

          const start = content.indexOf("{");
          const end = content.lastIndexOf("}");
          if (start !== -1 && end > start) {
            try {
              return JSON.parse(content.slice(start, end + 1));
            } catch (parseErr) {
              const tail = content.slice(-60).replace(/\s+/g, " ");
              errLogs.push(`[${model}] parseErr (finish=${finishReason}): ${String(parseErr?.message || parseErr).slice(0, 50)} | tail=${tail}`);
              await sleep(1200);
              continue;
            }
          }
          errLogs.push(`[${model}] no JSON (finish=${finishReason}): ${content.slice(0, 80).replace(/\s+/g, " ")}`);
        } catch (e) {
          errLogs.push(`[${model}] ${String(e.message || e).slice(0, 90)}`);
        }
        await sleep(1200);
      }

      await logSystemError("WARNING", "API", "Groq AI gagal merespons (menggunakan fallback otomatis)", errLogs.join(" || ") || "no response");
      return null;
    }
    const modelList = getGroqModels();
    let macroResult = newsOld;
    let newsAiMode = "RSS Auto Fallback";
    const currentHash = finalRawNews.map(n => n.title.slice(0, 30)).join("|");

    if (finalRawNews.length > 0) {
      const rawNewsForAI = finalRawNews.map(({ id, title, sumber, waktu, desc }) => ({ id, title, sumber, waktu, desc }));

      const parsedM = await callGroqJSON(
        modelList,
        `Kamu adalah Kepala Riset Makro & Manajemen Risiko STAR GROUP untuk bursa saham Indonesia (IHSG).
Kurasi maksimal 6 berita paling valid & berdampak ke pasar dari rawNews. Sertakan "raw_id" sesuai "id" dari rawNews.
Balas HANYA JSON murni:
{
  "risk_score": 3,
  "shock_halt": false,
  "regime": "NORMAL | BULLISH_CATALYST | CAUTION | MARKET_SHOCK_HALT",
  "headline_utama": "1 kalimat tajam kondisi makro saat ini",
  "ringkasan_makro": "2 kalimat analisis kondisi pasar global & domestik",
  "berita_valid": [
    {
      "raw_id": 0,
      "judul": "judul bersih",
      "dampak": "GUNCANGAN | POSITIF | NETRAL",
      "ringkasan": "1 kalimat ringkasan dampak pasar"
    }
  ]
}`,
        { waktu_wib: new Date().toISOString(), is_weekend: !isWeekday, macroQuotes, rawNews: rawNewsForAI },
        0.1
      );

      let finalBerita = [];
      if (parsedM && Array.isArray(parsedM.berita_valid) && parsedM.berita_valid.length > 0) {
        newsAiMode = "Groq AI + RSS";
        finalBerita = parsedM.berita_valid.slice(0, 6).map((item, i) => {
          const matched =
            (typeof item.raw_id === "number" ? finalRawNews.find(r => r.id === item.raw_id) : null) ||
            finalRawNews.find(r => r.title.toLowerCase().slice(0, 30) === String(item.judul || "").toLowerCase().slice(0, 30)) ||
            finalRawNews[i];

          const judulFinal = item.judul || matched?.title || "";
          return {
            judul: judulFinal,
            sumber: matched?.sumber || "Berita Pasar",
            dampak: item.dampak || classifyNewsSentiment(matched?.title, matched?.desc),
            ringkasan: item.ringkasan || matched?.desc || "Update sentimen pasar keuangan dan pergerakan bursa.",
            link: matched?.link || "",
            waktu: matched?.waktu || "Terkini",
            gambar: matched?.image || buildMarketFallbackThumbnail(judulFinal, matched?.sumber || "IDX NEWS")
          };
        });
      } else {
        finalBerita = finalRawNews.slice(0, 6).map(r => ({
          judul: r.title,
          sumber: r.sumber,
          dampak: classifyNewsSentiment(r.title, r.desc),
          ringkasan: r.desc && r.desc !== r.title ? r.desc : `Laporan terbaru dari ${r.sumber} terkait sentimen pasar modal dan ekonomi.`,
          link: r.link,
          waktu: r.waktu,
          gambar: r.image || buildMarketFallbackThumbnail(r.title, r.sumber || "IDX NEWS")
        }));
      }

      const ihsgQuote = macroQuotes.find(q => q.name === "IHSG");
      const defaultHeadline = ihsgQuote
        ? `IHSG berada di level ${ihsgQuote.price.toLocaleString("id-ID")} (${ihsgQuote.change_pct >= 0 ? "+" : ""}${ihsgQuote.change_pct}%) dengan pantauan ${finalBerita.length} berita ekonomi terkini.`
        : `Pemantauan ${finalBerita.length} berita ekonomi & pasar modal terkini telah diperbarui.`;

      const defaultRingkasan = finalBerita[0]
        ? `Sorotan utama pasar: ${finalBerita[0].judul} (${finalBerita[0].sumber}). Pantau pergerakan indeks global dan nilai tukar Rupiah sebelum eksekusi.`
        : "Tidak terdeteksi guncangan sistemik pada pasar keuangan global maupun domestik.";

      const hasShockNews = finalBerita.some(b => b.dampak === "GUNCANGAN");
      const riskScore = parsedM?.risk_score || (hasShockNews ? 7 : 3);

      macroResult = {
        updated_at: new Date().toISOString(),
        headline_hash: currentHash,
        macro_quotes: macroQuotes.length > 0 ? macroQuotes : (newsOld.macro_quotes || []),
        risk_score: riskScore,
        shock_halt: false,
        regime: parsedM?.regime || (hasShockNews ? "CAUTION" : "NORMAL"),
        headline_utama: parsedM?.headline_utama || defaultHeadline,
        ringkasan_makro: parsedM?.ringkasan_makro || defaultRingkasan,
        berita_valid: finalBerita
      };

      await fbWrite("bpjs_news", "PUT", macroResult);
      console.log(`SUKSES FIREBASE: ${finalBerita.length} berita terbaru bergambar tersimpan (${newsAiMode}).`);
    } else {
      await logSystemError(
        "ERROR",
        "NEWS",
        "0 artikel berita berhasil diambil dari seluruh feed RSS",
        failedRssFeeds.join(" | ") || "Tidak ada item RSS yang lolos filter."
      );
      const fallbackPatch = {
        updated_at: new Date().toISOString(),
        ...(macroQuotes.length > 0 ? { macro_quotes: macroQuotes } : {}),
        ...(!newsOld.ringkasan_makro ? {
          risk_score: 3,
          shock_halt: false,
          regime: "NORMAL",
          headline_utama: "Pemantauan makro global & sentimen pasar IHSG aktif.",
          ringkasan_makro: "Sistem terhubung ke server CypherFlow. Feed berita sedang dalam proses sinkronisasi berkala.",
          berita_valid: Array.isArray(newsOld.berita_valid) ? newsOld.berita_valid : []
        } : {})
      };
      await fbWrite("bpjs_news", "PATCH", fallbackPatch);
    }

    const newsTelemetryPayload = {
      ai_mode: newsAiMode,
      sources: rssSourceTelemetry
    };

    // 3. EVALUASI OTOMATIS RIWAYAT TP / SL
    async function evaluateHistoryTpSl() {
      try {
        const histObj = await fbGet("bpjs_history", 10000).catch(() => null);
        if (!histObj || typeof histObj !== "object") return;

        const dateKeys = Object.keys(histObj).sort().slice(-7);
        for (const callDate of dateKeys) {
          if (callDate >= todayStr) continue;
          const entry = histObj[callDate];
          if (!entry || !Array.isArray(entry.daftar_sinyal)) continue;

          let changed = false;
          for (const sig of entry.daftar_sinyal) {
            if (!sig || !sig.ticker || sig.hasil) continue;
            const tp = Number(sig.target_tp || 0);
            const sl = Number(sig.cut_loss || 0);
            if (tp < 50 || sl < 50) continue;

            try {
              const yUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sig.ticker + ".JK")}?range=7d&interval=1d`;
              const yRes = await fetchWithTimeout(yUrl, { headers: { ...BROWSER_HEADERS, "Accept": "application/json" } }, 9000).then(r => r.json());
              const r0 = yRes?.chart?.result?.[0];
              if (!r0) continue;

              const timestamps = r0.timestamp || [];
              const highs = r0.indicators?.quote?.[0]?.high || [];
              const lows = r0.indicators?.quote?.[0]?.low || [];

              for (let idx = 0; idx < timestamps.length; idx++) {
                const candleDate = getWIBDateStr(new Date(timestamps[idx] * 1000));
                if (candleDate <= callDate) continue;

                const hi = Number(highs[idx] || 0);
                const lo = Number(lows[idx] || 0);
                if (hi >= tp) {
                  sig.hasil = "KENA TP (PROFIT)";
                  sig.harga_exit = tp;
                  sig.tgl_exit = candleDate;
                  changed = true;
                  break;
                } else if (lo >= 50 && lo <= sl) {
                  sig.hasil = "KENA SL (CUT LOSS)";
                  sig.harga_exit = sl;
                  sig.tgl_exit = candleDate;
                  changed = true;
                  break;
                }
              }
            } catch (_) {}
          }

          if (changed) {
            await fbWrite(`bpjs_history/${callDate}/daftar_sinyal`, "PUT", entry.daftar_sinyal);
          }
        }
      } catch (e) {
        console.warn("Evaluasi TP/SL history dilewati:", e.message);
      }
    }

    await evaluateHistoryTpSl();

    // 4. MODUL CATALYST & ACCUM (HANYA READY + SCORE >= 80 YANG LOLOS)
    let invScanSucceeded = hasLockedInvForEod;

    async function runInvestmentMultibaggerScan() {
      try {
        const forceOverwriteInv = isManualRun && (inputMode === "investment" || inputMode === "full");
        if (hasLockedInvForEod && !forceOverwriteInv) {
          console.log(`Catalyst & Accum untuk EOD ${targetEod} sudah terkunci (${invOld.daftar_investment.length} emiten).`);
          invScanSucceeded = true;
          return;
        }

        const baseCols = ["name", "close", "change", "Value.Traded", "relative_volume_10d_calc"];
        const epsCols = ["basic_eps_ttm", "earnings_per_share_diluted_ttm", "price_earnings_ttm"];

        async function fetchTvInvestmentCandidates(useEpsCols) {
          const cols = useEpsCols ? [...baseCols, ...epsCols] : baseCols;
          const res = await fetchWithTimeout("https://scanner.tradingview.com/indonesia/scan", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...BROWSER_HEADERS },
            body: JSON.stringify({
              filter: [
                { left: "Value.Traded", operation: "in_range", right: [5000000000, 1000000000000] },
                { left: "close", operation: "in_range", right: [50, 20000] }
              ],
              symbols: { query: { types: ["stock"] }, tickers: [] },
              columns: cols,
              sort: { sortBy: "Value.Traded", sortOrder: "desc" },
              range: [0, 35]
            })
          }, 12000).then(r => r.json()).catch(() => null);

          if (!res || !Array.isArray(res.data) || res.data.length === 0) return null;
          return res.data.map(r => {
            const d = r.d || [];
            const epsBasic = useEpsCols && typeof d[5] === "number" ? Number(d[5].toFixed(2)) : null;
            const epsDiluted = useEpsCols && typeof d[6] === "number" ? Number(d[6].toFixed(2)) : null;
            const perTtm = useEpsCols && typeof d[7] === "number" ? Number(d[7].toFixed(2)) : null;
            const epsVal = epsBasic !== null ? epsBasic : epsDiluted;
            return {
              ticker: d[0],
              harga_close: Math.round(d[1] || 0),
              persen_naik: Number((d[2] || 0).toFixed(2)),
              nilai_transaksi_miliar: Number(((d[3] || 0) / 1e9).toFixed(2)),
              lonjakan_volume: Number((d[4] || 1).toFixed(2)),
              eps_ttm: epsVal,
              per_ttm: perTtm
            };
          });
        }

        let tvCandidates = await fetchTvInvestmentCandidates(true);
        if (!tvCandidates) {
          tvCandidates = await fetchTvInvestmentCandidates(false);
        }
        tvCandidates = (tvCandidates || []).filter(c => c.ticker && c.harga_close >= 50);

        if (tvCandidates.length === 0) {
          await logSystemError(
            "WARNING",
            "INVESTMENT",
            "Scanner kandidat Catalyst tidak mengembalikan data emiten (data lama dipertahankan)",
            "Periksa akses scanner.tradingview.com pada modul Investment."
          );
          return;
        }

        const bpjsNow = await fbGet(`${PUBLIC_BPJS_NODE}/daftar_sinyal`, 8000).catch(() => []);
        const morningTickers = new Set(
          (Array.isArray(bpjsNow) ? bpjsNow : [])
            .map(s => String(s?.ticker || "").toUpperCase())
            .filter(Boolean)
        );
        const tvFiltered = tvCandidates.filter(c => !morningTickers.has(String(c.ticker).toUpperCase()));
        if (tvFiltered.length > 0) tvCandidates = tvFiltered;

        function matchTrustedInsiderForTicker(tk) {
          const upperTk = String(tk || "").toUpperCase();
          const staticFigures = TRUSTED_INSIDERS_FIGURES.filter(f => f.emiten_utama.includes(upperTk));
          const relatedNews = corporateNewsPool.filter(n => {
            const info = n.insiderInfo || detectInsiderMention(n.title, n.desc);
            return info.tickers.includes(upperTk) || new RegExp(`\\b${upperTk}\\b`).test(`${n.title} ${n.desc}`);
          });
          relatedNews.sort((a, b) => {
            const aTitle = new RegExp(`\\b${upperTk}\\b`).test(String(a.title || "")) ? 1 : 0;
            const bTitle = new RegExp(`\\b${upperTk}\\b`).test(String(b.title || "")) ? 1 : 0;
            if (bTitle !== aTitle) return bTitle - aTitle;
            const aReal = a.image && !a.image.startsWith("data:image") ? 1 : 0;
            const bReal = b.image && !b.image.startsWith("data:image") ? 1 : 0;
            return bReal - aReal;
          });

          const newsFigures = [];
          for (const rn of relatedNews) {
            const info = rn.insiderInfo || detectInsiderMention(rn.title, rn.desc);
            for (const f of info.figures) {
              if (!newsFigures.some(x => x.nama === f.nama)) newsFigures.push(f);
            }
          }

          const allFigures = [...staticFigures];
          for (const nf of newsFigures) {
            if (!allFigures.some(x => x.nama === nf.nama)) allFigures.push(nf);
          }

          if (allFigures.length === 0 && relatedNews.length === 0) {
            return null;
          }

          const primary = allFigures[0] || null;
          const hasOfficialFiling = relatedNews.some(rn => {
            const info = rn.insiderInfo || detectInsiderMention(rn.title, rn.desc);
            return info.hasOfficialInsiderAction;
          });

          return {
            nama: primary ? primary.nama : "Keterbukaan KSEI / Pengendali",
            kategori: primary ? primary.kategori : "INSIDER_KSEI_VALUE",
            role: primary ? primary.role : "Aksi Korporasi & Pengendali",
            terkonfirmasi_berita: relatedNews.length > 0,
            keterbukaan_resmi: hasOfficialFiling,
            bukti_berita: relatedNews[0]?.title || "",
            bukti_gambar: relatedNews[0]?.image || "",
            bukti_link: relatedNews[0]?.link || "",
            bukti_sumber: relatedNews[0]?.sumber || "Berita Pasar",
            bukti_waktu: relatedNews[0]?.waktu || ""
          };
        }

          const prioritizedTv = [...tvCandidates].sort((a, b) => {
          const aHit = matchTrustedInsiderForTicker(a.ticker) ? 1 : 0;
          const bHit = matchTrustedInsiderForTicker(b.ticker) ? 1 : 0;
          if (bHit !== aHit) return bHit - aHit;
          return (b.nilai_transaksi_miliar || 0) - (a.nilai_transaksi_miliar || 0);
        });
        const enrichedCandidates = await mapWithConcurrency(prioritizedTv.slice(0, 25), 4, async (cand) => {
          let ret1m = null;
          let ret3m = null;
          let low3m = null;
          let high3m = null;
          try {
            const yUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(cand.ticker + ".JK")}?range=3mo&interval=1d`;
            const yRes = await fetchWithTimeout(yUrl, { headers: { ...BROWSER_HEADERS, "Accept": "application/json" } }, 9000).then(r => r.json());
            const r0 = yRes?.chart?.result?.[0];
            const closes = (r0?.indicators?.quote?.[0]?.close || []).filter(v => typeof v === "number" && v >= 50);
            const lows = (r0?.indicators?.quote?.[0]?.low || []).filter(v => typeof v === "number" && v >= 50);
            const highs = (r0?.indicators?.quote?.[0]?.high || []).filter(v => typeof v === "number" && v >= 50);
            if (closes.length >= 2) {
              const last = closes[closes.length - 1];
              const idx1m = Math.max(0, closes.length - 22);
              ret1m = Number((((last - closes[idx1m]) / closes[idx1m]) * 100).toFixed(2));
              ret3m = Number((((last - closes[0]) / closes[0]) * 100).toFixed(2));
              low3m = lows.length ? Math.round(Math.min(...lows)) : null;
              high3m = highs.length ? Math.round(Math.max(...highs)) : null;
            }
          } catch (_) {}

          const insiderMatch = matchTrustedInsiderForTicker(cand.ticker);
          const isOverextended = typeof ret1m === "number" && ret1m > 30;

          return {
            ...cand,
            ret_1m_pct: ret1m,
            ret_3m_pct: ret3m,
            support_3m: low3m,
            resistance_3m: high3m,
            insider_terdeteksi: insiderMatch,
            warning_pucuk: isOverextended
          };
        });

        const corpNewsForAI = (corporateNewsPool.length > 0 ? corporateNewsPool : finalRawNews.slice(0, 8)).map(n => ({
          judul: n.title,
          sumber: n.sumber,
          waktu: n.waktu,
          desc: n.desc,
          link: n.link,
          gambar: n.image || buildMarketFallbackThumbnail(n.title, "CATALYST")
        }));

        await sleep(800);
      const aiInv = await callGroqJSON(
        modelList.length > 1 ? [...modelList.slice(1), modelList[0]] : modelList,
          `Kamu adalah Kepala Analis Ekuitas & Special Situation / Catalyst STAR GROUP untuk saham BEI.
Evaluasi kandidat emiten berdasarkan 4 PILAR UTAMA dengan prinsip HIGH PROBABILITY (Skor >= ${MIN_HIGH_SCORE}) & READY ZONE:
1. AKUISISI_BACKDOOR: Akuisisi / Backdoor Listing / Pengendali Baru bereputasi & membawa added value.
2. RIGHTS_ISSUE_INJEKSI_ASET: Corporate Action (Rights Issue / HMETD / Private Placement) yang bertujuan INJEKSI ASET produktif.
3. EPS_GROWTH_CATALYST: Pertumbuhan EPS (Laba per Saham) positif/meningkat dengan valuasi PER wajar & likuiditas aktif.
4. INSIDER_SMART_MONEY: Akumulasi / kepemilikan >5% KSEI / pengendali konglomerasi bereputasi bersih (Lo Kheng Hong, Prajogo Pangestu, Boy Thohir, Anthoni Salim, Happy Hapsoro, Hermanto Tanoko, Grup Djarum, Aguan) atau katalis fundamental tokoh terpercaya.

ATURAN KETAT:
- HANYA beri skor >= 70 pada emiten yang benar-benar memiliki katalis kuat, likuiditas sehat, dan harga belum pucuk (ret_1m_pct <= 30%).
- Pilih maksimal 4 emiten terbaik yang memenuhi syarat READY & Skor Tinggi.

Balas HANYA JSON murni:
{
  "ringkasan_strategi": "2 kalimat ringkas kondisi peluang katalis korporasi & pergerakan smart money saat ini",
  "daftar_investment": [
    {
      "ticker": "KODE",
      "pilar_utama": "INSIDER_SMART_MONEY | AKUISISI_BACKDOOR | RIGHTS_ISSUE_INJEKSI_ASET | EPS_GROWTH_CATALYST",
      "label_pilar": "label singkat pilar katalis",
      "status_kelayakan": "HIGH CONVICTION | ACCUMULATE WATCH",
      "skor_multibagger": 86,
      "insider_tokoh": "Nama Tokoh / Pengendali / Insider KSEI jika relevan (atau kosongkan string jika tidak ada)",
      "insider_kategori": "INSIDER_KSEI_VALUE | PENGENDALI_KONGLOMERASI | ANALIS_FUNDAMENTAL_PUBLIK | NONE",
      "insider_catatan": "1 kalimat ringkas jejak kepemilikan / katalis tokoh & alasan risikonya terjaga",
      "eps_status": "EPS POSITIF / BERTUMBUH atau EPS PERLU KONFIRMASI LAPKEU",
      "katalis_korporasi": "penjelasan 1-2 kalimat soal katalis korporasi, insider/pengendali, & fundamental EPS",
      "area_akumulasi_min": 0,
      "area_akumulasi_max": 0,
      "target_tp_25": 0,
      "target_tp_50": 0,
      "target_multibagger": 0,
      "batas_invalidasi_sl": 0,
      "horizon_estimasi": "1 - 3 Bulan atau 3 - 6 Bulan",
      "risiko_utama": "risiko utama yang tetap perlu dipantau"
    }
  ]
}`,
         {
            tanggal_bursa: targetEod,
            macro_regime: macroResult.regime || "NORMAL",
            macro_risk_score: macroResult.risk_score || 3,
            corporate_news: corpNewsForAI.map(({ judul, sumber, waktu, desc }) => ({
              judul,
              sumber,
              waktu,
              desc: String(desc || "").slice(0, 140)
            })),
            candidates: enrichedCandidates.map(({ insider_terdeteksi, ...rest }) => ({
              ...rest,
              ...(insider_terdeteksi ? {
                insider_terdeteksi: {
                  nama: insider_terdeteksi.nama,
                  kategori: insider_terdeteksi.kategori,
                  role: insider_terdeteksi.role,
                  terkonfirmasi_berita: insider_terdeteksi.terkonfirmasi_berita,
                  keterbukaan_resmi: insider_terdeteksi.keterbukaan_resmi,
                  bukti_berita: String(insider_terdeteksi.bukti_berita || "").slice(0, 140)
                }
              } : {})
            }))
          },
          0.2
        );

        const candidateMap = new Map(enrichedCandidates.map(c => [c.ticker, c]));
        let rawList = Array.isArray(aiInv?.daftar_investment) ? aiInv.daftar_investment : [];
        if (rawList.length === 0) {
          rawList = enrichedCandidates
            .filter(c => !c.warning_pucuk && (c.insider_terdeteksi || (typeof c.eps_ttm === "number" && c.eps_ttm > 0)))
            .slice(0, 4)
            .map(c => ({
              ticker: c.ticker,
              pilar_utama: c.insider_terdeteksi ? "INSIDER_SMART_MONEY" : "EPS_GROWTH_CATALYST",
              label_pilar: c.insider_terdeteksi ? `Insider & Smart Money (${c.insider_terdeteksi.nama})` : "Pertumbuhan EPS & Likuiditas (Auto)",
              skor_multibagger: c.insider_terdeteksi ? 82 : 80,
              insider_tokoh: c.insider_terdeteksi?.nama || "",
              insider_kategori: c.insider_terdeteksi?.kategori || "NONE",
              insider_catatan: c.insider_terdeteksi ? `${c.insider_terdeteksi.nama} (${c.insider_terdeteksi.role}).` : "",
              katalis_korporasi: "Mode cadangan otomatis (tanpa AI): emiten likuid, harga belum pucuk, dengan dukungan EPS positif atau jejak insider/berita."
            }));
        }

        const daftarInvestment = [];
        for (const x of rawList
          .map(item => ({ ...item, ticker: String(item?.ticker || "").toUpperCase().replace(/\.JK$/i, "").trim() }))
          .filter(item => item.ticker && candidateMap.has(item.ticker))
          .slice(0, 6)) {
          const tk = x.ticker;
          const base = candidateMap.get(tk);
          const px = pickValidPrice(base.harga_close);
          if (px < 50) continue;

          const accMax = Number(x.area_akumulasi_max) > 50 ? bulatkanFraksiBEI(x.area_akumulasi_max) : bulatkanFraksiBEI(px * 1.02);
          const accMin = Number(x.area_akumulasi_min) > 50 ? bulatkanFraksiBEI(x.area_akumulasi_min) : bulatkanFraksiBEI(px * 0.93);
          const tp25 = Number(x.target_tp_25) > 50 ? bulatkanFraksiBEI(x.target_tp_25) : bulatkanFraksiBEI(px * 1.25);
          const tp50 = Number(x.target_tp_50) > 50 ? bulatkanFraksiBEI(x.target_tp_50) : bulatkanFraksiBEI(px * 1.50);
          const tpMulti = Number(x.target_multibagger) > 50 ? bulatkanFraksiBEI(x.target_multibagger) : bulatkanFraksiBEI(px * 2.00);
          const slInv = (Number(x.batas_invalidasi_sl) > 50 && Number(x.batas_invalidasi_sl) < px)
            ? bulatkanFraksiBEI(x.batas_invalidasi_sl)
            : bulatkanFraksiBEI(px * 0.88);
          const liveInfo = await fetchLiveStockData(tk, px);
          const safeLive = pickValidPrice(liveInfo.harga_live, px);

          const detectedInsider = base.insider_terdeteksi;
          const relatedNews = findRelatedNewsForTicker(tk, combinedNewsPool);
          const hasCatalystProof = Boolean(detectedInsider || relatedNews || (typeof base.eps_ttm === "number" && base.eps_ttm > 0));

          let calibratedScore = Number(x.skor_multibagger || 78);
          if (detectedInsider?.terkonfirmasi_berita) calibratedScore += 4;
          if (typeof base.eps_ttm === "number" && base.eps_ttm > 0) calibratedScore += 3;
          if (base.warning_pucuk) calibratedScore -= 22;
          if (!hasCatalystProof) calibratedScore -= 8;
          calibratedScore = Math.min(99, Math.max(40, Math.round(calibratedScore)));

          const inAccumZone = safeLive <= bulatkanFraksiBEI(accMax * 1.05) && safeLive > slInv;
          const isReady = safeLive >= 50 && calibratedScore >= MIN_HIGH_SCORE && !base.warning_pucuk && inAccumZone;

          if (!isReady) {
            console.warn(`CATALYST DROP ${tk}: score=${calibratedScore} (min=${MIN_HIGH_SCORE}), pucuk=${base.warning_pucuk}, inZone=${inAccumZone}, live=${safeLive}, accMax=${accMax}, sl=${slInv}`);
            continue;
          }

          const insiderTokoh = String(x.insider_tokoh || detectedInsider?.nama || "").trim();
          const insiderKategori = x.insider_kategori && x.insider_kategori !== "NONE"
            ? x.insider_kategori
            : (detectedInsider?.kategori || (insiderTokoh ? "PENGENDALI_KONGLOMERASI" : "NONE"));
          const insiderCatatan = String(x.insider_catatan || "").trim() || (
            detectedInsider
              ? `${detectedInsider.nama} (${detectedInsider.role}) tercatat terkait pada emiten ini dengan dukungan likuiditas sehat.`
              : ""
          );

          const epsText = x.eps_status || (
            typeof base.eps_ttm === "number"
              ? (base.eps_ttm > 0 ? `EPS TTM Positif (Rp ${base.eps_ttm})` : `EPS TTM ${base.eps_ttm} (Pantau Pemulihan)`)
              : "Pantau Laporan Keuangan Terbaru"
          );

          const pakaiBeritaInsider = Boolean(detectedInsider?.bukti_berita);
          const beritaJudul = pakaiBeritaInsider ? detectedInsider.bukti_berita : (relatedNews?.judul || "");
          const beritaLink = pakaiBeritaInsider ? (detectedInsider.bukti_link || "") : (relatedNews?.link || "");
          const beritaSumber = pakaiBeritaInsider ? (detectedInsider.bukti_sumber || "Berita Pasar") : (relatedNews?.sumber || "");
          const beritaWaktu = pakaiBeritaInsider ? (detectedInsider.bukti_waktu || "") : (relatedNews?.waktu || "");
          const rawBeritaGambar = pakaiBeritaInsider ? (detectedInsider.bukti_gambar || "") : (relatedNews?.gambar || "");
          const beritaGambar = beritaJudul && rawBeritaGambar && !rawBeritaGambar.startsWith("data:image/svg+xml") ? rawBeritaGambar : "";
          
          daftarInvestment.push({
            ticker: tk,
            tanggal_call: targetEod,
            jam_call: formatJamWIB(),
            harga_close: px,
            close: px,
            harga_open: liveInfo.harga_open,
            harga_live: safeLive,
            harga: safeLive,
            price: safeLive,
            harga_sekarang: safeLive,
            persen_naik: base.persen_naik,
            persen_live: (!liveInfo.has_today_session && liveInfo.persen_live === 0) ? base.persen_naik : liveInfo.persen_live,
            lonjakan_volume: base.lonjakan_volume,
            rvol: base.lonjakan_volume,
            mfi: liveInfo.mfi,
            mfi_valid: liveInfo.mfi_valid,
            ad_rising: liveInfo.ad_rising,
            bop: liveInfo.bop,
            vwap: liveInfo.vwap_intraday,
            atr_value: liveInfo.atr_value,
            atr_pct: liveInfo.atr_pct,
            nilai_transaksi_miliar: base.nilai_transaksi_miliar,
            ret_1m_pct: base.ret_1m_pct,
            ret_3m_pct: base.ret_3m_pct,
            eps_ttm: base.eps_ttm,
            per_ttm: base.per_ttm,
            eps_status: epsText,
            pilar_utama: x.pilar_utama || (insiderTokoh ? "INSIDER_SMART_MONEY" : "EPS_GROWTH_CATALYST"),
            label_pilar: x.label_pilar || (insiderTokoh ? `Insider & Smart Money (${insiderTokoh})` : "Katalis Korporasi & Pertumbuhan EPS"),
            status_kelayakan: calibratedScore >= 86 ? "HIGH CONVICTION" : "ACCUMULATE WATCH",
            status_ready: "READY",
            score_sinyal: calibratedScore,
            skor_multibagger: calibratedScore,
            probabilitas_label: `READY • SCORE ${calibratedScore}/100`,
            berita_gambar: beritaGambar,
            berita_judul: beritaJudul,
            berita_link: beritaLink,
            berita_sumber: beritaSumber,
            berita_waktu: beritaWaktu,
            ...(relatedNews ? { berita_terkait: relatedNews } : {}),
            insider_tokoh: insiderTokoh,
            insider_kategori: insiderKategori,
            insider_catatan: insiderCatatan,
            warning_pucuk: Boolean(base.warning_pucuk),
            katalis_korporasi: `[READY • Score ${calibratedScore}/100] ${x.katalis_korporasi || "Teridentifikasi aktivitas korporasi, dukungan pengendali bereputasi, dan prospek pertumbuhan kinerja."}`,
            area_akumulasi_min: accMin,
            area_akumulasi_max: accMax,
            target_tp_25: tp25,
            target_tp_50: tp50,
            target_multibagger: tpMulti,
            batas_invalidasi_sl: slInv,
            horizon_estimasi: x.horizon_estimasi || "2 - 6 Bulan",
            risiko_utama: x.risiko_utama || "Perubahan jadwal aksi korporasi, dilusi saham baru, dan volatilitas pasar.",
            live_updated_wib: liveInfo.live_updated_wib,
            ...(liveInfo.riwayat_harga ? { riwayat_harga: liveInfo.riwayat_harga } : {}),
            ...(Array.isArray(liveInfo.intraday_series) ? { intraday_series: liveInfo.intraday_series } : {})
          });
        }

        daftarInvestment.sort((a, b) => (b.skor_multibagger || 0) - (a.skor_multibagger || 0));

        if (daftarInvestment.length === 0 && Array.isArray(invOld.daftar_investment) && invOld.daftar_investment.length > 0) {
          console.warn(`Hasil scan Catalyst baru 0 emiten READY >= ${MIN_HIGH_SCORE}; mempertahankan ${invOld.daftar_investment.length} emiten sebelumnya.`);
          invScanSucceeded = true;
          return;
        }

        if (daftarInvestment.length === 0) {
          console.warn(`Hasil scan Catalyst 0 emiten yang lolos filter ketat READY + Score >= ${MIN_HIGH_SCORE}.`);
          await logSystemError(
            "WARNING",
            "INVESTMENT",
            `0 emiten Catalyst lolos filter READY >= ${MIN_HIGH_SCORE}`,
            `rawList=${rawList.length}, enriched=${enrichedCandidates.length}, aiOk=${Boolean(aiInv)}, newsCorp=${corporateNewsPool.length}`
          );
          return;
        }

        const investmentPayload = {
          tanggal_bursa: targetEod,
          updated_at: new Date().toISOString(),
          min_score_required: MIN_HIGH_SCORE,
          filter_policy: `READY_AND_SCORE_${MIN_HIGH_SCORE}_PLUS`,
          shock_halt: Boolean(macroResult.shock_halt),
          macro_regime: macroResult.regime || "NORMAL",
          macro_risk_score: macroResult.risk_score || 3,
          ringkasan_strategi: aiInv?.ringkasan_strategi || `Seleksi ketat emiten Catalyst berstatus READY dengan skor >= ${MIN_HIGH_SCORE}/100 berbasis jejak insider/pengendali, aksi korporasi, dan pertumbuhan EPS.`,
          katalis_berita_terdeteksi: corpNewsForAI.slice(0, 6),
          daftar_investment: daftarInvestment.slice(0, 4)
        };

        await fbWrite("investment_signals", "PUT", investmentPayload);
        invScanSucceeded = true;
        console.log(`SUKSES FIREBASE: ${daftarInvestment.length} kandidat Catalyst READY (Score >= ${MIN_HIGH_SCORE}) tersimpan.`);
      } catch (e) {
        console.warn("Modul Investment mengalami kendala:", e.message);
        await logSystemError("WARNING", "INVESTMENT", "Gagal memperbarui data investment_signals", e.message);
      }
    }

    if (false) {
      await fbWrite("bpjs_signals", "PUT", {
        tanggal_bursa: targetEod,
        updated_at: new Date().toISOString(),
        shock_halt: true,
        shock_reason: macroResult.ringkasan_makro,
        shock_headline: macroResult.headline_utama,
        daftar_sinyal: [],
        funnel_tahap1: [],
        alasan_seleksi_ai: "Sinyal ditahan otomatis oleh Macro Risk Guard: " + macroResult.headline_utama
      });
      await fbWrite("investment_signals", "PUT", {
        tanggal_bursa: targetEod,
        updated_at: new Date().toISOString(),
        shock_halt: true,
        macro_regime: macroResult.regime || "MARKET_SHOCK_HALT",
        macro_risk_score: macroResult.risk_score || 8,
        ringkasan_strategi: "Akumulasi ditahan sementara akibat guncangan makro: " + macroResult.headline_utama,
        katalis_berita_terdeteksi: [],
        daftar_investment: []
      });
      await fbWrite("bpjs_meta", "PATCH", {
        quota_date: todayStr,
        last_inv_scan_date: metaOld.last_inv_scan_date || "-",
        ai_calls_today: aiCallsToday,
        groq_calls_today: aiCallsToday,
        last_news_sync: new Date().toISOString(),
        last_signal_sync: new Date().toISOString(),
        last_investment_sync: new Date().toISOString(),
        news_telemetry: newsTelemetryPayload
      });
      console.log("MARKET SHOCK HALT AKTIF.");
      return;
    }

    if (!isFullRun) {
      // Pastikan Morning Flow tetap terisi jika node bpjs_signals masih kosong
      await runMorningFlowScan(targetEod, macroResult, combinedNewsPool, false);

      if (isObActiveWindow) {
        await refreshIntradayLivePrices(isMarketHours, todayStr, combinedNewsPool);
      } else {
        await syncAndRotateScalpingSignals(false, todayStr, combinedNewsPool);
      }
      await fbWrite("bpjs_meta", "PATCH", {
        quota_date: todayStr,
        ai_calls_today: aiCallsToday,
        groq_calls_today: aiCallsToday,
        last_news_sync: new Date().toISOString(),
        ...(isMarketHours ? { last_live_chart_sync: new Date().toISOString() } : {}),
        news_telemetry: newsTelemetryPayload
      });
      console.log("Update berita bergambar, makro, & sinyal READY selesai.");
      return;
    }

    // 1. Jalankan modul Morning Flow (mengisi bpjs_signals jika belum terisi atau jika mode morning/full dipaksa)
  const forceMorning = isManualRun && (inputMode === "morning" || inputMode === "bpjs_eod" || inputMode === "full");
  const morningOk = await runMorningFlowScan(targetEod, macroResult, combinedNewsPool, forceMorning);
    // 2. Jalankan modul Catalyst & Accum
    await runInvestmentMultibaggerScan();

    // 3. Sinkronkan harga live Morning Flow & Intraday
    if (isObActiveWindow) {
      await refreshIntradayLivePrices(isMarketHours, todayStr, combinedNewsPool);
    } else {
      await syncAndRotateScalpingSignals(false, todayStr, combinedNewsPool);
    }

    await fbWrite("bpjs_meta", "PATCH", {
      quota_date: todayStr,
      ...(morningOk ? { last_signal_sync: new Date().toISOString() } : {}),
      ...(invScanSucceeded ? { last_inv_scan_date: targetEod } : {}),
      ai_calls_today: aiCallsToday,
      groq_calls_today: aiCallsToday,
      last_news_sync: new Date().toISOString(),
      last_investment_sync: new Date().toISOString(),
      last_inv_attempt_ts: Date.now(),
      news_telemetry: newsTelemetryPayload
    });
    console.log("Full run selesai (Berita Groq AI, Morning Flow, Catalyst, & Live Sync BEI).");
  } catch (err) {
    console.error("Engine Error:", err);
    await logSystemError(
      "ERROR",
      "SYSTEM",
      "Engine.js berhenti karena error tak terduga",
      err?.stack || err?.message || String(err)
    );
    process.exit(1);
  }
})();
