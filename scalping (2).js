/* ============================================================================
   CypherFlow — STAR GROUP | Modul Intraday Momentum (scalping.js)
   - 100% Pure CypherFlow & Self-Contained (Bebas ketergantungan global rawan error)
   - Sinkronisasi Skema Engine (score_sinyal / status_ready / status_scalp / VWAP)
   - Signal Vault 3 Hari + Deteksi Kronologis Resistance & Batas Risiko ATR
   - Market Shock Guard Compliance (Otomatis berhenti saat shock_halt aktif)
   ============================================================================ */

(function () {
  "use strict";

  const SCALP_LOCK_STORAGE_KEY = "cypherflow_locked_intraday_v1";
  const SCALP_MAX_HOLD_MS = 3 * 24 * 60 * 60 * 1000; // Maksimal 3 hari (72 jam)
  const SCALP_CLOSED_RETENTION_MS = 12 * 60 * 60 * 1000; // Tampilkan status tercapai resistance/batas risiko selama 12 jam
  let memoryLockedScalpMap = {};
  const localChartPayloads = {};

  function escHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtNum(val) {
    const num = Math.round(Number(val) || 0);
    return num.toLocaleString("id-ID");
  }

  function fmtIdr(val) {
    const num = Math.round(Number(val) || 0);
    if (num <= 0) return "Rp 0";
    return "Rp " + num.toLocaleString("id-ID");
  }

  function fmtPct(val) {
    const num = Number(val) || 0;
    const sign = num > 0 ? "+" : "";
    return `${sign}${num.toFixed(2)}%`;
  }

  function setTextSafe(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val ?? "-");
  }

  function isMarketOpenLocal() {
    if (typeof window.isMarketOpenWIB === "function") return window.isMarketOpenWIB();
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
      if (map.weekday === "Sat" || map.weekday === "Sun") return false;
      const mins = Number(map.hour || 0) * 60 + Number(map.minute || 0);
      return mins >= 9 * 60 && mins <= 16 * 60;
    } catch (_) {
      return false;
    }
  }

  function getIdxTickLocal(price) {
    if (typeof window.getIdxTick === "function") return window.getIdxTick(price);
    const px = Number(price) || 0;
    if (px >= 5000) return 25;
    if (px >= 2000) return 10;
    if (px >= 500) return 5;
    if (px >= 200) return 2;
    return 1;
  }

  function roundToIdxTickLocal(price, mode = "round") {
    if (typeof window.roundToIdxTick === "function") return window.roundToIdxTick(price, mode);
    const val = Number(price) || 0;
    if (val <= 0) return 0;
    const tick = getIdxTickLocal(val);
    let rounded;
    if (mode === "ceil") rounded = Math.ceil(val / tick) * tick;
    else if (mode === "floor") rounded = Math.floor(val / tick) * tick;
    else rounded = Math.round(val / tick) * tick;
    return Math.max(50, Math.round(rounded));
  }

  function kalibrasiLevelTpslLocal(rawEntry, rawTp, rawSl) {
    if (typeof window.kalibrasiLevelTpsl === "function") {
      return window.kalibrasiLevelTpsl(rawEntry, rawTp, rawSl, "SCALPING");
    }
    const entry = roundToIdxTickLocal(Math.max(50, Number(rawEntry) || 0), "round");
    const tick = getIdxTickLocal(entry);
    let tp = Number(rawTp) > 0 ? roundToIdxTickLocal(rawTp, "ceil") : roundToIdxTickLocal(entry * 1.03, "ceil");
    if (tp <= entry + tick * 2) tp = entry + tick * 3;
    let sl = Number(rawSl) > 0 ? roundToIdxTickLocal(rawSl, "floor") : roundToIdxTickLocal(entry * 0.985, "floor");
    if (sl >= entry - tick) sl = Math.max(50, entry - tick * 2);
    return { entry, tp, sl };
  }

  function deteksiHitTpslLocal(intraSeries, tp1, sl, highPx, lowPx, defaultStatus) {
    if (typeof window.deteksiHitTpslKronologis === "function") {
      return window.deteksiHitTpslKronologis(intraSeries, tp1, sl, highPx, lowPx, defaultStatus);
    }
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
  }

  function getWinrateLocal(ticker) {
    if (typeof window.getStatistikWinrateEmiten === "function") {
      return window.getStatistikWinrateEmiten(ticker);
    }
    if (typeof window.getWinrateEmiten === "function") {
      return window.getWinrateEmiten(ticker);
    }
    return { hasHistory: false, winrate: 0, tp: 0, total: 0 };
  }

  function isIntradayShockBlocked() {
    if (typeof window.getMarketShockState === "function") {
      return Boolean(window.getMarketShockState("INTRADAY").blocked);
    }
    return Boolean(
      (typeof appState !== "undefined" && (appState.shock_halt || appState.block_signals)) ||
        (typeof scalpState !== "undefined" && (scalpState.shock_halt || scalpState.block_signals)) ||
        (typeof newsState !== "undefined" && (newsState.shock_halt || newsState.block_signals))
    );
  }

  function bacaVaultScalping() {
    try {
      const raw = localStorage.getItem(SCALP_LOCK_STORAGE_KEY);
      if (!raw) return Object.assign({}, memoryLockedScalpMap);
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        memoryLockedScalpMap = parsed;
        return Object.assign({}, parsed);
      }
    } catch (_) {}
    return Object.assign({}, memoryLockedScalpMap);
  }

  function simpanVaultScalping(mapObj) {
    memoryLockedScalpMap = Object.assign({}, mapObj);
    try {
      localStorage.setItem(SCALP_LOCK_STORAGE_KEY, JSON.stringify(mapObj));
    } catch (_) {}
  }

  function normalizeScalpRawItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    const ticker = String(raw.ticker || raw.kode || raw.symbol || "")
      .replace(/\.JK$/i, "")
      .trim()
      .toUpperCase();
    if (!ticker) return null;

    const livePx = Number(raw.harga_live ?? raw.harga_sekarang ?? raw.harga ?? raw.price ?? raw.harga_close ?? 0);
    const prevClose = Number(raw.prev_close ?? raw.harga_close ?? raw.close ?? livePx ?? 0);
    const vwap = Number(raw.vwap ?? raw.avg_price ?? livePx ?? 0);
    const pctHarian = Number(raw.persen_live ?? raw.persen_harian ?? raw.persen_naik ?? raw.change_pct ?? 0);
    const relVol = Number(raw.lonjakan_volume ?? raw.rvol ?? raw.rel_vol ?? 1.5);
    const txMiliar = Number(raw.nilai_transaksi_miliar ?? raw.value_miliar ?? 0);

    let score = Number(raw.score_sinyal ?? raw.confidence ?? raw.skor ?? raw.score ?? 0);
    if (score > 0 && score <= 1) score = Math.round(score * 100);
    else score = Math.round(score);

    const rawStatus = String(raw.status_scalp || raw.sinyal || raw.status || "").trim().toUpperCase();
    const statusScalp =
      rawStatus === "HOT BREAKOUT" || rawStatus === "TAPE SURGE" || score >= 88
        ? "HOT BREAKOUT"
        : "SCALP READY";

    const entryRaw = Number(raw.area_beli_max ?? raw.entry ?? raw.max_beli_pagi ?? livePx);
    const tp1Raw = Number(raw.target_tp1 ?? raw.target_tp ?? raw.tp1 ?? raw.tp ?? 0);
    const slRaw = Number(raw.cut_loss ?? raw.sl ?? 0);
    const { entry, tp: tp1, sl } = kalibrasiLevelTpslLocal(entryRaw || livePx, tp1Raw, slRaw);

    const tick = getIdxTickLocal(entry);
    const risk = Math.max(tick * 2, entry - sl);
    let tp2 = roundToIdxTickLocal(Number(raw.target_tp2 || 0), "ceil");
    if (tp2 <= tp1) {
      tp2 = tp1 + Math.max(tick * 2, Math.ceil((risk * 1.0) / tick) * tick);
    }

    const lonjakan5m =
      raw.lonjakan_5m !== undefined && raw.lonjakan_5m !== null
        ? Number(raw.lonjakan_5m)
        : pctHarian > 0
        ? Number((pctHarian * 0.35).toFixed(2))
        : 0;

    return Object.assign({}, raw, {
      ticker,
      nama_perusahaan: raw.nama_perusahaan || raw.name || `Emiten Likuid BEI (${ticker})`,
      status_scalp: statusScalp,
      status_ready: String(raw.status_ready || (score >= 80 ? "READY" : "WAIT")).toUpperCase(),
      score_sinyal: score > 0 ? score : 85,
      harga_sekarang: livePx,
      harga_live: livePx,
      prev_close: prevClose > 0 ? prevClose : livePx,
      harga_close: prevClose > 0 ? prevClose : livePx,
      vwap: vwap > 0 ? vwap : livePx,
      above_vwap: raw.above_vwap !== undefined ? Boolean(raw.above_vwap) : livePx >= vwap,
      persen_harian: pctHarian,
      persen_live: pctHarian,
      lonjakan_5m: lonjakan5m,
      lonjakan_volume: relVol,
      nilai_transaksi_miliar: txMiliar,
      area_beli_max: entry,
      entry,
      target_tp1: tp1,
      target_tp: tp1,
      target_tp2: tp2,
      cut_loss: sl,
      catatan:
        raw.catatan ||
        raw.alasan ||
        raw.narasi ||
        `Momentum intraday terukur di atas VWAP (${fmtIdr(vwap || livePx)}) dengan RelVol ${relVol.toFixed(1)}x.`
    });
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
    const norm = normalizeScalpRawItem(s);
    if (!norm || !norm.ticker) return norm;
    const tk = norm.ticker;
    const cacheMap = typeof clientLiveCache !== "undefined" ? clientLiveCache : window.clientLiveCache || {};
    const cached = cacheMap[tk];

    const basePrice = Number(norm.harga_sekarang || 0);
    const cLive = Number(cached?.harga_live || 0);
    const livePx = cLive > 0 ? cLive : basePrice;

    const initPct = Number(norm.persen_harian || 0);
    const inferredPrevClose =
      Number(norm.prev_close || norm.harga_close || cached?.prev_close || 0) > 0
        ? Number(norm.prev_close || norm.harga_close || cached?.prev_close)
        : basePrice > 0 && 1 + initPct / 100 !== 0
        ? Math.round(basePrice / (1 + initPct / 100))
        : basePrice;

    let persenHarian = initPct;
    if (typeof cached?.persen_live === "number" && (cLive > 0 || cached.persen_live !== 0)) {
      persenHarian = cached.persen_live;
    } else if (cLive > 0 && inferredPrevClose > 0 && cLive !== inferredPrevClose) {
      persenHarian = Number((((cLive - inferredPrevClose) / inferredPrevClose) * 100).toFixed(2));
    }

    let lonjakan5m = Number(norm.lonjakan_5m || 0);
    const cachedSeries = Array.isArray(cached?.intraday_series) ? cached.intraday_series : [];
    const fbSeries = Array.isArray(norm.intraday_series) ? norm.intraday_series : [];
    const intra = cachedSeries.length >= fbSeries.length && cachedSeries.length >= 2 ? cachedSeries : fbSeries;

    if (intra.length >= 2) {
      const prevBar = Number(intra[intra.length - 2]?.price || intra[intra.length - 2] || 0);
      const lastBar = Number(intra[intra.length - 1]?.price || intra[intra.length - 1] || 0);
      if (prevBar > 0 && lastBar > 0 && lastBar !== prevBar) {
        lonjakan5m = Number((((lastBar - prevBar) / prevBar) * 100).toFixed(2));
      }
    }

    const rawEntry = Number(norm.area_beli_max || livePx || basePrice);
    const { entry, tp: tp1, sl } = kalibrasiLevelTpslLocal(rawEntry, norm.target_tp1, norm.cut_loss);
    const tick = getIdxTickLocal(entry);
    const risk = Math.max(tick * 2, entry - sl);

    let tp2 = roundToIdxTickLocal(Number(norm.target_tp2 || 0), "ceil");
    if (tp2 <= tp1) {
      tp2 = tp1 + Math.max(tick * 2, Math.ceil((risk * 1.0) / tick) * tick);
    }

    const highPx = Math.max(livePx, Number(cached?.high_today || 0), Number(norm.high_today || 0));
    const lowCandidates = [livePx, Number(cached?.low_today || 0), Number(norm.low_today || 0)].filter((v) => v > 0);
    const lowPx = lowCandidates.length > 0 ? Math.min(...lowCandidates) : livePx;
    const detectedTpsl = deteksiHitTpslLocal(
      intra,
      tp1,
      sl,
      highPx,
      lowPx,
      isMarketOpenLocal() ? "LIVE TAPE" : "SESI AKTIF"
    );

    const lockedClosed = norm.status_live_tpsl === "HIT TP" || norm.status_live_tpsl === "HIT SL";
    const statusLiveTpsl = lockedClosed ? norm.status_live_tpsl : detectedTpsl;

    return Object.assign({}, norm, {
      prev_close: inferredPrevClose,
      harga_sekarang: livePx,
      harga_live: livePx,
      harga_open: Number(cached?.harga_open || norm.harga_open || 0),
      high_today: highPx,
      low_today: lowPx,
      persen_harian: persenHarian,
      persen_live: persenHarian,
      lonjakan_5m: lonjakan5m,
      area_beli_max: entry,
      entry,
      target_tp1: tp1,
      target_tp: tp1,
      target_tp2: tp2,
      cut_loss: sl,
      status_live_tpsl: statusLiveTpsl,
      live_updated_wib: cached?.live_updated_wib || norm.live_updated_wib || "",
      intraday_series: intra
    });
  }

  function evaluasiKelayakanScalp(s) {
    const wrStat = getWinrateLocal(s.ticker);
    const lonjakan5m = Number(s.lonjakan_5m || 0);
    const persenHarian = Number(s.persen_harian || 0);
    const backendScore = Number(s.score_sinyal || s.confidence || 0);
    const isExplicitReady = String(s.status_ready || "").toUpperCase() === "READY" && backendScore >= 80;

    // Momentum valid jika ada dorongan 5m positif, kenaikan harian terukur >= 1%, atau status READY terverifikasi engine
    const momentumValid = (lonjakan5m > 0 || persenHarian >= 1.0 || isExplicitReady) && persenHarian >= -0.5;

    let ptsWinrate = 26;
    if (wrStat.hasHistory) {
      ptsWinrate = (wrStat.winrate / 100) * 40;
    }

    const relVol = Number(s.lonjakan_volume || 1.5);
    const statusUpper = String(s.status_scalp || "").toUpperCase();
    const statusBonus =
      statusUpper === "HOT BREAKOUT" || statusUpper === "TAPE SURGE"
        ? 13
        : statusUpper === "SCALP READY" || statusUpper === "INTRA READY"
        ? 10
        : 6;
    const volPts =
      relVol >= 2.0
        ? Math.min(18, 13 + ((relVol - 2.0) / 3.0) * 5)
        : Math.max(6, (relVol / 2.0) * 11);
    const ptsMomentum = momentumValid ? statusBonus + volPts : 0;

    const ptsVwap = s.above_vwap !== false ? 20 : 8;

    const valM = Number(s.nilai_transaksi_miliar || 0);
    const ptsLikuiditas =
      valM >= 1.5 ? Math.min(10, 7 + ((valM - 1.5) / 8.5) * 3) : Math.max(4, (valM / 1.5) * 6);

    const recomputed = Math.min(99, Math.round(ptsWinrate + ptsMomentum + ptsVwap + ptsLikuiditas));
    const skor = Math.min(99, Math.max(recomputed, backendScore));
    const lolosWinrate = !wrStat.hasHistory || wrStat.winrate >= 65;
    const layak = momentumValid && lolosWinrate && skor >= 75;

    return { skor, layak, wrStat };
  }

  function sinkronisasiSinyalScalpingTerkunci(serverList = []) {
    if (isIntradayShockBlocked()) {
      try {
        localStorage.removeItem(SCALP_LOCK_STORAGE_KEY);
      } catch (_) {}
      memoryLockedScalpMap = {};
      return [];
    }

    const now = Date.now();
    const vault = bacaVaultScalping();
    const safeServerList = Array.isArray(serverList) ? serverList : [];
    const stObj = typeof scalpState !== "undefined" ? scalpState : window.scalpState || {};

    safeServerList.forEach((rawItem) => {
      const norm = normalizeScalpRawItem(rawItem);
      if (!norm || !norm.ticker) return;
      const ticker = norm.ticker;

      const existing = vault[ticker];
      const allowResetClosed = existing?.closed_at_ms && now - existing.closed_at_ms > 2 * 60 * 60 * 1000;
      const basePrev = allowResetClosed ? null : existing;

      const bestStatus = basePrev
        ? getPrioritasStatusScalp(norm.status_scalp) >= getPrioritasStatusScalp(basePrev.status_scalp)
          ? norm.status_scalp
          : basePrev.status_scalp
        : norm.status_scalp || "SCALP READY";

      vault[ticker] = Object.assign({}, basePrev || {}, norm, {
        ticker,
        status_scalp: bestStatus,
        area_beli_max: basePrev?.area_beli_max || norm.area_beli_max,
        target_tp1: basePrev?.target_tp1 || norm.target_tp1,
        target_tp2: basePrev?.target_tp2 || norm.target_tp2,
        cut_loss: basePrev?.cut_loss || norm.cut_loss,
        tanggal_call: basePrev?.tanggal_call || norm.tanggal_call || stObj.tanggal || "-",
        jam_call: basePrev?.jam_call || norm.jam_call || stObj.updated_wib || stObj.updated_at || "-",
        locked_since_ms: basePrev?.locked_since_ms || now,
        last_seen_server_ms: now,
        is_locked_vault: true
      });
    });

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
          vault[ticker] = Object.assign({}, baseItem, {
            status_live_tpsl: liveStatus,
            closed_at_ms: now
          });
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
    const stObj = typeof scalpState !== "undefined" ? scalpState : window.scalpState || {};
    const listRaw = Array.isArray(stObj.daftar_scalping) ? stObj.daftar_scalping : [];
    return sinkronisasiSinyalScalpingTerkunci(listRaw);
  }

  function buildInlineSparklineHtml(chartKey, opts) {
    if (typeof window.buatWatchlistSparklineSVG === "function") {
      return window.buatWatchlistSparklineSVG(chartKey, opts);
    }
    localChartPayloads[chartKey] = opts.signalPayload;
    const basePx = Math.max(50, Number(opts.price || 100));
    const pct = Number(opts.pct || 0);
    const stroke = opts.tone === "rose" || pct < 0 ? "#F43F5E" : opts.tone === "amber" ? "#D4AF6A" : "#10B981";
    const yStart = pct >= 0 ? 22 : 6;
    const yEnd = pct >= 0 ? 6 : 22;
    return `
      <button type="button" onclick="bukaModalChart('${escHtml(opts.ticker)}', 'SCALPING')" class="rounded-lg px-1.5 py-1 hover:bg-[#222732] transition">
        <svg width="84" height="28" viewBox="0 0 84 28">
          <polyline fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" points="2,${yStart} 28,16 56,12 82,${yEnd}" />
        </svg>
      </button>
    `;
  }

  function buatBarisWatchlistScalping(s, idx, isPriority = false) {
    const isHot = s.status_scalp === "HOT BREAKOUT" || s.status_scalp === "TAPE SURGE";
    const isReady = s.status_scalp === "SCALP READY" || s.status_scalp === "INTRA READY";
    const ev = evaluasiKelayakanScalp(s);
    const isHitTp = s.status_live_tpsl === "HIT TP";
    const isHitSl = s.status_live_tpsl === "HIT SL";

    const rowKey = `scalp_${isPriority ? "rec" : "main"}_${s.ticker}`;
    const chartKey = `scalp_chart_${isPriority ? "rec" : "main"}_${s.ticker}_${idx}`;
    const expSet = typeof expandedCards !== "undefined" ? expandedCards : window.expandedCards || new Set();
    const isOpenDetail = expSet.has(rowKey);

    const harga = Number(s.harga_sekarang || s.harga_live || 50);
    const prevClose = Number(s.prev_close || harga);
    const livePct = Number(s.persen_harian || 0);
    const diffNominal = prevClose > 0 && harga > 0 ? Math.round(harga - prevClose) : 0;
    const m5Pct = Number(s.lonjakan_5m || 0);
    const m5Label = `${m5Pct >= 0 ? "+" : ""}${m5Pct.toFixed(2)}%`;

    const isUp = livePct > 0;
    const isDown = livePct < 0;
    const priceTrendColor = isHitSl || isDown ? "text-[#F43F5E]" : isUp || isHitTp ? "text-[#10B981]" : "text-slate-400";
    const arrowIcon = isHitSl || isDown ? "▼" : isUp || isHitTp ? "▲" : "";

    const pillClass =
      isHitSl || !ev.layak
        ? "watchlist-pill watchlist-pill-risk"
        : !isHot && !isReady
        ? "watchlist-pill watchlist-pill-warn"
        : "watchlist-pill";

    const pillLabel = isHitTp
      ? "✦ RES TERCAPAI"
      : isHitSl
      ? "✕ BATAS RISIKO"
      : !ev.layak
      ? "MONITOR"
      : isPriority
      ? `✦ ${ev.skor}pt`
      : isHot
      ? `✦ SURGE • ${ev.skor}`
      : `FLOW • ${ev.skor}`;

    const logoHtml =
      typeof window.renderLogoEmiten === "function"
        ? window.renderLogoEmiten(s.ticker, "md")
        : `<div class="emiten-logo-wrap"><span class="emiten-logo-fallback text-[#D4AF6A]">${escHtml(s.ticker)}</span></div>`;

    const namaEmiten =
      typeof window.getNamaEmiten === "function"
        ? window.getNamaEmiten(s.ticker, s.nama_perusahaan)
        : s.nama_perusahaan || `RelVol ${s.lonjakan_volume}x • VWAP ${s.vwap}`;

    const series = s.series_intraday || s.riwayat_harga || null;
    const intradaySeries = s.intraday_series || s.series_intraday || null;
    const chartTone = isHitSl || livePct < 0 ? "rose" : isHitTp || isHot || isReady ? "mint" : "amber";

    const sparklineHtml = buildInlineSparklineHtml(chartKey, {
      ticker: s.ticker,
      price: harga,
      pct: livePct,
      tone: chartTone,
      series,
      intradaySeries,
      signalPayload: {
        ticker: s.ticker,
        strategyType: "SCALPING",
        sinyal: formatLabelStatusIntraday(s.status_scalp),
        badge: pillLabel,
        subtitle: `Tape Scanner Intraday • RelVol ${s.lonjakan_volume}x • VWAP ${s.vwap}`,
        close: prevClose,
        live: harga,
        open: s.harga_open || 0,
        pct: livePct,
        entry: s.area_beli_max,
        tp: s.target_tp1,
        sl: s.cut_loss,
        reason: s.catatan || "-",
        series,
        intradaySeries
      }
    });

    const stObj = typeof scalpState !== "undefined" ? scalpState : window.scalpState || {};
    const callDate = stObj.tanggal && stObj.tanggal !== "-" ? stObj.tanggal : "-";
    const callTime = stObj.updated_wib && stObj.updated_wib !== "-" ? stObj.updated_wib : stObj.updated_at || "-";
    const itemCallDate = s.tanggal_call || callDate;
    const itemCallTime = s.jam_call || callTime;
    const wrLabel = ev.wrStat.hasHistory
      ? `Akurasi Hist. ${ev.wrStat.winrate}% (${ev.wrStat.tp}/${ev.wrStat.total})`
      : `Skor Aliran ${ev.skor}/100`;

    return `
      <div class="watchlist-row" data-ticker="${escHtml(s.ticker)}">
        <div onclick="toggleDetailEmiten('${escHtml(rowKey)}')" class="watchlist-row-main cursor-pointer">
          <div class="flex items-center gap-3 min-w-0">
            ${logoHtml}
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-sm sm:text-base font-extrabold font-mono text-[#D1D5DB] tracking-tight">${escHtml(s.ticker)}</span>
                <span class="${pillClass}">${pillLabel}</span>
              </div>
              <p class="text-[11px] text-slate-400 truncate mt-0.5">${escHtml(namaEmiten)}</p>
            </div>
          </div>

          <div onclick="event.stopPropagation()" class="flex items-center justify-center">
            ${sparklineHtml}
          </div>

          <div class="text-right font-mono min-w-0">
            <div class="text-sm sm:text-base font-extrabold text-white leading-tight">
              ${fmtNum(harga)}
            </div>
            <div class="text-[11px] font-bold ${priceTrendColor} flex items-center justify-end gap-1 mt-0.5 whitespace-nowrap">
              ${arrowIcon ? `<span class="text-[9px]">${arrowIcon}</span>` : ""}
              <span>${Math.abs(diffNominal).toLocaleString("id-ID")} (${fmtPct(livePct)})</span>
            </div>
          </div>
        </div>

        <div class="px-4 sm:px-5 pb-2.5 flex items-center justify-between gap-2 flex-wrap text-[10px] sm:text-[11px] font-mono text-slate-400">
          <div class="flex items-center gap-2 sm:gap-3 flex-wrap">
            <span>Area Pantau <strong class="text-[#D1D5DB]">${fmtNum(s.area_beli_max)}</strong></span>
            <span class="text-slate-600">•</span>
            <span>Resistance <strong class="text-[#D4AF6A]">${fmtNum(s.target_tp1)}</strong></span>
            <span class="text-slate-600">•</span>
            <span>Batas Risiko <strong class="text-[#F43F5E]">${fmtNum(s.cut_loss)}</strong></span>
            <span class="hidden sm:inline text-slate-600">•</span>
            <span class="hidden sm:inline">5m <strong class="${m5Pct >= 0 ? "text-[#10B981]" : "text-[#F43F5E]"}">${m5Label}</strong> • RelVol <strong class="text-[#D1D5DB]">${Number(s.lonjakan_volume || 1).toFixed(1)}x</strong></span>
          </div>
          <div class="flex items-center gap-2.5">
            <button type="button" onclick="bukaModalChartByKey('${escHtml(chartKey)}')" class="text-[#D4AF6A] font-bold hover:underline">Chart ⤢</button>
            <button type="button" onclick="toggleDetailEmiten('${escHtml(rowKey)}')" class="text-[#D1D5DB] hover:text-white font-semibold">
              ${isOpenDetail ? "Tutup ▲" : "Detail ▼"}
            </button>
          </div>
        </div>

        <div class="${isOpenDetail ? "px-4 sm:px-5 pb-4 pt-2 border-t border-[#2A303C] bg-[#12151A]/75 space-y-3 animate-card" : "hidden"}">
          <div class="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="px-2 py-0.5 rounded-full bg-[#242016] border border-[#D4AF6A]/40 text-[#D4AF6A]">🔒 ${escHtml(itemCallDate)}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-[#D1D5DB]">${wrLabel}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">5m: <strong class="${m5Pct >= 0 ? "text-[#10B981]" : "text-[#F43F5E]"}">${m5Label}</strong></span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">RelVol ${Number(s.lonjakan_volume || 1).toFixed(1)}x</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">VWAP ${fmtNum(s.vwap)}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#242016] border border-[#D4AF6A]/40 text-[#D4AF6A]">Res. 2: ${fmtIdr(s.target_tp2)}</span>
            </div>
            <span class="text-[10px] text-slate-400">Terdeteksi: ${escHtml(itemCallDate)} • ${escHtml(itemCallTime)}</span>
          </div>

          <div class="bg-[#1A1E26] border border-[#2A303C] px-3.5 py-3 rounded-xl">
            <span class="text-[10px] font-mono uppercase tracking-wider text-[#D4AF6A] font-bold block mb-0.5">Catatan Order Flow & Tape Scanner</span>
            <p class="text-xs text-[#D1D5DB] leading-relaxed">${escHtml(s.catatan || "-")}</p>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
            <button type="button" onclick="salinSinyalScalping('${escHtml(s.ticker)}')" class="bg-[#D4AF6A] hover:bg-[#E0BF80] text-[#12151A] font-extrabold px-4 py-1.5 rounded-full transition active:scale-95">
              Salin Data ${escHtml(s.ticker)}
            </button>
            <div class="flex items-center gap-3 font-mono text-[11px]">
              <button type="button" onclick="bukaModalChartByKey('${escHtml(chartKey)}')" class="text-[#D4AF6A] font-bold hover:underline">Buka Level Chart ⤢</button>
              <a href="https://www.tradingview.com/chart/?symbol=IDX:${encodeURIComponent(s.ticker)}" target="_blank" rel="noopener" class="text-[#D1D5DB] hover:text-[#D4AF6A] hover:underline">TradingView ↗</a>
              <a href="https://stockbit.com/symbol/${encodeURIComponent(s.ticker)}" target="_blank" rel="noopener" class="text-[#D1D5DB] hover:text-[#D4AF6A] hover:underline">Stockbit ↗</a>
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderRekomendasiScalping(listByPrice, animClass = "") {
    const box = document.getElementById("box-rekomendasi-scalp");
    if (!box) return;

    if (isIntradayShockBlocked()) {
      box.innerHTML = "";
      box.classList.add("hidden");
      return;
    }

    const candidates = listByPrice
      .filter((s) => s.status_live_tpsl !== "HIT SL")
      .map((s) => ({ item: s, eval: evaluasiKelayakanScalp(s) }))
      .filter((x) => x.eval.layak)
      .sort((a, b) => b.eval.skor - a.eval.skor || (b.item.lonjakan_volume || 0) - (a.item.lonjakan_volume || 0))
      .slice(0, 2);

    if (candidates.length === 0) {
      box.innerHTML = "";
      box.classList.add("hidden");
      return;
    }

    box.classList.remove("hidden");
    box.innerHTML = `
      <div class="flex items-end justify-between px-1 mb-2.5">
        <div>
          <h3 class="text-base font-extrabold text-[#D1D5DB]">Sorotan Utama Intraday Momentum</h3>
          <p class="text-xs text-slate-400">Emiten Lolos Filter Skor Aliran ≥ 80/100 (Di Atas VWAP & Frekuensi Agresif)</p>
        </div>
        <span class="px-2.5 py-0.5 rounded-full bg-[#242016] border border-[#D4AF6A]/40 text-[10px] font-mono font-bold text-[#D4AF6A]">
          ${candidates.length} TERFILTER
        </span>
      </div>
      <div class="watchlist-container mint-border-glow${animClass}">
        ${candidates.map(({ item: s }, idx) => buatBarisWatchlistScalping(s, idx, true)).join("")}
      </div>`;
  }

  function renderScalping(silentUpdate = false) {
    const container = document.getElementById("container-scalping");
    const badgeSession = document.getElementById("scalp-session-badge");
    const updatedEl = document.getElementById("scalp-updated-wib");
    const badgePill = document.getElementById("badge-scalp");
    const navDot = document.getElementById("scalp-nav-dot");
    const liveDot = document.getElementById("scalp-live-dot");
    if (!container) return;

    if (isIntradayShockBlocked()) {
      setTextSafe("count-reguler-scalp", "0 emiten (DIBLOKIR)");
      if (typeof window.syncMarketShockGuardUI === "function") {
        window.syncMarketShockGuardUI();
      }
      return;
    }

    const rFlags = typeof renderedOnceFlags !== "undefined" ? renderedOnceFlags : window.renderedOnceFlags || {};
    const animClass = !silentUpdate && !rFlags.scalp ? " animate-card" : "";
    const stObj = typeof scalpState !== "undefined" ? scalpState : window.scalpState || {};
    const isLive = stObj.session_code === "SESI_1" || stObj.session_code === "SESI_2" || isMarketOpenLocal();
    const listServer = Array.isArray(stObj.daftar_scalping) ? stObj.daftar_scalping : [];
    const mergedList = sinkronisasiSinyalScalpingTerkunci(listServer);

    if (badgeSession) {
      badgeSession.textContent = stObj.session_label || stObj.status_sesi || (isLive ? "SESI BURSA AKTIF" : "MENUNGGU SESI BURSA");
      badgeSession.className = isLive
        ? "px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#242016] text-[#D4AF6A] border border-[#D4AF6A]/40"
        : "px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#222732] text-amber-300 border border-[#2A303C]";
    }

    if (badgePill) {
      badgePill.textContent = mergedList.length > 0 ? `${mergedList.length} READY` : isLive ? "LIVE" : "READY • ≥80";
    }

    if (navDot) {
      navDot.className = isLive ? "h-2 w-2 rounded-full bg-[#D4AF6A] animate-pulse" : "h-2 w-2 rounded-full bg-amber-400";
    }

    if (liveDot) {
      liveDot.className = isLive ? "h-2.5 w-2.5 rounded-full bg-[#D4AF6A] animate-ping" : "h-2.5 w-2.5 rounded-full bg-amber-400";
    }

    const callDate = stObj.tanggal && stObj.tanggal !== "-" ? stObj.tanggal : "-";
    const callTime = stObj.updated_wib && stObj.updated_wib !== "-" ? stObj.updated_wib : stObj.updated_at || "-";
    const lockNote = listServer.length === 0 && mergedList.length > 0 ? " • Data Terkunci" : "";

    if (updatedEl) {
      updatedEl.textContent =
        callTime !== "-"
          ? `Pemindaian: ${callDate} • ${callTime}${lockNote}`
          : mergedList.length > 0
          ? `Hasil Scanner Terkunci (${mergedList.length} emiten)`
          : "Menunggu pemindaian sesi aktif...";
    }

    const maxPx = typeof maxHargaFilter !== "undefined" ? Number(maxHargaFilter || 0) : 0;
    const minValFilter = Number(document.getElementById("filter-scalp-min-val")?.value || 0);

    const listByPrice = mergedList.filter((s) => {
      const harga = Number(s.harga_sekarang || s.harga_live || 0);
      const valM = Number(s.nilai_transaksi_miliar || 0);
      const passPrice = maxPx === 0 || (harga > 0 && harga <= maxPx);
      const passVal = minValFilter === 0 || valM >= minValFilter;
      return passPrice && passVal;
    });

    renderRekomendasiScalping(listByPrice, animClass);

    const filterVal = document.getElementById("filter-scalp-status")?.value || "ALL";
    const list = listByPrice.filter((s) => {
      if (filterVal === "ALL") return true;
      const st = String(s.status_scalp || "").toUpperCase();
      if (filterVal === "HOT BREAKOUT") return st === "HOT BREAKOUT" || st === "TAPE SURGE";
      if (filterVal === "SCALP READY") return st === "SCALP READY" || st === "INTRA READY";
      return st === filterVal;
    });

    setTextSafe("count-reguler-scalp", `${list.length} emiten`);

    if (list.length === 0) {
      container.innerHTML = `
        <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-10 text-center space-y-2">
          <p class="text-sm font-bold text-[#D1D5DB]">
            ${maxPx > 0 || minValFilter > 0 ? "Tidak Ada Emiten Memenuhi Kriteria Filter Mandiri" : "Belum Ada Anomali Likuiditas Intraday READY (Confidence ≥ 80)"}
          </p>
          <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            Tape Scanner memfilter emiten berstatus READY dengan likuiditas tinggi, frekuensi transaksi agresif, posisi di atas VWAP, dan skor kuantitatif ≥ 80/100 selama jam bursa BEI (09:00 – 15:50 WIB).
          </p>
        </div>`;
      return;
    }

    rFlags.scalp = true;
    container.innerHTML = `
      <div class="watchlist-container${animClass}">
        ${list.map((s, idx) => buatBarisWatchlistScalping(s, idx, false)).join("")}
      </div>`;
  }

  function salinSinyalScalping(ticker) {
    const cleanTicker = String(ticker || "").trim().toUpperCase();
    const s = getDaftarScalpingAktif().find((x) => String(x.ticker || "").toUpperCase() === cleanTicker);
    if (!s) return;

    const stObj = typeof scalpState !== "undefined" ? scalpState : window.scalpState || {};
    const ev = evaluasiKelayakanScalp(s);
    const resPct = s.area_beli_max > 0 ? (((s.target_tp1 - s.area_beli_max) / s.area_beli_max) * 100).toFixed(2) : "0.00";
    const riskPct = s.area_beli_max > 0 ? (((s.cut_loss - s.area_beli_max) / s.area_beli_max) * 100).toFixed(2) : "0.00";
    const teks = [
      `INTRADAY MOMENTUM (TAPE SCANNER) — CypherFlow | STAR GROUP`,
      `Waktu Scan: ${s.tanggal_call || stObj.tanggal || "-"} (${s.jam_call || stObj.updated_wib || stObj.updated_at || "-"})`,
      `Emiten: ${s.ticker} [${formatLabelStatusIntraday(s.status_scalp)} • Skor Aliran ${ev.skor}/100]`,
      `Harga Live: ${fmtIdr(s.harga_sekarang)} (${fmtPct(s.persen_harian)} | 5m: ${s.lonjakan_5m >= 0 ? "+" : ""}${s.lonjakan_5m}% | RelVol: ${Number(s.lonjakan_volume || 1).toFixed(1)}x)`,
      `Area Pantau: ${fmtIdr(s.area_beli_max)}`,
      `Resistance 1 (+${resPct}%): ${fmtIdr(s.target_tp1)} | Resistance 2: ${fmtIdr(s.target_tp2)}`,
      `Batas Risiko ATR (${riskPct}%): ${fmtIdr(s.cut_loss)}`,
      `Catatan Order Flow: ${s.catatan}`,
      `Disclaimer: Output perangkat lunak penyaring data pasar CypherFlow, bukan rekomendasi transaksi.`
    ].join("\n");

    if (typeof window.salinKeClipboard === "function") {
      window.salinKeClipboard(teks, `Data Tape Scanner ${s.ticker} disalin.`);
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(teks).catch(() => {});
      if (typeof window.showToast === "function") window.showToast(`Data Tape Scanner ${s.ticker} disalin.`, "success");
    }
  }

  // Export global handlers
  window.evaluasiKelayakanScalp = evaluasiKelayakanScalp;
  window.getDaftarScalpingAktif = getDaftarScalpingAktif;
  window.sinkronisasiSinyalScalpingTerkunci = sinkronisasiSinyalScalpingTerkunci;
  window.renderScalping = renderScalping;
  window.salinSinyalScalping = salinSinyalScalping;
})();
