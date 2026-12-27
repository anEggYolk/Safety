"""Landlord coach: run this file, scan the QR code with your phone, and play.

    python landlord.py

It needs Python 3.8 or newer and nothing else. Your phone and this computer must
be on the same Wi-Fi. Photos you take are saved in the "pictures" folder here.
"""
import hashlib
import html
import json
import os
import queue
import re
import secrets
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

HERE = Path(__file__).resolve().parent
PICTURES = HERE / "pictures"
MODELS = HERE / "models"
SETTINGS = HERE / ".landlord.json"
PORT = 8765
NTFY = os.environ.get("NTFY_SERVER", "https://ntfy.sh").rstrip("/")  # carries alerts to the phone
MAX_PICTURE = 40 * 1024 * 1024
READING = 25  # seconds to wait for the cards in a photo before the phone reads it itself

# Only these are ever served, so the pictures and settings stay private.
PUBLIC = re.compile(r"(index\.html|style\.css|models\.json|manifest\.webmanifest|(js|fonts|icons|models|vendor/ort)/[\w.-]+)")
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
         ".json": "application/json", ".webmanifest": "application/manifest+json", ".wasm": "application/wasm",
         ".woff2": "font/woff2", ".png": "image/png", ".onnx": "application/octet-stream"}


# ---- QR code -------------------------------------------------------------------

def qr_code(text):
    """Returns a QR code as rows of booleans (True is dark). Up to 106 bytes."""
    data = text.encode()
    # Versions 1-5 at the lowest correction level: (data bytes, correction bytes).
    for version, (room, extra) in enumerate([(19, 7), (34, 10), (55, 15), (80, 20), (108, 26)], 1):
        if len(data) + 2 <= room:
            break
    else:
        raise ValueError("Too long for a QR code")

    bits = "0100" + format(len(data), "08b") + "".join(format(b, "08b") for b in data) + "0000"
    codewords = [int(bits[i:i + 8], 2) for i in range(0, len(bits), 8)]
    codewords += [(0xEC, 0x11)[i % 2] for i in range(room - len(codewords))]
    codewords += _correction(codewords, extra)

    size = 17 + 4 * version
    grid = [[None] * size for _ in range(size)]

    def square(row, col, radius, dark):
        for r in range(row - radius, row + radius + 1):
            for c in range(col - radius, col + radius + 1):
                if 0 <= r < size and 0 <= c < size:
                    grid[r][c] = dark(max(abs(r - row), abs(c - col)))

    for row, col in ((3, 3), (3, size - 4), (size - 4, 3)):
        square(row, col, 4, lambda ring: ring not in (2, 4))
    if version > 1:
        square(size - 7, size - 7, 2, lambda ring: ring != 1)
    for i in range(8, size - 8):
        grid[6][i] = grid[i][6] = i % 2 == 0

    # Which correction level and mask are in use, written twice around the corners.
    form = "111011111000100"
    for i, bit in enumerate(form):
        dark = bit == "1"
        grid[8][i if i < 6 else i + 1 if i < 8 else size - 15 + i] = dark
        grid[size - 1 - i if i < 7 else 15 - i if i < 9 else 14 - i][8] = dark
    grid[8][size - 8] = form[7] == "1"  # the middle bit is the only one the right side repeats
    grid[size - 8][8] = True

    stream = iter("".join(format(b, "08b") for b in codewords))
    upward = True
    for right in [c for c in range(size - 1, 0, -2) if c > 6] + [5, 3, 1]:
        for row in (range(size - 1, -1, -1) if upward else range(size)):
            for col in (right, right - 1):
                if grid[row][col] is None:
                    grid[row][col] = (next(stream, "0") == "1") != ((row + col) % 2 == 0)
        upward = not upward
    return grid


def _correction(data, count):
    """Reed-Solomon error correction bytes."""
    exp, value = [], 1
    for _ in range(255):
        exp.append(value)
        value = (value << 1) ^ (0x11D if value & 0x80 else 0)
    log = {v: i for i, v in enumerate(exp)}

    def times(a, b):
        return exp[(log[a] + log[b]) % 255] if a and b else 0

    generator = [1]
    for i in range(count):
        generator = [a ^ times(b, exp[i]) for a, b in zip(generator + [0], [0] + generator)]
    rest = list(data) + [0] * count
    for i in range(len(data)):
        lead = rest[i]
        for j, g in enumerate(generator):
            rest[i + j] ^= times(g, lead)
    return rest[len(data):]


def qr_svg(grid):
    size = len(grid) + 8
    path = "".join(f"M{c + 4} {r + 4}h1v1h-1z" for r, row in enumerate(grid) for c, dark in enumerate(row) if dark)
    return (f'<svg viewBox="0 0 {size} {size}" role="img" aria-label="QR code" shape-rendering="crispEdges">'
            f'<path fill="#fff" d="M0 0h{size}v{size}H0z"/><path d="{path}"/></svg>')


def qr_text(grid):
    size = len(grid) + 4
    blank = [False] * size
    rows = [blank, blank] + [[False] * 2 + row + [False] * 2 for row in grid] + [blank, blank, blank]
    # Two rows per line, drawn light on dark so it scans on a dark terminal.
    return "\n".join("".join(" ▄▀█"[(not top) * 2 + (not low)] for top, low in zip(rows[i], rows[i + 1]))
                     for i in range(0, size - size % 2, 2))


# ---- Setting up ------------------------------------------------------------------

def load_settings():
    """The phone's key and alert topic. Kept, so linking the glasses once is enough."""
    try:
        saved = json.loads(SETTINGS.read_text())
        return {"key": str(saved["key"]), "topic": str(saved["topic"])}
    except (OSError, ValueError, KeyError, TypeError):
        fresh = {"key": secrets.token_urlsafe(12), "topic": "landlord-" + secrets.token_hex(10)}
        SETTINGS.write_text(json.dumps(fresh))
        return fresh


def fetch_models():
    """Downloads the trained models the first time, about 56 MB."""
    MODELS.mkdir(exist_ok=True)
    for name, model in json.loads((HERE / "models.json").read_text()).items():
        target = MODELS / f"{name}.onnx"
        if target.exists() and target.stat().st_size == model["bytes"]:
            continue
        digest, received = hashlib.sha256(), 0
        partial = target.with_suffix(".part")
        with urllib.request.urlopen(model["url"], timeout=60) as source, partial.open("wb") as out:
            for chunk in iter(lambda: source.read(1 << 18), b""):
                digest.update(chunk)
                out.write(chunk)
                received += len(chunk)
                print(f"\rDownloading {name}: {received * 100 // model['bytes']}%", end="", flush=True)
        print()
        if digest.hexdigest() != model["sha256"]:
            partial.unlink()
            raise RuntimeError(f"The download of {name} was damaged. Run this again.")
        partial.replace(target)


def wifi_address():
    """This computer's address on the network. Nothing is actually sent."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("192.0.2.1", 9))
            return probe.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def picture_type(data):
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if data[4:8] == b"ftyp" and data[8:12] in (b"heic", b"heix", b"mif1", b"msf1", b"avif"):
        return ".heic"
    return None


LINK_PAGE = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Link your phone</title><link rel="stylesheet" href="style.css">
<body class="link-page"><main><h1>Scan this with your phone</h1>{qr}
<ol><li>Put your phone on the same Wi-Fi as this computer.</li>
<li>Point its camera at the code and open the link.</li>
<li>On the phone, tap <b>Link my glasses</b>, then <b>Take a photo of my hand</b>.</li></ol>
<p id="reader" role="status">Getting ready to read your photos.</p>
<p>Keep this page and landlord.py open while you play. Photos are saved in<br><b>{folder}</b></p>
<p class="fine">Can’t open it? School and work Wi-Fi often stops devices reaching each other. Turn on your phone’s hotspot,
connect this computer to it, and run landlord.py again.<br>The link is {url}</p></main>
<script type="module" src="js/reader.js"></script></body></html>"""


# ---- Serving the phone --------------------------------------------------------------

class Reader:
    """Hands photos to the page open on this computer, which finds the cards in them."""

    def __init__(self):
        self.photos = queue.Queue()
        self.answers = {}  # picture name -> queue for its one answer
        self.last_seen = float("-inf")

    def ask(self, name, body):
        """The cards in a photo as the page reports them, or None if it isn't open or fails."""
        if time.monotonic() - self.last_seen > READING:
            return None
        answer = self.answers[name] = queue.Queue(1)
        self.photos.put((name, body))
        try:
            return answer.get(timeout=READING)
        except queue.Empty:
            return None
        finally:
            del self.answers[name]

    def next_photo(self):
        self.last_seen = time.monotonic()
        try:
            while True:
                name, body = self.photos.get(timeout=4)  # short, in case the page was just reloaded
                if name in self.answers:  # otherwise the phone has given up on it
                    return name, body
        except queue.Empty:
            return None
        finally:
            self.last_seen = time.monotonic()

    def answer(self, name, corners):
        waiting = self.answers.get(name)
        if waiting and waiting.empty():
            waiting.put(corners)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    def reply(self, status, body, kind="text/plain; charset=utf-8", cache="no-cache", **headers):
        body = body if isinstance(body, bytes) else body.encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        # These let the page on this computer use every processor core.
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def from_this_computer(self):
        """True for this computer's own page. The Host check stops other websites posing as it."""
        host = self.headers.get("Host", "").rpartition(":")[0]
        return self.client_address[0] == "127.0.0.1" and host in ("127.0.0.1", "localhost")

    def do_GET(self):
        path = urlsplit(self.path).path.lstrip("/") or "index.html"
        if path in ("link", "photo") and not self.from_this_computer():
            # The code grants access, so only this computer may see it.
            return self.reply(403, "Open this on the computer running landlord.py.")
        if path == "photo":
            if self.headers.get("X-Reader") != "1":  # other websites can't send this
                return self.reply(403, "Not allowed")
            photo = self.server.reader.next_photo()
            if not photo:
                return self.reply(204, "")
            return self.reply(200, photo[1], "application/octet-stream", "no-store", X_Photo=photo[0])
        if path == "link":
            url = self.server.phone_url
            page = LINK_PAGE.format(qr=qr_svg(qr_code(url)), folder=html.escape(str(PICTURES)), url=html.escape(url))
            return self.reply(200, page, TYPES[".html"])
        file = HERE / path
        if not PUBLIC.fullmatch(path) or not file.is_file():
            return self.reply(404, "Not found")
        # The big files never change under the same name; the app's own files might.
        fixed = path.startswith(("models/", "vendor/", "fonts/"))
        self.reply(200, file.read_bytes(), TYPES[file.suffix], "max-age=604800" if fixed else "no-cache")

    do_HEAD = do_GET

    def do_POST(self):
        address = urlsplit(self.path)
        length = self.headers.get("Content-Length", "")
        self.close_connection = True  # a refused upload may still be arriving
        if address.path == "/cards" and self.from_this_computer() and self.headers.get("X-Reader") == "1":
            return self.take_cards(length, parse_qs(address.query))
        if not secrets.compare_digest(self.headers.get("X-Key", "").encode(), self.server.settings["key"].encode()):
            return self.reply(403, "Scan the QR code again.")
        if not length.isdigit() or int(length) > MAX_PICTURE:
            return self.reply(413, "That picture is too big.")
        body = self.rfile.read(int(length))
        action = {"/picture": self.save_picture, "/alert": self.send_alert, "/address": self.alert_address}.get(address.path)
        if not action:
            return self.reply(404, "Not found")
        action(body)

    def take_cards(self, length, query):
        """The page on this computer has read a photo."""
        if not length.isdigit() or int(length) > 1024 * 1024:
            return self.reply(413, "Too big")
        try:
            corners = json.loads(self.rfile.read(int(length)))
        except ValueError:
            return self.reply(400, "Bad answer")
        self.server.reader.answer(query.get("name", [""])[0], corners)
        self.reply(200, "{}", TYPES[".json"])

    def save_picture(self, body):
        suffix = picture_type(body)
        if not suffix:
            return self.reply(415, "That file is not a picture.")
        PICTURES.mkdir(exist_ok=True)
        name = f"{time.strftime('%Y-%m-%d_%H-%M-%S')}_{secrets.token_hex(2)}{suffix}"
        (PICTURES / name).write_bytes(body)
        print(f"Saved pictures/{name}")
        corners = self.server.reader.ask(name, body)
        self.reply(200, json.dumps({"saved": name, "corners": corners}), TYPES[".json"])

    def alert_address(self, body):
        self.reply(200, json.dumps({"server": urlsplit(NTFY).netloc, "topic": self.server.settings["topic"]}), TYPES[".json"])

    def send_alert(self, body):
        try:
            message = json.loads(body)
            title, text = str(message["title"])[:100], str(message["body"])[:200]
        except (ValueError, KeyError, TypeError):
            return self.reply(400, "Bad alert")
        payload = {"topic": self.server.settings["topic"], "title": title, "message": text, "priority": 4}
        request = urllib.request.Request(NTFY, json.dumps(payload).encode(), {"Content-Type": "application/json"})
        try:
            urllib.request.urlopen(request, timeout=10).close()
        except OSError as error:
            print(f"Alert not sent: {error}")
            return self.reply(502, "The alert service could not be reached.")
        self.reply(200, "{}", TYPES[".json"])

    def log_message(self, *args):
        pass  # every file request would drown out the messages that matter


def open_server():
    for port in range(PORT, PORT + 20):
        try:
            return ThreadingHTTPServer(("0.0.0.0", port), Handler)
        except OSError:
            continue
    raise RuntimeError("No free port. Close other copies of landlord.py and try again.")


def main():
    missing = [name for name in ("index.html", "js", "models.json") if not (HERE / name).exists()]
    if missing:
        raise RuntimeError("landlord.py has to stay in the folder it came in, next to index.html and js.")
    fetch_models()
    PICTURES.mkdir(exist_ok=True)
    server = open_server()
    server.daemon_threads = True
    server.settings = load_settings()
    server.reader = Reader()
    port = server.server_address[1]
    server.phone_url = f"http://{wifi_address()}:{port}/?k={server.settings['key']}"

    try:
        print("\n" + qr_text(qr_code(server.phone_url)))
    except UnicodeEncodeError:
        pass  # old Windows consoles can't draw it; the browser page has it too
    print(f"\nScan the code with your phone, or open {server.phone_url}")
    print(f"Photos go to {PICTURES}\nIf your computer asks, allow Python on private networks. Press Ctrl+C to stop.\n")
    threading.Timer(0.5, webbrowser.open, [f"http://127.0.0.1:{port}/link"]).start()
    server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped.")
    except (RuntimeError, OSError) as error:
        if isinstance(getattr(error, "reason", None), ssl.SSLCertVerificationError):
            error = "Python can't check secure websites yet. On a Mac, run 'Install Certificates.command' in the Python folder in Applications."
        elif isinstance(error, urllib.error.URLError):
            error = f"The models could not be downloaded ({error}). Check your internet connection and run this again."
        sys.exit(f"\n{error}")
