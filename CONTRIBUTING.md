# Contributing to Roamframe

An idea or recommendation is a useful contribution on its own. Open an issue using the idea template, or share a short note with the maintainer while the project is local. Explain the user problem, your proposed change and one way to test it.

For bugs, include browser, operating system, approximate file size and steps to reproduce with the fictional demo. Never attach a real Timeline, private map, subscriber record, audio track or removal link.

For a patch, keep the change focused, add synthetic test coverage, run `npm test`, `.local/venv/bin/python -m unittest discover -s TimelineFilm` and `npm run build`, and try both the local site and portable file. Check a phone-sized and a desktop-sized layout. Describe any new dependencies, network requests and asset licences. Only contribute material you can share under the project licence.

## Ideas to explore

- More accurate offline city labels and better detail for short walking routes.
- Smaller memory peaks when importing many years on mobile.
- A reviewed, contributor-supplied music catalog with clear synchronization rights.
- More representative fictional examples, including transit, cycling and island journeys.
