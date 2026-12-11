#!/usr/bin/env python3
"""Forever Terminal - local server for the WoW Forever commodity screener.

Serves the front end from ./static and proxies a whitelist of read-only
Umbral Market API endpoints, so that:
  * every upstream request carries a User-Agent naming this tool (API rule 5),
  * responses are cached in memory (API rule 3: be gentle, data changes hourly),
  * HTTP 429 / Retry-After from upstream is honoured instead of hammered,
  * hourly item history is archived in ./archive, so hourly charts keep growing
    past the API's 7-day hourly window (personal use only, never re-published).

No third-party packages. Run:  python3 server.py  [--port 8765]
"""
import argparse
import gzip
import json
import re
import threading
import time
import urllib.error
import urllib.request
from collections import OrderedDict
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

UPSTREAM = "https://umbralmarket.com/api/forever/v1/"
USER_AGENT = "ForeverTerminal/1.0 (local MT5-style commodity screener)"
STATIC = Path(__file__).resolve().parent / "static"
ARCHIVE = Path(__file__).resolve().parent / "archive" / "hourly"
ARCHIVE_LOCK = threading.Lock()
HIST_RX = re.compile(r"^history/(\d{1,7})$")
WATCH_FILE = ARCHIVE.parent / "watch.json"
ARCHIVE_EVERY = 6 * 3600   # refresh each watched item's hourly archive every 6 h (the API keeps 7 days)
ARCHIVE_GAP = 2.0          # seconds between background requests: far below the rate limit


def archive_merge(sub, query, body_gz):
    """Merge an hourly history response into the local archive and return the response
    with every archived hourly point, so the chart sees more than the API's last 7 days."""
    m = HIST_RX.match(sub)
    if not m:
        return body_gz
    try:
        doc = json.loads(gzip.decompress(body_gz))
        if doc.get("res") != "1h" or not isinstance(doc.get("points"), list):
            return body_gz
        q = {k: v[0] for k, v in parse_qs(query).items()}
        f = archive_file(q.get("region", ""), q.get("house", ""), m.group(1), q.get("bkey", ""))
        with ARCHIVE_LOCK:
            merged = {}
            if f.exists():
                for pt in json.loads(f.read_text()):
                    merged[pt[0]] = pt
            for pt in doc["points"]:
                if pt and pt[0] is not None:
                    merged[pt[0]] = pt
            pts = [merged[t] for t in sorted(merged)]
            ARCHIVE.mkdir(parents=True, exist_ok=True)
            tmp = f.with_suffix(".tmp")
            tmp.write_text(json.dumps(pts, separators=(",", ":")))
            tmp.replace(f)
        doc["points"] = pts
        doc["archived"] = len(pts)
        return gzip.compress(json.dumps(doc, separators=(",", ":")).encode(), 6)
    except Exception as exc:  # the archive must never break the proxy
        print("archive:", exc)
        return body_gz

# Only these endpoints are proxied. Whole-house data changes about once an hour.
ROUTES = [
    (re.compile(r"^houses$"), 300),
    (re.compile(r"^items$"), 600),
    (re.compile(r"^history$"), 600),
    (re.compile(r"^history/\d{1,7}$"), 600),
    (re.compile(r"^item/\d{1,7}$"), 600),
    (re.compile(r"^item/\d{1,7}/tooltip$"), 3600),
    (re.compile(r"^search$"), 300),
    (re.compile(r"^recipes$"), 3600),
]
CACHE_MAX = 96


class Cache:
    def __init__(self):
        self.lock = threading.Lock()
        self.data = OrderedDict()  # key -> (expires, status, body_gz, ctype)
        self.blocked_until = 0.0   # set from upstream Retry-After
        self.ttls = {}

    def get(self, key):
        with self.lock:
            hit = self.data.get(key)
            if hit and hit[0] > time.time():
                self.data.move_to_end(key)
                return hit
            return None

    def ttl_of(self, key):
        with self.lock:
            return self.ttls.get(key, 0)

    def stale(self, key):
        with self.lock:
            return self.data.get(key)

    def put(self, key, ttl, status, body_gz, ctype):
        with self.lock:
            self.data[key] = (time.time() + ttl, status, body_gz, ctype)
            self.ttls[key] = ttl
            self.data.move_to_end(key)
            while len(self.data) > CACHE_MAX:
                old, _ = self.data.popitem(last=False)
                self.ttls.pop(old, None)


CACHE = Cache()
INFLIGHT = {}
INFLIGHT_LOCK = threading.Lock()


def fetch_upstream(path_qs):
    req = urllib.request.Request(
        UPSTREAM + path_qs,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json", "Accept-Encoding": "gzip"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            enc = r.headers.get("Content-Encoding", "")
            return r.status, (raw if enc == "gzip" else gzip.compress(raw, 6)), r.headers.get("Content-Type", "application/json"), None
    except urllib.error.HTTPError as e:
        raw = e.read() or b""
        if e.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
        retry = e.headers.get("Retry-After")
        return e.code, gzip.compress(raw), e.headers.get("Content-Type", "text/plain"), retry


def archive_file(region, house, item_id, bkey):
    name = "-".join(re.sub(r"[^A-Za-z0-9_]", "_", str(x)) for x in (region, house, item_id, bkey or "base"))
    return ARCHIVE / f"{name}.json"


def load_watch():
    try:
        return json.loads(WATCH_FILE.read_text())
    except Exception:
        return {}


def archiver():
    """Background job: keep the hourly archive of every Market Watch item growing, even while
    no browser is open. One request per item every 6 hours, spaced out."""
    time.sleep(20)
    while True:
        for hk, h in list(load_watch().items()):
            for it in h.get("items", []):
                f = archive_file(h["region"], h["house"], it["id"], it.get("bkey"))
                if f.exists() and time.time() - f.stat().st_mtime < ARCHIVE_EVERY:
                    continue
                if time.time() < CACHE.blocked_until:
                    time.sleep(CACHE.blocked_until - time.time() + 1)
                q = f"region={h['region']}&house={h['house']}&period=7d" + (f"&bkey={it['bkey']}" if it.get("bkey") else "")
                try:
                    status, body_gz, ctype, retry = fetch_upstream(f"history/{it['id']}?{q}")
                    if status == 200:
                        body_gz = archive_merge(f"history/{it['id']}", q, body_gz)
                        CACHE.put(f"history/{it['id']}?{q}", 600, status, body_gz, ctype)
                    elif status == 429:
                        CACHE.blocked_until = time.time() + (int(retry) if (retry or "").isdigit() else 60)
                except Exception as exc:
                    print("archiver:", exc)
                time.sleep(ARCHIVE_GAP)
        time.sleep(600)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(STATIC), **kw)

    def log_message(self, fmt, *args):
        if self.path.startswith("/api/"):
            super().log_message(fmt, *args)

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_POST(self):
        # /local/watch: the browser reports its Market Watch, so the archiver knows what to keep
        if urlsplit(self.path).path != "/local/watch":
            return self.send_body(404, gzip.compress(b'{"error":"not found"}'), "application/json", "NONE")
        try:
            n = min(int(self.headers.get("Content-Length", "0")), 200_000)
            d = json.loads(self.rfile.read(n))
            region = str(d["region"]) if d.get("region") in ("eu", "us") else "eu"
            house = int(d["house"])
            items = [{"id": str(int(i["id"])), "bkey": re.sub(r"[^A-Za-z0-9:_.-]", "", str(i.get("bkey") or ""))[:64]}
                     for i in d.get("items", [])][:300]
            with ARCHIVE_LOCK:
                w = load_watch()
                w[f"{region}-{house}"] = {"region": region, "house": house, "items": items, "updated": int(time.time())}
                ARCHIVE.mkdir(parents=True, exist_ok=True)
                WATCH_FILE.write_text(json.dumps(w, indent=1))
            have = {}
            for it in items:
                f = archive_file(region, house, it["id"], it["bkey"])
                if f.exists():
                    pts = json.loads(f.read_text())
                    if pts:
                        have[it["id"] + (":" + it["bkey"] if it["bkey"] else "")] = [pts[0][0], len(pts)]
            body = json.dumps({"ok": True, "watching": len(items), "archived": have}).encode()
            return self.send_body(200, gzip.compress(body), "application/json", "LOCAL")
        except Exception as exc:
            return self.send_body(400, gzip.compress(json.dumps({"error": str(exc)}).encode()), "application/json", "LOCAL")

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self.proxy()
        return super().do_GET()

    def send_body(self, status, body_gz, ctype, cache_state, extra=None):
        accepts_gzip = "gzip" in self.headers.get("Accept-Encoding", "")
        body = body_gz if accepts_gzip else gzip.decompress(body_gz)
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if accepts_gzip:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("X-Cache", cache_state)
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def proxy(self):
        parts = urlsplit(self.path)
        sub = parts.path[len("/api/"):]
        ttl = next((t for rx, t in ROUTES if rx.match(sub)), None)
        if ttl is None:
            return self.send_body(404, gzip.compress(b'{"error":"endpoint not proxied"}'), "application/json", "NONE")
        key = sub + ("?" + parts.query if parts.query else "")

        # Refresh button: skip the cache, unless the entry is under a minute old (no hammering)
        fresh = self.headers.get("X-Fresh") == "1"
        hit = CACHE.get(key)
        if hit and not (fresh and time.time() - (hit[0] - CACHE.ttl_of(key)) > 60):
            return self.send_body(hit[1], hit[2], hit[3], "HIT")

        if time.time() < CACHE.blocked_until:
            stale = CACHE.stale(key)
            if stale:
                return self.send_body(stale[1], stale[2], stale[3], "STALE")
            wait = str(int(CACHE.blocked_until - time.time()) + 1)
            return self.send_body(429, gzip.compress(b'{"error":"rate limited upstream"}'), "application/json", "BLOCKED", {"Retry-After": wait})

        # Collapse concurrent identical requests into one upstream call.
        with INFLIGHT_LOCK:
            ev = INFLIGHT.get(key)
            leader = ev is None
            if leader:
                ev = INFLIGHT[key] = threading.Event()
        if not leader:
            ev.wait(90)
            hit = CACHE.get(key) or CACHE.stale(key)
            if hit:
                return self.send_body(hit[1], hit[2], hit[3], "HIT")
        try:
            status, body_gz, ctype, retry = fetch_upstream(key)
        except Exception as exc:  # network failure: serve stale if we have it
            stale = CACHE.stale(key)
            if stale:
                return self.send_body(stale[1], stale[2], stale[3], "STALE")
            msg = json.dumps({"error": f"upstream unreachable: {exc}"}).encode()
            return self.send_body(502, gzip.compress(msg), "application/json", "ERROR")
        finally:
            if leader:
                with INFLIGHT_LOCK:
                    INFLIGHT.pop(key, None)
                ev.set()

        extra = {}
        if status == 429:
            secs = int(retry) if (retry or "").isdigit() else 60
            CACHE.blocked_until = time.time() + secs
            extra["Retry-After"] = str(secs)
        elif status == 200:
            body_gz = archive_merge(sub, parts.query, body_gz)
            CACHE.put(key, ttl, status, body_gz, ctype)
        elif status == 404:
            CACHE.put(key, 120, status, body_gz, ctype)
        self.send_body(status, body_gz, ctype, "MISS", extra)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    a = ap.parse_args()
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    threading.Thread(target=archiver, daemon=True).start()
    print(f"Forever Terminal running at http://{a.host}:{a.port}  (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
