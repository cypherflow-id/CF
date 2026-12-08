import os
import re
import json
import time
import random
from concurrent.futures import ThreadPoolExecutor, as_completed
import requests
import firebase_admin
from firebase_admin import credentials, db
from datetime import datetime, timezone, timedelta

# Terhubung langsung ke Firebase Realtime Database CypherFlow
DB_URL = os.getenv(
    "FIREBASE_DB_URL",
    "https://cypherflow-42230-default-rtdb.asia-southeast1.firebasedatabase.app",
).strip()
SERVICE_ACCOUNT_RAW = os.getenv("FIREBASE_SERVICE_ACCOUNT", "").strip()
WIB = timezone(timedelta(hours=7))
MIN_HIGH_SCORE = int(os.getenv("MIN_SIGNAL_SCORE", "80"))

if not SERVICE_ACCOUNT_RAW:
    raise RuntimeError("Secret FIREBASE_SERVICE_ACCOUNT belum dipasang di GitHub Actions Secrets.")

if not firebase_admin._apps:
    cred_dict = json.loads(SERVICE_ACCOUNT_RAW)
    firebase_admin.initialize_app(
        credentials.Certificate(cred_dict),
        {"databaseURL": DB_URL},
    )

USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
]


def get_headers():
    return {
        "User-Agent": random.choice(USER_AGENTS),
        "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
        "Cache-Control": "no-cache",
        "Pragma": "no-cache",
    }


def is_market_session():
    now = datetime.now(WIB)
    if now.weekday() >= 5:
        return False
    mins = now.hour * 60 + now.minute
    # Sesi 1 (08:50 - 12:05) & Sesi 2 (13:25 - 16:00)
    return (530 <= mins <= 725) or (805 <= mins <= 960)


def pick_valid_price(*vals):
    """Ambil nilai harga pertama yang sah untuk saham screener BEI (> 1, utamakan >= 50)."""
    for v in vals:
        try:
            n = round(float(v or 0))
            if n >= 50:
                return n
        except (TypeError, ValueError):
            continue
    for v in vals:
        try:
            n = round(float(v or 0))
            if n > 1:
                return n
        except (TypeError, ValueError):
            continue
    return 0


def get_fraksi_bei(harga):
    h = round(float(harga or 0))
    if h >= 5000:
        return 25
    if h >= 2000:
        return 10
    if h >= 500:
        return 5
    if h >= 200:
        return 2
    return 1


def bulatkan_fraksi_bei(harga):
    h = round(float(harga or 0))
    if h <= 0:
        return 0
    f = get_fraksi_bei(h)
    return max(50, round(h / f) * f)


def compute_dynamic_levels(ref_price, atr_val=0, pct_tp=0.035, pct_sl=0.018):
    """Hitung Entry, Target TP, dan Cut Loss berbasis ATR / fraksi BEI."""
    entry = bulatkan_fraksi_bei(ref_price)
    tick = get_fraksi_bei(entry)

    if atr_val and atr_val > tick:
        tp_raw = entry + max(atr_val * 1.35, entry * pct_tp)
        sl_raw = entry - max(atr_val * 0.85, entry * pct_sl)
    else:
        tp_raw = entry * (1.0 + pct_tp)
        sl_raw = entry * (1.0 - pct_sl)

    target_tp = max(entry + tick * 3, bulatkan_fraksi_bei(tp_raw))
    cut_loss = bulatkan_fraksi_bei(sl_raw)
    if cut_loss >= entry - tick:
        cut_loss = max(50, entry - tick * 2)

    return entry, target_tp, cut_loss


def extract_last_series_price(item):
    """Ambil harga valid terakhir dari riwayat_harga atau intraday_series jika scalar corrupt."""
    intra = item.get("intraday_series")
    if isinstance(intra, list):
        for pt in reversed(intra):
            if isinstance(pt, dict):
                px = pick_valid_price(pt.get("price"), pt.get("close"))
                if px >= 50:
                    return px
    riw = item.get("riwayat_harga")
    if isinstance(riw, list):
        for v in reversed(riw):
            px = pick_valid_price(v)
            if px >= 50:
                return px
    return 0


def fetch_yahoo_symbol_quote(symbol, is_idx=False):
    """Ambil quote dari Yahoo Finance v8 chart (1m) untuk saham IDX maupun indeks/komoditas makro."""
    headers = {**get_headers(), "Accept": "application/json"}
    for host in ("query1.finance.yahoo.com", "query2.finance.yahoo.com"):
        try:
            url = f"https://{host}/v8/finance/chart/{symbol}?range=1d&interval=1m"
            r = requests.get(url, headers=headers, timeout=5)
            if r.status_code != 200:
                continue
            res0 = (r.json().get("chart", {}).get("result") or [{}])[0]
            meta = res0.get("meta", {})
            quote = (res0.get("indicators", {}).get("quote") or [{}])[0]

            if is_idx:
                closes = [c for c in (quote.get("close") or []) if isinstance(c, (int, float)) and c >= 50]
                highs = [h for h in (quote.get("high") or []) if isinstance(h, (int, float)) and h >= 50]
                lows = [l for l in (quote.get("low") or []) if isinstance(l, (int, float)) and l >= 50]
                opens = [o for o in (quote.get("open") or []) if isinstance(o, (int, float)) and o >= 50]

                last_c = closes[-1] if closes else 0
                price = pick_valid_price(meta.get("regularMarketPrice"), last_c)
                prev = pick_valid_price(meta.get("chartPreviousClose"), meta.get("previousClose"), price)
                open_px = pick_valid_price(meta.get("regularMarketOpen"), opens[0] if opens else 0)
                high_px = pick_valid_price(meta.get("regularMarketDayHigh"), max(highs) if highs else 0, price)
                low_px = pick_valid_price(meta.get("regularMarketDayLow"), min(lows) if lows else 0, price)

                vwap_px = 0
                raw_c = quote.get("close") or []
                raw_h = quote.get("high") or []
                raw_l = quote.get("low") or []
                raw_v = quote.get("volume") or []
                pv_sum = 0.0
                v_sum = 0.0
                for idx in range(min(len(raw_c), len(raw_v))):
                    c_val = raw_c[idx]
                    v_val = raw_v[idx]
                    if isinstance(c_val, (int, float)) and c_val >= 50 and isinstance(v_val, (int, float)) and v_val > 0:
                        h_val = raw_h[idx] if idx < len(raw_h) and isinstance(raw_h[idx], (int, float)) and raw_h[idx] >= 50 else c_val
                        l_val = raw_l[idx] if idx < len(raw_l) and isinstance(raw_l[idx], (int, float)) and raw_l[idx] >= 50 else c_val
                        typical = (h_val + l_val + c_val) / 3.0
                        pv_sum += typical * v_val
                        v_sum += v_val
                if v_sum > 0:
                    vwap_px = round(pv_sum / v_sum)

                if price >= 50:
                    return {
                        "price": price,
                        "prev": prev if prev >= 50 else price,
                        "open": open_px,
                        "high": high_px if high_px >= 50 else price,
                        "low": low_px if low_px >= 50 else price,
                        "vwap": vwap_px if vwap_px >= 50 else price,
                    }
            else:
                raw_closes = [c for c in (quote.get("close") or []) if isinstance(c, (int, float)) and c > 0]
                last_c = raw_closes[-1] if raw_closes else 0
                price = float(meta.get("regularMarketPrice") or last_c or 0)
                prev = float(meta.get("chartPreviousClose") or meta.get("previousClose") or price or 0)
                if price > 0:
                    pct = round(((price - prev) / prev) * 100, 2) if prev > 0 else 0.0
                    return {
                        "price": round(price, 2),
                        "prev": round(prev, 2),
                        "pct": pct,
                    }
        except Exception:
            continue
    return None


def fetch_live_idx(ticker):
    """Tarik harga real-time IDX dari Yahoo Finance 1m & Google Finance dengan validasi anti-nilai-1."""
    tk = ticker.replace(".JK", "").strip().upper()
    headers = get_headers()

    yq = fetch_yahoo_symbol_quote(f"{tk}.JK", is_idx=True)
    if yq and yq.get("price", 0) >= 50:
        return yq

    # Google Finance IDX Fallback Feed
    try:
        r = requests.get(f"https://www.google.com/finance/quote/{tk}:IDX", headers=headers, timeout=5)
        if r.status_code == 200:
            m_last = re.search(r'data-last-price="([0-9.]+)"', r.text)
            m_prev = re.search(r'data-previous-close="([0-9.]+)"', r.text)
            if m_last:
                price = round(float(m_last.group(1)))
                prev = round(float(m_prev.group(1))) if m_prev else price
                if price >= 50:
                    return {
                        "price": price,
                        "prev": prev if prev >= 50 else price,
                        "open": 0,
                        "high": price,
                        "low": price,
                        "vwap": price,
                    }
    except Exception:
        pass

    return None


def fetch_macro_quotes_live(existing_macro):
    """Ambil kuotasi makro real-time (IHSG, USD/IDR, GOLD, OIL, NIKKEI) secara paralel."""
    existing = existing_macro if isinstance(existing_macro, dict) else {}
    symbols = {
        "ihsg": "%5EJKSE",
        "usdidr": "IDR%3DX",
        "gold": "GC%3DF",
        "oil": "CL%3DF",
        "nikkei": "%5EN225",
    }
    results = {}

    with ThreadPoolExecutor(max_workers=5) as pool:
        fut_map = {pool.submit(fetch_yahoo_symbol_quote, sym, False): key for key, sym in symbols.items()}
        for fut in as_completed(fut_map):
            key = fut_map[fut]
            try:
                q = fut.result()
                if q and q.get("price", 0) > 0:
                    results[key] = q
            except Exception:
                pass

    # Fallback langsung FX USD/IDR jika Yahoo IDR=X gagal
    if "usdidr" not in results:
        for fx_url in ("https://open.er-api.com/v6/latest/USD", "https://api.frankfurter.app/latest?from=USD&to=IDR"):
            try:
                r = requests.get(fx_url, headers=get_headers(), timeout=4)
                if r.status_code == 200:
                    idr = float(r.json().get("rates", {}).get("IDR") or 0)
                    if idr > 1000:
                        prev_idr = float((existing.get("usdidr") or {}).get("price") or idr)
                        pct_idr = round(((idr - prev_idr) / prev_idr) * 100, 2) if prev_idr > 1000 and prev_idr != idr else float((existing.get("usdidr") or {}).get("pct") or 0)
                        results["usdidr"] = {"price": round(idr, 2), "pct": pct_idr}
                        break
            except Exception:
                pass

    # Fallback langsung Gold via PAXGUSDT jika GC=F gagal
    if "gold" not in results:
        for g_url in ("https://api.binance.com/api/v3/ticker/24hr?symbol=PAXGUSDT", "https://data-api.binance.vision/api/v3/ticker/24hr?symbol=PAXGUSDT"):
            try:
                r = requests.get(g_url, headers=get_headers(), timeout=4)
                if r.status_code == 200:
                    d = r.json()
                    px = float(d.get("lastPrice") or 0)
                    pct = float(d.get("priceChangePercent") or 0)
                    if px > 500:
                        results["gold"] = {"price": round(px, 2), "pct": round(pct, 2)}
                        break
            except Exception:
                pass

    return results


def heal_and_update_signal_item(item, live_data, now_wib, jam_str, ts_now, mode="bpjs"):
    """Perbarui harga live secara konsisten ke semua alias field + perbaiki level 50-53-50."""
    series_px = extract_last_series_price(item)
    existing_ref = pick_valid_price(
        item.get("harga_close"),
        item.get("close"),
        item.get("prev_close"),
        item.get("harga_live"),
        item.get("harga"),
        item.get("price"),
        item.get("vwap"),
        series_px,
    )

    if live_data and live_data["price"] >= 50:
        price = live_data["price"]
        if existing_ref >= 50 and abs(price - existing_ref) / existing_ref > 0.45:
            price = existing_ref
        prev_close = pick_valid_price(item.get("harga_close"), item.get("prev_close"), item.get("close"), live_data["prev"], price)
        open_px = live_data["open"] if live_data["open"] >= 50 else pick_valid_price(item.get("harga_open"))
        high_px = max(price, live_data["high"], pick_valid_price(item.get("high_today")))
        low_candidates = [x for x in [price, live_data["low"], pick_valid_price(item.get("low_today"))] if x >= 50]
        low_px = min(low_candidates) if low_candidates else price
        vwap_px = live_data["vwap"] if live_data["vwap"] >= 50 else pick_valid_price(item.get("vwap"), price)
    else:
        if existing_ref < 50:
            return False
        price = existing_ref
        prev_close = pick_valid_price(item.get("harga_close"), item.get("prev_close"), item.get("close"), price)
        open_px = pick_valid_price(item.get("harga_open"))
        high_px = max(price, pick_valid_price(item.get("high_today")))
        low_px = pick_valid_price(item.get("low_today"), price)
        vwap_px = pick_valid_price(item.get("vwap"), price)

    pct = round(((price - prev_close) / prev_close) * 100, 2) if prev_close >= 50 else 0.0

    if open_px >= 50:
        item["harga_open"] = open_px
    elif not item.get("harga_open") and now_wib.hour >= 9:
        item["harga_open"] = price

    item["harga_live"] = price
    item["harga"] = price
    item["price"] = price
    item["last_price"] = price
    item["harga_sekarang"] = price
    item["harga_close"] = prev_close
    item["close"] = prev_close
    item["prev_close"] = prev_close
    item["persen_live"] = pct
    item["persen_naik"] = pct
    item["persen_harian"] = pct
    item["high_today"] = high_px
    item["low_today"] = low_px
    if vwap_px >= 50:
        item["vwap"] = vwap_px
    item["live_updated_wib"] = jam_str
    item["live_updated_ts"] = ts_now * 1000

    entry = pick_valid_price(item.get("entry"), item.get("max_beli_pagi"))
    tp = pick_valid_price(item.get("target_tp"), item.get("tp"))
    sl = pick_valid_price(item.get("cut_loss"), item.get("sl"))
    atr_val = float(item.get("atr_value") or 0)

    if mode in ("bpjs", "scalping") and price > 50 and (entry <= 50 or tp <= 53 or sl <= 50):
        pct_tp = 0.04 if mode == "bpjs" else 0.035
        pct_sl = 0.02 if mode == "bpjs" else 0.018
        entry, tp, sl = compute_dynamic_levels(price, atr_val=atr_val, pct_tp=pct_tp, pct_sl=pct_sl)
        item["entry"] = entry
        item["max_beli_pagi"] = entry
        item["target_tp"] = tp
        item["tp"] = tp
        item["cut_loss"] = sl
        item["sl"] = sl

    prev_status = str(item.get("status_live_tpsl") or item.get("status") or "").upper()
    sinyal_upper = str(item.get("sinyal") or "").upper()
    is_preopen_watch = sinyal_upper in ("WATCHLIST PAGI", "RADAR PRE-OPEN")

    if mode in ("bpjs", "scalping") and not is_preopen_watch:
        curr_open = pick_valid_price(item.get("harga_open"))
        if curr_open >= 50 and prev_close >= 50 and entry >= 50:
            gap_pct = round(((curr_open - prev_close) / prev_close) * 100, 2)
            item["selisih_gap_persen"] = gap_pct
            item["status_gap"] = "LAYAK BELI" if curr_open <= entry else "LEWATI GAP"

        if prev_status in ("HIT TP", "HIT SL"):
            item["status_live_tpsl"] = prev_status
        else:
            if tp >= 50 and (high_px >= tp or price >= tp):
                item["status_live_tpsl"] = "HIT TP"
            elif sl >= 50 and ((low_px >= 50 and low_px <= sl) or price <= sl):
                item["status_live_tpsl"] = "HIT SL"
            elif curr_open >= 50 or is_market_session():
                item["status_live_tpsl"] = "LIVE MARKET"

    score = int(item.get("score_sinyal") or item.get("skor_multibagger") or 82)
    item["score_sinyal"] = max(score, 80) if item.get("status_ready") == "READY" else score
    if item.get("status_live_tpsl") == "HIT SL" or item.get("status_gap") == "LEWATI GAP":
        item["status_ready"] = "WAIT"
    elif int(item.get("score_sinyal", 0)) >= MIN_HIGH_SCORE:
        item["status_ready"] = "READY"
        item["probabilitas_label"] = f"READY • SCORE {item['score_sinyal']}/100"

    series = item.get("intraday_series")
    if not isinstance(series, list):
        series = []
    series = [pt for pt in series if isinstance(pt, dict) and pick_valid_price(pt.get("price")) >= 50]

    if not series or series[-1].get("price") != price or (ts_now - int(series[-1].get("ts", 0))) >= 60:
        series.append({
            "time": now_wib.strftime("%H:%M"),
            "ts": ts_now,
            "price": price,
            "high": high_px,
            "low": low_px,
        })
        item["intraday_series"] = series[-90:]

    riw = item.get("riwayat_harga")
    if isinstance(riw, list) and len(riw) > 0:
        clean_riw = [round(float(x)) for x in riw if isinstance(x, (int, float)) and x >= 50]
        if clean_riw:
            clean_riw[-1] = price
            item["riwayat_harga"] = clean_riw[-30:]

    return True


def archive_hit_signals(today_str, hit_items, tipe_sinyal):
    """Arsipkan otomatis emiten yang menyentuh HIT TP / HIT SL ke bpjs_history/{today_str}."""
    if not hit_items:
        return
    try:
        hist_ref = db.reference(f"bpjs_history/{today_str}")
        hist_data = hist_ref.get() or {}
        daftar_sinyal = hist_data.get("daftar_sinyal") or []
        scalp_sinyal = hist_data.get("scalping_sinyal") or []

        for item in hit_items:
            tk = str(item.get("ticker") or "").upper()
            if not tk:
                continue
            st = str(item.get("status_live_tpsl") or "").upper()
            is_tp = st == "HIT TP"
            exit_px = pick_valid_price(item.get("target_tp"), item.get("harga_live")) if is_tp else pick_valid_price(item.get("cut_loss"), item.get("harga_live"))
            archived = {
                **item,
                "ticker": tk,
                "tipe_sinyal": tipe_sinyal,
                "hasil": "KENA TP (PROFIT)" if is_tp else "KENA SL (CUT LOSS)",
                "harga_exit": exit_px,
                "tgl_exit": today_str,
                "archived_at_wib": datetime.now(WIB).strftime("%H.%M WIB"),
            }

            idx_main = next(
                (i for i, x in enumerate(daftar_sinyal) if isinstance(x, dict) and str(x.get("ticker", "")).upper() == tk and x.get("tipe_sinyal") == tipe_sinyal),
                -1,
            )
            if idx_main >= 0:
                daftar_sinyal[idx_main] = archived
            else:
                daftar_sinyal.insert(0, archived)

            if tipe_sinyal == "SCALPING":
                idx_sc = next(
                    (i for i, x in enumerate(scalp_sinyal) if isinstance(x, dict) and str(x.get("ticker", "")).upper() == tk),
                    -1,
                )
                if idx_sc >= 0:
                    scalp_sinyal[idx_sc] = archived
                else:
                    scalp_sinyal.insert(0, archived)

        hist_ref.update({
            "tanggal_bursa": today_str,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "daftar_sinyal": daftar_sinyal,
            "scalping_sinyal": scalp_sinyal,
        })
    except Exception as e:
        print("Gagal arsip HIT TP/SL:", e)


def sync_once():
    now_wib = datetime.now(WIB)
    today_str = now_wib.strftime("%Y-%m-%d")
    jam_str = now_wib.strftime("%H:%M:%S WIB")
    ts_now = int(time.time())
    ts_ms = ts_now * 1000

    # Baca semua node sinyal & macro sekaligus agar kumpulkan ticker unik untuk parallel fetch
    bpjs_ref = db.reference("bpjs_signals")
    scalp_ref = db.reference("scalping_signals")
    inv_ref = db.reference("investment_signals")
    macro_ref = db.reference("macro_quotes")

    bpjs = bpjs_ref.get() or {}
    scalp = scalp_ref.get() or {}
    inv = inv_ref.get() or {}
    existing_macro = macro_ref.get() or {}

    daftar_bpjs = bpjs.get("daftar_sinyal") or []
    daftar_scalp = scalp.get("daftar_scalping") or []
    daftar_inv = inv.get("daftar_investment") or []

    unique_tickers = set()
    for lst in (daftar_bpjs, daftar_scalp, daftar_inv):
        if isinstance(lst, list):
            for item in lst:
                if isinstance(item, dict):
                    tk = str(item.get("ticker") or "").replace(".JK", "").strip().upper()
                    if tk:
                        unique_tickers.add(tk)

    # Fetch paralel seluruh saham aktif + macro_quotes secara bersamaan
    price_cache = {}
    macro_updates = {}

    with ThreadPoolExecutor(max_workers=10) as pool:
        ticker_futures = {pool.submit(fetch_live_idx, tk): tk for tk in unique_tickers}
        macro_future = pool.submit(fetch_macro_quotes_live, existing_macro)

        for fut in as_completed(ticker_futures):
            tk = ticker_futures[fut]
            try:
                price_cache[tk] = fut.result()
            except Exception:
                price_cache[tk] = None

        try:
            macro_updates = macro_future.result() or {}
        except Exception:
            macro_updates = {}

    # 0. Update Macro Quotes (IHSG, USD/IDR, GOLD, OIL, NIKKEI) ke Firebase RTDB
    if macro_updates:
        macro_payload = {}
        for k, q in macro_updates.items():
            if q and q.get("price", 0) > 0:
                macro_payload[k] = {
                    "price": q["price"],
                    "pct": q.get("pct", 0.0),
                    "updated_wib": jam_str,
                    "ts": ts_ms,
                }
        if macro_payload:
            macro_payload["updated_at"] = datetime.now(timezone.utc).isoformat()
            macro_payload["ts"] = ts_ms
            macro_ref.update(macro_payload)

    # 1. Sync Morning Flow (node database: bpjs_signals)
    changed_bpjs = False
    hit_bpjs = []
    for item in daftar_bpjs:
        if not isinstance(item, dict):
            continue
        tk = str(item.get("ticker") or "").replace(".JK", "").strip().upper()
        if not tk:
            continue
        prev_st = str(item.get("status_live_tpsl") or "").upper()
        if heal_and_update_signal_item(item, price_cache.get(tk), now_wib, jam_str, ts_now, mode="bpjs"):
            changed_bpjs = True
            new_st = str(item.get("status_live_tpsl") or "").upper()
            if prev_st not in ("HIT TP", "HIT SL") and new_st in ("HIT TP", "HIT SL"):
                hit_bpjs.append(item)

    if changed_bpjs:
        bpjs_ref.update({
            "daftar_sinyal": daftar_bpjs,
            "live_updated_wib": jam_str,
            "live_price_updated_at": datetime.now(timezone.utc).isoformat(),
        })
    if hit_bpjs:
        archive_hit_signals(today_str, hit_bpjs, "BPJS")

    # 2. Sync Intraday Momentum / Tape Scanner (node database: scalping_signals)
    changed_scalp = False
    hit_scalp = []
    for item in daftar_scalp:
        if not isinstance(item, dict):
            continue
        tk = str(item.get("ticker") or "").replace(".JK", "").strip().upper()
        if not tk:
            continue
        prev_st = str(item.get("status_live_tpsl") or "").upper()
        if heal_and_update_signal_item(item, price_cache.get(tk), now_wib, jam_str, ts_now, mode="scalping"):
            changed_scalp = True
            new_st = str(item.get("status_live_tpsl") or "").upper()
            if prev_st not in ("HIT TP", "HIT SL") and new_st in ("HIT TP", "HIT SL"):
                hit_scalp.append(item)

    if changed_scalp:
        scalp_ref.update({
            "daftar_scalping": daftar_scalp,
            "updated_wib": jam_str,
            "live_price_updated_at": datetime.now(timezone.utc).isoformat(),
        })
    if hit_scalp:
        archive_hit_signals(today_str, hit_scalp, "SCALPING")

    # 3. Sync Catalyst & Accum (node database: investment_signals)
    changed_inv = False
    for item in daftar_inv:
        if not isinstance(item, dict):
            continue
        tk = str(item.get("ticker") or "").replace(".JK", "").strip().upper()
        if not tk:
            continue
        if heal_and_update_signal_item(item, price_cache.get(tk), now_wib, jam_str, ts_now, mode="investment"):
            changed_inv = True

    if changed_inv:
        inv_ref.update({
            "daftar_investment": daftar_inv,
            "live_updated_wib": jam_str,
            "live_price_updated_at": datetime.now(timezone.utc).isoformat(),
        })

    # 4. Update telemetry timestamp di bpjs_meta
    try:
        db.reference("bpjs_meta").update({
            "last_live_chart_sync": datetime.now(timezone.utc).isoformat(),
            "last_live_chart_wib": jam_str,
        })
    except Exception:
        pass

    print(
        f"[{jam_str}] CypherFlow Parallel Sync selesai "
        f"(Macro={len(macro_updates)}, Morning={changed_bpjs}, Intraday={changed_scalp}, Catalyst={changed_inv}, Tickers={len(price_cache)})"
    )


if __name__ == "__main__":
    is_manual = os.getenv("GITHUB_EVENT_NAME") == "workflow_dispatch"
    if not is_market_session() and is_manual:
        sync_once()
        print("Tes manual di luar sesi bursa BEI selesai.")
    else:
        # Berjalan maksimal 50 menit per trigger workflow agar tidak terkena timeout GitHub Actions
        start_ts = time.time()
        while time.time() - start_ts < 3000:
            if not is_market_session():
                print("Di luar sesi bursa BEI. Selesai.")
                break
            try:
                sync_once()
            except Exception as e:
                print("Error sync:", e)
            # Siklus responsif 8-11 detik (fetch paralel sudah ~1.5-2.5 detik)
            time.sleep(8 + random.uniform(0, 3))
