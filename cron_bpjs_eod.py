import os
import json
import time
import math
import requests
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))

DB_URL = os.environ.get(
    "FIREBASE_DB_URL",
    "https://cypherflow-42230-default-rtdb.firebaseio.com",
).rstrip("/")
DB_AUTH = os.environ.get("FIREBASE_AUTH", "").strip()
IA_API_KEY = os.environ.get("INDEXALPHA_API_KEY", "").strip()
GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "").strip()
IS_MANUAL = os.environ.get("IS_MANUAL", "false").strip().lower() == "true"

BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
}

BULAN_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"]


def now_wib() -> datetime:
    return datetime.now(WIB)


def format_waktu_log_wib(dt: datetime = None) -> str:
    d = dt or now_wib()
    return f"{d.day:02d} {BULAN_ID[d.month - 1]}, {d.hour:02d}.{d.minute:02d} WIB"


def format_jam_wib(dt: datetime = None) -> str:
    d = dt or now_wib()
    return f"{d.hour:02d}.{d.minute:02d} WIB"


def get_tgl_bursa(mundur: int = 0) -> str:
    d = now_wib()
    hari = d.weekday()  # 0=Senin ... 5=Sabtu, 6=Minggu
    if hari == 5:
        d = d - timedelta(days=1)
    elif hari == 6:
        d = d - timedelta(days=2)
    elif d.hour < 18:
        d = d - timedelta(days=(3 if hari == 0 else 1))

    for _ in range(max(0, mundur)):
        d = d - timedelta(days=1)
        while d.weekday() in (5, 6):
            d = d - timedelta(days=1)

    return d.strftime("%Y-%m-%d")


def fb_get(path: str):
    url = f"{DB_URL}/{path}.json"
    params = {"auth": DB_AUTH} if DB_AUTH else {}
    res = requests.get(url, params=params, timeout=12)
    res.raise_for_status()
    return res.json()


def fb_write(path: str, method: str, payload):
    url = f"{DB_URL}/{path}.json"
    params = {"auth": DB_AUTH} if DB_AUTH else {}
    res = requests.request(method.upper(), url, params=params, json=payload, timeout=15)
    if not res.ok:
        raise RuntimeError(f"Firebase {method} {path} gagal (HTTP {res.status_code}): {res.text[:250]}")
    return res.json()


def log_system_error(level: str, modul: str, pesan: str, detail: str = ""):
    try:
        fb_write(
            "bpjs_errors",
            "POST",
            {
                "level": str(level or "ERROR").upper(),
                "modul": str(modul or "MORNING_FLOW").upper(),
                "pesan": str(pesan),
                "detail": str(detail or "")[:400],
                "waktu_wib": format_waktu_log_wib(),
                "timestamp": int(time.time() * 1000),
            },
        )
    except Exception as e:
        print(f"[WARN] Gagal mencatat error ke Firebase: {e}")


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


def bulatkan_fraksi_bei(harga: float) -> int:
    h = int(round(harga))
    f = get_fraksi_bei(h)
    return max(1, int(round(h / f) * f))


def hitung_plan_bpjs(harga_close: int) -> dict:
    close = max(50, int(round(harga_close)))
    tick = get_fraksi_bei(close)

    # Area pantau pagi sekitar close + 1.5% dibulatkan ke fraksi BEI
    raw_max_entry = bulatkan_fraksi_bei(close * 1.015)
    max_entry = min(close + tick * 4, max(close + tick, raw_max_entry))

    # Batas risiko default -2%
    cut_loss = bulatkan_fraksi_bei(close * 0.98)
    if cut_loss >= close - tick * 2:
        cut_loss = max(50, close - tick * 3)

    risk_rp = max(tick * 2, max_entry - cut_loss)

    # Proyeksi resistance minimal +3.5% dan menjaga rasio R/R >= 1.6
    min_tp_rr = max_entry + math.ceil((risk_rp * 1.6) / tick) * tick
    min_tp_pct = bulatkan_fraksi_bei(max_entry * 1.035)
    min_tp_tick = max_entry + tick * 5
    target_tp = max(min_tp_rr, min_tp_pct, min_tp_tick)

    rr_ratio = round((target_tp - max_entry) / risk_rp, 2)
    return {
        "max_beli_pagi": int(max_entry),
        "target_tp": int(target_tp),
        "cut_loss": int(cut_loss),
        "risk_reward_ratio": rr_ratio,
    }


def fetch_daily_series(ticker: str, fallback_close: int) -> list:
    try:
        sym = f"{ticker}.JK"
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range=1mo&interval=1d"
        res = requests.get(url, headers=BROWSER_HEADERS, timeout=10).json()
        r0 = (res.get("chart", {}).get("result") or [None])[0]
        if not r0:
            return [fallback_close]
        closes = [
            int(round(v))
            for v in (r0.get("indicators", {}).get("quote", [{}])[0].get("close") or [])
            if isinstance(v, (int, float)) and v > 0
        ]
        return closes[-24:] if len(closes) >= 2 else [fallback_close]
    except Exception:
        return [fallback_close]


def scan_tradingview(agresif: bool = True) -> list:
    if agresif:
        flt = [
            {"left": "Value.Traded", "operation": "in_range", "right": [15000000000, 600000000000]},
            {"left": "change", "operation": "in_range", "right": [2.5, 12.0]},
            {"left": "relative_volume_10d_calc", "operation": "greater", "right": 1.3},
            {"left": "close", "operation": "in_range", "right": [100, 15000]},
        ]
    else:
        flt = [
            {"left": "Value.Traded", "operation": "in_range", "right": [10000000000, 600000000000]},
            {"left": "change", "operation": "in_range", "right": [1.8, 12.0]},
            {"left": "close", "operation": "in_range", "right": [100, 15000]},
        ]

    payload = {
        "filter": flt,
        "symbols": {"query": {"types": ["stock"]}, "tickers": []},
        "columns": ["name", "close", "change", "Value.Traded", "relative_volume_10d_calc"],
        "sort": {"sortBy": "relative_volume_10d_calc", "sortOrder": "desc"},
        "range": [0, 20],
    }

    try:
        res = requests.post(
            "https://scanner.tradingview.com/indonesia/scan",
            headers={"Content-Type": "application/json", **BROWSER_HEADERS},
            json=payload,
            timeout=12,
        ).json()
    except Exception as e:
        print(f"[WARN] TradingView scanner error: {e}")
        return []

    rows = []
    for r in res.get("data") or []:
        d = r.get("d") or []
        if len(d) < 5 or not d[0]:
            continue
        rows.append(
            {
                "ticker": str(d[0]).upper(),
                "harga_close": int(round(d[1] or 0)),
                "persen_naik": round(float(d[2] or 0), 2),
                "nilai_transaksi_miliar": round(float(d[3] or 0) / 1e9, 2),
                "lonjakan_volume": round(float(d[4] or 1), 2),
                "dipilih_ai": False,
            }
        )
    return [x for x in rows if x["harga_close"] > 0]


def get_groq_models() -> list:
    if not GROQ_API_KEY:
        return []
    try:
        res = requests.get(
            "https://api.groq.com/openai/v1/models",
            headers={"Authorization": f"Bearer {GROQ_API_KEY}"},
            timeout=9,
        ).json()
        active_ids = [
            m.get("id")
            for m in (res.get("data") or [])
            if m.get("id")
            and not any(
                bad in m.get("id").lower()
                for bad in ("whisper", "guard", "tts", "embed", "orpheus", "playai", "vision", "safeguard", "8b-instant")
            )
        ]
        priority = [
            "llama-3.3-70b-versatile",
            "meta-llama/llama-4-maverick-17b-128e-instruct",
            "meta-llama/llama-4-scout-17b-16e-instruct",
            "openai/gpt-oss-120b",
            "qwen/qwen3-32b",
        ]
        ordered = [p for p in priority if p in active_ids] + [x for x in active_ids if x not in priority]
        if ordered:
            return ordered
    except Exception:
        pass
    return ["llama-3.3-70b-versatile", "meta-llama/llama-4-scout-17b-16e-instruct", "qwen/qwen3-32b"]


def call_groq_json(models: list, system_prompt: str, user_payload, groq_counter: list, temperature: float = 0.15):
    if not GROQ_API_KEY or not models:
        return None
    last_err = "no response"
    for attempt in range(min(3, len(models))):
        model = models[attempt % len(models)]
        try:
            groq_counter[0] += 1
            res = requests.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {GROQ_API_KEY}"},
                json={
                    "model": model,
                    "temperature": temperature,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {
                            "role": "user",
                            "content": user_payload if isinstance(user_payload, str) else json.dumps(user_payload),
                        },
                    ],
                },
                timeout=20,
            ).json()

            content = (res.get("choices") or [{}])[0].get("message", {}).get("content", "")
            if not content:
                last_err = (res.get("error") or {}).get("message", "no response")
                time.sleep(1.5)
                continue

            cleaned = content.replace("```json", "").replace("```", "").strip()
            s_idx = cleaned.find("{")
            e_idx = cleaned.rfind("}")
            if s_idx != -1 and e_idx != -1:
                return json.loads(cleaned[s_idx : e_idx + 1])
        except Exception as e:
            last_err = str(e)
        time.sleep(1.5)

    log_system_error("WARNING", "API", "Groq AI gagal merespons pada cron_bpjs_eod.py", last_err)
    return None


def hitung_skor_broksum(dom3: float, rvol: float, pct_naik: float, selisih_modal_pct: float) -> int:
    # Skala 0-100 menggabungkan dominasi top 3 buyer, lonjakan volume, momentum sehat, & jarak harga dari avg akumulasi
    s_dom = min(45.0, max(0.0, (dom3 / 50.0) * 45.0))
    s_vol = min(25.0, max(0.0, ((rvol - 1.0) / 2.5) * 25.0))
    if 2.0 <= pct_naik <= 9.0:
        s_mom = 20.0
    elif 0.5 <= pct_naik <= 12.0:
        s_mom = 12.0
    else:
        s_mom = 5.0

    # Semakin dekat harga close dengan avg akumulasi (tidak ketinggian), skor makin baik
    if selisih_modal_pct <= 1.5:
        s_avg = 10.0
    elif selisih_modal_pct <= 3.5:
        s_avg = 6.0
    else:
        s_avg = 2.0

    return int(max(0, min(100, round(s_dom + s_vol + s_mom + s_avg))))


def main():
    now = now_wib()
    today_str = now.strftime("%Y-%m-%d")
    target_eod = get_tgl_bursa(0)
    print(f"=== CRON MORNING FLOW EOD SORE | WIB: {format_waktu_log_wib(now)} | Target EOD: {target_eod} | Manual: {IS_MANUAL} ===")

    if not IA_API_KEY:
        log_system_error(
            "ERROR",
            "CONFIG",
            "INDEXALPHA_API_KEY belum terbaca di cron_bpjs_eod.py",
            "Pastikan secret INDEXALPHA_API_KEY sudah diisi di GitHub Secrets dan diteruskan ke env workflow.",
        )
        return

    try:
        news_guard = fb_get("bpjs_news") or {}
    except Exception:
        news_guard = {}

    if news_guard.get("shock_halt") is True:
        print("Macro Risk Guard AKTIF (shock_halt=true). Radar Morning Flow ditahan.")
        fb_write(
            "bpjs_signals",
            "PUT",
            {
                "tanggal_bursa": target_eod,
                "updated_at": now.isoformat(),
                "shock_halt": True,
                "shock_reason": news_guard.get("ringkasan_makro", "Guncangan makro terdeteksi."),
                "shock_headline": news_guard.get("headline_utama", "Market Shock Halt aktif."),
                "daftar_sinyal": [],
                "funnel_tahap1": [],
                "alasan_seleksi_ai": "Radar ditahan otomatis oleh Macro Risk Guard.",
            },
        )
        return

    try:
        meta_old = fb_get("bpjs_meta") or {}
    except Exception:
        meta_old = {}

    try:
        bpjs_old = fb_get("bpjs_signals") or {}
    except Exception:
        bpjs_old = {}

    ia_used_today = meta_old.get("ia_used_today", 0) if meta_old.get("quota_date") == today_str else 0
    groq_counter = [meta_old.get("groq_calls_today", 0) if meta_old.get("quota_date") == today_str else 0]

    already_locked = (
        (meta_old.get("last_eod_scan_date") == target_eod or bpjs_old.get("tanggal_bursa") == target_eod)
        and isinstance(bpjs_old.get("daftar_sinyal"), list)
        and len(bpjs_old.get("daftar_sinyal")) > 0
    )
    if already_locked and not IS_MANUAL:
        print(f"Kandidat Morning Flow untuk EOD {target_eod} sudah tersimpan ({len(bpjs_old['daftar_sinyal'])} emiten). Dilewati agar hemat kuota IndexAlpha.")
        return

    # 1. Scan TradingView Indonesia
    k1 = scan_tradingview(agresif=True)
    if len(k1) < 5:
        k_fb = scan_tradingview(agresif=False)
        existing = {x["ticker"] for x in k1}
        for item in k_fb:
            if item["ticker"] not in existing:
                k1.append(item)
                existing.add(item["ticker"])
            if len(k1) >= 15:
                break
    else:
        k1 = k1[:15]

    if not k1:
        log_system_error("ERROR", "MORNING_FLOW", "Scanner TradingView mengembalikan 0 kandidat pada EOD", f"EOD {target_eod}")
        return

    # 2. Kurasi Top 5 oleh Groq AI (Screener Kuantitatif)
    models = get_groq_models()
    sel = call_groq_json(
        models,
        'Analis kuantitatif screener Morning Flow BEI CypherFlow — STAR GROUP. Pilih TEPAT 5 saham lapis kedua/menengah dengan lonjakan volume relatif tertinggi (>1.3x), momentum kenaikan sehat (+2.5% s/d +10%), dan likuiditas aktif untuk radar sesi pagi 09.00 WIB (bukan ajakan transaksi). Balas JSON murni: {"terpilih":["T1","T2","T3","T4","T5"],"alasan_seleksi":"..."}',
        k1,
        groq_counter,
        temperature=0.2,
    )

    top5 = (sel.get("terpilih") if isinstance(sel, dict) and isinstance(sel.get("terpilih"), list) else [x["ticker"] for x in k1[:5]])[:5]
    alasan_seleksi = (
        sel.get("alasan_seleksi")
        if isinstance(sel, dict) and sel.get("alasan_seleksi")
        else "Dipilih berdasarkan lonjakan volume relatif tertinggi, momentum harga sehat, dan likuiditas aktif untuk RADAR PRE-OPEN Morning Flow."
    )
    for s in k1:
        s["dipilih_ai"] = s["ticker"] in top5

    # 3. Tarik Broker Summary IndexAlpha untuk Top 5
    ia_auth_blocked = False
    ia_auth_err_msg = ""

    def fetch_ia_broksum(ticker: str, date_str: str):
        nonlocal ia_used_today, ia_auth_blocked, ia_auth_err_msg
        if ia_auth_blocked:
            return None, ia_auth_err_msg, True
        if ia_used_today >= 5:
            return None, "Kuota harian IndexAlpha (5/5) sudah terpakai.", False

        url = f"https://api.indexalpha.id/stocks/broker-summary?ticker={ticker}&from={date_str}&to={date_str}&investor=all&market=RG"
        try:
            r = requests.get(
                url,
                headers={"accept": "application/json", "Authorization": f"Bearer {IA_API_KEY}"},
                timeout=12,
            )
            if r.status_code in (401, 403):
                ia_auth_blocked = True
                ia_auth_err_msg = f"HTTP {r.status_code} (API Key IndexAlpha ditolak / kedaluwarsa)"
                return None, ia_auth_err_msg, True
            if r.ok:
                ia_used_today += 1
                return r.json(), "", False
            return None, f"HTTP {r.status_code}", False
        except Exception as e:
            return None, str(e), False

    tgl_aktif = target_eod
    hasil = []
    broker_checks = []
    jam_call_str = format_jam_wib(now)

    for idx, tk in enumerate(top5):
        info = next((x for x in k1 if x["ticker"] == tk), None)
        if not info:
            continue

        if ia_auth_blocked:
            broker_checks.append({"ticker": tk, "status": "AUTH_ERROR", "dom3": 0, "sinyal": "SKIP"})
            continue

        if idx > 0:
            time.sleep(2.2)

        br, err_detail, auth_err = fetch_ia_broksum(tk, tgl_aktif)

        # Fallback mundur 1 hari bursa hanya pada emiten pertama jika data EOD hari ini belum rilis
        if not auth_err and (not br or not br.get("success") or not br.get("data")) and idx == 0 and ia_used_today < 5:
            prev_tgl = get_tgl_bursa(1)
            time.sleep(2.2)
            br_retry, err_retry, auth_err = fetch_ia_broksum(tk, prev_tgl)
            if br_retry and br_retry.get("success") and br_retry.get("data"):
                br = br_retry
                tgl_aktif = prev_tgl
            elif err_retry:
                err_detail = f"{err_retry} (EOD {prev_tgl})"

        if auth_err:
            broker_checks.append({"ticker": tk, "status": "AUTH_ERROR", "dom3": 0, "sinyal": "SKIP"})
            log_system_error(
                "ERROR",
                "API",
                "API Key IndexAlpha ditolak server (HTTP 401/403) pada cron_bpjs_eod.py",
                f"{ia_auth_err_msg}. Periksa secret INDEXALPHA_API_KEY di GitHub Secrets.",
            )
            break

        if br and br.get("success") and br.get("data"):
            rows = br["data"]
            tot_buy = sum(float(b.get("buy_value", 0)) for b in rows)
            all_b = []
            for b in rows:
                bv = float(b.get("buy_value", 0))
                sv = float(b.get("sell_value", 0))
                bf = int(b.get("buy_freq", 0))
                all_b.append(
                    {
                        "kode": b.get("code", ""),
                        "net_value": bv - sv,
                        "net_miliar": round((bv - sv) / 1e9, 2),
                        "buy_avg": int(round(float(b.get("buy_avg", 0)))),
                        "avg_order_juta": int(round((bv / bf) / 1e6)) if bf > 0 else 0,
                    }
                )

            buyers = sorted([b for b in all_b if b["net_value"] > 0], key=lambda x: x["net_value"], reverse=True)[:5]
            sellers = sorted([b for b in all_b if b["net_value"] < 0], key=lambda x: x["net_value"])[:5]

            top3_net = sum(b["net_value"] for b in buyers[:3])
            dom3 = round((top3_net / tot_buy) * 100, 1) if tot_buy > 0 else 0.0
            avg1 = buyers[0]["buy_avg"] if buyers and buyers[0]["buy_avg"] > 0 else info["harga_close"]
            selisih_modal_pct = round(((info["harga_close"] - avg1) / avg1) * 100, 2) if avg1 > 0 else 0.0

            status_bandar = (
                "BIG ACCUMULATION"
                if dom3 >= 42
                else ("NORMAL ACCUMULATION" if dom3 >= 25 else "NEUTRAL")
            )
            skor_broksum = hitung_skor_broksum(dom3, info["lonjakan_volume"], info["persen_naik"], selisih_modal_pct)
            plan = hitung_plan_bpjs(info["harga_close"])
            series = fetch_daily_series(tk, info["harga_close"])

            alasan_default = (
                f"Dominasi 3 pembeli teratas tercatat sebesar {dom3}% dengan kenaikan harga +{info['persen_naik']}% "
                f"dan lonjakan volume {info['lonjakan_volume']}x (rata-rata akumulasi utama di Rp {avg1})."
            )
            time.sleep(0.8)
            ai_note = call_groq_json(
                models,
                f'Analis aliran dana institusional CypherFlow — STAR GROUP untuk RADAR PRE-OPEN Morning Flow. WAJIB menulis persis angka {dom3}% jika menyebut dominasi top 3 buyer. Gunakan bahasa analitis objektif tanpa ajakan beli/jual. Balas JSON murni: {{"alasan":"2 kalimat ringkas analisis"}}',
                {**info, "dom3": dom3, "status_bandar": status_bandar, "buyers": buyers[:3]},
                groq_counter,
                temperature=0.1,
            )
            alasan_final = (
                str(ai_note.get("alasan", "")).strip()
                if isinstance(ai_note, dict) and str(ai_note.get("alasan", "")).strip()
                else alasan_default
            )

            # Set status awal RADAR PRE-OPEN untuk diverifikasi Order Book pagi pukul 08:55-09:01:30 WIB
            sinyal_awal = "RADAR PRE-OPEN" if dom3 >= 25 else "AVOID"
            status_gap_awal = "MENUNGGU OB 09:01" if sinyal_awal == "RADAR PRE-OPEN" else "AKUMULASI LEMAH"

            item_sinyal = {
                **info,
                "tanggal_call": tgl_aktif,
                "jam_call": jam_call_str,
                "sinyal": sinyal_awal,
                "harga_close": int(info["harga_close"]),
                "harga_live": int(info["harga_close"]),
                "persen_live": info["persen_naik"],
                "max_beli_pagi": int(plan["max_beli_pagi"]),
                "target_tp": int(plan["target_tp"]),
                "cut_loss": int(plan["cut_loss"]),
                "risk_reward_ratio": plan["risk_reward_ratio"],
                "status_gap": status_gap_awal,
                "status_live_tpsl": "MENUNGGU SESI",
                "dominasi_top3": dom3,
                "buy_avg_bandar": int(avg1),
                "selisih_modal_persen": selisih_modal_pct,
                "status_bandar": status_bandar,
                "skor_broksum": int(skor_broksum),
                "skor_orderbook": 0,
                "skor_final": 0,
                "alasan": alasan_final,
                "top_buyers": buyers,
                "top_sellers": sellers,
                "riwayat_harga": series,
            }

            broker_checks.append({"ticker": tk, "status": "OK", "dom3": dom3, "sinyal": sinyal_awal})
            hasil.append(item_sinyal)
        else:
            broker_checks.append({"ticker": tk, "status": "KOSONG", "dom3": 0, "sinyal": "SKIP"})
            log_system_error(
                "WARNING",
                "MORNING_FLOW",
                f"Data broker summary {tk} (EOD {tgl_aktif}) kosong / gagal ditarik",
                err_detail or "Data kosong dari IndexAlpha.",
            )

    if hasil:
        hasil.sort(key=lambda x: (0 if x["sinyal"] in ("RADAR PRE-OPEN", "WATCHLIST PAGI") else 1, -x["skor_broksum"]))
        payload = {
            "tanggal_bursa": tgl_aktif,
            "updated_at": now.isoformat(),
            "shock_halt": False,
            "macro_regime": news_guard.get("regime", "NORMAL"),
            "macro_headline": news_guard.get("headline_utama", "Kondisi makro stabil."),
            "daftar_sinyal": hasil,
            "funnel_tahap1": k1,
            "alasan_seleksi_ai": alasan_seleksi,
        }
        fb_write("bpjs_signals", "PUT", payload)
        fb_write(f"bpjs_history/{tgl_aktif}", "PUT", payload)
        print(f"SUKSES FIREBASE: {len(hasil)} kandidat RADAR PRE-OPEN Morning Flow tersimpan untuk EOD {tgl_aktif}.")
    elif not ia_auth_blocked:
        log_system_error(
            "ERROR",
            "MORNING_FLOW",
            f"Tidak ada kandidat Morning Flow yang berhasil diproses untuk EOD {tgl_aktif}",
            "Seluruh kandidat Top 5 gagal mendapatkan data broker summary.",
        )

    fb_write(
        "bpjs_meta",
        "PATCH",
        {
            "quota_date": today_str,
            "ia_used_today": ia_used_today,
            "ia_limit_daily": 5,
            "last_ia_eod": tgl_aktif if hasil else meta_old.get("last_ia_eod", "-"),
            "last_eod_scan_date": tgl_aktif if hasil else meta_old.get("last_eod_scan_date", "-"),
            "ia_auth_failed_eod": target_eod if ia_auth_blocked else "",
            "groq_calls_today": groq_counter[0],
            "last_signal_sync": now.isoformat(),
            "bpjs_telemetry": {"broker_checks": broker_checks},
        },
    )
    print("Selesai cron_bpjs_eod.py.")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"[FATAL] cron_bpjs_eod.py error: {exc}")
        log_system_error("ERROR", "MORNING_FLOW", "cron_bpjs_eod.py berhenti karena error tak terduga", str(exc))
        raise
