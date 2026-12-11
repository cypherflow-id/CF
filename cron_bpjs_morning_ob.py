import os
import json
import time
import base64
import argparse
import tempfile
import subprocess
import requests
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))

# Konfigurasi Firebase RTDB & Env Secrets (CypherFlow — STAR GROUP)
FIREBASE_URL = os.environ.get(
    "FIREBASE_DB_URL",
    "https://cypherflow-42230-default-rtdb.asia-southeast1.firebasedatabase.app",
).rstrip("/")
FIREBASE_SERVICE_ACCOUNT = os.environ.get("FIREBASE_SERVICE_ACCOUNT", "").strip()
FIREBASE_LEGACY_SECRET = (
    os.environ.get("FIREBASE_DB_SECRET", "") or os.environ.get("FIREBASE_AUTH", "")
).strip()

# Opsional: Endpoint Order Book Sekuritas / Aggregator jika tersedia di GitHub Secrets
OB_API_URL = (os.environ.get("OB_API_URL", "") or os.environ.get("ORDERBOOK_API_URL", "")).strip()
OB_COOKIE = (os.environ.get("OB_COOKIE", "") or os.environ.get("ORDERBOOK_API_TOKEN", "")).strip()
SCHEDULE_CRON = os.environ.get("SCHEDULE_CRON", "").strip()
IS_MANUAL = os.environ.get("IS_MANUAL", "false").strip().lower() == "true"
MIN_HIGH_SCORE = max(65, min(95, int(os.environ.get("MIN_SIGNAL_SCORE", "70") or 70)))
MIN_OB_SCORE = max(50, min(90, int(os.environ.get("MIN_OB_SCORE", "60") or 60)))

BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
}

_CACHED_OAUTH_TOKEN = None
_CACHED_OAUTH_EXPIRY = 0


def now_wib() -> datetime:
    return datetime.now(WIB)


def format_waktu_log_wib(dt: datetime = None) -> str:
    d = dt or now_wib()
    bulan = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"]
    return f"{d.day:02d} {bulan[d.month - 1]}, {d.hour:02d}.{d.minute:02d} WIB"


def format_jam_wib(dt: datetime = None) -> str:
    d = dt or now_wib()
    return f"{d.hour:02d}.{d.minute:02d} WIB"


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _sign_rs256(private_key_pem: str, message: bytes) -> bytes:
    """
    Tandatangani JWT RS256 menggunakan google-auth / cryptography jika tersedia,
    atau fallback ke openssl CLI (selalu tersedia di runner Ubuntu GitHub Actions).
    """
    try:
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import padding

        key = serialization.load_pem_private_key(private_key_pem.encode("utf-8"), password=None)
        return key.sign(message, padding.PKCS1v15(), hashes.SHA256())
    except ImportError:
        pass

    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=False) as tf:
        tf.write(private_key_pem)
        key_path = tf.name

    try:
        proc = subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", key_path],
            input=message,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        )
        return proc.stdout
    finally:
        if os.path.exists(key_path):
            os.remove(key_path)


def get_firebase_access_token() -> str:
    global _CACHED_OAUTH_TOKEN, _CACHED_OAUTH_EXPIRY

    if not FIREBASE_SERVICE_ACCOUNT:
        return ""

    now_sec = int(time.time())
    if _CACHED_OAUTH_TOKEN and now_sec < (_CACHED_OAUTH_EXPIRY - 60):
        return _CACHED_OAUTH_TOKEN

    sa = json.loads(FIREBASE_SERVICE_ACCOUNT)
    client_email = sa.get("client_email", "")
    private_key = sa.get("private_key", "")
    token_uri = sa.get("token_uri") or "https://oauth2.googleapis.com/token"

    if not client_email or not private_key:
        raise ValueError("FIREBASE_SERVICE_ACCOUNT tidak memiliki client_email atau private_key.")

    # Coba gunakan google.oauth2.service_account jika terpasang di environment
    try:
        from google.oauth2 import service_account
        from google.auth.transport.requests import Request as GoogleAuthRequest

        creds = service_account.Credentials.from_service_account_info(
            sa,
            scopes=[
                "https://www.googleapis.com/auth/firebase.database",
                "https://www.googleapis.com/auth/userinfo.email",
            ],
        )
        creds.refresh(GoogleAuthRequest())
        _CACHED_OAUTH_TOKEN = creds.token
        _CACHED_OAUTH_EXPIRY = now_sec + 3500
        return _CACHED_OAUTH_TOKEN
    except ImportError:
        pass

    header = _b64url(json.dumps({"alg": "RS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
    claims = _b64url(
        json.dumps(
            {
                "iss": client_email,
                "sub": client_email,
                "aud": token_uri,
                "scope": "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email",
                "iat": now_sec,
                "exp": now_sec + 3600,
            },
            separators=(",", ":"),
        ).encode("utf-8")
    )
    unsigned_jwt = f"{header}.{claims}".encode("ascii")
    signature = _b64url(_sign_rs256(private_key, unsigned_jwt))
    signed_jwt = f"{header}.{claims}.{signature}"

    resp = requests.post(
        token_uri,
        data={
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": signed_jwt,
        },
        timeout=12,
    )
    resp.raise_for_status()
    tok_json = resp.json()
    _CACHED_OAUTH_TOKEN = tok_json["access_token"]
    _CACHED_OAUTH_EXPIRY = now_sec + int(tok_json.get("expires_in", 3600))
    return _CACHED_OAUTH_TOKEN


def _fb_request_args(path: str, extra_params: dict = None):
    clean = path.lstrip("/")
    url = f"{FIREBASE_URL}/{clean}.json"
    params = dict(extra_params or {})
    headers = {"Content-Type": "application/json"}

    token = get_firebase_access_token()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    elif FIREBASE_LEGACY_SECRET:
        params["auth"] = FIREBASE_LEGACY_SECRET

    return url, params, headers


def fb_get(path: str, extra_params: dict = None):
    url, params, headers = _fb_request_args(path, extra_params)
    res = requests.get(url, params=params, headers=headers, timeout=12)
    res.raise_for_status()
    return res.json()


def fb_patch(path: str, payload: dict):
    url, params, headers = _fb_request_args(path)
    res = requests.patch(url, params=params, headers=headers, json=payload, timeout=12)
    res.raise_for_status()
    return res.json()


def fb_put(path: str, payload):
    url, params, headers = _fb_request_args(path)
    res = requests.put(url, params=params, headers=headers, json=payload, timeout=12)
    res.raise_for_status()
    return res.json()


def fb_post(path: str, payload: dict):
    url, params, headers = _fb_request_args(path)
    res = requests.post(url, params=params, headers=headers, json=payload, timeout=12)
    res.raise_for_status()
    return res.json()


def fb_delete(path: str):
    url, params, headers = _fb_request_args(path)
    res = requests.delete(url, params=params, headers=headers, timeout=10)
    res.raise_for_status()
    return res.json()


def log_system_error(level: str, modul: str, pesan: str, detail: str = ""):
    try:
        fb_post(
            "bpjs_errors",
            {
                "level": str(level or "ERROR").upper(),
                "modul": str(modul or "MORNING_OB").upper(),
                "pesan": str(pesan or "Terjadi kendala pada modul Morning OB."),
                "detail": str(detail or "")[:400],
                "waktu_wib": format_waktu_log_wib(),
                "timestamp": int(time.time() * 1000),
            },
        )
        all_err = fb_get("bpjs_errors", {"shallow": "true"})
        if isinstance(all_err, dict) and len(all_err) > 40:
            keys = sorted(all_err.keys())
            for k in keys[: len(keys) - 40]:
                try:
                    fb_delete(f"bpjs_errors/{k}")
                except Exception:
                    pass
    except Exception as e:
        print(f"[WARN] Gagal menulis log error ke Firebase: {e}")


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
def _build_stockbit_url(raw_template: str, ticker: str) -> str:
    import re
    tk = ticker.upper().strip()
    url = (raw_template or "").strip()
    if not url:
        return ""
    for placeholder in ("{ticker}", "${ticker}", ":ticker", "{symbol}", "${symbol}", ":symbol"):
        if placeholder in url:
            return url.replace(placeholder, tk)
    if "symbol=" in url:
        return re.sub(r"([?&]symbol=)[^&]*", rf"\g<1>{tk}", url)
    if "ticker=" in url:
        return re.sub(r"([?&]ticker=)[^&]*", rf"\g<1>{tk}", url)
    if re.search(r"/[A-Z]{4}/?$", url):
        return re.sub(r"/[A-Z]{4}/?$", f"/{tk}", url)
    return url.rstrip("/") + f"/{tk}"


def _stockbit_headers(ticker: str) -> dict:
    is_bearer = OB_COOKIE.lower().startswith("bearer ") or OB_COOKIE.startswith("eyJ")
    auth_header = (
        {"Authorization": OB_COOKIE if OB_COOKIE.lower().startswith("bearer ") else f"Bearer {OB_COOKIE}"}
        if is_bearer
        else {"Cookie": OB_COOKIE}
    )
    return {
        **BROWSER_HEADERS,
        **auth_header,
        "Origin": "https://stockbit.com",
        "Referer": f"https://stockbit.com/symbol/{ticker.upper()}",
    }


def refresh_orderbook_session() -> bool:
    """Dipanggil pukul 08:40 WIB untuk memastikan koneksi Firebase & Cookie Stockbit aktif."""
    try:
        _ = fb_get("bpjs_signals/tanggal_bursa")
        if OB_API_URL and OB_COOKIE:
            test_url = _build_stockbit_url(OB_API_URL, "BBCA")
            res = requests.get(test_url, headers=_stockbit_headers("BBCA"), timeout=8)
            if res.status_code in (401, 403):
                msg = f"Cookie Stockbit expired / terblokir Cloudflare (HTTP {res.status_code}). Update secret OB_COOKIE."
                print(f"[{now_wib().strftime('%H:%M:%S')}] {msg}")
                log_system_error("WARNING", "MORNING_OB", "Cookie Stockbit Expired", msg)
                return False
        print(f"[{now_wib().strftime('%H:%M:%S')}] Sesi Order Book Stockbit & Firebase CypherFlow siap.")
        return True
    except Exception as e:
        print(f"[{now_wib().strftime('%H:%M:%S')}] Peringatan warmup sesi: {e}")
        log_system_error("WARNING", "MORNING_OB", "Peringatan warmup sesi Order Book", str(e))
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
    if ref_px > 0 and (haka_vol + haki_vol) > 0:
        base_bid_lot = max(10, int(haka_vol * 0.45))
        base_off_lot = max(10, int(haki_vol * 0.35))
        for lvl in range(5):
            bids.append({"price": max(1, ref_px - (lvl + 1) * tick), "lot": max(10, int(base_bid_lot * (1 - lvl * 0.12)))})
            offers.append({"price": ref_px + lvl * tick, "lot": max(10, int(base_off_lot * (1 - lvl * 0.1)))})

    avg_val_1m = int(total_val / max(1, candle_count)) if total_val > 0 else 150_000_000

    return {
        "has_live_ob": False,
        "sumber_ob": "est.",
        "iep": open_price if now_wib().hour < 9 else 0,
        "last_price": last_px,
        "open_price": open_price,
        "avg_val_1m": max(50_000_000, avg_val_1m),
        "bids": bids,
        "offers": offers,
        "haka_vol": haka_vol,
        "haki_vol": haki_vol,
    }


def _to_num(val, default=0.0) -> float:
    if val is None or val == "":
        return default
    try:
        return float(str(val).replace(",", "").strip())
    except ValueError:
        return default


def fetch_orderbook_snapshot(ticker: str) -> dict:
    """Ambil data Order Book asli dari Stockbit Web + metrik intraday pendukung."""
    base = {
        "has_live_ob": False,
        "sumber_ob": "est.",
        "iep": 0,
        "last_price": 0,
        "open_price": 0,
        "avg_val_1m": 150_000_000,
        "bids": [],
        "offers": [],
        "haka_vol": 0,
        "haki_vol": 0,
    }
    try:
        base.update(fetch_yahoo_intraday_snapshot(ticker))
    except Exception:
        pass

    if OB_API_URL and OB_COOKIE:
        try:
            url = _build_stockbit_url(OB_API_URL, ticker)
            res = requests.get(url, headers=_stockbit_headers(ticker), timeout=8)
            if res.ok:
                raw_data = (res.json() or {}).get("data") or {}
                raw_bids = raw_data.get("bid") or raw_data.get("bids") or []
                raw_offers = raw_data.get("offer") or raw_data.get("offers") or raw_data.get("ask") or []

                bids = [
                    {"price": int(round(_to_num(b.get("price")))), "lot": int(round(_to_num(b.get("volume") or b.get("lot"))))}
                    for b in raw_bids
                    if _to_num(b.get("price")) > 0
                ]
                offers = [
                    {"price": int(round(_to_num(o.get("price")))), "lot": int(round(_to_num(o.get("volume") or o.get("lot"))))}
                    for o in raw_offers
                    if _to_num(o.get("price")) > 0
                ]

                last_px = int(round(_to_num(raw_data.get("lastprice") or raw_data.get("close") or raw_data.get("last"))))
                open_px = int(round(_to_num(raw_data.get("open"))))
                iep_px = int(round(_to_num(raw_data.get("iep") or raw_data.get("indicative_price"))))
                vwap_px = int(round(_to_num(raw_data.get("average"))))

                if iep_px <= 0 and now_wib().hour < 9 and bids and offers:
                    if bids[0]["price"] >= offers[0]["price"]:
                        iep_px = offers[0]["price"]

                raw_haka = next(
                    (raw_data.get(k) for k in ("haka", "haka_vol", "haka_lot", "total_haka", "total_buy", "buy_volume", "buy_lot") if _to_num(raw_data.get(k)) > 0),
                    0,
                )
                raw_haki = next(
                    (raw_data.get(k) for k in ("haki", "haki_vol", "haki_lot", "total_haki", "total_sell", "sell_volume", "sell_lot") if _to_num(raw_data.get(k)) > 0),
                    0,
                )
                haka_v = int(round(_to_num(raw_haka))) or base.get("haka_vol", 0)
                haki_v = int(round(_to_num(raw_haki))) or base.get("haki_vol", 0)
                if (haka_v + haki_v) == 0 and bids and offers:
                    top_bid_lot = sum(b["lot"] for b in bids[:3])
                    top_off_lot = sum(o["lot"] for o in offers[:3])
                    if vwap_px > 0 and (last_px or offers[0]["price"]) >= vwap_px:
                        haka_v = max(10, top_bid_lot)
                        haki_v = max(5, int(top_off_lot * 0.6))
                    else:
                        haka_v = max(5, int(top_bid_lot * 0.5))
                        haki_v = max(10, top_off_lot)

                if bids or offers:
                    base.update({
                        "has_live_ob": True,
                        "sumber_ob": "STOCKBIT LIVE",
                        "iep": iep_px or base["iep"],
                        "last_price": last_px or base["last_price"],
                        "open_price": open_px or base["open_price"],
                        "bids": bids,
                        "offers": offers,
                        "haka_vol": haka_v,
                        "haki_vol": haki_v,
                    })
                    return base
            elif res.status_code in (401, 403):
                print(f"[WARN] Cookie Stockbit expired/terblokir untuk {ticker} (HTTP {res.status_code})")
        except Exception as e:
            print(f"[WARN] Gagal tarik Stockbit OrderBook untuk {ticker}: {e}")

    return base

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
    if False and news_guard.get("shock_halt") is True:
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
    if False and news_guard.get("shock_halt") is True:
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
                if not item or item.get("sinyal") not in radar_statuses:
                    continue

                ob = fetch_orderbook_snapshot(item["ticker"])
                iep = ob.get("iep", 0)
                if iep > 0 and iep > item.get("max_beli_pagi", 0):
                    item["sinyal"] = "GAP MELEBIHI AREA"
                    item["status_ready"] = "WAIT"
                    item["status_gap"] = f"GAP UP (IEP {iep} > Area Pantau {item['max_beli_pagi']})"
                    item["status_live_tpsl"] = "GAP MELEBIHI AREA"
                    item["probabilitas_label"] = "FILTERED (GAP UP)"
                    fb_patch(f"bpjs_signals/daftar_sinyal/{idx}", item)
                    print(f"[{item['ticker']}] Terdeteksi Gap Up di Pre-Opening -> GAP MELEBIHI AREA")

            time.sleep(10)

        # FASE B: Rekam 90 Detik Awal Pembukaan (09:00:00 - 09:01:30 WIB)
        print("Fase B: Pasar Buka! Merekam HAKA & Order Book selama 90 detik...")
        end_watch = now_wib().replace(hour=9, minute=1, second=30, microsecond=0)
        latest_ob = {}

        while now_wib() < end_watch:
            for item in daftar_sinyal:
                if item and item.get("sinyal") in radar_statuses:
                    latest_ob[item["ticker"]] = fetch_orderbook_snapshot(item["ticker"])
            time.sleep(4)
    else:
        print("Menjalankan evaluasi langsung (single-pass) untuk daftar RADAR PRE-OPEN...")
        latest_ob = {}

   # FASE C: Hitung Skor Final & Update Firebase
    print("Fase C: Menghitung skor final Morning Flow...")
    any_updated = False
    jam_sync_wib = format_jam_wib()

    for idx, item in enumerate(daftar_sinyal):
        if not item:
            continue
        sinyal_now = str(item.get("sinyal") or "").upper()
        has_ob_data = item.get("skor_orderbook") is not None and bool(item.get("ob_metrics"))
        if sinyal_now not in radar_statuses and not (sinyal_now == "MORNING FLOW" and not has_ob_data):
            continue
        ticker = item["ticker"]
        ob = latest_ob.get(ticker) or fetch_orderbook_snapshot(ticker)
        harga_close = int(item.get("harga_close", 0))
        harga_open = int(ob.get("open_price") or ob.get("last_price") or harga_close)
        last_px = int(ob.get("last_price") or harga_open)

        persen_live = (
            round(((last_px - harga_close) / harga_close) * 100, 2)
            if harga_close > 0 and last_px > 0
            else item.get("persen_live", 0)
        )

        item["harga_open"] = harga_open
        item["harga_live"] = last_px
        item["harga"] = last_px
        item["price"] = last_px
        item["last_price"] = last_px
        item["harga_sekarang"] = last_px
        item["persen_live"] = persen_live
        item["live_updated_wib"] = jam_sync_wib

        if harga_open > int(item.get("max_beli_pagi", harga_close)):
            item["sinyal"] = "GAP MELEBIHI AREA"
            item["status_ready"] = "WAIT"
            item["status_gap"] = f"GAP UP SAAT OPEN ({harga_open} > {item['max_beli_pagi']})"
            item["status_live_tpsl"] = "GAP MELEBIHI AREA"
            item["probabilitas_label"] = "FILTERED (GAP UP)"
        elif harga_open <= int(item.get("cut_loss", 0)):
            item["sinyal"] = "FILTER OB DITAHAN"
            item["status_ready"] = "WAIT"
            item["status_gap"] = "MENYENTUH BATAS RISIKO SAAT OPEN"
            item["status_live_tpsl"] = "FILTER OB DITAHAN"
            item["probabilitas_label"] = "FILTERED (RISK)"
        else:
            skor_ob, ob_metrics = hitung_skor_orderbook(ob, harga_open)
            skor_broksum = int(item.get("skor_broksum") or item.get("score_sinyal") or 78)
            skor_final = round((0.45 * skor_broksum) + (0.55 * skor_ob))

            haka_vol = int(ob.get("haka_vol", 0))
            haki_vol = int(ob.get("haki_vol", 0))
            total_flow = haka_vol + haki_vol
            haka_pct = round((haka_vol / total_flow) * 100) if total_flow > 0 else 50
            haki_pct = 100 - haka_pct
            is_live_sb = bool(ob.get("has_live_ob"))

            item["skor_broksum"] = skor_broksum
            item["skor_orderbook"] = skor_ob
            item["skor_final"] = skor_final
            item["score_sinyal"] = skor_final
            item["ob_metrics"] = ob_metrics
            item["haka_vol"] = haka_vol
            item["haki_vol"] = haki_vol
            item["haka_pct"] = haka_pct
            item["haki_pct"] = haki_pct
            item["dominasi_top3"] = haka_pct if total_flow > 0 else item.get("dominasi_top3", 50)
            item["ob_dominan"] = "HAKA" if haka_pct >= 58 else ("HAKI" if haki_pct >= 55 else "NETRAL")
            item["ob_konfirmasi"] = "TERKONFIRMASI" if (skor_final >= MIN_HIGH_SCORE and skor_ob >= MIN_OB_SCORE) else "DITAHAN"
            item["ob_label"] = f"{'TERKONFIRMASI' if skor_final >= MIN_HIGH_SCORE else 'PANTAU OB'} • HAKA {haka_pct}%"
            item["ob_updated_wib"] = jam_sync_wib
            item["sumber_ob"] = ob.get("sumber_ob", "STOCKBIT LIVE" if is_live_sb else "est.")
            item["sumber_data"] = "stockbit" if is_live_sb else "est."
            item["detail_sumber"] = {
                "harga": "publik",
                "volume": "publik",
                "gap": "publik",
                "orderbook": "stockbit" if is_live_sb else "est.",
                "haka": "stockbit" if is_live_sb else "est.",
                "broksum": "est.",
            }
            if skor_final >= MIN_HIGH_SCORE and skor_ob >= MIN_OB_SCORE:
                item["sinyal"] = "MORNING FLOW"
                item["status_ready"] = "READY"
                item["probabilitas_label"] = f"READY • SCORE {skor_final}/100"
                item["status_gap"] = "LAYAK BELI"
                item["status_live_tpsl"] = "LIVE MARKET"
            elif skor_final >= 65:
                item["sinyal"] = "WATCHLIST"
                item["status_ready"] = "WAIT"
                item["probabilitas_label"] = f"WATCHLIST OB ({skor_final}/100)"
                item["status_gap"] = f"PANTAU OB ({skor_ob}/100)"
                item["status_live_tpsl"] = "LIVE MARKET"
            else:
                item["sinyal"] = "FILTER OB DITAHAN"
                item["status_ready"] = "WAIT"
                item["probabilitas_label"] = f"FILTERED OB ({skor_ob}/100)"
                item["status_gap"] = f"SKOR OB RENDAH ({skor_ob}/100)"
                item["status_live_tpsl"] = "FILTER OB DITAHAN"

        fb_patch(f"bpjs_signals/daftar_sinyal/{idx}", item)
        any_updated = True
        print(f"[{ticker}] Status akhir: {item['sinyal']} | Skor Final: {item.get('skor_final', 0)}")

    ts_now = now_wib().isoformat()
    fb_patch(
        "bpjs_signals",
        {
            "updated_at": ts_now,
            "live_price_updated_at": ts_now,
            "min_score_required": MIN_HIGH_SCORE,
            "filter_policy": f"READY_AND_SCORE_{MIN_HIGH_SCORE}_PLUS",
        },
    )
    fb_patch("bpjs_meta", {"last_ob_watch": ts_now})

    if any_updated and tgl_bursa:
        try:
            hist_node = fb_get(f"bpjs_history/{tgl_bursa}") or {}
            preserved_scalp = [
                x for x in (hist_node.get("daftar_sinyal") or [])
                if isinstance(x, dict) and x.get("tipe_sinyal") == "SCALPING"
            ]
            fb_patch(
                f"bpjs_history/{tgl_bursa}",
                {
                    "tanggal_bursa": tgl_bursa,
                    "updated_at": ts_now,
                    "daftar_sinyal": [*daftar_sinyal, *preserved_scalp],
                },
            )
        except Exception as e:
            print(f"[WARN] Gagal sinkronisasi hasil OB ke bpjs_history/{tgl_bursa}: {e}")


def detect_default_mode() -> str:
    if SCHEDULE_CRON == "40 1 * * 1-5":
        return "warmup"
    if SCHEDULE_CRON == "50 1 * * 1-5":
        return "watch"
    t = now_wib()
    if t.hour < 8 or (t.hour == 8 and t.minute < 50):
        return "warmup"
    return "watch"


if __name__ == "__main__":
    auth_label = (
        "Service Account OAuth2"
        if FIREBASE_SERVICE_ACCOUNT
        else ("Legacy Auth Secret" if FIREBASE_LEGACY_SECRET else "Unauthenticated")
    )
    print(
        f"Start Morning OB Worker (CypherFlow) | WIB: {format_waktu_log_wib()} | "
        f"Auth: {auth_label} | MinScore: {MIN_HIGH_SCORE} | MinOB: {MIN_OB_SCORE}"
    )

    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["warmup", "watch"], required=False, default=None)
    args = parser.parse_args()

    selected_mode = args.mode or detect_default_mode()
    try:
        if selected_mode == "warmup":
            run_warmup()
        else:
            run_watcher()
    except Exception as exc:
        print(f"Morning OB Error: {exc}")
        log_system_error("ERROR", "MORNING_OB", "cron_bpjs_morning_ob.py berhenti karena error", str(exc))
        raise
