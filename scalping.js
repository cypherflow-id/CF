/* =========================================================
   CypherFlow — STAR GROUP | Modul Intraday Momentum (scalping.js)
   Tape Scanner: Likuiditas Tinggi, Frekuensi Agresif, VWAP &
   Bid-Offer Imbalance — Mode Screener Objektif (Aman Regulasi OJK)
   ========================================================= */

const SCALP_LOCK_STORAGE_KEY = "cypherflow_locked_intraday_v1";
const SCALP_MAX_HOLD_MS = 3 * 24 * 60 * 60 * 1000; // Maksimal 3 hari (72 jam)
const SCALP_CLOSED_RETENTION_MS = 12 * 60 * 60 * 1000; // Tampilkan status tercapai resistance/batas risiko selama 12 jam
let memoryLockedScalpMap = {};

function bacaVaultScalping() {
  try {
    const raw = localStorage.getItem(SCALP_LOCK_STORAGE_KEY);
    if (!raw) return { ...memoryLockedScalpMap };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      memoryLockedScalpMap = parsed;
      return { ...parsed };
    }
  } catch (e) {}
  return { ...memoryLockedScalpMap };
}

function simpanVaultScalping(mapObj) {
  memoryLockedScalpMap = { ...mapObj };
  try {
    localStorage.setItem(SCALP_LOCK_STORAGE_KEY, JSON.stringify(mapObj));
  } catch (e) {}
}

function getPrioritasStatusScalp(statusStr) {
  const up = String(statusStr || "").toUpperCase();
  if (up === "HOT BREAKOUT" || up === "TAPE SURGE") return 3;
  if (up === "SCALP READY" || up === "INTRA READY") return 2;
  return 1;
}

function formatLabelStatusIntraday(statusStr) {
  const up = String(statusStr || "").toUpperCase();
  if (up === "HOT BREAKOUT") return "TAPE SURGE";
  if (up === "SCALP READY") return "INTRA READY";
  if (up === "MOMENTUM WATCH") return "FLOW WATCH";
  return up || "INTRA READY";
}

function getMergedLiveScalp(s) {
  if (!s || !s.ticker) return s;
  const tk = String(s.ticker).toUpperCase();
  const cached = clientLiveCache[tk];

  const basePrice = Number(s.harga_sekarang || 0);
  const cLive = Number(cached?.harga_live || 0);
  const livePx = cLive > 0 ? cLive : basePrice;

  const initPct = Number(s.persen_harian || 0);
  const inferredPrevClose = Number(s.prev_close || s.harga_close || cached?.prev_close || 0) > 0
    ? Number(s.prev_close || s.harga_close || cached?.prev_close)
    : (basePrice > 0 && (1 + initPct / 100) !== 0 ? Math.round(basePrice / (1 + initPct / 100)) : basePrice);

  let persenHarian = initPct;
  if (typeof cached?.persen_live === "number" && (cLive > 0 || cached.persen_live !== 0)) {
    persenHarian = cached.persen_live;
  } else if (cLive > 0 && inferredPrevClose > 0 && cLive !== inferredPrevClose) {
    persenHarian = Number((((cLive - inferredPrevClose) / inferredPrevClose) * 100).toFixed(2));
  }

  let lonjakan5m = Number(s.lonjakan_5m || 0);
  const cachedSeries = Array.isArray(cached?.intraday_series) ? cached.intraday_series : [];
  const fbSeries = Array.isArray(s.intraday_series) ? s.intraday_series : [];
  const intra = cachedSeries.length >= fbSeries.length && cachedSeries.length >= 2
    ? cachedSeries
    : fbSeries;

  if (intra.length >= 2) {
    const prevBar = Number(intra[intra.length - 2]?.price || intra[intra.length - 2] || 0);
    const lastBar = Number(intra[intra.length - 1]?.price || intra[intra.length - 1] || 0);
    if (prevBar > 0 && lastBar > 0) {
      lonjakan5m = Number((((lastBar - prevBar) / prevBar) * 100).toFixed(2));
    }
  }

  const rawEntry = Number(s.area_beli_max || livePx || basePrice);
  const { entry, tp: tp1, sl } = kalibrasiLevelTpsl(rawEntry, s.target_tp1, s.cut_loss, "SCALPING");
  const tick = getIdxTick(entry);
  const risk = Math.max(tick * 2, entry - sl);

  let tp2 = roundToIdxTick(Number(s.target_tp2 || 0), "ceil");
  if (tp2 <= tp1) {
    tp2 = tp1 + Math.max(tick * 2, Math.ceil((risk * 1.0) / tick) * tick);
  }

  const highPx = Math.max(livePx, Number(cached?.high_today || 0), Number(s.high_today || 0));
  const lowCandidates = [livePx, Number(cached?.low_today || 0), Number(s.low_today || 0)].filter(v => v > 0);
  const lowPx = lowCandidates.length > 0 ? Math.min(...lowCandidates) : livePx;
  const detectedTpsl = deteksiHitTpslKronologis(
    intra,
    tp1,
    sl,
    highPx,
    lowPx,
    isMarketOpenWIB() ? "LIVE TAPE" : "SESI AKTIF"
  );

  // Pertahankan status tercapai resistance / batas risiko jika sudah tercatat di vault
  const lockedClosed = s.status_live_tpsl === "HIT TP" || s.status_live_tpsl === "HIT SL";
  const statusLiveTpsl = lockedClosed ? s.status_live_tpsl : detectedTpsl;

  return {
    ...s,
    prev_close: inferredPrevClose,
    harga_sekarang: livePx,
    harga_open: Number(cached?.harga_open || s.harga_open || 0),
    high_today: highPx,
    low_today: lowPx,
    persen_harian: persenHarian,
    lonjakan_5m: lonjakan5m,
    area_beli_max: entry,
    target_tp1: tp1,
    target_tp2: tp2,
    cut_loss: sl,
    status_live_tpsl: statusLiveTpsl,
    live_updated_wib: cached?.live_updated_wib || s.live_updated_wib || "",
    intraday_series: intra
  };
}

function sinkronisasiSinyalScalpingTerkunci(serverList = []) {
  const now = Date.now();
  const vault = bacaVaultScalping();
  const safeServerList = Array.isArray(serverList) ? serverList : [];

  // 1. Masukkan hasil scanner baru atau perbarui metrik emiten yang sudah terkunci
  safeServerList.forEach((rawItem) => {
    const ticker = String(rawItem?.ticker || "").trim().toUpperCase();
    if (!ticker) return;

    const existing = vault[ticker];
    const allowResetClosed = existing?.closed_at_ms && (now - existing.closed_at_ms > 2 * 60 * 60 * 1000);
    const basePrev = allowResetClosed ? null : existing;

    const bestStatus = basePrev
      ? (getPrioritasStatusScalp(rawItem.status_scalp) >= getPrioritasStatusScalp(basePrev.status_scalp)
          ? rawItem.status_scalp
          : basePrev.status_scalp)
      : (rawItem.status_scalp || "SCALP READY");

    vault[ticker] = {
      ...(basePrev || {}),
      ...rawItem,
      ticker,
      status_scalp: bestStatus,
      // Kunci level Area Pantau, Resistance 1/2, & Batas Risiko dari deteksi awal
      area_beli_max: basePrev?.area_beli_max || rawItem.area_beli_max,
      target_tp1: basePrev?.target_tp1 || rawItem.target_tp1,
      target_tp2: basePrev?.target_tp2 || rawItem.target_tp2,
      cut_loss: basePrev?.cut_loss || rawItem.cut_loss,
      tanggal_call: basePrev?.tanggal_call || rawItem.tanggal_call || scalpState.tanggal || "-",
      jam_call: basePrev?.jam_call || rawItem.jam_call || scalpState.updated_wib || "-",
      locked_since_ms: basePrev?.locked_since_ms || now,
      last_seen_server_ms: now,
      is_locked_vault: true
    };
  });

  // 2. Evaluasi seluruh emiten terkunci terhadap harga live & level teknikal
  const activeResults = [];
  let hasVaultMutation = safeServerList.length > 0;

  Object.keys(vault).forEach((ticker) => {
    const baseItem = vault[ticker];
    if (!baseItem || !baseItem.ticker) {
      delete vault[ticker];
      hasVaultMutation = true;
      return;
    }

    const merged = getMergedLiveScalp(baseItem);
    const liveStatus = String(merged.status_live_tpsl || "").toUpperCase();

    if (liveStatus === "HIT TP" || liveStatus === "HIT SL") {
      if (!baseItem.closed_at_ms) {
        vault[ticker] = {
          ...baseItem,
          status_live_tpsl: liveStatus,
          closed_at_ms: now
        };
        hasVaultMutation = true;
      }
      const closedAge = now - (vault[ticker].closed_at_ms || now);
      if (closedAge > SCALP_CLOSED_RETENTION_MS) {
        delete vault[ticker];
        hasVaultMutation = true;
        return;
      }
    } else {
      const holdAge = now - (baseItem.locked_since_ms || now);
      if (holdAge > SCALP_MAX_HOLD_MS) {
        delete vault[ticker];
        hasVaultMutation = true;
        return;
      }
    }

    merged.is_locked_vault = true;
    merged.tanggal_call = baseItem.tanggal_call || merged.tanggal_call || "-";
    merged.jam_call = baseItem.jam_call || merged.jam_call || "-";
    activeResults.push(merged);
  });

  if (hasVaultMutation) {
    simpanVaultScalping(vault);
  }

  return activeResults.sort((a, b) => {
    const evA = evaluasiKelayakanScalp(a).skor;
    const evB = evaluasiKelayakanScalp(b).skor;
    if (evB !== evA) return evB - evA;
    return Number(b.lonjakan_volume || 0) - Number(a.lonjakan_volume || 0);
  });
}

function getDaftarScalpingAktif() {
  const listRaw = Array.isArray(scalpState.daftar_scalping) ? scalpState.daftar_scalping : [];
  return sinkronisasiSinyalScalpingTerkunci(listRaw);
}

function evaluasiKelayakanScalp(s) {
  const wrStat = getStatistikWinrateEmiten(s.ticker);
  const lonjakan5m = Number(s.lonjakan_5m || 0);
  const persenHarian = Number(s.persen_harian || 0);

  const momentumValid = lonjakan5m > 0 && persenHarian >= -0.5;

  let ptsWinrate = 24;
  if (wrStat.hasHistory) {
    ptsWinrate = (wrStat.winrate / 100) * 40;
  }

  const relVol = Number(s.lonjakan_volume || 0);
  const statusUpper = String(s.status_scalp || "").toUpperCase();
  const statusBonus = (statusUpper === "HOT BREAKOUT" || statusUpper === "TAPE SURGE") ? 12 : (statusUpper === "SCALP READY" || statusUpper === "INTRA READY") ? 9 : 4;
  const volPts = relVol >= 2.0
    ? Math.min(18, 13 + ((relVol - 2.0) / 3.0) * 5)
    : Math.max(0, (relVol / 2.0) * 9);
  const ptsMomentum = momentumValid ? (statusBonus + volPts) : 0;

  const ptsVwap = s.above_vwap ? 20 : 5;

  const valM = Number(s.nilai_transaksi_miliar || 0);
  const ptsLikuiditas = valM >= 1.5
    ? Math.min(10, 7 + ((valM - 1.5) / 8.5) * 3)
    : Math.max(0, (valM / 1.5) * 4);

  const skor = Math.round(ptsWin
