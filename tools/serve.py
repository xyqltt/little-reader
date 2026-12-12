# -*- coding: utf-8 -*-
"""Serve dist/site with the same MIME quirks a WebView needs.

    python tools/serve.py [port]

Range support is included on purpose: the demo should behave the same whether the
audio is served by a static server or by an Android asset interceptor.
"""
import os
import re
import sys
import http.server
import socketserver

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dist", "site")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8799

TYPES = {
    ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css",
    ".html": "text/html; charset=utf-8", ".json": "application/json; charset=utf-8",
    ".wav": "audio/wav", ".m4a": "audio/mp4", ".mp3": "audio/mpeg",
    ".pdf": "application/pdf", ".svg": "image/svg+xml", ".webp": "image/webp",
}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def guess_type(self, path):
        ext = os.path.splitext(path)[1].lower()
        return TYPES.get(ext) or "application/octet-stream"

    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        # Mimic the worst case on purpose: no client-side reuse of byte ranges.
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


if __name__ == "__main__":
    if not os.path.isdir(ROOT):
        raise SystemExit("dist/site missing — run python tools/make_demo_pack.py first")
    with Server(("127.0.0.1", PORT), Handler) as httpd:
        print(f"http://127.0.0.1:{PORT}/  (Ctrl+C to stop)")
        httpd.serve_forever()
