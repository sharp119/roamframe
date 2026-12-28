# Asset and dependency notes

| Item | Source and use |
| --- | --- |
| Website and icons | MIT, see LICENSE. The supplied Python renderer is included in TimelineFilm/. Confirm redistribution rights with its author before publishing. Personal files are excluded. |
| Earth mosaic | [NASA Earth Observatory / Goddard Space Flight Center](https://science.nasa.gov/earth/earth-observatory/the-blue-marble-true-color-global-imagery-at-1km-resolution/), Blue Marble, Reto Stöckli and Robert Simmon. [2048 × 1024 image](https://eoimages.gsfc.nasa.gov/images/imagerecords/57000/57730/land_ocean_ice_2048.jpg). The app recolors and projects the mosaic and overlays labels and routes. See [NASA media guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/). Credit the source, avoid implied endorsement and review third-party notices and commercial uses before public release. NASA logos are not used. |
| Place labels | Approximate anchors from the public-domain IANA tzdb zone.tab on the development system plus selected manually entered city coordinates. [tzdb](https://www.iana.org/time-zones). These are reference points for a sparse offline map, not a complete gazetteer. |
| DM Mono, DM Sans, Lora, Space Grotesk | Original font files from the supplied archive. SIL Open Font License 1.1. Preserve the four accompanying notices in public/assets and in portable builds. No remote font requests. |
| Music | No bundled recordings, external search API or redistribution licence. Users must have rights to the recording and composition, including synchronization and sharing. Search covers only files chosen locally. |
| Video | Browser mode uses MediaRecorder. Original mode and the bundled films use local FFmpeg and libx264. Review commercial distribution, patent and codec requirements for intended markets before release. |
| Tooling | Node.js built-ins including SQLite. No third-party npm packages are shipped. Python dependencies are listed in TimelineFilm/requirements.txt. |

The Alps mosaic, fictional demo tiles and satellite films use [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH, containing modified Copernicus Sentinel data 2025. The mosaic is stitched and resized. Films grade the imagery and overlay the route, place labels and graphics. Adaptations use [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). Keep attribution on exports. See [EOX Maps](https://maps.eox.at/) before use. These assets are separate from the MIT code license.

## Offline cities

[GeoNames cities5000](https://download.geonames.org/export/dump/) © GeoNames contributors, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The bundled cities.csv selects populated places, shortens records to names and coordinates and assigns display ranks. Download cities5000.zip and run `python TimelineFilm/build_places.py path/to/cities5000.zip` to update it. Map labels are approximate and may omit small settlements. Keep this attribution with the data.
