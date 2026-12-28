"""Render modern Google Maps Timeline exports to H.264 without an AI service."""

import argparse
from pathlib import Path
import sys, os, tempfile, subprocess, shutil
import numpy as np
import draw
from route import read_export, prepare, plan, places, journey_places
from background import CREDIT


def arguments():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input", type=Path, help="Google Maps device export in JSON format")
    p.add_argument("--auto-places", action="store_true")
    p.add_argument("--last-year", type=int)
    p.add_argument("--preview", action="store_true", help="Read preview frame requests from stdin")
    p.add_argument("--clip-frame", type=int, help="Export five seconds from this full-plan frame")
    p.add_argument("--year", type=int, default=2026)
    p.add_argument(
        "--offset", type=int, default=330, help="UTC offset in minutes (+330 for India)"
    )
    p.add_argument("--format", choices=["vertical", "wide", "both"], default="vertical")
    p.add_argument(
        "--seconds",
        type=int,
        help="Playback duration, defaults to 90 vertical or 180 wide",
    )
    p.add_argument("--fps", type=int, choices=[12, 15, 24, 25, 30, 50, 60])
    p.add_argument(
        "--size",
        type=int,
        choices=[360, 540, 720, 1080],
        default=1080,
        help="Short side in pixels",
    )
    p.add_argument(
        "--title", default="India", help="Short heading, up to 12 Latin characters"
    )
    p.add_argument(
        "--places", type=Path, default=Path(__file__).with_name("places.csv")
    )
    p.add_argument(
        "--map",
        choices=["satellite", "cached", "grid"],
        default="grid",
        help="Grid is fully offline. Satellite requests reveal map areas to EOX. Cached reads only local tiles.",
    )
    p.add_argument("--cache", type=Path, default=Path("map-cache") / "EOX-2025")
    p.add_argument(
        "--zoom",
        type=int,
        choices=range(4, 14),
        default=11,
        help="Maximum satellite zoom",
    )
    p.add_argument("--tile-limit", default=1600, type=int)
    p.add_argument("--music", type=Path, help="Local audio file. Short tracks repeat.")
    p.add_argument("--pcm", type=Path, help="Pre-mixed stereo 48 kHz signed 16-bit PCM")
    p.add_argument("--out", type=Path, default=Path("output"))
    p.add_argument(
        "--no-filter", action="store_true", help="Disable isolated GPS spike removal"
    )
    p.add_argument(
        "--inspect",
        action="store_true",
        help="Analyse locally without rendering or requesting any maps",
    )
    p.add_argument("--overwrite", action="store_true")
    args = p.parse_args()
    if args.seconds is not None and not 5 <= args.seconds <= 1800:
        p.error("Choose 5 to 1800 seconds.")
    if not 1900 <= args.year <= 9998 or abs(args.offset) > 840:
        p.error("Invalid year or UTC offset.")
    if not 1 <= len(args.title) <= 12:
        p.error("Use 1–12 characters for the title.")
    if args.music and not args.music.is_file():
        p.error("Music file not found.")
    args.scale = args.size / 1080
    return args


def ffmpeg():
    if shutil.which("ffmpeg"):
        return shutil.which("ffmpeg")
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def encode(config, route, frames, labels):
    config.out.mkdir(parents=True, exist_ok=True)
    start, stop = frame_range(len(frames.t), config.fps, config.clip_frame)
    config.window = slice(start, stop)
    target = (
        config.out
        / f"Timeline_{config.year}_{'Vertical' if config.portrait else 'Widescreen'}{('_Music' if config.music else '')}.mp4"
    )
    if target.exists() and not config.overwrite:
        raise ValueError(f"{target} exists. Choose another --out or pass --overwrite.")
    if target.resolve() in [p.resolve() for p in [config.input, config.music] if p]:
        raise ValueError("Output must differ from input.")
    exe = ffmpeg()
    draw.setup(config, route, frames, labels)
    h, w = draw.arr.shape[:2]
    fps = config.fps
    args = [
        exe,
        "-nostdin",
        "-v",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgra",
        "-s",
        f"{w}x{h}",
        "-r",
        str(fps),
        "-i",
        "pipe:0",
    ]
    if config.pcm:
        args += ["-f","s16le","-ar","48000","-ac","2","-i",str(config.pcm.resolve()),
                 "-map","0:v:0","-map","1:a:0","-c:a","aac","-b:a","224k"]
    elif config.music:
        fade = min(config.seconds * 0.15, 2.0)
        args += [
            "-stream_loop",
            "-1",
            "-i",
            str(config.music.resolve()),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-af",
            f"afade=t=in:d=0.07,afade=t=out:st={config.seconds-fade}:d={fade}",
            "-c:a",
            "aac",
            "-ar",
            "48000",
            "-b:a",
            "224k",
        ]
    else:
        args += ["-an"]
    args += [
        "-map_metadata",
        "-1",
        "-metadata",
        "title=" + config.title + " " + str(config.year),
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libx264",
        "-crf",
        "19",
        "-preset",
        "veryfast",
        "-maxrate",
        "14M",
        "-bufsize",
        "22M",
        "-movflags",
        "+faststart",
        "-t",
        str((stop - start) / fps),
    ]
    if config.map != "grid":
        args += [
            "-metadata",
            "comment=" + CREDIT.replace("data 2025", "data " + draw.layers.vintage),
        ]
    print(f"Rendering {w} × {h} at {fps} fps", flush=True)
    with tempfile.TemporaryDirectory(dir=config.out) as tmp:
        work = Path(tmp) / "render.mp4"
        proc = subprocess.Popen(args + [str(work)], stdin=subprocess.PIPE)
        try:
            n = stop-start
            for j, i in enumerate(range(start, stop)):
                pixels = draw.render(i)
                x, y = np.rint(
                    (
                        (frames.path[i] - frames.cam[i]) * draw.W / frames.width[i]
                        + [draw.W * 0.5, draw.H * (0.5 if config.portrait else 0.456)]
                    )
                    * config.scale
                ).astype(int)
                if not (0 < x < w and 0 < y < h and np.min(pixels[y, x, :3]) > 245):
                    raise RuntimeError(f"Marker check failed at frame {i}")
                proc.stdin.write(pixels)
                if (j + 1) % max(1, n // 10) == 0:
                    print(f"{100*(j+1)/n:.0f}%", flush=True)
            proc.stdin.close()
            if proc.wait() != 0:
                raise RuntimeError("FFmpeg could not finish the video.")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
        if draw.layers.missing:
            print("Some satellite tiles used lower-resolution coverage.")
        os.replace(work, target)
    print("Saved", target.resolve())


def frame_range(total, fps, clip_frame):
    if clip_frame is None:
        return 0, total
    length = min(5 * fps, total)
    start = max(0, min(clip_frame, total - length))
    return start, start + length


def preview(config, route, frames, labels):
    """Keep one plan in memory. Only the transport size changes during playback."""
    import base64
    import cv2

    draw.setup(config, route, frames, labels)
    for line in sys.stdin:
        index, size = map(int, line.split())
        i = max(0, min(index, len(frames.t)-1))
        try:
            pixels = draw.render(i)
            if size < 1080:
                dims = (size, round(size*16/9)) if config.portrait else (round(size*16/9), size)
                pixels = cv2.resize(pixels, dims, interpolation=cv2.INTER_AREA)
            ok, jpg = cv2.imencode(".jpg", pixels, [cv2.IMWRITE_JPEG_QUALITY, 96 if size == 1080 else 83])
            if not ok:
                raise ValueError()
            print("frame " + base64.b64encode(jpg).decode("ascii"), flush=True)
        except (OSError, ValueError):
            print("unavailable", flush=True)


def main():
    config = arguments()
    data = read_export(config.input, config.year, config.offset, config.last_year)
    route = prepare(data, not config.no_filter)
    print(
        f"{config.year}: {data.days} recorded days, {data.count:,} raw path points, {len(data.legs):,} activities."
    )
    print(
        f"{route.km[-1]:,.1f} km",
        (
            "(estimated from GPS points)"
            if route.estimated
            else "(Timeline activity distances)"
        ),
    )
    print(
        f"{len(route.removed)} isolated outliers removed, {data.skipped} invalid entries skipped."
    )
    if config.inspect and len(route.removed):
        from datetime import timedelta

        for t in route.removed[:20]:
            print("Filtered", (route.base + timedelta(seconds=float(t))).isoformat())
    if config.inspect:
        return
    labels = journey_places(route, Path(__file__).parent) if config.auto_places else places(config.places)
    for portrait in (
        [True, False] if config.format == "both" else [config.format == "vertical"]
    ):
        cfg = argparse.Namespace(**vars(config))
        cfg.portrait = portrait
        cfg.seconds = cfg.seconds or (90 if portrait else 180)
        cfg.fps = cfg.fps or (60 if portrait else 30)
        frames = plan(route, portrait, cfg.seconds, cfg.fps)
        if np.min(np.diff(frames.k)) < 0:
            raise ValueError("Distance is not monotone.")
        if cfg.preview:
            return preview(cfg, route, frames, labels)
        encode(cfg, route, frames, labels)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError) as exc:
        sys.exit(str(exc))
