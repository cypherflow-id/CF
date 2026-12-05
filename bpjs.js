/* =========================================================
   CypherFlow — STAR GROUP | Modul Screener Morning Flow 09:00 (bpjs.js)
   Evaluasi Aliran Dana, Prioritas Radar Morning Flow, Watchlist Screener,
   Funnel Penyaringan Pasar, & Salin Parameter Teknis (OJK-Safe)
   ========================================================= */

function escapeHtmlTextSafe(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function salinTeksKeClipboardSafe(teks) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    return navigator.clipboard.writeText(teks).catch(() => fallbackCopyText(teks));
  }
  fallbackCopyText(teks);
  return Promise.resolve();
}

function fallbackCopyText(teks) {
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

function mapLabelSinyalMorningFlow(rawSinyal) {
  const u = String(rawSinyal || "").toUpperCase();
  if (u === "VALID BPJS" || u === "MORNING FLOW") return "MORNING FLOW";
  if (u === "WATCHLIST PAGI" || u === "RADAR PRE-OPEN") return "RADAR PRE-OPEN";
  if (u === "BATAL ORDERBOOK" || u === "FILTER OB DITAHAN") return "FILTER OB DITAHAN";
  if (u === "LEWATI GAP" || u === "GAP MELEBIHI AREA") return "GAP MELEBIHI AREA";
  return u || "RADAR";
}

function mapLabelStatusLiveMorningFlow(rawStatus) {
  const u = String(rawStatus || "MENUNGGU SESI").toUpperCase();
  if (u === "HIT TP" || u === "CAPAI TARGET") return "CAPAI TARGET";
  if (u === "HIT SL" || u === "BATAS RISIKO") return "BATAS RISIKO";
  return u;
}

function evaluasiKelayakanBPJS(item) {
  const wrStat = typeof getStatistikWinrateEmiten === "function"
    ? getStatistikWinrateEmiten(item.ticker)
    : { hasHistory: false, winrate: 0, tp: 0, total: 0 };
  const sigUpper = String(item.sinyal || "").toUpperCase();
  const isAvoid = sigUpper === "AVOID" || sigUpper === "BATAL ORDERBOOK" || sigUpper === "FILTER OB DITAHAN";

  let ptsWinrate = 24;
  if (wrStat.hasHistory) {
    ptsWinrate = (wrStat.winrate / 100) * 40;
  }

  const dom = Number(item.dominasi_top3 || 0);
  const ptsBandar = dom >= 45
    ? Math.min(30, 22 + ((dom - 45) / 25) * 8)
    : Math.max(0, (dom / 45) * 18);

  const selisih = Number(item.selisih_modal_persen ?? 0);
  let ptsModal = 0;
  if (selisih <= 0) ptsModal = 20;
  else if (selisih <= 3) ptsModal = 20 - (selisih / 3) * 5;
  else ptsModal = Math.max(0, 10 - (selisih - 3) * 3);

  const valM = Number(item.nilai_transaksi_miliar || 0);
  const ptsLikuiditas = valM >= 5
    ? Math.min(10, 7 + ((valM - 5) / 20) * 3)
    : Math.max(0, (valM / 5) * 4);

  const skor = Math.round(ptsWinrate + ptsBandar + ptsModal + ptsLikuiditas);
  const lolosWinrate = !wrStat.hasHistory || wrStat.winrate >= 70;
  const layak = !isAvoid && lolosWinrate && skor >= 75;

  return { skor, layak, wrStat };
}

function perbaruiTampilanSinyal() {
  const isHalted = Boolean(appState.shock_halt || newsState.shock_halt);
  const validCount = isHalted
    ? 0
    : (appState.daftar_sinyal || []).filter(s => {
        const u = String(s.sinyal || "").toUpperCase();
        return u === "VALID BPJS" || u === "MORNING FLOW";
      }).length;
  const avgDom = (!isHalted && (appState.daftar_sinyal || []).length > 0)
    ? (appState.daftar_sinyal.reduce((acc, s) => acc + (s.dominasi_top3 || 0), 0) / appState.daftar_sinyal.length).toFixed(1)
    : 0;

  const statValid = document.getElementById("stat-valid");
  if (statValid) {
    if (isHalted) {
      statValid.textContent = "HALT";
      statValid.className = "text-lg sm:text-2xl font-mono font-bold text-rose-400";
      setElText("stat-valid-sub", "Risk Guard");
    } else {
      statValid.textContent = validCount;
      statValid.className = "text-lg sm:text-2xl font-mono font-bold text-[#D4AF6A]";
      setElText("stat-valid-sub", "Radar 09:00");
    }
  }

  setElText("stat-dom", `${avgDom}%`);
  setElText("label-eod", appState.tanggal_bursa || "-");

  renderKartu();
  renderFunnel();
}

function salinPlanEmiten(ticker) {
  const rawItem = (appState.daftar_sinyal || []).find(s => s.ticker === ticker);
  if (!rawItem) return;
  const item = typeof getMergedLiveSignal === "function" ? getMergedLiveSignal(rawItem, "BPJS") : rawItem;
  const tanggalCall = item.tanggal_call || appState.tanggal_bursa || "-";
  const jamCall = formatWaktuWIB(appState.updated_at);
  const ev = evaluasiKelayakanBPJS(item);
  const displaySinyal = mapLabelSinyalMorningFlow(item.sinyal);
  const displayStatusLive = mapLabelStatusLiveMorningFlow(item.status_live_tpsl);
  const tpPct = item.max_beli_pagi > 0 ? (((item.target_tp - item.max_beli_pagi) / item.max_beli_pagi) * 100).toFixed(2) : "0.00";
  const slPct = item.max_beli_pagi > 0 ? (((item.cut_loss - item.max_beli_pagi) / item.max_beli_pagi) * 100).toFixed(2) : "0.00";
  const openLine = item.harga_open > 0
    ? `Open 09:00 WIB: ${formatIdr(item.harga_open)} (${item.status_gap} • Gap ${item.selisih_gap_persen >= 0 ? "+" : ""}${item.selisih_gap_persen}%)`
    : `Open 09:00 WIB: Menunggu Sesi Buka`;

  const teks = [
    `CypherFlow — STAR GROUP (Morning Flow Screener)`,
    `Terdeteksi: ${tanggalCall} (${jamCall})`,
    `Emiten: ${item.ticker} (${displaySinyal} • ${displayStatusLive} • Skor ${ev.skor}/100)`,
    `Aliran Dana: ${item.status_bandar} (Dominasi Top 3: ${item.dominasi_top3}%)`,
    `Close / Avg Bandar: ${formatIdr(item.harga_close)} / Rp ${item.buy_avg_bandar}`,
    openLine,
    `Area Pantau 09:00: ${formatIdr(item.max_beli_pagi)}`,
    `Resistance Terdekat (+${tpPct}%): ${formatIdr(item.target_tp)}`,
    `Batas Risiko (${slPct}%): ${formatIdr(item.cut_loss)}`,
    `Catatan Analitis: ${item.alasan}`,
    `Disclaimer: CypherFlow adalah alat penyaring data pasar (stock screener) independen, bukan penasihat investasi berizin OJK. Keputusan transaksi sepenuhnya menjadi tanggung jawab masing-masing pengguna.`
  ].join("\n");

  salinTeksKeClipboardSafe(teks);
  showToast(`Parameter screener ${ticker} disalin.`, "ok");
}

function salinSemuaValid() {
  if (appState.shock_halt || newsState.shock_halt) {
    showToast("Radar sedang ditahan oleh sistem proteksi makro.", "err");
    return;
  }
  const validList = (appState.daftar_sinyal || [])
    .filter(s => {
      const u = String(s.sinyal || "").toUpperCase();
      return u === "VALID BPJS" || u === "MORNING FLOW" || u === "WATCHLIST" || u === "WATCHLIST PAGI" || u === "RADAR PRE-OPEN";
    })
    .map(s => (typeof getMergedLiveSignal === "function" ? getMergedLiveSignal(s, "BPJS") : s));
  if (validList.length === 0) {
    showToast("Belum ada data Morning Flow atau Radar untuk disalin.", "err");
    return;
  }
  const header = `RADAR SCREENER 09:00 WIB — CypherFlow | STAR GROUP (Data ${appState.tanggal_bursa})\n\n`;
  const body = validList.map(i => {
    const displaySinyal = mapLabelSinyalMorningFlow(i.sinyal);
    const displayStatusLive = mapLabelStatusLiveMorningFlow(i.status_live_tpsl);
    return `${i.ticker} [${displaySinyal} • ${displayStatusLive}] | Area Pantau: ${i.max_beli_pagi} | Resistance: ${i.target_tp} | Batas Risiko: ${i.cut_loss} | Dom Top 3: ${i.dominasi_top3}%`;
  }).join("\n");

  salinTeksKeClipboardSafe(header + body);
  showToast(`${validList.length} parameter screener berhasil disalin.`, "ok");
}

function cekGapOpen() {
  if (typeof sinkronkanLiveMarketClient === "function") {
    sinkronkanLiveMarketClient(true);
  }
  showToast("Menyinkronkan harga pembukaan 09:00 WIB dari Firebase...", "info");
}

function buatBarisWatchlistBPJS(rawItem, idx, isPriority = false) {
  const item = typeof getMergedLiveSignal === "function" ? getMergedLiveSignal(rawItem, "BPJS") : rawItem;
  const sinyalUpper = String(item.sinyal || "").toUpperCase();
  const statusLiveUpper = String(item.status_live_tpsl || "MENUNGGU SESI").toUpperCase();

  const isValid = sinyalUpper === "VALID BPJS" || sinyalUpper === "MORNING FLOW";
  const isWatch = sinyalUpper === "WATCHLIST" || sinyalUpper === "WATCHLIST PAGI" || sinyalUpper === "RADAR PRE-OPEN";
  const isAvoid = sinyalUpper === "AVOID" || sinyalUpper === "BATAL ORDERBOOK" || sinyalUpper === "FILTER OB DITAHAN" || sinyalUpper === "LEWATI GAP" || sinyalUpper === "GAP MELEBIHI AREA";
  const isHitTp = statusLiveUpper === "HIT TP" || statusLiveUpper === "CAPAI TARGET";
  const isHitSl = statusLiveUpper === "HIT SL" || statusLiveUpper === "BATAS RISIKO";

  const ev = evaluasiKelayakanBPJS(item);
  const obInfo = typeof getOrderBookBadgeInfo === "function" ? getOrderBookBadgeInfo(item) : { badgeText: "" };
  const rowKey = `${isPriority ? "rec" : "main"}_${item.ticker}`;
  const chartKey = `bpjs_${rowKey}_${idx}`;
  const isOpenDetail = expandedCards.has(rowKey);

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
    : "text-slate-400";
  const arrowIcon = isHitSl || isDown ? "▼" : isHitTp || isUp ? "▲" : "";

  const pillClass = isHitTp
    ? "watchlist-pill bg-emerald-950/70 text-[#10B981] border border-emerald-500/45"
    : isHitSl || isAvoid
    ? "watchlist-pill watchlist-pill-risk"
    : isWatch
    ? "watchlist-pill watchlist-pill-warn"
    : "watchlist-pill bg-[#1F1D18] text-[#D4AF6A] border border-[#3E3524]";

  const pillLabel = isHitTp
    ? "✓ CAPAI TARGET"
    : isHitSl
    ? "✕ BATAS RISIKO"
    : isPriority
    ? `⚡ ${ev.skor}pt`
    : isValid
    ? `⚡ FLOW • ${ev.skor}`
    : isWatch
    ? `RADAR • ${ev.skor}`
    : `${escapeHtmlTextSafe(mapLabelSinyalMorningFlow(item.sinyal))}`;

  const logoHtml = typeof renderLogoEmiten === "function"
    ? renderLogoEmiten(item.ticker, "md")
    : `<div class="emiten-logo-wrap"><span class="emiten-logo-fallback text-[#D4AF6A]">${escapeHtmlAttr(item.ticker)}</span></div>`;

  const namaEmiten = typeof getNamaEmiten === "function"
    ? getNamaEmiten(item.ticker, item.nama_perusahaan)
    : (item.nama_perusahaan || item.status_bandar || "Emiten BEI");

  const series = item.riwayat_harga || null;
  const intradaySeries = item.intraday_series || null;
  const chartTone = isHitSl || isAvoid || displayPct < 0 ? "rose" : isWatch && !isHitTp ? "amber" : "gold";

  const sparklinePayload = {
    ticker: item.ticker,
    strategyType: "BPJS",
    sinyal: item.sinyal,
    badge: isHitTp ? "CAPAI TARGET" : isHitSl ? "BATAS RISIKO" : (isValid ? "MORNING FLOW" : mapLabelSinyalMorningFlow(item.sinyal)),
    subtitle: `${item.status_bandar || "Aliran Dana"} • Dom Top 3: ${item.dominasi_top3}%`,
    close: item.harga_close,
    live: livePx,
    open: openPx,
    pct: displayPct,
    entry: item.max_beli_pagi,
    tp: item.target_tp,
    sl: item.cut_loss,
    skor_broksum: item.skor_broksum,
    skor_orderbook: item.skor_orderbook,
    skor_final: item.skor_final,
    orderbook_metrics: item.orderbook_metrics,
    reason: item.alasan || "-",
    series,
    intradaySeries
  };

  const sparklineHtml = typeof buatWatchlistSparklineSVG === "function"
    ? buatWatchlistSparklineSVG(chartKey, {
        ticker: item.ticker,
        price: livePx,
        pct: displayPct,
        tone: chartTone,
        series,
        intradaySeries,
        signalPayload: sparklinePayload
      })
    : (typeof buatChartSinyalSVG === "function"
        ? buatChartSinyalSVG(chartKey, {
            ticker: item.ticker,
            price: livePx,
            pct: displayPct,
            tone: chartTone,
            compact: true,
            series,
            intradaySeries,
            signalPayload: sparklinePayload
          })
        : "");

  const tanggalCall = item.tanggal_call || appState.tanggal_bursa || "-";
  const jamUpdateWIB = formatWaktuWIB(appState.updated_at);
  const wrText = ev.wrStat.hasHistory ? `Hit Rate ${ev.wrStat.winrate}% (${ev.wrStat.tp}/${ev.wrStat.total})` : `Skor ${ev.skor}/100`;

  let gapBadgeClass = "bg-elevated text-slate-300 border-stroke";
  let gapBadgeText = "MENUNGGU 09:00";
  let gapDescText = "Otomatis terisi saat pembukaan bursa 09:00 WIB.";

  if (isHitTp || isHitSl || openPx > 0 || livePx !== closePrev) {
    const gapPctVal = Number(item.selisih_gap_persen || 0);
    const gapPctStr = `${gapPctVal >= 0 ? "+" : ""}${gapPctVal}%`;
    const displayStatusLive = mapLabelStatusLiveMorningFlow(statusLiveUpper);

    if (isHitTp) {
      gapBadgeClass = "bg-emerald-950/70 text-[#10B981] border-emerald-500/45";
      gapBadgeText = "CAPAI TARGET ✓";
      gapDescText = openPx > 0
        ? `Resistance Terdekat Tercapai • Open 09:00: ${formatIdr(openPx)} (Gap ${gapPctStr}) • Live: ${formatIdr(livePx)}`
        : `Resistance Terdekat Tercapai • Harga Terakhir: ${formatIdr(livePx)} (${formatPersenDinamis(displayPct)})`;
    } else if (isHitSl) {
      gapBadgeClass = "bg-rose-500/15 text-rose-400 border-rose-500/40";
      gapBadgeText = "BATAS RISIKO ✕";
      gapDescText = openPx > 0
        ? `Batas Risiko Tersentuh • Open 09:00: ${formatIdr(openPx)} (Gap ${gapPctStr}) • Live: ${formatIdr(livePx)}`
        : `Batas Risiko Tersentuh • Harga Terakhir: ${formatIdr(livePx)} (${formatPersenDinamis(displayPct)})`;
    } else if (item.status_gap === "LAYAK BELI" || item.status_gap === "DALAM AREA PANTAU" || openPx === 0) {
      gapBadgeClass = "bg-[#1F1D18] text-[#D4AF6A] border-[#3E3524]";
      gapBadgeText = openPx > 0 ? "DALAM AREA PANTAU" : "LIVE TRACKING";
      gapDescText = openPx > 0
        ? `Open 09:00: ${formatIdr(openPx)} (Gap ${gapPctStr}) • Live: ${formatIdr(livePx)} (${displayStatusLive})`
        : `Harga Live: ${formatIdr(livePx)} (${formatPersenDinamis(displayPct)}) • ${displayStatusLive}`;
    } else {
      gapBadgeClass = "bg-rose-500/15 text-rose-400 border-rose-500/40";
      gapBadgeText = "GAP MELEBIHI AREA";
      gapDescText = `Open 09:00: ${formatIdr(openPx)} (Gap ${gapPctStr}) melampaui Area Pantau ${formatIdr(item.max_beli_pagi)}.`;
    }
  }

  const buyersHtml = (item.top_buyers || []).map(b => `
    <div class="flex justify-between items-center text-[11px] py-1.5 border-b border-stroke/60 last:border-0">
      <span class="font-mono font-bold text-[#D4AF6A]">${escapeHtmlTextSafe(b.kode)} <span class="text-slate-400 font-normal">@${b.buy_avg} (${b.avg_order_juta || 0}jt)</span></span>
      <span class="font-mono text-slate-200">+${b.net_miliar}M</span>
    </div>`).join("") || `<p class="text-[11px] text-slate-500 py-2">-</p>`;

  const sellersHtml = (item.top_sellers || []).map(s => `
    <div class="flex justify-between items-center text-[11px] py-1.5 border-b border-stroke/60 last:border-0">
      <span class="font-mono font-bold text-rose-400">${escapeHtmlTextSafe(s.kode)}</span>
      <span class="font-mono text-slate-300">${s.net_miliar}M</span>
    </div>`).join("") || `<p class="text-[11px] text-slate-500 py-2">-</p>`;

  const rowBorderAccent = isHitTp
    ? "border-l-2 border-l-[#10B981]"
    : isHitSl
    ? "border-l-2 border-l-rose-500"
    : isPriority
    ? "border-l-2 border-l-[#D4AF6A]"
    : "";

  return `
    <div class="watchlist-row ${rowBorderAccent}">
      <div onclick="toggleDetailEmiten('${escapeHtmlAttr(rowKey)}')" class="watchlist-row-main">
        <div class="flex items-center gap-3 min-w-0">
          ${logoHtml}
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-sm sm:text-base font-extrabold font-mono text-white tracking-tight">${escapeHtmlAttr(item.ticker)}</span>
              <span class="${pillClass}">${pillLabel}</span>
            </div>
            <p class="text-[11px] text-slate-400 truncate mt-0.5">${escapeHtmlAttr(namaEmiten)}</p>
          </div>
        </div>

        <div onclick="event.stopPropagation()" class="flex items-center justify-center">
          ${sparklineHtml}
        </div>

        <div class="text-right font-mono min-w-0">
          <div class="text-sm sm:text-base font-extrabold text-white leading-tight">
            ${formatAngkaLokal(livePx)}
          </div>
          <div class="text-[11px] font-bold ${priceTrendColor} flex items-center justify-end gap-1 mt-0.5 whitespace-nowrap">
            ${arrowIcon ? `<span class="text-[9px]">${arrowIcon}</span>` : ""}
            <span>${Math.abs(diffNominal).toLocaleString("id-ID")} (${formatPersenDinamis(displayPct)})</span>
          </div>
        </div>
      </div>

      <div class="px-4 sm:px-5 pb-2.5 flex items-center justify-between gap-2 flex-wrap text-[10px] sm:text-[11px] font-mono text-slate-400">
        <div class="flex items-center gap-2 sm:gap-3 flex-wrap">
          <span>Pantau <strong class="text-white">${formatAngkaLokal(item.max_beli_pagi)}</strong></span>
          <span class="text-slate-600">•</span>
          <span>Res <strong class="text-[#10B981]">${formatAngkaLokal(item.target_tp)}</strong></span>
          <span class="text-slate-600">•</span>
          <span>Risiko <strong class="text-rose-400">${formatAngkaLokal(item.cut_loss)}</strong></span>
          <span class="hidden sm:inline text-slate-600">•</span>
          <span class="hidden sm:inline">Dom <strong class="text-slate-200">${item.dominasi_top3}%</strong></span>
        </div>
        <div class="flex items-center gap-2.5">
          <button type="button" onclick="bukaModalChartByKey('${escapeHtmlAttr(chartKey)}')" class="text-[#D4AF6A] font-bold hover:underline">Peta Level ⤢</button>
          <button type="button" onclick="toggleDetailEmiten('${escapeHtmlAttr(rowKey)}')" class="text-slate-300 hover:text-white font-semibold">
            ${isOpenDetail ? "Tutup ▲" : "Detail ▼"}
          </button>
        </div>
      </div>

      <div class="${isOpenDetail ? "px-4 sm:px-5 pb-4 pt-2 border-t border-stroke/70 bg-canvas/55 space-y-3 animate-card" : "hidden"}">
        <div class="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-slate-200">${wrText}</span>
            <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-slate-300">Dom Top 3: ${item.dominasi_top3}%</span>
            <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-slate-300">Avg Bandar: ${item.buy_avg_bandar}</span>
            ${obInfo.badgeText ? `<span class="px-2 py-0.5 rounded-full bg-[#1F1D18] border border-[#3E3524] text-[#D4AF6A]">${escapeHtmlAttr(obInfo.badgeText)}</span>` : ""}
          </div>
          <span class="text-[10px] text-slate-400">Terdeteksi: ${escapeHtmlTextSafe(tanggalCall)} • ${escapeHtmlTextSafe(jamUpdateWIB)}</span>
        </div>

        <div class="bg-surface border border-stroke rounded-xl px-3.5 py-2.5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-[11px] font-semibold text-slate-200">Open 09:00 WIB:</span>
              <strong class="text-xs font-mono ${openPx > 0 ? "text-white" : "text-slate-400"}">${openPx > 0 ? formatIdr(openPx) : "-"}</strong>
            </div>
            <span class="text-[10px] font-mono px-2.5 py-0.5 rounded-full border font-bold shrink-0 ${gapBadgeClass}">
              ${gapBadgeText}
            </span>
          </div>
          <p class="text-[11px] font-mono ${isHitTp ? "text-[#10B981]" : isHitSl ? "text-rose-400" : openPx > 0 ? (item.status_gap === "LAYAK BELI" || item.status_gap === "DALAM AREA PANTAU" ? "text-[#D4AF6A]" : "text-rose-400") : "text-slate-400"} mt-1">
            ${gapDescText}
          </p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-surface p-3.5 rounded-xl border border-stroke">
          <div>
            <span class="text-[10px] font-bold uppercase tracking-wider text-[#D4AF6A] block mb-1.5">Top 5 Net Buyer</span>
            ${buyersHtml}
          </div>
          <div>
            <span class="text-[10px] font-bold uppercase tracking-wider text-rose-400 block mb-1.5">Top 5 Net Seller</span>
            ${sellersHtml}
          </div>
        </div>

        <div class="bg-surface border border-stroke px-3.5 py-3 rounded-xl">
          <span class="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold block mb-0.5">Catatan Aliran Dana & Teknikal</span>
          <p class="text-xs text-slate-200 leading-relaxed">${escapeHtmlTextSafe(item.alasan)}</p>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <button type="button" onclick="salinPlanEmiten('${escapeHtmlAttr(item.ticker)}')" class="bg-[#D4AF6A] hover:bg-[#E2C285] text-[#12151A] font-extrabold px-4 py-1.5 rounded-full transition active:scale-95">
            Salin Data ${escapeHtmlTextSafe(item.ticker)}
          </button>
          <div class="flex items-center gap-3 font-mono text-[11px]">
            <button type="button" onclick="bukaModalChartByKey('${escapeHtmlAttr(chartKey)}')" class="text-[#D4AF6A] font-bold hover:underline">Peta Level ⤢</button>
            <a href="https://www.tradingview.com/chart/?symbol=IDX:${encodeURIComponent(item.ticker)}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">TradingView ↗</a>
          </div>
        </div>
      </div>
    </div>`;
}

function renderRekomendasiBPJS(listByPrice, animClass = "") {
  const box = document.getElementById("box-rekomendasi-bpjs");
  if (!box) return;

  const isHalted = Boolean(appState.shock_halt || newsState.shock_halt);
  const riskScore = Number(newsState.risk_score || 3);

  if (isHalted || riskScore >= 7) {
    box.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-4 sm:p-5 space-y-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-extrabold text-white uppercase tracking-wider">Prioritas Radar Morning Flow</span>
          <span class="px-2.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/40 text-[10px] font-mono font-bold text-rose-400">STANDBY • RISK ${riskScore}/10</span>
        </div>
        <p class="text-xs text-slate-400">Prioritas radar dikosongkan sementara karena risiko makro level ${riskScore}/10.</p>
      </div>`;
    return;
  }

  const candidates = listByPrice
    .map(item => ({
      item: typeof getMergedLiveSignal === "function" ? getMergedLiveSignal(item, "BPJS") : item,
      eval: evaluasiKelayakanBPJS(item)
    }))
    .filter(x => x.eval.layak)
    .sort((a, b) => b.eval.skor - a.eval.skor || (b.item.dominasi_top3 || 0) - (a.item.dominasi_top3 || 0))
    .slice(0, 2);

  if (candidates.length === 0) {
    box.innerHTML = "";
    return;
  }

  box.innerHTML = `
    <div class="flex items-end justify-between px-1">
      <div>
        <h2 class="text-base sm:text-lg font-extrabold text-white tracking-tight">Prioritas Radar Morning Flow</h2>
        <p class="text-xs text-slate-400">Akumulasi Aliran Dana Terkuat (Skor ≥ 75/100 • Data Screener)</p>
      </div>
      <span class="px-2.5 py-1 rounded-full bg-[#1F1D18] border border-[#3E3524] text-[10px] font-mono font-bold text-[#D4AF6A]">
        ${candidates.length} EMITEN
      </span>
    </div>
    <div class="watchlist-container border border-[#3E3524] rounded-2xl overflow-hidden${animClass}">
      ${candidates.map(({ item }, idx) => buatBarisWatchlistBPJS(item, idx, true)).join("")}
    </div>`;
}

function renderKartu(silentUpdate = false) {
  const container = document.getElementById("container-sinyal");
  if (!container) return;

  const isHalted = Boolean(appState.shock_halt || newsState.shock_halt);
  const animClass = !silentUpdate && !renderedOnceFlags.bpjs ? " animate-card" : "";

  const listByPrice = (appState.daftar_sinyal || []).filter(item => {
    const harga = Number(item.harga_close || 0);
    return maxHargaFilter === 0 || (harga > 0 && harga <= maxHargaFilter);
  });

  renderRekomendasiBPJS(listByPrice, animClass);

  if (isHalted) {
    setElText("count-reguler-bpjs", "0 emiten (HALT)");
    container.innerHTML = `
      <div class="bg-surface border border-rose-500/40 rounded-2xl p-8 text-center space-y-3">
        <span class="inline-block px-3 py-1 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 text-xs font-mono font-bold">
          RADAR PAGI DINONAKTIFKAN SEMENTARA
        </span>
        <h3 class="text-base font-bold text-white">${escapeHtmlTextSafe(newsState.headline_utama || appState.shock_headline || "Terdeteksi Guncangan Ekonomi / Pasar")}</h3>
        <p class="text-xs text-slate-300 max-w-lg mx-auto leading-relaxed">
          ${escapeHtmlTextSafe(newsState.ringkasan_makro || appState.shock_reason || "Sistem proteksi makro menahan pemindaian Morning Flow.")}
        </p>
        <div class="pt-2">
          <button type="button" onclick="gantiMenu('berita')" class="bg-elevated hover:bg-stroke border border-stroke text-white text-xs font-semibold px-4 py-2 rounded-full transition">
            Lihat Berita & Makro →
          </button>
        </div>
      </div>`;
    return;
  }

  const filterStatus = document.getElementById("filter-status")?.value || "ALL";
  const list = listByPrice.filter(item => {
    if (filterStatus === "ALL") return true;
    const u = String(item.sinyal || "").toUpperCase();
    if (filterStatus === "VALID BPJS" || filterStatus === "MORNING FLOW") {
      return u === "VALID BPJS" || u === "MORNING FLOW";
    }
    if (filterStatus === "WATCHLIST" || filterStatus === "RADAR PRE-OPEN") {
      return u === "WATCHLIST" || u === "WATCHLIST PAGI" || u === "RADAR PRE-OPEN";
    }
    if (filterStatus === "AVOID") {
      return u === "AVOID" || u === "BATAL ORDERBOOK" || u === "FILTER OB DITAHAN" || u === "LEWATI GAP" || u === "GAP MELEBIHI AREA";
    }
    return u === filterStatus;
  });

  setElText("count-reguler-bpjs", `${list.length} emiten`);

  if (list.length === 0) {
    container.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-10 text-center space-y-2">
        <p class="text-sm font-bold text-slate-200">
          ${maxHargaFilter > 0 ? `Tidak Ada Emiten dengan Harga ≤ ${formatIdr(maxHargaFilter)}` : "Menunggu Pembaruan Otomatis 08:00 WIB"}
        </p>
        <p class="text-xs text-slate-400">
          ${maxHargaFilter > 0 ? "Naikkan batas filter harga atau pilih Semua." : "Data screener diperbarui otomatis sebelum pembukaan pasar."}
        </p>
      </div>`;
    return;
  }

  renderedOnceFlags.bpjs = true;

  container.innerHTML = `
    <div class="watchlist-container${animClass}">
      ${list.map((rawItem, idx) => buatBarisWatchlistBPJS(rawItem, idx, false)).join("")}
    </div>`;
}

function renderFunnel() {
  setElText("ai-funnel-reason", appState.alasan_seleksi_ai || "Belum ada ringkasan kurasi.");
  const tbody = document.getElementById("tabel-funnel");
  if (!tbody) return;

  const list = appState.funnel_tahap1 || [];
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-500">Belum ada data penyaringan pasar.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(s => {
    const logoMini = typeof renderLogoEmiten === "function"
      ? renderLogoEmiten(s.ticker, "sm")
      : "";
    const namaMini = typeof getNamaEmiten === "function"
      ? getNamaEmiten(s.ticker, s.nama_perusahaan)
      : "";

    return `
      <tr class="${s.dipilih_ai ? "bg-[#1F1D18]/70" : ""}">
        <td class="py-2.5 px-4">
          <div class="flex items-center gap-2.5">
            ${logoMini}
            <div class="min-w-0">
              <span class="font-bold text-white block">${escapeHtmlAttr(s.ticker)}</span>
              ${namaMini ? `<span class="font-sans text-[10px] text-slate-400 block truncate max-w-[160px]">${escapeHtmlAttr(namaMini)}</span>` : ""}
            </div>
          </div>
        </td>
        <td class="py-2.5 px-4 text-slate-300">${s.harga_close || "-"}</td>
        <td class="py-2.5 px-4 ${s.persen_naik >= 0 ? "text-[#10B981]" : "text-rose-400"}">${s.persen_naik >= 0 ? "+" : ""}${s.persen_naik}%</td>
        <td class="py-2.5 px-4 text-slate-300">${s.nilai_transaksi_miliar}M</td>
        <td class="py-2.5 px-4">
          ${s.dipilih_ai
            ? '<span class="px-2.5 py-0.5 rounded-full bg-[#1F1D18] text-[#D4AF6A] border border-[#3E3524] text-[10px] font-bold">TERPILIH</span>'
            : '<span class="text-slate-500 text-[10px]">Cadangan</span>'}
        </td>
      </tr>`;
  }).join("");
}
