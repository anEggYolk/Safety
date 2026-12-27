"""python -m unittest discover test"""
import http.client
import json
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import landlord  # noqa: E402

# "landlord", checked against the qrcode library.
QR = """
#######...#.#.#######
#.....#.....#.#.....#
#.###.#.#.#...#.###.#
#.###.#.....#.#.###.#
#.###.#..#.##.#.###.#
#.....#..###..#.....#
#######.#.#.#.#######
........#.#..........
###.#####.#.###...#..
.#.#.#.#####...###.##
##....#.#..#..#######
.#.##....#####.##..#.
.#...##....#..#.#..#.
........###...#.#.###
#######.#.#.#..##..##
#.....#.#.....#.#..#.
#.###.#.##..#.##.....
#.###.#...##.#.##..#.
#.###.#.#.##.####.#.#
#.....#.######.#...#.
#######.#..#.###...##
"""


class Server(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.before = landlord.PICTURES
        landlord.PICTURES = Path(folder.name)
        self.addCleanup(setattr, landlord, "PICTURES", self.before)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), landlord.Handler)
        self.server.settings = {"key": "secret", "topic": "t"}
        self.server.reader = landlord.Reader()
        self.server.phone_url = "http://192.0.2.1:8765/?k=secret"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def ask(self, method, path, body=None, **headers):
        link = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=5)
        link.request(method, path, body, {k.replace("_", "-"): v for k, v in headers.items()})
        answer = link.getresponse()
        data = answer.read()
        link.close()
        return answer.status, data

    def test_serves_only_the_app(self):
        for path in ("/", "/js/app.js", "/models.json", "/link"):
            self.assertEqual(self.ask("GET", path)[0], 200, path)
        for path in ("/landlord.py", "/.landlord.json", "/.git/config", "/pictures/", "/js/../landlord.py", "/README.md"):
            self.assertEqual(self.ask("GET", path)[0], 404, path)

    def test_saves_a_picture_unchanged(self):
        photo = b"\xff\xd8\xff" + b"card" * 1000
        status, data = self.ask("POST", "/picture", photo, X_Key="secret")
        name = json.loads(data)["saved"]
        self.assertEqual(status, 200)
        self.assertEqual((landlord.PICTURES / name).read_bytes(), photo)

    def test_the_computers_page_reads_the_photo(self):
        photo, found = b"\xff\xd8\xff" + b"card" * 10, [{"code": "KH"}]

        def page():
            status, body, name = self.fetch_photo()
            if (status, body) == (200, photo):
                self.ask("POST", "/cards?name=" + name, json.dumps(found), X_Reader="1")

        reading = threading.Thread(target=page)
        self.server.reader.last_seen = time.monotonic()
        reading.start()
        status, data = self.ask("POST", "/picture", photo, X_Key="secret")
        reading.join(5)
        self.assertEqual((status, json.loads(data)["corners"]), (200, found))

    def fetch_photo(self):
        link = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=5)
        link.request("GET", "/photo", headers={"X-Reader": "1"})
        answer = link.getresponse()
        return answer.status, answer.read(), answer.headers["X-Photo"]

    def test_only_its_own_page_can_read_photos(self):
        self.assertEqual(self.ask("GET", "/photo")[0], 403)
        self.assertEqual(self.ask("GET", "/photo", X_Reader="1", Host="evil.example:8765")[0], 403)
        self.assertEqual(self.ask("GET", "/link", Host="evil.example:8765")[0], 403)
        self.assertEqual(self.ask("POST", "/cards?name=x", b"[]")[0], 403)

    def test_refuses_strangers_and_other_files(self):
        self.assertEqual(self.ask("POST", "/picture", b"\xff\xd8\xff")[0], 403)
        self.assertEqual(self.ask("POST", "/picture", b"\xff\xd8\xff", X_Key="guess")[0], 403)
        self.assertEqual(self.ask("POST", "/picture", b"#!/bin/sh", X_Key="secret")[0], 415)
        self.assertEqual(list(landlord.PICTURES.iterdir()), [])


class QrCode(unittest.TestCase):
    def test_matches_a_known_code(self):
        rows = ["".join("#" if dark else "." for dark in row) for row in landlord.qr_code("landlord")]
        self.assertEqual(rows, QR.split())

    def test_refuses_text_that_will_not_fit(self):
        self.assertEqual(len(landlord.qr_code("x" * 106)), 37)
        with self.assertRaises(ValueError):
            landlord.qr_code("x" * 107)


if __name__ == "__main__":
    unittest.main()
