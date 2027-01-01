# Asset and dependency notes

| Item | Source and use |
| --- | --- |
| Web editor, engine and icons | MIT, see [LICENSE](LICENSE). Personal exports and generated videos are excluded from source control. |
| Alps mosaic & satellite tiles | [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH, containing modified Copernicus Sentinel data 2016. The landing-page Alps mosaic (`public/assets/alps.jpg`), bundled fictional demo tiles (`data/demo-map/`) and satellite films grade the imagery and overlay routes, labels and HUD graphics. The README previews use the same imagery. Adapted under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Keep visible credits on maps, videos and posters. |
| Offline city gazetteer | [GeoNames `cities5000`](https://download.geonames.org/export/dump/) © GeoNames contributors, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), plus curated world anchors (`data/world.csv`) and public-domain [IANA tzdb](https://www.iana.org/time-zones) references. `data/cities.csv` stores 64,822 populated places with display ranks (`1`–`4`); rebuild via `python3 data/build_places.py path/to/cities5000.zip`. |
| DM Mono, DM Sans, Lora, Space Grotesk | SIL Open Font License 1.1. Accompanying `OFL.txt` notices are preserved alongside the font files in `public/assets/`. No remote font requests are made. |
| Music | No recordings are bundled and no external music API is queried. Users supply local audio files they have permission to synchronize and share. |
| Video encoding | Client-side WebCodecs (`VideoEncoder` H.264 + `AudioEncoder` AAC) with zero-dependency ISO-BMFF `.mp4` muxing (`MediaRecorder` fallback on legacy browsers). |
| Tooling | Node.js built-ins only (`node:http`, `node:sqlite`, `node:zlib`, `node:test`) — zero third-party npm packages. |

## Satellite layer

The [EOX WMTS catalogue](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml) identifies `s2cloudless_3857` as the 2016 layer. The [EOX FAQ](https://cloudless.eox.at/documentation/faq) allows commercial embedding with attribution subject to fair use. The shared endpoint has no uptime guarantee. Do not redistribute raw tiles as a standalone dataset. Newer vintages have different terms. This change does not relicense previously rendered films or prior versions of the repository.

The offline demo uses only the fictional Alps route. Its JPEGs are pre-graded with `shadeTilePixels` before packing. The landing mosaic combines columns 264–275 and rows 177–185 at zoom 9. Keep the demo, landing art, README media, live layer, cache namespace and embedded credits in sync.

## Illustrated maps

Midnight, Paper, Terrain and Atlas use [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) public-domain data. The picker shows crops from the fictional demo in each style. Its Satellite sample uses the same credited EOxCloudless layer as the film. Trails has no basemap. Place labels use GeoNames in all styles.

Terrain contours are generalized from NOAA National Centers for Environmental Information (2022), [ETOPO 2022 15 Arc-Second Global Relief Model](https://doi.org/10.25921/fd45-gt74), 60 arc-second bed elevation grid, accessed 31 December 2026. They are for illustration only.

### Optional asset rebuild

The repository includes the ready-to-serve packs. The app, tests and build need no Python installation. To regenerate the maps, install the optional packages listed in `data/build_maps.py` in a separate environment. Run that script with arguments `vectors relief contours` from a working directory containing the following inputs.

- From the Natural Earth S3 bucket download `ne_10m_{land,lakes,rivers_lake_centerlines}.zip` under [10m physical](https://naturalearth.s3.amazonaws.com/10m_physical/ne_10m_land.zip) and `ne_10m_{urban_areas,roads,railroads,admin_0_boundary_lines_land}.zip` under [10m cultural](https://naturalearth.s3.amazonaws.com/10m_cultural/ne_10m_roads.zip). Keep each layer zipped separately.
- Extract `SR_HR.tif` from [Natural Earth shaded relief](https://naturalearth.s3.amazonaws.com/10m_raster/SR_HR.zip).
- Save the [global NOAA elevation grid](https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/60s/60s_bed_elev_gtif/ETOPO_2022_v1_60s_N90W180_bed.tif) as `grid.tif`.

The browser loads geography.pack on demand, relief.pack for Atlas and Terrain, and contours.pack for Terrain. Each is the same worldwide file for every journey. No route-specific tile request is necessary for these styles.
