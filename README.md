<div align="center">
  <img src="docs/logo.svg" width="84" height="84" alt="Roamframe compass mark">
  <h1>Roamframe</h1>
  <p><strong>Turn your Google Maps Timeline into a cinematic 1080p travel film — 100% in your browser.</strong></p>
  <p>
    <a href="#quick-start"><img src="https://img.shields.io/badge/compute-100%25_on--device-0b252e?style=flat-square&labelColor=061318&color=8ff3db" alt="100% on-device compute"></a>
    <a href="#export-formats"><img src="https://img.shields.io/badge/video-1080p_H.264_%2B_AAC_MP4-0b252e?style=flat-square&labelColor=061318&color=5bd2ff" alt="1080p H.264 + AAC MP4"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0b252e?style=flat-square&labelColor=061318&color=ffd245" alt="MIT License"></a>
  </p>
</div>

<br>

<div align="center">
  <img src="docs/demo.gif" width="760" alt="Animated preview of a fictional year of travel through the Alps rendered by Roamframe">
  <p><sub><em>Synthetic demo route across the Alps (fictional coordinates · EOxCloudless Sentinel-2 mosaic)</em></sub></p>
</div>

---

## Overview

**Roamframe** transforms a Google Maps Timeline export (`.json` or `.zip`) into an animated satellite travel film — complete with smooth camera framing, glowing month-coloured trails, offline city labels, chapter transitions, a 12-month progress ruler and a rolling kilometre odometer.

Your browser processes the Timeline file, music and video locally. With your consent, it requests satellite tiles from EOX, which can see your IP address and approximate travel areas. The demo uses bundled tiles.

<div align="center">
  <img src="docs/formats.png" width="860" alt="16:9 Widescreen and 9:16 Vertical output formats side by side">
</div>

---

## Highlights

- **Zero-upload privacy**: Parses `.json` and `.zip` exports locally inside a dedicated Web Worker — no account, no cloud upload and no external geocoding requests.
- **Hierarchical Journey Timeline & place curation**: Groups trips offline into **Month → City/Region → Sub-places & Dates** (or **City → Sub-places → Dates**) with multi-level checkboxes so you can untick any city, neighborhood or specific date before rendering.
- **Travel Analytics Dashboard (`PDF` & `PNG` exports)**: Interactive 2D route footprint map, monthly distance chart, 365-day movement heatmap, transport mode split and 24-hour rhythm — downloadable as a multi-page A4 `PDF` report or high-resolution `PNG` infographic.
- **65,000+ offline city & town labels**: Matches routes locally against a compressed GeoNames gazetteer using regional spatial bucketing to prioritise distant stops. Coverage, zoom, label spacing and the number of stops affect which names appear.
- **1080p live preview & Share Card Studio**: Scrub and play any frame at native Full HD (`1920 × 1080` or `1080 × 1920`), render 5-second HD clips or full H.264 + AAC `.mp4` films via WebCodecs, export a 1080p Share Poster PNG and share across platforms. Browsers without compatible WebCodecs may record in real time as MP4 or WebM. Frame rates below are targets.
- **Persistent Recent Renders shelf**: The browser keeps up to eight videos when storage permits. Videos expire after 24 hours and are removed while the page is open or on your next visit. Download a permanent copy, especially if the app says “Only in this tab”.
- **Local soundtrack mixer & endpoint privacy trim**: Mix your own MP3/WAV/M4A tracks with offset, looping, volume and fade envelopes, and optionally hide points within 1 km of trip endpoints.

---

## Camera motion

Preview and export use the same camera. Films of 15 seconds or longer zoom in on the first point for 1.5 seconds before the route starts, then widen gently to frame nearby movement. The camera follows longer journeys when they begin. The final overview holds for two seconds within the chosen duration. The five-second overview keeps the whole route visible and holds for half a second. An excerpt of a longer film keeps the original camera movement.

Pins show likely stops inferred from retained positions, including the first and last points. Town names come from the offline gazetteer. “Near” indicates a match more than 8 km away. Brief visits and overlapping labels can still be omitted, especially in short films.

The month-coloured trail and glow include retained route points even when a loop takes less than one frame. The marker rounds tight turns, and the camera pans when it approaches the edge. Pacing accounts for movement across the screen so local trips get time alongside long crossings. For a busy year, choose a longer film to see individual visits more clearly.

## Export Formats

| Format | Resolution | Frame Rate | Default Length | Best For |
| :--- | :--- | :--- | :--- | :--- |
| **16:9 · Wide** | `1920 × 1080` | `30 fps` | `3 minutes` *(5–180s selectable)* | Desktop, TV, YouTube |
| **9:16 · Vertical** | `1080 × 1920` | `60 fps` | `90 seconds` *(5–180s selectable)* | Reels, Shorts, Stories, Mobile |

---

## Quick Start

Requires **Node.js 24.2+**. Zero third-party npm packages are required.

```sh
# Run the local preview server at http://127.0.0.1:4173
npm start
```

Node serves the site. Your browser plans the camera, draws each frame and encodes the movie. Python is optional and lives on a separate branch.

For phone testing on a trusted Wi-Fi network, run `npm start -- --lan` and open the printed **Phone preview** URL on your phone. Keep the terminal open. Anyone on that network who can reach the address can view the public site. Visit counts and email sign-ups stay on the computer's loopback address. Use localhost on the computer for full export support, since some browsers restrict video encoding over plain HTTP.

To build a self-contained static `dist/` folder that can be served by **any** static web server or CDN (Cloudflare Pages, Nginx, Caddy, Netlify, GitHub Pages, Vercel, S3, etc.):

```sh
npm run build
```

Run the automated test suite (`ffprobe` optional for MP4 stream inspection):

```sh
npm test
```

> Looking for the standalone local Python + Skia + FFmpeg command-line renderer? Check out the [`python-renderer`](../../tree/python-renderer) branch.

---

## Getting Your Google Maps Timeline File

Click **How do I get my Timeline?** inside the app for step-by-step instructions:

1. **Android**: `Settings` → search **Location** → `Location services` → `Timeline` → `Export Timeline data`.
2. **iPhone / iPad**: `Google Maps` → profile icon → `Settings` → `Personal content` → `Export Timeline data`.
3. **Import**: Drag and drop the exported `.json` (or Takeout `.zip`) onto Roamframe, or click **Try demo** to explore the bundled fictional Alps journey offline.

---

## Contributing & Security

Contributions, bug reports and feature suggestions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [SECURITY.md](SECURITY.md).

**Privacy rule for contributors**: Always reproduce bugs and capture screenshots with **Try demo** or synthetic coordinates. Never upload personal Timeline exports, real home/work coordinates or private videos to issues or pull requests.

---

## Licence & Attribution

Code is licensed under the [MIT License](LICENSE). Map imagery, place data and fonts carry separate licences documented in [LICENSES.md](LICENSES.md):

- **Satellite imagery**: [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2025), adapted under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) for personal, non-commercial use.
- **Offline city data**: [GeoNames](https://www.geonames.org/) (`cities5000`) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), plus public-domain IANA `tzdb` anchors.
- **Typography**: DM Sans, DM Mono, Space Grotesk and Lora under the SIL Open Font License 1.1.
