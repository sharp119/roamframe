"""Skia overlay rendering. One active movie per process."""

from pathlib import Path
import math, calendar
import skia as sk
import cv2
import numpy as np
from datetime import timedelta, datetime
from route import ease, chapters
from background import Map
from functools import lru_cache

base = str(Path(__file__).resolve().parent / "fonts") + "/"
faces = [
    sk.Typeface.MakeFromFile(base + n + ".ttf")
    for n in [
        "dm-sans/DMSans_700Bold",
        "dm-mono/DMMono_400Regular",
        "space-grotesk/SpaceGrotesk_700Bold",
        "lora/Lora_400Regular_Italic",
    ]
]


@lru_cache(None)
def font(f, size):
    ff = sk.Font(faces[f], size)
    ff.setSubpixel(True)
    ff.setHinting(sk.FontHinting.kNone)
    ff.setEdging(sk.Font.Edging.kAntiAlias)
    return ff


def color(co, alpha=1):
    return (int(min(255, max(0, round(255 * alpha)))) << 24) | co


white = 0xFFFEF6
ink = 0x02101A
pal = [
    0xFFB236,
    0xF75F9A,
    0x39E7FC,
    0xAAFF65,
    0xFF745C,
    0xFF57BF,
    0xFFD245,
    0x00EFD6,
    0xB69AFF,
    0x5BD2FF,
    0xFF8069,
    0xD2FB56,
]


def paint(co, alpha=1, width=0):
    p = sk.Paint(Color=color(co, alpha), AntiAlias=True)
    if width:
        p.setStyle(sk.Paint.kStroke_Style)
        p.setStrokeWidth(width)
        p.setStrokeJoin(sk.Paint.kRound_Join)
        p.setStrokeCap(sk.Paint.kRound_Cap)
    return p


def text(s, x, y, size, f=0, a=1, align=0, co=white, halo=0, spacing=0):
    if a <= 0:
        return
    ft = font(f, size)
    x -= align * (ft.measureText(s) + (len(s) - 1) * spacing)
    if spacing:
        p = paint(co, a)
        for ch in s:
            c.drawString(ch, x, y, ft, p)
            x += ft.measureText(ch) + spacing
    else:
        if halo:
            c.drawString(s, x, y + 1, ft, paint(ink, a * 0.88, halo))
        c.drawString(s, x, y, ft, paint(co, a))


def line(x, y, u, v, co, a=1, sw=1):
    c.drawLine(x, y, u, v, paint(co, a, sw))


def grad(y1, y2, vals):
    p = sk.Paint(
        Shader=sk.GradientShader.MakeLinear(
            [(0, y1), (0, y2)], [color(0x010913, q) for q in vals], None
        )
    )
    c.drawRect(sk.Rect.MakeLTRB(0, min(y1, y2), W, max(y1, y2)), p)


def setup(config, route, plan, places):
    global dates, t, tx, k, path, cam, width, z, chap, W, H, F, c, arr, surface, layers, pv, months, days, chapteridx, calendarstart, history, allxy, fulltick, loc, year, title, period
    pv = config.portrait
    loc = places
    W, H = (1080, 1920) if pv else (1920, 1080)
    F = config.fps
    title = config.title.upper()
    year = config.year
    arr = np.empty((round(H * config.scale), round(W * config.scale), 4), np.uint8)
    surface = sk.Surface(
        arr, sk.ColorType.kBGRA_8888_ColorType, sk.AlphaType.kPremul_AlphaType
    )
    c = surface.getCanvas()
    c.scale(config.scale, config.scale)
    layers = Map(config, plan)
    t, tx, k, path, cam, width, z = (
        plan.t,
        plan.tx,
        plan.k,
        plan.path,
        plan.cam,
        plan.width,
        plan.z,
    )
    chap = chapters(plan, loc, F)
    chapteridx = np.array([j for j, n in chap])
    date = lambda seconds: route.base + timedelta(seconds=float(seconds))
    dates = [date(x) for x in tx]
    months = np.array([d.month - 1 for d in dates])
    days = [date(x).strftime("%d %b %Y").upper() for x in tx]
    period = (
        date(tx[0]).strftime("%d %b %Y" if dates[0].year != dates[-1].year else "%d %b") + "  –  " + date(tx[-1]).strftime("%d %b %Y")
    ).upper()
    calendarstart = [datetime(year, m, 1) for m in range(1, 13)]
    fulltick = plan.fulltick
    allxy = route.pt
    tn = route.tn
    history = []
    indices = np.r_[
        0, np.where(np.diff([date(v).month for v in tn]))[0] + 1, len(tn) - 1
    ]
    for start, stop in zip(indices[:-1], indices[1:]):
        month = date(tn[start]).month - 1
        first = start
        while first < stop:
            last = min(stop, np.searchsorted(fulltick, fulltick[first] + 0.8))
            s = allxy[first : last + 1]
            # Reduce only sub-pixel noise at overview scales.
            history.append(
                (
                    first,
                    last,
                    month,
                    *[
                        sk.Path().addPoly(
                            list(
                                map(
                                    tuple,
                                    cv2.approxPolyDP(s.astype(np.float32), eps, False)
                                    .reshape(-1, 2)
                                    .tolist(),
                                )
                            ),
                            False,
                        )
                        for eps in (0.055, 0.58, 2.2)
                    ],
                )
            )
            first = last


def routes(i, sc, center, tip, col):
    c.save()
    c.translate(*center)
    c.scale(sc, sc)
    c.translate(*(-cam[i]))
    current = t[i]
    endpt = np.searchsorted(fulltick, current, "right")
    sw = (4.1 if pv else 3.1) + z[i] * 1.75
    scaleindex = 0 if sc > 4 else 1 if sc > 1.4 else 2

    for first, last, m, *paths in history:
        if first >= endpt:
            break
        if last < endpt:
            draw = paths[scaleindex]
        else:
            raw = allxy[first:endpt]
            draw = sk.Path().addPoly(
                list(map(tuple, np.vstack([raw, path[i]]).tolist())), False
            )
        age = max(0, current - fulltick[last])
        strength = 0.48 + 0.38 * z[i] + (0.47 - 0.38 * z[i]) * math.exp(-age / 3.3)
        if m == months[i]:
            strength += 0.13 * (1 - z[i])
        c.drawPath(draw, paint(pal[m], min(strength, 1), sw / sc))
    c.restore()
    # Bright moving wake, with a fine light filament.
    n = round(F * (0.29 if pv else 0.51))
    v = (path[max(0, i - n) : i + 1] - cam[i]) * sc + center
    for a, b, op in [
        (0, 0.25, 0.32),
        (0.25, 0.5, 0.53),
        (0.5, 0.75, 0.77),
        (0.75, 1, 1),
    ]:
        seg = v[int((len(v) - 1) * a) : int((len(v) - 1) * b) + 1]
        if len(seg) < 2:
            continue
        p = sk.Path().addPoly(list(map(tuple, seg.tolist())), False)
        for thick, al in [(22, 0.09), (12, 0.23), (6.3, 0.95)]:
            c.drawPath(p, paint(col, al * op, thick))
        c.drawPath(p, paint(white, 0.78 * op, 2.15))


def orb(i, tip, col):
    x, y = tip
    r = 16.5 if pv else 13
    f = math.sin(2 * math.pi * t[i] / 1.38)
    c.drawCircle(
        x,
        y,
        r * 5,
        sk.Paint(
            Shader=sk.GradientShader.MakeRadial(
                (x, y),
                r * 5,
                [
                    color(white),
                    color(col, 0.88),
                    color(col, 0.31),
                    color(col, 0.07),
                    color(col, 0),
                ],
                [0, 0.15, 0.36, 0.66, 1.0],
            )
        ),
    )
    c.drawCircle(x, y, r * (1.83 + 0.2 * f), paint(white, 0.6 - 0.19 * f, 1.8))
    c.drawCircle(x, y, r * 1.25, paint(col))
    c.drawCircle(x, y, r, paint(0xFFFFFF))


def labels(i, sc, ctr, tip):
    used = []
    for name, p, rank in loc:
        x, y = (p - cam[i]) * sc + ctr
        if x < 0 or y < 0 or x > W or y > H:
            continue
        fs = ([35, 30, 27, 25, 23] if pv else [32, 27, 25, 23, 21])[rank]
        if pv and z[i] > 0.01:
            fs = round(fs * (1 - 0.13 * z[i]))
        tw = font(0, fs).measureText(name)
        # Keep the lettering away from the marker and the date and distance.
        yy = y - 19
        if name == "Delhi":
            yy = y - 47
        if name == "Siliguri":
            yy = y - 40
        if name in (
            "Lucknow",
            "Varanasi",
            "Patna",
            "Kanpur",
            "Prayagraj",
            "Gurugram",
            "Faridabad",
        ):
            yy = y + fs + 14
        if name == "Jammu":
            x -= tw * 0.67
        if name == "Srinagar":
            x += tw * 0.29
            yy += z[i] * 14
        if name == "Delhi":
            x -= tw * 0.23
        if name == "Siliguri" and z[i] > 0.1:
            x -= z[i] * tw * 0.24
        # If the marker covers the label, try the other side before fading it out.
        if abs(x-tip[0]) < tw/2+34 and abs(yy-fs*.34-tip[1]) < fs*.42+36:
            yy = y+fs+40 if y >= tip[1] else y-50
        a = ease((min(x - tw / 2, W - x - tw / 2) - 12) / 65) * ease(
            (min(yy - (410 if pv else 135), (H - 475 if pv else H - 246) - yy)) / 62
        )
        a *= ease(
            (sc - [0, 0.33, 1.25, 4.7, 13][rank]) / [0.4, 0.33, 0.85, 2.7, 5][rank]
        )
        if rank == 0:
            a = ease((min(x - tw / 2, W - x - tw / 2) - 5) / 42) * ease(
                (min(yy - (390 if pv else 95), (H - 425 if pv else H - 190) - yy)) / 40
            )
        if a < 0.02:
            continue
        a *= ease(
            (
                max(
                    (abs(x - tip[0]) - tw / 2) / 1.2,
                    abs(yy - fs * 0.34 - tip[1]) - fs * 0.42,
                )
                - 12
            )
            / 24
        )
        for ux, uy, uw, uh in used:
            a *= ease(
                max(abs(x - ux) - (tw + uw) / 2 - 7, abs(yy - uy) - (fs + uh) / 2 - 6)
                / 20
            )
        if a < 0.02:
            continue
        if len(used) >= 12:
            break
        used.append((x, yy, tw, fs))
        text(name, x, yy, fs, 0, a * (1 - rank * 0.068), 0.5, white, 5)


def rose(x, y, r, col):
    for j in range(16):
        ang = math.pi * j / 8
        cosa, sina = math.cos(ang), math.sin(ang)
        l = r * (1.05 if j % 4 == 0 else 0.77 if j % 2 == 0 else 0.60)
        line(
            x + r * 0.24 * cosa,
            y + r * 0.24 * sina,
            x + l * cosa,
            y + l * sina,
            col,
            1,
            3.3,
        )


def ruler(i, y, marg):
    m = months[i]
    day = dates[i]
    frac = (day.day - 1 + (day.hour + day.minute/60)/24) / calendar.monthrange(day.year, m + 1)[1]

    gap = 7
    dx = (W - 2 * marg + gap) / 12
    for q in range(12):
        x = marg + q * dx
        w = dx - gap
        f = 1 if m > q else 0 if m < q else frac
        c.drawRect(sk.Rect.MakeXYWH(x, y, w, 5), paint(white, 0.23))
        if f > 0:
            c.drawRect(sk.Rect.MakeXYWH(x, y, w * f, 5), paint(pal[q]))
        text(
            calendar.month_abbr[q + 1].upper(),
            x + w * 0.5,
            y + (38 if pv else 32),
            22 if pv else 18,
            1,
            1 if q == m else 0.66,
            0.5,
            pal[q] if q == m else white,
        )
    pos = marg + dx * m + (dx - gap) * frac
    line(pos, y - 6, pos, y + 10, white, 1, 3)


def hud(i, col):
    a = 1 - ease((z[i] - 0.56) / 0.33)
    if pv:
        grad(0, 660, [0.95, 0.78, 0.47, 0.17, 0])
        grad(H, H - 680, [0.98, 0.88, 0.62, 0.28, 0])
    else:
        grad(0, 240, [0.84, 0.55, 0.2, 0])
        grad(H, H - 342, [0.97, 0.80, 0.45, 0.14, 0])
    margin = 68 if pv else 80
    top = 200 if pv else 92
    rose(margin + 26, top - 12, 27, col)
    text(title, margin + 72, top, 33 if pv else 30, 2, 1, 0, white, 0, 5)
    text(
        str(dates[i].year),
        margin + 94 + font(2, 33 if pv else 30).measureText(title) + 5 * len(title),
        top,
        33 if pv else 30,
        2,
        1,
        0,
        col,
        0,
        3,
    )
    # North indicator.
    xx = W - margin - 24
    y = top - 10
    text("N", xx, y - 24, 19, 1, 0.93, 0.5)
    wedge = sk.Path().addPoly(
        [(xx, y - 13), (xx - 13, y + 24), (xx, y + 16), (xx + 13, y + 24)], True
    )
    c.drawPath(wedge, paint(white, 0.94))
    j = np.searchsorted(chapteridx, i, "right") - 1
    start = chapteridx[j]
    dur = round(0.21 * F)
    by = 329 if pv else H - 132
    for index, fade, shift in (
        [
            (j - 1, 1 - ease((i - start) / dur), -ease((i - start) / dur) * 19),
            (j, ease((i - start) / dur), (1 - ease((i - start) / dur)) * 19),
        ]
        if j and i - start < dur
        else [(j, 1, 0)]
    ):
        s = chap[index][1]
        size = 89 if pv else 77
        size = min(
            size,
            int((920 if pv else 990) * size / max(1, font(0, size).measureText(s))),
        )
        text(s, margin - 2, by + shift, size, 0, a * fade, 0, white, 1.6)
    text("My year in motion", margin - 2, by, 87 if pv else 74, 3, 1 - a)
    dy = 396 if pv else H - 222
    text(days[i], margin, dy, 36 if pv else 30, 1, a, 0, col, 0, 2)
    text(period, margin, dy, 34 if pv else 29, 1, 1 - a, 0, col, 0, 2)
    # A tabular odometer keeps each digit in place.
    number = f"{k[i]:,.1f}"
    cx = margin if pv else W - margin
    cy = H - 380 if pv else H - 132
    size = 116 if pv else 92
    length = sum(0.628 if ch.isdigit() else 0.268 for ch in number) * size
    x = cx if pv else cx - length - 90
    for ch in number:
        step = size * (0.628 if ch.isdigit() else 0.268)
        text(ch, x + step * 0.5, cy, size, 2, 1, 0.5)
        x += step
    text("km", x + 13, cy, 55 if pv else 47, 2, 1, 0, col)
    ruler(i, H - 306 if pv else H - 83, margin)
    if layers.mode == "grid":
        return
    if pv:
        text(
            "EOxCloudless   /   https://cloudless.eox.at by EOX IT Services GmbH",
            W * 0.5,
            H - 67,
            18,
            1,
            0.8,
            0.5,
        )
        text(
            f"Contains modified Copernicus Sentinel data {layers.vintage}   /   CC BY-NC-SA 4.0",
            W * 0.5,
            H - 40,
            18,
            1,
            0.8,
            0.5,
        )
    else:
        text(
            f"EOxCloudless   /   https://cloudless.eox.at by EOX IT Services GmbH   /   Contains modified Copernicus Sentinel data {layers.vintage}   /   CC BY-NC-SA 4.0",
            W * 0.5,
            H - 13,
            15,
            1,
            0.77,
            0.5,
        )


def render(i):
    center = np.array([W * 0.5, H * (0.5 if pv else 0.456)])
    sc = W / width[i]
    col = pal[months[i]]
    tip = (path[i] - cam[i]) * sc + center
    layers.draw(c, cam[i], width[i], W, H)
    routes(i, sc, center, tip, col)
    labels(i, sc, center, tip)
    hud(i, col)
    orb(i, tip, col)
    return arr
