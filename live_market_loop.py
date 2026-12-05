import os
import re
import json
import time
import random
import requests
import firebase_admin
from firebase_admin import credentials, db
from datetime import datetime, timezone, timedelta

# Terhubung langsung ke Firebase Realtime Database CypherFlow
DB_URL = os.getenv(
    "FIREBASE_DB_URL",
    "https://cypherflow-42230-default-rtdb.firebaseio.com",
).strip()
SERVICE_ACCOUNT_RAW = os.getenv("FIREBASE_SERVICE_ACCOUNT", "").strip()
WIB = timezone(timedelta(hours=7))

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
    # Sesi 1 (08:55 - 12:05) & Sesi 2 (13:25 - 15:55)
    return (535 <= mins <= 725) or (805 <= mins <= 955)


def fetch_live_idx(ticker):
    tk = ticker.replace(".JK", "").strip().upper()
    headers = get_headers()

    # 1. Google Finance IDX Feed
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


def sync_once():
    now_wib = datetime.now(WIB)
    jam_str = now_wib.strftime("%H:%M:%S WIB")
    ts_now = int(time.time())

    # 1. Sync Morning Flow (node database: bpjs_signals)
    bpjs_ref = db.reference("bpjs_signals")
    bpjs = bpjs_ref.get() or {}
    daftar_bpjs = bpjs.get("daftar_sinyal") or []
    changed_bpjs = False

    for item in daftar_bpjs:
        tk = item.get("ticker")
        if not tk:
            continue
        price, prev = fetch_live_idx(tk)
        if price > 0:
            base_close = round(float(item.get("harga_close") or prev or price))
            pct = round(((price - base_close) / base_close) * 100, 2) if base_close > 0 else 0.0
            if not item.get("harga_open") and now_wib.hour >= 9:
                item["harga_open"] = price
            item["harga_live"] = price
            item["persen_live"] = pct
            item["high_today"] = max(price, round(float(item.get("high_today") or 0)))
            low_prev = round(float(item.get("low_today") or price))
            item["low_today"] = min(price, low_prev) if low_prev > 0 else price
            item["live_updated_wib"] = jam_str

            series = item.get("intraday_series") or []
            if not series or series[-1].get("price") != price or (ts_now - int(series[-1].get("ts", 0))) >= 60:
                series.append({"time": now_wib.strftime("%H:%M"), "ts": ts_now, "price": price, "high": price, "low": price})
                item["intraday_series"] = series[-90:]
            changed_bpjs = True

    if changed_bpjs:
        bpjs_ref.update({"daftar_sinyal": daftar_bpjs})

    # 2. Sync Intraday Momentum / Tape Scanner (node database: scalping_signals)
    scalp_ref = db.reference("scalping_signals")
    scalp = scalp_ref.get() or {}
    daftar_scalp = scalp.get("daftar_scalping") or []
    changed_scalp = False

    for item in daftar_scalp:
        tk = item.get("ticker")
        if not tk:
            continue
        price, prev = fetch_live_idx(tk)
        if price > 0:
            base_close = round(float(item.get("prev_close") or prev or price))
            pct = round(((price - base_close) / base_close) * 100, 2) if base_close > 0 else 0.0
            item["harga_sekarang"] = price
            item["persen_harian"] = pct
            item["live_updated_wib"] = jam_str

            series = item.get("intraday_series") or []
            if not series or series[-1].get("price") != price or (ts_now - int(series[-1].get("ts", 0))) >= 60:
                series.append({"time": now_wib.strftime("%H:%M"), "ts": ts_now, "price": price, "high": price, "low": price})
                item["intraday_series"] = series[-90:]
            changed_scalp = True

    if changed_scalp:
        scalp_ref.update({"daftar_scalping": daftar_scalp, "updated_wib": jam_str})

    print(f"[{jam_str}] CypherFlow Live Sync selesai (MorningFlow={changed_bpjs}, IntradayMomentum={changed_scalp})")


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
            # Jeda 18-22 detik dengan jitter acak agar aman dari rate-limit
            time.sleep(18 + random.uniform(0, 4))
