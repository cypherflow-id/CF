/**
 * ============================================================================
 * CALL YOU / CYPHERFLOW — CATALYST & ACCUMULATION ENGINE (investment.js)
 * 100% Pure CypherFlow & Self-Contained (Aligned with READY & Confidence >= 80)
 * - Hydrates Acuan EOD IDX, Ringkasan Strategi, & Macro Regime from RTDB
 * - Normalizes all score & candidate keys (skor_multibagger / score_sinyal / confidence)
 * - Preserves low-price IDX tick tolerance & locked swing levels
 * ============================================================================
 */

const INV_VAULT_STORAGE_KEY = "cypherflow_locked_investment_v1";
const INV_MIN_SCORE = 80;
let currentInvFilter = "ALL";
let expandedInvTickers = new Set();

function toArrayInvSafe(val) {
  if (Array.isArray(val)) return val;
  if (val && typeof val === "object") {
    return Object.keys(val).sort().map((k) => val[k]);
  }
  return [];
}

function formatAngkaInv(val) {
  if (typeof window.formatAngkaLokal === "function") {
    return window.formatAngkaLokal(val);
  }
  const n = Math.round(Number(val) || 0);
  return n > 0 ? n.toLocaleString("id-ID") : "-";
}

function getIdxTickInv(price) {
  const p = Number(price) || 0;
  if (p < 200) return 1;
  if (p < 500) return 2;
  if (p < 2000) return 5;
  if (p < 5000) return 10;
  return 25;
}

function roundToIdxTickInv(price, mode = "nearest") {
  const p = Number(price) || 0;
  if (p <= 1) return 0;
  const tick = getIdxTickInv(p);
  if (mode === "up") return Math.ceil(p / tick) * tick;
  if (mode === "down") return Math.floor(p / tick) * tick;
  return Math.round(p / tick) * tick;
}

function kalibrasiLevelInvestment(item) {
  const live = roundToIdxTickInv(Number(item.harga_live || item.harga_close || item.harga || 0), "nearest");
  if (live <= 1) {
    return { live: 0, akumMin: 0, akumMax: 0, tp: 0, sl: 0, tpPct: 0, slPct: 0 };
  }

  let akumMin = roundToIdxTickInv(Number(item.area_akumulasi_min || item.entry_min || Math.round(live * 0.96)), "down");
  let akumMax = roundToIdxTickInv(Number(item.area_akumulasi_max || item.entry_max || item.entry || Math.round(live * 1.015)), "up");
  if (akumMin <= 1) akumMin = roundToIdxTickInv(live * 0.96, "down");
  if (akumMax < akumMin) akumMax = roundToIdxTickInv(live * 1.015, "up");

  let tp = roundToIdxTickInv(Number(item.target_tp_50 || item.target_tp || item.tp || 0), "up");
  if (tp <= live || (tp - live) / live < 0.08) {
    tp = roundToIdxTickInv(live * 1.25, "up");
  }

  let sl = roundToIdxTickInv(Number(item.batas_invalidasi_sl || item.cut_loss || item.sl || 0), "down");
  if (sl <= 1 || sl >= live || (live - sl) / live < 0.04) {
    sl = roundToIdxTickInv(live * 0.92, "down");
  }
  if (sl >= live) {
    sl = Math.max(2, roundToIdxTickInv(live * 0.92, "down"));
  }

  const tpPct = Number((((tp - live) / live) * 100).toFixed(1));
  const slPct = Number((((live - sl) / live) * 100).toFixed(1));
  return { live, akumMin, akumMax, tp, sl, tpPct, slPct };
}

function setInvFilter(filterMode) {
  currentInvFilter = filterMode;
  ["ALL", "CORP", "ACCUM"].forEach((m) => {
    const el = document.getElementById(`filter-inv-${m.toLowerCase()}`);
    if (el) {
      if (m === filterMode) el.classList.add("active");
      else el.classList.remove("active");
    }
  });
  if (typeof investmentState !== "undefined") {
    renderInvestment(investmentState);
  }
}

function toggleInvDetail(ticker) {
  if (expandedInvTickers.has(ticker)) {
    expandedInvTickers.delete(ticker);
  } else {
    expandedInvTickers.add(ticker);
  }
  if (typeof investmentState !== "undefined") {
    renderInvestment(investmentState);
  }
}

function isInvShockBlocked() {
  if (typeof window.getMarketShockState === "function") {
    return Boolean(window.getMarketShockState("INVESTMENT").blocked);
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
  return Boolean(
    (typeof investmentState !== "undefined" && checkObj(investmentState)) ||
    (typeof appState !== "undefined" && checkObj(appState)) ||
    (typeof newsState !== "undefined" && checkObj(newsState))
  );
}

function getInvWibDateKey() {
  const now = new Date();
  const wibTime = new Date(now.getTime() + 7 * 3600 * 1000);
  const year = wibTime.getUTCFullYear();
  const month = String(wibTime.getUTCMonth() + 1).padStart(2, "0");
  const day = String(wibTime.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function loadInvVault() {
  try {
    const raw = localStorage.getItem(INV_VAULT_STORAGE_KEY);
    if (!raw) return { updatedDate: getInvWibDateKey(), items: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.items) {
      return { updatedDate: getInvWibDateKey(), items: {} };
    }
    return parsed;
  } catch (e) {
    return { updatedDate: getInvWibDateKey(), items: {} };
  }
}

function saveInvVault(vault) {
  try {
    localStorage.setItem(INV_VAULT_STORAGE_KEY, JSON.stringify(vault));
  } catch (e) {}
}

function getInvNumericScore(item) {
  if (!item || typeof item !== "object") return 0;
  const raw =
    item.skor_multibagger !== undefined
      ? item.skor_multibagger
      : item.score_sinyal !== undefined
      ? item.score_sinyal
      : item.confidence !== undefined
      ? item.confidence
      : item.confidence_score !== undefined
      ? item.confidence_score
      : item.skor !== undefined
      ? item.skor
      : item.score !== undefined
      ? item.score
      : item.probabilitas !== undefined
      ? item.probabilitas
      : 0;
  const num = Number(raw) || 0;
  return num > 0 && num <= 1 ? Math.round(num * 100) : Math.round(num);
}

function evaluasiKelayakanInvestment(item) {
  if (!item || !item.ticker) return false;
  const livePx = Number(item.harga_live || item.harga_close || item.harga || 0);
  if (livePx <= 1) return false;

  const statusRaw = String(item.status_ready || item.status || "READY").toUpperCase();
  if (
    statusRaw === "WAIT" ||
    statusRaw === "HOLD" ||
    statusRaw === "BLOCKED" ||
    statusRaw === "OVEREXTENDED" ||
    statusRaw === "SKIP" ||
    statusRaw === "AVOID"
  ) {
    return false;
  }
  if (item.warning_pucuk === true || item.is_pucuk === true) return false;

  const maxAccum = Number(item.area_akumulasi_max || livePx || 0);
  const tickTol = maxAccum > 0 ? Math.max(maxAccum * 1.015, maxAccum + getIdxTickInv(maxAccum)) : 0;
  if (maxAccum > 0 && livePx > tickTol) return false;

  const score = getInvNumericScore(item);
  return score >= INV_MIN_SCORE;
}

function findInvRelatedNews(ticker, fallbackCatalyst, newsPool) {
  const t = String(ticker || "").toUpperCase().trim();
  const list = Array.isArray(newsPool) && newsPool.length > 0
    ? newsPool
    : Array.isArray(window.__cfLatestNewsItems)
    ? window.__cfLatestNewsItems
    : [];

  let found = null;
  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    if (!n) continue;
    const em = String(n.emiten_terkait || n.ticker || "").toUpperCase();
    const title = String(n.judul || n.title || "").toUpperCase();
    if (t && (em.indexOf(t) !== -1 || title.indexOf(t) !== -1)) {
      found = n;
      break;
    }
  }
  if (!found && list.length > 0) {
    found = list[0];
  }

  const fallbackImg =
    typeof window.buildCfNewsFallbackImg === "function"
      ? window.buildCfNewsFallbackImg(fallbackCatalyst || `Katalis Korporasi ${t}`, t || "CATALYST")
      : "";

  if (found) {
    const j = found.judul || found.title || fallbackCatalyst || `Katalis Korporasi ${t}`;
    const img = found.gambar || found.image || fallbackImg;
    return {
      judul: j,
      sumber: found.sumber || found.source || "CATALYST RADAR",
      waktu: found.waktu || found.published_at || "Terkini",
      link: found.link || found.url || "#",
      gambar: img
    };
  }

  return {
    judul: fallbackCatalyst || `Katalis Korporasi & Akumulasi ${t}`,
    sumber: "INSTITUTIONAL SWING",
    waktu: "Terkini",
    link: "#",
    gambar: fallbackImg
  };
}

function sinkronisasiKandidatInvestmentTerkunci(incomingList, newsPool) {
  let vault = loadInvVault();
  const todayKey = getInvWibDateKey();

  // Bersihkan cache lama yang tidak memenuhi syarat READY + Confidence >= 80
  Object.keys(vault.items).forEach((t) => {
    if (!evaluasiKelayakanInvestment(vault.items[t])) {
      delete vault.items[t];
    }
  });

  const liveMap = {};
  (incomingList || []).forEach((item) => {
    if (item && (item.ticker || item.kode || item.symbol)) {
      const cleanTk = String(item.ticker || item.kode || item.symbol)
        .replace(/\.JK$/i, "")
        .toUpperCase()
        .trim();
      liveMap[cleanTk] = Object.assign({}, item, { ticker: cleanTk });
    }
  });

  Object.keys(liveMap).forEach((ticker) => {
    const incoming = liveMap[ticker];
    if (!evaluasiKelayakanInvestment(incoming)) return;

    const cal = kalibrasiLevelInvestment(incoming);
    if (cal.live <= 1) return;

    const scoreVal = getInvNumericScore(incoming);
    const relNews = incoming.berita_terkait || findInvRelatedNews(ticker, incoming.katalis_korporasi, newsPool);
    const existing = vault.items[ticker];

    if (!existing) {
      vault.items[ticker] = {
        ...incoming,
        ticker,
        status_ready: "READY",
        score_sinyal: scoreVal,
        skor_multibagger: scoreVal,
        harga_live: cal.live,
        area_akumulasi_min: cal.akumMin,
        area_akumulasi_max: cal.akumMax,
        target_tp_50: cal.tp,
        batas_invalidasi_sl: cal.sl,
        tp_pct: cal.tpPct,
        sl_pct: cal.slPct,
        berita_terkait: relNews,
        berita_judul: incoming.berita_judul || relNews.judul,
        berita_gambar: incoming.berita_gambar || relNews.gambar,
        berita_link: incoming.berita_link || relNews.link,
        locked_date: todayKey,
        status_swing: cal.live >= cal.tp ? "TP_HIT" : cal.live <= cal.sl ? "INVALIDATED" : "ACCUMULATING",
        is_cached_vault: false
      };
    } else {
      const livePx = cal.live;
      let statusSwing = existing.status_swing || "ACCUMULATING";
      if (livePx >= existing.target_tp_50) statusSwing = "TP_HIT";
      else if (livePx <= existing.batas_invalidasi_sl) statusSwing = "INVALIDATED";

      const mergedScore = Math.max(getInvNumericScore(existing), scoreVal);
      vault.items[ticker] = {
        ...existing,
        ...incoming,
        ticker,
        status_ready: "READY",
        score_sinyal: mergedScore,
        skor_multibagger: mergedScore,
        harga_live: livePx,
        area_akumulasi_min: existing.area_akumulasi_min || cal.akumMin,
        area_akumulasi_max: existing.area_akumulasi_max || cal.akumMax,
        target_tp_50: existing.target_tp_50 || cal.tp,
        batas_invalidasi_sl: existing.batas_invalidasi_sl || cal.sl,
        tp_pct: existing.tp_pct || cal.tpPct,
        sl_pct: existing.sl_pct || cal.slPct,
        berita_terkait: relNews,
        berita_judul: incoming.berita_judul || relNews.judul,
        berita_gambar: incoming.berita_gambar || relNews.gambar,
        berita_link: incoming.berita_link || relNews.link,
        status_swing: statusSwing,
        is_cached_vault: false
      };
    }
  });

  Object.keys(vault.items).forEach((ticker) => {
    if (!liveMap[ticker]) {
      vault.items[ticker].is_cached_vault = true;
    }
  });

  vault.updatedDate = todayKey;
  saveInvVault(vault);

  const hasil = Object.values(vault.items)
    .filter((item) => item && item.harga_live > 1 && item.status_swing !== "INVALIDATED" && evaluasiKelayakanInvestment(item))
    .sort((a, b) => getInvNumericScore(b) - getInvNumericScore(a));

  window.__cfSignalMetaByTicker = window.__cfSignalMetaByTicker || {};
  hasil.forEach((merged) => {
    const ticker = merged.ticker;
    const scoreVal = getInvNumericScore(merged);
    const livePx = Number(merged.harga_live || merged.harga_close || 0);
    const relNews = merged.berita_terkait || findInvRelatedNews(ticker, merged.katalis_korporasi, newsPool);
    window.__cfSignalMetaByTicker[ticker] = Object.assign(
      {},
      window.__cfSignalMetaByTicker[ticker] || {},
      {
        ticker,
        score_sinyal: scoreVal,
        skor_multibagger: scoreVal,
        status_ready: "READY",
        entry: Number(merged.area_akumulasi_max || merged.harga_close || livePx),
        target_tp: Number(merged.target_tp_50 || 0),
        cut_loss: Number(merged.batas_invalidasi_sl || 0),
        harga_live: livePx,
        harga_close: Number(merged.harga_close || livePx),
        alasan: merged.katalis_korporasi || "-",
        berita_terkait: relNews,
        berita_judul: merged.berita_judul || relNews.judul,
        berita_gambar: merged.berita_gambar || relNews.gambar,
        berita_link: merged.berita_link || relNews.link
      }
    );
  });

  return hasil;
}

function renderInvSparklineFallback(opts) {
  if (typeof window.buatWatchlistSparklineSVG === "function") {
    return window.buatWatchlistSparklineSVG(opts);
  }
  const isUp = Number(opts.changePct || 0) >= 0;
  const stroke = isUp ? "#10B981" : "#F43F5E";
  return `
    <div onclick="event.stopPropagation(); bukaModalChart('${escHtmlInv(opts.ticker)}', 'INVESTMENT')" title="Klik untuk buka Chart ${escHtmlInv(opts.ticker)}" class="cursor-pointer w-[92px] h-[36px] rounded-lg bg-[#12151A] border border-[#2A303C] flex items-center justify-center px-1.5 hover:border-[#D4AF6A] transition">
      <svg viewBox="0 0 80 28" class="w-full h-full overflow-visible">
        <polyline fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" points="${isUp ? "2,24 18,19 36,16 56,9 78,3" : "2,5 20,10 38,14 58,19 78,24"}" />
      </svg>
    </div>
  `;
}

function buatBarisWatchlistInvestment(item, isLocked) {
  const cal = kalibrasiLevelInvestment(item);
  const live = cal.live > 1 ? cal.live : Number(item.harga_live || item.harga_close || 0);
  const akumMin = cal.akumMin || Number(item.area_akumulasi_min || Math.round(live * 0.96));
  const akumMax = cal.akumMax || Number(item.area_akumulasi_max || Math.round(live * 1.015));
  const tp = cal.tp || Number(item.target_tp_50 || 0);
  const sl = cal.sl || Number(item.batas_invalidasi_sl || 0);

  const changePct = parseFloat(item.change_pct ?? item.persen_live ?? item.persen_naik ?? 0);
  const isUp = changePct >= 0;
  const badgePctClass = isUp ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30" : "bg-rose-500/15 text-rose-400 border-rose-500/30";
  const pctSign = isUp ? "+" : "";

  const isExpanded = expandedInvTickers.has(item.ticker);
  const tpPct = cal.tpPct || (live > 0 && tp > 0 ? (((tp - live) / live) * 100).toFixed(1) : "0.0");
  const slPct = cal.slPct || (live > 0 && sl > 0 ? (((live - sl) / live) * 100).toFixed(1) : "0.0");

  const skorMultibagger = getInvNumericScore(item);
  const katalisTag = item.tipe_katalis || "AKUMULASI INSTITUSI";
  const horizon = item.horizon_waktu || "1 – 6 Bulan";

  const swingBadge =
    item.status_swing === "TP_HIT"
      ? `<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-[9px] font-mono font-bold text-emerald-300">TARGET SWING TERCAPAI</span>`
      : item.is_cached_vault
      ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[9px] font-mono font-bold text-amber-300">PANTAUAN SWING AKTIF</span>`
      : `<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[9px] font-mono font-bold text-emerald-300">ZONA AKUMULASI</span>`;

  const sparklineHtml = renderInvSparklineFallback({
    ticker: item.ticker,
    mode: "INVESTMENT",
    livePrice: live,
    entryPrice: akumMax,
    tpPrice: tp,
    slPrice: sl,
    changePct: changePct,
    historyPrices: item.history_prices || item.weekly_prices || item.sparkline || []
  });

  const relNews = item.berita_terkait || findInvRelatedNews(item.ticker, item.katalis_korporasi);
  const fallbackNewsImg =
    typeof window.buildCfNewsFallbackImg === "function"
      ? window.buildCfNewsFallbackImg(item.katalis_korporasi || item.ticker, item.ticker)
      : "";
  const newsImg = item.berita_gambar || (relNews && relNews.gambar) || fallbackNewsImg;
  const newsTitle = item.berita_judul || (relNews && relNews.judul) || item.katalis_korporasi || `Katalis Korporasi ${item.ticker}`;
  const newsSource = (relNews && relNews.sumber) || "CATALYST RADAR";
  const newsTime = (relNews && relNews.waktu) || "Terkini";
  const newsLink = item.berita_link || (relNews && relNews.link) || "#";

  const chartKey = `INVESTMENT_${item.ticker}`;
  if (typeof window.chartPayloads !== "undefined") {
    window.chartPayloads[chartKey] = {
      ticker: item.ticker,
      mode: "INVESTMENT",
      livePrice: live,
      entryPrice: akumMax,
      tpPrice: tp,
      slPrice: sl,
      changePct: changePct,
      historyPrices: item.history_prices || item.weekly_prices || item.sparkline || []
    };
  }

  return `
    <div class="watchlist-row ${isExpanded ? "is-expanded" : ""}" data-ticker="${escHtmlInv(item.ticker)}" onclick="toggleInvDetail('${escHtmlInv(item.ticker)}')">
      <div class="cf-ready-confidence-bar flex flex-wrap items-center justify-between gap-2 mb-2.5 pb-2 border-b border-stroke/70">
        <div class="flex items-center gap-1.5">
          <span class="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/50 text-[10px] font-mono font-extrabold text-emerald-300 tracking-wide">READY</span>
          <span class="px-2 py-0.5 rounded-md bg-accent/15 border border-accent/40 text-[10px] font-mono font-extrabold text-accent">CONFIDENCE ${skorMultibagger}/100</span>
        </div>
        <span class="text-[10px] font-mono text-gray-400">PROBABILITAS TINGGI</span>
      </div>

      <div class="flex items-center justify-between gap-3">
        <!-- Left: Ticker + Catalyst Tag -->
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-base sm:text-lg font-extrabold font-mono text-white tracking-tight">${escHtmlInv(item.ticker)}</span>
            <span class="px-2 py-0.5 rounded-md border bg-[#D4AF6A]/15 text-[#D4AF6A] border-[#D4AF6A]/30 text-[10px] font-mono font-bold">${escHtmlInv(katalisTag)}</span>
            ${swingBadge}
          </div>
          <div class="flex items-center gap-3 mt-1.5 text-[11px] sm:text-xs font-mono text-slate-400 tabular-nums">
            <span>Zona <strong class="text-white">${formatAngkaInv(akumMin)}–${formatAngkaInv(akumMax)}</strong></span>
            <span>Target <strong class="text-[#10B981]">${formatAngkaInv(tp)}</strong></span>
            <span>Risiko <strong class="text-[#F43F5E]">${formatAngkaInv(sl)}</strong></span>
          </div>
        </div>

        <!-- Middle: Mini Sparkline Chart -->
        <div class="hidden sm:flex flex-col items-center justify-center shrink-0">
          ${sparklineHtml}
        </div>

        <!-- Right: Live Price & % Change -->
        <div class="text-right shrink-0">
          <div class="text-base sm:text-lg font-extrabold font-mono text-white tabular-nums">${formatAngkaInv(live)}</div>
          <div class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono font-bold mt-1 tabular-nums ${badgePctClass}">
            <span>${pctSign}${changePct.toFixed(2)}%</span>
          </div>
        </div>
      </div>

      ${isExpanded ? `
        <div class="mt-4 pt-4 border-t border-[#2A303C] space-y-3.5" onclick="event.stopPropagation()">
          <!-- Mobile Sparkline + Full Chart CTA -->
          <div class="flex items-center justify-between gap-2 bg-[#12151A] border border-[#2A303C] rounded-xl p-2.5">
            <div class="flex items-center gap-2.5">
              <div class="sm:hidden">${sparklineHtml}</div>
              <div class="text-[11px] text-slate-400">
                <div class="font-semibold text-white">Struktur Akumulasi &amp; Proyeksi Swing Terkalibrasi</div>
                <div class="font-mono text-[10px]">Horizon: ${escHtmlInv(horizon)} • Confidence: ${skorMultibagger}/100</div>
              </div>
            </div>
            <button type="button" onclick="bukaModalChart('${escHtmlInv(item.ticker)}', 'INVESTMENT')" class="px-3 py-1.5 rounded-lg bg-[#D4AF6A]/15 hover:bg-[#D4AF6A]/25 border border-[#D4AF6A]/40 text-[#D4AF6A] font-mono font-bold text-[11px] shrink-0 transition">
              Buka Chart
            </button>
          </div>

          ${isLocked ? `
            <div class="rounded-xl bg-[#12151A] border border-[#D4AF6A]/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div class="text-xs font-bold text-[#D4AF6A]">Rencana Akumulasi &amp; Target Multi-Bulan Terkunci</div>
                <p class="text-[11px] text-slate-400 mt-0.5">Upgrade ke akses PRO untuk membuka Zona Akumulasi, Target Profit jangka menengah, dan Batas Risiko.</p>
              </div>
              <button onclick="openPaywallModal()" class="px-4 py-2 rounded-xl bg-[#D4AF6A] hover:bg-[#e0be79] text-[#0D0F12] font-bold text-xs shrink-0 transition">Buka Akses PRO</button>
            </div>
          ` : `
            <div class="grid grid-cols-3 gap-2.5">
              <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3">
                <div class="text-[10px] font-mono text-slate-400 uppercase">Zona Akumulasi</div>
                <div class="text-xs sm:text-sm font-extrabold font-mono text-white mt-0.5 tabular-nums">${formatAngkaInv(akumMin)} - ${formatAngkaInv(akumMax)}</div>
                <div class="text-[10px] font-mono text-slate-400 mt-0.5">Area Beli Bertahap</div>
              </div>
              <div class="bg-[#12151A] border border-[#10B981]/30 rounded-xl p-3">
                <div class="text-[10px] font-mono text-[#10B981] uppercase">Target Swing</div>
                <div class="text-sm sm:text-base font-extrabold font-mono text-[#10B981] mt-0.5 tabular-nums">${formatAngkaInv(tp)}</div>
                <div class="text-[10px] font-mono text-[#10B981]/80 mt-0.5">+${tpPct}% Potensi</div>
              </div>
              <div class="bg-[#12151A] border border-[#F43F5E]/30 rounded-xl p-3">
                <div class="text-[10px] font-mono text-[#F43F5E] uppercase">Batas Risiko ATR</div>
                <div class="text-sm sm:text-base font-extrabold font-mono text-[#F43F5E] mt-0.5 tabular-nums">${formatAngkaInv(sl)}</div>
                <div class="text-[10px] font-mono text-[#F43F5E]/80 mt-0.5">-${slPct}% Invalidasi</div>
              </div>
            </div>

            <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3.5 text-xs text-slate-300 leading-relaxed">
              <div class="flex items-center justify-between mb-1">
                <span class="font-mono text-[10px] font-bold uppercase tracking-wider text-[#D4AF6A]">Katalis &amp; Tesis Akumulasi</span>
                <span class="font-mono text-[10px] text-slate-400">Horizon: ${escHtmlInv(horizon)}</span>
              </div>
              <p>${escHtmlInv(item.katalis_korporasi || "Terdeteksi pola akumulasi institusi bertahap didukung oleh katalis aksi korporasi dan perbaikan fundamental.")}</p>
            </div>
          `}
        </div>
      ` : ""}

      <div class="cf-signal-news-card mt-3 pt-3 border-t border-stroke/80 flex items-center gap-3" onclick="event.stopPropagation()">
        <img src="${escapeHtmlAttrInv(newsImg)}" alt="${escapeHtmlAttrInv(item.ticker)} catalyst" class="w-20 h-14 sm:w-24 sm:h-16 rounded-lg object-cover border border-stroke shrink-0 bg-canvas" onerror="this.onerror=null;this.src=window.buildCfNewsFallbackImg('${escapeHtmlAttrInv(item.ticker)}','${escapeHtmlAttrInv(item.ticker)}');" />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 text-[10px] font-mono text-accent mb-0.5">
            <span class="font-bold">KATALIS KORPORASI</span>
            <span class="text-gray-500">•</span>
            <span class="text-gray-400 truncate">${escHtmlInv(newsSource)} (${escHtmlInv(newsTime)})</span>
          </div>
          <p class="text-xs font-semibold text-gray-200 leading-snug line-clamp-2">${escHtmlInv(newsTitle)}</p>
          ${newsLink && newsLink !== "#" ? `<a href="${escapeHtmlAttrInv(newsLink)}" target="_blank" rel="noopener noreferrer" class="inline-block mt-1 text-[10px] font-mono font-bold text-emerald-400 hover:underline">Buka Berita →</a>` : ""}
        </div>
      </div>
    </div>
  `;
}

function hydrasiHeaderInvestment(state, readyCount) {
  const root = document.getElementById("view-investment") || document;
  const eodDate = (state && (state.tanggal_bursa || state.eod_date)) || "-";
  const summaryText =
    (state && (state.ringkasan_strategi || state.alasan_seleksi || state.ringkasan)) ||
    (state && state.updated_at
      ? `Pemindaian katalis korporasi & akumulasi institusi selesai (Acuan EOD: ${eodDate}). Saat ini terdapat ${readyCount} emiten berstatus READY dengan skor ≥ 80/100.`
      : "Belum ada data pemindaian katalis korporasi dari server untuk sesi ini.");

  // 1. Update label Acuan EOD IDX (baik lewat ID maupun elemen teksnya langsung)
  ["label-eod-inv", "label-eod-investment", "inv-tanggal-bursa", "inv-eod-date"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = eodDate;
  });

  let eodEl = root.querySelector('[data-inv-eod="1"]');
  if (!eodEl) {
    const candidates = root.querySelectorAll("span, div, p");
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (el.children.length === 0 && /Acuan EOD IDX:/i.test(el.textContent || "")) {
        eodEl = el;
        eodEl.setAttribute("data-inv-eod", "1");
        break;
      }
    }
  }
  if (eodEl) {
    eodEl.textContent = `Acuan EOD IDX: ${eodDate}`;
  }

  // 2. Update kotak Ringkasan Penyaringan Katalis Korporasi (menggantikan teks "Memuat ringkasan...")
  ["inv-ringkasan", "ringkasan-investment", "inv-summary-text", "investment-summary", "inv-funnel-reason"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = summaryText;
  });

  let sumEl = root.querySelector('[data-inv-summary="1"]');
  if (!sumEl) {
    const candidates = root.querySelectorAll("p, div, span");
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (el.children.length === 0 && /Memuat ringkasan penyaringan/i.test(el.textContent || "")) {
        sumEl = el;
        sumEl.setAttribute("data-inv-summary", "1");
        break;
      }
    }
  }
  if (sumEl) {
    sumEl.textContent = summaryText;
  }

  // 3. Update Macro Regime badge jika tersedia
  if (state && state.macro_regime) {
    ["inv-macro-regime", "macro-regime-inv"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(state.macro_regime).toUpperCase();
    });
  }
}

function renderInvestment(state) {
  const container = document.getElementById("container-investment");
  const katalisBox = document.getElementById("box-katalis-korporasi");
  if (!container) return;

  const isLocked = typeof hasFullProAccess === "function" ? !hasFullProAccess() : false;

  if (isInvShockBlocked()) {
    hydrasiHeaderInvestment(state, 0);
    if (katalisBox) katalisBox.classList.add("hidden");
    const shockInfo = typeof window.getMarketShockState === "function"
      ? window.getMarketShockState("INVESTMENT")
      : { level: "HIGH", reason: "Terdeteksi tekanan makro / sentimen ekstrem. Akumulasi baru ditahan sementara." };
    container.innerHTML = `
      <div class="rounded-2xl bg-gradient-to-br from-rose-950/90 via-[#1B1218] to-surface border-2 border-rose-500/70 p-6 text-center space-y-2.5 shadow-xl">
        <span class="px-2.5 py-1 rounded-lg bg-rose-500 text-white text-[10px] font-mono font-extrabold uppercase">MARKET SHOCK GUARD • AKTIF</span>
        <div class="text-sm sm:text-base font-extrabold text-rose-200">Macro Risk Guard Aktif (Severity: ${escHtmlInv(shockInfo.level || "HIGH")})</div>
        <p class="text-xs text-rose-100/90 max-w-lg mx-auto leading-relaxed">${escHtmlInv(shockInfo.reason || "Terdeteksi tekanan makroekonomi signifikan. Sinyal swing & akumulasi ditahan sementara untuk proteksi modal.")}</p>
      </div>
    `;
    setTextSafeInv("count-reguler-inv", "0 emiten (DIBLOKIR)");
    return;
  }

  const newsList = toArrayInvSafe(state && (state.katalis_berita_terdeteksi || state.berita_katalis));
  if (katalisBox) {
    if (newsList.length > 0) {
      katalisBox.classList.remove("hidden");
      katalisBox.innerHTML = `
        <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-4 sm:p-5">
          <div class="flex items-center justify-between mb-3">
            <h3 class="text-xs font-mono font-bold uppercase tracking-wider text-[#D4AF6A]">Katalis Korporasi &amp; Sentimen Terdeteksi</h3>
            <span class="text-[11px] font-mono text-slate-400">${newsList.length} katalis bergambar</span>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            ${newsList.slice(0, 4).map((n) => {
              const titleText = n.judul || n.title || "Katalis Emiten Terdeteksi";
              const fallbackImg = typeof window.buildCfNewsFallbackImg === "function"
                ? window.buildCfNewsFallbackImg(titleText, n.emiten_terkait || "CATALYST")
                : "";
              const imgUrl = n.gambar || n.image || fallbackImg;
              const linkUrl = n.link || n.url || "#";
              return `
                <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3 flex flex-col justify-between gap-2.5">
                  <div class="w-full h-36 sm:h-40 rounded-lg overflow-hidden border border-[#2A303C] bg-canvas">
                    <img src="${escapeHtmlAttrInv(imgUrl)}" alt="${escapeHtmlAttrInv(titleText)}" class="w-full h-full object-cover" loading="lazy" onerror="this.onerror=null;this.src=window.buildCfNewsFallbackImg('CATALYST NEWS','IDX');" />
                  </div>
                  <div>
                    <div class="flex items-center justify-between gap-2 text-[10px] font-mono text-[#D4AF6A] mb-1">
                      <span>${escHtmlInv(n.emiten_terkait || "EMITEN IDX")} • ${escHtmlInv(n.kategori || "AKSI KORPORASI")}</span>
                      <span class="text-slate-400">${escHtmlInv(n.sumber || "RADAR")}</span>
                    </div>
                    <p class="text-xs font-bold text-white leading-snug line-clamp-2">${escHtmlInv(titleText)}</p>
                  </div>
                  ${linkUrl && linkUrl !== "#" ? `<a href="${escapeHtmlAttrInv(linkUrl)}" target="_blank" rel="noopener noreferrer" class="text-[11px] font-mono font-semibold text-[#10B981] hover:underline">Baca Sumber Berita →</a>` : ""}
                </div>
              `;
            }).join("")}
          </div>
        </div>
      `;
    } else {
      katalisBox.classList.add("hidden");
    }
  }

  const rawIncomingList = toArrayInvSafe(
    state && (state.daftar_investment || state.kandidat_investment || state.daftar_sinyal || state.rekomendasi_investment)
  );
  let items = sinkronisasiKandidatInvestmentTerkunci(rawIncomingList, newsList);

  if (currentInvFilter === "CORP") {
    items = items.filter((i) => String(i.tipe_katalis || "").toUpperCase().includes("KORPORASI") || String(i.katalis_korporasi || "").toLowerCase().includes("dividen") || String(i.katalis_korporasi || "").toLowerCase().includes("akuisisi"));
  } else if (currentInvFilter === "ACCUM") {
    items = items.filter((i) => Number(i.harga_live || 0) <= Number(i.area_akumulasi_max || Infinity));
  }

  hydrasiHeaderInvestment(state, items.length);
  setTextSafeInv("count-reguler-inv", `${items.length} emiten`);

  if (items.length === 0) {
    container.innerHTML = `
      <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-8 text-center">
        <div class="text-sm font-bold text-white">Belum Ada Kandidat Akumulasi Berstatus READY (Skor ≥ 80)</div>
        <p class="text-xs text-slate-400 mt-1 max-w-md mx-auto">Mesin penyaring hanya menampilkan emiten dengan katalis valid yang berada di zona akumulasi (belum pucuk) dengan skor ≥ 80/100.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = items.map((item) => buatBarisWatchlistInvestment(item, isLocked)).join("");
}

function escapeHtmlAttrInv(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escHtmlInv(str) {
  if (typeof escapeHtml === "function") return escapeHtml(str);
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function setTextSafeInv(id, txt) {
  const el = document.getElementById(id);
  if (el) el.textContent = txt;
}

window.setInvFilter = setInvFilter;
window.toggleInvDetail = toggleInvDetail;
window.renderInvestment = renderInvestment;
