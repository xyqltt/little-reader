# -*- coding: utf-8 -*-
"""Automated check for the demo pack: does a tap play exactly one sentence?

    python tools/smoke_demo.py

Verifies, on a real Chromium (headless Edge/Chrome):
  1. the narration is fetched once and served from a blob afterwards,
  2. tapping sentence N starts near N.start and pauses near N.end,
  3. a later tap does not re-download the file (0 audio requests after prefetch),
  4. the streaming fallback (?stream=1) still works, for comparison.
"""
import json, os, re, subprocess, sys, tempfile, threading, time
import http.server, socketserver

import requests, websocket

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "dist", "site")
PORT = 8798
CDP = 9451
EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
]
PROFILE = tempfile.mkdtemp(prefix="lr_edge_")  # fresh cache every run

sys.path.insert(0, os.path.join(ROOT, "tools"))
import serve  # noqa: E402  (reuse MIME + Range behaviour)

HITS = []


class Counting(serve.Handler):
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)

    def do_GET(self):
        HITS.append((time.time(), self.path.split('?')[0], self.headers.get('Range')))
        return super().do_GET()

    def log_message(self, *a):
        pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


class Patch(serve.Handler):
    pass


httpd = Server(("127.0.0.1", PORT), Counting)
serve.ROOT = SITE  # Handler reads this at construction
threading.Thread(target=httpd.serve_forever, daemon=True).start()

edge = next((p for p in EDGE_CANDIDATES if os.path.exists(p)), None)
if not edge:
    raise SystemExit("no Edge/Chrome found")

os.makedirs(PROFILE, exist_ok=True)
proc = subprocess.Popen([edge, "--headless=new", "--disable-gpu", "--no-first-run", "--mute-audio", "--autoplay-policy=no-user-gesture-required",
                         f"--remote-debugging-port={CDP}", f"--user-data-dir={PROFILE}",
                         "--window-size=900,1000", "--hide-scrollbars", "about:blank"],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for _ in range(50):
    try:
        requests.get(f"http://127.0.0.1:{CDP}/json/version", timeout=1)
        break
    except Exception:
        time.sleep(.3)

tab = requests.put(f"http://127.0.0.1:{CDP}/json/new?about:blank", timeout=5).json()
ws = websocket.create_connection(tab["webSocketDebuggerUrl"], max_size=64 << 20)
mid = [0]


def call(method, params=None):
    mid[0] += 1
    ws.send(json.dumps({"id": mid[0], "method": method, "params": params or {}}))
    while True:
        msg = json.loads(ws.recv())
        if msg.get("id") == mid[0]:
            if "error" in msg:
                raise SystemExit(method + " " + json.dumps(msg["error"]))
            return msg.get("result", {})


def ev(code):
    r = call("Runtime.evaluate", {"expression": code, "returnByValue": True, "awaitPromise": True})
    if r.get("exceptionDetails"):
        return "EXC " + json.dumps(r["exceptionDetails"], ensure_ascii=False)[:300]
    return r["result"].get("value")


def goto(url, wait=2.0):
    call("Page.navigate", {"url": url})
    time.sleep(wait)


def wait_for(expr, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        if ev(expr):
            return True
        time.sleep(.2)
    return False


def tap(start, end, limit=12):
    """Play [start,end) and sample currentTime until it pauses."""
    t0 = time.time()
    ev(f"window.__demo.play({start}, {end})")
    first = None
    samples = []
    while time.time() - t0 < limit:
        info = ev("JSON.stringify(window.__demo.info())")
        if isinstance(info, str) and info.startswith("{"):
            row = json.loads(info)
            samples.append((round((time.time() - t0) * 1000), row["time"], row["paused"]))
            if first is None and row["time"] > start + 0.05 and not row["paused"]:
                first = round((time.time() - t0) * 1000)
            if row["paused"] and row["time"] >= start:
                break
        time.sleep(.2)
    return first, samples


try:
    call("Page.enable"); call("Runtime.enable"); call("Network.enable"); call("Network.clearBrowserCache")

    # ---------- blob path ----------
    goto(f"http://127.0.0.1:{PORT}/index.html")
    ok = wait_for("window.__demo && window.__demo.sentences().length > 0", 20)
    print("[0] loaded      :", ok)
    time.sleep(1.5)
    print("[0] info        :", ev("JSON.stringify(window.__demo.info())"))
    print("[0] sentences   :", ev("JSON.stringify(window.__demo.sentences().map(s => [s.start, s.end, s.text]))"))

    first, samples = tap(0.0, 2.5)
    print("[1] first tap   : 首个有声", first, "ms · 轨迹", samples[-3:])
    print("[1] end cut ok  :", ev("JSON.stringify(window.__demo.info())"))

    before = len(HITS)
    later = ev("JSON.stringify(window.__demo.sentences().slice(-2))")
    row = json.loads(later)[1]
    first2, samples2 = tap(row["start"], row["end"])
    print("[2] late tap    : 目标", round(row["start"], 2), "->", round(row["end"], 2),
          "· 首个有声", first2, "ms · 停下", samples2[-1])
    print("[2] new requests:", len(HITS) - before, "（应为 0）")
    print("[2] audio hits  :", json.dumps([h[1] for h in HITS if "/api/audio/" in h[1]]))
    print("[2] status      :", ev("document.getElementById('status').textContent"))

    # ---------- streaming fallback ----------
    HITS.clear()
    goto(f"http://127.0.0.1:{PORT}/index.html?stream=1")
    wait_for("window.__demo && window.__demo.sentences().length > 0", 20)
    time.sleep(1.2)
    print("[3] stream info :", ev("JSON.stringify(window.__demo.info())"))
    row3 = json.loads(ev("JSON.stringify(window.__demo.sentences())"))[2]
    first3, samples3 = tap(row3["start"], row3["end"])
    print("[3] stream tap  : 首个有声", first3, "ms · 停下", samples3[-1])
    print("[3] stream hits :", json.dumps([(h[1], h[2]) for h in HITS if "/api/audio/" in h[1]]))
finally:
    ws.close()
    try:
        requests.get(f"http://127.0.0.1:{CDP}/json/close/{tab['id']}", timeout=3)
    except Exception:
        pass
    proc.terminate()
    httpd.shutdown()
