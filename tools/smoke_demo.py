# -*- coding: utf-8 -*-
"""Automated check for the demo pack.

    python tools/smoke_demo.py

On a real Chromium (headless Edge/Chrome) it verifies:
  1. the PDF page renders and every sentence gets a hit box;
  2. a real mouse click inside a sentence plays exactly that sentence and stops;
  3. after the first prefetch there are no more audio requests;
  4. paging keeps working, and the streaming fallback (?stream=1) still plays.
"""
import base64, json, os, subprocess, sys, tempfile, threading, time
import http.server, socketserver

import requests, websocket

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "dist", "site")
PORT, CDP = 8798, 9451
EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
]
PROFILE = tempfile.mkdtemp(prefix="lr_edge_")   # fresh cache every run

sys.path.insert(0, os.path.join(ROOT, "tools"))
import serve  # noqa: E402  (reuse MIME + Range behaviour)

serve.ROOT = SITE
HITS = []


class Counting(serve.Handler):
    def do_GET(self):
        HITS.append((time.time(), self.path.split("?")[0], self.headers.get("Range")))
        return super().do_GET()

    def log_message(self, *a):
        pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


httpd = Server(("127.0.0.1", PORT), Counting)
threading.Thread(target=httpd.serve_forever, daemon=True).start()

edge = next((p for p in EDGE_CANDIDATES if os.path.exists(p)), None)
if not edge:
    raise SystemExit("no Edge/Chrome found")

os.makedirs(PROFILE, exist_ok=True)
proc = subprocess.Popen([edge, "--headless=new", "--disable-gpu", "--no-first-run", "--mute-audio",
                         "--autoplay-policy=no-user-gesture-required",
                         f"--remote-debugging-port={CDP}", f"--user-data-dir={PROFILE}",
                         "--window-size=900,1100", "--hide-scrollbars", "about:blank"],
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


def goto(url, wait=1.5):
    call("Page.navigate", {"url": url})
    time.sleep(wait)


def wait_for(expr, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        if ev(expr):
            return True
        time.sleep(.2)
    return False


def click(x, y):
    for kind in ("mousePressed", "mouseReleased"):
        call("Input.dispatchMouseEvent", {"type": kind, "x": x, "y": y, "button": "left", "clickCount": 1})


def watch(limit=12.0):
    """Sample playback until it pauses; return (ms to first sound, last sample)."""
    t0 = time.time()
    first, last = None, None
    while time.time() - t0 < limit:
        info = ev("JSON.stringify(window.__demo.info())")
        if isinstance(info, str) and info.startswith("{"):
            row = json.loads(info)
            last = row
            if first is None and not row["paused"] and row["time"] > 0.05:
                first = round((time.time() - t0) * 1000)
            if row["paused"] and row["time"] > 0.2:
                break
        time.sleep(.15)
    return first, last


def shot(name):
    data = call("Page.captureScreenshot", {"format": "png"})["data"]
    path = os.path.join(ROOT, "docs", name)
    open(path, "wb").write(base64.b64decode(data))
    return path


try:
    call("Page.enable"); call("Runtime.enable"); call("Network.enable"); call("Network.clearBrowserCache")

    goto(f"http://127.0.0.1:{PORT}/index.html")
    ok = wait_for("window.__demo && window.__demo.rows().length > 0", 25)
    print("[0] page ready   :", ok, "|", ev("document.getElementById('meta').textContent"))
    rows = json.loads(ev("JSON.stringify(window.__demo.rows())"))
    print("[0] rows         :", len(rows), "| coverage",
          [round(r["coverage"], 2) for r in rows], "| boxes", [len(r["boxes"]) for r in rows])
    rect = json.loads(ev("JSON.stringify(document.getElementById('overlay').getBoundingClientRect())"))
    time.sleep(1.2)
    print("[0] audio        :", ev("JSON.stringify(window.__demo.info())"))

    # Every sentence: click its first box centre, check it is the one that plays.
    for index, row in enumerate(rows):
        box = row["boxes"][0]
        cx = rect["left"] + (box[0] + box[2]) / 2 * rect["width"]
        cy = rect["top"] + (box[1] + box[3]) / 2 * rect["height"]
        click(cx, cy)
        first, last = watch()
        print(f"[{index + 1}] click \"{row['text'][:34]}\"")
        print(f"    current : {ev('window.__demo.current()')}")
        print(f"    audio   : 起播 {first} ms · 落在 {last['time']}s · 句末 {row['end']}s · end={last['end']}")
    # A tap in the blank margin must not start anything, and word boxes must resolve.
    click(rect["left"] + rect["width"] * 0.5, rect["top"] + rect["height"] * 0.94)
    time.sleep(0.8)
    print("[4] blank tap    :", ev("JSON.stringify(window.__demo.info())"))
    r0 = rows[0]["boxes"][0]
    wx, wy = r0[0] + 0.01, (r0[1] + r0[3]) / 2
    print("[4] wordAt row0  :", ev("JSON.stringify(window.__demo.wordAt(%r, %r))" % (wx, wy)))

    print("[5] audio req    :", len([h for h in HITS if "/api/audio/" in h[1]]), "次（整场只应有 1 次预取）")
    # Screenshot mid-sentence, so the outline of the sentence being read is visible.
    box = rows[1]["boxes"][0]
    click(rect["left"] + (box[0] + box[2]) / 2 * rect["width"],
          rect["top"] + (box[1] + box[3]) / 2 * rect["height"])
    time.sleep(0.6)
    print("[5] shot         :", shot("demo.png"))
    ev("document.getElementById('stop').click()")

    ev("document.getElementById('next').click()")
    ok2 = wait_for("window.__demo.rows().length > 0", 15)
    print("[6] page 2 rows  :", ok2, len(json.loads(ev("JSON.stringify(window.__demo.rows())"))))

    HITS.clear()
    goto(f"http://127.0.0.1:{PORT}/index.html?stream=1")
    wait_for("window.__demo && window.__demo.rows().length > 0", 20)
    time.sleep(1.0)
    print("[7] stream info  :", ev("JSON.stringify(window.__demo.info())"))
    print("[7] stream hits  :", json.dumps([(h[1], h[2]) for h in HITS if "/api/audio/" in h[1]]))
finally:
    ws.close()
    try:
        requests.get(f"http://127.0.0.1:{CDP}/json/close/{tab['id']}", timeout=3)
    except Exception:
        pass
    proc.terminate()
    httpd.shutdown()
