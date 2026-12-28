"""Small offline tests using synthetic samples only."""

import json
import unittest
import tempfile
from pathlib import Path
import numpy as np
from route import read_export, prepare, plan


class Tests(unittest.TestCase):
    def sample(self, flight=False):
        def instant(day, time):
            return f"2025-01-{day:02d}T{time}:00+05:30"

        samples = [
            ("2024-12-31T22:00:00+05:30", "10°, 10°"),
            (instant(1, "10:00"), "28°, 77°"),
            (instant(1, "10:10"), "12°, 77°"),
            (instant(1, "10:20"), "28.001°, 77°"),
            (instant(1, "10:20"), "28.001°, 77°"),
            (instant(2, "14:00"), "27°, 78°"),
        ]
        rows = [{"timelinePath": [{"time": t, "point": p} for t, p in samples]}]
        if flight:
            rows.append(
                {
                    "startTime": instant(1, "10:00"),
                    "endTime": instant(2, "14:00"),
                    "activity": {
                        "distanceMeters": 450000,
                        "topCandidate": {"type": "FLYING"},
                    },
                }
            )
        with tempfile.TemporaryDirectory() as d:
            source = Path(d) / "sample.json"
            source.write_text(json.dumps({"semanticSegments": rows}), encoding="utf8")
            return read_export(source, 2025, 330)

    def test_spike(self):
        data = self.sample()
        self.assertEqual((data.count, data.days, len(data.times)), (5, 2, 4))
        route = prepare(data)
        self.assertEqual(len(route.removed), 1)
        self.assertTrue(route.estimated)
        self.assertGreater(prepare(data, False).km[-1], route.km[-1] * 10)

    def test_flight(self):
        route = prepare(self.sample(True))
        self.assertFalse(route.estimated)
        self.assertEqual(len(route.removed), 0)
        self.assertAlmostEqual(route.km[-1], 450)
        self.assertGreater(len(route.pt), 4)

    def test_camera_and_counter(self):
        for portrait in (True, False):
            r = prepare(self.sample())
            f = plan(r, portrait, 15, 24)
            self.assertEqual(len(f.t), 360)
            self.assertTrue(np.all(np.diff(f.k) >= 0))
            self.assertAlmostEqual(f.k[-1], r.km[-1])
            self.assertTrue(np.all(f.width > 0))
            delta = np.abs(f.path - f.cam) / f.width[:, None]
            self.assertTrue(np.all(delta[:, 0] < 0.44))
            self.assertTrue(np.all(delta[:, 1] < (0.60 if portrait else 0.241)))
            np.testing.assert_allclose(f.path[-1], r.pt[-1])
            self.assertEqual(f.z[-1], 1)


if __name__ == "__main__":
    unittest.main()
