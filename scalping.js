/* ============================================================================
   CypherFlow — STAR GROUP | Modul Intraday Momentum (scalping.js)
   - 100% Pure CypherFlow (Namespace cf/scalping_signals, Confidence >= 80)
   - Self-Contained Helpers (Bebas ketergantungan script lama call you)
   - Tape Scanner: Likuiditas Tinggi, Frekuensi Agresif, VWAP &
     Bid-Offer Imbalance — Mode Screener Objektif (OJK-Safe)
   ============================================================================ */

(function () {
  const SCALP_LOCK_STORAGE_KEY = "cypherflow_locked_intraday_v2";
  const SCALP_MAX_HOLD_MS = 3 * 24 * 60 * 60 * 1000;
  const SCALP_CLOSED_RETENTION_MS = 12 * 60 * 60 * 1000;
  let memoryLockedScalpMap = {};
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

  function getIdxTickSafe(price) {
    const p = Number(price || 0);
    if (p < 200) return 1;
    if (p < 500) return 2;
    if (p < 2000) return 5;
    if (p < 5000) return 10;
    return 25;
  }

  function roundIdxTickSafe(price, mode = "round") {
    const p = Number(price || 0);
    if (p <= 0) return 0;
    const tick = getIdxTickSafe(p);
    if (mode === "ceil") return Math.ceil(p / tick) * tick;
    if (mode === "floor") return Math.floor(p / tick) * tick;
    return Math.round(p / tick) * tick;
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

  function getPrioritasStatusScalp(statusStr) {
    const up = String(statusStr || "").toUpperCase();
    if (up === "HOT BREAKOUT" || up === "TAPE SURGE") return 3;
    if (up === "SCALP READY" || up === "INTRA READY") return 2;
    return 1;
  }

  function formatLabelStatusIntraday(statusStr) {
    const up = String(statusStr || "").toUpperCase();
    if (up === "HOT BREAKOUT" || up === "TAPE SURGE") return "TAPE SURGE";
    if (up === "SCALP READY" || up === "INTRA READY") return "INTRA READY";
    if (up === "MOMENTUM WATCH" || up === "FLOW WATCH") return "FLOW WATCH";
    return up || "INTRA READY";
  }

  function getMergedLiveScalp(s) {
    if (!s || !s.ticker) return s;
    const tk = String(s.ticker).toUpperCase();
    const basePrice = Number(s.harga_sekarang || s.harga_live || s.harga_close || 0);
    const livePx = basePrice;
    const initPct = Number(s.persen_harian ?? s.persen_live ?? 0);
    const inferredPrevClose =
      Number(s.prev_close || s.harga_close || 0) > 0
        ? Number(s.prev_close || s.harga_close)
        : basePrice > 0 && 1 + initPct / 100 !== 0
        ? Math.round(basePrice / (1 + initPct / 100))
        : basePrice;

    const rawEntry = Number(s.area_beli_max || s.entry || livePx || basePrice);
    const entry = roundIdxTickSafe(rawEntry, "round");
    const tick = getIdxTickSafe(entry);

    let tp1 = roundIdxTickSafe(Number(s.target_tp1 || s.tp || 0), "ceil");
    if (tp1 <= entry) tp1 = roundIdxTickSafe(entry * 1.032, "ceil");

    let sl = roundIdxTickSafe(Number(s.cut_loss || s.sl || 0), "floor");
    if (sl <= 0 || sl >= entry) sl = roundIdxTickSafe(entry * 0.985, "floor");

    const risk = Math.max(tick * 2, entry - sl);
    let tp2 = roundIdxTickSafe(Number(s.target_tp2 || 0), "ceil");
    if (tp2 <= tp1) {
      tp2 = tp1 + Math.max(tick * 2, Math.ceil((risk * 1.0) / tick) * tick);
    }

    const highPx = Math.max(livePx, Number(s.high_today || 0));
    const lowCandidates = [livePx, Number(s.low_today || 0)].filter((v) => v > 0);
    const lowPx = lowCandidates.length > 0 ? Math.min(...lowCandidates) : livePx;

    let statusLiveTpsl = String(s.status_live_tpsl || "READY").toUpperCase();
    if (statusLiveTpsl !== "HIT TP" && statusLiveTpsl !== "HIT SL" && livePx > 0) {
      if (tp1 > 0 && highPx >= tp1) statusLiveTpsl = "HIT TP";
      else if (sl > 0 && lowPx <= sl) statusLiveTpsl = "HIT SL";
    }

    return Object.assign({}, s, {
      ticker: tk,
      prev_close: inferredPrevClose,
      harga_sekarang: livePx,
      harga_live: livePx,
      harga_open: Number(s.harga_open || 0),
      high_today: highPx,
      low_today: lowPx,
      persen_harian: initPct,
      lonjakan_5m: Number(s.lonjakan_5m || 0),
      area_beli_max: entry,
      entry: entry,
      target_tp1: tp1,
      target_tp2: tp2,
      cut_loss: sl,
      status_live_tpsl: statusLiveTpsl
    });
  }

  function evaluasiKelayakanScalp(rawItem) {
    const s = getMergedLiveScalp(rawItem);
    const wrStat = getWinrateEmitenSafe(s.ticker);
    const lonjakan5m = Number(s.lonjakan_5m || 0);
    const persenHarian = Number(s.persen_harian || 0);
    const momentumValid = lonjakan5m >= 0 && persenHarian >= -0.5;

    const storedScore = Number(s.score_sinyal || 0);
    let skor = storedScore;
    if (skor <= 0) {
      let ptsWinrate = wrStat.hasHistory ? (wrStat.winrate / 100) * 35 : 24;
      const relVol = Number(s.lonjakan_volume || 1.8);
      const statusUpper = String(s.status_scalp || "").toUpperCase();
      const statusBonus =
        statusUpper === "HOT BREAKOUT" || statusUpper === "TAPE SURGE"
          ? 14
          : statusUpper === "SCALP READY" || statusUpper === "INTRA READY"
          ? 11
          : 6;
      const volPts =
        relVol >= 2.0
          ? Math.min(20, 14 + ((relVol - 2.0) / 3.0) * 6)
          : Math.max(4, (relVol / 2.0) * 11);
      const ptsMomentum = momentumValid ? statusBonus + volPts : 0;
      const ptsVwap = s.above_vwap !== false ? 20 : 6;
      const valM = Number(s.nilai_transaksi_miliar || 3);
      const ptsLikuiditas =
        valM >= 1.5
          ? Math.min(11, 8 + ((valM - 1.5) / 8.5) * 3)
          : Math.max(2, (valM / 1.5) * 5);
      skor = Math.min(99, Math.round(ptsWinrate + ptsMomentum + ptsVwap + ptsLikuiditas));
    }

    const statusReady = String(s.status_ready || "").toUpperCase();
    const lolosReady = statusReady ? statusReady === "READY" : true;
    const layak = momentumValid && lolosReady && skor >= 80;

    return { skor, layak, wrStat };
  }

  function sinkronisasiSinyalScalpingTerkunci(serverList = []) {
    const now = Date.now();
    const vault = bacaVaultScalping();
    const safeServerList = Array.isArray(serverList) ? serverList : [];

    safeServerList.forEach((rawItem) => {
      const ticker = String(rawItem?.ticker || "").trim().toUpperCase();
      if (!ticker) return;

      const existing = vault[ticker];
      const allowResetClosed = existing?.closed_at_ms && now - existing.closed_at_ms > 2 * 60 * 60 * 1000;
      const basePrev = allowResetClosed ? null : existing;

      const bestStatus = basePrev
        ? getPrioritasStatusScalp(rawItem.status_scalp) >= getPrioritasStatusScalp(basePrev.status_scalp)
          ? rawItem.status_scalp
          : basePrev.status_scalp
        : rawItem.status_scalp || "INTRA READY";

      vault[ticker] = Object.assign({}, basePrev || {}, rawItem, {
        ticker,
        status_scalp: bestStatus,
        area_beli_max: basePrev?.area_beli_max || rawItem.area_beli_max,
        target_tp1: basePrev?.target_tp1 || rawItem.target_tp1,
        target_tp2: basePrev?.target_tp2 || rawItem.target_tp2,
        cut_loss: basePrev?.cut_loss || rawItem.cut_loss,
        tanggal_call: basePrev?.tanggal_call || rawItem.tanggal_call || (typeof scalpState !== "undefined" && scalpState.tanggal) || "-",
        jam_call: basePrev?.jam_call || rawItem.jam_call || (typeof scalpState !== "undefined" && scalpState.updated_wib) || "-",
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

      if (!evaluasiKelayakanScalp(merged).layak) {
        return;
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
    const listRaw = (typeof scalpState !== "undefined" && Array.isArray(scalpState.daftar_scalping))
      ? scalpState.daftar_scalping
      : [];
    return sinkronisasiSinyalScalpingTerkunci(listRaw);
  }

  function toggleDetailScalp(rowKey) {
    if (!rowKey) return;
    if (window.__cfExpandedCards.has(rowKey)) {
      window.__cfExpandedCards.delete(rowKey);
    } else {
      window.__cfExpandedCards.add(rowKey);
    }
    renderScalping(true);
  }

  function buatBarisWatchlistScalping(s, idx, isPriority = false) {
    const isHot = s.status_scalp === "HOT BREAKOUT" || s.status_scalp === "TAPE SURGE";
    const ev = evaluasiKelayakanScalp(s);
    const isHitTp = s.status_live_tpsl === "HIT TP";
    const isHitSl = s.status_live_tpsl === "HIT SL";

    const rowKey = `scalp_${isPriority ? "rec" : "main"}_${s.ticker}_${idx}`;
    const isOpenDetail = window.__cfExpandedCards.has(rowKey);

    const harga = Number(s.harga_sekarang || 1);
    const prevClose = Number(s.prev_close || harga);
    const livePct = Number(s.persen_harian || 0);
    const diffNominal = prevClose > 0 && harga > 0 ? Math.round(harga - prevClose) : 0;
    const m5Pct = Number(s.lonjakan_5m || 0);
    const m5Label = `${m5Pct >= 0 ? "+" : ""}${m5Pct.toFixed(2)}%`;

    const isUp = livePct > 0;
    const isDown = livePct < 0;
    const priceTrendColor = isHitSl || isDown
      ? "text-rose-400"
      : isUp || isHitTp
      ? "text-[#10B981]"
      : "text-slate-300";
    const arrowIcon = isHitSl || isDown ? "▼" : isUp || isHitTp ? "▲" : "";

    const pillClass = isHitTp
      ? "watchlist-pill bg-emerald-500/15 text-emerald-300 border border-emerald-400/40"
      : isHitSl
      ? "watchlist-pill watchlist-pill-risk"
      : "watchlist-pill";

    const pillLabel = isHitTp
      ? "✓ UJI RESISTANCE"
      : isHitSl
      ? "✕ BATAS RISIKO"
      : isHot
      ? `⚡ SURGE • ${ev.skor}/100`
      : `⚡ READY • ${ev.skor}/100`;

    const namaEmiten = s.nama_perusahaan || `RelVol ${s.lonjakan_volume || 1.8}x • VWAP ${s.vwap || harga}`;
    const callDate = (typeof scalpState !== "undefined" && scalpState.tanggal && scalpState.tanggal !== "-")
      ? scalpState.tanggal
      : "-";
    const callTime = (typeof scalpState !== "undefined" && scalpState.updated_wib && scalpState.updated_wib !== "-")
      ? scalpState.updated_wib
      : "-";
    const itemCallDate = s.tanggal_call || callDate;
    const itemCallTime = s.jam_call || callTime;
    const wrLabel = ev.wrStat.hasHistory
      ? `Akurasi Hist. ${ev.wrStat.winrate}% (${ev.wrStat.tp}/${ev.wrStat.total})`
      : `Confidence ${ev.skor}/100`;

    return `
      <div class="watchlist-row" data-ticker="${escHtml(s.ticker)}">
        <div onclick="toggleDetailScalp('${escHtml(rowKey)}')" class="watchlist-row-main cursor-pointer">
          <div class="flex items-center gap-3 min-w-0">
            <div class="emiten-logo-wrap">
              <span class="emiten-logo-fallback text-[#D4AF6A]">${escHtml(s.ticker)}</span>
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-sm sm:text-base font-extrabold font-mono text-white tracking-tight">${escHtml(s.ticker)}</span>
                <span class="${pillClass}">${pillLabel}</span>
              </div>
              <p class="text-[11px] text-slate-400 truncate mt-0.5">${escHtml(namaEmiten)}</p>
            </div>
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
            <span>Area Pantau <strong class="text-white">${fmtNum(s.area_beli_max)}</strong></span>
            <span class="text-slate-600">•</span>
            <span>Resistance <strong class="text-[#D4AF6A]">${fmtNum(s.target_tp1)}</strong></span>
            <span class="text-slate-600">•</span>
            <span>Batas Risiko <strong class="text-rose-400">${fmtNum(s.cut_loss)}</strong></span>
            <span class="hidden sm:inline text-slate-600">•</span>
            <span class="hidden sm:inline">5m <strong class="${m5Pct >= 0 ? "text-emerald-400" : "text-rose-400"}">${m5Label}</strong> • RelVol <strong class="text-slate-200">${s.lonjakan_volume || 1.8}x</strong></span>
          </div>
          <div class="flex items-center gap-2.5">
            <button type="button" onclick="bukaModalChart('${escHtml(s.ticker)}', 'SCALPING')" class="text-[#D4AF6A] font-bold hover:underline">Chart ⤢</button>
            <button type="button" onclick="toggleDetailScalp('${escHtml(rowKey)}')" class="text-slate-300 hover:text-white font-semibold">
              ${isOpenDetail ? "Tutup ▲" : "Detail ▼"}
            </button>
          </div>
        </div>

        <div class="${isOpenDetail ? "px-4 sm:px-5 pb-4 pt-2 border-t border-[#2A303C] bg-[#12151A]/75 space-y-3 animate-card" : "hidden"}">
          <div class="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-emerald-300 font-bold">READY • ${ev.skor}/100</span>
              <span class="px-2 py-0.5 rounded-full bg-[#242016] border border-[#D4AF6A]/40 text-[#D4AF6A]">🔒 ${escHtml(itemCallDate)}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-200">${wrLabel}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">RelVol ${s.lonjakan_volume || 1.8}x</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">VWAP ${fmtNum(s.vwap || harga)}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#242016] border border-[#D4AF6A]/40 text-[#D4AF6A]">Res. 2: ${fmtIdr(s.target_tp2)}</span>
            </div>
            <span class="text-[10px] text-slate-400">Terdeteksi: ${escHtml(itemCallDate)} • ${escHtml(itemCallTime)}</span>
          </div>

          <div class="bg-[#1A1E26] border border-[#2A303C] px-3.5 py-3 rounded-xl">
            <span class="text-[10px] font-mono uppercase tracking-wider text-[#D4AF6A] font-bold block mb-0.5">Catatan Order Flow & Tape Scanner</span>
            <p class="text-xs text-slate-200 leading-relaxed">${escHtml(s.catatan || "Lonjakan frekuensi pembeli agresif di atas VWAP terkonfirmasi.")}</p>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
            <button type="button" onclick="salinSinyalScalping('${escHtml(s.ticker)}')" class="bg-[#D4AF6A] hover:bg-[#E0BF80] text-[#12151A] font-extrabold px-4 py-1.5 rounded-full transition active:scale-95">
              Salin Data ${escHtml(s.ticker)}
            </button>
            <div class="flex items-center gap-3 font-mono text-[11px]">
              <button type="button" onclick="bukaModalChart('${escHtml(s.ticker)}', 'SCALPING')" class="text-[#D4AF6A] font-bold hover:underline">Buka Level Chart ⤢</button>
              <a href="https://www.tradingview.com/chart/?symbol=IDX:${encodeURIComponent(s.ticker)}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">TradingView ↗</a>
              <a href="https://stockbit.com/symbol/${encodeURIComponent(s.ticker)}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">Stockbit ↗</a>
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderRekomendasiScalping(listByPrice, animClass = "") {
    const box = document.getElementById("box-rekomendasi-scalp");
    if (!box) return;

    const shockState = typeof window.getMarketShockState === "function"
      ? window.getMarketShockState("INTRADAY")
      : { blocked: false };

    if (shockState.blocked) {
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
          <h3 class="text-base font-extrabold text-white">Sorotan Utama Intraday Momentum</h3>
          <p class="text-xs text-slate-400">Emiten Lolos Filter READY (Confidence ≥ 80/100 • Di Atas VWAP)</p>
        </div>
        <span class="px-2.5 py-0.5 rounded-full bg-[#D4AF6A]/15 border border-[#D4AF6A]/40 text-[10px] font-mono font-bold text-[#D4AF6A]">
          ${candidates.length} TERFILTER
        </span>
      </div>
      <div class="watchlist-container border border-[#D4AF6A]/40${animClass}">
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

    const shockState = typeof window.getMarketShockState === "function"
      ? window.getMarketShockState("INTRADAY")
      : { blocked: false };

    if (shockState.blocked) {
      setTextSafe("count-reguler-scalp", "0 emiten (DIBLOKIR)");
      if (typeof window.syncMarketShockGuardUI === "function") {
        window.syncMarketShockGuardUI();
      }
      return;
    }

    const animClass = !silentUpdate && !window.__cfRenderedFlags.scalp ? " animate-card" : "";
    const scState = typeof scalpState !== "undefined" ? scalpState : {};
    const isLive = scState.session_code === "SESI_1" || scState.session_code === "SESI_2";
    const listServer = Array.isArray(scState.daftar_scalping) ? scState.daftar_scalping : [];
    const mergedList = sinkronisasiSinyalScalpingTerkunci(listServer);

    if (badgeSession) {
      badgeSession.textContent = scState.session_label || scState.status_sesi || "MENUNGGU SESI BURSA";
      badgeSession.className = isLive
        ? "px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#D4AF6A]/15 text-[#D4AF6A] border border-[#D4AF6A]/40"
        : "px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#222732] text-amber-300 border border-[#2A303C]";
    }

    if (badgePill) {
      badgePill.textContent = mergedList.length > 0 ? `${mergedList.length}` : isLive ? "LIVE" : "STANDBY";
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

    const callDate = scState.tanggal && scState.tanggal !== "-" ? scState.tanggal : "-";
    const callTime = scState.updated_wib && scState.updated_wib !== "-" ? scState.updated_wib : "-";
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
      const harga = Number(s.harga_sekarang || 0);
      const valM = Number(s.nilai_transaksi_miliar || 0);
      const passPrice = maxPx === 0 || (harga > 0 && harga <= maxPx);
      const passVal = minValFilter === 0 || valM >= minValFilter;
      return passPrice && passVal;
    });

    renderRekomendasiScalping(listByPrice, animClass);

    const filterVal = document.getElementById("filter-scalp-status")?.value || "ALL";
    const list = listByPrice.filter((s) => {
      if (filterVal === "ALL") return true;
      const u = String(s.status_scalp || "").toUpperCase();
      if (filterVal === "HOT BREAKOUT" || filterVal === "TAPE SURGE") {
        return u === "HOT BREAKOUT" || u === "TAPE SURGE";
      }
      if (filterVal === "SCALP READY" || filterVal === "INTRA READY") {
        return u === "SCALP READY" || u === "INTRA READY";
      }
      return u === filterVal;
    });

    setTextSafe("count-reguler-scalp", `${list.length} emiten`);

    if (list.length === 0) {
      container.innerHTML = `
        <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-8 text-center space-y-2">
          <p class="text-sm font-bold text-slate-200">
            ${maxPx > 0 || minValFilter > 0 ? "Tidak Ada Emiten READY Memenuhi Filter Mandiri" : "Belum Ada Anomali Likuiditas Intraday READY (Confidence ≥ 80)"}
          </p>
          <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            Tape Scanner hanya menampilkan saham berstatus READY dengan skor kuantitatif ≥ 80/100 di atas VWAP selama sesi BEI (09:00 – 15:50 WIB).
          </p>
        </div>`;
      return;
    }

    window.__cfRenderedFlags.scalp = true;
    container.innerHTML = `
      <div class="watchlist-container${animClass}">
        ${list.map((s, idx) => buatBarisWatchlistScalping(s, idx, false)).join("")}
      </div>`;
  }

  function salinSinyalScalping(ticker) {
    const cleanTicker = String(ticker || "").trim().toUpperCase();
    const s = getDaftarScalpingAktif().find((x) => String(x.ticker || "").toUpperCase() === cleanTicker);
    if (!s) return;

    const ev = evaluasiKelayakanScalp(s);
    const resPct = s.area_beli_max > 0 ? (((s.target_tp1 - s.area_beli_max) / s.area_beli_max) * 100).toFixed(2) : "0.00";
    const riskPct = s.area_beli_max > 0 ? (((s.cut_loss - s.area_beli_max) / s.area_beli_max) * 100).toFixed(2) : "0.00";
    const teks = [
      `INTRADAY MOMENTUM (TAPE SCANNER) — CypherFlow | STAR GROUP`,
      `Waktu Scan: ${s.tanggal_call || (typeof scalpState !== "undefined" && scalpState.tanggal) || "-"} (${s.jam_call || (typeof scalpState !== "undefined" && scalpState.updated_wib) || "-"})`,
      `Emiten: ${s.ticker} [READY • ${formatLabelStatusIntraday(s.status_scalp)} • Confidence ${ev.skor}/100]`,
      `Harga Live: ${fmtIdr(s.harga_sekarang)} (${fmtPct(s.persen_harian)} | 5m: ${s.lonjakan_5m >= 0 ? "+" : ""}${s.lonjakan_5m}% | RelVol: ${s.lonjakan_volume || 1.8}x)`,
      `Area Pantau: ${fmtIdr(s.area_beli_max)}`,
      `Resistance 1 (+${resPct}%): ${fmtIdr(s.target_tp1)} | Resistance 2: ${fmtIdr(s.target_tp2)}`,
      `Batas Risiko ATR (${riskPct}%): ${fmtIdr(s.cut_loss)}`,
      `Catatan Order Flow: ${s.catatan || "-"}`,
      `Disclaimer: Output perangkat lunak penyaring data pasar CypherFlow, bukan rekomendasi transaksi.`
    ].join("\n");
    salinClipboardSafe(teks);
    notifySafe(`Data Tape Scanner ${s.ticker} disalin.`, "ok");
  }

  window.bacaVaultScalping = bacaVaultScalping;
  window.simpanVaultScalping = simpanVaultScalping;
  window.getDaftarScalpingAktif = getDaftarScalpingAktif;
  window.evaluasiKelayakanScalp = evaluasiKelayakanScalp;
  window.toggleDetailScalp = toggleDetailScalp;
  window.renderScalping = renderScalping;
  window.salinSinyalScalping = salinSinyalScalping;
})();
