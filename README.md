<div align="center">
  <img src="docs/logo.svg" width="84" height="84" alt="Roamframe compass mark">
  <h1>Roamframe</h1>
  <p><a href="https://roamframe.pages.dev/">Open Roamframe</a></p>
  <p><strong>Turn your photos, manual stops or Google Maps Timeline into a 1080p travel film — 100% in your browser.</strong></p>
  <p>
    <a href="#quick-start"><img src="https://img.shields.io/badge/compute-100%25_on--device-0b252e?style=flat-square&labelColor=061318&color=8ff3db" alt="100% on-device compute"></a>
    <a href="#export-formats"><img src="https://img.shields.io/badge/video-1080p_H.264_%2B_AAC_MP4-0b252e?style=flat-square&labelColor=061318&color=5bd2ff" alt="1080p H.264 + AAC MP4"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0b252e?style=flat-square&labelColor=061318&color=ffd245" alt="MIT License"></a>
  </p>
</div>

<br>

<div align="center">
  <img src="docs/demo.gif" width="760" alt="Animated preview of a fictional year of travel through the Alps rendered by Roamframe">
  <p><sub><em>Synthetic demo route across the Alps (fictional coordinates · EOxCloudless 2016 · CC BY 4.0)</em></sub></p>
</div>

---

## Overview

**Create your timeline** lets you combine three sources in one editable trip.

- **Google Timeline** accepts a JSON or ZIP export.
- **Photos** reads embedded dates and GPS locally. Review missing details and edit multiple photos together. Nearby photos taken on the same day are grouped into visits.
- **Build manually** lets you search cities or drop pins, choose dates or months and set transport. Connections between stops are estimates.

Use **+ Add** to combine sources. Select two different places to open Film studio. Save a private `.roamframe` project from the journey menu to resume later. It includes dates, locations and hidden stops. Original photos, incomplete entries and music stay out of the file.

**Roamframe** turns the selected stops into an animated travel film — complete with smooth camera framing, glowing month-coloured trails, offline city labels, chapter transitions, a 12-month progress ruler and a rolling kilometre odometer.

**Map styles** — In Film studio, choose a thumbnail under the timeline to compare the same frame across Satellite, Midnight, Paper, Terrain, Atlas and Trails. The style carries through to clips, full films and posters. For an imported trip, choose **Use Midnight** to start without requesting satellite tiles. The illustrated maps show regional geography and major roads, with less detail at neighbourhood scale. Trails draws the route and stops without a basemap.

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

## Limits and recovery

| Input or action | Behaviour |
| --- | --- |
| Photos | JPEG, HEIC/HEIF, PNG, WebP and AVIF metadata. The batch limit is 2,000 on touch or small screens and 10,000 elsewhere. Large batches trigger a warning. Actual capacity depends on the device and photo picker. |
| iPhone | Choose originals with GPS. Wait for iCloud or use **Browse files**. If the picker returns nothing, add 10 at a time. Review shows six records per page on mobile and loads an image only on request. Stalled reads retry once. |
| Duplicates | Local byte comparison for matching file sizes and headers. Only exact readable copies are skipped. Photos taken close together can share one visit. |
| Timeline | 150 MiB file, 100 MiB combined decompressed ZIP data, 500 archive entries selected at most, 500,000 points per project. Select a year for a ZIP or a JSON larger than 20 MiB. A single record must fit in 16 MiB. |
| GPS tracks | GPX, KML or simple comma-separated CSV with latitude, longitude and optional ISO timestamp. Up to 10 MiB and 100,000 points per track. Supply a day when timestamps are missing. |
| Manual stops | Drag untimed stops within a day, or use Move earlier/later. Optional film paths estimate up to 50 road or train connections using bundled Natural Earth geometry. Gaps use direct lines. These are illustrations, unsuitable for navigation. |
| Drafts | Optional single local 24-hour draft, removed on expiry while open or next visit. Includes hidden locations and excludes incomplete photos, image files and audio. Uncheck to delete. Download a project for long-term storage. |
| Film | Output options include 720p at 30 fps and 4K at 30 fps when supported. Map detail depends on the source. Choose English, Hindi, Spanish or French for month and closing labels. Place names retain their original spelling. |
| Export | Keep the tab visible. The app requests a screen wake lock when available. A stall of 90 seconds stops export. Retry at 720p or switch from Satellite to Midnight if a map fails. Encoded MP4 data is grouped into local blobs before final assembly. The complete file must still fit on the device. |
| PDF | Up to 2,200 log rows. Split larger reports by date. |
| Offline | On the built site choose **Save app for offline use**, then use your browser’s install or Add to Home Screen action. The static cache excludes API responses and satellite tiles. |

Optional usage statistics include photo batch and missing metadata ranges, recovery outcomes, export quality and file types. Filenames, coordinates and media stay out of analytics.

## Camera motion

Preview and export use the same camera. Films of 15 seconds or longer zoom in on the first point for 1.5 seconds before the route starts, then widen gently to frame nearby movement. The camera follows longer journeys when they begin. The final overview holds for two seconds within the chosen duration. The five-second overview keeps the whole route visible and holds for half a second. An excerpt of a longer film keeps the original camera movement.

Pins show likely stops inferred from retained positions, including the first and last points. Town names come from the offline gazetteer. “Near” indicates a match more than 8 km away. The map shows up to four names at once, prioritising visited places. It skips labels that would flash by too quickly to read.

The camera holds a steady view of local loops and follows the marker near the edges. The month-coloured trail keeps local turns even when a loop takes less than one frame. Long crossings get extra smoothing while recorded stops stay in place. For a busy year, choose a longer film to see individual visits more clearly.

## Export Formats

| Format | Resolution | Frame Rate | Default Length | Best For |
| :--- | :--- | :--- | :--- | :--- |
| **16:9 · Wide** | `1920 × 1080` | `30 fps` | `3 minutes` *(5–300s selectable)* | Desktop, TV, YouTube |
| **9:16 · Vertical** | `1080 × 1920` | `60 fps` | `90 seconds` *(5–300s selectable)* | Reels, Shorts, Stories, Mobile |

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

## Cloudflare Pages and D1

The Cloudflare build serves the browser app from Pages. Only `/api/*` runs a Pages Function. D1 keeps daily counts, opt-in visit summaries and a separate mailing list. Rendering stays on the visitor's device. The usual static build needs no Cloudflare account or database.

### Local testing

Run these commands from the repository root. Copy the example only on first setup. Wrangler keeps the local D1 database in the ignored `.wrangler/` directory.

```sh
cp -n wrangler.toml.example wrangler.toml
npm run build:cloudflare
npx wrangler@4 d1 migrations apply DB --local
npx wrangler@4 pages dev dist --port 8788
```

Open [the local preview](http://127.0.0.1:8788/). Turn on **Usage stats**, try the fictional demo, export a clip and reload. The choice should persist for 30 days when browser storage is available. To stop, uncheck usage stats in Privacy. In a second terminal, check the totals.

```sh
npx wrangler@4 d1 execute DB --local --command "SELECT * FROM daily_usage ORDER BY day DESC"
npx wrangler@4 d1 execute DB --local --command "SELECT * FROM export_results ORDER BY day DESC"
```

- **Page views** count loads, including reloads. Common bots and browsers sending DNT or GPC are skipped. The public total counts page views, never unique people.
- **Product stats** require permission. Visitors can decline or change their choice in Privacy. The browser stores the preference and, only after opt-in, a random ID for 30 days. Blocking storage limits this to the current page. Cloudflare handles connections and supplies a country code. The [allowlist](public/metrics.js) limits device, browser, OS, encoding, referral, timing, size and feature fields. The analytics tables omit IPs, raw user agents, URLs, filenames, routes and media.
- **Visit summaries** contain hashed random browser and visit IDs, the UTC day, foreground seconds and furthest import step. A page load or a tracked event after 30 minutes of inactivity starts a visit. Earlier rows outside the last 30 UTC days are pruned on new visit writes. Daily event totals are kept separately without identifiers. Counts are best effort.
- **Reporting** estimates unique browsers, returning browsers seen on an earlier UTC day, and the percentage of opted-in browsers that completed a full film from a personal journey. The journey funnel shows furthest progress, including visits that may still be active. A successful style view requires a visible rendered canvas. Switching back counts again. Changing a title or redrawing the same style does not. Failed or cancelled exports stay separate from clips and full films. A save click measures intent only.
- **Email** requires explicit signup. The separate table holds the email, consent time and a hash of the removal token. Save the original removal link. A duplicate signup leaves it unchanged. No emails are sent. Verify ownership before sending any updates.

### Private insights

Run `node scripts/report-key.js preview` once before deploying. Put the printed hash binding in the indicated section of the ignored `wrangler.toml`. Use separate keys for `local` and `production`. Preserve the existing DB binding in each environment.

Open `/insights` on the deployment and paste the key from `.local/preview-insights.key`. On macOS, `pbcopy < .local/preview-insights.key` copies it without printing it. Keep this file private. Only authenticated requests can read the fixed aggregate report. It never returns subscriber addresses or individual sessions. Without a configured hash, the report is disabled. To rotate the key, move the old file to secure storage, generate a replacement and deploy with the new hash. Retire old deployments that still accept the previous key.

### Hosted preview and launch

1. Sign in with `npx wrangler@4 login`. Create a Pages project with production branch `main` and set its name in the ignored `wrangler.toml`. Keep the local binding unchanged.
2. Create a preview database with `npx wrangler@4 d1 create roamframe-preview`. Fill in and uncomment the preview block in `wrangler.toml`. Apply the schema with `npx wrangler@4 d1 migrations apply roamframe-preview --remote --env preview`.
3. Run `npm run build:cloudflare` and `npx wrangler@4 pages deploy dist --branch feature/cloudflare` from the repository root. Check the fictional demo, opt-in, export, signup and removal on the HTTPS preview. Inspect the counts in the D1 console. Keep database access private.
4. Review data retention and traffic limits. Each Pages instance limits signup bursts to five attempts per IP per UTC minute. These in-memory limits reset on cold starts and are independent across instances. For higher traffic, configure edge limits on your own domain. Create a separate production database, configure the production block and apply the migration using its name and `--env production`. Deploy the approved build to the production branch only after review. Keep the local database and project credentials out of Git.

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

- **Satellite imagery**: [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016), adapted under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Keep the credits visible on maps and exported media. The vintage is independent of your trip dates. See [imagery terms](LICENSES.md) before changing the basemap.
- **Offline city data**: [GeoNames](https://www.geonames.org/) (`cities5000`) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), plus public-domain IANA `tzdb` anchors.
- **Typography**: DM Sans, DM Mono, Space Grotesk and Lora under the SIL Open Font License 1.1.
