/* ============================================================================
   CypherFlow — STAR GROUP | Modul Screener Morning Flow 09:00 (bpjs.js)
   - 100% Pure CypherFlow (Namespace cf/bpjs, Status READY, Confidence >= 80)
   - Self-Contained Helpers (Bebas ketergantungan script lama)
   - Sinkronisasi Skema Engine (score_sinyal / confidence / status_ready / HAKA)
   - Sinkronisasi Live Price Cache, Meta Ticker Global, & Chart Payloads
   - Kalibrasi Otomatis Level Pantau, Resistance (Res), & Batas Risiko ATR
   - Evaluasi Aliran Dana, Prioritas Radar Morning Flow, Watchlist Screener,
     Funnel Penyaringan Pasar, & Salin Parameter Teknis (OJK-Safe)
   ============================================================================ */

(function () {
const BPJS_MIN_CONFIDENCE = 80;
const BPJS_PRIORITY_CONFIDENCE = 85;
const MORNING_VAULT_STORAGE_KEY = "cypherflow_locked_morning_v80";
const MORNING_SCORE_FIELDS = [
  "score_sinyal",
  "skor_multibagger",
  "confidence",
  "confidence_score",
  "skor",
  "score",
  "probabilitas",
  "winrate_est",
  "skor_ob",
  "skor_final",
  "skor_orderbook",
  "orderbook_score",
  "ob_score"
];

function extractRawMorningScore(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rawVal =
    raw.score_sinyal ??
    raw.skor_multibagger ??
    raw.confidence ??
    raw.confidence_score ??
    raw.skor ??
    raw.score ??
    raw.probabilitas;
  if (rawVal === undefined || rawVal === null || rawVal === "") return null;
  const n = Number(rawVal);
  if (!Number.isFinite(n)) return null;
  // Tidak dibulatkan supaya 94.6 tidak lolos >= 95 dan 97.6 tidak naik >= 98
  return n > 0 && n <= 1 ? n * 100 : n;
}

function stripMorningScoreFields(obj) {
  const clean = Object.assign({}, obj);
  MORNING_SCORE_FIELDS.forEach((k) => {
    delete clean[k];
  });
  return clean;
}

function loadMorningVault() {
  try {
    const raw = localStorage.getItem(MORNING_VAULT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && parsed.items ? parsed : null;
  } catch (_) {
    return null;
  }
}

function saveMorningVault(vault) {
  try {
    localStorage.setItem(MORNING_VAULT_STORAGE_KEY, JSON.stringify(vault));
  } catch (_) {}
}

function getMorningLockKey(appObj) {
  const rawEod = String((appObj && (appObj.tanggal_bursa || appObj.eod_date)) || "").trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawEod)) return rawEod;
  const rawUpd = String((appObj && appObj.updated_at) || "").trim();
  if (rawUpd) {
    const d = new Date(rawUpd);
    if (!isNaN(d.getTime())) {
      return new Date(d.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    }
  }
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function sinkronisasiMorningTerkunci(appObj) {
  const rawList = toArraySafe(appObj && appObj.daftar_sinyal).filter(Boolean);
  const lockKey = getMorningLockKey(appObj);
  let vault = loadMorningVault();

  if (!vault || !vault.items) {
    vault = { lockKey, isLockedForDay: false, items: {} };
  }

  const hasNewDayMeta = Boolean(
    (appObj && appObj.locked === true) ||
    toArraySafe(appObj && (appObj.kandidat_20 || appObj.funnel_tahap1)).length > 0
  );

  const vaultCount = Object.keys(vault.items || {}).length;

  // Reset jika tanggal bursa baru masuk, ATAU vault hari ini terlanjur terkunci kosong padahal data baru tersedia
  if (
    (vault.lockKey !== lockKey && (rawList.length > 0 || hasNewDayMeta)) ||
    (vault.lockKey === lockKey && vaultCount === 0 && rawList.length > 0)
  ) {
    vault = { lockKey, isLockedForDay: false, items: {} };
  }

  if (!vault.isLockedForDay) {
    rawList.forEach((rawItem) => {
      const ev = evaluasiKelayakanBPJS(rawItem);
      if (!ev.layak) return;
      const cleanItem = stripMorningScoreFields(normalizeMorningItem(rawItem));
      if (!cleanItem.ticker) return;
      cleanItem.is_priority = Boolean(ev.isPriority);
      vault.items[cleanItem.ticker] = cleanItem;
    });
    // Kunci HANYA jika minimal 1 emiten lolos (jangan kunci vault kosong)
    if (Object.keys(vault.items).length > 0) {
      vault.isLockedForDay = true;
    }
  } else {
    // Sudah terkunci: JANGAN tambah/hapus emiten & JANGAN ubah Pantau/Res/Risiko/Prioritas
    rawList.forEach((rawItem) => {
      const fresh = stripMorningScoreFields(normalizeMorningItem(rawItem));
      if (!fresh.ticker || !vault.items[fresh.ticker]) return;
      const prev = vault.items[fresh.ticker];
      const prevSt = String(prev.status_live_tpsl || "READY").toUpperCase();
      const isAlreadyHit = [
        "HIT TP",
        "CAPAI TARGET",
        "UJI RESISTANCE",
        "HIT SL",
        "BATAS RISIKO"
      ].includes(prevSt);

      const merged = Object.assign({}, prev, {
        harga_live: firstPositiveNum(fresh.harga_live, prev.harga_live),
        harga_open: firstPositiveNum(fresh.harga_open, prev.harga_open),
        persen_live: fresh.harga_live > 0 ? fresh.persen_live : prev.persen_live,
        persen_naik: fresh.harga_live > 0 ? fresh.persen_naik : prev.persen_naik,
        selisih_gap_persen: fresh.selisih_gap_persen ?? prev.selisih_gap_persen,
        status_gap: fresh.status_gap || prev.status_gap,
        status_live_tpsl: isAlreadyHit ? prev.status_live_tpsl : (fresh.status_live_tpsl || prev.status_live_tpsl),
        sinyal: fresh.sinyal || prev.sinyal,
        has_live_ob: fresh.has_live_ob || prev.has_live_ob,
        ob_ratio: fresh.ob_ratio || prev.ob_ratio,
        ob_bid_lot: fresh.ob_bid_lot || prev.ob_bid_lot,
        ob_offer_lot: fresh.ob_offer_lot || prev.ob_offer_lot,
        ob_haka_pct: fresh.ob_haka_pct || prev.ob_haka_pct,
        ob_label: fresh.ob_label || prev.ob_label,
        ob_note: fresh.ob_note || prev.ob_note,
        ob_updated_at: fresh.ob_updated_at || prev.ob_updated_at,
        updated_at: fresh.updated_at || prev.updated_at,
        history_prices:
          fresh.history_prices && fresh.history_prices.length > 0
            ? fresh.history_prices
            : prev.history_prices
      });
      vault.items[fresh.ticker] = merged;

      if (window.chartPayloads) {
        const payload = {
          ticker: merged.ticker,
          mode: "BPJS",
          livePrice: merged.harga_live,
          entryPrice: merged.max_beli_pagi,
          tpPrice: merged.target_tp,
          slPrice: merged.cut_loss,
          changePct: merged.persen_live,
          historyPrices: merged.history_prices || []
        };
        window.chartPayloads[`BPJS_${merged.ticker}`] = payload;
        window.chartPayloads[`MORNING_${merged.ticker}`] = payload;
      }
    });
  }

  saveMorningVault(vault);
  return Object.values(vault.items).filter((it) => it && it.ticker);
}

  window.__cfExpandedCards = window.__cfExpandedCards || new Set();
  window.__cfRenderedFlags = window.__cfRenderedFlags || { bpjs: false, scalp: false, inv: false };

  function toArraySafe(val) {
    if (Array.isArray(val)) return val;
    if (val && typeof val === "object") {
      return Object.keys(val).sort().map((k) => val[k]);
    }
    return [];
  }

  function escHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escAttr(str) {
    return escHtml(str);
  }

  function firstPositiveNum(...vals) {
    for (const v of vals) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return 0;
  }

  function getIdxTickBpjs(price) {
    const p = Number(price) || 0;
    if (p < 200) return 1;
    if (p < 500) return 2;
    if (p < 2000) return 5;
    if (p < 5000) return 10;
    return 25;
  }

  function roundToIdxTickBpjs(price, mode = "nearest") {
    const p = Number(price) || 0;
    if (p <= 1) return 0;
    const tick = getIdxTickBpjs(p);
    if (mode === "up") return Math.ceil(p / tick) * tick;
    if (mode === "down") return Math.floor(p / tick) * tick;
    return Math.round(p / tick) * tick;
  }

  function fmtIdr(val) {
    const n = Math.round(Number(val) || 0);
    return n > 0 ? "Rp " + n.toLocaleString("id-ID") : "Rp 0";
  }

  function fmtNum(val) {
    if (typeof window.formatAngkaLokal === "function") {
      return window.formatAngkaLokal(val);
    }
    const n = Math.round(Number(val) || 0);
    return n > 0 ? n.toLocaleString("id-ID") : "-";
  }

  function fmtPct(val) {
    const n = Number(val) || 0;
    return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
  }

  function fmtWaktuWibSafe(isoOrStr) {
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
  }

  function setTextSafe(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(text ?? "-");
  }

  function notifySafe(msg, type = "info") {
    if (typeof window.showToast === "function") {
      window.showToast(msg, type === "err" ? "error" : type === "ok" ? "success" : "info");
    }
  }

  function salinClipboardSafe(teks) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(teks).catch(() => fallbackCopy(teks));
    }
    fallbackCopy(teks);
    return Promise.resolve();
  }

  function fallbackCopy(teks) {
    const ta = document.createElement("textarea");
    ta.value = teks;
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

  function isBpjsProLocked() {
    return typeof window.hasFullProAccess === "function" ? !window.hasFullProAccess() : false;
  }

  function getBpjsShockState() {
    if (typeof window.getMarketShockState === "function") {
      return window.getMarketShockState("MORNING");
    }
    const checkObj = (obj) => {
      if (!obj || typeof obj !== "object") return false;
      const lvl = String(obj.shock_level || obj.severity || "").toUpperCase();
      return Boolean(
        obj.block_signals === true ||
        String(obj.block_signals).toLowerCase() === "true" ||
        obj.shock_halt === true ||
        String(obj.shock_halt).toLowerCase() === "true" ||
        lvl === "EXTREME" ||
        lvl === "CRITICAL" ||
        lvl === "HALT"
      );
    };
    const appObj = typeof appState !== "undefined" ? appState : window.appState;
    const newsObj = typeof newsState !== "undefined" ? newsState : window.newsState;
    const blocked = Boolean(checkObj(appObj) || checkObj(newsObj));
    return {
      blocked,
      level: (appObj && (appObj.shock_level || appObj.severity)) || (newsObj && (newsObj.shock_level || newsObj.severity)) || "HIGH",
      reason:
        (appObj && (appObj.shock_reason || appObj.pesan_shock)) ||
        (newsObj && (newsObj.shock_reason || newsObj.pesan_shock)) ||
        "Terdeteksi volatilitas makroekonomi ekstrem. Radar Morning Flow ditahan sementara untuk proteksi modal."
    };
  }

  function getCachedLivePrice(ticker) {
    if (!ticker || typeof window.clientLiveCache !== "object" || !window.clientLiveCache) return 0;
    const entry = window.clientLiveCache[ticker] || window.clientLiveCache[`${ticker}.JK`];
    if (!entry) return 0;
    if (typeof entry === "number") return Number.isFinite(entry) && entry > 0 ? entry : 0;
    return firstPositiveNum(entry.price, entry.harga_live, entry.last, entry.close);
  }

  function getWinrateEmitenSafe(ticker) {
    const clean = String(ticker || "").trim().toUpperCase();
    const histObj = typeof historyState !== "undefined" ? historyState : window.historyState;
    const items = histObj && Array.isArray(histObj.items) ? histObj.items : toArraySafe(histObj && histObj.items);
    const matches = items.filter((h) => String((h && h.ticker) || "").toUpperCase() === clean);
    if (matches.length === 0) {
      return { hasHistory: false, winrate: 0, tp: 0, total: 0 };
    }
    const tpCount = matches.filter((h) => {
      const st = String((h && h.status) || "").toUpperCase();
      return st.includes("TP") || st.includes("RESISTANCE") || st.includes("CAPAI TARGET");
    }).length;
    return {
      hasHistory: true,
      winrate: Math.round((tpCount / matches.length) * 100),
      tp: tpCount,
      total: matches.length
    };
  }

  function mapLabelSinyalMorningFlow(rawSinyal) {
    const u = String(rawSinyal || "").toUpperCase();
    if (u === "VALID BPJS" || u === "MORNING FLOW") return "MORNING FLOW";
    if (u === "WATCHLIST PAGI" || u === "RADAR PRE-OPEN") return "RADAR PRE-OPEN";
    if (u === "BATAL ORDERBOOK" || u === "FILTER OB DITAHAN") return "FILTER OB DITAHAN";
    if (u === "LEWATI GAP" || u === "GAP MELEBIHI AREA") return "GAP MELEBIHI AREA";
    return u || "READY";
  }

  function mapLabelStatusLiveMorningFlow(rawStatus) {
    const u = String(rawStatus || "READY").toUpperCase();
    if (u === "HIT TP" || u === "CAPAI TARGET") return "CAPAI TARGET";
    if (u === "HIT SL" || u === "BATAS RISIKO") return "BATAS RISIKO";
    return u;
  }

  function normalizeMorningItem(raw) {
    if (!raw || typeof raw !== "object") return raw;
    const ticker = String(raw.ticker || raw.kode || raw.symbol || raw.emiten || "")
      .replace(/\.JK$/i, "")
      .trim()
      .toUpperCase();

    const cachedLive = getCachedLivePrice(ticker);
    const closePrev = firstPositiveNum(raw.harga_close, raw.close, raw.prev_close);
    const livePx = firstPositiveNum(cachedLive, raw.harga_live, raw.harga_sekarang, raw.harga, closePrev);
    const openPx = firstPositiveNum(raw.harga_open, raw.open);
    const entry = firstPositiveNum(
      raw.max_beli_pagi,
      raw.entry,
      raw.area_beli,
      raw.harga_pantau,
      livePx,
      closePrev
    );

    const rawTp = firstPositiveNum(
      raw.target_tp,
      raw.tp,
      raw.tp1,
      raw.tp_1,
      raw.target_profit,
      raw.resistance,
      raw.target_1
    );
    const tp = rawTp > 0
      ? rawTp
      : (entry > 0 ? roundToIdxTickBpjs(entry * 1.035, "up") : 0);

    const rawSl = firstPositiveNum(
      raw.cut_loss,
      raw.sl,
      raw.stop_loss,
      raw.batas_risiko,
      raw.batas_sl,
      raw.sl_atr
    );
    const sl = rawSl > 0 && (entry <= 0 || rawSl < entry)
      ? rawSl
      : (entry > 0 ? Math.max(1, roundToIdxTickBpjs(entry * 0.982, "down")) : 0);

    const avgBandar = firstPositiveNum(
      raw.buy_avg_bandar,
      raw.avg_bandar,
      raw.bandar_avg,
      closePrev,
      livePx
    );

    const pct = cachedLive > 0 && closePrev > 0
      ? Number((((cachedLive - closePrev) / closePrev) * 100).toFixed(2))
      : raw.persen_live != null && raw.persen_live !== ""
      ? Number(raw.persen_live)
      : raw.persen_naik != null && raw.persen_naik !== ""
      ? Number(raw.persen_naik)
      : (closePrev > 0 && livePx > 0 ? Number((((livePx - closePrev) / closePrev) * 100).toFixed(2)) : 0);

    const rawScoreNum = extractRawMorningScore(raw);
const isPriorityFlag =
  raw.is_priority === true ||
  String(raw.tier || "").toUpperCase() === "PRIORITY" ||
  (rawScoreNum !== null && rawScoreNum >= BPJS_PRIORITY_CONFIDENCE);
     
    // Normalisasi dominasi HAKA
    const rawDom = Number(
      raw.dominasi_top3 ??
      raw.persen_haka ??
      raw.beli_haka ??
      raw.haka_pct ??
      raw.dominasi_haka ??
      0
    );
    const normalizedDom =
      rawDom > 0 && rawDom <= 1 ? Number((rawDom * 100).toFixed(1)) : rawDom;

    const rawSinyal = String(raw.sinyal || raw.signal || "VALID BPJS").trim().toUpperCase();
    const rawReady = String(raw.status_ready || "READY").trim().toUpperCase();
    const obMetrics = raw.ob_metrics && typeof raw.ob_metrics === "object" ? raw.ob_metrics : {};
    const skorObVal = firstPositiveNum(
      raw.skor_orderbook,
      raw.skor_ob,
      raw.orderbook_score,
      raw.ob_score,
      obMetrics.skor,
      obMetrics.score
    );
    const obRatioVal = firstPositiveNum(
      raw.bid_offer_ratio,
      raw.ob_ratio,
      raw.rasio_bid_offer,
      obMetrics.bid_offer_ratio,
      obMetrics.ratio,
      obMetrics.bo_ratio
    );
    const obBidLotVal = firstPositiveNum(
      raw.total_bid_lot,
      raw.bid_lot,
      raw.bid_vol,
      obMetrics.total_bid_lot,
      obMetrics.bid_lot,
      obMetrics.bid_vol
    );
    const obOfferLotVal = firstPositiveNum(
      raw.total_offer_lot,
      raw.offer_lot,
      raw.offer_vol,
      obMetrics.total_offer_lot,
      obMetrics.offer_lot,
      obMetrics.offer_vol
    );
    const obHakaVal = firstPositiveNum(
      raw.haka_pct,
      raw.persen_haka,
      raw.beli_haka,
      obMetrics.haka_pct,
      obMetrics.persen_haka,
      obMetrics.buy_pressure_pct,
      normalizedDom
    );
    const obLabelVal = String(
      raw.ob_label ||
      raw.status_orderbook ||
      raw.status_ob ||
      obMetrics.label ||
      obMetrics.status ||
      ""
    ).trim();
    const obNoteVal = String(
      raw.catatan_orderbook ||
      raw.alasan_orderbook ||
      raw.catatan_ob ||
      raw.alasan_ob ||
      obMetrics.note ||
      obMetrics.reason ||
      obMetrics.summary ||
      ""
    ).trim();
    const obUpdatedVal = String(
      raw.updated_ob_at ||
      raw.ob_updated_at ||
      obMetrics.updated_at ||
      ""
    ).trim();
    const sumberData = String(raw.sumber_data || (raw.has_live_ob === true ? "asli" : "est.")).toLowerCase();
    const hasLiveOb = Boolean(
      raw.has_live_ob === true ||
      raw.ob_verified === true ||
      raw.is_ob_ready === true ||
      sumberData === "asli" ||
      skorObVal > 0 ||
      obRatioVal > 0 ||
      obBidLotVal > 0 ||
      obLabelVal !== "" ||
      obNoteVal !== ""
    );
    const topBuyers = toArraySafe(raw.top_buyers);
    const topSellers = toArraySafe(raw.top_sellers);
    const historyPrices = toArraySafe(raw.history_prices || raw.intraday_prices || raw.sparkline);

    const normalized = Object.assign({}, raw, {
      ticker,
      sinyal: rawSinyal || "VALID BPJS",
      status_ready: rawReady || "READY",
      is_priority: isPriorityFlag,
      dominasi_top3: normalizedDom,
      harga_close: closePrev > 0 ? closePrev : livePx,
      harga_live: livePx,
      harga_open: openPx,
      persen_live: pct,
      persen_naik: pct,
      max_beli_pagi: entry,
      entry: entry,
      target_tp: tp,
      cut_loss: sl,
      buy_avg_bandar: avgBandar,
      top_buyers: topBuyers,
      top_sellers: topSellers,
      ad_rising: raw.ad_rising !== false,
      mfi: Number(raw.mfi ?? 0),
      mfi_valid: Boolean(raw.mfi_valid ?? (Number(raw.mfi ?? 0) > 50)),
      atr_pct: Number(raw.atr_pct ?? 0),
      atr_value: Number(raw.atr_value ?? 0),
      rvol: Number(raw.lonjakan_volume ?? raw.rvol ?? 1),
      has_live_ob: hasLiveOb,
      ob_ratio: obRatioVal,
      ob_bid_lot: obBidLotVal,
      ob_offer_lot: obOfferLotVal,
      ob_haka_pct: obHakaVal,
      ob_label: obLabelVal,
      ob_note: obNoteVal,
      ob_updated_at: obUpdatedVal,
      history_prices: historyPrices
    });
    if (ticker) {
      window.__cfSignalMetaByTicker = window.__cfSignalMetaByTicker || {};
      window.__cfSignalMetaByTicker[ticker] = Object.assign(
        {},
        window.__cfSignalMetaByTicker[ticker] || {},
        {
          ticker,
          mode: "BPJS",
          is_priority: Boolean(normalized.is_priority),
          status_ready: normalized.status_ready,
          entry: normalized.max_beli_pagi,
          target_tp: normalized.target_tp,
          cut_loss: normalized.cut_loss,
          harga_live: normalized.harga_live,
          harga_close: normalized.harga_close,
          dominasi_top3: normalized.dominasi_top3,
          alasan: normalized.alasan || "-"
        }
      );

      window.chartPayloads = window.chartPayloads || {};
      const payload = {
        ticker,
        mode: "BPJS",
        livePrice: livePx,
        entryPrice: entry,
        tpPrice: tp,
        slPrice: sl,
        changePct: pct,
        historyPrices: historyPrices
      };
      window.chartPayloads[`BPJS_${ticker}`] = payload;
      window.chartPayloads[`MORNING_${ticker}`] = payload;
    }

    return normalized;
  }

  function evaluasiKelayakanBPJS(rawItem) {
  const wrStat = getWinrateEmitenSafe(rawItem && rawItem.ticker);
  if (!rawItem || !rawItem.ticker) {
    return { isPriority: false, layak: false, wrStat };
  }

  // Baca skor dari rawItem SEBELUM dibersihkan
  const rawScore = extractRawMorningScore(rawItem);
  const item = normalizeMorningItem(rawItem);

  const sigUpper = String(item.sinyal || "").toUpperCase();
  const isAvoid =
    sigUpper === "AVOID" ||
    sigUpper === "BATAL ORDERBOOK" ||
    sigUpper === "FILTER OB DITAHAN";

  const statusReady = String(item.status_ready || "READY").toUpperCase();
  const blockedReadyStates = ["AVOID", "BATAL", "REJECT", "REJECTED", "INVALID"];
  const isBlockedStatus = blockedReadyStates.includes(statusReady);

  // Jika node publik sudah menghapus skor, pakai flag is_priority / status READY dari backend
  const lolosSkor =
    rawScore !== null
      ? rawScore >= BPJS_MIN_CONFIDENCE
      : (rawItem.is_priority === true || rawItem.is_priority === false || statusReady === "READY");

  const isPriority =
    rawItem.is_priority === true ||
    String(rawItem.tier || "").toUpperCase() === "PRIORITY" ||
    (rawScore !== null && rawScore >= BPJS_PRIORITY_CONFIDENCE);

  const layak = !isAvoid && !isBlockedStatus && lolosSkor;
  return { isPriority, layak, wrStat };
}

  function renderBpjsSparkline(opts) {
    if (typeof window.buatWatchlistSparklineSVG === "function") {
      return window.buatWatchlistSparklineSVG(opts);
    }
    const isUp = Number(opts.changePct || 0) >= 0;
    const stroke = isUp ? "#10B981" : "#F43F5E";
    return `
      <div onclick="event.stopPropagation(); bukaModalChart('${escAttr(opts.ticker)}', 'BPJS')" title="Klik untuk buka Chart ${escAttr(opts.ticker)}" class="cursor-pointer w-[92px] h-[36px] rounded-lg bg-[#12151A] border border-[#2A303C] flex items-center justify-center px-1.5 hover:border-[#D4AF6A] transition">
        <svg viewBox="0 0 80 28" class="w-full h-full overflow-visible">
          <polyline fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" points="${isUp ? "2,24 18,19 36,16 56,9 78,3" : "2,5 20,10 38,14 58,19 78,24"}" />
        </svg>
      </div>
    `;
  }

  function perbaruiTampilanSinyal() {
    const appObj = typeof appState !== "undefined" ? appState : window.appState;
    const shockState = getBpjsShockState();
    const isHalted = Boolean(shockState.blocked);

    const readyList = isHalted ? [] : sinkronisasiMorningTerkunci(appObj);

    const avgDom = readyList.length > 0
      ? (readyList.reduce((acc, s) => acc + (Number(s.dominasi_top3) || 0), 0) / readyList.length).toFixed(1)
      : "0";

    const statValid = document.getElementById("stat-valid");
    if (statValid) {
      if (isHalted) {
        statValid.textContent = "HALT";
        statValid.className = "text-xl sm:text-2xl font-mono font-extrabold text-rose-400 tabular-nums block mt-1";
        setTextSafe("stat-valid-sub", "SHOCK GUARD");
      } else {
        statValid.textContent = String(readyList.length);
        statValid.className = "text-xl sm:text-2xl font-mono font-extrabold text-[#D4AF6A] tabular-nums block mt-1";
        setTextSafe("stat-valid-sub", "EMITEN READY");
      }
    }

    const eodDate = (appObj && (appObj.tanggal_bursa || appObj.eod_date)) || "-";
    setTextSafe("stat-dom", `${avgDom}%`);
    setTextSafe("label-eod", eodDate);
    setTextSafe("bpjs-tanggal-bursa", eodDate);
    setTextSafe("bpjs-eod-date", eodDate);

    renderKartu();
    renderFunnel();
    if (typeof window.syncMarketShockGuardUI === "function") {
      window.syncMarketShockGuardUI();
    }
  }

  function salinPlanEmiten(ticker) {
    if (isBpjsProLocked()) {
      if (typeof window.openPaywallModal === "function") window.openPaywallModal();
      return;
    }

    const appObj = typeof appState !== "undefined" ? appState : window.appState;
    const cleanTk = String(ticker || "").trim().toUpperCase();
    const rawItem = sinkronisasiMorningTerkunci(appObj).find(
  (s) => String((s && s.ticker) || "").toUpperCase() === cleanTk
);
    if (!rawItem) return;

    const item = normalizeMorningItem(rawItem);
    const tanggalCall = item.tanggal_call || (appObj && appObj.tanggal_bursa) || "-";
    const jamCall = fmtWaktuWibSafe(
      item.updated_at || (appObj ? appObj.updated_at : "-")
    );
    const displaySinyal = mapLabelSinyalMorningFlow(item.sinyal);
    const displayStatusLive = mapLabelStatusLiveMorningFlow(item.status_live_tpsl);
    const tpPct = item.max_beli_pagi > 0
      ? (((item.target_tp - item.max_beli_pagi) / item.max_beli_pagi) * 100).toFixed(2)
      : "0.00";
    const slPct = item.max_beli_pagi > 0
      ? (((item.cut_loss - item.max_beli_pagi) / item.max_beli_pagi) * 100).toFixed(2)
      : "0.00";
    const openLine = item.harga_open > 0
      ? `Open 09:00 WIB: ${fmtIdr(item.harga_open)} (${item.status_gap || "PANTAU"} • Gap ${(item.selisih_gap_persen || 0) >= 0 ? "+" : ""}${item.selisih_gap_persen || 0}%)`
      : `Open 09:00 WIB: Menunggu Sesi Buka`;

    const teks = [
      `CypherFlow — STAR GROUP (Morning Flow Screener)`,
      `Terdeteksi: ${tanggalCall} (${jamCall})`,
      `Emiten: ${item.ticker} (READY • ${displaySinyal} • ${displayStatusLive})`,
      `Indikator Flow: AD Line ${item.ad_rising ? "Naik" : "Datar"} • MFI14 ${item.mfi > 0 ? item.mfi : "-"} • RVOL ${item.rvol}x`,
      `Status Order Book: ${item.has_live_ob ? "Terkonfirmasi" : "Radar Pre-Open (Menunggu 08:55 WIB)"}`,
      openLine,
      `Area Pantau 09:00: ${fmtIdr(item.max_beli_pagi)}`,
      `Resistance Terdekat (+${tpPct}%): ${fmtIdr(item.target_tp)}`,
      `Batas Risiko ATR (${slPct}%): ${fmtIdr(item.cut_loss)}`,
      `Disclaimer: CypherFlow adalah alat penyaring data pasar (stock screener) independen, bukan penasihat investasi berizin OJK.`
    ].join("\n");

    salinClipboardSafe(teks);
    notifySafe(`Parameter Morning Flow ${cleanTk} disalin.`, "ok");
  }

  function salinSemuaValid() {
    if (isBpjsProLocked()) {
      if (typeof window.openPaywallModal === "function") window.openPaywallModal();
      return;
    }

    const shockState = getBpjsShockState();
    if (shockState.blocked) {
      notifySafe("Radar ditahan sementara oleh Market Shock Guard.", "err");
      return;
    }

    const appObj = typeof appState !== "undefined" ? appState : window.appState;
    const validList = sinkronisasiMorningTerkunci(appObj);

    if (validList.length === 0) {
      notifySafe("Belum ada sinyal Morning Flow READY untuk disalin.", "err");
      return;
    }

    const header = `MORNING FLOW READY — CypherFlow | STAR GROUP (${(appObj && appObj.tanggal_bursa) || "-"})\n\n`;
    const body = validList
      .map((i) => {
        return `${i.ticker} [READY] | Pantau: ${i.max_beli_pagi} | Res: ${i.target_tp} | Risiko: ${i.cut_loss} | Dom Top 3: ${i.dominasi_top3 || 0}%`;
      })
      .join("\n");

    salinClipboardSafe(header + body);
    notifySafe(`${validList.length} parameter Morning Flow berhasil disalin.`, "ok");
  }

  function cekGapOpen() {
    if (typeof window.sinkronkanLiveMarketClient === "function") {
      window.sinkronkanLiveMarketClient(true);
    }
    notifySafe("Menyinkronkan data live Morning Flow dari CypherFlow...", "info");
  }

  function toggleDetailEmiten(rowKey) {
    if (!rowKey) return;
    if (window.__cfExpandedCards.has(rowKey)) {
      window.__cfExpandedCards.delete(rowKey);
    } else {
      window.__cfExpandedCards.add(rowKey);
    }
    renderKartu(true);
  }

  function buatBarisWatchlistBPJS(rawItem, idx, isPriority = false) {
    const item = normalizeMorningItem(rawItem);
    const appObj = typeof appState !== "undefined" ? appState : window.appState;
    const isLocked = isBpjsProLocked();
    const sinyalUpper = String(item.sinyal || "").toUpperCase();
    const statusLiveUpper = String(item.status_live_tpsl || "READY").toUpperCase();

    const isAvoid =
      sinyalUpper === "AVOID" ||
      sinyalUpper === "BATAL ORDERBOOK" ||
      sinyalUpper === "FILTER OB DITAHAN" ||
      sinyalUpper === "LEWATI GAP" ||
      sinyalUpper === "GAP MELEBIHI AREA";
    const isHitTp = statusLiveUpper === "HIT TP" || statusLiveUpper === "CAPAI TARGET" || statusLiveUpper === "UJI RESISTANCE";
    const isHitSl = statusLiveUpper === "HIT SL" || statusLiveUpper === "BATAS RISIKO";

    const ev = evaluasiKelayakanBPJS(item);
    const rowKey = `bpjs_${isPriority ? "rec" : "main"}_${item.ticker}_${idx}`;
    const isOpenDetail = window.__cfExpandedCards.has(rowKey);

    const openPx = Number(item.harga_open || 0);
    const closePrev = Number(item.harga_close || 0);
    const livePx = Number(item.harga_live || closePrev || 0);
    const displayPct = Number(item.persen_live ?? item.persen_naik ?? 0);
    const diffNominal = closePrev > 0 && livePx > 0 ? Math.round(livePx - closePrev) : 0;

    const isUp = displayPct > 0;
    const isDown = displayPct < 0;
    const priceTrendColor = isHitSl || isDown
      ? "text-rose-400"
      : isHitTp || isUp
      ? "text-[#10B981]"
      : "text-slate-300";
    const arrowIcon = isHitSl || isDown ? "▼" : isHitTp || isUp ? "▲" : "";

    const pillClass = isHitTp
      ? "watchlist-pill bg-emerald-500/15 text-emerald-300 border border-emerald-400/40"
      : isHitSl || isAvoid
      ? "watchlist-pill watchlist-pill-risk"
      : "watchlist-pill";

    const pillLabel = isHitTp
      ? "✓ UJI RESISTANCE"
      : isHitSl
      ? "✕ BATAS RISIKO"
      : "⚡ READY";

    const namaEmiten = item.nama_perusahaan || item.status_bandar || "Emiten Likuid BEI";
    const tanggalCall = item.tanggal_call || (appObj && appObj.tanggal_bursa) || "-";
    const jamUpdateWIB = fmtWaktuWibSafe(
      item.updated_at || (appObj ? appObj.updated_at : "-")
    );

    const sparklineHtml = renderBpjsSparkline({
      ticker: item.ticker,
      mode: "BPJS",
      livePrice: livePx,
      entryPrice: item.max_beli_pagi,
      tpPrice: item.target_tp,
      slPrice: item.cut_loss,
      changePct: displayPct,
      historyPrices: item.history_prices || []
    });

    let gapBadgeClass = "bg-[#222732] text-slate-300 border-[#2A303C]";
    let gapBadgeText = "SIAP PEMBUKAAN 09:00";
    let gapDescText = "Terverifikasi READY menjelang sesi pembukaan bursa.";

    if (isHitTp || isHitSl || openPx > 0 || livePx !== closePrev) {
      const gapPctVal = Number(item.selisih_gap_persen || 0);
      const gapPctStr = `${gapPctVal >= 0 ? "+" : ""}${gapPctVal}%`;
      const displayStatusLive = mapLabelStatusLiveMorningFlow(statusLiveUpper);

      if (isHitTp) {
        gapBadgeClass = "bg-emerald-500/15 text-emerald-300 border-emerald-400/40";
        gapBadgeText = "UJI RESISTANCE ✓";
        gapDescText = openPx > 0
          ? `Resistance Terdekat Tercapai • Open 09:00: ${fmtIdr(openPx)} (Gap ${gapPctStr}) • Live: ${fmtIdr(livePx)}`
          : `Resistance Terdekat Tercapai • Harga Terakhir: ${fmtIdr(livePx)} (${fmtPct(displayPct)})`;
      } else if (isHitSl) {
        gapBadgeClass = "bg-rose-500/15 text-rose-300 border-rose-400/40";
        gapBadgeText = "BATAS RISIKO ✕";
        gapDescText = openPx > 0
          ? `Batas Risiko ATR Tersentuh • Open 09:00: ${fmtIdr(openPx)} (Gap ${gapPctStr}) • Live: ${fmtIdr(livePx)}`
          : `Batas Risiko ATR Tersentuh • Harga Terakhir: ${fmtIdr(livePx)} (${fmtPct(displayPct)})`;
      } else if (item.status_gap === "LAYAK BELI" || item.status_gap === "DALAM AREA PANTAU" || openPx === 0) {
        gapBadgeClass = "bg-[#D4AF6A]/15 text-[#D4AF6A] border-[#D4AF6A]/40";
        gapBadgeText = openPx > 0 ? "DALAM AREA PANTAU" : "HIGH PROB CONFLUENCE";
        gapDescText = openPx > 0
          ? `Open 09:00: ${fmtIdr(openPx)} (Gap ${gapPctStr}) • Live: ${fmtIdr(livePx)} (${displayStatusLive})`
          : `Harga Acuan: ${fmtIdr(livePx)} (${fmtPct(displayPct)}) • ${displayStatusLive}`;
      } else {
        gapBadgeClass = "bg-rose-500/15 text-rose-300 border-rose-400/40";
        gapBadgeText = "GAP MELEBIHI AREA";
        gapDescText = `Open 09:00: ${fmtIdr(openPx)} (Gap ${gapPctStr}) melampaui Area Pantau ${fmtIdr(item.max_beli_pagi)}.`;
      }
    }

    const buyersHtml = toArraySafe(item.top_buyers)
      .map(
        (b) => `
      <div class="flex justify-between items-center text-[11px] py-1.5 border-b border-[#2A303C]/60 last:border-0">
        <span class="font-mono font-bold text-[#D4AF6A]">${escHtml(b.kode)} <span class="text-slate-400 font-normal">@${b.buy_avg || "-"} (${b.avg_order_juta || 0}jt)</span></span>
        <span class="font-mono text-slate-200">+${b.net_miliar || 0}M</span>
      </div>`
      )
      .join("") || `<p class="text-[11px] text-slate-500 py-2">Data broker asli tidak tersedia.</p>`;

    const sellersHtml = toArraySafe(item.top_sellers)
      .map(
        (s) => `
      <div class="flex justify-between items-center text-[11px] py-1.5 border-b border-[#2A303C]/60 last:border-0">
        <span class="font-mono font-bold text-rose-400">${escHtml(s.kode)}</span>
        <span class="font-mono text-slate-300">${s.net_miliar || 0}M</span>
      </div>`
      )
      .join("") || `<p class="text-[11px] text-slate-500 py-2">-</p>`;

    const rowBorderAccent = isHitTp
      ? "border-l-2 border-l-emerald-400"
      : isHitSl
      ? "border-l-2 border-l-rose-500"
      : isPriority
      ? "border-l-2 border-l-[#D4AF6A]"
      : "";

    return `
      <div class="watchlist-row ${rowBorderAccent}" data-ticker="${escAttr(item.ticker)}">
        <div onclick="toggleDetailEmiten('${escAttr(rowKey)}')" class="watchlist-row-main cursor-pointer">
          <div class="flex items-center gap-3 min-w-0 flex-1">
            <div class="emiten-logo-wrap">
              <span class="emiten-logo-fallback text-[#D4AF6A]">${escHtml(item.ticker)}</span>
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-sm sm:text-base font-extrabold font-mono text-white tracking-tight">${escHtml(item.ticker)}</span>
                <span class="${pillClass}">${pillLabel}</span>
${item.is_priority ? `<span class="px-2 py-0.5 rounded-full bg-[#D4AF6A]/15 border border-[#D4AF6A]/45 text-[#D4AF6A] text-[10px] font-mono font-bold whitespace-nowrap">★ PRIORITAS</span>` : ""}
              </div>
              <p class="text-[11px] text-slate-400 truncate mt-0.5">${escHtml(namaEmiten)}</p>
            </div>
          </div>

          <div class="hidden sm:flex flex-col items-center justify-center shrink-0 mx-2">
            ${sparklineHtml}
          </div>

          <div class="text-right font-mono min-w-0 shrink-0">
            <div class="text-sm sm:text-base font-extrabold text-white leading-tight tabular-nums">
              ${fmtNum(livePx)}
            </div>
            <div class="text-[11px] font-bold ${priceTrendColor} flex items-center justify-end gap-1 mt-0.5 whitespace-nowrap tabular-nums">
              ${arrowIcon ? `<span class="text-[9px]">${arrowIcon}</span>` : ""}
              <span>${Math.abs(diffNominal).toLocaleString("id-ID")} (${fmtPct(displayPct)})</span>
            </div>
          </div>
        </div>

        <div class="px-4 sm:px-5 pb-2.5 flex items-center justify-between gap-2 flex-wrap text-[10px] sm:text-[11px] font-mono text-slate-400">
          <div class="flex items-center gap-2 sm:gap-3 flex-wrap">
            ${isLocked
              ? `<span>Level Pantau, Resistance &amp; Risiko <strong class="text-[#D4AF6A]">PRO</strong></span>`
              : `<span>Pantau <strong class="text-white">${fmtNum(item.max_beli_pagi)}</strong></span>
                 <span class="text-slate-600">•</span>
                 <span>Res <strong class="text-emerald-400">${fmtNum(item.target_tp)}</strong></span>
                 <span class="text-slate-600">•</span>
                 <span>Risiko <strong class="text-rose-400">${fmtNum(item.cut_loss)}</strong></span>`}
            <span class="hidden sm:inline text-slate-600">•</span>
            <span class="hidden sm:inline">MFI14 <strong class="text-emerald-300">${item.mfi > 0 ? item.mfi : "-"}</strong></span>
            <span class="hidden sm:inline text-slate-600">•</span>
            <span class="hidden sm:inline">RVOL <strong class="text-slate-200">${item.rvol}x</strong></span>
          </div>
          <div class="flex items-center gap-2.5">
            <button type="button" onclick="bukaModalChart('${escAttr(item.ticker)}', 'BPJS')" class="text-[#D4AF6A] font-bold hover:underline">Peta Level ⤢</button>
            <button type="button" onclick="toggleDetailEmiten('${escAttr(rowKey)}')" class="text-slate-300 hover:text-white font-semibold">
              ${isOpenDetail ? "Tutup ▲" : "Detail ▼"}
            </button>
          </div>
        </div>

        <div class="${isOpenDetail ? "px-4 sm:px-5 pb-4 pt-2 border-t border-[#2A303C] bg-[#12151A]/75 space-y-3 animate-card" : "hidden"}">
          <div class="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="px-2 py-0.5 rounded-full ${item.ad_rising ? "bg-emerald-500/15 border-emerald-400/35 text-emerald-300" : "bg-[#222732] border-[#2A303C] text-slate-300"} border">AD Line: ${item.ad_rising ? "Naik ▲" : "Netral"}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-200">MFI14: ${item.mfi > 0 ? item.mfi : "-"}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">RVOL: ${item.rvol}x${item.atr_pct > 0 ? ` • ATR ${item.atr_pct}%` : ""}</span>
            </div>
            <span class="text-[10px] text-slate-400">Terdeteksi: ${escHtml(tanggalCall)}${jamUpdateWIB && jamUpdateWIB !== "-" ? ` • ${escHtml(jamUpdateWIB)}` : ""}</span>
          </div>

          ${isLocked ? `
            <div class="rounded-xl bg-[#1A1E26] border border-[#D4AF6A]/35 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div class="text-xs font-bold text-[#D4AF6A]">Parameter Morning Flow &amp; Broker Summary Terkunci</div>
                <p class="text-[11px] text-slate-400 mt-0.5">Aktifkan akses PRO untuk membuka Area Pantau 09:00, Resistance Terdekat, Batas Risiko ATR, dan Top 5 Net Buyer/Seller.</p>
              </div>
              <button type="button" onclick="openPaywallModal()" class="px-4 py-2 rounded-xl bg-[#D4AF6A] hover:bg-[#e0be79] text-[#0D0F12] font-bold text-xs shrink-0 transition">Buka Akses PRO</button>
            </div>
          ` : `
            <div class="bg-[#1A1E26] border border-[#2A303C] rounded-xl px-3.5 py-2.5">
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="text-[11px] font-semibold text-slate-200">Open 09:00 WIB:</span>
                  <strong class="text-xs font-mono ${openPx > 0 ? "text-white" : "text-slate-400"}">${openPx > 0 ? fmtIdr(openPx) : "-"}</strong>
                </div>
                <span class="text-[10px] font-mono px-2.5 py-0.5 rounded-full border font-bold shrink-0 ${gapBadgeClass}">
                  ${gapBadgeText}
                </span>
              </div>
              <p class="text-[11px] font-mono ${isHitTp ? "text-emerald-400" : isHitSl ? "text-rose-400" : "text-[#D4AF6A]"} mt-1">
                ${gapDescText}
              </p>
            </div>

            <div class="bg-[#1A1E26] p-3.5 rounded-xl border border-[#2A303C] space-y-2.5">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <span class="text-[10px] font-bold uppercase tracking-wider text-[#D4AF6A]">Radar Order Book (08:55 – 09:01 WIB)</span>
                <span class="text-[10px] font-mono px-2 py-0.5 rounded-full border font-bold ${
                  !item.has_live_ob
                    ? "bg-[#222732] text-slate-300 border-[#2A303C]"
                    : /LEMAH|BATAL|DISTRIBUSI|HOLD/i.test(item.ob_label)
                    ? "bg-amber-500/15 text-amber-300 border-amber-400/40"
                    : "bg-emerald-500/15 text-emerald-300 border-emerald-400/40"
                }">
                  ${item.has_live_ob ? escHtml(item.ob_label || "TERVERIFIKASI OB") : "MENUNGGU OB 08:55"}
                </span>
              </div>
              ${item.has_live_ob ? `
                <div class="grid grid-cols-2 gap-2 text-center font-mono">
                  <div class="bg-[#12151A] border border-[#2A303C] rounded-lg p-2">
                    <span class="text-[9px] text-slate-400 block">Bid / Offer</span>
                    <strong class="text-xs text-emerald-300">${item.ob_ratio > 0 ? item.ob_ratio.toFixed(2) + "x" : "Positif"}</strong>
                  </div>
                  <div class="bg-[#12151A] border border-[#2A303C] rounded-lg p-2">
                    <span class="text-[9px] text-slate-400 block">${item.ob_bid_lot > 0 ? "Antrean & HAKA" : "Tekanan HAKA"}</span>
                    <strong class="text-[11px] text-white">${
                      item.ob_bid_lot > 0
                        ? `${fmtNum(item.ob_bid_lot)} vs ${fmtNum(item.ob_offer_lot)}${item.ob_haka_pct > 0 ? ` (${item.ob_haka_pct}%)` : ""}`
                        : `HAKA ${item.ob_haka_pct}%`
                    }</strong>
                  </div>
                </div>
                ${item.ob_note || item.ob_updated_at ? `
                  <div class="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono text-slate-300">
                    <span>${item.ob_note ? escHtml(item.ob_note) : "Data Order Book 08:55 WIB terverifikasi."}</span>
                    ${item.ob_updated_at ? `<span class="text-[10px] text-slate-400">Sync OB: ${escHtml(fmtWaktuWibSafe(item.ob_updated_at))}</span>` : ""}
                  </div>
                ` : ""}
              ` : `
                <p class="text-[11px] text-slate-400 leading-relaxed">
                  Kandidat lolos saringan aliran dana EOD (AD Line &amp; MFI14). Data antrean Bid/Offer &amp; tekanan HAKA otomatis masuk pada jendela <strong class="text-slate-200">08:55 – 09:01 WIB</strong>.
                </p>
              `}
            </div>
         
            <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
              <button type="button" onclick="salinPlanEmiten('${escAttr(item.ticker)}')" class="bg-[#D4AF6A] hover:bg-[#E2C285] text-[#12151A] font-extrabold px-4 py-1.5 rounded-full transition active:scale-95">
                Salin Data ${escHtml(item.ticker)}
              </button>
              <div class="flex items-center gap-3 font-mono text-[11px]">
                <a href="https://www.tradingview.com/chart/?symbol=IDX:${encodeURIComponent(item.ticker)}" target="_blank" rel="noopener noreferrer" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">TradingView ↗</a>
              </div>
            </div>
          `}
        </div>
      </div>`;
  }

  function renderRekomendasiBPJS(listByPrice, animClass = "") {
    const box = document.getElementById("box-rekomendasi-bpjs");
    if (!box) return;

    const shockState = getBpjsShockState();
    if (shockState.blocked) {
      box.innerHTML = "";
      box.classList.add("hidden");
      return;
    }

    const candidates = listByPrice
  .filter((item) => item && item.is_priority === true)
  .sort((a, b) => (Number(b.dominasi_top3) || 0) - (Number(a.dominasi_top3) || 0))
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
          <h2 class="text-base sm:text-lg font-extrabold text-white tracking-tight">Prioritas Radar Morning Flow</h2>
        </div>
        <span class="px-2.5 py-1 rounded-full bg-[#D4AF6A]/15 border border-[#D4AF6A]/35 text-[10px] font-mono font-bold text-[#D4AF6A] whitespace-nowrap shrink-0">
          ${candidates.length} EMITEN
        </span>
      </div>
      <div class="watchlist-container border border-[#D4AF6A]/40 rounded-2xl overflow-hidden${animClass}">
        ${candidates.map((item, idx) => buatBarisWatchlistBPJS(item, idx, true)).join("")}
      </div>`;
  }

  function renderKartu(silentUpdate = false) {
    const container = document.getElementById("container-sinyal");
    if (!container) return;

    const shockState = getBpjsShockState();
    if (shockState.blocked) {
      const recBox = document.getElementById("box-rekomendasi-bpjs");
      if (recBox) {
        recBox.innerHTML = "";
        recBox.classList.add("hidden");
      }
      setTextSafe("count-reguler-bpjs", "0 emiten (DIBLOKIR)");
      if (typeof window.syncMarketShockGuardUI === "function") {
        window.syncMarketShockGuardUI();
      } else {
        container.innerHTML = `
          <div class="rounded-2xl bg-gradient-to-br from-rose-950/90 via-[#1B1218] to-surface border-2 border-rose-500/70 p-6 text-center space-y-2.5 shadow-xl">
            <span class="px-2.5 py-1 rounded-lg bg-rose-500 text-white text-[10px] font-mono font-extrabold uppercase">MARKET SHOCK GUARD • AKTIF</span>
            <div class="text-sm sm:text-base font-extrabold text-rose-200">Morning Flow Guard Aktif (Severity: ${escHtml(shockState.level || "HIGH")})</div>
            <p class="text-xs text-rose-100/90 max-w-lg mx-auto leading-relaxed">${escHtml(shockState.reason)}</p>
          </div>
        `;
      }
      return;
    }

    const appObj = typeof appState !== "undefined" ? appState : window.appState;
    const animClass = !silentUpdate && !window.__cfRenderedFlags.bpjs ? " animate-card" : "";
    const maxPx = typeof maxHargaFilter !== "undefined" ? Number(maxHargaFilter || 0) : 0;
    const minValM = Number(document.getElementById("filter-bpjs-min-val")?.value || 0);

    const listByPrice = sinkronisasiMorningTerkunci(appObj).filter((item) => {
  if (!item) return false;
  const harga = Number(item.harga_live || item.harga_close || 0);
  const valM = Number(item.nilai_transaksi_miliar || 0);
  if (maxPx > 0 && harga > maxPx) return false;
  if (minValM > 0 && valM < minValM) return false;
  return true;
});

    renderRekomendasiBPJS(listByPrice, animClass);

    const filterStatus = String(document.getElementById("filter-status")?.value || "ALL").toUpperCase();
    const list = listByPrice.filter((item) => {
      if (
        filterStatus === "ALL" ||
        filterStatus === "READY" ||
        filterStatus === "HIGH_PROB" ||
        filterStatus === "HIGH PROB"
      ) {
        return true;
      }
      const u = String(item.sinyal || "").toUpperCase();
      if (filterStatus === "VALID BPJS" || filterStatus === "MORNING FLOW") {
        return u === "VALID BPJS" || u === "MORNING FLOW";
      }
      if (filterStatus === "WATCHLIST" || filterStatus === "RADAR PRE-OPEN" || filterStatus === "WATCHLIST PAGI") {
        return u === "WATCHLIST" || u === "WATCHLIST PAGI" || u === "RADAR PRE-OPEN";
      }
      return u === filterStatus;
    });

    setTextSafe("count-reguler-bpjs", `${list.length} emiten`);

    if (list.length === 0) {
      container.innerHTML = `
        <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-8 text-center space-y-2">
          <p class="text-sm font-bold text-slate-200">
            ${maxPx > 0 || minValM > 0 ? "Tidak Ada Emiten READY Memenuhi Filter Saat Ini" : "Belum Ada Sinyal Morning Flow READY"}
       </p>
       <p class="text-xs text-slate-400">
         Hanya menampilkan saham berstatus READY yang memenuhi kriteria aliran dana pada sesi pembukaan bursa.
          </p>
        </div>`;
      return;
    }

    window.__cfRenderedFlags.bpjs = true;
    container.innerHTML = `
      <div class="watchlist-container${animClass}">
        ${list.map((rawItem, idx) => buatBarisWatchlistBPJS(rawItem, idx, false)).join("")}
      </div>`;
  }

  function renderFunnel() {
    const appObj = typeof appState !== "undefined" ? appState : window.appState;
    const reason = (appObj && (appObj.alasan_seleksi || appObj.alasan_seleksi_ai || appObj.ringkasan_strategi)) ||
      "Penyaringan kuantitatif bertahap: 15 saham likuid harian disaring berdasarkan dominasi pembeli HAKA dan posisi di atas VWAP.";
    setTextSafe("ai-funnel-reason", reason);
    setTextSafe("bpjs-ringkasan", reason);

    const tbody = document.getElementById("tabel-funnel");
    if (!tbody) return;

    const list = toArraySafe(appObj && (appObj.kandidat_20 || appObj.funnel_tahap1));
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400">Belum ada data penyaringan pasar.</td></tr>`;
      return;
    }

    tbody.innerHTML = list.slice(0, 15).map((s) => {
      const pct = Number(s.persen_naik || s.persen_live || 0);
      const selected = Boolean(s.dipilih_ai) || String(s.status_ready || s.status || "").toUpperCase() === "READY";
      return `
        <tr class="${selected ? "bg-[#D4AF6A]/10" : "hover:bg-[#222732]/60"}">
          <td class="py-2.5 px-4 font-bold text-white">${escHtml(s.ticker || "-")}</td>
          <td class="py-2.5 px-4 text-slate-300">${fmtNum(s.harga_close || s.harga_live)}</td>
          <td class="py-2.5 px-4 ${pct >= 0 ? "text-emerald-400" : "text-rose-400"}">${fmtPct(pct)}</td>
          <td class="py-2.5 px-4 text-slate-300">Rp ${Number(s.nilai_transaksi_miliar || 0).toFixed(1)} M</td>
          <td class="py-2.5 px-4">
            ${selected
              ? '<span class="px-2.5 py-0.5 rounded-full bg-[#D4AF6A]/15 text-[#D4AF6A] border border-[#D4AF6A]/35 text-[10px] font-bold">READY • TERPILIH</span>'
              : '<span class="text-slate-400 text-[10px]">Terpantau</span>'}
          </td>
        </tr>`;
    }).join("");
  }

  window.evaluasiKelayakanBPJS = evaluasiKelayakanBPJS;
  window.perbaruiTampilanSinyal = perbaruiTampilanSinyal;
  window.salinPlanEmiten = salinPlanEmiten;
  window.salinSemuaValid = salinSemuaValid;
  window.cekGapOpen = cekGapOpen;
  window.toggleDetailEmiten = toggleDetailEmiten;
  window.renderKartu = renderKartu;
  window.renderFunnel = renderFunnel;
})();
