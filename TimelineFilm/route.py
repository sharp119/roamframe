"""Local parser, GPS cleaning, distance accounting and motion planning."""

import csv
import json
import math
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
import numpy as np
from scipy.ndimage import gaussian_filter1d as gauss, maximum_filter1d
from scipy.interpolate import interp1d

R = 6378.137
WORLD = 2 * math.pi * R


def project(lat, lon):
    return np.array(
        [R * math.radians(lon), -R * math.asinh(math.tan(math.radians(lat)))]
    )


def ease(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def dist(p):
    return np.linalg.norm(np.diff(p, axis=0), axis=1)


def ground(p):
    return dist(p) / np.cosh((p[:-1, 1] + p[1:, 1]) / (2 * R))


def location(string):
    lat, lon = map(float, re.findall(r"[-+]?\d+(?:\.\d+)?", string))
    if not (-85.05 <= lat <= 85.05 and -180 <= lon <= 180):
        raise ValueError("Outside Mercator limits")
    return project(lat, lon)


def read_export(file, year, offset, last_year=None):
    zone = timezone(timedelta(minutes=offset))
    base = datetime(year, 1, 1, tzinfo=zone)
    limit = (datetime((last_year or year) + 1, 1, 1, tzinfo=zone) - base).total_seconds()

    def sec(value):
        d = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return ((d if d.tzinfo else d.replace(tzinfo=zone)) - base).total_seconds()

    with open(file, encoding="utf-8-sig") as h:
        data = json.load(h)
    if not isinstance(data, dict) or "semanticSegments" not in data:
        raise ValueError(
            "Use the Google Maps device Timeline export containing semanticSegments."
        )
    points = {}
    legs = []
    count = skipped = 0
    for entry in data["semanticSegments"]:
        for sample in entry.get("timelinePath", []):
            try:
                time = sec(sample["time"])
                if 0 <= time < limit:
                    points.setdefault(time, location(sample["point"]))
                    count += 1
            except (ValueError, KeyError, TypeError, AttributeError):
                skipped += 1
        if "activity" not in entry:
            continue
        act = entry["activity"]
        try:
            start, end = sec(entry["startTime"]), sec(entry["endTime"])
            km = float(act.get("distanceMeters", 0)) / 1000
            if (
                start >= limit
                or end <= 0
                or end <= start
                or not math.isfinite(km)
                or km < 0
            ):
                continue
            left, right = max(0, start), min(limit - 0.001, end)
            if right > left:
                legs.append(
                    (
                        left,
                        right,
                        km * (right - left) / (end - start),
                        act.get("topCandidate", {}).get("type", ""),
                    )
                )
        except (KeyError, ValueError, TypeError, AttributeError):
            skipped += 1
    if len(points) < 2:
        raise ValueError(
            f"No usable timelinePath for {year}. Check the year and export format."
        )
    times = np.array(sorted(points))
    path = np.array([points[t] for t in times])
    path[:, 0] = np.unwrap(path[:, 0], period=WORLD)
    return SimpleNamespace(
        base=base,
        times=times,
        path=path,
        legs=sorted(legs),
        count=count,
        skipped=skipped,
        days=len(set(times.copy() // 86400)),
    )


def clean(times, path, legs):
    """Reject isolated implausible returns. Never discard the ends of the journey."""
    keep = np.ones(len(times), bool)
    for _ in range(3):
        ii = np.flatnonzero(keep)
        p = path[ii]
        t = times[ii]
        d = ground(p)
        speed = d * 3600 / np.diff(t)
        direct = np.linalg.norm(p[2:] - p[:-2], axis=1) / np.cosh(p[1:-1, 1] / R)
        # A high speed in just one direction is enough for a huge detour returning nearby.
        extreme = (np.maximum(speed[1:], speed[:-1]) > 1200) & (
            np.minimum(d[1:], d[:-1]) > 100
        )
        bounce = (np.minimum(speed[1:], speed[:-1]) > 160) & (
            np.minimum(d[1:], d[:-1]) > 1.3
        )
        suspect = (direct < 0.35 * (d[1:] + d[:-1])) & (extreme | bounce)
        for start, end, _, kind in legs:
            if kind == "FLYING":
                suspect &= ~((t[1:-1] >= start) & (t[1:-1] <= end))
        if not suspect.any():
            break
        # Remove the most pronounced candidate in each neighboring pair first.
        score = np.where(suspect, d[1:] + d[:-1] - direct, 0.0)
        choose = (
            suspect & (score > np.r_[0, score[:-1]]) & (score >= np.r_[score[1:], 0])
        )
        keep[ii[1:-1][choose]] = False
    return keep


def prepare(data, filter_gps=True):
    keep = (
        clean(data.times, data.path, data.legs)
        if filter_gps
        else np.ones(len(data.times), bool)
    )
    ti, xy = data.times[keep], data.path[keep]
    bounds = [v for row in data.legs for v in row[:2]]
    tn = np.unique(np.r_[ti, bounds])
    pt = interp1d(ti, xy, axis=0, bounds_error=False, fill_value=(xy[0], xy[-1]))(tn)
    d = ground(pt)
    increments = np.zeros_like(d)
    flying = np.zeros(len(d), bool)
    rail = flying.copy()
    for left, right, km, kind in data.legs:
        a, b = np.searchsorted(tn, [left, right])
        weight = d[a:b]
        if weight.sum() < 0.01:
            weight = np.diff(tn[a : b + 1])
        increments[a:b] += km * weight / weight.sum()
        if kind == "FLYING":
            flying[a:b] = True
        if kind == "IN_TRAIN":
            rail[a:b] = True
    estimated = increments.sum() == 0
    if estimated:
        increments = d.copy()
    distance = np.r_[0, increments.cumsum()]
    # Allocate extra screen time to local journeys and compress long-distance legs.
    speeds = np.where(
        flying, 195.0, np.where(rail, 150.0, np.where(d > 22, 98.0, 49.0))
    )
    timing = d * np.clip(d / 0.135, 0.08, 1) / speeds + 1.0e-6
    timing += np.diff(tn) / 86400 * max(0.005, timing.sum() / 3800)
    # Only tagged long flight gaps receive a curved illustrative connection.
    for idx in np.flatnonzero(flying & (d > 80))[::-1]:
        frac = np.linspace(0.0, 1.0, 101)[1:-1]
        v = pt[idx + 1] - pt[idx]
        normal = np.array([v[1], -v[0]]) * (1 if v[0] >= 0 else -1)
        arc = pt[idx] + frac[:, None] * v + (0.28 * frac * (1 - frac))[:, None] * normal
        pt = np.insert(pt, idx + 1, arc, axis=0)

        def split(a):
            return np.insert(a, idx + 1, a[idx] + frac * (a[idx + 1] - a[idx]))

        tn = split(tn)
        distance = split(distance)
        weights = np.diff(np.arccos(1 - 2 * np.linspace(0, 1, 101))) / np.pi
        timing = np.r_[timing[:idx], weights * timing[idx], timing[idx + 1 :]]
    return SimpleNamespace(
        base=data.base,
        tn=tn,
        pt=pt,
        km=distance,
        weights=timing,
        removed=data.times[~keep],
        estimated=estimated,
    )


def plan(route, portrait, duration, fps):
    pt, tn = route.pt, route.tn
    tail = min(duration * 0.18, 6 if portrait else 8)
    lead = min(0.35, duration * 0.025)
    end = duration - tail
    t = np.arange(duration * fps) / fps
    # Give every recorded day a frame when the duration permits.
    day = np.floor(tn[:-1] / 86400).astype(int)
    counts = np.bincount(day)
    reserve = min(1.1 / fps, (end - lead) * 0.4 / len(np.unique(day)))
    daily = reserve / counts[day]
    dt = daily + (end - lead - daily.sum()) * route.weights / route.weights.sum()
    fulltick = lead + np.r_[0, dt.cumsum()]
    tx = np.interp(t, fulltick, tn)
    k = np.interp(t, fulltick, route.km)
    ht = np.linspace(0, t[-1], (len(t) - 1) * 6 + 1)
    track = interp1d(
        fulltick, pt, axis=0, bounds_error=False, fill_value=(pt[0], pt[-1])
    )(ht)
    path = gauss(
        track, 6 * fps * (0.02 if portrait else 0.031), axis=0, mode="nearest"
    )[::6]
    sig = fps * (0.48 if portrait else 0.70)
    cam = gauss(path, sig, axis=0, mode="nearest")
    delta = abs(path - cam)
    guard = np.maximum(delta[:, 0] / 0.31, delta[:, 1] / (0.43 if portrait else 0.22))
    vel = np.r_[0, dist(path)] * fps
    cv = np.r_[0, dist(cam)] * fps
    span = np.ptp(pt, axis=0)
    whole = max(span[0] / 0.78, span[1] / (0.82 if portrait else 0.345), 14.0)
    lo = min(35 if portrait else 49, whole * 0.6)
    aim = np.maximum.reduce(
        [
            guard,
            gauss(vel, sig * 0.45) * (0.85 if portrait else 1.64),
            cv * (1.25 if portrait else 2.05),
            np.full(len(t), lo),
        ]
    )
    aim = maximum_filter1d(aim, max(1, round(2.5 * sig)))
    width = np.exp(gauss(np.log(aim), sig, mode="nearest"))
    width = np.maximum(width, guard * 1.04)
    width = np.minimum(width, whole * 1.25)
    width = np.maximum(width, guard)
    z = ease((t - end) / (tail * 0.68))
    center = (pt.max(0) + pt.min(0)) * 0.5
    final = max(whole, width[np.searchsorted(t, end)] * 1.1)
    target = width * (final / width) ** z
    cam = cam + (center - cam) * (z * target / final)[:, None]
    # Keep tip in view even with extremely compressed playback.
    off = np.abs(path - cam)
    target = np.maximum.reduce(
        [target, off[:, 0] / 0.425, off[:, 1] / (0.53 if portrait else 0.224)]
    )
    return SimpleNamespace(
        t=t, tx=tx, k=k, path=path, cam=cam, width=target, z=z, fulltick=fulltick
    )


def places(file):
    with open(file, encoding="utf-8-sig") as h:
        out = [
            (
                row["name"],
                project(float(row["latitude"]), float(row["longitude"])),
                int(row["rank"]),
            )
            for row in csv.DictReader(h)
        ]
    if any(not 0 <= rank <= 4 for _, _, rank in out):
        raise ValueError("Place rank must be 0–4.")
    return sorted(out, key=lambda p: p[2])


def chapters(plan, loc, fps):
    """Choose nearby area captions. Merge brief stops into the surrounding journey."""
    if not loc:
        return [(0, "On the move")]
    points = np.array([row[1] for row in loc])
    names = [row[0] for row in loc]
    raw = []
    for p in plan.path:
        d = np.linalg.norm(points - p, axis=1) / np.cosh(p[1] / R)
        index = np.argmin(d)
        name = names[index] if d[index] < 28 else "On the move"
        raw.append(name)
    runs = []
    i = 0
    while i < len(raw):
        j = i + 1
        while j < len(raw) and raw[j] == raw[i]:
            j += 1
        if j - i >= 0.60 * fps:
            runs.append((i, j, raw[i]))
        i = j
    if not runs:
        return [(0, "On the move")]
    out = []

    def add(i, n):
        if not out or out[-1][1] != n:
            out.append((i, n))

    prev = 0
    for i, j, name in runs:
        if i - prev >= 0.8 * fps:
            add(prev, "On the move")
        add(i if out else 0, name)
        prev = j
    for j in range(1, len(out) - 1):
        frame, name = out[j]
        a, b = out[j - 1][1], out[j + 1][1]
        if name == "On the move" and a != b:
            out[j] = (frame, f"{a} to {b}")
    return out


def journey_places(route, directory):
    """Select places across every visited region without letting dense home clusters crowd out brief distant trips."""
    from scipy.spatial import cKDTree

    directory = Path(directory)
    known = places(directory / "world.csv")
    cities = known + places(directory / "cities.csv")
    xy = np.array([p for _, p, _ in cities])
    xy[:, 0] %= WORLD
    xy[:, 1] += WORLD
    # Periodic east/west distance also covers a path crossing the international date line.
    tree = cKDTree(xy, boxsize=[WORLD, 0])
    # Collapse repeated stationary fixes into 2 km cells so sparse distant stops are never skipped or drowned out.
    cells = np.round(route.pt / 2.0).astype(np.int64)
    _, first_idx, counts = np.unique(cells, axis=0, return_index=True, return_counts=True)
    order = np.argsort(first_idx)
    points = route.pt[first_idx[order]]
    weights = 1.0 + np.log2(counts[order])
    if len(points) > 15000:
        step = math.ceil(len(points) / 15000)
        points, weights = points[::step], weights[::step]
    query = points + [0, WORLD]
    query[:, 0] %= WORLD
    distances, ids = tree.query(query, k=8)
    distances /= np.cosh(points[:, 1:2] / R)
    scores = {}
    region_best = {}
    regions = np.floor(points / 45.0).astype(np.int64)
    for row, (indices, ranges, w) in enumerate(zip(ids, distances, weights)):
        reg = (int(regions[row, 0]), int(regions[row, 1]))
        for j, (idx, distance) in enumerate(zip(indices, ranges)):
            if distance > 35:
                continue
            rank = cities[idx][2]
            shift = round((points[row, 0] - cities[idx][1][0]) / WORLD)
            key = (idx, shift)
            prominence = 1.0 + 0.28 * (4 - rank)
            gain = w * prominence * (4.0 if j == 0 else 1.2) / (1.5 + distance)
            scores[key] = scores.get(key, 0.0) + gain
            if distance < 30:
                closeness = prominence / (1.0 + distance)
                prev = region_best.get(reg)
                if prev is None or closeness > prev[0]:
                    region_best[reg] = (closeness, key)
    # Guarantee every visited 45 km region gets at least one anchor label regardless of dwell duration.
    for _, key in region_best.values():
        scores[key] = scores.get(key, 0.0) + 250.0
    result, deferred, anchors = [], [], []
    for idx, shift in sorted(scores, key=scores.get, reverse=True):
        name, point, rank = cities[idx]
        point = point + [shift * WORLD, 0]
        if any(name.lower() == n.lower() and np.linalg.norm(point - p) < 25 for n, p, _ in result + deferred):
            continue
        nearby = sum(1 for _, p, _ in result if np.linalg.norm(point - p) < 22)
        if nearby >= 2:
            deferred.append((name, point, min(rank, 2)))
            continue
        far_anchor = all(np.linalg.norm(point - p) >= 120 for p in anchors)
        eff_rank = min(rank, 1 if far_anchor else 2)
        if eff_rank <= 1:
            anchors.append(point)
        result.append((name, point, eff_rank))
        if len(result) >= 95:
            break
    for item in deferred:
        if len(result) >= 95:
            break
        result.append(item)
    # Keep large surrounding cities for visual context, independently of the nearest stops.
    seen = {name.lower() for name, _, _ in result}
    lo, hi = route.pt.min(axis=0) - 220, route.pt.max(axis=0) + 220
    for name, point, rank in known:
        if name.lower() not in seen and rank < 3 and np.all(point >= lo) and np.all(point <= hi):
            result.append((name, point, rank))
            seen.add(name.lower())
            if len(result) >= 125:
                break
    return result
