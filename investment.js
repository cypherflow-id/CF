/* ============================================================================
   CypherFlow — STAR GROUP | Modul Catalyst & Accumulation Engine (investment.js)
   - 100% Pure CypherFlow (Namespace cf/investment, Status READY, Confidence >= 80)
   - Self-Contained Helpers & Safe News Fallback SVG (Bebas error onerror)
   - Hydrates Acuan EOD IDX, Ringkasan Strategi, & Macro Regime from RTDB
   - Sinkronisasi Live Price Cache, Meta Ticker Global, Chart Payloads, & Vault
   - Preserves Low-Price IDX Tick Tolerance & Locked Swing Levels (OJK-Safe)
   ============================================================================ */

(function () {
  const INV_VAULT_STORAGE_KEY = "cypherflow_locked_investment_v2";
  const INV_MIN_SCORE = 65;
  let currentInvFilter = "ALL";
  const expandedInvTickers = new Set();

  function toArrayInvSafe(val) {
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

  function escHtmlInv(str) {
    if (typeof window.escapeHtml === "function") return window.escapeHtml(str);
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeHtmlAttrInv(str) {
    return escHtmlInv(str);
  }

  function firstPositiveNumInv(...vals) {
    for (const v of vals) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return 0;
  }

  function formatAngkaInv(val) {
    if (typeof window.formatAngkaLokal === "function") {
      return window.formatAngkaLokal(val);
    }
    const n = Math.round(Number(val) || 0);
    return n > 0 ? n.toLocaleString("id-ID") : "-";
  }

  function fmtIdrInv(val) {
    const n = Math.round(Number(val) || 0);
    return n > 0 ? "Rp " + n.toLocaleString("id-ID") : "Rp 0";
  }

  function setTextSafeInv(id, txt) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(txt ?? "-");
  }

  function notifyInvSafe(msg, type = "info") {
    if (typeof window.showToast === "function") {
      window.showToast(msg, type === "err" ? "error" : type === "ok" ? "success" : "info");
    }
  }

  function salinClipboardInvSafe(teks) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(teks).catch(() => fallbackCopyInv(teks));
    }
    fallbackCopyInv(teks);
    return Promise.resolve();
  }

  function fallbackCopyInv(teks) {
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

  function buildInvNewsFallbackImg(title, badge) {
    if (typeof window.buildCfNewsFallbackImg === "function") {
      return window.buildCfNewsFallbackImg(title, badge);
    }
    const safeBadge = String(badge || "CATALYST")
      .replace(/[<>&"']/g, "")
      .slice(0, 14)
      .toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#12151A"/>
          <stop offset="100%" stop-color="#1E2430"/>
        </linearGradient>
      </defs>
      <rect width="320" height="180" fill="url(#g)"/>
      <rect x="14" y="14" width="292" height="152" rx="12" fill="none" stroke="#D4AF6A" stroke-opacity="0.35"/>
      <text x="160" y="84" text-anchor="middle" fill="#D4AF6A" font-family="monospace" font-size="14" font-weight="bold">CYPHERFLOW • ${safeBadge}</text>
      <text x="160" y="106" text-anchor="middle" fill="#94A3B8" font-family="sans-serif" font-size="10">CATALYST &amp; ACCUMULATION RADAR</text>
    </svg>`;
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
  }

   function getRealImgUrlInv(url) {
    const s = String(url || "").trim();
    if (!s || s === "#" || s.startsWith("data:image/svg+xml")) return "";
    return /^https?:\/\//i.test(s) ? s : "";
  }

  function cleanKatalisTextInv(txt) {
    return String(txt || "").replace(/^\[(?:READY|WAIT|FILTERED)[^\]]*\]\s*/i, "").trim();
  }

  function getInvTagLabel(item) {
    return (item && (item.label_pilar || item.tipe_katalis || item.pilar_utama)) || "AKUMULASI INSTITUSI";
  }

  function getInvHorizon(item) {
    return (item && (item.horizon_estimasi || item.horizon_waktu)) || "2 – 6 Bulan";
  }

  function getInvHistory(item) {
    return toArrayInvSafe(item && (item.riwayat_harga || item.history_prices || item.weekly_prices || item.sparkline));
  }

  function isInvProLocked() {
    return typeof window.hasFullProAccess === "function" ? !window.hasFullProAccess() : false;
  }

  function getCachedLivePriceInv(ticker) {
    if (!ticker || typeof window.clientLiveCache !== "object" || !window.clientLiveCache) return 0;
    const entry = window.clientLiveCache[ticker] || window.clientLiveCache[`${ticker}.JK`];
    if (!entry) return 0;
    if (typeof entry === "number") return Number.isFinite(entry) && entry > 0 ? entry : 0;
    return firstPositiveNumInv(entry.price, entry.harga_live, entry.last, entry.close);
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
    const cleanTk = String((item && (item.ticker || item.kode || item.symbol)) || "")
      .replace(/\.JK$/i, "")
      .toUpperCase()
      .trim();
    const cachedLive = getCachedLivePriceInv(cleanTk);
    const rawLive = firstPositiveNumInv(cachedLive, item && item.harga_live, item && item.harga_close, item && item.harga);
    const live = roundToIdxTickInv(rawLive, "nearest");
    if (live <= 1) {
      return { live: 0, akumMin: 0, akumMax: 0, tp: 0, sl: 0, tpPct: 0, slPct: 0 };
    }

    let akumMin = roundToIdxTickInv(
      firstPositiveNumInv(item.area_akumulasi_min, item.entry_min, Math.round(live * 0.96)),
      "down"
    );
    let akumMax = roundToIdxTickInv(
      firstPositiveNumInv(item.area_akumulasi_max, item.entry_max, item.entry, Math.round(live * 1.015)),
      "up"
    );
    if (akumMin <= 1) akumMin = roundToIdxTickInv(live * 0.96, "down");
    if (akumMax < akumMin) akumMax = roundToIdxTickInv(live * 1.015, "up");

    let tp = roundToIdxTickInv(
      firstPositiveNumInv(item.target_tp_50, item.target_tp, item.tp, item.resistance),
      "up"
    );
    if (tp <= live || (tp - live) / live < 0.08) {
      tp = roundToIdxTickInv(live * 1.25, "up");
    }

    let sl = roundToIdxTickInv(
      firstPositiveNumInv(item.batas_invalidasi_sl, item.cut_loss, item.sl, item.batas_risiko),
      "down"
    );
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
    const invObj = typeof investmentState !== "undefined" ? investmentState : window.investmentState;
    if (typeof invObj !== "undefined") {
      renderInvestment(invObj);
    }
  }

  function toggleInvDetail(ticker) {
    if (!ticker) return;
    if (expandedInvTickers.has(ticker)) {
      expandedInvTickers.delete(ticker);
    } else {
      expandedInvTickers.add(ticker);
    }
    const invObj = typeof investmentState !== "undefined" ? investmentState : window.investmentState;
    if (typeof invObj !== "undefined") {
      renderInvestment(invObj);
    }
  }

  function getInvShockState() {
    if (typeof window.getMarketShockState === "function") {
      return window.getMarketShockState("INVESTMENT");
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
    const invObj = typeof investmentState !== "undefined" ? investmentState : window.investmentState;
    const appObj = typeof appState !== "undefined" ? appState : window.appState;
    const newsObj = typeof newsState !== "undefined" ? newsState : window.newsState;
    const blocked = Boolean(checkObj(invObj) || checkObj(appObj) || checkObj(newsObj));
    return {
      blocked,
      level:
        (invObj && (invObj.shock_level || invObj.severity)) ||
        (appObj && (appObj.shock_level || appObj.severity)) ||
        (newsObj && (newsObj.shock_level || newsObj.severity)) ||
        "HIGH",
      reason:
        (invObj && (invObj.shock_reason || invObj.pesan_shock)) ||
        (appObj && (appObj.shock_reason || appObj.pesan_shock)) ||
        (newsObj && (newsObj.shock_reason || newsObj.pesan_shock)) ||
        "Terdeteksi tekanan makroekonomi signifikan. Sinyal swing & akumulasi ditahan sementara untuk proteksi modal."
    };
  }

  function isInvShockBlocked() {
    return Boolean(getInvShockState().blocked);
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
    } catch (_) {
      return { updatedDate: getInvWibDateKey(), items: {} };
    }
  }

  function saveInvVault(vault) {
    try {
      localStorage.setItem(INV_VAULT_STORAGE_KEY, JSON.stringify(vault));
    } catch (_) {}
  }

  function getInvNumericScore(item) {
    if (!item || typeof item !== "object") return 0;
    const candidates = [
      item.skor_multibagger,
      item.score_sinyal,
      item.confidence,
      item.confidence_score,
      item.skor,
      item.score,
      item.probabilitas
    ];
    let raw = 0;
    for (const c of candidates) {
      const n = Number(c);
      if (c != null && c !== "" && Number.isFinite(n) && n > 0) {
        raw = n;
        break;
      }
    }
    return raw > 0 && raw <= 1 ? Math.round(raw * 100) : Math.round(raw);
  }
   
  function evaluasiKelayakanInvestment(item) {
    if (!item || typeof item !== "object") return false;
    const cleanTk = String(item.ticker || item.kode || item.symbol || "")
      .replace(/\.JK$/i, "")
      .toUpperCase()
      .trim();
    if (!cleanTk) return false;

    const cachedLive = getCachedLivePriceInv(cleanTk);
    const livePx = firstPositiveNumInv(cachedLive, item.harga_live, item.harga_close, item.harga);
    if (livePx < 1) return false;

    const statusRaw = String(item.status_ready || item.status || "READY").toUpperCase();
    const blockedStates = ["HOLD", "BLOCKED", "OVEREXTENDED", "SKIP", "AVOID", "BATAL", "REJECT", "REJECTED", "INVALID", "INVALIDATED"];
    // Tambahkan kembali "WAIT" ke daftar di atas jika tidak mau saham berstatus WAIT ikut tampil
    if (blockedStates.includes(statusRaw)) {
      return false;
    }
    if (item.warning_pucuk === true || item.is_pucuk === true) return false;

    const invObj = typeof investmentState !== "undefined" ? investmentState : window.investmentState;
    const tolPct = Number(invObj && invObj.zona_toleransi_persen != null ? invObj.zona_toleransi_persen : 10);
    const maxAccum = firstPositiveNumInv(item.area_akumulasi_max, item.entry_max, item.entry, livePx);
    const tickTol = maxAccum > 0 ? Math.max(maxAccum * (1 + tolPct / 100), maxAccum + getIdxTickInv(maxAccum)) : 0;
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

    const tkRegex = t ? new RegExp(`\\b${t.replace(/[^A-Z0-9]/g, "")}\\b`) : null;
    let found = null;
    if (tkRegex) {
      for (let i = 0; i < list.length; i++) {
        const n = list[i];
        if (!n) continue;
        const em = String(n.emiten_terkait || n.ticker || "").toUpperCase();
        const title = String(n.judul || n.title || "").toUpperCase();
        if (tkRegex.test(em) || tkRegex.test(title)) {
          found = n;
          break;
        }
      }
    }

    if (!found) return null;

    return {
      judul: found.judul || found.title || "",
      sumber: found.sumber || found.source || "Berita Pasar",
      waktu: found.waktu || found.published_at || "Terkini",
      link: found.link || found.url || "",
      gambar: getRealImgUrlInv(found.gambar || found.image)
    };
  }

  function getBlockedMorningTickersInv() {
    const blocked = new Set();
    const mState =
      (typeof window !== "undefined" && window.appState) ||
      (typeof appState !== "undefined" ? appState : null);
    if (!mState || typeof mState !== "object") return blocked;

    ["daftar_sinyal", "daftar_bpjs", "daftar_morning", "sinyal", "signals", "items"].forEach((k) => {
      toArrayInvSafe(mState[k]).forEach((item) => {
        const raw = typeof item === "string" ? item : (item && (item.ticker || item.kode || item.symbol));
        const t = String(raw || "").replace(/\.JK$/i, "").toUpperCase().trim();
        if (t) blocked.add(t);
      });
    });
    return blocked;
  }

  function sinkronisasiKandidatInvestmentTerkunci(incomingList, newsPool) {
    const vault = loadInvVault();
    const todayKey = getInvWibDateKey();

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
      const existing = vault.items[ticker];
      const cal = kalibrasiLevelInvestment(incoming);
      const scoreVal = getInvNumericScore(incoming);
      const relNews = incoming.berita_terkait || findInvRelatedNews(ticker, incoming.katalis_korporasi, newsPool);
      const incomingDate = String(incoming.tanggal_bursa || incoming.tanggal_call || incoming.locked_date || todayKey);
      const hasIncomingNews = Boolean(String(incoming.berita_judul || "").trim());
      const resolvedNewsJudul = hasIncomingNews ? incoming.berita_judul : (relNews ? relNews.judul : "");
      const resolvedNewsGambar = getRealImgUrlInv(hasIncomingNews ? incoming.berita_gambar : (relNews ? relNews.gambar : ""));
      const resolvedNewsLink = hasIncomingNews ? (incoming.berita_link || "") : (relNews ? (relNews.link || "") : "");
      const resolvedNewsSumber = hasIncomingNews ? (incoming.berita_sumber || "Berita Pasar") : (relNews ? (relNews.sumber || "Berita Pasar") : "");
      const resolvedNewsWaktu = hasIncomingNews ? (incoming.berita_waktu || "") : (relNews ? (relNews.waktu || "") : "");
      const isReEntryAllowed = Boolean(
        existing &&
        existing.status_swing !== "ACCUMULATING" &&
        evaluasiKelayakanInvestment(incoming) &&
        (
          incomingDate !== String(existing.locked_date || "") ||
          Number(incoming.area_akumulasi_max || 0) !== Number(existing.area_akumulasi_max || 0) ||
          Number(incoming.target_tp_50 || 0) !== Number(existing.target_tp_50 || 0)
        )
      );

      if (!existing || isReEntryAllowed) {
        // Sinyal BARU / Re-entry scan baru: wajib lolos skor >= INV_MIN_SCORE & zona akumulasi
        if (!evaluasiKelayakanInvestment(incoming)) return;
        if (cal.live < 1) return;

        const closePrev = firstPositiveNumInv(incoming.harga_close, incoming.close, incoming.prev_close, cal.live);
        const calcChangePct = closePrev > 0 && cal.live !== closePrev
          ? Number((((cal.live - closePrev) / closePrev) * 100).toFixed(2))
          : parseFloat(incoming.change_pct ?? incoming.persen_live ?? incoming.persen_naik ?? 0);

        vault.items[ticker] = {
          ...incoming,
          ticker,
          status_ready: incoming.status_ready || "READY",
          score_sinyal: scoreVal,
          skor_multibagger: scoreVal,
          confidence: scoreVal,
          harga_close: closePrev,
          harga_live: cal.live,
          change_pct: calcChangePct,
          persen_live: calcChangePct,
          area_akumulasi_min: cal.akumMin,
          area_akumulasi_max: cal.akumMax,
          target_tp_50: cal.tp,
          batas_invalidasi_sl: cal.sl,
          tp_pct: cal.tpPct,
          sl_pct: cal.slPct,
          berita_terkait: relNews || null,
          berita_judul: resolvedNewsJudul,
          berita_gambar: resolvedNewsGambar,
          berita_link: resolvedNewsLink,
          berita_sumber: resolvedNewsSumber,
          berita_waktu: resolvedNewsWaktu,
          locked_date: incomingDate,
          status_swing: cal.live >= cal.tp ? "TP_HIT" : cal.live <= cal.sl ? "INVALIDATED" : "ACCUMULATING",
          is_cached_vault: false
        };
      } else {
        // Sinyal LAMA: tetap hidup walau lewat zona akumulasi / skor turun — cek TP & SL saja
        const cachedLive = getCachedLivePriceInv(ticker);
        const rawLive = firstPositiveNumInv(cachedLive, incoming.harga_live, incoming.harga_close, incoming.harga);
        const livePx = rawLive > 1 ? roundToIdxTickInv(rawLive, "nearest") : Number(existing.harga_live || 0);

        const closePrev = firstPositiveNumInv(incoming.harga_close, incoming.close, incoming.prev_close, existing.harga_close, livePx);
        const calcChangePct = closePrev > 0 && livePx > 1 && livePx !== closePrev
          ? Number((((livePx - closePrev) / closePrev) * 100).toFixed(2))
          : parseFloat(incoming.change_pct ?? incoming.persen_live ?? incoming.persen_naik ?? existing.change_pct ?? 0);

        const tpTarget = Number(existing.target_tp_50 || cal.tp || 0);
        const slTarget = Number(existing.batas_invalidasi_sl || cal.sl || 0);
        let statusSwing = existing.status_swing || "ACCUMULATING";
        if (statusSwing === "ACCUMULATING" && rawLive > 1) {
          if (tpTarget > 1 && livePx >= tpTarget) statusSwing = "TP_HIT";
          else if (slTarget > 1 && livePx <= slTarget) statusSwing = "INVALIDATED";
        }

        const mergedScore = Math.max(getInvNumericScore(existing), scoreVal);
        vault.items[ticker] = {
          ...existing,
          ...incoming,
          ticker,
          status_ready: existing.status_ready || "READY",
          score_sinyal: mergedScore,
          skor_multibagger: mergedScore,
          confidence: mergedScore,
          harga_close: closePrev,
          harga_live: livePx,
          change_pct: calcChangePct,
          persen_live: calcChangePct,
          area_akumulasi_min: existing.area_akumulasi_min || cal.akumMin,
          area_akumulasi_max: existing.area_akumulasi_max || cal.akumMax,
          target_tp_50: tpTarget,
          batas_invalidasi_sl: slTarget,
          tp_pct: existing.tp_pct || cal.tpPct,
          sl_pct: existing.sl_pct || cal.slPct,
          berita_terkait: relNews || existing.berita_terkait || null,
          berita_judul: resolvedNewsJudul || existing.berita_judul || "",
          berita_gambar: resolvedNewsJudul ? resolvedNewsGambar : getRealImgUrlInv(existing.berita_gambar),
          berita_link: resolvedNewsJudul ? resolvedNewsLink : (existing.berita_link || ""),
          berita_sumber: resolvedNewsJudul ? resolvedNewsSumber : (existing.berita_sumber || ""),
          berita_waktu: resolvedNewsJudul ? resolvedNewsWaktu : (existing.berita_waktu || ""),
          locked_date: existing.locked_date || incomingDate,
          status_swing: statusSwing,
          is_cached_vault: false
        };
      }
    });

    Object.keys(vault.items).forEach((ticker) => {
      if (!liveMap[ticker]) {
        const existing = vault.items[ticker];
        if (!existing) {
          delete vault.items[ticker];
          return;
        }
        const cachedLive = getCachedLivePriceInv(ticker);
        if (cachedLive > 1) {
          const livePx = roundToIdxTickInv(cachedLive, "nearest");
          existing.harga_live = livePx;
          if (existing.status_swing === "ACCUMULATING") {
            if (existing.target_tp_50 > 1 && livePx >= existing.target_tp_50) existing.status_swing = "TP_HIT";
            else if (existing.batas_invalidasi_sl > 1 && livePx <= existing.batas_invalidasi_sl) existing.status_swing = "INVALIDATED";
          }
        }
        if (existing.status_swing !== "ACCUMULATING") {
          delete vault.items[ticker];
        } else {
          existing.is_cached_vault = true;
        }
      }
    });

    vault.updatedDate = todayKey;
    saveInvVault(vault);

    // Tampil HANYA yang masih ACCUMULATING (TP_HIT & INVALIDATED langsung hilang) dan tidak bentrok Morning
    const blockedMorning = getBlockedMorningTickersInv();
    const hasil = Object.values(vault.items)
      .filter((item) => item && item.harga_live >= 1 && item.status_swing === "ACCUMULATING")
      .sort((a, b) => getInvNumericScore(b) - getInvNumericScore(a));

    window.__cfSignalMetaByTicker = window.__cfSignalMetaByTicker || {};
    window.chartPayloads = window.chartPayloads || {};

    hasil.forEach((merged) => {
      const ticker = merged.ticker;
      const scoreVal = getInvNumericScore(merged);
      const livePx = Number(merged.harga_live || merged.harga_close || 0);
      const relNews = merged.berita_terkait || findInvRelatedNews(ticker, merged.katalis_korporasi, newsPool);
      const histPrices = getInvHistory(merged);
      const hasMergedNews = Boolean(String(merged.berita_judul || "").trim());
      const metaNewsJudul = hasMergedNews ? merged.berita_judul : (relNews ? relNews.judul : "");
      const metaNewsGambar = getRealImgUrlInv(hasMergedNews ? merged.berita_gambar : (relNews ? relNews.gambar : ""));
      const metaNewsLink = hasMergedNews ? (merged.berita_link || "") : (relNews ? (relNews.link || "") : "");

      window.__cfSignalMetaByTicker[ticker] = Object.assign(
        {},
        window.__cfSignalMetaByTicker[ticker] || {},
        {
          ticker,
          mode: "INVESTMENT",
          score_sinyal: scoreVal,
          skor_multibagger: scoreVal,
          confidence: scoreVal,
          status_ready: merged.status_ready || "READY",
          entry: Number(merged.area_akumulasi_max || merged.harga_close || livePx),
          target_tp: Number(merged.target_tp_50 || 0),
          cut_loss: Number(merged.batas_invalidasi_sl || 0),
          harga_live: livePx,
          harga_close: Number(merged.harga_close || livePx),
          alasan: cleanKatalisTextInv(merged.katalis_korporasi) || "-",
          berita_terkait: relNews || null,
          berita_judul: metaNewsJudul,
          berita_gambar: metaNewsGambar,
          berita_link: metaNewsLink
        }
      );

      window.chartPayloads[`INVESTMENT_${ticker}`] = {
        ticker,
        mode: "INVESTMENT",
        livePrice: livePx,
        entryPrice: Number(merged.area_akumulasi_max || livePx),
        tpPrice: Number(merged.target_tp_50 || 0),
        slPrice: Number(merged.batas_invalidasi_sl || 0),
        changePct: parseFloat(merged.change_pct ?? merged.persen_live ?? merged.persen_naik ?? 0),
        historyPrices: histPrices
      };
    });

    return hasil;
  }

   function renderLogoEmitenInv(tickerOrObj) {
    const isObj = tickerOrObj && typeof tickerOrObj === "object";
    const rawTicker = String(isObj ? (tickerOrObj.ticker || tickerOrObj.kode || tickerOrObj.symbol) : tickerOrObj || "").replace(/\.JK$/i, "").toUpperCase().trim();
    const safeTicker = escHtmlInv(rawTicker.replace(/[^A-Z0-9]/g, "").slice(0, 4) || "IDX");
    const logoUrl = isObj ? String(tickerOrObj.logo_url || tickerOrObj.logo || "").trim() : "";
    const safeUrl = logoUrl && /^https?:\/\//i.test(logoUrl) ? escapeHtmlAttrInv(logoUrl) : "";

    if (safeUrl) {
      return `
        <div class="emiten-logo-wrap shrink-0">
          <img src="${safeUrl}" alt="${safeTicker}" class="w-full h-full object-cover" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.classList.remove('hidden');" />
          <span class="emiten-logo-fallback text-[#D4AF6A] hidden">${safeTicker}</span>
        </div>
      `;
    }
    return `
      <div class="emiten-logo-wrap shrink-0">
        <span class="emiten-logo-fallback text-[#D4AF6A]">${safeTicker}</span>
      </div>
    `;
  }

  function renderInvSparklineFallback(opts) {
    if (typeof window.buatWatchlistSparklineSVG === "function") {
      return window.buatWatchlistSparklineSVG(opts);
    }
    const isUp = Number(opts.changePct || 0) >= 0;
    const stroke = isUp ? "#10B981" : "#F43F5E";
    return `
      <div onclick="event.stopPropagation(); bukaModalChart('${escapeHtmlAttrInv(opts.ticker)}', 'INVESTMENT')" title="Klik untuk buka Chart ${escapeHtmlAttrInv(opts.ticker)}" class="cursor-pointer w-[92px] h-[36px] rounded-lg bg-[#12151A] border border-[#2A303C] flex items-center justify-center px-1.5 hover:border-[#D4AF6A] transition">
        <svg viewBox="0 0 80 28" class="w-full h-full overflow-visible">
          <polyline fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" points="${isUp ? "2,24 18,19 36,16 56,9 78,3" : "2,5 20,10 38,14 58,19 78,24"}" />
        </svg>
      </div>
    `;
  }

  function buatBarisWatchlistInvestment(item, isLocked) {
    const hasLocked = Number(item.area_akumulasi_min) > 1 && Number(item.area_akumulasi_max) > 1 && Number(item.target_tp_50) > 1 && Number(item.batas_invalidasi_sl) > 1;
    const cal = hasLocked ? null : kalibrasiLevelInvestment(item);
    const cachedLive = getCachedLivePriceInv(item.ticker);
    const live = roundToIdxTickInv(firstPositiveNumInv(cachedLive, item.harga_live, item.harga_close, cal && cal.live), "nearest");
    const akumMin = hasLocked ? Number(item.area_akumulasi_min) : (cal ? cal.akumMin : Math.round(live * 0.96));
    const akumMax = hasLocked ? Number(item.area_akumulasi_max) : (cal ? cal.akumMax : Math.round(live * 1.015));
    const tp = hasLocked ? Number(item.target_tp_50) : (cal ? cal.tp : 0);
    const sl = hasLocked ? Number(item.batas_invalidasi_sl) : (cal ? cal.sl : 0);

    const changePct = parseFloat(item.change_pct ?? item.persen_live ?? item.persen_naik ?? 0);
    const isUp = changePct >= 0;
    const badgePctClass = isUp ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30" : "bg-rose-500/15 text-rose-400 border-rose-500/30";
    const pctSign = isUp ? "+" : "";

    const isExpanded = expandedInvTickers.has(item.ticker);
    const tpPct = live > 0 && tp > 0 ? (((tp - live) / live) * 100).toFixed(1) : "0.0";
    const slPct = live > 0 && sl > 0 ? (((live - sl) / live) * 100).toFixed(1) : "0.0";
     
    const skorMultibagger = getInvNumericScore(item);
    const katalisTag = getInvTagLabel(item);
    const horizon = getInvHorizon(item);
    const histPrices = getInvHistory(item);
    const hasAdData = typeof item.ad_rising === "boolean";
    const adRising = item.ad_rising === true;
    const mfiVal = Number(item.mfi ?? 0);
    const statusReadyLabel = String(item.status_ready || "READY").toUpperCase();
    const convictionLabel = item.status_kelayakan || (skorMultibagger >= 86 ? "HIGH CONVICTION" : "ACCUMULATE WATCH");
    const katalisBersih = cleanKatalisTextInv(item.katalis_korporasi);
    const rvolVal = Number(item.rvol ?? item.lonjakan_volume ?? 1).toFixed(1);
    const atrPct = Number(item.atr_pct ?? 0);
    const rsText = item.rs_ihsg != null && item.rs_ihsg !== "" ? `${Number(item.rs_ihsg) >= 0 ? "+" : ""}${Number(item.rs_ihsg).toFixed(1)}%` : ""; 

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
      historyPrices: histPrices
    });

    const relNews = item.berita_terkait || findInvRelatedNews(item.ticker, item.katalis_korporasi);
    const hasItemNews = Boolean(String(item.berita_judul || "").trim());
    const newsTitle = hasItemNews ? item.berita_judul : (relNews ? relNews.judul : "");
    const newsImg = getRealImgUrlInv(hasItemNews ? item.berita_gambar : (relNews ? relNews.gambar : ""));
    const newsSource = hasItemNews ? (item.berita_sumber || "Berita Pasar") : ((relNews && relNews.sumber) || "");
    const newsTime = hasItemNews ? (item.berita_waktu || "") : ((relNews && relNews.waktu) || "");
    const newsLink = hasItemNews ? (item.berita_link || "") : ((relNews && relNews.link) || "");

    window.chartPayloads = window.chartPayloads || {};
    window.chartPayloads[`INVESTMENT_${item.ticker}`] = {
      ticker: item.ticker,
      mode: "INVESTMENT",
      livePrice: live,
      entryPrice: akumMax,
      tpPrice: tp,
      slPrice: sl,
      changePct: changePct,
      historyPrices: histPrices
    };

    const showLevelBar = !isLocked && tp > sl && live > 0;
    const rangeMin = Math.min(sl, akumMin, live);
    const rangeMax = Math.max(tp, akumMax, live);
    const rangeSpan = Math.max(1, rangeMax - rangeMin);
    const zoneLeftNum = Math.max(0, Math.min(94, ((akumMin - rangeMin) / rangeSpan) * 100));
    const zoneWidthNum = Math.max(4, Math.min(100 - zoneLeftNum, ((akumMax - akumMin) / rangeSpan) * 100));
    const livePosNum = Math.max(2, Math.min(98, ((live - rangeMin) / rangeSpan) * 100));
    const rrRatio = Number(slPct) > 0 && Number(tpPct) > 0 ? (Number(tpPct) / Number(slPct)).toFixed(1) : "";

    return `
      <div class="watchlist-row ${isExpanded ? "is-expanded" : ""} bg-[#161A22] border border-[#262D3B] rounded-2xl p-4 mb-3.5 shadow-lg transition hover:border-[#D4AF6A]/50" data-ticker="${escapeHtmlAttrInv(item.ticker)}" onclick="toggleInvDetail('${escapeHtmlAttrInv(item.ticker)}')">
        <div class="flex items-center justify-between gap-2 mb-2">
          <div class="flex items-center gap-1.5">
            <span class="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/50 text-[10px] font-mono font-extrabold text-emerald-300 tracking-wide">${escHtmlInv(statusReadyLabel)}</span>
          </div>
          <span class="text-[10px] font-mono text-gray-400">${escHtmlInv(convictionLabel)}</span>
        </div>

        <div class="space-y-2.5">
          <div class="flex items-center justify-between gap-3">
            <!-- Left: Logo + Ticker + Catalyst Tag -->
            <div class="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
              ${renderLogoEmitenInv(item)}
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="text-base sm:text-lg font-extrabold font-mono text-white tracking-tight leading-tight">${escHtmlInv(item.ticker)}</span>
                  <span class="px-2 py-0.5 rounded-md border bg-[#D4AF6A]/15 text-[#D4AF6A] border-[#D4AF6A]/30 text-[10px] font-mono font-bold">${escHtmlInv(katalisTag)}</span>
                </div>
                <div class="mt-1 flex items-center gap-1.5 flex-wrap">
                  ${swingBadge}
                </div>
              </div>
            </div>

            <!-- Middle: Mini Sparkline Chart -->
            <div class="hidden sm:flex flex-col items-center justify-center shrink-0">
              ${sparklineHtml}
            </div>

            <!-- Right: Live Price & % Change -->
            <div class="text-right shrink-0">
              <div class="text-base sm:text-lg font-extrabold font-mono text-white tabular-nums leading-tight">${formatAngkaInv(live)}</div>
              <div class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono font-bold mt-1 tabular-nums ${badgePctClass}">
                <span>${pctSign}${changePct.toFixed(2)}%</span>
              </div>
            </div>
          </div>

          <div class="flex items-center gap-3 text-[11px] sm:text-xs font-mono text-slate-400 tabular-nums flex-wrap">
            ${isLocked
              ? `<span>Zona Akumulasi, Target Swing &amp; Risiko <strong class="text-[#D4AF6A]">PRO</strong></span>`
              : `<span>Zona <strong class="text-white">${formatAngkaInv(akumMin)}–${formatAngkaInv(akumMax)}</strong></span>
                 <span>Target <strong class="text-[#10B981]">${formatAngkaInv(tp)}</strong></span>
                 <span>Risiko <strong class="text-[#F43F5E]">${formatAngkaInv(sl)}</strong></span>`}
          </div>

          <div class="flex items-center gap-2 flex-wrap text-[10px] font-mono text-slate-400">
            ${hasAdData ? `<span class="px-2 py-0.5 rounded-md ${adRising ? "bg-emerald-500/10 text-emerald-300" : "bg-[#1F2530] text-slate-300"}">AD ${adRising ? "Naik ▲" : "Datar"}</span>` : ""}
            ${mfiVal > 0 ? `<span class="px-2 py-0.5 rounded-md bg-[#1F2530] text-slate-300">MFI <strong class="${mfiVal > 50 ? "text-emerald-300" : "text-slate-300"}">${mfiVal}</strong></span>` : ""}
            <span class="px-2 py-0.5 rounded-md bg-[#1F2530] text-slate-300">RVOL <strong class="text-[#D4AF6A]">${rvolVal}x</strong></span>
            ${atrPct > 0 ? `<span class="px-2 py-0.5 rounded-md bg-[#1F2530] text-slate-300">ATR ${atrPct}%</span>` : ""}
            ${rsText ? `<span class="px-2 py-0.5 rounded-md bg-[#1F2530] text-slate-300">RS <strong class="text-emerald-300">${rsText}</strong></span>` : ""}
          </div>
        </div>

        ${isExpanded ? `
          <div class="mt-4 pt-4 border-t border-[#2A303C] space-y-3.5" onclick="event.stopPropagation()">
            <!-- Peta Level Visual & Chart CTA -->
            <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3 space-y-3">
              <div class="flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <div class="text-xs font-bold text-white leading-snug">Peta Level Swing Terkalibrasi</div>
                  <div class="text-[10px] font-mono text-slate-400 mt-0.5">
                    Horizon: ${escHtmlInv(horizon)}${!isLocked && rrRatio ? ` • <span class="text-[#D4AF6A] font-semibold">R:R 1 : ${rrRatio}</span>` : ""}
                  </div>
                </div>
                <button type="button" onclick="bukaModalChart('${escapeHtmlAttrInv(item.ticker)}', 'INVESTMENT')" class="px-3 py-1.5 rounded-lg bg-[#D4AF6A]/15 hover:bg-[#D4AF6A]/25 border border-[#D4AF6A]/40 text-[#D4AF6A] font-mono font-bold text-[11px] whitespace-nowrap shrink-0 transition active:scale-95">
                  Peta Level ⤢
                </button>
              </div>

              ${showLevelBar ? `
                <div>
                  <div class="relative h-2.5 rounded-full bg-[#1E2430] border border-[#2A303C]">
                    <!-- Zona Akumulasi -->
                    <div class="absolute top-0 bottom-0 rounded-full bg-[#D4AF6A]/35 border border-[#D4AF6A]/70" style="left: ${zoneLeftNum.toFixed(1)}%; width: ${zoneWidthNum.toFixed(1)}%;"></div>
                    <!-- Titik Harga Live -->
                    <div class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-[#12151A] shadow-[0_0_8px_rgba(255,255,255,0.65)]" style="left: ${livePosNum.toFixed(1)}%;" title="Harga: ${formatAngkaInv(live)}"></div>
                  </div>
                  <div class="flex items-center justify-between mt-1.5 text-[10px] font-mono tabular-nums">
                    <span class="text-[#F43F5E]">SL ${formatAngkaInv(sl)}</span>
                    <span class="text-white font-semibold">● Live ${formatAngkaInv(live)}</span>
                    <span class="text-[#10B981]">TP ${formatAngkaInv(tp)}</span>
                  </div>
                </div>
              ` : ""}
            </div>
            ${isLocked ? `
              <div class="rounded-xl bg-[#12151A] border border-[#D4AF6A]/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div class="text-xs font-bold text-[#D4AF6A]">Rencana Akumulasi &amp; Target Multi-Bulan Terkunci</div>
                  <p class="text-[11px] text-slate-400 mt-0.5">Upgrade ke akses PRO untuk membuka Zona Akumulasi, Target Swing jangka menengah, dan Batas Risiko ATR.</p>
                </div>
                <button type="button" onclick="openPaywallModal()" class="px-4 py-2 rounded-xl bg-[#D4AF6A] hover:bg-[#e0be79] text-[#0D0F12] font-bold text-xs shrink-0 transition">Buka Akses PRO</button>
              </div>
            ` : `
              <div class="grid grid-cols-3 gap-2.5">
                <div class="bg-[#12151A] border border-[#2A303C] rounded-xl p-3">
                  <div class="text-[10px] font-mono text-slate-400 uppercase">Zona Akumulasi</div>
                  <div class="text-xs sm:text-sm font-extrabold font-mono text-white mt-0.5 tabular-nums">${formatAngkaInv(akumMin)} - ${formatAngkaInv(akumMax)}</div>
                  <div class="text-[10px] font-mono text-slate-400 mt-0.5">Area Pantau Bertahap</div>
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
                <p>${escHtmlInv(katalisBersih || "Terdeteksi pola akumulasi institusi bertahap didukung oleh katalis aksi korporasi dan perbaikan fundamental.")}</p>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <button type="button" onclick="salinPlanInvestment('${escapeHtmlAttrInv(item.ticker)}')" class="bg-[#D4AF6A] hover:bg-[#E2C285] text-[#12151A] font-extrabold px-4 py-1.5 rounded-full transition active:scale-95">
                  Salin Data ${escHtmlInv(item.ticker)}
                </button>
                <div class="flex items-center gap-3 font-mono text-[11px]">
                  <a href="https://www.tradingview.com/chart/?symbol=IDX:${encodeURIComponent(item.ticker)}" target="_blank" rel="noopener noreferrer" class="text-slate-300 hover:text-[#D4AF6A] hover:underline">TradingView ↗</a>
                </div>
              </div>
            `}
          </div>
        ` : ""}

        ${isExpanded && newsTitle ? `
        <div class="cf-signal-news-card mt-3 pt-3 border-t border-[#262D3B] flex items-center gap-3" onclick="event.stopPropagation()">
          ${newsImg ? `<img src="${escapeHtmlAttrInv(newsImg)}" alt="${escapeHtmlAttrInv(item.ticker)} catalyst" class="w-20 h-14 sm:w-24 sm:h-16 rounded-lg object-cover border border-stroke shrink-0 bg-canvas" loading="lazy" onerror="this.onerror=null;this.style.display='none';" />` : ""}
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 text-[10px] font-mono text-accent mb-0.5">
              <span class="font-bold">KATALIS KORPORASI</span>
              ${newsSource ? `<span class="text-gray-500">•</span><span class="text-gray-400 truncate">${escHtmlInv(newsSource)}${newsTime ? ` (${escHtmlInv(newsTime)})` : ""}</span>` : ""}
            </div>
            <p class="text-xs font-semibold text-gray-200 leading-snug line-clamp-2">${escHtmlInv(newsTitle)}</p>
            ${newsLink && /^https?:\/\//i.test(newsLink) ? `<a href="${escapeHtmlAttrInv(newsLink)}" target="_blank" rel="noopener noreferrer" class="inline-block mt-1 text-[10px] font-mono font-bold text-emerald-400 hover:underline">Buka Berita →</a>` : ""}
          </div>
        </div>
        ` : ""}
      </div>
    `;
  }

  function hydrasiHeaderInvestment(state, readyCount) {
    const root = document.getElementById("view-investment") || document;
    const appObj = typeof appState !== "undefined" ? appState : window.appState;
    const eodDate = (state && (state.tanggal_bursa || state.eod_date)) || (appObj && appObj.tanggal_bursa) || "-";
    const summaryText =
      (state && (state.ringkasan_strategi || state.alasan_seleksi || state.ringkasan)) ||
      (state && state.updated_at
        ? `Pemindaian katalis korporasi & akumulasi institusi selesai (Acuan EOD: ${eodDate}). Saat ini terdapat ${readyCount} emiten berstatus READY dengan skor ≥ ${INV_MIN_SCORE}/100.`
        : "Belum ada data pemindaian katalis korporasi dari server untuk sesi ini.");

    // 1. Update label Acuan EOD IDX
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

    // 2. Update kotak Ringkasan Penyaringan Katalis Korporasi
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

    const isLocked = isInvProLocked();
    const shockInfo = getInvShockState();

    if (shockInfo.blocked) {
      hydrasiHeaderInvestment(state, 0);
      if (katalisBox) katalisBox.classList.add("hidden");
      container.innerHTML = `
        <div class="rounded-2xl bg-gradient-to-br from-rose-950/90 via-[#1B1218] to-surface border-2 border-rose-500/70 p-6 text-center space-y-2.5 shadow-xl">
          <span class="px-2.5 py-1 rounded-lg bg-rose-500 text-white text-[10px] font-mono font-extrabold uppercase">MARKET SHOCK GUARD • AKTIF</span>
          <div class="text-sm sm:text-base font-extrabold text-rose-200">Macro Risk Guard Aktif (Severity: ${escHtmlInv(shockInfo.level || "HIGH")})</div>
          <p class="text-xs text-rose-100/90 max-w-lg mx-auto leading-relaxed">${escHtmlInv(shockInfo.reason)}</p>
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
              <span class="text-[11px] font-mono text-slate-400">${newsList.length} berita • geser →</span>
            </div>
            <div class="flex gap-3 overflow-x-auto pb-2 snap-x snap-mandatory">
              ${newsList.map((n) => {
                const titleText = n.judul || n.title || "Katalis Emiten Terdeteksi";
                const imgUrl = getRealImgUrlInv(n.gambar || n.image);
                const linkUrl = n.link || n.url || "#";
                return `
                  <div class="w-[260px] sm:w-[290px] shrink-0 snap-start bg-[#12151A] border border-[#2A303C] rounded-xl p-3 flex flex-col justify-between gap-2.5">
                    ${imgUrl ? `
                    <div class="w-full h-36 sm:h-40 rounded-lg overflow-hidden border border-[#2A303C] bg-canvas">
                      <img src="${escapeHtmlAttrInv(imgUrl)}" alt="${escapeHtmlAttrInv(titleText)}" class="w-full h-full object-cover" loading="lazy" onerror="this.onerror=null;this.parentElement.style.display='none';" />
                    </div>` : ""}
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
      items = items.filter((i) => {
        const tag = `${i.pilar_utama || ""} ${i.label_pilar || ""} ${i.tipe_katalis || ""}`.toUpperCase();
        const kat = String(i.katalis_korporasi || "").toLowerCase();
        return (
          tag.includes("KORPORASI") ||
          tag.includes("AKUISISI") ||
          tag.includes("BACKDOOR") ||
          tag.includes("RIGHTS_ISSUE") ||
          tag.includes("INJEKSI") ||
          kat.includes("dividen") ||
          kat.includes("akuisisi") ||
          kat.includes("rights issue")
        );
      });
    }
    else if (currentInvFilter === "ACCUM") {
      items = items.filter((i) => Number(i.harga_live || 0) <= Number(i.area_akumulasi_max || Infinity));
    }

    hydrasiHeaderInvestment(state, items.length);
    setTextSafeInv("count-reguler-inv", `${items.length} emiten`);

    if (items.length === 0) {
      container.innerHTML = `
        <div class="bg-[#1A1E26] border border-[#2A303C] rounded-2xl p-8 text-center">
          <div class="text-sm font-bold text-white">Belum Ada Kandidat Akumulasi Berstatus READY (Skor ≥ ${INV_MIN_SCORE})</div>
          <p class="text-xs text-slate-400 mt-1 max-w-md mx-auto">Mesin penyaring hanya menampilkan emiten dengan katalis valid yang berada di zona akumulasi (belum pucuk) dengan skor ≥ ${INV_MIN_SCORE}/100.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = items.map((item) => buatBarisWatchlistInvestment(item, isLocked)).join("");
  }

  function perbaruiTampilanInvestment() {
    const invObj = typeof investmentState !== "undefined" ? investmentState : window.investmentState;
    renderInvestment(invObj);
  }

  function salinPlanInvestment(ticker) {
    if (isInvProLocked()) {
      if (typeof window.openPaywallModal === "function") window.openPaywallModal();
      return;
    }
    const cleanTk = String(ticker || "").trim().toUpperCase();
    const vault = loadInvVault();
    const item = vault.items && vault.items[cleanTk];
    if (!item) return;

    const invObj = typeof investmentState !== "undefined" ? investmentState : window.investmentState;
    const eodDate = (invObj && (invObj.tanggal_bursa || invObj.eod_date)) || "-";
    const score = getInvNumericScore(item);
    const cal = kalibrasiLevelInvestment(item);

    const teks = [
      `CypherFlow — STAR GROUP (Catalyst & Accumulation Radar)`,
      `Acuan EOD: ${eodDate}`,
      `Emiten: ${item.ticker} (${String(item.status_ready || "READY").toUpperCase()} • ${getInvTagLabel(item)})`,
      `Harga Terakhir: ${fmtIdrInv(cal.live)}`,
      `Indikator Akumulasi: AD Line ${typeof item.ad_rising === "boolean" ? (item.ad_rising ? "Naik" : "Datar") : "-"} • MFI14 ${Number(item.mfi ?? 0) > 0 ? item.mfi : "-"} • RVOL ${Number(item.rvol ?? item.lonjakan_volume ?? 1).toFixed(1)}x${Number(item.atr_pct ?? 0) > 0 ? ` • ATR ${item.atr_pct}%` : ""}`, 
      `Zona Akumulasi: ${fmtIdrInv(cal.akumMin)} - ${fmtIdrInv(cal.akumMax)}`,
      `Target Swing (+${cal.tpPct}%): ${fmtIdrInv(cal.tp)}`,
      `Batas Risiko ATR (-${cal.slPct}%): ${fmtIdrInv(cal.sl)}`,
      `Horizon Waktu: ${getInvHorizon(item)}`,
      `Katalis: ${cleanKatalisTextInv(item.katalis_korporasi) || "-"}`,
      `Disclaimer: CypherFlow adalah alat penyaring data pasar (stock screener) independen, bukan penasihat investasi berizin OJK.`
    ].join("\n");

    salinClipboardInvSafe(teks);
    notifyInvSafe(`Parameter Akumulasi & Swing ${cleanTk} disalin.`, "ok");
  }

  function salinSemuaValidInvestment() {
    if (isInvProLocked()) {
      if (typeof window.openPaywallModal === "function") window.openPaywallModal();
      return;
    }
    if (isInvShockBlocked()) {
      notifyInvSafe("Radar ditahan sementara oleh Market Shock Guard.", "err");
      return;
    }
    const invObj = typeof investmentState !== "undefined" ? investmentState : window.investmentState;
    const rawIncomingList = toArrayInvSafe(
      invObj && (invObj.daftar_investment || invObj.kandidat_investment || invObj.daftar_sinyal || invObj.rekomendasi_investment)
    );
    const validList = sinkronisasiKandidatInvestmentTerkunci(
      rawIncomingList,
      toArrayInvSafe(invObj && (invObj.katalis_berita_terdeteksi || invObj.berita_katalis))
    );
    if (validList.length === 0) {
      notifyInvSafe(`Belum ada kandidat Akumulasi & Swing READY (Skor ≥ ${INV_MIN_SCORE}) untuk disalin.`, "err");
      return;
    }
    const eodDate = (invObj && (invObj.tanggal_bursa || invObj.eod_date)) || "-";
    const header = `CATALYST & ACCUMULATION READY — CypherFlow | STAR GROUP (${eodDate})\n\n`;
    const body = validList
      .map((i) => {
        const cal = kalibrasiLevelInvestment(i);
        const score = getInvNumericScore(i);
        return `${i.ticker} [READY] | Zona: ${cal.akumMin}-${cal.akumMax} | Target: ${cal.tp} (+${cal.tpPct}%) | Risiko: ${cal.sl} (-${cal.slPct}%)`;
      })
      .join("\n");

    salinClipboardInvSafe(header + body);
    notifyInvSafe(`${validList.length} parameter Akumulasi & Swing berhasil disalin.`, "ok");
  }

  window.setInvFilter = setInvFilter;
  window.toggleInvDetail = toggleInvDetail;
  window.renderInvestment = renderInvestment;
  window.perbaruiTampilanInvestment = perbaruiTampilanInvestment;
  window.evaluasiKelayakanInvestment = evaluasiKelayakanInvestment;
  window.kalibrasiLevelInvestment = kalibrasiLevelInvestment;
  window.sinkronisasiKandidatInvestmentTerkunci = sinkronisasiKandidatInvestmentTerkunci;
  window.salinPlanInvestment = salinPlanInvestment;
  window.salinSemuaValidInvestment = salinSemuaValidInvestment;
})();
