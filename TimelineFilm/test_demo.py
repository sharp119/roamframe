"""Exercise both original formats using only the fictional Alps trip."""
from pathlib import Path
import unittest
import numpy as np
from route import read_export, prepare, plan
from background import Map, tiles, decode

HERE = Path(__file__).resolve().parent


class Demo(unittest.TestCase):
    def test_all_presets_have_offline_coverage(self):
        trip = prepare(read_export(HERE.parent / 'public/demo.json', 2026, 60))
        keys = set()
        for portrait in (False, True):
            atlas = Map.__new__(Map)
            atlas.maxzoom = 9
            atlas.aspect = 1920 / 1080 if portrait else 1080 / 1920
            atlas.pixels = 1080 if portrait else 1920
            for length in (5, 15, 30, 60, 90, 180):
                frames = plan(trip, portrait, length, 60 if portrait else 30)
                if length == (90 if portrait else 180):
                    self.assertEqual(len(frames.t), 5400)
                    self.assertTrue(np.all(np.diff(frames.k) >= 0))
                for center, width in zip(frames.cam, frames.width):
                    for z, _ in atlas.levels(width):
                        keys.update(tiles(atlas.adjust(center, width), width, atlas.aspect, z))
        for z, x, y in keys:
            file = HERE / 'demo-map' / f'{z}-{x}-{y}.jpg'
            self.assertIsNotNone(decode(file.read_bytes()), file.name)
