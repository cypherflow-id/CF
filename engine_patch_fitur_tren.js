  async function fetchTrendFeatures(tickers = []) {
    try {
      if (!Array.isArray(tickers) || tickers.length === 0) return {};
      const res = await fetchWithTimeout("https://scanner.tradingview.com/indonesia/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...BROWSER_HEADERS },
        body: JSON.stringify({
          symbols: { tickers: tickers.map(t => `IDX:${t}`), query: { types: [] } },
          columns: ["name", "close", "SMA20", "SMA50", "RSI", "High.1M"]
        })
      }, 10000).then(r => r.json());
      const out = {};
      for (const row of (res.data || [])) {
        const d = row.d || [];
        const tk = String(d[0] || "").toUpperCase();
        if (!tk) continue;
        const close = Number(d[1]) || 0;
        const sma20 = Number(d[2]) || 0;
        const sma50 = Number(d[3]) || 0;
        const rsi = Number(d[4]) || 0;
        const high1m = Number(d[5]) || 0;
        out[tk] = {
          sma20: sma20 > 0 ? Math.round(sma20) : null,
          sma50: sma50 > 0 ? Math.round(sma50) : null,
          rsi14: rsi > 0 ? Number(rsi.toFixed(1)) : null,
          high_1m: high1m > 0 ? Math.round(high1m) : null,
          di_atas_sma20: close > 0 && sma20 > 0 ? close > sma20 : null,
          jarak_high_1m_persen: close > 0 && high1m > 0 ? Number(((high1m - close) / high1m * 100).toFixed(2)) : null
        };
      }
      return out;
    } catch (_) {
      return {};
    }
  }
