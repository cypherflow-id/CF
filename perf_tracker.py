#!/usr/bin/env python3
"""
CypherFlow — STAR GROUP | Pelacak Hasil Sinyal Morning (perf_tracker.py)

Tujuan: MENGUKUR seberapa sering sinyal Morning benar-benar menghasilkan.
Skrip ini HANYA membaca /bpjs_signals dan menulis ke node BARU /signal_log.
Tidak mengubah sinyal, skor, atau node lain yang dipakai aplikasi.

Tiga tugas (argumen):
  snapshot : (09:05 WIB) simpan daftar Morning final hari ini, sekali per emiten.
  evaluate : (>= 16:10 WIB) isi hasil memakai OHLC hari ini dari scanner TradingView.
  report   : cetak ringkasan win-rate per rentang skor / RVOL / tren.

Aturan hasil (long-only, disederhanakan, SENGAJA konservatif):
  - Open > max_beli_pagi atau Open <= SL -> SKIP_GAP (tidak dihitung sebagai trade)
  - Beli di harga Open
  - High >= TP dan Low > SL         -> TP
  - Low <= SL dan High < TP         -> SL (keluar di harga SL)
  - High >= TP dan Low <= SL        -> AMBIGU (urutan tidak diketahui, dihitung RUGI)
  - Tidak kena keduanya             -> CLOSE (keluar di harga Close)
  - Biaya bolak-balik dikurangkan (FEE_ROUNDTRIP_PCT, default 0.40%).
"""
import os
import sys
import json
from datetime import datetime, timezone, timedelta

DB_URL = os.getenv(
    "FIREBASE_DB_URL",
    "https://cypherflow-42230-default-rtdb.asia-southeast1.firebasedatabase.app",
).strip()
SERVICE_ACCOUNT_RAW = os.getenv("FIREBASE_SERVICE_ACCOUNT", "").strip()
WIB = timezone(timedelta(hours=7))
FEE_ROUNDTRIP_PCT = float(os.getenv("FEE_ROUNDTRIP_PCT", "0.40"))
LOG_ROOT = "signal_log"
MIN_SAMPLE_WARN = 30

TV_URL = "https://scanner.tradingview.com/indonesia/scan"
HEADERS = {
    "Content-Type": "application/json",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
}


# ---------------------------------------------------------------- Firebase
def init_firebase():
    import firebase_admin
    from firebase_admin import credentials

    if not SERVICE_ACCOUNT_RAW:
        raise RuntimeError("Secret FIREBASE_SERVICE_ACCOUNT belum dipasang di GitHub Actions Secrets.")
    if not firebase_admin._apps:
        firebase_admin.initialize_app(
            credentials.Certificate(json.loads(SERVICE_ACCOUNT_RAW)),
            {"databaseURL": DB_URL},
        )


def fb_ref(path):
    from firebase_admin import db
    return db.reference(path)


def num(v, default=None):
    try:
        n = float(v)
        return n if n == n else default  # tolak NaN
    except (TypeError, ValueError):
        return default


# ---------------------------------------------------------------- Snapshot
def build_log_entry(sig, tanggal_call, trade_date, jam):
    entry = {
        "ticker": str(sig.get("ticker") or "").upper(),
        "trade_date": trade_date,
        "tanggal_call": tanggal_call,
        "snapshot_wib": jam,
        "score": sig.get("score_sinyal"),
        "skor_final": sig.get("skor_final"),
        "sinyal": sig.get("sinyal"),
        "status_ready": sig.get("status_ready"),
        "rvol": sig.get("lonjakan_volume"),
        "chg_prev": sig.get("persen_naik"),
        "dom3_est": sig.get("dominasi_top3"),
        "nilai_miliar": sig.get("nilai_transaksi_miliar"),
        "prev_close": sig.get("harga_close"),
        "entry": sig.get("entry"),
        "tp": sig.get("target_tp"),
        "sl": sig.get("cut_loss"),
        "max_beli": sig.get("max_beli_pagi"),
        "rr": sig.get("risk_reward_ratio"),
        "fitur_tren": sig.get("fitur_tren"),
        "sumber_data": sig.get("sumber_data") or ("est." if sig.get("dominasi_top3") or sig.get("skor_broksum") else "asli"),
    }
    return {k: v for k, v in entry.items() if v is not None}


def task_snapshot():
    now = datetime.now(WIB)
    if now.weekday() >= 5:
        print("Akhir pekan, snapshot dilewati.")
        return
    today = now.strftime("%Y-%m-%d")
    data = fb_ref("bpjs_signals").get() or {}
    daftar = [s for s in (data.get("daftar_sinyal") or []) if isinstance(s, dict) and s.get("ticker")]
    if not daftar:
        print("Daftar Morning kosong, tidak ada yang dicatat.")
        return
    ref = fb_ref(f"{LOG_ROOT}/{today}")
    existing = ref.get() or {}
    baru = {}
    for sig in daftar:
        tk = str(sig["ticker"]).upper()
        if tk in existing:
            continue  # sudah dicatat: first-seen tidak ditimpa
        if str(sig.get("sinyal") or "").upper() in ("BATAL ORDERBOOK", "FILTER OB DITAHAN", "LEWATI GAP", "GAP MELEBIHI AREA", "AVOID"):
            continue  # sudah dicatat: first-seen tidak ditimpa
        baru[tk] = build_log_entry(sig, data.get("tanggal_bursa"), today, now.strftime("%H:%M"))
    if baru:
        ref.update(baru)
    print(f"Snapshot {today}: {len(baru)} baru, {len(existing)} sudah ada.")


# ---------------------------------------------------------------- Evaluate
def hitung_hasil(row, ohlc):
    """Kembalikan dict hasil untuk satu sinyal, atau None jika data tidak valid."""
    o, h, l, c = (num(ohlc.get(k)) for k in ("open", "high", "low", "close"))
    tp, sl, max_beli = num(row.get("tp")), num(row.get("sl")), num(row.get("max_beli"))
    if None in (o, h, l, c, tp, sl) or min(o, h, l, c) < 50 or h < l:
        return None
    if (max_beli is not None and o > max_beli) or o <= sl:
        # gap naik melebihi area beli, atau gap turun sampai/menembus SL: tidak dieksekusi
        return {"hasil": "SKIP_GAP", "open": o, "high": h, "low": l, "close": c}

    fill = o
    if l <= sl and h >= tp:
        hasil, exit_px = "AMBIGU", sl
    elif h >= tp:
        hasil, exit_px = "TP", tp
    elif l <= sl:
        hasil, exit_px = "SL", sl
    else:
        hasil, exit_px = "CLOSE", c
    gross = (exit_px / fill - 1) * 100
    net = gross - FEE_ROUNDTRIP_PCT
    return {
        "hasil": hasil, "open": o, "high": h, "low": l, "close": c,
        "exit": round(exit_px, 2), "net_pct": round(net, 3),
    }


def fetch_ohlc(tickers):
    import requests

    body = {
        "symbols": {"tickers": [f"IDX:{t}" for t in tickers], "query": {"types": []}},
        "columns": ["name", "open", "high", "low", "close"],
    }
    r = requests.post(TV_URL, headers=HEADERS, data=json.dumps(body), timeout=20)
    r.raise_for_status()
    out = {}
    for item in r.json().get("data", []):
        d = item.get("d") or []
        if len(d) >= 5:
            out[str(d[0]).upper()] = {"open": d[1], "high": d[2], "low": d[3], "close": d[4]}
    return out


def task_evaluate():
    now = datetime.now(WIB)
    if now.weekday() >= 5:
        print("Akhir pekan, evaluasi dilewati.")
        return
    if now.hour * 60 + now.minute < 16 * 60 + 10:
        print("Belum lewat 16:10 WIB, data OHLC hari ini belum final. Evaluasi dilewati.")
        return
    today = now.strftime("%Y-%m-%d")
    ref = fb_ref(f"{LOG_ROOT}/{today}")
    rows = ref.get() or {}
    pending = {tk: r for tk, r in rows.items() if isinstance(r, dict) and "hasil" not in r}
    if not pending:
        print("Tidak ada entri yang menunggu evaluasi.")
        return
    ohlc = fetch_ohlc(list(pending.keys()))
    ok = 0
    for tk, row in pending.items():
        res = hitung_hasil(row, ohlc.get(tk, {}))
        if res is None:
            print(f"{tk}: data tidak valid, dilewati.")
            continue
        ref.child(tk).update(res)
        ok += 1
        print(f"{tk}: {res['hasil']} {res.get('net_pct', '')}")
    print(f"Evaluasi selesai: {ok}/{len(pending)} diisi.")


# ---------------------------------------------------------------- Report
def bucket_score(r):
    s = num(r.get("skor_final"), num(r.get("score")))
    if s is None:
        return "skor ?"
    return "skor <85" if s < 85 else ("skor 85-89" if s < 90 else "skor 90+")


def bucket_rvol(r):
    v = num(r.get("rvol"))
    if v is None:
        return "rvol ?"
    return "rvol <1.5" if v < 1.5 else ("rvol 1.5-2.5" if v < 2.5 else "rvol 2.5+")


def bucket_tren(r):
    t = r.get("fitur_tren")
    if not isinstance(t, dict) or t.get("di_atas_sma20") is None:
        return "tren: belum ada data"
    return "di atas SMA20" if t["di_atas_sma20"] else "di bawah SMA20"


def bucket_rsi(r):
    t = r.get("fitur_tren")
    v = num(t.get("rsi14")) if isinstance(t, dict) else None
    if v is None:
        return "rsi ?"
    return "rsi <55" if v < 55 else ("rsi 55-70" if v <= 70 else "rsi >70")


def ringkas(rows):
    traded = [r for r in rows if r.get("hasil") not in (None, "SKIP_GAP")]
    skip = sum(1 for r in rows if r.get("hasil") == "SKIP_GAP")
    n = len(traded)
    if n == 0:
        return {"n": 0, "skip": skip}
    tp = sum(1 for r in traded if r["hasil"] == "TP")
    sl = sum(1 for r in traded if r["hasil"] == "SL")
    amb = sum(1 for r in traded if r["hasil"] == "AMBIGU")
    nets = [num(r.get("net_pct"), 0.0) for r in traded]
    return {
        "n": n, "skip": skip, "tp": tp, "sl": sl, "amb": amb,
        "win_pct": round(tp / n * 100, 1),
        "avg_net": round(sum(nets) / n, 3),
    }


def cetak(judul, kelompok):
    print(f"\n== {judul} ==")
    print(f"{'kelompok':<24}{'n':>4}{'TP%':>7}{'SL':>4}{'AMB':>5}{'skip':>6}{'rata2 net%':>12}")
    for nama in sorted(kelompok):
        s = ringkas(kelompok[nama])
        if s["n"] == 0:
            print(f"{nama:<24}{0:>4}{'-':>7}{'-':>4}{'-':>5}{s['skip']:>6}{'-':>12}")
            continue
        warn = "  (sampel kecil)" if s["n"] < MIN_SAMPLE_WARN else ""
        print(f"{nama:<24}{s['n']:>4}{s['win_pct']:>7}{s['sl']:>4}{s['amb']:>5}{s['skip']:>6}{s['avg_net']:>12}{warn}")


def kelompokkan(rows, fn):
    g = {}
    for r in rows:
        g.setdefault(fn(r), []).append(r)
    return g


def task_report():
    all_days = fb_ref(LOG_ROOT).get() or {}
    rows = []
    for day, items in all_days.items():
        if isinstance(items, dict):
            rows.extend(r for r in items.values() if isinstance(r, dict) and r.get("hasil"))
    print(f"Total entri berhasil dievaluasi: {len(rows)}")
    if not rows:
        print("Belum ada data. Biarkan snapshot dan evaluate berjalan beberapa hari.")
        return
    cetak("SEMUA", {"semua": rows})
    cetak("PER RENTANG SKOR", kelompokkan(rows, bucket_score))
    cetak("PER RVOL", kelompokkan(rows, bucket_rvol))
    cetak("PER TREN (SMA20)", kelompokkan(rows, bucket_tren))
    cetak("PER RSI", kelompokkan(rows, bucket_rsi))
    print(
        "\nCatatan: TP% = proporsi kena TP dari trade yang dieksekusi. AMBIGU dihitung rugi."
        "\nJangan menarik kesimpulan sebelum tiap kelompok punya >= %d trade." % MIN_SAMPLE_WARN
    )


# ---------------------------------------------------------------- Main
def main():
    task = (sys.argv[1] if len(sys.argv) > 1 else os.getenv("TASK", "")).strip().lower()
    tasks = {"snapshot": task_snapshot, "evaluate": task_evaluate, "report": task_report}
    if task not in tasks:
        raise SystemExit("Pakai: python perf_tracker.py [snapshot|evaluate|report]")
    init_firebase()
    tasks[task]()


if __name__ == "__main__":
    main()
