# Timeline Film

Make a travel MP4 from the Google Maps Timeline JSON exported on a phone. Python handles the data and motion. Skia draws each frame, and FFmpeg encodes it. No AI model, account or API key is needed for the renderer. This package contains source, a small place list for northern India, fonts and tests. It excludes personal history and audio. The Roamframe edition includes the fictional Alps demo imagery under demo-map/.

## Quick start on macOS or Linux

Use Python 3.11 or 3.12. Unzip the project, open Terminal in the extracted TimelineFilm folder and put your export beside timeline.py, keeping its name as Timeline.json. A path to the original file works too.

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python timeline.py Timeline.json --year 2026 --inspect
python timeline.py Timeline.json --year 2026 --seconds 20 --fps 24 --size 540 --out preview
```

On Windows PowerShell, create the environment with `py -3.12 -m venv .venv` and replace each `python` at the start of a command with `.\.venv\Scripts\python.exe`. Activation is optional. The program looks for FFmpeg on PATH and otherwise uses the executable in imageio-ffmpeg.

The preview uses the offline grid. Once installed, both the preview and inspection run without a network connection. The output folder is relative to the current directory.

## Satellite movies

The following commands explicitly enable online satellite tile requests. EOX receives tile coordinates and your IP address, which can reveal the areas of your journey. The script keeps the JSON file, GPS samples, timestamps and music on your machine. The cache itself can reveal locations. Keep it private.

```bash
python timeline.py Timeline.json --year 2026 --format both --map satellite
python timeline.py Timeline.json --year 2025 --format wide --seconds 60 --fps 30 --map satellite
```

The first render can take several minutes or longer depending on tile availability and your CPU. Use `--map cached` to forbid downloads and read an existing EOX 2025 cache. Use the same camera settings, size, frame rate and input as the original run. If a tile is missing the renderer tries coarser local coverage. It stops if no coverage is available. For fully offline use with no cache, choose `--map grid`.

## Add an existing music track

```bash
python timeline.py Timeline.json --year 2026 --format vertical --map cached --music "soundtrack.wav"
```

Use a local audio file you have permission to use. FFmpeg fades the beginning and end and repeats short tracks. For the best result choose a track long enough for the whole film. You can also pass an existing scored MP4 as the music file to reuse its first audio stream. Without this option the output is silent.

## Controls

| Option | Behaviour |
|---|---|
| --format vertical | 1080 × 1920, 60 fps, 90 seconds by default |
| --format wide | 1920 × 1080, 30 fps, 180 seconds by default |
| --format both | Write both movies. Explicit duration or frame rate applies to both |
| --size | Set the short side to 360, 540, 720 or 1080 pixels |
| --seconds | Set duration in whole seconds, from 5 to 1800 |
| --fps | Choose 12, 15, 24, 25, 30, 50 or 60 |
| --offset | Fixed timezone in minutes east of UTC. India defaults to 330 |
| --inspect | Check counts, distances and filtered timestamps without encoding or fetching maps |
| --no-filter | Keep implausible return spikes for comparison |
| --title | Short Latin-script heading, default India |
| --places | Local CSV of place labels, default places.csv |
| --cache | Satellite cache folder, default map-cache/EOX-2025 |
| --zoom | Maximum satellite tile zoom, default 11. Lower it to cut requests |
| --tile-limit | Maximum new requests planned per movie, default 1600 tiles before retries |
| --out | Destination directory, default output |
| --overwrite | Replace an existing output of the same name |

## How the code works

1. **route.py** parses the modern semanticSegments / timelinePath format, filters by point timestamp and merges duplicate timestamps. A segment crossing the year boundary is handled by timestamp. It does not parse legacy Records.json or a rawSignals-only file.
2. The cleaner looks for an isolated detour followed by a near return at implausible speed. Tagged flights are protected. Use inspection to review timestamps. A rule can miss clusters of bad readings or flag genuine fast travel.
3. The kilometre counter sums positive Timeline activity distances, prorating activities that cross the year boundary. During each activity it interpolates that distance along the GPS path. It may pause in gaps. If no activity distances exist it uses approximate point-to-point distances, which can include drift.
4. A single clock advances the dot, trail, date and distance. Nearby travel gets more time per kilometre. Missing spans use connecting lines and long gaps tagged as flights use an illustrative arc. The camera follows a smoothed path with an extra margin for rapid travel and pulls out to include the entire route. Short films can pass over dates between frames.
5. **background.py** loads the selected map. **draw.py** handles the 12 monthly colours, glow, labels and counter. **timeline.py** streams frames directly to FFmpeg and checks that the marker remains on screen.
6. Labels are approximate, based on the local list. They include nearby places for context. Edit places.csv to cover another region. Rank 0 is the most prominent and 4 is the most local. The four area groupings in route.py can be edited too. This version is intended for regional trips with a fixed UTC offset, latitudes inside Web Mercator and no date-line crossings.

Run `python -m unittest -v` for the synthetic offline tests. The renderer was tested on Linux with Python 3.12. The map service can be unavailable or rate limited. Satellite mode includes visible attribution. Imagery can have gaps and is a background mosaic rather than a historical capture of each travel date.

## Credits

EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2025). The program grades and resizes map imagery and overlays routes and text. Keep the credits on satellite exports. The map adaptation uses [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). See [EOX Maps](https://maps.eox.at/) and [licensing](https://cloudless.eox.at/documentation/license) before commercial use. The offline grid does not use these tiles.

DM Sans, DM Mono, Space Grotesk and Lora are bundled with their respective Open Font Licenses under fonts/.

## Optional local repairs

If the 2025 background has a blank patch, you can place locally held EOxCloudless 2024 tiles under the cache subfolder `patches-2024/`. Use Web Mercator, 256 × 256 JPEGs named `zoom-x-y.jpg`. These files overlay the entire area of each corresponding tile. The renderer adds both imagery years to the credits. Only use tiles covering a gap and do not mix different zoom levels for the same area. The example film used two local 2024 tiles for a gap near Siliguri. The private 2024 patches and the original India map cache are absent from the supplied ZIP.
