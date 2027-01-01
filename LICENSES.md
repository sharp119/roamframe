# Asset and dependency notes

| Item | Source and use |
| --- | --- |
| Web editor, engine and icons | MIT, see [LICENSE](LICENSE). Personal exports and generated videos are excluded from source control. |
| Alps mosaic & satellite tiles | [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH, containing modified Copernicus Sentinel data 2025. The landing-page Alps mosaic (`public/assets/alps.jpg`), bundled fictional demo tiles (`data/demo-map/`) and satellite films grade the imagery and overlay routes, labels and HUD graphics. Adapted under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) (non-commercial use; keep attribution on exports). See [EOX Maps](https://maps.eox.at/). |
| Offline city gazetteer | [GeoNames `cities5000`](https://download.geonames.org/export/dump/) © GeoNames contributors, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), plus curated world anchors (`data/world.csv`) and public-domain [IANA tzdb](https://www.iana.org/time-zones) references. `data/cities.csv` stores 64,822 populated places with display ranks (`1`–`4`); rebuild via `python3 data/build_places.py path/to/cities5000.zip`. |
| DM Mono, DM Sans, Lora, Space Grotesk | SIL Open Font License 1.1. Accompanying `OFL.txt` notices are preserved alongside the font files in `public/assets/`. No remote font requests are made. |
| Music | No recordings are bundled and no external music API is queried. Users supply local audio files they have permission to synchronize and share. |
| Video encoding | Client-side WebCodecs (`VideoEncoder` H.264 + `AudioEncoder` AAC) with zero-dependency ISO-BMFF `.mp4` muxing (`MediaRecorder` fallback on legacy browsers). |
| Tooling | Node.js built-ins only (`node:http`, `node:sqlite`, `node:zlib`, `node:test`) — zero third-party npm packages. |

### Offline city map

The worldwide vector layers in `public/assets/geography.pack` use [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) public-domain land, urban areas, lakes, rivers, roads, rail and borders. The same pack is used for every region. Labels use the GeoNames dataset credited above. These are generalized geographic features for illustration, unsuitable for navigation.
