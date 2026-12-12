# -*- coding: utf-8 -*-
"""Capture a screenshot of the demo (docs/demo.png). Run after make_demo_pack.py."""
import base64, json, os, subprocess, sys, tempfile, threading, time
import http.server, socketserver

import requests, websocket

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "dist", "site")
OUT = os.path.join(ROOT, "docs", "demo.png")
PORT, CDP = 8797, 9452
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

sys.path.insert(0, os.path.join(ROOT, "tools"))
import serve  # noqa: E402

serve.ROOT = SITE


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


srv = Server(("127.0.0.1", PORT), serve.Handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()

profile = tempfile.mkdtemp(prefix="lr_shot_")
proc = subprocess.Popen([EDGE, "--headless=new", "--disable-gpu", "--no-first-run", "--mute-audio",
                         "--autoplay-policy=no-user-gesture-required",
                         f"--remote-debugging-port={CDP}", f"--user-data-dir={profile}",
                         "--window-size=820,1000", "--hide-scrollbars", "about:blank"],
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
            return msg.get("result", {})


def ev(code):
    return call("Runtime.evaluate", {"expression": code, "returnByValue": True}).get("result", {}).get("value")


try:
    call("Page.enable"); call("Runtime.enable")
    call("Page.navigate", {"url": f"http://127.0.0.1:{PORT}/index.html"})
    time.sleep(4.0)
    ev("(() => { const s = window.__demo.sentences()[1]; document.querySelectorAll('.s')[1].click(); return s.start; })()")
    time.sleep(1.2)
    data = call("Page.captureScreenshot", {"format": "png"})["data"]
    open(OUT, "wb").write(base64.b64decode(data))
    print("saved", OUT, os.path.getsize(OUT), "bytes")
finally:
    ws.close()
    proc.terminate()
    srv.shutdown()
