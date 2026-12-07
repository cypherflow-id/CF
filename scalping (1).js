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

  const skor = Math.round(ptsWinrate + ptsMomentum + ptsVwap + ptsLikuiditas);
  const lolosWinrate = !wrStat.hasHistory || wrStat.winrate >= 70;
  const layak = momentumValid && lolosWinrate && skor >= 75;

  return { skor, layak, wrStat };
}

function buatBarisWatchlistScalping(s, idx, isPriority = false) {
  const isHot = s.status_scalp === "HOT BREAKOUT" || s.status_scalp === "TAPE SURGE";
  const isReady = s.status_scalp === "SCALP READY" || s.status_scalp === "INTRA READY";
  const ev = evaluasiKelayakanScalp(s);
  const isHitTp = s.status_live_tpsl === "HIT TP";
  const isHitSl = s.status_live_tpsl === "HIT SL";

  const rowKey = `scalp_${isPriority ? "rec" : "main"}_${s.ticker}`;
  const chartKey = `scalp_chart_${isPriority ? "rec" : "main"}_${s.ticker}_${idx}`;
  const isOpenDetail = expandedCards.has(rowKey);

  const harga = Number(s.harga_sekarang || 1);
  const prevClose = Number(s.prev_close || harga);
  const livePct = Number(s.persen_harian || 0);
  const diffNominal = prevClose > 0 && harga > 0 ? Math.round(harga - prevClose) : 0;
  const m5Pct = Number(s.lonjakan_5m || 0);
  const m5Label = `${m5Pct >= 0 ? "+" : ""}${m5Pct.toFixed(2)}%`;

  const isUp = livePct > 0;
  const isDown = livePct < 0;
  // Muted Emerald (#10B981) untuk kenaikan, Muted Coral (#F43F5E) untuk penurunan
  const priceTrendColor = isHitSl || isDown ? "text-[#F43F5E]" : isUp || isHitTp ? "text-[#10B981]" : "text-slate-400";
  const arrowIcon = isHitSl || isDown ? "▼" : isUp || isHitTp ? "▲" : "";

  const pillClass = isHitSl || !ev.layak
    ? "watchlist-pill watchlist-pill-risk"
    : (!isHot && !isReady)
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

  const logoHtml = typeof renderLogoEmiten === "function"
    ? renderLogoEmiten(s.ticker, "md")
    : `<div class="emiten-logo-wrap"><span class="emiten-logo-fallback text-[#D4AF6A]">${escapeHtmlAttr(s.ticker)}</span></div>`;

  const namaEmiten = typeof getNamaEmiten === "function"
    ? getNamaEmiten(s.ticker, s.nama_perusahaan)
    : (s.nama_perusahaan || `RelVol ${s.lonjakan_volume}x • VWAP ${s.vwap}`);

  const series = s.series_intraday || s.riwayat_harga || null;
  const intradaySeries = s.intraday_series || s.series_intraday || null;
  const chartTone = isHitSl || livePct < 0 ? "rose" : (isHitTp || isHot || isReady ? "mint" : "amber");

  const sparklineHtml = typeof buatWatchlistSparklineSVG === "function"
    ? buatWatchlistSparklineSVG(chartKey, {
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
      })
    : "";

  const callDate = scalpState.tanggal && scalpState.tanggal !== "-" ? scalpState.tanggal : "-";
  const callTime = scalpState.updated_wib && scalpState.updated_wib !== "-" ? scalpState.updated_wib : "-";
  const itemCallDate = s.tanggal_call || callDate;
  const itemCallTime = s.jam_call || callTime;
  const wrLabel = ev.wrStat.hasHistory
    ? `Akurasi Hist. ${ev.wrStat.winrate}% (${ev.wrStat.tp}/${ev.wrStat.total})`
    : `Skor Aliran ${ev.skor}/100`;

  return `
    <div class="watchlist-row">
      <!-- Baris Utama Gaya Institutional Terminal (3 Kolom: Emiten + Sparkline + Harga & Perubahan) -->
      <div onclick="toggleDetailEmiten('${escapeHtmlAttr(rowKey)}')" class="watchlist-row-main">
        <!-- Kolom Kiri: Logo Bulat + Ticker Platinum + Pill Champagne Gold + Nama Perusahaan -->
        <div class="flex items-center gap-3 min-w-0">
          ${logoHtml}
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-sm sm:text-base font-extrabold font-mono text-[#D1D5DB] tracking-tight">${escapeHtmlAttr(s.ticker)}</span>
              <span class="${pillClass}">${pillLabel}</span>
            </div>
            <p class="text-[11px] text-slate-400 truncate mt-0.5">${escapeHtmlAttr(namaEmiten)}</p>
          </div>
        </div>

        <!-- Kolom Tengah: Mini Sparkline -->
        <div onclick="event.stopPropagation()" class="flex items-center justify-center">
          ${sparklineHtml}
        </div>

        <!-- Kolom Kanan: Harga Terakhir + Selisih Poin & Persentase -->
        <div class="text-right font-mono min-w-0">
          <div class="text-sm sm:text-base font-extrabold text-white leading-tight">
            ${formatAngkaLokal(harga)}
          </div>
          <div class="text-[11px] font-bold ${priceTrendColor} flex items-center justify-end gap-1 mt-0.5 whitespace-nowrap">
            ${arrowIcon ? `<span class="text-[9px]">${arrowIcon}</span>` : ""}
            <span>${Math.abs(diffNominal).toLocaleString("id-ID")} (${formatPersenDinamis(livePct)})</span>
          </div>
        </div>
      </div>

      <!-- Strip Parameter Teknikal (Area Pantau / Resistance Terdekat / Batas Risiko ATR / Tape 5m) -->
      <div class="px-4 sm:px-5 pb-2.5 flex items-center justify-between gap-2 flex-wrap text-[10px] sm:text-[11px] font-mono text-slate-400">
        <div class="flex items-center gap-2 sm:gap-3 flex-wrap">
          <span>Area Pantau <strong class="text-[#D1D5DB]">${formatAngkaLokal(s.area_beli_max)}</strong></span>
          <span class="text-slate-600">•</span>
          <span>Resistance <strong class="text-[#D4AF6A]">${formatAngkaLokal(s.target_tp1)}</strong></span>
          <span class="text-slate-600">•</span>
          <span>Batas Risiko <strong class="text-[#F43F5E]">${formatAngkaLokal(s.cut_loss)}</strong></span>
          <span class="hidden sm:inline text-slate-600">•</span>
          <span class="hidden sm:inline">5m <strong class="${m5Pct >= 0 ? 'text-[#10B981]' : 'text-[#F43F5E]'}">${m5Label}</strong> • RelVol <strong class="text-[#D1D5DB]">${s.lonjakan_volume}x</strong></span>
        </div>
        <div class="flex items-center gap-2.5">
          <button type="button" onclick="bukaModalChartByKey('${escapeHtmlAttr(chartKey)}')" class="text-[#D4AF6A] font-bold hover:underline">Chart ⤢</button>
          <button type="button" onclick="toggleDetailEmiten('${escapeHtmlAttr(rowKey)}')" class="text-[#D1D5DB] hover:text-white font-semibold">
            ${isOpenDetail ? "Tutup ▲" : "Detail ▼"}
          </button>
        </div>
      </div>

      <!-- Panel Detail Expandable -->
      <div class="${isOpenDetail ? 'px-4 sm:px-5 pb-4 pt-2 border-t border-[#2A303C] bg-[#12151A]/75 space-y-3 animate-card' : 'hidden'}">
        <div class="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2 py-0.5 rounded-full bg-[#242016] border border-[#D4AF6A]/40 text-[#D4AF6A]">🔒 ${escapeHtmlAttr(itemCallDate)}</span>
            <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-[#D1D5DB]">${wrLabel}</span>
            <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">5m: <strong class="${m5Pct >= 0 ? 'text-[#10B981]' : 'text-[#F43F5E]'}">${m5Label}</strong></span>
            <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">RelVol ${s.lonjakan_volume}x</span>
            <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">VWAP ${s.vwap}</span>
            <span class="px-2 py-0.5 rounded-full bg-[#242016] border border-[#D4AF6A]/40 text-[#D4AF6A]">Res. 2: ${formatIdr(s.target_tp2)}</span>
          </div>
          <span class="text-[10px] text-slate-400">Terdeteksi: ${itemCallDate} • ${itemCallTime}</span>
        </div>

        <div class="bg-[#1A1E26] border border-[#2A303C] px-3.5 py-3 rounded-xl">
          <span class="text-[10px] font-mono uppercase tracking-wider text-[#D4AF6A] font-bold block mb-0.5">Catatan Order Flow & Tape Scanner</span>
          <p class="text-xs text-[#D1D5DB] leading-relaxed">${s.catatan || "-"}</p>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <button type="button" onclick="salinSinyalScalping('${s.ticker}')" class="bg-[#D4AF6A] hover:bg-[#E0BF80] text-[#12151A] font-extrabold px-4 py-1.5 rounded-full transition active:scale-95">
            Salin Data ${s.ticker}
          </button>
          <div class="flex items-center gap-3 font-mono text-[11px]">
            <button type="button" onclick="bukaModalChartByKey('${escapeHtmlAttr(chartKey)}')" class="text-[#D4AF6A] font-bold hover:underline">Buka Level Chart ⤢</button>
            <a href="https://www.tradingview.com/chart/?symbol=IDX:${s.ticker}" target="_blank" rel="noopener" class="text-[#D1D5DB] hover:text-[#D4AF6A] hover:underline">TradingView ↗</a>
            <a href="https://stockbit.com/symbol/${s.ticker}" target="_blank" rel="noopener" class="text-[#D1D5DB] hover:text-[#D4AF6A] hover:underline">Stockbit ↗</a>
          </div>
        </div>
      </div>
    </div>`;
}

function renderRekomendasiScalping(listByPrice, animClass = "") {
  const box = document.getElementById("box-rekomendasi-scalp");
  if (!box) return;

  const isHalted = Boolean(appState.shock_halt || newsState.shock_halt);
  const riskScore = Number(newsState.risk_score || 3);

  if (isHalted || riskScore >= 7) {
    box.innerHTML = `
      <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-4 sm:p-5 space-y-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-extrabold text-[#D1D5DB] uppercase tracking-wider">Sorotan Utama Tape Scanner</span>
          <span class="px-2.5 py-0.5 rounded-full bg-[#F43F5E]/15 border border-[#F43F5E]/40 text-[10px] font-mono font-bold text-[#F43F5E]">STANDBY • RISK ${riskScore}/10</span>
        </div>
        <p class="text-xs text-slate-400">Sorotan utama tape scanner ditahan sementara karena indeks risiko makro berada di level ${riskScore}/10.</p>
      </div>`;
    return;
  }

  const candidates = listByPrice
    .filter(s => s.status_live_tpsl !== "HIT SL")
    .map(s => ({ item: s, eval: evaluasiKelayakanScalp(s) }))
    .filter(x => x.eval.layak)
    .sort((a, b) => b.eval.skor - a.eval.skor || (b.item.lonjakan_volume || 0) - (a.item.lonjakan_volume || 0))
    .slice(0, 2);

  if (candidates.length === 0) {
    box.innerHTML = "";
    return;
  }

  box.innerHTML = `
    <div class="flex items-end justify-between px-1">
      <div>
        <h3 class="text-base font-extrabold text-[#D1D5DB]">Sorotan Utama Intraday Momentum</h3>
        <p class="text-xs text-slate-400">Emiten Lolos Filter Skor Aliran ≥ 75/100 (Di Atas VWAP & Frekuensi Agresif)</p>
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

  const animClass = !silentUpdate && !renderedOnceFlags.scalp ? " animate-card" : "";
  const isLive = scalpState.session_code === "SESI_1" || scalpState.session_code === "SESI_2";
  const listServer = Array.isArray(scalpState.daftar_scalping) ? scalpState.daftar_scalping : [];
  const mergedList = sinkronisasiSinyalScalpingTerkunci(listServer);

  if (badgeSession) {
    badgeSession.textContent = scalpState.session_label || "MENUNGGU SESI BURSA";
    badgeSession.className = isLive
      ? "px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#242016] text-[#D4AF6A] border border-[#D4AF6A]/40"
      : "px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#222732] text-amber-300 border border-[#2A303C]";
  }

  if (badgePill) {
    badgePill.textContent = mergedList.length > 0 ? `${mergedList.length}` : (isLive ? "LIVE" : "STANDBY");
  }

  if (navDot) {
    navDot.className = isLive
      ? "h-2 w-2 rounded-full bg-[#D4AF6A] animate-pulse"
      : "h-2 w-2 rounded-full bg-amber-400";
  }

  if (liveDot) {
    liveDot.className = isLive
      ? "h-2.5 w-2.5 rounded-full bg-[#D4AF6A] animate-ping"
      : "h-2.5 w-2.5 rounded-full bg-amber-400";
  }

  const callDate = scalpState.tanggal && scalpState.tanggal !== "-" ? scalpState.tanggal : "-";
  const callTime = scalpState.updated_wib && scalpState.updated_wib !== "-" ? scalpState.updated_wib : "-";
  const lockNote = listServer.length === 0 && mergedList.length > 0 ? " • Data Terkunci" : "";

  if (updatedEl) {
    updatedEl.textContent = callTime !== "-"
      ? `Pemindaian: ${callDate} • ${callTime}${lockNote}`
      : (mergedList.length > 0 ? `Hasil Scanner Terkunci (${mergedList.length} emiten)` : "Menunggu pemindaian sesi aktif...");
  }

  const minValFilter = Number(document.getElementById("filter-scalp-min-val")?.value || 0);

  const listByPrice = mergedList.filter(s => {
    const harga = Number(s.harga_sekarang || 0);
    const valM = Number(s.nilai_transaksi_miliar || 0);
    const passPrice = maxHargaFilter === 0 || (harga > 0 && harga <= maxHargaFilter);
    const passVal = minValFilter === 0 || valM >= minValFilter;
    return passPrice && passVal;
  });

  renderRekomendasiScalping(listByPrice, animClass);

  const filterVal = document.getElementById("filter-scalp-status")?.value || "ALL";
  const list = listByPrice.filter(s => filterVal === "ALL" || s.status_scalp === filterVal);

  setElText("count-reguler-scalp", `${list.length} emiten`);

  if (list.length === 0) {
    container.innerHTML = `
      <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-10 text-center space-y-2">
        <p class="text-sm font-bold text-[#D1D5DB]">
          ${maxHargaFilter > 0 || minValFilter > 0 ? "Tidak Ada Emiten Memenuhi Kriteria Filter Mandiri" : "Belum Ada Anomali Likuiditas Intraday Terdeteksi"}
        </p>
        <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
          Tape Scanner memfilter emiten dengan likuiditas tinggi, frekuensi transaksi agresif, posisi di atas VWAP, dan bid-offer imbalance selama jam bursa BEI (09:00 – 15:50 WIB).
        </p>
      </div>`;
    return;
  }

  renderedOnceFlags.scalp = true;
  container.innerHTML = `
    <div class="watchlist-container${animClass}">
      ${list.map((s, idx) => buatBarisWatchlistScalping(s, idx, false)).join("")}
    </div>`;
}

function salinSinyalScalping(ticker) {
  const cleanTicker = String(ticker || "").trim().toUpperCase();
  const s = getDaftarScalpingAktif().find(x => String(x.ticker || "").toUpperCase() === cleanTicker);
  if (!s) return;

  const ev = evaluasiKelayakanScalp(s);
  const resPct = s.area_beli_max > 0 ? (((s.target_tp1 - s.area_beli_max) / s.area_beli_max) * 100).toFixed(2) : "0.00";
  const riskPct = s.area_beli_max > 0 ? (((s.cut_loss - s.area_beli_max) / s.area_beli_max) * 100).toFixed(2) : "0.00";
  const teks = [
    `INTRADAY MOMENTUM (TAPE SCANNER) — CypherFlow | STAR GROUP`,
    `Waktu Scan: ${s.tanggal_call || scalpState.tanggal || '-'} (${s.jam_call || scalpState.updated_wib || '-'})`,
    `Emiten: ${s.ticker} [${formatLabelStatusIntraday(s.status_scalp)} • Skor Aliran ${ev.skor}/100]`,
    `Harga Live: ${formatIdr(s.harga_sekarang)} (${formatPersenDinamis(s.persen_harian)} | 5m: ${s.lonjakan_5m >= 0 ? '+' : ''}${s.lonjakan_5m}% | RelVol: ${s.lonjakan_volume}x)`,
    `Area Pantau: ${formatIdr(s.area_beli_max)}`,
    `Resistance 1 (+${resPct}%): ${formatIdr(s.target_tp1)} | Resistance 2: ${formatIdr(s.target_tp2)}`,
    `Batas Risiko ATR (${riskPct}%): ${formatIdr(s.cut_loss)}`,
    `Catatan Order Flow: ${s.catatan}`,
    `Disclaimer: Output perangkat lunak penyaring data pasar CypherFlow, bukan rekomendasi transaksi.`
  ].join("\n");
  navigator.clipboard.writeText(teks);
  showToast(`Data Tape Scanner ${s.ticker} disalin.`, "ok");
}
