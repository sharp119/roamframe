"""Satellite tiles with local caching, or a fully offline graticule."""

import math
import time
import threading
from pathlib import Path
from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor
import cv2
import numpy as np
import skia as sk
import requests
from route import WORLD

cv2.setNumThreads(1)
URL = (
    "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/{}/{}/{}.jpg"
)
CREDIT = "EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2025). Map adapted under CC BY-NC-SA 4.0. https://creativecommons.org/licenses/by-nc-sa/4.0/ https://maps.eox.at/"


def tiles(center, width, aspect, z):
    n = 1 << z
    lo = np.floor(
        ((center - width * 0.5 * np.array([1, aspect])) / WORLD + 0.5) * n
    ).astype(int)
    hi = np.floor(
        ((center + width * 0.5 * np.array([1, aspect])) / WORLD + 0.5) * n
    ).astype(int)
    for y in range(max(0, lo[1]), min(hi[1] + 1, n)):
        for x in range(lo[0], hi[0] + 1):
            yield z, x, y


def shade(im):
    sharp = cv2.addWeighted(im, 1.52, cv2.GaussianBlur(im, (0, 0), 1.55), -0.52, 0)
    table = np.clip(
        (np.arange(256)[:, None] / 255) ** 1.16 * [181, 182, 174] + [26, 17, 4], 0, 255
    ).astype(np.uint8)
    return cv2.LUT(sharp, table.reshape(256, 1, 3))


def decode(raw):
    if not raw:
        return None
    im = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
    if im is not None and im.shape == (256, 256, 3):
        return im


class Map:
    def __init__(self, config, plan):
        self.mode = config.map
        self.cache = config.cache
        self.aspect = 1920 / 1080 if config.portrait else 1080 / 1920
        self.pixels = (1080 if config.portrait else 1920) * config.scale
        self.maxzoom = config.zoom
        self.local = threading.local()
        self.missing = set()
        if self.mode == "grid":
            return
        # Optional local replacements for holes in the satellite mosaic.
        self.patches = []
        for file in (self.cache / "patches-2024").glob("*.jpg"):
            z, x, y = map(int, file.stem.split("-"))
            tile = decode(file.read_bytes())
            if tile is None:
                continue
            overlay = sk.Image.fromarray(
                cv2.cvtColor(shade(tile), cv2.COLOR_BGR2BGRA),
                colorType=sk.ColorType.kBGRA_8888_ColorType,
                alphaType=sk.AlphaType.kOpaque_AlphaType,
            )
            self.patches.append((z, x, y, overlay))
        self.vintage = "2024–25" if self.patches else "2025"
        self.cache.mkdir(exist_ok=True, parents=True)
        # Plan all requests before encoding. Lower detail smoothly for larger areas.
        self.live = self.mode == "satellite" and getattr(config, "preview", False)
        self.limit = config.tile_limit
        if self.live:
            self.pool = ThreadPoolExecutor(3)
        elif self.mode == "satellite":
            keys = set()
            window = getattr(config, "window", slice(None))
            for center, width in zip(plan.cam[window], plan.width[window]):
                c = self.adjust(center, width)
                for z, _ in self.levels(width):
                    keys.update(
                        (z, x % (1 << z), y)
                        for z, x, y in tiles(c, width, self.aspect, z)
                    )
            pending = [k for k in sorted(keys) if not self.file(k).is_file()]
            print(
                f"Satellite tiles: {len(keys)} total, {len(pending)} to fetch.",
                flush=True,
            )
            if len(pending) > config.tile_limit:
                raise ValueError(
                    "Too many uncached tiles. Lower --zoom, use --map grid or raise --tile-limit."
                )
            with ThreadPoolExecutor(3) as pool:
                for j, ok in enumerate(pool.map(self.fetch, pending), 1):
                    if j % 50 == 0:
                        print(f"Maps {j}/{len(pending)}", flush=True)
                    if not ok:
                        self.missing.add(pending[j - 1])
            if self.missing:
                print(
                    "Some tiles unavailable. Using cached parent tiles where possible."
                )

    def adjust(self, p, width):
        return p + np.array(
            [0, width * max(0, (self.aspect == 1080 / 1920) * 0.044 * self.aspect)]
        )

    def levels(self, width):
        aim = np.clip(
            math.log2(self.pixels * WORLD / width / 256) - 0.72, 0, self.maxzoom
        )
        z = int(aim)
        f = aim - z
        return [(z, 1.0)] + ([(z + 1, f * f * (3 - 2 * f))] if f > 0.001 else [])

    def file(self, key):
        return self.cache / ("%d-%d-%d.jpg" % key)

    def fetch(self, key):
        z, x, y = key
        if not hasattr(self.local, "session"):
            self.local.session = requests.Session()
        for retry in range(3):
            try:
                time.sleep(0.35)
                res = self.local.session.get(
                    URL.format(z, y, x),
                    timeout=15,
                    headers={"User-Agent": "TimelineFilm/1.0 (personal map animation)"},
                )
                if res.status_code in (403, 404):
                    return False
                if res.status_code == 429:
                    time.sleep(15)
                    continue
                if res.ok and decode(res.content) is not None:
                    target = self.file(key)
                    part = target.with_suffix(f".{id(self)}.part")
                    part.write_bytes(res.content)
                    part.replace(target)
                    return True
            except requests.RequestException:
                pass
            time.sleep(2**retry)
        return False

    @lru_cache(maxsize=450)
    def image(self, z, x, y):
        key = (z, x, y)
        file = self.file(key)
        if self.mode == "cached" and not file.is_file():
            file = Path(__file__).with_name("demo-map") / file.name
        if not file.is_file() and getattr(self, "live", False) and key not in self.missing and self.limit > 0:
            self.limit -= 1
            if not self.fetch(key):
                self.missing.add(key)
        im = decode(file.read_bytes()) if file.is_file() else None
        if im is None:
            self.missing.add(key)
            if not z:
                if getattr(self, "live", False):
                    s = sk.Surface(256, 256)
                    s.getCanvas().clear(0xFF0D2231)
                    return s.makeImageSnapshot()
                raise ValueError(
                    "Insufficient cached satellite coverage. Use --map satellite online or --map grid offline."
                )
            parent = self.image(z - 1, x // 2, y // 2)
            src = sk.Rect.MakeXYWH((x % 2) * 128, (y % 2) * 128, 128, 128)
            s = sk.Surface(256, 256)
            s.getCanvas().drawImageRect(
                parent,
                src,
                sk.Rect.MakeWH(256, 256),
                sk.SamplingOptions(sk.FilterMode.kLinear),
            )
            return s.makeImageSnapshot()
        a = cv2.cvtColor(shade(im), cv2.COLOR_BGR2BGRA)
        return sk.Image.fromarray(
            a,
            colorType=sk.ColorType.kBGRA_8888_ColorType,
            alphaType=sk.AlphaType.kOpaque_AlphaType,
        )

    def draw(self, c, p, width, w, h):
        c.clear(0xFF0D2231)
        center = self.adjust(p, width)
        if self.mode == "grid":
            v = math.log2(width / 6)
            for j in range(math.floor(v) - 1, math.floor(v) + 2):
                step = 2**j
                spacing = step * w / width
                alpha = int(38 * max(0, 1 - abs(j - v) / 1.4))
                pen = sk.Paint(
                    Color=sk.ColorSetARGB(alpha, 148, 196, 211),
                    StrokeWidth=1.6,
                    AntiAlias=True,
                )
                x0 = (w * 0.5 - center[0] * w / width) % spacing
                y0 = (h * 0.5 - center[1] * w / width) % spacing
                for x in np.arange(x0, w, spacing):
                    c.drawLine(x, 0, x, h, pen)
                for y in np.arange(y0, h, spacing):
                    c.drawLine(0, y, w, y, pen)
            return
        if self.live:
            wanted = list(dict.fromkeys(
                (z, x % (1 << z), y)
                for z, _ in self.levels(width)
                for _, x, y in tiles(center, width, self.aspect, z)
            ))
            pending = [key for key in wanted if not self.file(key).is_file() and key not in self.missing]
            if len(pending) > self.limit:
                raise ValueError("Tile limit reached")
            self.limit -= len(pending)
            for key, ok in zip(pending, self.pool.map(self.fetch, pending)):
                if not ok:
                    self.missing.add(key)
        for z, alpha in self.levels(width):
            n = 1 << z
            side = WORLD / n * w / width
            left, top = np.array([w, h]) * 0.5 - (center + WORLD / 2) * w / width
            for _, x, y in tiles(center, width, self.aspect, z):
                img = self.image(z, x % n, y)
                box = sk.Rect.MakeXYWH(
                    left + x * side, top + y * side, side + 0.04, side + 0.04
                )
                c.drawImageRect(
                    img,
                    box,
                    sk.SamplingOptions(sk.FilterMode.kLinear),
                    sk.Paint(Alphaf=alpha),
                )

        for z, x, y, overlay in self.patches:
            side = WORLD / (1 << z) * w / width
            u, v = (
                np.array([w, h]) * 0.5
                - (center + WORLD / 2) * w / width
                + np.array([x, y]) * side
            )
            if -side < u < w and -side < v < h:
                c.drawImageRect(
                    overlay,
                    sk.Rect.MakeXYWH(u, v, side + 0.04, side + 0.04),
                    sk.SamplingOptions(sk.FilterMode.kLinear),
                )
