(async () => {
  const DB = (process.env.FIREBASE_DB_URL || "https://cypherflow-42230-default-rtdb.asia-southeast1.firebasedatabase.app").replace(/\/+$/, "");
  const IA = (process.env.INDEXALPHA_API_KEY || "").trim();
  const GR = (process.env.GROQ_API_KEY || "").trim();
  const MIN_HIGH_SCORE = Math.max(70, Math.min(95, Number(process.env.MIN_SIGNAL_SCORE || 80)));

  const BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7"
  };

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

  // Thumbnail fallback SVG bersih agar kartu berita selalu memiliki visual yang rapi
  function buildMarketFallbackThumbnail(label = "MARKET UPDATE", tag = "IDX") {
    const safeLabel = String(label || "MARKET UPDATE").replace(/[<>&"']/g, "").slice(0, 34).toUpperCase();
    const safeTag = String(tag || "IDX").replace(/[<>&"']/g, "").slice(0, 12).toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#12151A"/><stop offset="100%" stop-color="#1F2530"/></linearGradient><linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#B48A3E"/><stop offset="50%" stop-color="#D4AF6A"/><stop offset="100%" stop-color="#F3E5AB"/></linearGradient></defs><rect width="800" height="450" fill="url(#bg)"/><g stroke="#2A303C" stroke-width="1"><line x1="0" y1="90" x2="800" y2="90"/><line x1="0" y1="180" x2="800" y2="180"/><line x1="0" y1="270" x2="800" y2="270"/><line x1="0" y1="360" x2="800" y2="360"/></g><path d="M60 330 L210 280 L340 305 L510 190 L640 215 L740 125" fill="none" stroke="url(#gold)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="740" cy="125" r="8" fill="#10B981"/><rect x="48" y="44" width="140" height="34" rx="8" fill="#D4AF6A" fill-opacity="0.18" stroke="#D4AF6A"/><text x="118" y="66" text-anchor="middle" fill="#D4AF6A" font-family="sans-serif" font-size="14" font-weight="bold">${safeTag}</text><text x="48" y="395" fill="#F8FAFC" font-family="sans-serif" font-size="22" font-weight="bold">${safeLabel}</text><text x="752" y="395" text-anchor="end" fill="#D4AF6A" font-family="sans-serif" font-size="14" font-weight="bold">CYPHERFLOW • STAR GROUP</text></svg>`;
    return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  }

  async function fbWrite(path, method, data) {
    const res = await fetchWithTimeout(`${DB}/${path}.json`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }, 15000);
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Firebase ${method} ${path} gagal (HTTP ${res.status}): ${errText}`);
    }
    return res.json().catch(() => null);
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

      const allErr = await fetchWithTimeout(`${DB}/bpjs_errors.json?shallow=true`, {}, 8000).then(r => r.json()).catch(() => null);
      if (allErr && typeof allErr === "object") {
        const keys = Object.keys(allErr).sort();
        if (keys.length > 40) {
          const toDelete = keys.slice(0, keys.length - 40);
          await Promise.all(
            toDelete.map(k => fetchWithTimeout(`${DB}/bpjs_errors/${k}.json`, { method: "DELETE" }, 8000).catch(() => null))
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

  function getFraksiBEI(harga) {
    const h = Math.round(harga);
    if (h >= 5000) return 25;
    if (h >= 2000) return 10;
    if (h >= 500) return 5;
    if (h >= 200) return 2;
    return 1;
  }

  function bulatkanFraksiBEI(harga) {
    const h = Math.round(harga);
    const f = getFraksiBEI(h);
    return Math.max(1, Math.round(h / f) * f);
  }

  function hitungPlanBpjsRealistis(hargaClose) {
    const close = Math.max(50, Math.round(hargaClose));
    const tick = getFraksiBEI(close);

    const rawMaxEntry = bulatkanFraksiBEI(close * 1.012);
    const maxEntry = Math.min(close + tick * 3, Math.max(close + tick, rawMaxEntry));

    let cutLoss = bulatkanFraksiBEI(close * 0.98);
    if (cutLoss >= close - tick * 2) {
      cutLoss = Math.max(50, close - tick * 3);
    }

    const riskRupiah = Math.max(tick * 2, maxEntry - cutLoss);

    const minTpByRR = maxEntry + Math.ceil((riskRupiah * 1.6) / tick) * tick;
    const minTpByPct = bulatkanFraksiBEI(maxEntry * 1.038);
    const minTpByTick = maxEntry + tick * 5;
    const targetTp = Math.max(minTpByRR, minTpByPct, minTpByTick);

    const rrRatio = Number(((targetTp - maxEntry) / riskRupiah).toFixed(2));
    return {
      max_beli_pagi: maxEntry,
      target_tp: targetTp,
      cut_loss: cutLoss,
      risk_reward_ratio: rrRatio
    };
  }

  function hitungPlanScalpingIntraday(hargaEntry) {
    const entry = Math.max(50, Math.round(hargaEntry));
    const tick = getFraksiBEI(entry);

    const targetTp = Math.max(entry + tick * 3, bulatkanFraksiBEI(entry * 1.035));
    let cutLoss = bulatkanFraksiBEI(entry * 0.982);
    if (cutLoss >= entry - tick) {
      cutLoss = Math.max(50, entry - tick * 2);
    }

    return {
      entry,
      harga_close: entry,
      max_beli_pagi: entry,
      target_tp: targetTp,
      tp: targetTp,
      cut_loss: cutLoss,
      sl: cutLoss
    };
  }

  // Pencocokan Berita Bergambar dengan Kode Emiten
  function findRelatedNewsForTicker(ticker, newsPool = []) {
    const tk = String(ticker || "").toUpperCase();
    if (!tk || !Array.isArray(newsPool) || newsPool.length === 0) return null;

    const tickerRegex = new RegExp(`\\b${tk}\\b`);
    const matched = newsPool.find(n => {
      const text = `${n.title || n.judul || ""} ${n.desc || n.ringkasan || ""}`;
      if (tickerRegex.test(text)) return true;
      if (Array.isArray(n.insiderInfo?.tickers) && n.insiderInfo.tickers.includes(tk)) return true;
      return false;
    });

    if (!matched) return null;
    const judul = matched.title || matched.judul || "";
    const sumber = matched.sumber || "Berita Pasar";
    return {
      judul,
      sumber,
      waktu: matched.waktu || "Terkini",
      link: matched.link || "",
      gambar: matched.image || matched.gambar || buildMarketFallbackThumbnail(judul, tk),
      dampak: matched.dampak || "POSITIF"
    };
  }

  // =========================================================================
  // SCORING & READINESS ENGINE (STRICT: HANYA READY + SCORE >= 80 YANG LOLOS)
  // =========================================================================
  function evaluateMorningReadinessAndScore(sig, relatedNews = null, macroRegime = "NORMAL") {
    const dom3 = Number(sig.dominasi_top3 || 0);
    const rvol = Number(sig.lonjakan_volume || 1);
    const chg = Number(sig.persen_naik || 0);
    const rr = Number(sig.risk_reward_ratio || 1.5);
    const valMiliar = Number(sig.nilai_transaksi_miliar || 0);

    // 1. Dominasi Top 3 Buyer (Maks 40 poin)
    let scoreDom = 15;
    if (dom3 >= 52) scoreDom = 40;
    else if (dom3 >= 45) scoreDom = 36;
    else if (dom3 >= 40) scoreDom = 32;
    else if (dom3 >= 35) scoreDom = 27;

    // 2. Lonjakan Volume Relatif (Maks 25 poin)
    let scoreVol = 10;
    if (rvol >= 2.8) scoreVol = 25;
    else if (rvol >= 2.0) scoreVol = 22;
    else if (rvol >= 1.5) scoreVol = 18;
    else if (rvol >= 1.3) scoreVol = 15;

    // 3. Momentum Kenaikan Sehat / Tidak Overextended (Maks 20 poin)
    let scoreMom = 10;
    if (chg >= 2.2 && chg <= 7.5) scoreMom = 20;
    else if (chg > 7.5 && chg <= 10.0) scoreMom = 15;
    else if (chg >= 1.5 && chg < 2.2) scoreMom = 14;
    else if (chg > 10.0) scoreMom = 8;

    // 4. Risk-Reward, Likuiditas & Katalis Berita (Maks 15 poin)
    let scoreCat = 6;
    if (rr >= 1.8) scoreCat += 4;
    else if (rr >= 1.5) scoreCat += 2;
    if (valMiliar >= 20) scoreCat += 2;
    if (relatedNews && relatedNews.dampak !== "GUNCANGAN") scoreCat += 3;
    else if (macroRegime === "BULLISH_CATALYST" || macroRegime === "NORMAL") scoreCat += 2;
    scoreCat = Math.min(15, scoreCat);

    const totalScore = Math.min(99, Math.round(scoreDom + scoreVol + scoreMom + scoreCat));

    const gapOk = String(sig.status_gap || "") !== "LEWATI GAP";
    const liveOk = String(sig.status_live_tpsl || "") !== "HIT SL";
    const validDom = sig.sinyal === "VALID BPJS" || dom3 >= 35;

    const isReady = totalScore >= MIN_HIGH_SCORE && validDom && gapOk && liveOk;

    return {
      score_sinyal: totalScore,
      status_ready: isReady ? "READY" : "WAIT",
      probabilitas_label: isReady ? `READY • SCORE ${totalScore}/100` : `FILTERED (${totalScore}/100)`,
      ...(relatedNews ? { berita_terkait: relatedNews, berita_gambar: relatedNews.gambar } : {})
    };
  }

  function evaluateIntradayReadinessAndScore(cand, relatedNews = null) {
    const rvol = Number(cand.lonjakan_volume || cand.rvol || 1);
    const chg = Number(cand.persen_live ?? cand.persen_naik ?? cand.change_pct ?? 0);
    const valMiliar = Number(cand.nilai_transaksi_miliar || cand.val_miliar || 0);
    const px = Number(cand.harga_live || cand.close || cand.entry || 0);
    const vwap = Number(cand.vwap || px);
    const aboveVwap = vwap > 0 ? px >= vwap : true;
    const distFromVwapPct = vwap > 0 ? ((px - vwap) / vwap) * 100 : 0;

    // 1. Relative Volume Intraday (Maks 35 poin)
    let scoreVol = 12;
    if (rvol >= 3.2) scoreVol = 35;
    else if (rvol >= 2.4) scoreVol = 30;
    else if (rvol >= 1.8) scoreVol = 25;
    else if (rvol >= 1.4) scoreVol = 19;

    // 2. Posisi Harga terhadap VWAP (Maks 25 poin)
    let scoreVwap = 6;
    if (aboveVwap && distFromVwapPct >= 0 && distFromVwapPct <= 2.5) scoreVwap = 25;
    else if (aboveVwap && distFromVwapPct > 2.5 && distFromVwapPct <= 4.5) scoreVwap = 19;
    else if (aboveVwap) scoreVwap = 14;

    // 3. Momentum Intraday Terukur (Maks 25 poin)
    let scoreMom = 10;
    if (chg >= 2.0 && chg <= 7.5) scoreMom = 25;
    else if (chg > 7.5 && chg <= 9.5) scoreMom = 18;
    else if (chg >= 1.5 && chg < 2.0) scoreMom = 16;
    else if (chg > 9.5) scoreMom = 9;

    // 4. Likuiditas & Katalis Berita (Maks 15 poin)
    let scoreLiq = 6;
    if (valMiliar >= 25) scoreLiq += 6;
    else if (valMiliar >= 10) scoreLiq += 4;
    if (relatedNews && relatedNews.dampak !== "GUNCANGAN") scoreLiq += 3;
    scoreLiq = Math.min(15, scoreLiq);

    const totalScore = Math.min(99, Math.round(scoreVol + scoreVwap + scoreMom + scoreLiq));
    const liveOk = String(cand.status_live_tpsl || "") !== "HIT SL";
    const notOverextended = chg <= 9.5;

    const isReady = totalScore >= MIN_HIGH_SCORE && aboveVwap && notOverextended && liveOk;

    return {
      score_sinyal: totalScore,
      status_ready: isReady ? "READY" : "WAIT",
      sinyal: totalScore >= 88 ? "HOT BREAKOUT" : "SCALP READY",
      probabilitas_label: isReady ? `READY • SCORE ${totalScore}/100` : `FILTERED (${totalScore}/100)`,
      ...(relatedNews ? { berita_terkait: relatedNews, berita_gambar: relatedNews.gambar } : {})
    };
  }

  // Tarik data harian (1mo) + intraday real-time (1d/5m)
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
    const dailyCloses = (d0?.indicators?.quote?.[0]?.close || [])
      .filter(v => typeof v === "number" && v > 0)
      .slice(-24)
      .map(v => Math.round(v));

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

    const todayIntraday = [];
    let firstCandleOpenToday = 0;
    let highToday = 0;
    let lowToday = 0;

    for (let idx = 0; idx < iTimestamps.length; idx++) {
      const candleDateObj = new Date(iTimestamps[idx] * 1000);
      const tsDate = getWIBDateStr(candleDateObj);
      if (tsDate !== todayWIB) continue;

      const cClose = Number(iCloses[idx] || 0);
      const cOpen = Number(iOpens[idx] || 0);
      const cHigh = Number(iHighs[idx] || 0);
      const cLow = Number(iLows[idx] || 0);

      if (firstCandleOpenToday <= 0 && cOpen > 0) {
        firstCandleOpenToday = Math.round(cOpen);
      }
      if (cHigh > highToday) highToday = Math.round(cHigh);
      if (cLow > 0 && (lowToday === 0 || cLow < lowToday)) lowToday = Math.round(cLow);

      if (cClose > 0) {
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

    let hargaOpen = null;
    let hargaLive = fallbackClose || (dailyCloses[dailyCloses.length - 1] || 0);

    if (hasTodaySession) {
      const rawOpen = Number(iMeta.regularMarketOpen || 0) || firstCandleOpenToday;
      if (rawOpen > 0) hargaOpen = Math.round(rawOpen);

      const rawLive =
        Number(iMeta.regularMarketPrice || 0) ||
        (todayIntraday.length > 0 ? todayIntraday[todayIntraday.length - 1].price : 0);
      if (rawLive > 0) hargaLive = Math.round(rawLive);
    }

    const basePrev = fallbackClose > 0
      ? fallbackClose
      : (Number(iMeta.chartPreviousClose || iMeta.previousClose || 0) || hargaLive);

    const persenLive = basePrev > 0 && hargaLive > 0
      ? Number((((hargaLive - basePrev) / basePrev) * 100).toFixed(2))
      : 0;

    let combinedSeries = [...dailyCloses];
    if (todayIntraday.length > 0) {
      const intraPrices = todayIntraday.slice(-24).map(p => p.price);
      combinedSeries = [...dailyCloses.slice(-16), ...intraPrices];
    } else if (hargaLive > 0 && combinedSeries.length > 0) {
      combinedSeries[combinedSeries.length - 1] = hargaLive;
    }

    return {
      harga_open: hargaOpen,
      harga_live: hargaLive,
      persen_live: persenLive,
      high_today: highToday > 0 ? highToday : hargaLive,
      low_today: lowToday > 0 ? lowToday : hargaLive,
      riwayat_harga: combinedSeries.length >= 2 ? combinedSeries : null,
      intraday_series: todayIntraday.slice(-40),
      live_updated_wib: formatJamWIB()
    };
  }

  function evaluateGapAndLiveStatus(sig, liveInfo) {
    const closePrev = Number(sig.harga_close || sig.close || sig.entry || 0);
    const maxEntry = Number(sig.max_beli_pagi || sig.entry || closePrev);
    const tp = Number(sig.target_tp || sig.tp || 0);
    const sl = Number(sig.cut_loss || sig.sl || 0);
    const openPx = Number(liveInfo?.harga_open || sig.harga_open || 0);
    const livePx = Number(liveInfo?.harga_live || closePrev);
    const highPx = Number(liveInfo?.high_today || livePx);
    const lowPx = Number(liveInfo?.low_today || livePx);

    let statusGap = "MENUNGGU OPEN 09:00";
    let selisihGapPersen = 0;

    if (openPx > 0 && closePrev > 0) {
      selisihGapPersen = Number((((openPx - closePrev) / closePrev) * 100).toFixed(2));
      statusGap = openPx <= maxEntry ? "LAYAK BELI" : "LEWATI GAP";
    }

    const prevStatus = String(sig.status_live_tpsl || sig.status || "").toUpperCase();
    let statusLiveTpsl = "MENUNGGU SESI";
    if (prevStatus === "HIT TP" || prevStatus === "HIT SL") {
      statusLiveTpsl = prevStatus;
    } else if (openPx > 0 || livePx > 0) {
      if (tp > 0 && (highPx >= tp || livePx >= tp)) statusLiveTpsl = "HIT TP";
      else if (sl > 0 && ((lowPx > 0 && lowPx <= sl) || (livePx > 0 && livePx <= sl))) statusLiveTpsl = "HIT SL";
      else if (openPx > 0) statusLiveTpsl = "LIVE MARKET";
    }

    return {
      harga_open: openPx > 0 ? openPx : null,
      harga_live: livePx > 0 ? livePx : closePrev,
      persen_live: liveInfo?.persen_live ?? sig.persen_naik ?? 0,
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
      const histToday = await fetchWithTimeout(`${DB}/bpjs_history/${todayStr}.json`, {}, 9000)
        .then(r => r.json())
        .catch(() => null);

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
          ? Number(item.target_tp || item.tp || item.harga_live || 0)
          : Number(item.cut_loss || item.sl || item.harga_live || 0);

        const archivedEntry = {
          ...item,
          ticker: tk,
          tipe_sinyal: "SCALPING",
          sinyal: item.sinyal || "SCALPING INTRADAY",
          tanggal_call: item.tanggal_call || todayStr,
          jam_call: item.jam_call || formatJamWIB(),
          harga_close: Number(item.harga_close || item.entry || item.close || 0),
          max_beli_pagi: Number(item.max_beli_pagi || item.entry || item.harga_close || 0),
          target_tp: Number(item.target_tp || item.tp || 0),
          cut_loss: Number(item.cut_loss || item.sl || 0),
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
      }, 12000).then(r => r.json()).catch(() => ({ data: [] }));

      const rawRows = (res.data || [])
        .map(r => ({
          ticker: String(r.d?.[0] || "").toUpperCase(),
          close: Math.round(r.d?.[1] || 0),
          change_pct: Number((r.d?.[2] || 0).toFixed(2)),
          val_miliar: Number(((r.d?.[3] || 0) / 1e9).toFixed(2)),
          rvol: Number((r.d?.[4] || 1).toFixed(2)),
          vwap: r.d?.[5] ? Math.round(r.d[5]) : null
        }))
        .filter(item => item.ticker && item.close > 0 && !excludeTickersSet.has(item.ticker));

      const freshList = [];
      for (const cand of rawRows) {
        if (freshList.length >= neededCount) break;
        const liveInfo = await fetchLiveStockData(cand.ticker, cand.close);
        const refPx = liveInfo.harga_live > 0 ? liveInfo.harga_live : cand.close;
        const plan = hitungPlanScalpingIntraday(refPx);
        const relatedNews = findRelatedNewsForTicker(cand.ticker, newsPool);

        const draftSignal = {
          ticker: cand.ticker,
          tanggal_call: getWIBDateStr(),
          jam_call: formatJamWIB(),
          ...plan,
          harga_open: liveInfo.harga_open,
          harga_live: refPx,
          persen_naik: cand.change_pct,
          persen_live: liveInfo.persen_live || cand.change_pct,
          lonjakan_volume: cand.rvol,
          nilai_transaksi_miliar: cand.val_miliar,
          vwap: cand.vwap || refPx,
          status_live_tpsl: "LIVE MARKET",
          status_gap: "LAYAK BELI",
          live_updated_wib: liveInfo.live_updated_wib,
          ...(liveInfo.riwayat_harga ? { riwayat_harga: liveInfo.riwayat_harga } : {}),
          ...(Array.isArray(liveInfo.intraday_series) ? { intraday_series: liveInfo.intraday_series } : {})
        };

        const readiness = evaluateIntradayReadinessAndScore(draftSignal, relatedNews);
        // STRICT FILTER: Hanya loloskan yang READY dan Score >= MIN_HIGH_SCORE (80)
        if (readiness.status_ready !== "READY" || readiness.score_sinyal < MIN_HIGH_SCORE) {
          continue;
        }

        freshList.push({
          ...draftSignal,
          ...readiness,
          alasan: `[READY • Score ${readiness.score_sinyal}/100] Volume ${cand.rvol}x rata-rata, harga di atas VWAP (Rp ${(cand.vwap || refPx).toLocaleString("id-ID")}), momentum +${cand.change_pct}% dengan transaksi Rp ${cand.val_miliar} M.`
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
      const scalpObj = await fetchWithTimeout(`${DB}/scalping_signals.json`, {}, 10000)
        .then(r => r.json())
        .catch(() => null);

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

          const liveInfo = await fetchLiveStockData(tk, Number(sc.harga_close || sc.close || sc.entry || 0));
          const patch = evaluateGapAndLiveStatus(sc, liveInfo);
          const merged = { ...sc, ticker: tk, ...patch };
          const relatedNews = sc.berita_terkait || findRelatedNewsForTicker(tk, newsPool);
          const readiness = evaluateIntradayReadinessAndScore(merged, relatedNews);
          return { ...merged, ...readiness };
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

      const histToday = await fetchWithTimeout(`${DB}/bpjs_history/${todayStr}/scalping_sinyal.json`, {}, 8000)
        .then(r => r.json())
        .catch(() => null);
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

      return { activeCount: finalScalpList.length, movedToHistory: newlyHitItems.length };
    } catch (e) {
      console.warn("Sinkronisasi & rotasi Scalping gagal:", e.message);
      return { activeCount: 0, movedToHistory: 0 };
    }
  }

  // Update cepat Harga Open 09:00 WIB & Chart Intraday Real-Time untuk Morning Flow, Catalyst, & Intraday
  async function refreshIntradayLivePrices(isMarketHours, todayStr, newsPool = []) {
    try {
      const [bpjsObj, invObj] = await Promise.all([
        fetchWithTimeout(`${DB}/bpjs_signals.json`, {}, 10000).then(r => r.json()).catch(() => null),
        fetchWithTimeout(`${DB}/investment_signals.json`, {}, 10000).then(r => r.json()).catch(() => null)
      ]);

      let updatedCount = 0;

      if (bpjsObj && Array.isArray(bpjsObj.daftar_sinyal) && bpjsObj.daftar_sinyal.length > 0) {
        const evaluatedSignals = await mapWithConcurrency(bpjsObj.daftar_sinyal, 3, async (sig) => {
          if (!sig || !sig.ticker) return null;
          const liveInfo = await fetchLiveStockData(sig.ticker, Number(sig.harga_close || 0));
          const patch = evaluateGapAndLiveStatus(sig, liveInfo);
          const merged = { ...sig, ...patch };
          const relatedNews = sig.berita_terkait || findRelatedNewsForTicker(sig.ticker, newsPool);
          const readiness = evaluateMorningReadinessAndScore(merged, relatedNews, bpjsObj.macro_regime || "NORMAL");
          updatedCount++;
          return { ...merged, ...readiness };
        });

        // Pertahankan HANYA sinyal Morning Flow yang READY & Score >= MIN_HIGH_SCORE (atau sudah HIT TP)
        const readySignals = evaluatedSignals
          .filter(Boolean)
          .filter(s => (s.status_ready === "READY" && Number(s.score_sinyal || 0) >= MIN_HIGH_SCORE) || s.status_live_tpsl === "HIT TP")
          .sort((a, b) => (b.score_sinyal || 0) - (a.score_sinyal || 0));

        await fbWrite("bpjs_signals", "PATCH", {
          daftar_sinyal: readySignals,
          min_score_required: MIN_HIGH_SCORE,
          filter_policy: `READY_AND_SCORE_${MIN_HIGH_SCORE}_PLUS`,
          live_price_updated_at: new Date().toISOString()
        });

        if (bpjsObj.tanggal_bursa) {
          const histNode = await fetchWithTimeout(`${DB}/bpjs_history/${bpjsObj.tanggal_bursa}.json`, {}, 8000)
            .then(r => r.json())
            .catch(() => null);
          const preservedScalp = Array.isArray(histNode?.daftar_sinyal)
            ? histNode.daftar_sinyal.filter(x => x && x.tipe_sinyal === "SCALPING")
            : [];
          await fbWrite(`bpjs_history/${bpjsObj.tanggal_bursa}`, "PATCH", {
            daftar_sinyal: [...readySignals, ...preservedScalp],
            updated_at: new Date().toISOString()
          });
        }
      }

      if (invObj && Array.isArray(invObj.daftar_investment) && invObj.daftar_investment.length > 0) {
        const updatedInv = await mapWithConcurrency(invObj.daftar_investment, 3, async (inv) => {
          if (!inv || !inv.ticker) return null;
          const liveInfo = await fetchLiveStockData(inv.ticker, Number(inv.harga_close || 0));
          const accMax = Number(inv.area_akumulasi_max || inv.harga_close || 0);
          const slInv = Number(inv.batas_invalidasi_sl || 0);
          const skor = Number(inv.skor_multibagger || inv.score_sinyal || 80);
          const inZone = accMax > 0 ? liveInfo.harga_live <= accMax : true;
          const aboveSl = slInv > 0 ? liveInfo.harga_live > slInv : true;
          const isReady = skor >= MIN_HIGH_SCORE && !inv.warning_pucuk && inZone && aboveSl;

          return {
            ...inv,
            score_sinyal: skor,
            skor_multibagger: skor,
            status_ready: isReady ? "READY" : "WAIT",
            probabilitas_label: isReady ? `READY • SCORE ${skor}/100` : `WAIT (${skor}/100)`,
            harga_open: liveInfo.harga_open || inv.harga_open || null,
            harga_live: liveInfo.harga_live,
            persen_live: liveInfo.persen_live,
            live_updated_wib: liveInfo.live_updated_wib,
            ...(liveInfo.riwayat_harga ? { riwayat_harga: liveInfo.riwayat_harga } : {}),
            ...(Array.isArray(liveInfo.intraday_series) ? { intraday_series: liveInfo.intraday_series } : {})
          };
        });

        const readyInv = updatedInv
          .filter(Boolean)
          .filter(x => x.status_ready === "READY" && Number(x.skor_multibagger || 0) >= MIN_HIGH_SCORE)
          .sort((a, b) => (b.skor_multibagger || 0) - (a.skor_multibagger || 0));

        await fbWrite("investment_signals", "PATCH", {
          daftar_investment: readyInv,
          min_score_required: MIN_HIGH_SCORE,
          filter_policy: `READY_AND_SCORE_${MIN_HIGH_SCORE}_PLUS`,
          live_price_updated_at: new Date().toISOString()
        });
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
    const inputMode = (process.env.INPUT_MODE || "auto").trim();
    const isManualRun = process.env.IS_MANUAL === "true";

    console.log(`Start Engine | WIB: ${formatWaktuLogWIB()} | Mode: ${inputMode} | MinScore: ${MIN_HIGH_SCORE} | Manual: ${isManualRun}`);

    if (!GR) {
      await logSystemError(
        "WARNING",
        "CONFIG",
        "GROQ_API_KEY belum diatur di GitHub Secrets",
        "Tambahkan secret GROQ_API_KEY pada Settings > Secrets and variables > Actions."
      );
    }

    if (inputMode === "intraday") {
      const cachedNews = await fetchWithTimeout(`${DB}/bpjs_news/berita_valid.json`, {}, 8000).then(r => r.json()).catch(() => []);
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
        const resp = await fetchWithTimeout(articleUrl, {
          headers: BROWSER_HEADERS,
          redirect: "follow"
        }, 6500);
        if (!resp.ok) return "";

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

    const [metaOldRaw, newsOldRaw, bpjsOldRaw, invOldRaw] = await Promise.all([
      fetchWithTimeout(`${DB}/bpjs_meta.json`, {}, 10000).then(r => r.json()).catch(() => ({})),
      fetchWithTimeout(`${DB}/bpjs_news.json`, {}, 10000).then(r => r.json()).catch(() => ({})),
      fetchWithTimeout(`${DB}/bpjs_signals.json`, {}, 10000).then(r => r.json()).catch(() => ({})),
      fetchWithTimeout(`${DB}/investment_signals.json`, {}, 10000).then(r => r.json()).catch(() => ({}))
    ]);

    const metaOld = metaOldRaw || {};
    const newsOld = newsOldRaw || {};
    const bpjsOld = bpjsOldRaw || {};
    const invOld = invOldRaw || {};
    const targetEod = getTglBursa(0);

    let groqCallsToday = metaOld.quota_date === todayStr ? (metaOld.groq_calls_today || 0) : 0;
    let iaUsedToday = metaOld.quota_date === todayStr ? (metaOld.ia_used_today || 0) : 0;

    const hasLockedBpjsForEod =
      (metaOld.last_eod_scan_date === targetEod || metaOld.last_ia_eod === targetEod || bpjsOld.tanggal_bursa === targetEod) &&
      Array.isArray(bpjsOld.daftar_sinyal) &&
      bpjsOld.daftar_sinyal.length > 0;

    const hasLockedInvForEod =
      (metaOld.last_inv_scan_date === targetEod || invOld.tanggal_bursa === targetEod) &&
      Array.isArray(invOld.daftar_investment) &&
      invOld.daftar_investment.length > 0;

    const sudahScanEodIni = hasLockedBpjsForEod && hasLockedInvForEod;

    const isMorningWindow = isWeekday && wibHour >= 7 && wibHour <= 10;
    const isFullRun =
      (isManualRun && (inputMode === "full" || inputMode === "investment")) ||
      (!sudahScanEodIni && (inputMode === "full" || inputMode === "investment" || (isMorningWindow && inputMode === "auto")));

    console.log(`Target EOD: ${targetEod} | LockedBPJS: ${hasLockedBpjsForEod} | LockedINV: ${hasLockedInvForEod} | isFullRun: ${isFullRun}`);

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

    // Pastikan berita korporasi juga diperkaya gambarnya
    const corporateNewsRaw = dedupedNews.filter(n => n.isCorporateCatalyst).slice(0, 10);
    const corporateNewsPool = await mapWithConcurrency(corporateNewsRaw, 4, async (item) => {
      let img = item.image || "";
      if (!img) img = await fetchOgImage(item.link);
      if (!img) img = await findBingNewsThumbnail(item.title);
      if (!img) img = buildMarketFallbackThumbnail(item.title, "CATALYST");
      return { ...item, image: img };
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

    async function getGroqModels() {
      if (!GR) return [];
      try {
        const modelsRes = await fetchWithTimeout("https://api.groq.com/openai/v1/models", {
          headers: { "Authorization": "Bearer " + GR }
        }, 9000).then(r => r.json());
        const activeIds = (modelsRes.data || [])
          .map(m => m.id)
          .filter(id => id && !/whisper|guard|tts|embed|orpheus|playai|vision|safeguard|prompt-guard|llama-3\.1-8b-instant/i.test(id));
        const priorityPatterns = [
          "llama-3.3-70b-versatile",
          "meta-llama/llama-4-maverick-17b-128e-instruct",
          "meta-llama/llama-4-scout-17b-16e-instruct",
          "openai/gpt-oss-120b",
          "qwen/qwen3-32b",
          "openai/gpt-oss-20b",
          "moonshotai/kimi-k2-instruct"
        ];
        const prioritized = priorityPatterns.filter(p => activeIds.includes(p));
        const remaining = activeIds.filter(id => !prioritized.includes(id));
        const combined = [...prioritized, ...remaining];
        if (combined.length > 0) return combined;
      } catch (_) {}
      return ["llama-3.3-70b-versatile", "meta-llama/llama-4-scout-17b-16e-instruct", "qwen/qwen3-32b"];
    }

    async function callGroqJSON(modelList, systemPrompt, userPayload, temperature = 0.15) {
      if (!GR || !Array.isArray(modelList) || modelList.length === 0) return null;
      let lastErrMsg = "no response";
      const maxAttempts = Math.min(3, Math.max(1, modelList.length));
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const model = modelList[attempt % modelList.length];
        try {
          groqCallsToday++;
          const res = await fetchWithTimeout("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": "Bearer " + GR },
            body: JSON.stringify({
              model,
              temperature,
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: typeof userPayload === "string" ? userPayload : JSON.stringify(userPayload) }
              ]
            })
          }, 20000).then(r => r.json());

          const content = res?.choices?.[0]?.message?.content;
          if (!content) {
            lastErrMsg = res?.error?.message || "no response";
            await sleep(1500);
            continue;
          }
          const cleaned = content
            .replace(/<think>[\s\S]*?<\/think>/gi, "")
            .replace(/```json|```/g, "")
            .trim();
          const start = cleaned.indexOf("{");
          const end = cleaned.lastIndexOf("}");
          if (start !== -1 && end !== -1) {
            return JSON.parse(cleaned.slice(start, end + 1));
          }
        } catch (e) {
          lastErrMsg = e.message;
        }
        await sleep(1500);
      }
      await logSystemError("WARNING", "API", "Groq AI gagal merespons (menggunakan fallback otomatis)", lastErrMsg);
      return null;
    }

    let modelList = null;
    let macroResult = newsOld;
    let newsAiMode = "RSS Auto Fallback";
    const currentHash = finalRawNews.map(n => n.title.slice(0, 30)).join("|");

    if (finalRawNews.length > 0) {
      modelList = await getGroqModels();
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
        shock_halt: Boolean(parsedM?.shock_halt) || (riskScore >= 8),
        regime: parsedM?.regime || (hasShockNews ? "CAUTION" : "NORMAL"),
        headline_utama: parsedM?.headline_utama || defaultHeadline,
        ringkasan_makro: parsedM?.ringkasan_makro || defaultRingkasan,
        berita_valid: finalBerita
      };

      await fbWrite("bpjs_news", "PUT", macroResult);
      console.log(`SUKSES FIREBASE: ${finalBerita.length} berita terbaru bergambar tersimpan.`);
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
        const histObj = await fetchWithTimeout(`${DB}/bpjs_history.json`, {}, 10000).then(r => r.json()).catch(() => null);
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
            if (tp <= 0 || sl <= 0) continue;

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
                } else if (lo > 0 && lo <= sl) {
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

        if (!modelList) modelList = await getGroqModels();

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
        tvCandidates = (tvCandidates || []).filter(c => c.ticker && c.harga_close > 0);

        if (tvCandidates.length === 0) {
          await logSystemError(
            "WARNING",
            "INVESTMENT",
            "Scanner kandidat Catalyst tidak mengembalikan data emiten (data lama dipertahankan)",
            "Periksa akses scanner.tradingview.com pada modul Investment."
          );
          return;
        }

        function matchTrustedInsiderForTicker(tk) {
          const upperTk = String(tk || "").toUpperCase();
          const staticFigures = TRUSTED_INSIDERS_FIGURES.filter(f => f.emiten_utama.includes(upperTk));
          const relatedNews = corporateNewsPool.filter(n => {
            const info = n.insiderInfo || detectInsiderMention(n.title, n.desc);
            const hasTickerInText = info.tickers.includes(upperTk) || new RegExp(`\\b${upperTk}\\b`).test(`${n.title} ${n.desc}`);
            const hasFigureForTicker = staticFigures.some(sf => info.figures.some(inf => inf.nama === sf.nama));
            return hasTickerInText || hasFigureForTicker;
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
            bukti_sumber: relatedNews[0]?.sumber || "Berita Pasar"
          };
        }

        const enrichedCandidates = await mapWithConcurrency(tvCandidates.slice(0, 15), 4, async (cand) => {
          let ret1m = null;
          let ret3m = null;
          let low3m = null;
          let high3m = null;
          try {
            const yUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(cand.ticker + ".JK")}?range=3mo&interval=1d`;
            const yRes = await fetchWithTimeout(yUrl, { headers: { ...BROWSER_HEADERS, "Accept": "application/json" } }, 9000).then(r => r.json());
            const r0 = yRes?.chart?.result?.[0];
            const closes = (r0?.indicators?.quote?.[0]?.close || []).filter(v => typeof v === "number" && v > 0);
            const lows = (r0?.indicators?.quote?.[0]?.low || []).filter(v => typeof v === "number" && v > 0);
            const highs = (r0?.indicators?.quote?.[0]?.high || []).filter(v => typeof v === "number" && v > 0);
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

        // Sertakan gambar pada katalis_berita_terdeteksi
        const corpNewsForAI = (corporateNewsPool.length > 0 ? corporateNewsPool : finalRawNews.slice(0, 8)).map(n => ({
          judul: n.title,
          sumber: n.sumber,
          waktu: n.waktu,
          desc: n.desc,
          link: n.link,
          gambar: n.image || buildMarketFallbackThumbnail(n.title, "CATALYST")
        }));

        await sleep(1000);
        const aiInv = await callGroqJSON(
          modelList,
          `Kamu adalah Kepala Analis Ekuitas & Special Situation / Catalyst STAR GROUP untuk saham BEI.
Evaluasi kandidat emiten berdasarkan 4 PILAR UTAMA dengan prinsip HIGH PROBABILITY (Skor >= ${MIN_HIGH_SCORE}) & READY ZONE:
1. AKUISISI_BACKDOOR: Akuisisi / Backdoor Listing / Pengendali Baru bereputasi & membawa added value.
2. RIGHTS_ISSUE_INJEKSI_ASET: Corporate Action (Rights Issue / HMETD / Private Placement) yang bertujuan INJEKSI ASET produktif.
3. EPS_GROWTH_CATALYST: Pertumbuhan EPS (Laba per Saham) positif/meningkat dengan valuasi PER wajar & likuiditas aktif.
4. INSIDER_SMART_MONEY: Akumulasi / kepemilikan >5% KSEI / pengendali konglomerasi bereputasi bersih (Lo Kheng Hong, Prajogo Pangestu, Boy Thohir, Anthoni Salim, Happy Hapsoro, Hermanto Tanoko, Grup Djarum, Aguan) atau katalis fundamental tokoh terpercaya.

ATURAN KETAT:
- HANYA beri skor >= 80 pada emiten yang benar-benar memiliki katalis kuat, likuiditas sehat, dan harga belum pucuk (ret_1m_pct <= 30%).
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
            corporate_news: corpNewsForAI,
            candidates: enrichedCandidates
          },
          0.2
        );

        const candidateMap = new Map(enrichedCandidates.map(c => [c.ticker, c]));
        const rawList = Array.isArray(aiInv?.daftar_investment) ? aiInv.daftar_investment : [];

        const daftarInvestment = [];
        for (const x of rawList.filter(item => item && item.ticker && candidateMap.has(String(item.ticker).toUpperCase())).slice(0, 6)) {
          const tk = String(x.ticker).toUpperCase();
          const base = candidateMap.get(tk);
          const px = Number(base.harga_close || 0);
          const accMax = Number(x.area_akumulasi_max) > 0 ? bulatkanFraksiBEI(x.area_akumulasi_max) : bulatkanFraksiBEI(px * 1.02);
          const accMin = Number(x.area_akumulasi_min) > 0 ? bulatkanFraksiBEI(x.area_akumulasi_min) : bulatkanFraksiBEI(px * 0.93);
          const tp25 = Number(x.target_tp_25) > 0 ? bulatkanFraksiBEI(x.target_tp_25) : bulatkanFraksiBEI(px * 1.25);
          const tp50 = Number(x.target_tp_50) > 0 ? bulatkanFraksiBEI(x.target_tp_50) : bulatkanFraksiBEI(px * 1.50);
          const tpMulti = Number(x.target_multibagger) > 0 ? bulatkanFraksiBEI(x.target_multibagger) : bulatkanFraksiBEI(px * 2.00);
          const slInv = Number(x.batas_invalidasi_sl) > 0 ? bulatkanFraksiBEI(x.batas_invalidasi_sl) : bulatkanFraksiBEI(px * 0.88);
          const liveInfo = await fetchLiveStockData(tk, px);

          const detectedInsider = base.insider_terdeteksi;
          const relatedNews = findRelatedNewsForTicker(tk, combinedNewsPool);
          const hasCatalystProof = Boolean(detectedInsider || relatedNews || (typeof base.eps_ttm === "number" && base.eps_ttm > 0));

          // Kalibrasi skor deterministik + AI
          let calibratedScore = Number(x.skor_multibagger || 78);
          if (detectedInsider?.terkonfirmasi_berita) calibratedScore += 4;
          if (typeof base.eps_ttm === "number" && base.eps_ttm > 0) calibratedScore += 3;
          if (base.warning_pucuk) calibratedScore -= 22;
          if (!hasCatalystProof) calibratedScore -= 8;
          calibratedScore = Math.min(99, Math.max(40, Math.round(calibratedScore)));

          const inAccumZone = liveInfo.harga_live <= accMax && liveInfo.harga_live > slInv;
          const isReady = calibratedScore >= MIN_HIGH_SCORE && !base.warning_pucuk && inAccumZone;

          // STRICT FILTER: Hanya loloskan sinyal Catalyst yang READY dan Skor >= MIN_HIGH_SCORE (80)
          if (!isReady) {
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

          const beritaGambar = detectedInsider?.bukti_gambar || relatedNews?.gambar || corpNewsForAI[0]?.gambar || buildMarketFallbackThumbnail(tk, "CATALYST");
          const beritaJudul = detectedInsider?.bukti_berita || relatedNews?.judul || "";
          const beritaLink = detectedInsider?.bukti_link || relatedNews?.link || "";

          daftarInvestment.push({
            ticker: tk,
            tanggal_call: targetEod,
            jam_call: formatJamWIB(),
            harga_close: px,
            harga_open: liveInfo.harga_open,
            harga_live: liveInfo.harga_live,
            persen_naik: base.persen_naik,
            persen_live: liveInfo.persen_live,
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

    if (macroResult.shock_halt) {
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
        ia_used_today: iaUsedToday,
        ia_limit_daily: 5,
        last_ia_eod: metaOld.last_ia_eod || "-",
        last_eod_scan_date: metaOld.last_eod_scan_date || "-",
        last_inv_scan_date: metaOld.last_inv_scan_date || "-",
        groq_calls_today: groqCallsToday,
        last_news_sync: new Date().toISOString(),
        last_signal_sync: new Date().toISOString(),
        last_investment_sync: new Date().toISOString(),
        news_telemetry: newsTelemetryPayload
      });
      console.log("MARKET SHOCK HALT AKTIF.");
      return;
    }

    if (!isFullRun) {
      if (isMarketHours) {
        await refreshIntradayLivePrices(isMarketHours, todayStr, combinedNewsPool);
      } else {
        await syncAndRotateScalpingSignals(false, todayStr, combinedNewsPool);
      }
      await fbWrite("bpjs_meta", "PATCH", {
        quota_date: todayStr,
        ia_used_today: iaUsedToday,
        ia_limit_daily: 5,
        groq_calls_today: groqCallsToday,
        last_news_sync: new Date().toISOString(),
        ...(isMarketHours ? { last_live_chart_sync: new Date().toISOString() } : {}),
        news_telemetry: newsTelemetryPayload
      });
      console.log("Update berita bergambar, makro, & sinyal READY selesai.");
      return;
    }

    // Jalankan modul Catalyst & Accum
    await runInvestmentMultibaggerScan();

    if (inputMode === "investment") {
      await fbWrite("bpjs_meta", "PATCH", {
        quota_date: todayStr,
        ia_used_today: iaUsedToday,
        ia_limit_daily: 5,
        last_ia_eod: targetEod,
        ...(invScanSucceeded ? { last_inv_scan_date: targetEod } : {}),
        groq_calls_today: groqCallsToday,
        last_news_sync: new Date().toISOString(),
        last_investment_sync: new Date().toISOString(),
        news_telemetry: newsTelemetryPayload
      });
      return;
    }

    const forceOverwriteBpjs = isManualRun && inputMode === "full";
    if (hasLockedBpjsForEod && !forceOverwriteBpjs) {
      if (isMarketHours) {
        await refreshIntradayLivePrices(isMarketHours, todayStr, combinedNewsPool);
      } else {
        await syncAndRotateScalpingSignals(false, todayStr, combinedNewsPool);
      }
      await fbWrite("bpjs_meta", "PATCH", {
        quota_date: todayStr,
        ia_used_today: iaUsedToday,
        ia_limit_daily: 5,
        last_ia_eod: targetEod,
        last_eod_scan_date: targetEod,
        ...(invScanSucceeded ? { last_inv_scan_date: targetEod } : {}),
        groq_calls_today: groqCallsToday,
        last_news_sync: new Date().toISOString(),
        news_telemetry: newsTelemetryPayload
      });
      console.log(`Morning Flow untuk EOD ${targetEod} sudah terkunci (${bpjsOld.daftar_sinyal.length} emiten).`);
      return;
    }

    if (!forceOverwriteBpjs && metaOld.ia_auth_failed_eod === targetEod) {
      console.warn(`Scan Morning Flow otomatis dilewati karena API Key IndexAlpha ditolak pada EOD ${targetEod}.`);
      await fbWrite("bpjs_meta", "PATCH", {
        quota_date: todayStr,
        ia_used_today: iaUsedToday,
        ia_limit_daily: 5,
        ...(invScanSucceeded ? { last_inv_scan_date: targetEod } : {}),
        groq_calls_today: groqCallsToday,
        last_news_sync: new Date().toISOString(),
        news_telemetry: newsTelemetryPayload
      });
      return;
    }

    // 5. FULL SCAN MORNING FLOW (HANYA READY + SCORE >= 80 YANG LOLOS)
    let tgl = targetEod;

    async function scanTradingView(agresif = true) {
      const filter = agresif
        ? [
            { left: "Value.Traded", operation: "in_range", right: [15000000000, 600000000000] },
            { left: "change", operation: "in_range", right: [2.5, 10.0] },
            { left: "relative_volume_10d_calc", operation: "greater", right: 1.4 },
            { left: "close", operation: "in_range", right: [100, 15000] }
          ]
        : [
            { left: "Value.Traded", operation: "in_range", right: [10000000000, 600000000000] },
            { left: "change", operation: "in_range", right: [1.8, 10.0] },
            { left: "close", operation: "in_range", right: [100, 15000] }
          ];

      const res = await fetchWithTimeout("https://scanner.tradingview.com/indonesia/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...BROWSER_HEADERS },
        body: JSON.stringify({
          filter,
          symbols: { query: { types: ["stock"] }, tickers: [] },
          columns: ["name", "close", "change", "Value.Traded", "relative_volume_10d_calc"],
          sort: { sortBy: "relative_volume_10d_calc", sortOrder: "desc" },
          range: [0, 20]
        })
      }, 12000).then(r => r.json()).catch(() => ({ data: [] }));

      return (res.data || []).map(r => ({
        ticker: r.d[0],
        harga_close: Math.round(r.d[1] || 0),
        persen_naik: Number((r.d[2] || 0).toFixed(2)),
        nilai_transaksi_miliar: Number(((r.d[3] || 0) / 1e9).toFixed(2)),
        lonjakan_volume: Number((r.d[4] || 1).toFixed(2)),
        dipilih_ai: false
      }));
    }

    let k1 = await scanTradingView(true);
    if (k1.length < 5) {
      const kFallback = await scanTradingView(false);
      const existing = new Set(k1.map(x => x.ticker));
      for (const item of kFallback) {
        if (!existing.has(item.ticker)) {
          k1.push(item);
          existing.add(item.ticker);
        }
        if (k1.length >= 15) break;
      }
    } else {
      k1 = k1.slice(0, 15);
    }

    if (!k1.length) {
      await logSystemError(
        "ERROR",
        "BPJS",
        "Scanner TradingView mengembalikan 0 kandidat saham",
        "Cek konektivitas scanner.tradingview.com atau filter likuiditas BEI."
      );
      return;
    }
    if (!modelList) modelList = await getGroqModels();

    await sleep(1000);
    const sel = await callGroqJSON(
      modelList,
      "Analis kuantitatif Morning Flow BEI STAR GROUP. Pilih TEPAT 5 saham lapis kedua/menengah dengan lonjakan volume relatif tertinggi (>1.4x), momentum kenaikan sehat (+2.5% s/d +8.5%), dan likuiditas aktif untuk potensi sesi pagi 09.00 WIB. Balas JSON murni: {\"terpilih\":[\"T1\",\"T2\",\"T3\",\"T4\",\"T5\"],\"alasan_seleksi\":\"...\"}",
      k1,
      0.2
    );

    const top5 = (sel?.terpilih || k1.slice(0, 5).map(x => x.ticker)).slice(0, 5);
    const alasanSeleksi = sel?.alasan_seleksi || `Dipilih berdasarkan lonjakan volume relatif tertinggi, momentum harga sehat, dan filter ketat READY + Score >= ${MIN_HIGH_SCORE}/100.`;
    k1.forEach(s => { s.dipilih_ai = top5.includes(s.ticker); });

    let iaAuthBlocked = false;
    let iaAuthErrorMessage = "";

    async function fetchIndexAlphaBroksum(ticker, dateStr) {
      if (!IA) {
        iaAuthBlocked = true;
        iaAuthErrorMessage = "INDEXALPHA_API_KEY belum diisi di GitHub Secrets.";
        return { data: null, detail: iaAuthErrorMessage, authError: true };
      }
      if (iaUsedToday >= 5) {
        return { data: null, detail: "Kuota harian IndexAlpha (5/5) sudah terpakai.", authError: false };
      }

      let errorDetail = "";
      let authError = false;
      const resData = await fetchWithTimeout(
        `https://api.indexalpha.id/stocks/broker-summary?ticker=${ticker}&from=${dateStr}&to=${dateStr}&investor=all&market=RG`,
        {
          headers: { "accept": "application/json", "Authorization": "Bearer " + IA }
        },
        12000
      )
        .then(async (r) => {
          if (r.status === 401 || r.status === 403) {
            authError = true;
            iaAuthBlocked = true;
            errorDetail = `HTTP ${r.status} (API Key IndexAlpha ditolak / kedaluwarsa)`;
            iaAuthErrorMessage = errorDetail;
            return null;
          }
          if (r.ok) {
            iaUsedToday++;
            return r.json();
          }
          errorDetail = `HTTP ${r.status}`;
          return r.json().catch(() => null);
        })
        .catch((e) => {
          errorDetail = e.message;
          return null;
        });

      return { data: resData, detail: errorDetail, authError };
    }

    const evaluatedHasil = [];
    const brokerChecks = [];
    const jamCallStr = formatJamWIB();

    for (let i = 0; i < top5.length; i++) {
      const tk = top5[i];
      const info = k1.find(x => x.ticker === tk);
      if (!info) continue;

      if (iaAuthBlocked) {
        brokerChecks.push({ ticker: tk, status: "AUTH_ERROR", dom3: 0, sinyal: "SKIP" });
        continue;
      }

      if (i > 0) await sleep(2200);
      let { data: br, detail: brErrorDetail, authError } = await fetchIndexAlphaBroksum(tk, tgl);

      if (!authError && (!br || !br.success || !br.data?.length) && i === 0 && iaUsedToday < 5) {
        const prevTgl = getTglBursa(1);
        await sleep(2200);
        const retryRes = await fetchIndexAlphaBroksum(tk, prevTgl);
        br = retryRes.data;
        authError = retryRes.authError;
        if (retryRes.detail) {
          brErrorDetail = `${retryRes.detail} (EOD ${prevTgl})`;
        }
        if (br?.success && br.data?.length) tgl = prevTgl;
      }

      if (authError) {
        brokerChecks.push({ ticker: tk, status: "AUTH_ERROR", dom3: 0, sinyal: "SKIP" });
        await logSystemError(
          "ERROR",
          "API",
          "API Key IndexAlpha ditolak server (HTTP 401/403)",
          `${iaAuthErrorMessage}. Perbarui secret INDEXALPHA_API_KEY di GitHub Repository Secrets.`
        );
        break;
      }

      if (br?.success && br.data?.length) {
        const totBuy = br.data.reduce((a, b) => a + b.buy_value, 0);
        const allB = br.data.map(b => ({
          kode: b.code,
          net_value: b.buy_value - b.sell_value,
          net_miliar: Number(((b.buy_value - b.sell_value) / 1e9).toFixed(2)),
          buy_avg: Math.round(b.buy_avg),
          avg_order_juta: b.buy_freq > 0 ? Math.round((b.buy_value / b.buy_freq) / 1e6) : 0
        }));
        const buyers = allB.filter(b => b.net_value > 0).sort((a, b) => b.net_value - a.net_value).slice(0, 5);
        const sellers = allB.filter(b => b.net_value < 0).sort((a, b) => a.net_value - b.net_value).slice(0, 5);
        const dom3 = totBuy > 0 ? Number(((buyers.slice(0, 3).reduce((a, b) => a + b.net_value, 0) / totBuy) * 100).toFixed(1)) : 0;
        const avg1 = buyers[0]?.buy_avg || info.harga_close;

        const deterministicStatus = dom3 >= 42 ? "BIG ACCUMULATION" : dom3 >= 25 ? "NORMAL ACCUMULATION" : "NEUTRAL";
        const deterministicSinyal = dom3 >= 35 ? "VALID BPJS" : dom3 >= 25 ? "WATCHLIST" : "AVOID";

        await sleep(1000);
        const v = await callGroqJSON(
          modelList,
          `Analis bandarmologi institusional STAR GROUP untuk eksekusi Morning Flow 09.00 WIB.
ATURAN KETAT:
- JANGAN mengubah atau mengarang angka persentase baru. Jika menyebut dominasi top 3 buyer, WAJIB menulis persis ${dom3}%.
- Balas JSON murni: {"alasan":"2 kalimat ringkas analisis berdasarkan data dom3=${dom3}%, kenaikan=${info.persen_naik}%, dan volume=${info.lonjakan_volume}x"}`,
          { ...info, dom3, status_bandar: deterministicStatus, sinyal: deterministicSinyal, buyers, sellers, macro: macroResult.headline_utama || "Stabil" },
          0.1
        );

        const defaultAlasan = `Dominasi 3 pembeli teratas tercatat sebesar ${dom3}% dengan kenaikan harga +${info.persen_naik}% dan lonjakan volume ${info.lonjakan_volume}x (rata-rata akumulasi utama di Rp ${avg1}).`;
        let finalAlasan = String(v?.alasan || "").trim() || defaultAlasan;

        const pctMatches = finalAlasan.match(/\d+(?:[.,]\d+)?\s*%/g) || [];
        const allowedPcts = [
          String(dom3),
          String(dom3).replace(".", ","),
          String(info.persen_naik),
          String(info.persen_naik).replace(".", ","),
          String(info.lonjakan_volume),
          String(info.lonjakan_volume).replace(".", ",")
        ];
        const hasHallucinatedPct = pctMatches.some(p => {
          const numPart = p.replace("%", "").trim();
          return !allowedPcts.includes(numPart);
        });
        if (hasHallucinatedPct) {
          finalAlasan = defaultAlasan;
        }

        const planBpjs = hitungPlanBpjsRealistis(info.harga_close);

        const baseSignalObj = {
          ...info,
          tanggal_call: tgl,
          jam_call: jamCallStr,
          dominasi_top3: dom3,
          buy_avg_bandar: avg1,
          selisih_modal_persen: Number((((info.harga_close - avg1) / avg1) * 100).toFixed(2)),
          max_beli_pagi: planBpjs.max_beli_pagi,
          target_tp: planBpjs.target_tp,
          cut_loss: planBpjs.cut_loss,
          risk_reward_ratio: planBpjs.risk_reward_ratio,
          status_bandar: deterministicStatus,
          sinyal: deterministicSinyal,
          alasan: finalAlasan,
          top_buyers: buyers,
          top_sellers: sellers
        };

        const liveInfo = await fetchLiveStockData(tk, info.harga_close);
        const livePatch = evaluateGapAndLiveStatus(baseSignalObj, liveInfo);
        const mergedSignal = { ...baseSignalObj, ...livePatch };
        const relatedNews = findRelatedNewsForTicker(tk, combinedNewsPool);
        const readiness = evaluateMorningReadinessAndScore(mergedSignal, relatedNews, macroResult.regime || "NORMAL");

        brokerChecks.push({
          ticker: tk,
          status: "OK",
          dom3,
          score: readiness.score_sinyal,
          ready: readiness.status_ready,
          sinyal: deterministicSinyal
        });

        evaluatedHasil.push({
          ...mergedSignal,
          ...readiness,
          alasan: `[READY • Score ${readiness.score_sinyal}/100] ${finalAlasan}`
        });
      } else {
        const reasonDetail = br?.message || brErrorDetail || "Data broker summary kosong dari Index Alpha.";
        brokerChecks.push({
          ticker: tk,
          status: "KOSONG",
          dom3: 0,
          sinyal: "SKIP"
        });
        await logSystemError(
          "WARNING",
          "BPJS",
          `Data broker summary ${tk} (EOD ${tgl}) kosong / gagal ditarik`,
          reasonDetail
        );
      }
    }

    // STRICT FILTER: HANYA LOLOSKAN SINYAL MORNING FLOW YANG READY DAN SCORE >= MIN_HIGH_SCORE (80)
    const hasil = evaluatedHasil
      .filter(item => item.status_ready === "READY" && Number(item.score_sinyal || 0) >= MIN_HIGH_SCORE)
      .sort((a, b) => (b.score_sinyal || 0) - (a.score_sinyal || 0));

    if (evaluatedHasil.length > 0) {
      const payload = {
        tanggal_bursa: tgl,
        updated_at: new Date().toISOString(),
        min_score_required: MIN_HIGH_SCORE,
        filter_policy: `READY_AND_SCORE_${MIN_HIGH_SCORE}_PLUS`,
        kandidat_dievaluasi_count: evaluatedHasil.length,
        shock_halt: false,
        macro_regime: macroResult.regime || "NORMAL",
        macro_headline: macroResult.headline_utama || "Kondisi makro stabil.",
        daftar_sinyal: hasil,
        funnel_tahap1: k1,
        alasan_seleksi_ai: `${alasanSeleksi} (${hasil.length}/${evaluatedHasil.length} lolos filter ketat READY + Score >= ${MIN_HIGH_SCORE}).`
      };
      await fbWrite("bpjs_signals", "PUT", payload);

      const existingHistNode = await fetchWithTimeout(`${DB}/bpjs_history/${tgl}.json`, {}, 8000)
        .then(r => r.json())
        .catch(() => null);
      const preservedScalpingItems = Array.isArray(existingHistNode?.daftar_sinyal)
        ? existingHistNode.daftar_sinyal.filter(x => x && x.tipe_sinyal === "SCALPING")
        : [];
      const historyPayload = {
        ...payload,
        daftar_sinyal: [...hasil, ...preservedScalpingItems],
        ...(Array.isArray(existingHistNode?.scalping_sinyal) ? { scalping_sinyal: existingHistNode.scalping_sinyal } : {})
      };
      await fbWrite(`bpjs_history/${tgl}`, "PATCH", historyPayload);
      console.log(`Sinyal Morning Flow READY (Score >= ${MIN_HIGH_SCORE}) disimpan: ${hasil.length} dari ${evaluatedHasil.length} kandidat.`);
    } else if (!iaAuthBlocked) {
      await logSystemError(
        "ERROR",
        "BPJS",
        `Tidak ada sinyal Morning Flow yang berhasil diproses untuk EOD ${tgl}`,
        "Seluruh kandidat Top 5 gagal mendapatkan data broker summary."
      );
    }

    await syncAndRotateScalpingSignals(isMarketHours, todayStr, combinedNewsPool);

    await fbWrite("bpjs_meta", "PATCH", {
      quota_date: todayStr,
      ia_used_today: iaUsedToday,
      ia_limit_daily: 5,
      last_ia_eod: evaluatedHasil.length > 0 ? tgl : (metaOld.last_ia_eod || "-"),
      last_eod_scan_date: evaluatedHasil.length > 0 ? tgl : (metaOld.last_eod_scan_date || "-"),
      ...(invScanSucceeded ? { last_inv_scan_date: targetEod } : {}),
      ia_auth_failed_eod: iaAuthBlocked ? targetEod : "",
      groq_calls_today: groqCallsToday,
      last_news_sync: new Date().toISOString(),
      last_signal_sync: new Date().toISOString(),
      last_investment_sync: new Date().toISOString(),
      bpjs_telemetry: {
        broker_checks: brokerChecks
      },
      news_telemetry: newsTelemetryPayload
    });
    console.log("Full scan selesai.");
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
