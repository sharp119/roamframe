# Roamframe (`browser-engine` · 100% Client-Side Edition)

Turn your Google Maps Timeline export (`.json` or `.zip`) into a cinematic 1080p travel film — **rendered 100% inside the user's browser with zero server compute, zero uploads and instant static hosting on Vercel**.

This branch ports the entire Python **TimelineFilm** engine (Web Mercator camera physics, GPS bounce-spike cleaning, curved flight arcs, 65,353-place offline GeoNames regional gazetteer, EOX Sentinel-2 unsharp mask + cinema LUT grading, Skia-equivalent HUD/odometer, and H.264 + AAC fast-start MP4 encoding) directly into modern browser APIs.

## Quick start

Requires **Node.js 24.2+** (no Python or FFmpeg installation needed to run or deploy the web app!).

```sh
# Build obfuscated static production bundle into dist/
npm run build

# Or run the local preview server at http://127.0.0.1:4173
npm start
```

## Deploy to Vercel (Zero Backend · Private Source)

1. Keep your GitHub repository **Private** so your full readable source files, architecture notes and reference Python scripts are never publicly exposed.
2. Import the repository in **Vercel** — [vercel.json](vercel.json) automatically runs `npm run build` and deploys **only `dist/`**:
   - Comment-stripped, symbol-mangled bundles (`a.<hash>.js` ~84 KiB raw / ~26 KiB gzipped, `w.<hash>.js` ~10 KiB raw) with **zero source maps (`.map`)**.
   - Binary Structure-of-Arrays offline gazetteer (`assets/places.pack`, `720.5 KiB` for 65,353 places) and indexed Alps demo tile archive (`assets/demo-tiles.pack`, `2.81 MiB`, loaded only when **Try demo** is clicked).
   - Strict `Content-Security-Policy` and immutable asset caching headers.

## What runs in the user's browser

- **Direct `.json` & `.zip` import ([public/worker.js](public/worker.js), [public/zip.js](public/zip.js))**: Parses Android/iOS device `semanticSegments`, `rawSignals`, `Records.json`, legacy monthly Takeout files and deflated `.zip` archives inside an isolated Web Worker.
- **1:1 `TimelineFilm` camera & 65k-place matcher ([public/engine-plan.js](public/engine-plan.js))**: Exact Web Mercator projection, GPS bounce-spike filtering, 101-point flight arcs, `6×` Gaussian path smoothing, `O(N)` monotonic-deque maximum zoom filter, 3-level Ramer-Douglas-Peucker trail LODs, and 45 km regional place anchoring.
- **Cinema-graded satellite mosaic ([public/engine-tiles.js](public/engine-tiles.js))**: Direct CORS tile fetching from EOX Sentinel-2 cloudless (`tiles.maps.eox.at`), persistent browser `CacheStorage` with one-click cache clearing, and separable Gaussian unsharp masking + warm-teal cinema LUT grading.
- **Instant 60fps 1080p Canvas HUD ([public/engine-draw.js](public/engine-draw.js))**: Multi-month decaying trails, 4-stage glowing wake + white filament, pulsing radial orb, neighbor-aware & marker-dodging city labels, compass rose, north wedge, sliding chapter titles, 12-month ruler and tabular kilometre odometer.
- **Hardware WebCodecs MP4 export ([public/engine-mp4.js](public/engine-mp4.js))**: Frame-accurate offline H.264 (`avc1`) + 48 kHz stereo AAC (`mp4a`) encoding with B-frame `ctts` support and a zero-dependency fast-start (`moov`-first) ISO-BMFF `.mp4` muxer for both **5-second HD preview clips** and **full 5,400-frame films**.

## Running tests

```sh
npm test
```

Runs 27 automated Node tests including Python-vs-JS numerical camera parity, 65k-city binary unpacking, `ffprobe` validation of muxed H.264 + AAC `.mp4` containers, in-memory `.zip` extraction and VM execution of the mangled `dist/` production bundle.

## Licence & credits

Code uses the [MIT License](LICENSE) (or proprietary terms if kept private by the copyright holder prior to redistribution; third-party font and map notices in [LICENSES.md](LICENSES.md) must always remain preserved in `dist/` and UI credits):
- Satellite imagery: [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH (modified Copernicus Sentinel data 2025) under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) (non-commercial).
- Place data: [GeoNames](https://www.geonames.org/) (`cities5000`) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Fonts: DM Sans, DM Mono, Space Grotesk and Lora under SIL Open Font License 1.1.
