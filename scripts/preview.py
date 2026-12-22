"""Preview _site/ the way GitHub Pages serves it: under /lorcana/, with .html optional.

    python3 scripts/preview.py [port]
"""

import os
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent / "_site"
BASE = "/lorcana"


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path in ("/", BASE):
            self.send_response(302)
            self.send_header("Location", BASE + "/")
            self.end_headers()
        elif not self.path.startswith(BASE + "/"):
            self.send_error(404)
        else:
            super().do_GET()

    def translate_path(self, path):
        p = super().translate_path(path.removeprefix(BASE))
        page = Path(p + ".html")
        return str(page) if not Path(p).exists() and page.is_file() else p

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("PORT", 8765))
    ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(SITE))).serve_forever()
