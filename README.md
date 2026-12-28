# Roamframe

Turn your Google Maps Timeline export into a cinematic animated travel film — locally on your machine, with no account or cloud upload.

Roamframe pairs a clean local web editor with **TimelineFilm** (Python, Skia and FFmpeg) as its single unified rendering engine so live frame previews, 5-second HD test clips and full 1080p MP4 exports share the exact same camera motion, satellite mosaic, 64,822-city offline GeoNames gazetteer, monthly progress strip and tabular odometer.

## Quick start (macOS / Linux)

Requires **Node.js 24.2+**, **Python 3.12+** and **FFmpeg** (with `libx264`; falls back to `imageio-ffmpeg` if installed).

```sh
python3.12 -m venv .local/venv
.local/venv/bin/python -m pip install -r TimelineFilm/requirements.txt
npm start
```

Open `http://127.0.0.1:4173` and click **Try demo** (fictional year through the Alps with bundled offline satellite tiles) or **Import Timeline** to load your phone export.

## Key features

- **Unified `TimelineFilm` engine**:
  - **Wide (`16:9`)**: `1920 × 1080` at `30 fps` (default `3 minutes` / `5,400` frames).
  - **Vertical (`9:16`)**: `1080 × 1920` at `60 fps` (default `90 seconds` / `5,400` frames).
  - **Live frame preview**: Scrub at `360p`, play at `720p`, and pause on any moment to inspect an exact `1080p` Full HD frame from the same Python motion plan.
  - **5-second HD excerpt**: Render a `5s` Full HD MP4 with your audio mix from the current scrubber position at the full film's exact pacing before committing to a full render.
- **Global offline place labels**: Matches routes locally against **64,822 GeoNames cities** (`cities5000`) plus curated world anchors using spatial region bucketing — so brief trips to distant towns always get named without sending coordinates to an external geocoding API, and labels automatically dodge neighboring cities and the moving marker.
- **Local soundtrack mixing**: Load local MP3/WAV/M4A files in the browser, search tracks, set start offset, volume and fade-in/out, and mix directly to raw PCM for FFmpeg AAC encoding.
- **Privacy by design**:
  - Raw Timeline files are parsed in a browser Web Worker; only selected timestamps, coordinates and activity distances are sent to the loopback renderer (`127.0.0.1`).
  - Optional **1 km endpoint privacy trim** hides points (including repeat visits) near the start and end of the selected date range.
  - Temporary render directories under `.local/` are deleted automatically when a preview closes or an export finishes.
  - Strict [.gitignore](.gitignore) rules keep personal `.json` exports, `.mp4` videos, audio and `.local/` caches out of Git.

## How to export & use your Timeline

1. Click **How do I get my Timeline?** on the landing page for step-by-step vertical directions:
   - **Android**: `Settings` → search **Location** → `Location services` → `Timeline` → `Export Timeline data`.
   - **iPhone / iPad**: `Google Maps` → profile picture → `Settings` → `Personal content` → `Export Timeline data`.
2. Drop the `.json` file onto the page or click **Import Timeline** (supports device `semanticSegments`, relative offsets, `rawSignals`, `Records.json` and legacy monthly Takeout JSON).
3. Pick a year, specific month, custom date range or all history, choose **16:9 Wide** or **9:16 Vertical**, set duration and title, optionally add local music or endpoint trimming, preview a 5-second HD clip, and click **Export film**.

## Compute & deployment model

In this version, **rendering compute runs where Python, Skia and FFmpeg run**:
- **Local use (current)**: Your own computer performs all rendering for `$0` in cloud fees while keeping GPS history local.
- **Public distribution options**: See [DEPLOYMENT.md](DEPLOYMENT.md) and [COSTS.md](COSTS.md) for a breakdown of desktop packaging (user-side compute), container hosting (server-side compute) and a future WebCodecs port (browser-side compute).

## Testing & contributing

Run both test suites before opening a pull request:

```sh
npm test
.local/venv/bin/python -m unittest discover -s TimelineFilm
```

Contributions, bug reports and feature ideas are welcome!
- Check current phases in [ROADMAP.md](ROADMAP.md) and future proposals in [IDEAS.md](IDEAS.md).
- Read [CONTRIBUTING.md](CONTRIBUTING.md), [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY.md](SECURITY.md).
- **Never** attach real Timeline exports, personal routes, private videos or email records to issues or pull requests — always reproduce with **Try demo** or synthetic coordinates.

## Licence & credits

Code is released under the [MIT License](LICENSE). Map imagery and fonts carry separate terms — see [LICENSES.md](LICENSES.md):
- Satellite imagery and the Alps demo mosaic use [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2025) under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) (personal, non-commercial use).
- Offline city names and coordinates derive from [GeoNames](https://www.geonames.org/) (`cities5000`) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Bundled fonts (DM Sans, DM Mono, Space Grotesk, Lora) use the SIL Open Font License 1.1.
