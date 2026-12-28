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

    def test_distant_stops_have_offline_names(self):
        from route import journey_places, project
        from types import SimpleNamespace
        home = np.repeat([project(28.6139, 77.2090)], 5000, axis=0)
        brief_trips = np.array([project(37.2707, -79.9414), project(46.87, -113.99)])
        track = SimpleNamespace(pt=np.vstack((home, brief_trips)))
        selected = journey_places(track, HERE)
        names = {row[0] for row in selected}
        ranks = {row[0]: row[2] for row in selected}
        self.assertTrue({"Roanoke", "Missoula"} <= names)
        self.assertLessEqual(ranks["Roanoke"], 1)
        self.assertLessEqual(ranks["Missoula"], 1)

    def test_demo_frame_renders_with_auto_places(self):
        import argparse
        import draw
        from route import journey_places
        trip = prepare(read_export(HERE.parent / 'public/demo.json', 2026, 60))
        frames = plan(trip, False, 30, 30)
        places = journey_places(trip, HERE)
        cfg = argparse.Namespace(
            portrait=False, fps=30, title='Alps', year=2026, scale=1.0,
            map='cached', cache=HERE / 'demo-map', zoom=9, tile_limit=100, preview=True
        )
        draw.setup(cfg, trip, frames, places)
        pixels = draw.render(320)
        self.assertEqual(pixels.shape, (1080, 1920, 4))

    def test_clip_uses_full_plan_indices(self):
        from timeline import frame_range
        self.assertEqual(frame_range(5400, 30, 765), (765, 915))
        self.assertEqual(frame_range(5400, 60, 5350), (5100, 5400))
        self.assertEqual(frame_range(5400, 60, None), (0, 5400))
