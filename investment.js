/* =========================================================
   CypherFlow — STAR GROUP | Modul Screener Catalyst & Accum (investment.js)
   Penyaringan Katalis Korporasi & Akumulasi Smart Money (Insider & KSEI,
   Akuisisi, Rights Issue, Pertumbuhan EPS), Persistent Lock, & Salin Parameter
   ========================================================= */

const INV_LOCK_STORAGE_KEY = "cypherflow_locked_investment_v1";
const INV_LEGACY_STORAGE_KEY = "callyou_locked_investment_v1";
const INV_MAX_HOLD_MS = 180 * 24 * 60 * 60 * 1000;
const INV_CLOSED_RETENTION_MS = 24 * 60 * 60 * 1000;
let memoryLockedInvestmentMap = {};

function normalisasiListInvestment(rawSource) {
  if (Array.isArray(rawSource)) return rawSource.filter(Boolean);
  if (rawSource && typeof rawSource === "object") {
    return Object.entries(rawSource)
      .map(([key, val]) => {
        if (!val || typeof val !== "object") return null;
        return {
          ...val,
          ticker: String(val.ticker || key || "").trim().toUpperCase()
        };
      })
      .filter((item) => item && item.ticker);
  }
  return [];
}

function bacaVaultInvestment() {
  try {
    const rawNew = localStorage.getItem(INV_LOCK_STORAGE_KEY);
    const rawLegacy = localStorage.getItem(INV_LEGACY_STORAGE_KEY);
    const raw = rawNew || rawLegacy;
    if (!raw) return { ...memoryLockedInvestmentMap };

    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      memoryLockedInvestmentMap = parsed;
      // Migrasi otomatis dari legacy key ke key baru agar tidak hilang
      if (!rawNew && rawLegacy) {
        try {
          localStorage.setItem(INV_LOCK_STORAGE_KEY, JSON.stringify(parsed));
        } catch (e) {}
      }
      return { ...parsed };
    }
  } catch (e) {}
  return { ...memoryLockedInvestmentMap };
}

function simpanVaultInvestment(mapObj) {
  memoryLockedInvestmentMap = { ...mapObj };
  try {
    localStorage.setItem(INV_LOCK_STORAGE_KEY, JSON.stringify(mapObj));
  } catch (e) {}
}

function sinkronisasiKandidatInvestmentTerkunci(serverList = []) {
  const now = Date.now();
  const vault = bacaVaultInvestment();
  const safeServerList = normalisasiListInvestment(serverList);

  safeServerList.forEach((rawItem) => {
    const ticker = String(rawItem?.ticker || "").trim().toUpperCase();
    if (!ticker) return;

    const existing = vault[ticker];
    const wasHigh = String(existing?.status_kelayakan || "").toUpperCase().includes("HIGH");
    const nowHigh = String(rawItem?.status_kelayakan || "").toUpperCase().includes("HIGH");

    vault[ticker] = {
      ...(existing || {}),
      ...rawItem,
      ticker,
      status_kelayakan: (wasHigh || nowHigh)
        ? (nowHigh ? rawItem.status_kelayakan : existing.status_kelayakan)
        : (rawItem.status_kelayakan || existing?.status_kelayakan || "ACCUMULATE WATCH"),
      tanggal_call: existing?.tanggal_call || rawItem.tanggal_call || investmentState?.tanggal_bursa || "-",
      jam_call: existing?.jam_call || rawItem.jam_call || (typeof formatWaktuWIB === "function" ? formatWaktuWIB(investmentState?.updated_at) : "-"),
      locked_since_ms: existing?.locked_since_ms || now,
      last_seen_server_ms: now,
      is_locked_vault: true
    };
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

    const merged = typeof getMergedLiveSignal === "function"
      ? getMergedLiveSignal(baseItem, "INVESTMENT")
      : { ...baseItem };

    const livePx = Number(merged.harga_live || merged.harga_close || 0);
    const tp50 = Number(merged.target_tp_50 || 0);
    const slPx = Number(merged.batas_invalidasi_sl || 0);

    let liveStatus = String(merged.status_live_tpsl || baseItem.status_live_tpsl || "").toUpperCase();
    if (liveStatus !== "HIT TP" && liveStatus !== "HIT SL" && livePx > 0) {
      if (tp50 > 0 && livePx >= tp50) {
        liveStatus = "HIT TP";
      } else if (slPx > 0 && livePx <= slPx) {
        liveStatus = "HIT SL";
      }
    }

    if (liveStatus === "HIT TP" || liveStatus === "HIT SL") {
      merged.status_live_tpsl = liveStatus;
      if (!baseItem.closed_at_ms) {
        vault[ticker] = {
          ...baseItem,
          status_live_tpsl: liveStatus,
          closed_at_ms: now
        };
        hasVaultMutation = true;
      }
      const closedAge = now - (vault[ticker].closed_at_ms || now);
      if (closedAge > INV_CLOSED_RETENTION_MS) {
        delete vault[ticker];
        hasVaultMutation = true;
        return;
      }
    } else {
      const holdAge = now - (baseItem.locked_since_ms || now);
      if (holdAge > INV_MAX_HOLD_MS) {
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
    simpanVaultInvestment(vault);
  }

  return activeResults.sort((a, b) => {
    const aHigh = String(a.status_kelayakan || "").toUpperCase().includes("HIGH") ? 1 : 0;
    const bHigh = String(b.status_kelayakan || "").toUpperCase().includes("HIGH") ? 1 : 0;
    if (bHigh !== aHigh) return bHigh - aHigh;
    return Number(b.skor_multibagger || 0) - Number(a.skor_multibagger || 0);
  });
}

function getDaftarInvestmentAktif() {
  const listRaw = normalisasiListInvestment(investmentState?.daftar_investment);
  return sinkronisasiKandidatInvestmentTerkunci(listRaw);
}

function buatBarisWatchlistInvestment(item, idx) {
  const isHigh = String(item.status_kelayakan || "").toUpperCase().includes("HIGH");
  const isHitTp = item.status_live_tpsl === "HIT TP" || item.status_live_tpsl === "CAPAI TARGET";
  const isHitSl = item.status_live_tpsl === "HIT SL" || item.status_live_tpsl === "BATAS RISIKO";

  const rowKey = `inv_main_${item.ticker}`;
  const chartKey = `inv_chart_${item.ticker}_${idx}`;
  const isOpenDetail = typeof expandedCards !== "undefined" && expandedCards.has(rowKey);

  const livePx = Number(item.harga_live || item.harga_close || 0);
  const closePrev = Number(item.harga_close || livePx);
  const diffNominal = closePrev > 0 && livePx > 0 ? Math.round(livePx - closePrev) : 0;

  let livePct = Number(item.persen_live ?? 0);
  if (livePx > 0 && closePrev > 0 && livePx !== closePrev && livePct === 0) {
    livePct = Number((((livePx - closePrev) / closePrev) * 100).toFixed(2));
  } else if (livePct === 0 && typeof item.persen_naik === "number" && item.persen_naik !== 0) {
    livePct = item.persen_naik;
  }

  const isUp = livePct > 0;
  const isDown = livePct < 0;
  const priceTrendColor = isHitSl || isDown ? "text-rose-400" : isUp || isHitTp ? "text-[#10B981]" : "text-slate-400";
  const arrowIcon = isHitSl || isDown ? "▼" : isUp || isHitTp ? "▲" : "";

  const skorMultibagger = item.skor_multibagger || 75;
  const pillClass = isHitTp
    ? "watchlist-pill bg-emerald-950/70 text-[#10B981] border border-emerald-500/45"
    : isHitSl
    ? "watchlist-pill watchlist-pill-risk"
    : !isHigh
    ? "watchlist-pill watchlist-pill-warn"
    : "watchlist-pill bg-[#1F1D18] text-[#D4AF6A] border border-[#3E3524]";

  const pillLabel = isHitTp
    ? "✓ CAPAI TARGET"
    : isHitSl
    ? "✕ BATAS RISIKO"
    : isHigh
    ? `⚡ CATALYST • ${skorMultibagger}`
    : `ACCUM • ${skorMultibagger}`;

  const logoHtml = typeof renderLogoEmiten === "function"
    ? renderLogoEmiten(item.ticker, "md")
    : `<div class="emiten-logo-wrap"><span class="emiten-logo-fallback text-[#D4AF6A]">${escapeHtmlAttr(item.ticker)}</span></div>`;

  const namaEmiten = typeof getNamaEmiten === "function"
    ? getNamaEmiten(item.ticker, item.nama_perusahaan)
    : (item.nama_perusahaan || item.label_pilar || "Katalis Korporasi");

  const series = item.riwayat_harga || null;
  const intradaySeries = item.intraday_series || item.series_intraday || null;
  const chartTone = isHitSl || livePct < -0.5 ? "rose" : "gold";

  const sparklinePayload = {
    ticker: item.ticker,
    strategyType: "INVESTMENT",
    sinyal: item.status_kelayakan,
    badge: pillLabel,
    subtitle: `${item.label_pilar || "Katalis Korporasi"} • ${item.horizon_estimasi || "2 - 6 Bulan"}`,
    close: item.harga_close,
    live: livePx,
    open: item.harga_open || 0,
    pct: livePct,
    entry: item.area_akumulasi_max || item.harga_close,
    tp: item.target_tp_50,
    sl: item.batas_invalidasi_sl,
    reason: item.katalis_korporasi || "-",
    series,
    intradaySeries
  };

  const sparklineHtml = typeof buatWatchlistSparklineSVG === "function"
    ? buatWatchlistSparklineSVG(chartKey, {
        ticker: item.ticker,
        price: livePx,
        pct: livePct,
        tone: chartTone,
        series,
        intradaySeries,
        signalPayload: sparklinePayload
      })
    : (typeof buatChartSinyalSVG === "function"
        ? buatChartSinyalSVG(chartKey, {
            ticker: item.ticker,
            price: livePx,
            pct: livePct,
            tone: chartTone,
            compact: true,
            series,
            intradaySeries,
            signalPayload: sparklinePayload
          })
        : "");

  const ret1mStr = typeof item.ret_1m_pct === "number"
    ? `<span class="${item.ret_1m_pct >= 0 ? 'text-[#10B981]' : 'text-rose-400'} font-bold">${item.ret_1m_pct >= 0 ? '+' : ''}${item.ret_1m_pct}%</span>`
    : `<span class="text-slate-400">-</span>`;
  const ret3mStr = typeof item.ret_3m_pct === "number"
    ? `<span class="${item.ret_3m_pct >= 0 ? 'text-[#10B981]' : 'text-rose-400'} font-bold">${item.ret_3m_pct >= 0 ? '+' : ''}${item.ret_3m_pct}%</span>`
    : `<span class="text-slate-400">-</span>`;

  const insiderTokoh = String(item.insider_tokoh || "").trim();
  const insiderKategori = String(item.insider_kategori || "").toUpperCase();
  const insiderRoleLabel = insiderKategori === "INSIDER_KSEI_VALUE"
    ? "INSIDER KSEI (>5%)"
    : insiderKategori === "PENGENDALI_KONGLOMERASI"
    ? "PENGENDALI GRUP"
    : insiderKategori === "ANALIS_FUNDAMENTAL_PUBLIK"
    ? "KATALIS TOKOH"
    : "SMART MONEY";

  const insiderBadgeHtml = insiderTokoh
    ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[10px] font-mono font-bold text-amber-300">
        ★ ${escapeHtmlAttr(insiderTokoh)}
       </span>`
    : "";

  const pucukWarningHtml = item.warning_pucuk
    ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-[10px] font-mono font-bold text-rose-300">
        ⚠ NAIK >35% (1B)
       </span>`
    : "";

  const insiderBoxHtml = insiderTokoh
    ? `<div class="pt-1.5 border-t border-stroke">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-mono uppercase tracking-wider text-amber-300 font-bold">Jejak Insider / Tokoh</span>
          <span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25">${insiderRoleLabel}</span>
        </div>
        <p class="text-[11px] text-slate-200 leading-relaxed mt-0.5">${escapeHtmlAttr(item.insider_catatan || `${insiderTokoh} tercatat terkait pada emiten ini dengan dukungan fundamental & likuiditas terjaga.`)}</p>
      </div>`
    : "";

  const akumMin = formatAngkaLokal(item.area_akumulasi_min || item.harga_close);
  const akumMax = formatAngkaLokal(item.area_akumulasi_max || item.harga_close);
  const callDateTag = item.tanggal_call && item.tanggal_call !== "-" ? `Data ${item.tanggal_call}` : "Locked";

  return `
    <div class="watchlist-row">
      <div onclick="toggleDetailEmiten('${escapeHtmlAttr(rowKey)}')" class="watchlist-row-main">
        <div class="flex items-center gap-3 min-w-0">
          ${logoHtml}
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-sm sm:text-base font-extrabold font-mono text-white tracking-tight">${escapeHtmlAttr(item.ticker)}</span>
              <span class="${pillClass}">${pillLabel}</span>
              ${insiderTokoh ? `<span class="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px] font-mono font-bold">★</span>` : ""}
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
            <span>${Math.abs(diffNominal).toLocaleString("id-ID")} (${formatPersenDinamis(livePct)})</span>
          </div>
        </div>
      </div>

      <div class="px-4 sm:px-5 pb-2.5 flex items-center justify-between gap-2 flex-wrap text-[10px] sm:text-[11px] font-mono text-slate-400">
        <div class="flex items-center gap-2 sm:gap-3 flex-wrap">
          <span>Zona <strong class="text-white">${akumMin}–${akumMax}</strong></span>
          <span class="text-slate-600">•</span>
          <span>Res <strong class="text-[#10B981]">${formatAngkaLokal(item.target_tp_50)}</strong></span>
          <span class="text-slate-600">•</span>
          <span>Risiko <strong class="text-rose-400">${formatAngkaLokal(item.batas_invalidasi_sl)}</strong></span>
          <span class="hidden sm:inline text-slate-600">•</span>
          <span class="hidden sm:inline text-slate-300">${escapeHtmlAttr(item.horizon_estimasi || "2 - 6 Bulan")}</span>
        </div>
        <div class="flex items-center gap-2.5">
          <button type="button" onclick="bukaModalChartByKey('${escapeHtmlAttr(chartKey)}')" class="text-[#D4AF6A] font-bold hover:underline">Peta Level ⤢</button>
          <button type="button" onclick="toggleDetailEmiten('${escapeHtmlAttr(rowKey)}')" class="text-slate-300 hover:text-white font-semibold">
            ${isOpenDetail ? "Tutup ▲" : "Detail ▼"}
          </button>
        </div>
      </div>

      <div class="${isOpenDetail ? 'px-4 sm:px-5 pb-4 pt-2 border-t border-stroke/70 bg-canvas/55 space-y-3 animate-card' : 'hidden'}">
        <div class="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2 py-0.5 rounded-full bg-[#1F1D18] border border-[#3E3524] text-[#D4AF6A]">🔒 ${escapeHtmlAttr(callDateTag)}</span>
            <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-slate-200">${escapeHtmlAttr(item.label_pilar || "Katalis Korporasi")}</span>
            <span class="px-2 py-0.5 rounded-full bg-emerald-950/60 border border-emerald-500/35 text-[#10B981]">Proyeksi 1: ${formatIdr(item.target_tp_25)}</span>
            ${item.target_multibagger ? `<span class="px-2 py-0.5 rounded-full bg-[#1F1D18] border border-[#3E3524] text-[#D4AF6A]">Ekstensi: ${formatIdr(item.target_multibagger)}</span>` : ""}
            <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-slate-300">1B ${ret1mStr} • 3B ${ret3mStr}</span>
            ${insiderBadgeHtml}
            ${pucukWarningHtml}
          </div>
          <span class="text-[10px] text-slate-400">Horizon: ${escapeHtmlAttr(item.horizon_estimasi || "2 - 6 Bulan")}</span>
        </div>

        <div class="bg-surface border border-stroke px-3.5 py-3 rounded-xl space-y-2">
          <div>
            <div class="flex items-center justify-between gap-2">
              <span class="text-[10px] font-mono uppercase tracking-wider text-[#D4AF6A] font-bold">Katalis Korporasi & EPS</span>
              <span class="text-[9px] font-mono text-slate-400">${escapeHtmlAttr(item.eps_status || "")}</span>
            </div>
            <p class="text-xs text-slate-200 leading-relaxed mt-0.5">${item.katalis_korporasi || "-"}</p>
          </div>
          ${insiderBoxHtml}
          <div class="pt-1.5 border-t border-stroke">
            <span class="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold block">Faktor Risiko</span>
            <p class="text-[11px] text-slate-300 leading-relaxed">${item.risiko_utama || "-"}</p>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <button type="button" onclick="salinPlanInvestment('${item.ticker}')" class="bg-[#D4AF6A] hover:bg-[#E2C285] text-[#12151A] font-extrabold px-4 py-1.5 rounded-full transition active:scale-95">
            Salin Data ${item.ticker}
          </button>
          <div class="flex items-center gap-3 font-mono text-[11px]">
            <button type="button" onclick="bukaModalChartByKey('${escapeHtmlAttr(chartKey)}')" class="text-[#D4AF6A] font-bold hover:underline">Peta Level ⤢</button>
            <a href="https://www.tradingview.com/chart/?symbol=IDX:${item.ticker}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">TradingView ↗</a>
            <a href="https://stockbit.com/symbol/${item.ticker}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">Stockbit ↗</a>
          </div>
        </div>
      </div>
    </div>`;
}

function renderInvestment(silentUpdate = false) {
  const container = document.getElementById("container-investment");
  const badgeEl = document.getElementById("badge-investment");
  const tglEl = document.getElementById("inv-tanggal-bursa");
  const regimeEl = document.getElementById("inv-regime-badge");
  const stratEl = document.getElementById("inv-ringkasan-strategi");
  const katalisBox = document.getElementById("box-katalis-korporasi");
  if (!container) return;

  const animClass = !silentUpdate && !(typeof renderedOnceFlags !== "undefined" && renderedOnceFlags.inv) ? " animate-card" : "";
  const listServer = normalisasiListInvestment(investmentState?.daftar_investment);
  const mergedList = sinkronisasiKandidatInvestmentTerkunci(listServer);

  if (badgeEl) badgeEl.textContent = String(mergedList.length);

  if (tglEl) {
    const jamInv = typeof formatWaktuWIB === "function" ? formatWaktuWIB(investmentState?.updated_at) : "-";
    const lockNote = listServer.length === 0 && mergedList.length > 0 ? " • Terkunci" : "";
    tglEl.textContent = investmentState?.tanggal_bursa && investmentState.tanggal_bursa !== "-"
      ? `Acuan: ${investmentState.tanggal_bursa} • ${jamInv}${lockNote}`
      : (mergedList.length > 0 ? `Vault Terkunci (${mergedList.length} emiten)` : "Acuan: -");
  }

  const isShockHalt = Boolean(investmentState?.shock_halt || (typeof newsState !== "undefined" && newsState?.shock_halt));

  if (regimeEl) {
    const reg = investmentState?.macro_regime || (typeof newsState !== "undefined" && newsState?.regime) || "NORMAL";
    const rScore = investmentState?.macro_risk_score || (typeof newsState !== "undefined" && newsState?.risk_score) || 3;
    regimeEl.textContent = `${reg} • RISK ${rScore}/10`;
    regimeEl.className = isShockHalt
      ? "self-start sm:self-center px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-rose-500/15 text-rose-400 border border-rose-500/40 shrink-0"
      : "self-start sm:self-center px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#1F1D18] text-[#D4AF6A] border border-[#3E3524] shrink-0";
  }

  if (stratEl) {
    stratEl.textContent = investmentState?.ringkasan_strategi || "Penyaringan emiten berbasis deteksi akumulasi smart money, jejak pengendali bereputasi bersih, katalis akuisisi, rights issue injeksi aset, dan pertumbuhan EPS (alat screener data).";
  }

  const pilarFilterEl = document.getElementById("filter-inv-pilar");
  if (pilarFilterEl && !pilarFilterEl.querySelector('option[value="INSIDER_SMART_MONEY"]')) {
    const optInsider = document.createElement("option");
    optInsider.value = "INSIDER_SMART_MONEY";
    optInsider.textContent = "Pilar: Insider & Smart Money";
    pilarFilterEl.insertBefore(optInsider, pilarFilterEl.children[1] || null);
  }

  const pilarFilter = String(pilarFilterEl?.value || "ALL").toUpperCase();
  const statusFilter = String(document.getElementById("filter-inv-status")?.value || "ALL").toUpperCase();
  const activeMaxHarga = typeof maxHargaFilter === "number" ? maxHargaFilter : 0;

  const filtered = mergedList.filter(item => {
    const harga = Number(item.harga_live || item.harga_close || 0);
    const matchHarga = activeMaxHarga === 0 || (harga > 0 && harga <= activeMaxHarga);

    const itemPilar = String(item.pilar_utama || "").toUpperCase();
    const matchPilar = pilarFilter === "ALL" || itemPilar === pilarFilter || itemPilar.includes(pilarFilter);

    const itemStatus = String(item.status_kelayakan || "").toUpperCase();
    const matchStatus =
      statusFilter === "ALL" ||
      itemStatus === statusFilter ||
      (statusFilter.includes("HIGH") && itemStatus.includes("HIGH")) ||
      (statusFilter.includes("ACCUM") && itemStatus.includes("ACCUM"));

    return matchHarga && matchPilar && matchStatus;
  });

  if (typeof setElText === "function") {
    setElText("count-investment-list", `${filtered.length} emiten`);
  }

  const shockBannerHtml = isShockHalt
    ? `<div class="bg-rose-950/35 border border-rose-500/40 rounded-xl p-3 mb-3 flex items-center justify-between gap-2 flex-wrap">
        <span class="text-[10px] font-mono font-bold text-rose-400">⚠ MACRO RISK GUARD AKTIF — Pemindaian baru ditahan, sinyal terkunci tetap dipantau.</span>
      </div>`
    : "";

  if (isShockHalt && filtered.length === 0) {
    container.innerHTML = `
      <div class="bg-surface border border-rose-500/40 rounded-2xl p-8 text-center space-y-2">
        <span class="inline-block px-3 py-1 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 text-[10px] font-mono font-bold">PEMINDAIAN DITAHAN — MACRO RISK GUARD</span>
        <p class="text-sm font-bold text-white">Pemindaian Catalyst & Accum Ditunda Sementara</p>
        <p class="text-xs text-slate-400 max-w-lg mx-auto">${(typeof newsState !== "undefined" && newsState?.ringkasan_makro) || "Terdeteksi volatilitas atau tekanan makro."}</p>
      </div>`;
  } else if (filtered.length === 0) {
    container.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-10 text-center space-y-2">
        <p class="text-sm font-bold text-slate-200">
          ${activeMaxHarga > 0 ? `Tidak Ada Kandidat Catalyst & Accum dengan Harga ≤ ${formatIdr(activeMaxHarga)}` : "Belum Ada Kandidat Catalyst & Accum"}
        </p>
        <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
          ${mergedList.length > 0 ? `Ada ${mergedList.length} sinyal terkunci namun tersembunyi oleh filter saat ini. Coba ubah filter ke ALL.` : "Ubah filter pilar/harga atau tunggu pembaruan jadwal berikutnya."}
        </p>
      </div>`;
  } else {
    if (typeof renderedOnceFlags !== "undefined") renderedOnceFlags.inv = true;
    container.innerHTML = `
      ${shockBannerHtml}
      <div class="watchlist-container${animClass}">
        ${filtered.map((item, idx) => buatBarisWatchlistInvestment(item, idx)).join("")}
      </div>`;
  }

  if (katalisBox) {
    const newsCorp = Array.isArray(investmentState?.katalis_berita_terdeteksi) ? investmentState.katalis_berita_terdeteksi : [];
    katalisBox.innerHTML = `
      <div class="flex items-center justify-between gap-2 border-b border-stroke pb-2.5">
        <div>
          <h3 class="text-xs sm:text-sm font-bold text-white">Berita Katalis Korporasi & Insider</h3>
          <p class="text-[11px] text-slate-400">Akuisisi, pengendali konglomerasi, keterbukaan KSEI, rights issue, & pertumbuhan EPS</p>
        </div>
        <span class="text-[10px] font-mono text-slate-400">${newsCorp.length} berita</span>
      </div>
      ${newsCorp.length === 0
        ? `<p class="text-xs text-slate-400 py-2">Belum ada berita katalis korporasi khusus pada siklus terakhir.</p>`
        : `<div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            ${newsCorp.map(n => `
              <div class="bg-canvas border border-stroke rounded-xl p-3 flex flex-col justify-between gap-2">
                <div>
                  <p class="text-xs font-bold text-white leading-snug">${escapeHtmlAttr(n.judul || "-")}</p>
                  <p class="text-[11px] text-slate-400 mt-1 line-clamp-2">${escapeHtmlAttr(n.desc || "")}</p>
                </div>
                <div class="flex items-center justify-between text-[10px] font-mono text-slate-400 pt-1 border-t border-stroke">
                  <span>${escapeHtmlAttr(n.sumber || "Berita")} • ${escapeHtmlAttr(n.waktu || "")}</span>
                  ${n.link ? `<a href="${escapeHtmlAttr(n.link)}" target="_blank" rel="noopener" class="text-[#D4AF6A] hover:underline">Sumber ↗</a>` : ""}
                </div>
              </div>`).join("")}
          </div>`
      }`;
  }
}

function salinPlanInvestment(ticker) {
  const cleanTicker = String(ticker || "").trim().toUpperCase();
  const item = getDaftarInvestmentAktif().find(x => String(x.ticker || "").toUpperCase() === cleanTicker);
  if (!item) return;

  const insiderLine = item.insider_tokoh
    ? `Jejak Insider / Tokoh: ${item.insider_tokoh} (${item.insider_catatan || '-'})`
    : null;
  const teks = [
    `CATALYST & ACCUM — CypherFlow (STAR GROUP)`,
    `Terdeteksi: ${item.tanggal_call || investmentState?.tanggal_bursa || '-'} (${item.jam_call || '-'})`,
    `Emiten: ${item.ticker} [${item.status_kelayakan || 'ACCUMULATE WATCH'} • Skor ${item.skor_multibagger || 75}/100]`,
    `Pilar Katalis: ${item.label_pilar || item.pilar_utama || '-'}`,
    ...(insiderLine ? [insiderLine] : []),
    `Harga Live / Acuan: ${formatIdr(item.harga_live || item.harga_close)} (${formatPersenDinamis(item.persen_live)}) | EPS: ${item.eps_status || '-'}`,
    `Zona Akumulasi Pantau: ${formatIdr(item.area_akumulasi_min)} – ${formatIdr(item.area_akumulasi_max)}`,
    `Proyeksi Level Resistance: R1 (${formatIdr(item.target_tp_25)}) | R2 (${formatIdr(item.target_tp_50)}) | Ekstensi (${formatIdr(item.target_multibagger)})`,
    `Batas Risiko: ${formatIdr(item.batas_invalidasi_sl)} | Horizon: ${item.horizon_estimasi || '2 - 6 Bulan'}`,
    `Katalis: ${item.katalis_korporasi || '-'}`,
    `Faktor Risiko: ${item.risiko_utama || '-'}`,
    `Disclaimer: CypherFlow adalah alat penyaring data pasar (stock screener) independen, bukan penasihat investasi berizin OJK.`
  ].join("\n");
  navigator.clipboard.writeText(teks);
  showToast(`Parameter Catalyst & Accum ${item.ticker} disalin.`, "ok");
}
