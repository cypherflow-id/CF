/* ============================================================================
   CypherFlow — STAR GROUP | Modul Screener Morning Flow 09:00 (bpjs.js)
   - 100% Pure CypherFlow (Namespace cf/bpjs_signals, Confidence >= 80)
   - Self-Contained Helpers + Sinkronisasi Real-Time clientLiveCache
   - Sinkronisasi Skema Engine (score_sinyal / confidence / status_ready / HAKA)
   - Evaluasi Aliran Dana, Prioritas Radar Morning Flow, Watchlist Screener,
     Funnel Penyaringan Pasar, & Salin Parameter Teknis (OJK-Safe)
   ============================================================================ */

(function () {
  window.__cfExpandedCards = window.__cfExpandedCards || new Set();
  window.__cfRenderedFlags = window.__cfRenderedFlags || { bpjs: false, scalp: false, inv: false };

  function escHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtIdr(val) {
    const n = Math.round(Number(val) || 0);
    return n > 0 ? "Rp " + n.toLocaleString("id-ID") : "Rp 0";
  }

  function fmtNum(val) {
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

  function getWinrateEmitenSafe(ticker) {
    const clean = String(ticker || "").trim().toUpperCase();
    const items = (typeof historyState !== "undefined" && Array.isArray(historyState.items))
      ? historyState.items
      : [];
    const matches = items.filter((h) => String(h.ticker || "").toUpperCase() === clean);
    if (matches.length === 0) {
      return { hasHistory: false, winrate: 0, tp: 0, total: 0 };
    }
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

  function normalizeMorningItem(rawInput) {
    if (!rawInput || typeof rawInput !== "object") return rawInput;
    const raw = typeof window.mergeItemWithClientLiveCache === "function"
      ? window.mergeItemWithClientLiveCache(rawInput)
      : rawInput;

    const ticker = String(raw.ticker || raw.kode || raw.symbol || raw.emiten || "")
      .replace(/\.JK$/i, "")
      .trim()
      .toUpperCase();

    const cacheMap = typeof clientLiveCache !== "undefined" ? clientLiveCache : (window.clientLiveCache || {});
    const cached = ticker ? cacheMap[ticker] : null;
    const cachedLivePx = Number(cached?.harga_live || cached?.price || 0);

    const closePrev = Number(raw.harga_close ?? raw.close ?? raw.prev_close ?? cached?.prev_close ?? 0);
    const rawLivePx = Number(raw.harga_live ?? raw.harga_sekarang ?? raw.harga ?? closePrev ?? 0);
    const livePx = cachedLivePx > 1 ? cachedLivePx : rawLivePx;
    const openPx = Number(cached?.harga_open || raw.harga_open || raw.open || 0);
    const entry = Number(raw.max_beli_pagi ?? raw.entry ?? raw.area_beli ?? livePx ?? closePrev ?? 0);
    const tp = Number(raw.target_tp ?? raw.tp ?? raw.tp1 ?? (entry > 0 ? Math.round(entry * 1.035) : 0));
    const sl = Number(raw.cut_loss ?? raw.sl ?? raw.stop_loss ?? (entry > 0 ? Math.round(entry * 0.982) : 0));

    let pct = raw.persen_live != null
      ? Number(raw.persen_live)
      : (raw.persen_naik != null ? Number(raw.persen_naik) : 0);

    if (closePrev > 1 && livePx > 1 && livePx !== closePrev) {
      pct = Number((((livePx - closePrev) / closePrev) * 100).toFixed(2));
    } else if (typeof cached?.persen_live === "number" && cachedLivePx > 1) {
      pct = cached.persen_live;
    }

    // Normalisasi skor dari semua kemungkinan field engine (score_sinyal / confidence / skor / score)
    const rawScore = Number(
      raw.score_sinyal ??
      raw.confidence ??
      raw.confidence_score ??
      raw.skor ??
      raw.score ??
      raw.probabilitas ??
      0
    );
    const normalizedScore =
      rawScore > 0 && rawScore <= 1 ? Math.round(rawScore * 100) : Math.round(rawScore);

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

    const rawSinyal = String(raw.sinyal || raw.signal || raw.status || "").trim().toUpperCase();
    const rawReady = String(raw.status_ready || raw.status || "").trim().toUpperCase();

    let statusLiveTpsl = String(raw.status_live_tpsl || "READY").toUpperCase();
    const highToday = Math.max(livePx, Number(cached?.high_today || 0), Number(raw.high_today || 0));
    const lowCandidates = [livePx, Number(cached?.low_today || 0), Number(raw.low_today || 0)].filter((v) => v > 1);
    const lowToday = lowCandidates.length > 0 ? Math.min(...lowCandidates) : livePx;

    if (statusLiveTpsl !== "HIT TP" && statusLiveTpsl !== "HIT SL" && livePx > 1) {
      if (tp > 1 && (highToday >= tp || livePx >= tp)) {
        statusLiveTpsl = "HIT TP";
      } else if (sl > 1 && ((lowToday > 1 && lowToday <= sl) || livePx <= sl)) {
        statusLiveTpsl = "HIT SL";
      }
    }

    return Object.assign({}, raw, {
      ticker,
      sinyal: rawSinyal || "VALID BPJS",
      status_ready: rawReady,
      status_live_tpsl: statusLiveTpsl,
      score_sinyal: normalizedScore,
      confidence: normalizedScore > 0 ? normalizedScore : 85,
      dominasi_top3: normalizedDom,
      harga_close: closePrev > 0 ? closePrev : livePx,
      harga_live: livePx,
      harga_open: openPx,
      high_today: highToday,
      low_today: lowToday,
      persen_live: pct,
      persen_naik: pct,
      max_beli_pagi: entry,
      entry: entry,
      target_tp: tp,
      cut_loss: sl,
      live_updated_wib: cached?.live_updated_wib || raw.live_updated_wib || ""
    });
  }

  function evaluasiKelayakanBPJS(rawItem) {
    const item = normalizeMorningItem(rawItem);
    const wrStat = getWinrateEmitenSafe(item.ticker);
    const sigUpper = String(item.sinyal || "").toUpperCase();
    const isAvoid =
      sigUpper === "AVOID" ||
      sigUpper === "BATAL ORDERBOOK" ||
      sigUpper === "FILTER OB DITAHAN" ||
      sigUpper === "LEWATI GAP" ||
      sigUpper === "GAP MELEBIHI AREA";

    const storedScore = Number(item.score_sinyal || 0);
    let skor = storedScore;
    if (skor <= 0) {
      const ptsWinrate = wrStat.hasHistory ? (wrStat.winrate / 100) * 35 : 26;
      const dom = Number(item.dominasi_top3 || 0);
      const ptsBandar =
        dom <= 0
          ? 28
          : dom >= 45
          ? Math.min(35, 25 + ((dom - 45) / 25) * 10)
          : Math.max(15, (dom / 45) * 24);
      const selisih = Number(item.selisih_modal_persen ?? 0);
      const ptsModal = selisih <= 0 ? 20 : selisih <= 3 ? 20 - (selisih / 3) * 5 : Math.max(8, 14 - (selisih - 3) * 2);
      const valM = Number(item.nilai_transaksi_miliar || 10);
      const ptsLikuiditas = valM >= 5 ? Math.min(10, 8 + ((valM - 5) / 20) * 2) : 7;
      skor = Math.min(99, Math.round(ptsWinrate + ptsBandar + ptsModal + ptsLikuiditas));
    }

    const statusReady = String(item.status_ready || "").toUpperCase();
    const blockedReadyStates = ["AVOID", "BATAL", "REJECT", "REJECTED", "INVALID", "HOLD", "BLOCKED"];
    const lolosReady = !blockedReadyStates.includes(statusReady) && !isAvoid;
    const layak = !isAvoid && lolosReady && skor >= 80;

    return { skor, layak, wrStat };
  }

  function perbaruiTampilanSinyal(silentUpdate = false) {
    const shockState = typeof window.getMarketShockState === "function"
      ? window.getMarketShockState("MORNING")
      : { blocked: Boolean((typeof appState !== "undefined" && appState.shock_halt) || (typeof newsState !== "undefined" && newsState.shock_halt)) };

    const isHalted = Boolean(shockState.blocked);
    const rawList = (typeof appState !== "undefined" && Array.isArray(appState.daftar_sinyal))
      ? appState.daftar_sinyal.filter(Boolean)
      : [];

    const readyList = isHalted
      ? []
      : rawList.map(normalizeMorningItem).filter((s) => evaluasiKelayakanBPJS(s).layak);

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
        setTextSafe("stat-valid-sub", "CONFIDENCE ≥ 80");
      }
    }

    setTextSafe("stat-dom", `${avgDom}%`);
    setTextSafe("label-eod", (typeof appState !== "undefined" && appState.tanggal_bursa) || "-");

    renderKartu(silentUpdate);
    renderFunnel();
    if (typeof window.syncMarketShockGuardUI === "function") {
      window.syncMarketShockGuardUI();
    }
  }

  function salinPlanEmiten(ticker) {
    const cleanTk = String(ticker || "").trim().toUpperCase();
    const rawItem = ((typeof appState !== "undefined" && appState.daftar_sinyal) || []).find(
      (s) => String(s.ticker || "").toUpperCase() === cleanTk
    );
    if (!rawItem) return;

    const item = normalizeMorningItem(rawItem);
    const tanggalCall = item.tanggal_call || (typeof appState !== "undefined" && appState.tanggal_bursa) || "-";
    const jamCall = fmtWaktuWibSafe(
      item.live_updated_wib || item.updated_at || (typeof appState !== "undefined" ? appState.updated_at : "-")
    );
    const ev = evaluasiKelayakanBPJS(item);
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
      `Emiten: ${item.ticker} (READY • ${displaySinyal} • Confidence ${ev.skor}/100 • ${displayStatusLive})`,
      `Aliran Dana: ${item.status_bandar || "Akumulasi Terukur"} (Dominasi Top 3: ${item.dominasi_top3 || 0}%)`,
      `Close / Harga Live: ${fmtIdr(item.harga_close)} / ${fmtIdr(item.harga_live)} (${fmtPct(item.persen_live)})`,
      openLine,
      `Area Pantau 09:00: ${fmtIdr(item.max_beli_pagi)}`,
      `Resistance Terdekat (+${tpPct}%): ${fmtIdr(item.target_tp)}`,
      `Batas Risiko ATR (${slPct}%): ${fmtIdr(item.cut_loss)}`,
      `Catatan Analitis: ${item.alasan || "-"}`,
      `Disclaimer: CypherFlow adalah alat penyaring data pasar (stock screener) independen, bukan penasihat investasi berizin OJK.`
    ].join("\n");

    salinClipboardSafe(teks);
    notifySafe(`Parameter Morning Flow ${cleanTk} disalin.`, "ok");
  }

  function salinSemuaValid() {
    const shockState = typeof window.getMarketShockState === "function"
      ? window.getMarketShockState("MORNING")
      : { blocked: false };
    if (shockState.blocked) {
      notifySafe("Radar ditahan sementara oleh Market Shock Guard.", "err");
      return;
    }

    const validList = ((typeof appState !== "undefined" && appState.daftar_sinyal) || [])
      .map(normalizeMorningItem)
      .filter((s) => evaluasiKelayakanBPJS(s).layak);

    if (validList.length === 0) {
      notifySafe("Belum ada sinyal Morning Flow READY (Confidence ≥ 80) untuk disalin.", "err");
      return;
    }

    const header = `MORNING FLOW READY (CONFIDENCE ≥ 80) — CypherFlow | STAR GROUP (${appState.tanggal_bursa || "-"})\n\n`;
    const body = validList
      .map((i) => {
        const ev = evaluasiKelayakanBPJS(i);
        return `${i.ticker} [READY • ${ev.skor}/100] | Live: ${i.harga_live} (${fmtPct(i.persen_live)}) | Pantau: ${i.max_beli_pagi} | Res: ${i.target_tp} | Risiko: ${i.cut_loss}`;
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
      : `⚡ READY • ${ev.skor}/100`;

    const namaEmiten = item.nama_perusahaan || item.status_bandar || "Emiten Likuid BEI";
    const tanggalCall = item.tanggal_call || (typeof appState !== "undefined" && appState.tanggal_bursa) || "-";
    const jamUpdateWIB = fmtWaktuWibSafe(
      item.live_updated_wib || item.updated_at || (typeof appState !== "undefined" ? appState.updated_at : "-")
    );
    const wrText = ev.wrStat.hasHistory
      ? `Hit Rate ${ev.wrStat.winrate}% (${ev.wrStat.tp}/${ev.wrStat.total})`
      : `Confidence ${ev.skor}/100`;

    let gapBadgeClass = "bg-[#222732] text-slate-300 border-[#2A303C]";
    let gapBadgeText = "SIAP PEMBUKAAN 09:00";
    let gapDescText = "Terverifikasi READY (Confidence ≥ 80) menjelang sesi pembukaan bursa.";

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

    const buyersHtml = (item.top_buyers || [])
      .map(
        (b) => `
      <div class="flex justify-between items-center text-[11px] py-1.5 border-b border-[#2A303C]/60 last:border-0">
        <span class="font-mono font-bold text-[#D4AF6A]">${escHtml(b.kode)} <span class="text-slate-400 font-normal">@${b.buy_avg || "-"} (${b.avg_order_juta || 0}jt)</span></span>
        <span class="font-mono text-slate-200">+${b.net_miliar || 0}M</span>
      </div>`
      )
      .join("") || `<p class="text-[11px] text-slate-500 py-2">Data broker summary teragregasi.</p>`;

    const sellersHtml = (item.top_sellers || [])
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
      <div class="watchlist-row ${rowBorderAccent}" data-ticker="${escHtml(item.ticker)}">
        <div onclick="toggleDetailEmiten('${escHtml(rowKey)}')" class="watchlist-row-main cursor-pointer">
          <div class="flex items-center gap-3 min-w-0">
            <div class="emiten-logo-wrap">
              <span class="emiten-logo-fallback text-[#D4AF6A]">${escHtml(item.ticker)}</span>
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-sm sm:text-base font-extrabold font-mono text-white tracking-tight">${escHtml(item.ticker)}</span>
                <span class="${pillClass}">${pillLabel}</span>
              </div>
              <p class="text-[11px] text-slate-400 truncate mt-0.5">${escHtml(namaEmiten)}</p>
            </div>
          </div>

          <div class="text-right font-mono min-w-0">
            <div class="text-sm sm:text-base font-extrabold text-white leading-tight">
              ${fmtNum(livePx)}
            </div>
            <div class="text-[11px] font-bold ${priceTrendColor} flex items-center justify-end gap-1 mt-0.5 whitespace-nowrap">
              ${arrowIcon ? `<span class="text-[9px]">${arrowIcon}</span>` : ""}
              <span>${Math.abs(diffNominal).toLocaleString("id-ID")} (${fmtPct(displayPct)})</span>
            </div>
          </div>
        </div>

        <div class="px-4 sm:px-5 pb-2.5 flex items-center justify-between gap-2 flex-wrap text-[10px] sm:text-[11px] font-mono text-slate-400">
          <div class="flex items-center gap-2 sm:gap-3 flex-wrap">
            <span>Pantau <strong class="text-white">${fmtNum(item.max_beli_pagi)}</strong></span>
            <span class="text-slate-600">•</span>
            <span>Res <strong class="text-emerald-400">${fmtNum(item.target_tp)}</strong></span>
            <span class="text-slate-600">•</span>
            <span>Risiko <strong class="text-rose-400">${fmtNum(item.cut_loss)}</strong></span>
            <span class="hidden sm:inline text-slate-600">•</span>
            <span class="hidden sm:inline">Dom <strong class="text-slate-200">${item.dominasi_top3 || 0}%</strong></span>
          </div>
          <div class="flex items-center gap-2.5">
            <button type="button" onclick="bukaModalChart('${escHtml(item.ticker)}', 'BPJS')" class="text-[#D4AF6A] font-bold hover:underline">Peta Level ⤢</button>
            <button type="button" onclick="toggleDetailEmiten('${escHtml(rowKey)}')" class="text-slate-300 hover:text-white font-semibold">
              ${isOpenDetail ? "Tutup ▲" : "Detail ▼"}
            </button>
          </div>
        </div>

        <div class="${isOpenDetail ? "px-4 sm:px-5 pb-4 pt-2 border-t border-[#2A303C] bg-[#12151A]/75 space-y-3 animate-card" : "hidden"}">
          <div class="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-emerald-300 font-bold">READY • ${ev.skor}/100</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-200">${wrText}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">Dom Top 3: ${item.dominasi_top3 || 0}%</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">Avg Bandar: ${item.buy_avg_bandar || item.harga_close}</span>
            </div>
            <span class="text-[10px] text-slate-400">Terdeteksi: ${escHtml(tanggalCall)} • ${escHtml(jamUpdateWIB)}</span>
          </div>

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

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[#1A1E26] p-3.5 rounded-xl border border-[#2A303C]">
            <div>
              <span class="text-[10px] font-bold uppercase tracking-wider text-[#D4AF6A] block mb-1.5">Top 5 Net Buyer</span>
              ${buyersHtml}
            </div>
            <div>
              <span class="text-[10px] font-bold uppercase tracking-wider text-rose-400 block mb-1.5">Top 5 Net Seller</span>
              ${sellersHtml}
            </div>
          </div>

          <div class="bg-[#1A1E26] border border-[#2A303C] px-3.5 py-3 rounded-xl">
            <span class="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold block mb-0.5">Catatan Aliran Dana & Teknikal</span>
            <p class="text-xs text-slate-200 leading-relaxed">${escHtml(item.alasan || "Dominasi pembeli terukur di atas rata-rata likuiditas harian.")}</p>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
            <button type="button" onclick="salinPlanEmiten('${escHtml(item.ticker)}')" class="bg-[#D4AF6A] hover:bg-[#E2C285] text-[#12151A] font-extrabold px-4 py-1.5 rounded-full transition active:scale-95">
              Salin Data ${escHtml(item.ticker)}
            </button>
            <div class="flex items-center gap-3 font-mono text-[11px]">
              <button type="button" onclick="bukaModalChart('${escHtml(item.ticker)}', 'BPJS')" class="text-[#D4AF6A] font-bold hover:underline">Peta Level ⤢</button>
              <a href="https://www.tradingview.com/chart/?symbol=IDX:${encodeURIComponent(item.ticker)}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">TradingView ↗</a>
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderRekomendasiBPJS(listByPrice, animClass = "") {
    const box = document.getElementById("box-rekomendasi-bpjs");
    if (!box) return;

    const shockState = typeof window.getMarketShockState === "function"
      ? window.getMarketShockState("MORNING")
      : { blocked: false };

    if (shockState.blocked) {
      box.innerHTML = "";
      box.classList.add("hidden");
      return;
    }

    const candidates = listByPrice
      .map((item) => ({
        item: normalizeMorningItem(item),
        eval: evaluasiKelayakanBPJS(item)
      }))
      .filter((x) => x.eval.layak)
      .sort((a, b) => b.eval.skor - a.eval.skor || (b.item.dominasi_top3 || 0) - (a.item.dominasi_top3 || 0))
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
          <p class="text-xs text-slate-400">Akumulasi Aliran Dana Terkuat (READY • Confidence ≥ 80/100)</p>
        </div>
        <span class="px-2.5 py-1 rounded-full bg-[#D4AF6A]/15 border border-[#D4AF6A]/35 text-[10px] font-mono font-bold text-[#D4AF6A]">
          ${candidates.length} EMITEN
        </span>
      </div>
      <div class="watchlist-container border border-[#D4AF6A]/40 rounded-2xl overflow-hidden${animClass}">
        ${candidates.map(({ item }, idx) => buatBarisWatchlistBPJS(item, idx, true)).join("")}
      </div>`;
  }

  function renderKartu(silentUpdate = false) {
    const container = document.getElementById("container-sinyal");
    if (!container) return;

    const shockState = typeof window.getMarketShockState === "function"
      ? window.getMarketShockState("MORNING")
      : { blocked: false };

    if (shockState.blocked) {
      setTextSafe("count-reguler-bpjs", "0 emiten (DIBLOKIR)");
      if (typeof window.syncMarketShockGuardUI === "function") {
        window.syncMarketShockGuardUI();
      }
      return;
    }

    const animClass = !silentUpdate && !window.__cfRenderedFlags.bpjs ? " animate-card" : "";
    const maxPx = typeof maxHargaFilter !== "undefined" ? Number(maxHargaFilter || 0) : 0;
    const minValM = Number(document.getElementById("filter-bpjs-min-val")?.value || 0);

    const listByPrice = ((typeof appState !== "undefined" && appState.daftar_sinyal) || [])
      .map(normalizeMorningItem)
      .filter((item) => {
        const harga = Number(item.harga_live || item.harga_close || 0);
        const valM = Number(item.nilai_transaksi_miliar || 0);
        if (maxPx > 0 && harga > maxPx) return false;
        if (minValM > 0 && valM < minValM) return false;
        return evaluasiKelayakanBPJS(item).layak;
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
            ${maxPx > 0 || minValM > 0 ? "Tidak Ada Emiten READY Memenuhi Filter Saat Ini" : "Belum Ada Sinyal Morning Flow READY (Confidence ≥ 80)"}
          </p>
          <p class="text-xs text-slate-400">
            Hanya menampilkan saham berstatus READY dengan skor kuantitatif ≥ 80/100 pada sesi pembukaan bursa.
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
    const reason = (typeof appState !== "undefined" && (appState.alasan_seleksi || appState.alasan_seleksi_ai)) ||
      "Penyaringan kuantitatif bertahap: 15 saham likuid harian disaring berdasarkan dominasi pembeli HAKA, posisi di atas VWAP, dan confidence score ≥ 80/100.";
    setTextSafe("ai-funnel-reason", reason);

    const tbody = document.getElementById("tabel-funnel");
    if (!tbody) return;

    const list = (typeof appState !== "undefined" && (appState.kandidat_20 || appState.funnel_tahap1)) || [];
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400">Belum ada data penyaringan pasar.</td></tr>`;
      return;
    }

    tbody.innerHTML = list.slice(0, 15).map((rawS) => {
      const s = normalizeMorningItem(rawS);
      const pct = Number(s.persen_naik || s.persen_live || 0);
      const selected = Boolean(s.dipilih_ai) || String(s.status_ready || s.status || "").toUpperCase() === "READY";
      return `
        <tr class="${selected ? "bg-[#D4AF6A]/10" : "hover:bg-[#222732]/60"}">
          <td class="py-2.5 px-4 font-bold text-white">${escHtml(s.ticker || "-")}</td>
          <td class="py-2.5 px-4 text-slate-300">${fmtNum(s.harga_live || s.harga_close)}</td>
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
