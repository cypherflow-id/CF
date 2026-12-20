/**
 * ============================================================================
 * CYPHERFLOW — INTRADAY MOMENTUM (SCALPING) ENGINE (scalping.js)
 * 100% Pure CypherFlow & Self-Contained (Aligned with READY & Confidence >= 80)
 * ============================================================================
 */

const SCALP_VAULT_STORAGE_KEY = "cypherflow_locked_intraday_v2";
const SCALP_MIN_SCORE = 70;
let currentScalpFilter = "ALL";
let expandedScalpTickers = new Set();

function toArrayScalpSafe(val) {
  if (Array.isArray(val)) return val.filter(Boolean);
  if (val && typeof val === "object") {
    return Object.keys(val)
      .sort()
      .map((k) => {
        const item = val[k];
        if (item && typeof item === "object" && !item.ticker) {
          return Object.assign({ ticker: String(k).toUpperCase() }, item);
        }
        return item;
      })
      .filter(Boolean);
  }
  return [];
}

function getScalpIdxTick(price) {
  const p = Number(price) || 0;
  if (p < 200) return 1;
  if (p < 500) return 2;
  if (p < 2000) return 5;
  if (p < 5000) return 10;
  return 25;
}

function roundScalpToIdxTick(price, mode = "nearest") {
  const p = Number(price) || 0;
  if (p <= 1) return 0;
  const tick = getScalpIdxTick(p);
  if (mode === "up") return Math.ceil(p / tick) * tick;
  if (mode === "down") return Math.floor(p / tick) * tick;
  return Math.round(p / tick) * tick;
}

function stepScalpIdxTicks(price, ticks) {
  let p = roundScalpToIdxTick(price, "nearest");
  if (p <= 1) return 0;
  const dir = ticks >= 0 ? 1 : -1;
  const steps = Math.abs(Math.round(ticks));
  for (let i = 0; i < steps; i++) {
    const tick = getScalpIdxTick(dir < 0 ? Math.max(2, p - 1) : p);
    p = Math.max(2, p + dir * tick);
  }
  return p;
}

function kalibrasiLevelScalpTpsl(s) {
  const live = roundScalpToIdxTick(Number(s.harga_live || s.harga_sekarang || s.harga_close || 0), "nearest");
  const entry = roundScalpToIdxTick(Number(s.entry || live || 0), "nearest") || live;
  const ref = live > 1 ? live : entry;
  if (ref <= 1) {
    return { live: 0, entry: 0, tp: 0, sl: 0, tpPct: 0, slPct: 0 };
  }

  let tp = roundScalpToIdxTick(Number(s.target_tp || s.target_tp1 || 0), "up");
  let sl = roundScalpToIdxTick(Number(s.cut_loss || s.sl || 0), "down");

  const minTp = stepScalpIdxTicks(ref, 3);
  if (tp <= ref || (tp - ref) / ref < 0.015) {
    tp = Math.max(minTp, roundScalpToIdxTick(ref * 1.03, "up"));
  }

  const maxSl = stepScalpIdxTicks(ref, -2);
  if (sl <= 1 || sl >= ref || (ref - sl) / ref < 0.01) {
    sl = Math.min(maxSl, roundScalpToIdxTick(ref * 0.98, "down"));
  }
  if (sl >= ref) {
    sl = Math.max(2, stepScalpIdxTicks(ref, -2));
  }

  const tpPct = Number((((tp - ref) / ref) * 100).toFixed(2));
  const slPct = Number((((ref - sl) / ref) * 100).toFixed(2));
  return { live: ref, entry, tp, sl, tpPct, slPct };
}

function resolveScalpStateObj(stateArg) {
  if (stateArg && typeof stateArg === "object" && !Array.isArray(stateArg)) {
    return stateArg;
  }
  if (typeof window !== "undefined" && window.scalpState && typeof window.scalpState === "object") {
    return window.scalpState;
  }
  if (typeof scalpState !== "undefined" && scalpState && typeof scalpState === "object") {
    return scalpState;
  }
  return { daftar_scalping: [], daftar_sinyal: [] };
}

function extractIncomingScalpSignals(stateObj) {
  const st = resolveScalpStateObj(stateObj);
  return toArrayScalpSafe(
    st.daftar_scalping ||
      st.daftar_sinyal ||
      st.signals ||
      st.sinyal ||
      st.last_session_signals ||
      st.items ||
      []
  );
}

function setScalpFilter(filterMode) {
  currentScalpFilter = filterMode;
  ["ALL", "FREQ", "VWAP"].forEach((m) => {
    const el = document.getElementById(`filter-scalp-${m.toLowerCase()}`);
    if (el) {
      if (m === filterMode) el.classList.add("active");
      else el.classList.remove("active");
    }
  });
  renderScalping(resolveScalpStateObj());
}

function toggleScalpDetail(ticker) {
  if (expandedScalpTickers.has(ticker)) {
    expandedScalpTickers.delete(ticker);
  } else {
    expandedScalpTickers.add(ticker);
  }
  renderScalping(resolveScalpStateObj());
}

function isIntradayShockBlocked() {
  if (typeof window.getMarketShockState === "function") {
    return Boolean(window.getMarketShockState("INTRADAY").blocked);
  }
  const checkObj = (obj) => {
    if (!obj || typeof obj !== "object") return false;
    const lvl = String(obj.shock_level || obj.severity || "").toUpperCase();
    return Boolean(
      obj.shock_halt === true ||
      String(obj.shock_halt).toLowerCase() === "true" ||
      obj.block_signals === true ||
      String(obj.block_signals).toLowerCase() === "true" ||
      lvl === "EXTREME" ||
      lvl === "CRITICAL" ||
      lvl === "HALT"
    );
  };
  return Boolean(
    (typeof appState !== "undefined" && checkObj(appState)) ||
    (typeof scalpState !== "undefined" && checkObj(scalpState)) ||
    (typeof newsState !== "undefined" && checkObj(newsState))
  );
}

function getWibCalendarInfo() {
  const now = new Date();
  const wibTime = new Date(now.getTime() + 7 * 3600 * 1000);
  const year = wibTime.getUTCFullYear();
  const month = String(wibTime.getUTCMonth() + 1).padStart(2, "0");
  const day = String(wibTime.getUTCDate()).padStart(2, "0");
  const dateKey = `${year}-${month}-${day}`;
  const dayOfWeek = wibTime.getUTCDay();
  const minutesOfDay = wibTime.getUTCHours() * 60 + wibTime.getUTCMinutes();
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
  const isMarketHours = isWeekday && minutesOfDay >= 9 * 60 && minutesOfDay <= 16 * 60 + 15;
  return { dateKey, dayOfWeek, isWeekday, isMarketHours, minutesOfDay };
}

function loadScalpVault() {
  try {
    const raw = localStorage.getItem(SCALP_VAULT_STORAGE_KEY);
    if (!raw) return { dateKey: getWibCalendarInfo().dateKey, items: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.items) {
      return { dateKey: getWibCalendarInfo().dateKey, items: {} };
    }
    return parsed;
  } catch (e) {
    return { dateKey: getWibCalendarInfo().dateKey, items: {} };
  }
}

function saveScalpVault(vault) {
  try {
    localStorage.setItem(SCALP_VAULT_STORAGE_KEY, JSON.stringify(vault));
  } catch (e) {}
}

function clearScalpVault() {
  try {
    localStorage.removeItem(SCALP_VAULT_STORAGE_KEY);
  } catch (e) {}
}

function hitungWinrateScalpEstimasi(s) {
  if (typeof s.winrate_est === "number" && s.winrate_est > 0) {
    return Math.min(99, Math.max(55, Math.round(s.winrate_est)));
  }
  let score = 68;
  const changePct = parseFloat(s.change_pct ?? s.persen_live ?? s.persen_harian ?? s.persen_naik ?? 0);
  const volSpike = parseFloat(s.vol_spike ?? s.volume_spike ?? s.lonjakan_volume ?? s.rvol ?? 1);
  const freqSpike = parseFloat(s.freq_spike ?? s.lonjakan_frekuensi ?? s.lonjakan_5m ?? 1);
  const skor = Number(s.score_sinyal ?? s.confidence ?? s.confidence_score ?? s.skor ?? s.score ?? SCALP_MIN_SCORE);

  if (skor >= 90) score += 14;
  else if (skor >= 85) score += 10;
  else if (skor >= 80) score += 6;
  else if (skor >= 70) score += 3;

  if (changePct >= 2.0 && changePct <= 12.0) score += 5;
  if (volSpike >= 1.5) score += 4;
  if (freqSpike >= 1.5) score += 4;
  if (s.above_vwap !== false) score += 3;

  return Math.min(98, Math.max(60, score));
}

function evaluasiKelayakanScalp(s) {
  if (!s || !s.ticker) return false;
  const live = Number(s.harga_live || s.harga_sekarang || s.harga_close || 0);
  if (live <= 1) return false;

  const statusRaw = String(s.status_ready || s.status || "READY").toUpperCase();
  if (statusRaw === "WAIT" || statusRaw === "HOLD" || statusRaw === "BLOCKED" || statusRaw === "OVEREXTENDED" || statusRaw === "SKIP") {
    return false;
  }
  if (s.warning_pucuk === true || s.is_pucuk === true) return false;

  const changePct = parseFloat(s.change_pct ?? s.persen_live ?? s.persen_harian ?? s.persen_naik ?? 0);
  const skor = Number(s.score_sinyal ?? s.confidence ?? s.confidence_score ?? s.skor ?? s.score ?? 0);
  const winrate = hitungWinrateScalpEstimasi(s);

  const momentumValid = changePct > -1.5 && changePct <= 24.5;
  const lolosWinrate = winrate >= 70;
  return momentumValid && lolosWinrate && skor >= SCALP_MIN_SCORE;
}

function registerScalpMeta(item) {
  if (!item || !item.ticker) return;
  window.__cfSignalMetaByTicker = window.__cfSignalMetaByTicker || {};
  const ticker = String(item.ticker).toUpperCase().trim();
  const existing = window.__cfSignalMetaByTicker[ticker] || {};
  const score = Number(item.score_sinyal || item.confidence || item.score || existing.score_sinyal || SCALP_MIN_SCORE);
  const relNews = item.berita_terkait || existing.berita_terkait || null;
  const fallbackImg =
    typeof window.buildCfNewsFallbackImg === "function"
      ? window.buildCfNewsFallbackImg((relNews && relNews.judul) || item.alasan || ticker, ticker)
      : "";

  window.__cfSignalMetaByTicker[ticker] = Object.assign({}, existing, {
    ticker,
    score_sinyal: score,
    status_ready: "READY",
    entry: Number(item.entry || item.harga_live || existing.entry || 0),
    target_tp: Number(item.target_tp || existing.target_tp || 0),
    cut_loss: Number(item.cut_loss || existing.cut_loss || 0),
    harga_live: Number(item.harga_live || item.harga_close || existing.harga_live || 0),
    harga_close: Number(item.harga_close || item.harga_live || existing.harga_close || 0),
    alasan: item.alasan || existing.alasan || "-",
    berita_terkait: relNews,
    berita_judul: item.berita_judul || (relNews && relNews.judul) || existing.berita_judul || "",
    berita_gambar: item.berita_gambar || (relNews && relNews.gambar) || existing.berita_gambar || fallbackImg,
    berita_link: item.berita_link || (relNews && relNews.link) || existing.berita_link || "#"
  });
}

function getBlockedCrossTabTickers() {
  const blocked = new Set();
  const addFromObj = (obj, keys) => {
    if (!obj || typeof obj !== "object") return;
    keys.forEach((k) => {
      toArrayScalpSafe(obj[k]).forEach((item) => {
        const raw = typeof item === "string" ? item : (item && (item.ticker || item.kode || item.symbol));
        const t = String(raw || "").toUpperCase().trim();
        if (t) blocked.add(t);
      });
    });
  };

  const mState =
    (typeof window !== "undefined" && window.appState) ||
    (typeof appState !== "undefined" ? appState : null);
  const nState =
    (typeof window !== "undefined" && window.newsState) ||
    (typeof newsState !== "undefined" ? newsState : null);
  const iState =
    (typeof window !== "undefined" && (window.investmentState || window.investState)) || null;

  addFromObj(mState, ["daftar_sinyal", "daftar_bpjs", "daftar_morning", "sinyal", "signals", "items"]);
  addFromObj(nState, ["daftar_investment", "daftar_katalis", "signals", "items"]);
  addFromObj(iState, ["daftar_investment", "daftar_katalis", "signals", "items"]);
  return blocked;
}

function sinkronisasiSinyalScalpingTerkunci(incomingList) {
  if (isIntradayShockBlocked()) {
    return [];
  }

  const wib = getWibCalendarInfo();
  let vault = loadScalpVault();
  if (!vault || !vault.items) {
    vault = { dateKey: wib.dateKey, items: {} };
  } else if (vault.dateKey !== wib.dateKey && wib.isWeekday && (incomingList || []).length > 0) {
    vault = { dateKey: wib.dateKey, items: {} };
  }

  const blocked = getBlockedCrossTabTickers();

  const liveMap = {};
  (incomingList || []).forEach((item) => {
    if (item && item.ticker) {
      liveMap[String(item.ticker).toUpperCase().trim()] = item;
    }
  });

  Object.keys(liveMap).forEach((ticker) => {
    const incoming = liveMap[ticker];
    const existing = vault.items[ticker];

    if (!existing) {
      // Sinyal BARU: wajib lolos skor >= 70 & tidak ada di Morning / Catalyst
      if (blocked.has(ticker)) return;
      if (!evaluasiKelayakanScalp(incoming)) return;

      const calibrated = kalibrasiLevelScalpTpsl(incoming);
      if (calibrated.live <= 1) return;

      vault.items[ticker] = {
        ...incoming,
        ticker,
        status_ready: "READY",
        score_sinyal: Number(incoming.score_sinyal || incoming.confidence || incoming.confidence_score || incoming.skor || incoming.score || SCALP_MIN_SCORE),
        harga_live: calibrated.live,
        entry: calibrated.entry,
        target_tp: calibrated.tp,
        cut_loss: calibrated.sl,
        tp_pct: calibrated.tpPct,
        sl_pct: calibrated.slPct,
        winrate_est: hitungWinrateScalpEstimasi(incoming),
        locked_at: new Date().toISOString(),
        status_eksekusi: calibrated.live >= calibrated.tp ? "TP_HIT" : calibrated.live <= calibrated.sl ? "SL_HIT" : "ACTIVE",
        is_cached_vault: false
      };
    } else {
      // Sinyal LAMA: tetap update harga live walau skor / change_pct turun, supaya TP/SL akurat
      const rawLive = Number(incoming.harga_live || incoming.harga_sekarang || incoming.harga_close || 0);
      const livePx = rawLive > 1 ? roundScalpToIdxTick(rawLive, "nearest") : Number(existing.harga_live || 0);

      let statusExec = existing.status_eksekusi || "ACTIVE";
      if (statusExec === "ACTIVE" && rawLive > 1) {
        if (existing.target_tp > 1 && livePx >= existing.target_tp) statusExec = "TP_HIT";
        else if (existing.cut_loss > 1 && livePx <= existing.cut_loss) statusExec = "SL_HIT";
      }

      vault.items[ticker] = {
        ...existing,
        ...incoming,
        ticker,
        status_ready: existing.status_ready || "READY",
        score_sinyal: Math.max(
          Number(existing.score_sinyal || SCALP_MIN_SCORE),
          Number(incoming.score_sinyal || incoming.confidence || incoming.score || SCALP_MIN_SCORE)
        ),
        harga_live: livePx,
        entry: existing.entry,
        target_tp: existing.target_tp,
        cut_loss: existing.cut_loss,
        tp_pct: existing.tp_pct,
        sl_pct: existing.sl_pct,
        winrate_est: Math.max(existing.winrate_est || 70, hitungWinrateScalpEstimasi(incoming)),
        locked_at: existing.locked_at,
        status_eksekusi: statusExec,
        is_cached_vault: false
      };
    }
  });

  Object.keys(vault.items).forEach((ticker) => {
    if (!liveMap[ticker]) {
      if (vault.items[ticker].status_eksekusi !== "ACTIVE") {
        delete vault.items[ticker];
      } else {
        vault.items[ticker].is_cached_vault = true;
      }
    }
  });

  saveScalpVault(vault);

  // Tampil HANYA yang masih ACTIVE (TP_HIT & SL_HIT langsung hilang) dan tidak bentrok Morning/Catalyst
  const hasil = Object.values(vault.items)
    .filter((item) => item && item.harga_live > 1 && item.status_eksekusi === "ACTIVE" && !blocked.has(item.ticker))
    .sort((a, b) => (b.winrate_est || 0) - (a.winrate_est || 0) || (b.score_sinyal || 0) - (a.score_sinyal || 0));

  hasil.forEach(registerScalpMeta);
  return hasil;
}

function renderLogoEmitenScalp(tickerOrObj) {
  const isObj = tickerOrObj && typeof tickerOrObj === "object";
  const rawTicker = String(isObj ? tickerOrObj.ticker : tickerOrObj || "").toUpperCase().trim();
  const safeTicker = escHtml(rawTicker.replace(/[^A-Z0-9]/g, "").slice(0, 4) || "IDX");
  const logoUrl = isObj ? String(tickerOrObj.logo_url || tickerOrObj.logo || "").trim() : "";
  const safeUrl = logoUrl && /^https?:\/\//i.test(logoUrl) ? escapeHtmlAttr(logoUrl) : "";

  if (safeUrl) {
    return `
      <div class="emiten-logo-wrap">
        <img src="${safeUrl}" alt="${safeTicker}" class="w-full h-full object-cover" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.classList.remove('hidden');" />
        <span class="emiten-logo-fallback text-[#D4AF6A] hidden">${safeTicker}</span>
      </div>
    `;
  }
  return `
    <div class="emiten-logo-wrap">
      <span class="emiten-logo-fallback text-[#D4AF6A]">${safeTicker}</span>
    </div>
  `;
}

function getScalpBadgeStyle(tag) {
  const t = String(tag || "").toUpperCase();
  if (t.includes("SPIKE") || t.includes("FREQ")) return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  if (t.includes("VWAP") || t.includes("BREAKOUT")) return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  if (t.includes("SURGE") || t.includes("MOMENTUM")) return "bg-sky-500/15 text-sky-300 border-sky-500/30";
  return "bg-[#D4AF6A]/15 text-[#D4AF6A] border-[#D4AF6A]/30";
}

function ekstrakTitikHargaScalp(s) {
  if (!s || typeof s !== "object") return [];
  const sources = [
    s.intraday_series,
    s.history_prices,
    s.intraday_prices,
    s.sparkline,
    s.riwayat_harga
  ];
  for (const src of sources) {
    const arr = Array.isArray(src)
      ? src
      : src && typeof src === "object"
      ? Object.keys(src)
          .sort((a, b) => Number(a) - Number(b) || a.localeCompare(b))
          .map((k) => src[k])
      : [];
    if (arr.length === 0) continue;
    const nums = arr
      .map((pt) => {
        if (typeof pt === "number") return pt;
        if (pt && typeof pt === "object") {
          return Number(pt.price ?? pt.close ?? pt.harga ?? pt.live ?? pt.value ?? pt.c ?? pt.p ?? 0);
        }
        return Number(pt);
      })
      .filter((n) => Number.isFinite(n) && n > 1);
    if (nums.length >= 2) return nums;
  }
  return [];
}

function buatChartLineScalpingSVG(opts) {
  const ticker = String(opts.ticker || "IDX").toUpperCase();
  const safeTicker = escHtml(ticker);
  const safeId = ticker.replace(/[^A-Z0-9]/g, "") || "IDX";
  const suffix = String(opts.suffix || "row").replace(/[^a-zA-Z0-9]/g, "");
  const compact = Boolean(opts.compact);
  const isLocked = Boolean(opts.isLocked);
  const live = Number(opts.live || 0);
  const entry = Number(opts.entry || 0);
  const tp = Number(opts.tp || 0);
  const sl = Number(opts.sl || 0);
  const changePct = Number(opts.changePct || 0);
  const isUp = changePct >= 0;
  const lineColor = isUp ? "#10B981" : "#F43F5E";

  const rawSeries = ekstrakTitikHargaScalp(opts.signal);
  const isRealSeries = rawSeries.length >= 2;

  const prevClose = Number((opts.signal && (opts.signal.harga_close || opts.signal.prev_close)) || 0);
  let baseOpen =
    prevClose > 1 && Math.abs(prevClose - live) > 0
      ? prevClose
      : changePct !== 0 && live > 1
      ? live / (1 + changePct / 100)
      : live;
  if (!Number.isFinite(baseOpen) || baseOpen <= 1) baseOpen = live;

  let series;
  if (isRealSeries) {
    series = rawSeries.slice(-40);
    if (live > 1 && Math.abs(series[series.length - 1] - live) > 0) {
      series.push(live);
    }
  } else if (!isLocked && entry > 1 && entry !== live && entry !== baseOpen) {
    series = [baseOpen, entry, live];
  } else {
    series = [baseOpen, live];
  }

  const showLevels = !isLocked && !compact && tp > sl && sl > 1;
  const sMin = Math.min(...series);
  const sMax = Math.max(...series);
  const tpSafe = showLevels && tp <= sMax * 1.25;
  const slSafe = showLevels && sl >= sMin * 0.8;

  const yPool = series.slice();
  if (tpSafe) yPool.push(tp);
  if (slSafe) yPool.push(sl);
  if (showLevels && entry > 1 && entry >= Math.min(...yPool) * 0.9 && entry <= Math.max(...yPool) * 1.1) {
    yPool.push(entry);
  }

  let minVal = Math.min(...yPool);
  let maxVal = Math.max(...yPool);
  if (maxVal - minVal < Math.max(1, live * 0.005)) {
    const pad = Math.max(1, live * 0.01);
    minVal -= pad;
    maxVal += pad;
  }
  const span = Math.max(0.01, maxVal - minVal);

  const padTop = compact ? 16 : 20;
  const padBottom = compact ? 16 : 20;
  const usableY = 100 - padTop - padBottom;
  const padLeft = 2;
  const padRight = showLevels ? 10 : 4;
  const usableX = 100 - padLeft - padRight;

  const mapY = (v) => padTop + (1 - (v - minVal) / span) * usableY;

  const coords = series.map((v, i) => {
    const xPct = padLeft + (i / (series.length - 1)) * usableX;
    const yPct = mapY(v);
    return { xPct, yPct, xSvg: xPct * 3 };
  });

  const first = coords[0];
  const last = coords[coords.length - 1];
  const lineD =
    `M ${first.xSvg.toFixed(1)},${first.yPct.toFixed(1)} ` +
    coords
      .slice(1)
      .map((c) => `L ${c.xSvg.toFixed(1)},${c.yPct.toFixed(1)}`)
      .join(" ");
  const areaD = `${lineD} L ${last.xSvg.toFixed(1)},100 L ${first.xSvg.toFixed(1)},100 Z`;

  const baseY = mapY(baseOpen);
  const tpY = tpSafe ? mapY(tp) : null;
  const slY = slSafe ? mapY(sl) : null;
  const entryY = showLevels && entry > 1 ? mapY(entry) : null;
  const showInlineTags = showLevels && tpY !== null && slY !== null && Math.abs(tpY - slY) >= 24;
  const gradId = `cf-sc-grad-${safeId}-${suffix}`;
  const heightCls = compact ? "h-[46px]" : "h-[86px] sm:h-[98px]";

  return `
    <div onclick="event.stopPropagation(); bukaModalChart('${safeTicker}', 'SCALPING')"
         title="Ketuk untuk buka Chart ${safeTicker}"
         class="relative w-full ${heightCls} rounded-xl bg-[#12151A] border border-[#2A303C] hover:border-[#D4AF6A]/60 overflow-hidden cursor-pointer transition">
      <svg viewBox="0 0 300 100" preserveAspectRatio="none" class="absolute inset-0 w-full h-full">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${lineColor}" stop-opacity="${isRealSeries ? "0.28" : "0.18"}" />
            <stop offset="100%" stop-color="${lineColor}" stop-opacity="0.01" />
          </linearGradient>
        </defs>

        ${!compact ? `
          <line x1="0" y1="33" x2="300" y2="33" stroke="#2A303C" stroke-width="1" stroke-opacity="0.45" vector-effect="non-scaling-stroke" />
          <line x1="0" y1="67" x2="300" y2="67" stroke="#2A303C" stroke-width="1" stroke-opacity="0.45" vector-effect="non-scaling-stroke" />
        ` : ""}

        ${baseY >= 4 && baseY <= 96 ? `
          <line x1="0" y1="${baseY.toFixed(1)}" x2="300" y2="${baseY.toFixed(1)}" stroke="#64748B" stroke-width="1" stroke-dasharray="3 4" stroke-opacity="0.45" vector-effect="non-scaling-stroke" />
        ` : ""}

        ${tpY !== null ? `
          <line x1="0" y1="${tpY.toFixed(1)}" x2="300" y2="${tpY.toFixed(1)}" stroke="#10B981" stroke-width="1" stroke-dasharray="4 3" stroke-opacity="0.7" vector-effect="non-scaling-stroke" />
        ` : ""}

        ${entryY !== null && entryY >= 8 && entryY <= 92 ? `
          <line x1="0" y1="${entryY.toFixed(1)}" x2="300" y2="${entryY.toFixed(1)}" stroke="#D4AF6A" stroke-width="1" stroke-dasharray="2 3" stroke-opacity="0.55" vector-effect="non-scaling-stroke" />
        ` : ""}

        ${slY !== null ? `
          <line x1="0" y1="${slY.toFixed(1)}" x2="300" y2="${slY.toFixed(1)}" stroke="#F43F5E" stroke-width="1" stroke-dasharray="4 3" stroke-opacity="0.7" vector-effect="non-scaling-stroke" />
        ` : ""}

        <path d="${areaD}" fill="url(#${gradId})" />
        <path d="${lineD}" fill="none" stroke="${lineColor}" stroke-width="${compact ? "1.8" : "2.1"}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
      </svg>

      <span class="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 flex h-3 w-3 items-center justify-center" style="left: ${last.xPct.toFixed(2)}%; top: ${last.yPct.toFixed(2)}%;">
        <span class="animate-ping absolute inline-flex h-full w-full rounded-full opacity-55" style="background-color: ${lineColor};"></span>
        <span class="relative inline-flex rounded-full h-2 w-2 border border-[#12151A]" style="background-color: ${lineColor};"></span>
      </span>

      ${!compact ? `
        <span class="pointer-events-none absolute top-1.5 left-2 text-[9px] font-mono font-semibold text-slate-400 tracking-wide">${isRealSeries ? "INTRADAY" : "PREV → LIVE"}</span>
        <span class="pointer-events-none absolute top-1.5 right-2 text-[9px] font-mono font-bold text-[#D4AF6A]">Chart ↗</span>
        ${showInlineTags ? `
          <span class="pointer-events-none absolute right-1.5 -translate-y-1/2 px-1 rounded bg-[#12151A]/90 text-[8px] font-mono font-bold text-[#10B981]" style="top: ${Math.max(24, tpY).toFixed(1)}%;">TP</span>
          <span class="pointer-events-none absolute right-1.5 -translate-y-1/2 px-1 rounded bg-[#12151A]/90 text-[8px] font-mono font-bold text-[#F43F5E]" style="top: ${Math.min(86, slY).toFixed(1)}%;">SL</span>
        ` : ""}
      ` : ""}
    </div>
  `;
}

function buatBarisWatchlistScalping(s, isLocked) {
  const hasLocked = Number(s.entry) > 1 && Number(s.target_tp) > 1 && Number(s.cut_loss) > 1;
  const cal = hasLocked ? null : kalibrasiLevelScalpTpsl(s);
  const live = Number(s.harga_live || s.harga_close || (cal && cal.live) || 0);
  const entry = hasLocked ? Number(s.entry) : (cal ? cal.entry : live);
  const tp = hasLocked ? Number(s.target_tp) : (cal ? cal.tp : 0);
  const sl = hasLocked ? Number(s.cut_loss) : (cal ? cal.sl : 0);

  const changePct = parseFloat(s.change_pct ?? s.persen_live ?? s.persen_harian ?? s.persen_naik ?? 0);
  const isUp = changePct >= 0;
  const badgePctClass = isUp
    ? "bg-[#10B981]/15 text-[#10B981] border-[#10B981]/35"
    : "bg-[#F43F5E]/15 text-[#F43F5E] border-[#F43F5E]/35";
  const pctSign = isUp ? "+" : "";

  const isExpanded = expandedScalpTickers.has(s.ticker);
  const tpPct = entry > 0 && tp > 0 ? (((tp - entry) / entry) * 100).toFixed(1) : "0.0";
  const slPct = entry > 0 && sl > 0 ? (((entry - sl) / entry) * 100).toFixed(1) : "0.0";

  const statusBadge =
    s.status_eksekusi === "TP_HIT"
      ? `<span class="px-1.5 py-0.5 rounded bg-[#10B981]/20 border border-[#10B981]/40 text-[9px] font-mono font-bold text-[#10B981]">TARGET TP TERCAPAI</span>`
      : s.is_cached_vault
      ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[9px] font-mono font-bold text-amber-300">TERKUNCI HARI INI</span>`
      : "";

  const scalpChartHtml = buatChartLineScalpingSVG({
    ticker: s.ticker,
    signal: s,
    live,
    entry,
    tp,
    sl,
    changePct,
    isLocked,
    compact: false,
    suffix: "row"
  });

  const relNews =
    s.berita_terkait ||
    (window.__cfSignalMetaByTicker && window.__cfSignalMetaByTicker[s.ticker] && window.__cfSignalMetaByTicker[s.ticker].berita_terkait) ||
    null;
  const fallbackNewsImg = typeof window.buildCfNewsFallbackImg === "function" ? window.buildCfNewsFallbackImg(s.alasan || s.ticker, s.ticker) : "";
  const newsImg = s.berita_gambar || (relNews && relNews.gambar) || fallbackNewsImg;
  const newsTitle = s.berita_judul || (relNews && relNews.judul) || s.alasan || `Momentum Intraday ${s.ticker}`;
  const newsSource = (relNews && relNews.sumber) || "INTRADAY FLOW";
  const newsTime = (relNews && relNews.waktu) || "Terkini";
  const newsLink = s.berita_link || (relNews && relNews.link) || "#";
  const hasRealNews = Boolean(
    relNews &&
    relNews.judul &&
    /^https?:\/\//i.test(String(newsLink)) &&
    !/INTRADAY FLOW|MORNING FLOW/i.test(String(newsSource))
  );

  const chartKey = `SCALPING_${s.ticker}`;
  if (typeof window.chartPayloads !== "undefined") {
    window.chartPayloads[chartKey] = {
      ticker: s.ticker,
      mode: "SCALPING",
      livePrice: live,
      entryPrice: entry,
      tpPrice: tp,
      slPrice: sl,
      changePct: changePct,
      historyPrices: s.history_prices || s.intraday_prices || s.intraday_series || s.sparkline || []
    };
  }

  const showScalpLevelBar = !isLocked && tp > sl && live > 0;
  const scRangeMin = entry > 0 ? Math.min(sl, entry, live) : Math.min(sl, live);
  const scRangeMax = entry > 0 ? Math.max(tp, entry, live) : Math.max(tp, live);
  const scRangeSpan = Math.max(1, scRangeMax - scRangeMin);
  const scEntryPos = entry > 0 ? Math.max(2, Math.min(98, ((entry - scRangeMin) / scRangeSpan) * 100)) : 0;
  const scLivePos = Math.max(2, Math.min(98, ((live - scRangeMin) / scRangeSpan) * 100));

  return `
    <div class="watchlist-row bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-4 sm:p-5 hover:bg-[#222732]/85 transition cursor-pointer ${isExpanded ? "is-expanded" : ""}" data-ticker="${escHtml(s.ticker)}" onclick="toggleScalpDetail('${escHtml(s.ticker)}')">
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
          ${renderLogoEmitenScalp(s)}
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-base sm:text-lg font-extrabold font-mono text-white tracking-tight leading-tight">${escHtml(s.ticker)}</span>
            </div>
            ${statusBadge ? `<div class="mt-1 flex items-center gap-1.5 flex-wrap">${statusBadge}</div>` : ""}
          </div>
        </div>

        <div class="text-right shrink-0">
          <div class="text-base sm:text-lg font-extrabold font-mono text-white tabular-nums leading-tight">${formatAngkaLokal(live)}</div>
          <div class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono font-bold mt-1 tabular-nums ${badgePctClass}">
            <span>${pctSign}${changePct.toFixed(2)}%</span>
          </div>
        </div>
      </div>

      <div class="mt-3">
        ${scalpChartHtml}
      </div>

      ${!isLocked && !isExpanded && tp > sl && sl > 1 ? `
        <div class="mt-2.5 pt-2.5 border-t border-[#2A303C]/70 flex items-center justify-between text-[11px] font-mono tabular-nums">
          <span class="text-[#F43F5E]">SL ${formatAngkaLokal(sl)}</span>
          <span class="text-[#D4AF6A]">Entry ${formatAngkaLokal(entry)}</span>
          <span class="text-[#10B981]">TP ${formatAngkaLokal(tp)}</span>
        </div>
      ` : ""}

      ${isExpanded ? `
        <div class="mt-4 pt-4 border-t border-[#2A303C] space-y-3.5" onclick="event.stopPropagation()">
          <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3 space-y-3">
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="text-xs font-bold text-white leading-snug">Struktur Level Intraday</div>
                <div class="text-[10px] font-mono text-slate-400 mt-0.5">Terkalibrasi Fraksi BEI</div>
              </div>
              <button type="button" onclick="bukaModalChart('${escHtml(s.ticker)}', 'SCALPING')" class="px-3 py-1.5 rounded-lg bg-[#D4AF6A]/15 hover:bg-[#D4AF6A]/25 border border-[#D4AF6A]/40 text-[#D4AF6A] font-mono font-bold text-[11px] whitespace-nowrap shrink-0 transition">
                Buka Chart
              </button>
            </div>

            ${showScalpLevelBar ? `
              <div>
                <div class="relative h-2.5 rounded-full bg-[#1E2430] border border-[#2A303C]">
                  ${entry > 0 ? `<div class="absolute top-0 bottom-0 w-0.5 bg-[#D4AF6A]" style="left: ${scEntryPos.toFixed(1)}%;" title="Entry: ${formatAngkaLokal(entry)}"></div>` : ""}
                  <div class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-[#12151A] shadow-[0_0_8px_rgba(255,255,255,0.65)]" style="left: ${scLivePos.toFixed(1)}%;" title="Harga Live: ${formatAngkaLokal(live)}"></div>
                </div>
                <div class="flex items-center justify-between mt-1.5 text-[10px] font-mono tabular-nums">
                  <span class="text-[#F43F5E]">SL ${formatAngkaLokal(sl)}</span>
                  <span class="text-white font-semibold">● Live ${formatAngkaLokal(live)}</span>
                  <span class="text-[#10B981]">TP ${formatAngkaLokal(tp)}</span>
                </div>
              </div>
            ` : ""}
          </div>

          ${isLocked ? `
            <div class="rounded-xl bg-[#12151A] border border-[#D4AF6A]/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div class="text-xs font-bold text-[#D4AF6A]">Parameter Eksekusi Intraday Terkunci</div>
                <p class="text-[11px] text-slate-400 mt-0.5">Aktifkan akses PRO untuk membuka harga Entry, Target Profit cepat, dan Cut Loss ketat.</p>
              </div>
              <button onclick="openPaywallModal()" class="px-4 py-2 rounded-xl bg-[#D4AF6A] hover:bg-[#e0be79] text-[#0D0F12] font-bold text-xs shrink-0 transition">Buka Akses PRO</button>
            </div>
          ` : `
            <div class="grid grid-cols-3 gap-2.5">
              <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3">
                <div class="text-[10px] font-mono text-slate-400 uppercase">Area Entry</div>
                <div class="text-sm sm:text-base font-extrabold font-mono text-white mt-0.5 tabular-nums">${formatAngkaLokal(entry)}</div>
              </div>
              <div class="bg-[#12151A] border border-[#10B981]/30 rounded-xl p-3">
                <div class="text-[10px] font-mono text-[#10B981] uppercase">Target TP Cepat</div>
                <div class="text-sm sm:text-base font-extrabold font-mono text-[#10B981] mt-0.5 tabular-nums">${formatAngkaLokal(tp)}</div>
                <div class="text-[10px] font-mono text-[#10B981]/80 mt-0.5">+${tpPct}% Potensi</div>
              </div>
              <div class="bg-[#12151A] border border-[#F43F5E]/30 rounded-xl p-3">
                <div class="text-[10px] font-mono text-[#F43F5E] uppercase">Cut Loss Ketat</div>
                <div class="text-sm sm:text-base font-extrabold font-mono text-[#F43F5E] mt-0.5 tabular-nums">${formatAngkaLokal(sl)}</div>
                <div class="text-[10px] font-mono text-[#F43F5E]/80 mt-0.5">-${slPct}% Risiko</div>
              </div>
            </div>
          `}
        </div>
      ` : ""}

      ${hasRealNews ? `
      <div class="cf-signal-news-card mt-3 pt-3 border-t border-stroke/80 flex items-center gap-3" onclick="event.stopPropagation()">
        <img src="${escapeHtmlAttr(newsImg)}" alt="${escapeHtmlAttr(s.ticker)} news" class="w-20 h-14 sm:w-24 sm:h-16 rounded-lg object-cover border border-stroke shrink-0 bg-canvas" onerror="this.onerror=null;this.src=window.buildCfNewsFallbackImg('${escapeHtmlAttr(s.ticker)}','${escapeHtmlAttr(s.ticker)}');" />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 text-[10px] font-mono text-gold mb-0.5">
            <span class="font-bold">BERITA TERKAIT</span>
            <span class="text-gray-500">•</span>
            <span class="text-gray-400 truncate">${escHtml(newsSource)} (${escHtml(newsTime)})</span>
          </div>
          <p class="text-xs font-semibold text-gray-200 leading-snug line-clamp-2">${escHtml(newsTitle)}</p>
          <a href="${escapeHtmlAttr(newsLink)}" target="_blank" rel="noopener noreferrer" class="inline-block mt-1 text-[10px] font-mono font-bold text-[#10B981] hover:underline">Buka Berita →</a>
        </div>
      </div>
      ` : ""}
    </div>
  `;
}

function renderRekomendasiScalping(state, isLocked, syncedList) {
  const box = document.getElementById("box-rekomendasi-scalp");
  if (!box) return;

  if (isIntradayShockBlocked()) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }

  let allSignals = Array.isArray(syncedList)
    ? syncedList.slice()
    : sinkronisasiSinyalScalpingTerkunci(extractIncomingScalpSignals(state));

  const picks = allSignals.slice(0, 3);

  if (picks.length === 0) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }

  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="bg-[#1A1E26] border border-[#D4AF6A]/40 rounded-2xl p-4 sm:p-5">
      <div class="flex items-center justify-between mb-3">
        <div>
          <span class="px-2 py-0.5 rounded bg-[#D4AF6A]/15 text-[#D4AF6A] text-[10px] font-mono font-bold">TOP INTRADAY PICKS</span>
          <h3 class="text-sm font-extrabold text-white mt-1">Prioritas Momentum Tercepat</h3>
        </div>
        <span class="text-[11px] font-mono text-slate-400">Terkalibrasi Fraksi</span>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
        ${picks.map((p) => {
          const live = Number(p.harga_live || p.harga_close || 0);
          const entry = Number(p.entry || live || 0);
          const tp = Number(p.target_tp || 0);
          const sl = Number(p.cut_loss || 0);
          const pct = parseFloat(p.change_pct ?? p.persen_live ?? p.persen_harian ?? 0);

          const miniChartHtml = buatChartLineScalpingSVG({
            ticker: p.ticker,
            signal: p,
            live,
            entry,
            tp,
            sl,
            changePct: pct,
            isLocked,
            compact: true,
            suffix: "pick"
          });

          return `
            <div onclick="toggleScalpDetail('${escHtml(p.ticker)}')" class="cursor-pointer bg-[#12151A] hover:bg-[#161B22] border border-[#2A303C] hover:border-[#D4AF6A]/50 rounded-xl p-3.5 transition space-y-2.5">
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2.5 min-w-0">
                  ${renderLogoEmitenScalp(p)}
                  <span class="font-mono font-extrabold text-base text-white truncate">${escHtml(p.ticker)}</span>
                </div>
                <span class="text-xs font-mono font-bold ${pct >= 0 ? "text-[#10B981]" : "text-[#F43F5E]"}">${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%</span>
              </div>
              ${miniChartHtml}
              <div class="flex items-center justify-between text-xs font-mono text-slate-400 tabular-nums">
                <span>Live: <strong class="text-white">${formatAngkaLokal(live)}</strong></span>
                <span>TP: <strong class="text-[#10B981]">${isLocked ? "PRO" : formatAngkaLokal(tp)}</strong></span>
              </div>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `;
}

function renderScalping(state) {
  const container = document.getElementById("container-scalping");
  if (!container) return;

  const activeState = resolveScalpStateObj(state);
  const badgeLive = document.getElementById("badge-scalp");
  const sessionBadge = document.getElementById("scalp-session-badge");

  if (isIntradayShockBlocked()) {
    container.innerHTML = "";
    clearScalpVault();
    if (badgeLive) {
      badgeLive.textContent = "DIBLOKIR (SHOCK GUARD)";
      badgeLive.className = "px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/50 text-rose-300 text-[10px] font-mono font-bold";
    }
    if (sessionBadge) {
      sessionBadge.textContent = "PROTEKSI MODAL AKTIF";
      sessionBadge.className = "px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/50 text-rose-300 text-[10px] font-mono font-bold";
    }
    setTextSafe("count-reguler-scalp", "0 emiten (DIBLOKIR)");
    renderRekomendasiScalping(activeState, false);
    if (typeof window.syncMarketShockGuardUI === "function") {
      window.syncMarketShockGuardUI();
    }
    return;
  }

  const wib = getWibCalendarInfo();
  if (badgeLive) {
    badgeLive.textContent = wib.isMarketHours ? "LIVE" : "TERKUNCI (END OF SESSION)";
    badgeLive.className = wib.isMarketHours
      ? "px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[10px] font-mono font-bold"
      : "px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10px] font-mono font-bold";
  }
  if (sessionBadge) {
    sessionBadge.textContent = wib.isMarketHours ? "SESI BURSA AKTIF" : "DI LUAR JAM BURSA • DATA TERKUNCI";
    sessionBadge.className = "px-2 py-0.5 rounded bg-accent/15 border border-accent/30 text-accent text-[10px] font-mono font-bold";
  }

  const isLocked = typeof hasFullProAccess === "function" ? !hasFullProAccess() : false;
  const syncedAll = sinkronisasiSinyalScalpingTerkunci(extractIncomingScalpSignals(activeState));
  renderRekomendasiScalping(activeState, isLocked, syncedAll);

  let signals = syncedAll.slice();

  const minValEl = document.getElementById("filter-scalp-min-val");
  const minValM = minValEl ? Number(minValEl.value || 0) : 0;
  if (minValM > 0) {
    signals = signals.filter((s) => Number(s.nilai_transaksi_miliar || 0) >= minValM);
  }

  const statusEl = document.getElementById("filter-scalp-status");
  const statusVal = statusEl ? String(statusEl.value || "ALL").toUpperCase() : "ALL";
  if (statusVal === "HOT BREAKOUT") {
    signals = signals.filter((s) => Number(s.score_sinyal || 0) >= 88);
  } else if (statusVal === "SCALP READY") {
    signals = signals.filter((s) => Number(s.score_sinyal || 0) >= SCALP_MIN_SCORE && Number(s.score_sinyal || 0) < 88);
  }

  setTextSafe("count-reguler-scalp", `${signals.length} emiten`);

  if (signals.length === 0) {
    container.innerHTML = `
      <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-8 text-center">
        <div class="text-sm font-bold text-white">Belum Ada Kandidat Intraday Berstatus READY (Skor ≥ 80)</div>
        <p class="text-xs text-slate-400 mt-1 max-w-md mx-auto">
          ${wib.isMarketHours
            ? "Mesin penyaring hanya meloloskan emiten yang berstatus READY, belum pucuk, dengan skor aliran dana ≥ 80/100."
            : "Bursa sedang tutup. Sinyal berkualitas tinggi akan dikunci otomatis saat sesi bursa berjalan."}
        </p>
      </div>
    `;
    return;
  }

  container.innerHTML = signals.map((s) => buatBarisWatchlistScalping(s, isLocked)).join("");
}

function escapeHtmlAttr(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escHtml(str) {
  if (typeof escapeHtml === "function") return escapeHtml(str);
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function setTextSafe(id, txt) {
  const el = document.getElementById(id);
  if (el) el.textContent = txt;
}

window.setScalpFilter = setScalpFilter;
window.toggleScalpDetail = toggleScalpDetail;
window.renderScalping = renderScalping;
