/* ============================================================================
   CypherFlow — STAR GROUP | Modul Screener Catalyst & Accum (investment.js)
   - 100% Pure CypherFlow (Namespace cf/investment_signals & cf/bpjs_news)
   - Bebas sisa kode lama call you (callyou_locked_investment_v1 dihapus)
   - Penyaringan Katalis Korporasi & Akumulasi Smart Money (Insider & KSEI,
     Akuisisi, Rights Issue, Pertumbuhan EPS), Persistent Lock, & Salin Parameter
   ============================================================================ */

(function () {
  const INV_LOCK_STORAGE_KEY = "cypherflow_locked_investment_v2";
  const INV_MAX_HOLD_MS = 180 * 24 * 60 * 60 * 1000;
  const INV_CLOSED_RETENTION_MS = 24 * 60 * 60 * 1000;
  let memoryLockedInvestmentMap = {};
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

  function getInvStateSafe() {
    if (typeof window.investmentState === "object" && window.investmentState) {
      return window.investmentState;
    }
    window.investmentState = {
      daftar_investment: [],
      katalis_berita_terdeteksi: [],
      tanggal_bursa: "-",
      updated_at: "-",
      macro_regime: "NORMAL",
      macro_risk_score: 3,
      ringkasan_strategi: ""
    };
    return window.investmentState;
  }

  function normalizeInvItem(raw) {
    if (!raw || typeof raw !== "object") return raw;
    const closePrev = Number(raw.harga_close || raw.close || 0);
    const livePx = Number(raw.harga_live || raw.harga || closePrev || 0);
    const akumMin = Number(raw.area_akumulasi_min || raw.entry || closePrev || livePx || 0);
    const akumMax = Number(raw.area_akumulasi_max || akumMin || livePx || 0);
    const tp25 = Number(raw.target_tp_25 || Math.round(akumMax * 1.25));
    const tp50 = Number(raw.target_tp_50 || raw.tp || Math.round(akumMax * 1.5));
    const sl = Number(raw.batas_invalidasi_sl || raw.sl || Math.round(akumMin * 0.88));
    let pct = Number(raw.persen_live ?? 0);
    if (livePx > 0 && closePrev > 0 && livePx !== closePrev && pct === 0) {
      pct = Number((((livePx - closePrev) / closePrev) * 100).toFixed(2));
    } else if (pct === 0 && typeof raw.persen_naik === "number") {
      pct = raw.persen_naik;
    }

    return Object.assign({}, raw, {
      ticker: String(raw.ticker || "").toUpperCase(),
      harga_close: closePrev > 0 ? closePrev : livePx,
      harga_live: livePx,
      persen_live: pct,
      area_akumulasi_min: akumMin,
      area_akumulasi_max: akumMax,
      entry: akumMax,
      target_tp_25: tp25,
      target_tp_50: tp50,
      tp: tp50,
      batas_invalidasi_sl: sl,
      sl: sl,
      skor_multibagger: Number(raw.skor_multibagger || raw.score_sinyal || 82)
    });
  }

  function bacaVaultInvestment() {
    try {
      const raw = localStorage.getItem(INV_LOCK_STORAGE_KEY);
      if (!raw) return Object.assign({}, memoryLockedInvestmentMap);
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        memoryLockedInvestmentMap = parsed;
        return Object.assign({}, parsed);
      }
    } catch (_) {}
    return Object.assign({}, memoryLockedInvestmentMap);
  }

  function simpanVaultInvestment(mapObj) {
    memoryLockedInvestmentMap = Object.assign({}, mapObj);
    try {
      localStorage.setItem(INV_LOCK_STORAGE_KEY, JSON.stringify(mapObj));
    } catch (_) {}
  }

  function sinkronisasiKandidatInvestmentTerkunci(serverList = []) {
    const now = Date.now();
    const invSt = getInvStateSafe();
    const vault = bacaVaultInvestment();
    const safeServerList = Array.isArray(serverList) ? serverList : [];

    safeServerList.forEach((rawItem) => {
      const ticker = String(rawItem?.ticker || "").trim().toUpperCase();
      if (!ticker) return;

      const existing = vault[ticker];
      const wasHigh = String(existing?.status_kelayakan || "").toUpperCase().includes("HIGH");
      const nowHigh = String(rawItem?.status_kelayakan || "").toUpperCase().includes("HIGH");

      vault[ticker] = Object.assign({}, existing || {}, rawItem, {
        ticker,
        status_kelayakan:
          wasHigh || nowHigh
            ? nowHigh
              ? rawItem.status_kelayakan
              : existing.status_kelayakan
            : rawItem.status_kelayakan || existing?.status_kelayakan || "ACCUMULATE WATCH",
        tanggal_call: existing?.tanggal_call || rawItem.tanggal_call || invSt.tanggal_bursa || "-",
        jam_call: existing?.jam_call || rawItem.jam_call || fmtWaktuWibSafe(invSt.updated_at),
        locked_since_ms: existing?.locked_since_ms || now,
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

      const merged = normalizeInvItem(baseItem);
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
          vault[ticker] = Object.assign({}, baseItem, {
            status_live_tpsl: liveStatus,
            closed_at_ms: now
          });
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
    const invSt = getInvStateSafe();
    const listRaw = Array.isArray(invSt.daftar_investment) ? invSt.daftar_investment : [];
    return sinkronisasiKandidatInvestmentTerkunci(listRaw);
  }

  function toggleDetailInvestment(rowKey) {
    if (!rowKey) return;
    if (window.__cfExpandedCards.has(rowKey)) {
      window.__cfExpandedCards.delete(rowKey);
    } else {
      window.__cfExpandedCards.add(rowKey);
    }
    renderInvestment(true);
  }

  function buatBarisWatchlistInvestment(rawItem, idx) {
    const item = normalizeInvItem(rawItem);
    const isHigh = String(item.status_kelayakan || "").toUpperCase().includes("HIGH");
    const isHitTp = item.status_live_tpsl === "HIT TP" || item.status_live_tpsl === "CAPAI TARGET";
    const isHitSl = item.status_live_tpsl === "HIT SL" || item.status_live_tpsl === "BATAS RISIKO";

    const rowKey = `inv_main_${item.ticker}_${idx}`;
    const isOpenDetail = window.__cfExpandedCards.has(rowKey);

    const livePx = Number(item.harga_live || item.harga_close || 0);
    const closePrev = Number(item.harga_close || livePx);
    const diffNominal = closePrev > 0 && livePx > 0 ? Math.round(livePx - closePrev) : 0;
    const livePct = Number(item.persen_live ?? 0);

    const isUp = livePct > 0;
    const isDown = livePct < 0;
    const priceTrendColor = isHitSl || isDown
      ? "text-rose-400"
      : isUp || isHitTp
      ? "text-[#10B981]"
      : "text-slate-300";
    const arrowIcon = isHitSl || isDown ? "▼" : isUp || isHitTp ? "▲" : "";

    const skorMultibagger = Number(item.skor_multibagger || 80);
    const pillClass = isHitTp
      ? "watchlist-pill bg-emerald-500/15 text-emerald-300 border border-emerald-400/40"
      : isHitSl
      ? "watchlist-pill watchlist-pill-risk"
      : !isHigh
      ? "watchlist-pill watchlist-pill-warn"
      : "watchlist-pill";

    const pillLabel = isHitTp
      ? "✓ CAPAI TARGET"
      : isHitSl
      ? "✕ BATAS RISIKO"
      : isHigh
      ? `⚡ CATALYST • ${skorMultibagger}/100`
      : `ACCUM • ${skorMultibagger}/100`;

    const namaEmiten = item.nama_perusahaan || item.label_pilar || "Katalis Korporasi BEI";

    const ret1mStr =
      typeof item.ret_1m_pct === "number"
        ? `<span class="${item.ret_1m_pct >= 0 ? "text-emerald-400" : "text-rose-400"} font-bold">${item.ret_1m_pct >= 0 ? "+" : ""}${item.ret_1m_pct}%</span>`
        : `<span class="text-slate-400">-</span>`;
    const ret3mStr =
      typeof item.ret_3m_pct === "number"
        ? `<span class="${item.ret_3m_pct >= 0 ? "text-emerald-400" : "text-rose-400"} font-bold">${item.ret_3m_pct >= 0 ? "+" : ""}${item.ret_3m_pct}%</span>`
        : `<span class="text-slate-400">-</span>`;

    const insiderTokoh = String(item.insider_tokoh || "").trim();
    const insiderKategori = String(item.insider_kategori || "").toUpperCase();
    const insiderRoleLabel =
      insiderKategori === "INSIDER_KSEI_VALUE"
        ? "INSIDER KSEI (>5%)"
        : insiderKategori === "PENGENDALI_KONGLOMERASI"
        ? "PENGENDALI GRUP"
        : insiderKategori === "ANALIS_FUNDAMENTAL_PUBLIK"
        ? "KATALIS TOKOH"
        : "SMART MONEY";

    const insiderBadgeHtml = insiderTokoh
      ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[10px] font-mono font-bold text-amber-300">
          ★ ${escHtml(insiderTokoh)}
         </span>`
      : "";

    const pucukWarningHtml = item.warning_pucuk
      ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-[10px] font-mono font-bold text-rose-300">
          ⚠ NAIK >35% (1B)
         </span>`
      : "";

    const insiderBoxHtml = insiderTokoh
      ? `<div class="pt-1.5 border-t border-[#2A303C]">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10px] font-mono uppercase tracking-wider text-amber-300 font-bold">Jejak Insider / Tokoh</span>
            <span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25">${insiderRoleLabel}</span>
          </div>
          <p class="text-[11px] text-slate-200 leading-relaxed mt-0.5">${escHtml(item.insider_catatan || `${insiderTokoh} tercatat terkait pada emiten ini dengan dukungan fundamental & likuiditas terjaga.`)}</p>
        </div>`
      : "";

    const akumMin = fmtNum(item.area_akumulasi_min || item.harga_close);
    const akumMax = fmtNum(item.area_akumulasi_max || item.harga_close);
    const callDateTag = item.tanggal_call && item.tanggal_call !== "-" ? `Data ${item.tanggal_call}` : "Locked";

    return `
      <div class="watchlist-row" data-ticker="${escHtml(item.ticker)}">
        <div onclick="toggleDetailInvestment('${escHtml(rowKey)}')" class="watchlist-row-main cursor-pointer">
          <div class="flex items-center gap-3 min-w-0">
            <div class="emiten-logo-wrap">
              <span class="emiten-logo-fallback text-[#D4AF6A]">${escHtml(item.ticker)}</span>
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-sm sm:text-base font-extrabold font-mono text-white tracking-tight">${escHtml(item.ticker)}</span>
                <span class="${pillClass}">${pillLabel}</span>
                ${insiderTokoh ? `<span class="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px] font-mono font-bold">★</span>` : ""}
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
              <span>${Math.abs(diffNominal).toLocaleString("id-ID")} (${fmtPct(livePct)})</span>
            </div>
          </div>
        </div>

        <div class="px-4 sm:px-5 pb-2.5 flex items-center justify-between gap-2 flex-wrap text-[10px] sm:text-[11px] font-mono text-slate-400">
          <div class="flex items-center gap-2 sm:gap-3 flex-wrap">
            <span>Zona <strong class="text-white">${akumMin}–${akumMax}</strong></span>
            <span class="text-slate-600">•</span>
            <span>Res <strong class="text-emerald-400">${fmtNum(item.target_tp_50)}</strong></span>
            <span class="text-slate-600">•</span>
            <span>Risiko <strong class="text-rose-400">${fmtNum(item.batas_invalidasi_sl)}</strong></span>
            <span class="hidden sm:inline text-slate-600">•</span>
            <span class="hidden sm:inline text-slate-300">${escHtml(item.horizon_estimasi || "2 - 6 Bulan")}</span>
          </div>
          <div class="flex items-center gap-2.5">
            <button type="button" onclick="bukaModalChart('${escHtml(item.ticker)}', 'INVESTMENT')" class="text-[#D4AF6A] font-bold hover:underline">Peta Level ⤢</button>
            <button type="button" onclick="toggleDetailInvestment('${escHtml(rowKey)}')" class="text-slate-300 hover:text-white font-semibold">
              ${isOpenDetail ? "Tutup ▲" : "Detail ▼"}
            </button>
          </div>
        </div>

        <div class="${isOpenDetail ? "px-4 sm:px-5 pb-4 pt-2 border-t border-[#2A303C] bg-[#12151A]/75 space-y-3 animate-card" : "hidden"}">
          <div class="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="px-2 py-0.5 rounded-full bg-[#242016] border border-[#D4AF6A]/40 text-[#D4AF6A]">🔒 ${escHtml(callDateTag)}</span>
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-200">${escHtml(item.label_pilar || "Katalis Korporasi")}</span>
              <span class="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-300">Proyeksi 1: ${fmtIdr(item.target_tp_25)}</span>
              ${item.target_multibagger ? `<span class="px-2 py-0.5 rounded-full bg-[#242016] border border-[#D4AF6A]/40 text-[#D4AF6A]">Ekstensi: ${fmtIdr(item.target_multibagger)}</span>` : ""}
              <span class="px-2 py-0.5 rounded-full bg-[#222732] border border-[#2A303C] text-slate-300">1B ${ret1mStr} • 3B ${ret3mStr}</span>
              ${insiderBadgeHtml}
              ${pucukWarningHtml}
            </div>
            <span class="text-[10px] text-slate-400">Horizon: ${escHtml(item.horizon_estimasi || "2 - 6 Bulan")}</span>
          </div>

          <div class="bg-[#1A1E26] border border-[#2A303C] px-3.5 py-3 rounded-xl space-y-2">
            <div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10px] font-mono uppercase tracking-wider text-[#D4AF6A] font-bold">Katalis Korporasi & EPS</span>
                <span class="text-[9px] font-mono text-slate-400">${escHtml(item.eps_status || "")}</span>
              </div>
              <p class="text-xs text-slate-200 leading-relaxed mt-0.5">${escHtml(item.katalis_korporasi || "-")}</p>
            </div>
            ${insiderBoxHtml}
            <div class="pt-1.5 border-t border-[#2A303C]">
              <span class="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold block">Faktor Risiko</span>
              <p class="text-[11px] text-slate-300 leading-relaxed">${escHtml(item.risiko_utama || "-")}</p>
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
            <button type="button" onclick="salinPlanInvestment('${escHtml(item.ticker)}')" class="bg-[#D4AF6A] hover:bg-[#E2C285] text-[#12151A] font-extrabold px-4 py-1.5 rounded-full transition active:scale-95">
              Salin Data ${escHtml(item.ticker)}
            </button>
            <div class="flex items-center gap-3 font-mono text-[11px]">
              <button type="button" onclick="bukaModalChart('${escHtml(item.ticker)}', 'INVESTMENT')" class="text-[#D4AF6A] font-bold hover:underline">Peta Level ⤢</button>
              <a href="https://www.tradingview.com/chart/?symbol=IDX:${encodeURIComponent(item.ticker)}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">TradingView ↗</a>
              <a href="https://stockbit.com/symbol/${encodeURIComponent(item.ticker)}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">Stockbit ↗</a>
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

    const invSt = getInvStateSafe();
    const nSt = typeof newsState !== "undefined" ? newsState : {};
    const animClass = !silentUpdate && !window.__cfRenderedFlags.inv ? " animate-card" : "";
    const listServer = Array.isArray(invSt.daftar_investment) ? invSt.daftar_investment : [];
    const mergedList = sinkronisasiKandidatInvestmentTerkunci(listServer);

    if (badgeEl) badgeEl.textContent = String(mergedList.length);

    if (tglEl) {
      const jamInv = fmtWaktuWibSafe(invSt.updated_at);
      const lockNote = listServer.length === 0 && mergedList.length > 0 ? " • Terkunci" : "";
      tglEl.textContent =
        invSt.tanggal_bursa && invSt.tanggal_bursa !== "-"
          ? `Acuan: ${invSt.tanggal_bursa} • ${jamInv}${lockNote}`
          : "Acuan: -";
    }

    if (regimeEl) {
      const reg = invSt.macro_regime || nSt.regime || "NORMAL";
      const rScore = invSt.macro_risk_score || nSt.risk_score || 3;
      regimeEl.textContent = `${reg} • RISK ${rScore}/10`;
      regimeEl.className =
        invSt.shock_halt || nSt.shock_halt
          ? "self-start sm:self-center px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-rose-500/15 text-rose-400 border border-rose-500/40 shrink-0"
          : "self-start sm:self-center px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#242016] text-[#D4AF6A] border border-[#D4AF6A]/40 shrink-0";
    }

    if (stratEl) {
      stratEl.textContent =
        invSt.ringkasan_strategi ||
        "Penyaringan emiten berbasis deteksi akumulasi smart money, jejak pengendali bereputasi bersih, katalis akuisisi, rights issue injeksi aset, dan pertumbuhan EPS (alat screener data).";
    }

    const pilarFilterEl = document.getElementById("filter-inv-pilar");
    if (pilarFilterEl && !pilarFilterEl.querySelector('option[value="INSIDER_SMART_MONEY"]')) {
      const optInsider = document.createElement("option");
      optInsider.value = "INSIDER_SMART_MONEY";
      optInsider.textContent = "Pilar: Insider & Smart Money";
      pilarFilterEl.insertBefore(optInsider, pilarFilterEl.children[1] || null);
    }

    const maxPx = typeof maxHargaFilter !== "undefined" ? Number(maxHargaFilter || 0) : 0;
    const pilarFilter = pilarFilterEl?.value || "ALL";
    const statusFilter = document.getElementById("filter-inv-status")?.value || "ALL";

    const filtered = mergedList.filter((item) => {
      const harga = Number(item.harga_live || item.harga_close || 0);
      const matchHarga = maxPx === 0 || (harga > 0 && harga <= maxPx);
      const matchPilar = pilarFilter === "ALL" || String(item.pilar_utama || "").toUpperCase() === pilarFilter;
      const matchStatus = statusFilter === "ALL" || String(item.status_kelayakan || "").toUpperCase() === statusFilter;
      return matchHarga && matchPilar && matchStatus;
    });

    setTextSafe("count-investment-list", `${filtered.length} emiten`);

    if (invSt.shock_halt || nSt.shock_halt) {
      container.innerHTML = `
        <div class="bg-[#1A1E26] border border-rose-500/40 rounded-2xl p-8 text-center space-y-2">
          <span class="inline-block px-3 py-1 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 text-[10px] font-mono font-bold">PEMINDAIAN DITAHAN — MACRO RISK GUARD</span>
          <p class="text-sm font-bold text-white">Pemindaian Catalyst & Accum Ditunda Sementara</p>
          <p class="text-xs text-slate-400 max-w-lg mx-auto">${escHtml(nSt.ringkasan_makro || "Terdeteksi volatilitas atau tekanan makro.")}</p>
        </div>`;
    } else if (filtered.length === 0) {
      container.innerHTML = `
        <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-10 text-center space-y-2">
          <p class="text-sm font-bold text-slate-200">
            ${maxPx > 0 ? `Tidak Ada Kandidat Catalyst & Accum dengan Harga ≤ ${fmtIdr(maxPx)}` : "Belum Ada Kandidat Catalyst & Accum"}
          </p>
          <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            Ubah filter pilar/harga atau tunggu pembaruan jadwal berikutnya dari namespace cf/investment_signals.
          </p>
        </div>`;
    } else {
      window.__cfRenderedFlags.inv = true;
      container.innerHTML = `
        <div class="watchlist-container${animClass}">
          ${filtered.map((item, idx) => buatBarisWatchlistInvestment(item, idx)).join("")}
        </div>`;
    }

    if (katalisBox) {
      const newsCorp = Array.isArray(invSt.katalis_berita_terdeteksi)
        ? invSt.katalis_berita_terdeteksi
        : Array.isArray(nSt.berita_valid)
        ? nSt.berita_valid.slice(0, 6)
        : [];
      katalisBox.innerHTML = `
        <div class="flex items-center justify-between gap-2 border-b border-[#2A303C] pb-2.5">
          <div>
            <h3 class="text-xs sm:text-sm font-bold text-white">Berita Katalis Korporasi & Insider</h3>
            <p class="text-[11px] text-slate-400">Akuisisi, pengendali konglomerasi, keterbukaan KSEI, rights issue, & pertumbuhan EPS</p>
          </div>
          <span class="text-[10px] font-mono text-slate-400">${newsCorp.length} berita</span>
        </div>
        ${
          newsCorp.length === 0
            ? `<p class="text-xs text-slate-400 py-2">Belum ada berita katalis korporasi khusus pada siklus terakhir.</p>`
            : `<div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                ${newsCorp
                  .map(
                    (n) => `
                  <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3 flex flex-col justify-between gap-2">
                    <div>
                      <p class="text-xs font-bold text-white leading-snug">${escHtml(n.judul || n.title || "-")}</p>
                      <p class="text-[11px] text-slate-400 mt-1 line-clamp-2">${escHtml(n.desc || n.summary || "")}</p>
                    </div>
                    <div class="flex items-center justify-between text-[10px] font-mono text-slate-400 pt-1 border-t border-[#2A303C]">
                      <span>${escHtml(n.sumber || n.source || "Berita")} • ${escHtml(n.waktu || n.time || "")}</span>
                      ${n.link ? `<a href="${escHtml(n.link)}" target="_blank" rel="noopener" class="text-[#D4AF6A] hover:underline">Sumber ↗</a>` : ""}
                    </div>
                  </div>`
                  )
                  .join("")}
              </div>`
        }`;
    }
  }

  function salinPlanInvestment(ticker) {
    const cleanTicker = String(ticker || "").trim().toUpperCase();
    const invSt = getInvStateSafe();
    const item = getDaftarInvestmentAktif().find((x) => String(x.ticker || "").toUpperCase() === cleanTicker);
    if (!item) return;

    const insiderLine = item.insider_tokoh
      ? `Jejak Insider / Tokoh: ${item.insider_tokoh} (${item.insider_catatan || "-"})`
      : null;
    const teks = [
      `CATALYST & ACCUM — CypherFlow (STAR GROUP)`,
      `Terdeteksi: ${item.tanggal_call || invSt.tanggal_bursa || "-"} (${item.jam_call || "-"})`,
      `Emiten: ${item.ticker} [${item.status_kelayakan || "ACCUMULATE WATCH"} • Skor ${item.skor_multibagger || 80}/100]`,
      `Pilar Katalis: ${item.label_pilar || item.pilar_utama || "-"}`,
      ...(insiderLine ? [insiderLine] : []),
      `Harga Live / Acuan: ${fmtIdr(item.harga_live || item.harga_close)} (${fmtPct(item.persen_live)}) | EPS: ${item.eps_status || "-"}`,
      `Zona Akumulasi Pantau: ${fmtIdr(item.area_akumulasi_min)} – ${fmtIdr(item.area_akumulasi_max)}`,
      `Proyeksi Level Resistance: R1 (${fmtIdr(item.target_tp_25)}) | R2 (${fmtIdr(item.target_tp_50)}) | Ekstensi (${fmtIdr(item.target_multibagger)})`,
      `Batas Risiko: ${fmtIdr(item.batas_invalidasi_sl)} | Horizon: ${item.horizon_estimasi || "2 - 6 Bulan"}`,
      `Katalis: ${item.katalis_korporasi || "-"}`,
      `Faktor Risiko: ${item.risiko_utama || "-"}`,
      `Disclaimer: CypherFlow adalah alat penyaring data pasar (stock screener) independen, bukan penasihat investasi berizin OJK.`
    ].join("\n");
    salinClipboardSafe(teks);
    notifySafe(`Parameter Catalyst & Accum ${item.ticker} disalin.`, "ok");
  }

  window.bacaVaultInvestment = bacaVaultInvestment;
  window.simpanVaultInvestment = simpanVaultInvestment;
  window.getDaftarInvestmentAktif = getDaftarInvestmentAktif;
  window.toggleDetailInvestment = toggleDetailInvestment;
  window.renderInvestment = renderInvestment;
  window.salinPlanInvestment = salinPlanInvestment;
})();
