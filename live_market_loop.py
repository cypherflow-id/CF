import os
import re
import json
import time
import random
import requests
import firebase_admin
from firebase_admin import credentials, db
from datetime import datetime, timezone, timedelta

# Terhubung langsung ke Firebase Realtime Database (CypherFlow — STAR GROUP)
DB_URL = os.getenv(
    "FIREBASE_DB_URL",
    "https://cypherflow-42230-default-rtdb.asia-southeast1.firebasedatabase.app",
).strip().rstrip("/")
SERVICE_ACCOUNT_RAW = os.getenv("FIREBASE_SERVICE_ACCOUNT", "").strip()
WIB = timezone(timedelta(hours=7))

# Ambang Batas Circuit Breaker Real-Time
IHSG_CRASH_PCT = -2.50       # Blokir total jika IHSG turun <= -2.50%
IHSG_RECOVER_PCT = -1.80     # Buka blokir otomatis jika IHSG pulih > -1.80%
AVG_STOCK_CRASH_PCT = -3.00  # Cadangan: rata-rata saham pantauan turun <= -3.00%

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
    }


def is_market_session():
    now = datetime.now(WIB)
    if now.weekday() >= 5:
        return False
    mins = now.hour * 60 + now.minute
    # Sesi 1 (08:55 - 12:05 WIB) & Sesi 2 (13:25 - 15:55 WIB)
    return (535 <= mins <= 725) or (805 <= mins <= 955)


def fetch_live_ihsg():
    """Ambil harga & perubahan persen real-time IHSG (^JKSE / COMPOSITE:IDX)."""
    headers = get_headers()

    # 1. Google Finance IHSG (COMPOSITE:IDX)
    try:
        r = requests.get("https://www.google.com/finance/quote/COMPOSITE:IDX", headers=headers, timeout=6)
        if r.status_code == 200:
            m_last = re.search(r'data-last-price="([0-9.]+)"', r.text)
            m_prev = re.search(r'data-previous-close="([0-9.]+)"', r.text)
            if m_last:
                price = float(m_last.group(1))
                prev = float(m_prev.group(1)) if m_prev else price
                if price > 0 and prev > 0:
                    pct = round(((price - prev) / prev) * 100, 2)
                    return round(price, 2), round(prev, 2), pct
    except Exception:
        pass

    # 2. Yahoo Finance Fallback (^JKSE)
    try:
        r = requests.get(
            "https://query1.finance.yahoo.com/v8/finance/chart/%5EJKSE?range=1d&interval=1m",
            headers=headers,
            timeout=6,
        )
        if r.status_code == 200:
            meta = r.json().get("chart", {}).get("result", [{}])[0].get("meta", {})
            price = float(meta.get("regularMarketPrice", 0))
            prev = float(meta.get("chartPreviousClose", price))
            if price > 0 and prev > 0:
                pct = round(((price - prev) / prev) * 100, 2)
                return round(price, 2), round(prev, 2), pct
    except Exception:
        pass

    return 0.0, 0.0, 0.0


def fetch_live_idx(ticker):
    tk = ticker.replace(".JK", "").strip().upper()
    headers = get_headers()

    # 1. Google Finance IDX Feed (Real-Time)
    try:
        r = requests.get(f"https://www.google.com/finance/quote/{tk}:IDX", headers=headers, timeout=6)
        if r.status_code == 200:
            m_last = re.search(r'data-last-price="([0-9.]+)"', r.text)
            m_prev = re.search(r'data-previous-close="([0-9.]+)"', r.text)
            if m_last:
                price = round(float(m_last.group(1)))
                prev = round(float(m_prev.group(1))) if m_prev else price
                if price > 0:
                    return price, prev
    except Exception:
        pass

    # 2. Yahoo Finance Fallback Feed
    try:
        r = requests.get(
            f"https://query1.finance.yahoo.com/v8/finance/chart/{tk}.JK?range=1d&interval=1m",
            headers=headers,
            timeout=6,
        )
        if r.status_code == 200:
            meta = r.json().get("chart", {}).get("result", [{}])[0].get("meta", {})
            price = round(float(meta.get("regularMarketPrice", 0)))
            prev = round(float(meta.get("chartPreviousClose", price)))
            if price > 0:
                return price, prev
    except Exception:
        pass

    return 0, 0


def append_intraday_point(item, now_wib, ts_now, price):
    series = item.get("intraday_series") or []
    if not isinstance(series, list):
        series = []

    if not series:
        series.append({
            "time": now_wib.strftime("%H:%M"),
            "ts": ts_now,
            "price": price,
            "high": price,
            "low": price,
        })
    else:
        last_pt = series[-1]
        last_ts = int(last_pt.get("ts", 0))
        if (ts_now - last_ts) >= 60:
            series.append({
                "time": now_wib.strftime("%H:%M"),
                "ts": ts_now,
                "price": price,
                "high": price,
                "low": price,
            })
        elif int(last_pt.get("price", 0)) != price:
            last_pt["price"] = price
            last_pt["high"] = max(price, int(last_pt.get("high") or price))
            low_cur = int(last_pt.get("low") or price)
            last_pt["low"] = min(price, low_cur) if low_cur > 0 else price
            series[-1] = last_pt

    item["intraday_series"] = series[-90:]

    spark = item.get("riwayat_harga")
    if isinstance(spark, list) and len(spark) >= 2:
        spark[-1] = price
        item["riwayat_harga"] = spark


def update_item_live_fields(item, price, prev, now_wib, ts_now, jam_str, preserve_preopen=False):
    base_close = round(float(item.get("prev_close") or item.get("harga_close") or prev or price))
    pct = round(((price - base_close) / base_close) * 100, 2) if base_close > 0 else 0.0

    if not item.get("harga_open") and now_wib.hour == 9 and now_wib.minute <= 15:
        item["harga_open"] = price

    item["harga_live"] = price
    item["harga_sekarang"] = price
    item["persen_live"] = pct
    item["persen_harian"] = pct
    item["high_today"] = max(price, round(float(item.get("high_today") or 0)))
    low_prev = round(float(item.get("low_today") or price))
    item["low_today"] = min(price, low_prev) if low_prev > 0 else price
    item["live_updated_wib"] = jam_str

    if preserve_preopen:
        sinyal_upper = str(item.get("sinyal") or "").upper()
        is_preopen = sinyal_upper in ("WATCHLIST PAGI", "RADAR PRE-OPEN")
        is_rejected = sinyal_upper in ("BATAL ORDERBOOK", "FILTER OB DITAHAN", "LEWATI GAP", "GAP MELEBIHI AREA")
        open_px = round(float(item.get("harga_open") or 0))
        max_entry = round(float(item.get("max_beli_pagi") or item.get("area_beli_max") or base_close))

        if not is_preopen and not is_rejected and open_px > 0 and base_close > 0:
            item["selisih_gap_persen"] = round(((open_px - base_close) / base_close) * 100, 2)
            item["status_gap"] = "DALAM AREA PANTAU" if open_px <= max_entry else "GAP MELEBIHI AREA"

    append_intraday_point(item, now_wib, ts_now, price)
    return pct


def evaluate_realtime_circuit_breaker(ihsg_price, ihsg_pct, stock_pct_map, jam_str):
    """
    Evaluasi guncangan pasar real-time setiap 20 detik.
    Langsung memblokir sinyal di Firebase jika IHSG atau rata-rata saham anjlok ekstrem.
    """
    pct_values = list(stock_pct_map.values())
    avg_stock_pct = round(sum(pct_values) / len(pct_values), 2) if len(pct_values) >= 3 else 0.0

    ihsg_triggered = (ihsg_price > 0 and ihsg_pct <= IHSG_CRASH_PCT)
    basket_triggered = (len(pct_values) >= 3 and avg_stock_pct <= AVG_STOCK_CRASH_PCT)
    is_crash = ihsg_triggered or basket_triggered

    guard_ref = db.reference("macro_guard")
    current_guard = guard_ref.get() or {}
    triggered_by = str(current_guard.get("shock_triggered_by") or "")

   is_jam_bursa = (now_wib.weekday() < 5) and (
        (now_wib.hour == 9 and now_wib.minute >= 0) or
        (10 <= now_wib.hour <= 14) or
        (now_wib.hour == 15 and now_wib.minute <= 55)
    )
    if is_crash and is_jam_bursa:
        if is_crash and (now_wib.weekday() < 5 and (9 <= now_wib.hour <= 14 or (now_wib.hour == 15 and now_wib.minute <= 55))):
            if ihsg_triggered:
                headline = f"ALERT CIRCUIT BREAKER: IHSG Anjlok {ihsg_pct:.2f}% ke Level {ihsg_price:,.2f}"
        if ihsg_triggered:
            headline = f"ALERT CIRCUIT BREAKER: IHSG Anjlok {ihsg_pct:.2f}% ke Level {ihsg_price:,.2f}"
            reason = (
                f"Penurunan tajam indeks IHSG ({ihsg_pct:.2f}%) melewati batas darurat {IHSG_CRASH_PCT:.1f}% "
                f"pada pemantauan live 20 detik ({jam_str}). Seluruh rencana beli diblokir otomatis."
            )
        else:
            headline = f"ALERT CIRCUIT BREAKER: Rata-Rata Saham Pantauan Turun {avg_stock_pct:.2f}%"
            reason = (
                f"Tekanan jual serentak terdeteksi pada saham pantauan (rata-rata {avg_stock_pct:.2f}%) "
                f"pada feed live 20 detik ({jam_str}). Seluruh trade plan ditangguhkan sementara."
            )

        shock_payload = {
            "shock_halt": True,
            "block_signals": True,
            "shock_level": "EXTREME",
            "shock_headline": headline,
            "shock_reason": reason,
            "shock_source": "CypherFlow 20s Live Circuit Breaker",
            "shock_summary": reason,
            "shock_time": jam_str,
            "shock_triggered_by": "LIVE_CIRCUIT_BREAKER",
            "trigger_news": {
                "judul": headline,
                "sumber": "IDX Live Feed • Circuit Breaker 20s",
                "ringkasan": reason,
                "waktu": jam_str,
                "link": ""
            }
        }

        guard_ref.update(shock_payload)
        db.reference("bpjs_signals").update({
            "shock_halt": True,
            "block_signals": True,
            "shock_level": "EXTREME",
            "shock_headline": headline,
            "shock_reason": reason,
            "shock_time": jam_str,
        })
        db.reference("scalping_signals").update({
            "shock_halt": True,
            "block_signals": True,
            "shock_level": "EXTREME",
            "shock_headline": headline,
            "shock_reason": reason,
            "shock_time": jam_str,
        })
        print(f"[{jam_str}] [CIRCUIT BREAKER AKTIF] {headline}")

    else:
        # Hanya buka blokir otomatis jika sebelumnya dikunci oleh Circuit Breaker & IHSG sudah pulih
        if triggered_by == "LIVE_CIRCUIT_BREAKER":
            recovered = (ihsg_price <= 0 or ihsg_pct > IHSG_RECOVER_PCT) and (avg_stock_pct > -2.0)
            if recovered:
                clear_payload = {
                    "shock_halt": False,
                    "block_signals": False,
                    "shock_level": "NORMAL",
                    "shock_headline": "",
                    "shock_reason": "",
                    "shock_summary": "",
                    "shock_triggered_by": "",
                    "trigger_news": None,
                }
                guard_ref.update(clear_payload)
                db.reference("bpjs_signals").update({
                    "shock_halt": False,
                    "block_signals": False,
                    "shock_level": "NORMAL",
                })
                db.reference("scalping_signals").update({
                    "shock_halt": False,
                    "block_signals": False,
                    "shock_level": "NORMAL",
                })
                print(f"[{jam_str}] [CIRCUIT BREAKER PULIH] IHSG kembali normal ({ihsg_pct:.2f}%).")


def sync_once():
    now_wib = datetime.now(WIB)
    jam_str = now_wib.strftime("%H:%M:%S WIB")
    ts_now = int(time.time())
    quote_cache = {}
    stock_pct_map = {}

    def get_cached_quote(tk):
        clean_tk = tk.replace(".JK", "").strip().upper()
        if clean_tk not in quote_cache:
            quote_cache[clean_tk] = fetch_live_idx(clean_tk)
        return quote_cache[clean_tk]

    # 0. Ambil IHSG Real-Time untuk evaluasi Circuit Breaker
    ihsg_price, ihsg_prev, ihsg_pct = fetch_live_ihsg()
    if ihsg_price > 0:
        db.reference("macro_quotes/ihsg").update({
            "price": ihsg_price,
            "pct": ihsg_pct,
            "updated_wib": jam_str,
        })

    # 1. Sync Morning Flow (bpjs_signals)
    bpjs_ref = db.reference("bpjs_signals")
    bpjs = bpjs_ref.get() or {}
    daftar_bpjs = bpjs.get("daftar_sinyal") or []
    if (now_wib.hour == 8 and now_wib.minute >= 50) or (now_wib.hour == 9 and now_wib.minute <= 3):
        daftar_bpjs = []
    changed_bpjs = False

    for item in daftar_bpjs:
        if not isinstance(item, dict):
            continue
        tk = item.get("ticker")
        if not tk:
            continue
        price, prev = get_cached_quote(tk)
        if price > 0:
            pct = update_item_live_fields(item, price, prev, now_wib, ts_now, jam_str, preserve_preopen=True)
            stock_pct_map[tk.upper()] = pct
            changed_bpjs = True

    if changed_bpjs:
        bpjs_ref.update({
            "daftar_sinyal": daftar_bpjs,
            "live_price_updated_at": datetime.now(timezone.utc).isoformat(),
        })

    # 2. Sync Intraday Momentum (scalping_signals)
    scalp_ref = db.reference("scalping_signals")
    scalp = scalp_ref.get() or {}
    daftar_scalp = scalp.get("daftar_scalping") or []
    changed_scalp = False

    for item in daftar_scalp:
        if not isinstance(item, dict):
            continue
        tk = item.get("ticker")
        if not tk:
            continue
        price, prev = get_cached_quote(tk)
        if price > 0:
            pct = update_item_live_fields(item, price, prev, now_wib, ts_now, jam_str, preserve_preopen=False)
            stock_pct_map[tk.upper()] = pct
            changed_scalp = True

    if changed_scalp:
        scalp_ref.update({
            "daftar_scalping": daftar_scalp,
            "updated_wib": jam_str,
            "live_price_updated_at": datetime.now(timezone.utc).isoformat(),
        })

    # 3. Sync Catalyst & Accum (investment_signals)
    inv_ref = db.reference("investment_signals")
    inv = inv_ref.get() or {}
    daftar_inv = inv.get("daftar_investment") or []
    changed_inv = False

    for item in daftar_inv:
        if not isinstance(item, dict):
            continue
        tk = item.get("ticker")
        if not tk:
            continue
        price, prev = get_cached_quote(tk)
        if price > 0:
            pct = update_item_live_fields(item, price, prev, now_wib, ts_now, jam_str, preserve_preopen=False)
            stock_pct_map[tk.upper()] = pct
            changed_inv = True

    if changed_inv:
        inv_ref.update({
            "daftar_investment": daftar_inv,
            "live_price_updated_at": datetime.now(timezone.utc).isoformat(),
        })

    # 4. Jalankan Circuit Breaker Real-Time (20 Detik)
    evaluate_realtime_circuit_breaker(ihsg_price, ihsg_pct, stock_pct_map, jam_str)

    if changed_bpjs or changed_scalp or changed_inv or ihsg_price > 0:
        db.reference("bpjs_meta").update({
            "last_live_chart_sync": datetime.now(timezone.utc).isoformat(),
        })

    print(
        f"[{jam_str}] CypherFlow Live Sync selesai | IHSG={ihsg_price} ({ihsg_pct:+.2f}%) | "
        f"Morning={changed_bpjs}, Intraday={changed_scalp}, Catalyst={changed_inv}"
    )


if __name__ == "__main__":
    is_manual = os.getenv("GITHUB_EVENT_NAME") == "workflow_dispatch"
    if not is_market_session() and is_manual:
        sync_once()
        print("Tes manual di luar sesi bursa BEI selesai.")
    else:
        # Berjalan maksimal 50 menit per trigger workflow agar aman dari timeout GitHub Actions
        start_ts = time.time()
        while time.time() - start_ts < 3000:
            if not is_market_session():
                print("Di luar sesi bursa BEI. Selesai.")
                break
            try:
                sync_once()
            except Exception as e:
                print("Error sync:", e)
            # Jeda 18-22 detik dengan jitter acak agar aman dari rate-limit
            time.sleep(18 + random.uniform(0, 4))
