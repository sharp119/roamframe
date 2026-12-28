# Asset and dependency notes

| Item | Source and use |
| --- | --- |
| Website, server and icons | MIT, see [LICENSE](LICENSE). The Python renderer lives in `TimelineFilm/`. Personal exports and generated videos are excluded from source control. |
| Alps mosaic & satellite tiles | [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH, containing modified Copernicus Sentinel data 2025. The landing-page Alps mosaic (`public/assets/alps.jpg`), bundled demo tiles (`TimelineFilm/demo-map/`) and satellite films grade the imagery and overlay routes, labels and HUD graphics. Adapted under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) (non-commercial use; keep attribution on exports). See [EOX Maps](https://maps.eox.at/). |
| Offline city gazetteer | [GeoNames `cities5000`](https://download.geonames.org/export/dump/) © GeoNames contributors, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), plus curated world anchors (`TimelineFilm/world.csv`) and public-domain [IANA tzdb](https://www.iana.org/time-zones) references. `TimelineFilm/cities.csv` stores 64,822 populated places with display ranks (`1`–`4`); rebuild via `python TimelineFilm/build_places.py path/to/cities5000.zip`. |
| DM Mono, DM Sans, Lora, Space Grotesk | SIL Open Font License 1.1. Accompanying `OFL.txt` notices are preserved alongside the font files in `public/assets/` and `TimelineFilm/fonts/`. No remote font requests are made. |
| Music | No recordings are bundled and no external music API is queried. Users supply local audio files they have permission to synchronize and share. |
| Video encoding | Local `FFmpeg` with `libx264` and `aac`. Review commercial distribution, patent and codec terms before shipping prebuilt binaries or a commercial hosted service. |
| Runtime dependencies | Node.js built-ins only (`node:http`, `node:sqlite`, `node:test` — zero third-party npm packages). Python packages are listed in `TimelineFilm/requirements.txt`. |
