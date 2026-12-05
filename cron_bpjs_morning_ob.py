import os
import argparse
import time
import requests
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))

# Konfigurasi Firebase RTDB & Env Secrets (CypherFlow — STAR GROUP)
FIREBASE_URL = os.environ.get(
    "FIREBASE_DB_URL",
    "https://cypherflow-42230-default-rtdb.firebaseio.com",
).rstrip("/")
FIREBASE_AUTH = os.environ.get("FIREBASE_AUTH", "").strip()

# Opsional: Endpoint Order Book Sekuritas / Aggregator jika tersedia di GitHub Secrets
ORDERBOOK_API_URL = os.environ.get("ORDERBOOK_API_URL", "").strip()
ORDERBOOK_API_TOKEN = os.environ.get("ORDERBOOK_API_TOKEN", "").strip()
SCHEDULE_CRON = os.environ.get("SCHEDULE_CRON", "").strip()
IS_MANUAL = os.environ.get("IS_MANUAL", "false").strip().lower() == "true"

BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
}


def now_wib() -> datetime:
    return datetime.now(WIB)


def fb_get(path: str):
    url = f"{FIREBASE_URL}/{path}.json"
    params = {"auth": FIREBASE_AUTH} if FIREBASE_AUTH else {}
    res = requests.get(url, params=params, timeout=12)
    res.raise_for_status()
    return res.json()


def fb_patch(path: str, payload: dict):
    url = f"{FIREBASE_URL}/{path}.json"
    params = {"auth": FIREBASE_AUTH} if FIREBASE_AUTH else {}
    res = requests.patch(url, params=params, json=payload, timeout=12)
    res.raise_for_status()
    return res.json()


def fb_put(path: str, payload):
    url = f"{FIREBASE_URL}/{path}.json"
    params = {"auth": FIREBASE_AUTH} if FIREBASE_AUTH else {}
    res = requests.put(url, params=params, json=payload, timeout=12)
    res.raise_for_status()
    return res.json()


def get_fraksi_bei(harga: int) -> int:
    h = int(round(harga))
    if h >= 5000:
        return 25
    if h >= 2000:
        return 10
    if h >= 500:
        return 5
    if h >= 200:
        return 2
    return 1


# =====================================================================
# FUNGSI KONEKSI API ORDER BOOK / INTRADAY REAL-TIME
# =====================================================================
def refresh_orderbook_session() -> bool:
    """Dipanggil pukul 08:40 WIB untuk memastikan koneksi Firebase & feed data siap."""
    try:
        _ = fb_get("bpjs_signals/tanggal_bursa")
        if ORDERBOOK_API_URL:
            headers = {"Authorization": f"Bearer {ORDERBOOK_API_TOKEN}"} if ORDERBOOK_API_TOKEN else {}
            requests.get(ORDERBOOK_API_URL, headers=headers, timeout=8)
        print(f"[{now_wib().strftime('%H:%M:%S')}] Sesi data Order Book & Firebase CypherFlow siap.")
        return True
    except Exception as e:
        print(f"[{now_wib().strftime('%H:%M:%S')}] Peringatan warmup sesi: {e}")
        return False


def fetch_yahoo_intraday_snapshot(ticker: str) -> dict:
    """
    Fallback real-time berbasis data intraday 1 menit BEI (Yahoo Finance)
    saat ORDERBOOK_API_URL khusus sekuritas belum diisi.
    """
    sym = f"{ticker}.JK"
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range=1d&interval=1m"
    res = requests.get(url, headers=BROWSER_HEADERS, timeout=10).json()
    r0 = (res.get("chart", {}).get("result") or [None])[0]
    if not r0:
        return {
            "has_live_ob": False,
            "iep": 0,
            "last_price": 0,
            "open_price": 0,
            "avg_val_1m": 100_000_000,
            "bids": [],
            "offers": [],
            "haka_vol": 0,
            "haki_vol": 0,
        }

    meta = r0.get("meta") or {}
    timestamps = r0.get("timestamp") or []
    quote = (r0.get("indicators", {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    today_str = now_wib().strftime("%Y-%m-%d")
    first_open = 0
    last_px = 0
    haka_vol = 0
    haki_vol = 0
    total_val = 0.0
    candle_count = 0

    for idx, ts in enumerate(timestamps):
        dt_wib = datetime.fromtimestamp(ts, tz=WIB)
        if dt_wib.strftime("%Y-%m-%d") != today_str:
            continue
        o_px = float(opens[idx] or 0)
        c_px = float(closes[idx] or 0)
        vol = int(volumes[idx] or 0)
        if o_px > 0 and first_open <= 0:
            first_open = int(round(o_px))
        if c_px > 0:
            last_px = int(round(c_px))
            candle_count += 1
            total_val += c_px * vol
            if c_px >= o_px:
                haka_vol += max(1, vol // 100)
            else:
                haki_vol += max(1, vol // 100)

    open_price = int(round(float(meta.get("regularMarketOpen") or 0))) or first_open
    if last_px <= 0:
        last_px = int(round(float(meta.get("regularMarketPrice") or 0)))

    # Estimasi papan bid/offer dari fraksi harga & tekanan HAKA/HAKI 1 menit
    tick = get_fraksi_bei(last_px or open_price or 100)
    ref_px = last_px or open_price
    bids = []
    offers = []
    if ref_px > 0:
        base_bid_lot = max(100, int((haka_vol or 500) * 0.45))
        base_off_lot = max(80, int((haki_vol or 300) * 0.35))
        for lvl in range(5):
            bids.append({"price": max(1, ref_px - (lvl + 1) * tick), "lot": max(50, int(base_bid_lot * (1 - lvl * 0.12)))})
            offers.append({"price": ref_px + lvl * tick, "lot": max(50, int(base_off_lot * (1 - lvl * 0.1)))})

    avg_val_1m = int(total_val / max(1, candle_count)) if total_val > 0 else 150_000_000

    return {
        "has_live_ob": open_price > 0 or last_px > 0,
        "iep": open_price if now_wib().hour < 9 else 0,
        "last_price": last_px,
        "open_price": open_price,
        "avg_val_1m": max(50_000_000, avg_val_1m),
        "bids": bids,
        "offers": offers,
        "haka_vol": haka_vol,
        "haki_vol": haki_vol,
    }


def fetch_orderbook_snapshot(ticker: str) -> dict:
    """Ambil data Order Book & Running Trade 1 emiten."""
    if ORDERBOOK_API_URL:
        try:
            headers = {"Authorization": f"Bearer {ORDERBOOK_API_TOKEN}"} if ORDERBOOK_API_TOKEN else {}
            res = requests.get(f"{ORDERBOOK_API_URL}?ticker={ticker}", headers=headers, timeout=8)
            if res.ok:
                data = res.json()
                data["has_live_ob"] = True
                return data
        except Exception as e:
            print(f"[WARN] Gagal tarik OrderBook API untuk {ticker}: {e}")

    try:
        return fetch_yahoo_intraday_snapshot(ticker)
    except Exception as e:
        print(f"[WARN] Gagal tarik intraday snapshot untuk {ticker}: {e}")
        return {
            "has_live_ob": False,
            "iep": 0,
            "last_price": 0,
            "open_price": 0,
            "avg_val_1m": 100_000_000,
            "bids": [],
            "offers": [],
            "haka_vol": 0,
            "haki_vol": 0,
        }


# =====================================================================
# RUMUS SKORING ORDER BOOK (0 - 100)
# =====================================================================
def hitung_skor_orderbook(ob: dict, harga_open: int):
    bids = ob.get("bids", [])[:5]
    offers = ob.get("offers", [])[:5]

    total_bid_lot = sum(b.get("lot", 0) for b in bids)
    total_offer_lot = max(1, sum(o.get("lot", 0) for o in offers))
    r_bo = total_bid_lot / total_offer_lot

    # 1. Bid-to-Offer Balance & Anti-Fake Bid (Maks 30, penalti -15)
    max_single_bid = max((b.get("lot", 0) for b in bids), default=0)
    fake_bid = (total_bid_lot > 0) and ((max_single_bid / total_bid_lot) > 0.65)

    if r_bo > 7.0 or fake_bid:
        s_ratio = -15
    elif 1.5 <= r_bo <= 4.5:
        s_ratio = 30
    elif (1.1 <= r_bo < 1.5) or (4.5 < r_bo <= 7.0):
        s_ratio = 18
    else:
        s_ratio = 10

    # 2. Kerapuhan Tembok Offer 3 Papan Teratas (Maks 25)
    top3_offer_val = sum(o.get("price", 0) * o.get("lot", 0) * 100 for o in offers[:3])
    avg_val_1m = max(1, ob.get("avg_val_1m", 1))
    w_offer = top3_offer_val / avg_val_1m

    if w_offer <= 1.5:
        s_wall = 25
    elif w_offer <= 3.0:
        s_wall = 15
    else:
        s_wall = 5

    # 3. HAKA Velocity 90 Detik Awal (Maks 30)
    haka = ob.get("haka_vol", 0)
    haki = ob.get("haki_vol", 0)
    total_trade = haka + haki
    h_ratio = (haka / total_trade) if total_trade > 0 else 0.55
    last_price = ob.get("last_price", 0)

    if h_ratio >= 0.68 and last_price >= harga_open:
        s_haka = 30
    elif 0.55 <= h_ratio < 0.68:
        s_haka = 20
    else:
        s_haka = 8

    # 4. Bid Refill / Step-Up (Maks 15)
    best_bid = bids[0].get("price", 0) if bids else 0
    if best_bid > harga_open:
        s_refill = 15
    elif best_bid == harga_open and best_bid > 0:
        s_refill = 10
    else:
        s_refill = 6

    skor_ob = max(0, min(100, s_ratio + s_wall + s_haka + s_refill))
    metrics = {
        "iep": ob.get("iep", 0),
        "bid_offer_ratio": round(r_bo, 2),
        "offer_wall_min": round(w_offer, 2),
        "haka_ratio_90s": round(h_ratio * 100, 1),
        "fake_bid_flag": fake_bid,
        "ringkasan_ob": (
            f"Bid/Offer {round(r_bo, 2)}x, wall {round(w_offer, 1)}m, "
            f"HAKA {round(h_ratio * 100, 1)}% (90d)."
        ),
    }
    return skor_ob, metrics


# =====================================================================
# MODE 1: WARMUP (08:40 WIB)
# =====================================================================
def run_warmup():
    print("=== MODE WARMUP MORNING FLOW 08:40 WIB ===")
    news_guard = fb_get("bpjs_news") or {}
    if news_guard.get("shock_halt") is True:
        print("Macro Risk Guard AKTIF (shock_halt=true). Sesi pagi dihentikan.")
        return
    refresh_orderbook_session()
    fb_patch("bpjs_meta", {"last_ob_warmup": now_wib().isoformat()})


# =====================================================================
# MODE 2: WATCHER PRE-OPENING & 90 DETIK OPENING (08:54 - 09:01:30 WIB)
# =====================================================================
def run_watcher():
    print("=== MODE WATCHER ORDER BOOK MORNING FLOW ===")
    news_guard = fb_get("bpjs_news") or {}
    if news_guard.get("shock_halt") is True:
        print("Macro Risk Guard AKTIF. Membatalkan watcher pagi.")
        return

    data = fb_get("bpjs_signals") or {}
    daftar_sinyal = data.get("daftar_sinyal", [])
    tgl_bursa = data.get("tanggal_bursa", "")
    if not daftar_sinyal:
        print("Tidak ada daftar_sinyal di Firebase.")
        return

    radar_statuses = {"WATCHLIST PAGI", "RADAR PRE-OPEN"}
    now = now_wib()
    in_scheduled_morning_window = (now.hour == 8 and now.minute >= 50) or (now.hour == 9 and now.minute <= 3)

    if in_scheduled_morning_window and not IS_MANUAL:
        # Tunggu sampai tepat 08:55:00 WIB jika cron mulai pukul 08:54
        while now_wib().hour == 8 and now_wib().minute < 55:
            time.sleep(1)

        # FASE A: Pantau Pre-Opening IEP (08:55:00 - 08:59:50 WIB)
        print("Fase A: Memantau Pre-Opening IEP...")
        while True:
            t = now_wib()
            if t.hour >= 9:
                break

            for idx, item in enumerate(daftar_sinyal):
                if item.get("sinyal") not in radar_statuses:
                    continue

                ob = fetch_orderbook_snapshot(item["ticker"])
                iep = ob.get("iep", 0)
                if iep > 0 and iep > item.get("max_beli_pagi", 0):
                    item["sinyal"] = "GAP MELEBIHI AREA"
                    item["status_gap"] = f"GAP UP (IEP {iep} > Area Pantau {item['max_beli_pagi']})"
                    fb_patch(f"bpjs_signals/daftar_sinyal/{idx}", item)
                    print(f"[{item['ticker']}] Terdeteksi Gap Up di Pre-Opening -> GAP MELEBIHI AREA")

            time.sleep(10)

        # FASE B: Rekam 90 Detik Awal Pembukaan (09:00:00 - 09:01:30 WIB)
        print("Fase B: Pasar Buka! Merekam HAKA & Order Book selama 90 detik...")
        end_watch = now_wib().replace(hour=9, minute=1, second=30, microsecond=0)
        latest_ob = {}

        while now_wib() < end_watch:
            for item in daftar_sinyal:
                if item.get("sinyal") in radar_statuses:
                    latest_ob[item["ticker"]] = fetch_orderbook_snapshot(item["ticker"])
            time.sleep(4)
    else:
        print("Menjalankan evaluasi langsung (single-pass) untuk daftar RADAR PRE-OPEN...")
        latest_ob = {}

    # FASE C: Hitung Skor Final & Update Firebase
    print("Fase C: Menghitung skor final Morning Flow...")
    any_updated = False
    for idx, item in enumerate(daftar_sinyal):
        if item.get("sinyal") not in radar_statuses:
            continue

        ticker = item["ticker"]
        ob = latest_ob.get(ticker) or fetch_orderbook_snapshot(ticker)
        harga_close = int(item.get("harga_close", 0))
        harga_open = int(ob.get("open_price") or ob.get("last_price") or harga_close)
        last_px = int(ob.get("last_price") or harga_open)

        if harga_open > int(item.get("max_beli_pagi", harga_close)):
            item["sinyal"] = "GAP MELEBIHI AREA"
            item["harga_open"] = harga_open
            item["harga_live"] = last_px
            item["status_gap"] = f"GAP UP SAAT OPEN ({harga_open} > {item['max_beli_pagi']})"
        elif harga_open <= int(item.get("cut_loss", 0)):
            item["sinyal"] = "FILTER OB DITAHAN"
            item["harga_open"] = harga_open
            item["harga_live"] = last_px
            item["status_gap"] = "MENYENTUH BATAS RISIKO SAAT OPEN"
        else:
            skor_ob, ob_metrics = hitung_skor_orderbook(ob, harga_open)
            skor_broksum = int(item.get("skor_broksum", 75))
            skor_final = round((0.45 * skor_broksum) + (0.55 * skor_ob))

            item["harga_open"] = harga_open
            item["harga_live"] = last_px
            item["skor_orderbook"] = skor_ob
            item["skor_final"] = skor_final
            item["orderbook_metrics"] = ob_metrics

            if skor_final >= 72 and skor_ob >= 60:
                item["sinyal"] = "MORNING FLOW"
                item["status_gap"] = "DALAM AREA PANTAU"
                item["status_live_tpsl"] = "LIVE MARKET"
            elif skor_final >= 60:
                item["sinyal"] = "WATCHLIST"
                item["status_gap"] = f"PANTAU OB ({skor_ob}/100)"
                item["status_live_tpsl"] = "LIVE MARKET"
            else:
                item["sinyal"] = "FILTER OB DITAHAN"
                item["status_gap"] = f"SKOR OB RENDAH ({skor_ob}/100)"

        fb_patch(f"bpjs_signals/daftar_sinyal/{idx}", item)
        any_updated = True
        print(f"[{ticker}] Status akhir: {item['sinyal']} | Skor Final: {item.get('skor_final', 0)}")

    ts_now = now_wib().isoformat()
    fb_patch("bpjs_signals", {"updated_at": ts_now})
    if any_updated and tgl_bursa:
        try:
            fb_put(f"bpjs_history/{tgl_bursa}/daftar_sinyal", daftar_sinyal)
        except Exception as e:
            print(f"[WARN] Gagal sinkronisasi hasil OB ke bpjs_history/{tgl_bursa}: {e}")


def detect_default_mode() -> str:
    if SCHEDULE_CRON == "40 1 * * 1-5":
        return "warmup"
    if SCHEDULE_CRON == "54 1 * * 1-5":
        return "watch"
    t = now_wib()
    if t.hour < 8 or (t.hour == 8 and t.minute < 50):
        return "warmup"
    return "watch"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["warmup", "watch"], required=False, default=None)
    args = parser.parse_args()

    selected_mode = args.mode or detect_default_mode()
    if selected_mode == "warmup":
        run_warmup()
    else:
        run_watcher()
