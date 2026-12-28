# Roamframe

Make a travel film from your Google Maps Timeline. The editor and the optional Python renderer run on your computer. No deployment or account required.

## Run locally

Use Node.js 24.2 or newer, Python 3.12 and FFmpeg with libx264. From the project folder on macOS or Linux, run

```sh
python3.12 -m venv .local/venv
.local/venv/bin/python -m pip install -r TimelineFilm/requirements.txt
npm start
```

Open http://127.0.0.1:4173 and choose **Try demo** or import your phone's Timeline export. The fictional Alps trip has a day of travel in every month. Its two 30-second [wide](examples/Roamframe-demo.mp4) and [vertical](examples/Roamframe-vertical.mp4) films were rendered from [demo.json](public/demo.json). Choose **Offline grid** to test without satellite access. Your personal data belongs outside public/ and outside source control.

## Original films

Choose a full year of a modern device export with timed semanticSegments.timelinePath points. **Original** uses TimelineFilm's Python camera, route planner, monthly progress strip, Skia graphics and FFmpeg encoder. Default personal formats are 1920 × 1080 for 180 seconds at 30 fps and 1080 × 1920 for 90 seconds at 60 fps. Each contains 5,400 frames. You can change the length. The live canvas is approximate. Play the finished MP4 in the results dialog before sharing.

The local server receives the file and optional mixed PCM only after confirmation. It uses an individual temporary directory under .local/ and removes it on completion or cancellation. After an unexpected shutdown, delete any leftover film-* directories there. Satellite mode downloads map tiles from EOX which reveals IP address and approximate travel areas. Cached mode reads .local/map-cache and the included Alps demo tiles offline. Offline grid needs no tiles. The original place labels use a limited local gazetteer. Choose the year’s fixed UTC offset under map settings.

## Browser edits

For a month, custom dates, trimming, square films, unsupported exports or global dateline crossings, the editor uses the in-browser renderer. Its route, distance estimates, map detail and recording cadence differ from Python. The portable Roamframe.html also uses this mode. Run `npm run build` after changing public/ to rebuild it.

Run `npm test` for the Node tests. See CONTRIBUTING.md to submit ideas or fixes. Only use fictional data in issues, screenshots and test cases. Keep personal Timeline files and private videos out of public archives.

## Using the editor

1. Choose **Try demo** or use **How do I get my Timeline?** on the landing page. On Android, begin in the phone's Location settings. On iPhone, begin in Google Maps settings. Transfer the file from the original device if necessary.
2. Drop one JSON file on the page or choose **Import Timeline**. Unzip Takeout archives first. Supported sources include phone semantic paths, relative offsets, raw position fallback, Records.json and individual legacy semantic months.
3. Review the dates. The default is 2026 when present. If absent, select an available year, month, custom range or all history. Distances are estimates including dashed connections across gaps. A nearby label does not imply a visit.
4. Choose wide, vertical or square. Set a duration, scrub the preview and adjust the title, map, trail, labels and units. Privacy trimming removes points within 1 km of the selected start and end, including repeat visits. It cannot hide every sensitive area.
5. For sound, choose one or more local tracks you can legally use, search by filename, select a song, adjust the start, volume and fades, then press play. Short tracks loop. Choose **No music** to remove audio.

Browser recording uses MP4 or WebM and requires a visible tab. The original renderer runs independently of tab visibility. The local site counts visits with a shared 30-minute cooldown and stores an opt-in list in .local/site.sqlite. No emails are sent. Save the unsubscribe link if you try the list.

## Contributing

Ideas, fixes and design recommendations are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the idea form under `.github/ISSUE_TEMPLATE/`. The name is provisional. Code uses the [MIT license](LICENSE). See [asset notices](LICENSES.md), [research](RESEARCH.md), [cost scenarios](COSTS.md) and the [deferred release checklist](DEPLOYMENT.md).

## Credits

The software license and map rights are separate. Satellite examples and the Alps mosaic use EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH with modified Copernicus Sentinel data 2025. Adapted under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). See https://maps.eox.at/ for terms. Use satellite material only for permitted noncommercial purposes. Font licenses accompany the fonts.
