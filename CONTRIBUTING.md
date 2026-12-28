# Contributing to Roamframe

Ideas, bug reports and focused pull requests are welcome!

## Suggesting an idea or reporting a bug

- **Ideas**: Open an issue using the [Idea template](.github/ISSUE_TEMPLATE/idea.md) describing the user problem, your proposed improvement and how to verify it.
- **Bugs**: Open an issue with the [Bug report template](.github/ISSUE_TEMPLATE/bug.md). Include your OS, browser, video format, duration and steps to reproduce using **Try demo**.
- **Privacy rule**: **Never** attach a real Google Maps Timeline JSON, personal route coordinates, private video, cached map tiles, personal audio track, subscriber database or unsubscribe link to any issue, screenshot or pull request.

## Submitting a pull request

1. Set up the local environment following [README.md](README.md).
2. Keep each pull request small and focused on one change.
3. Add or update synthetic unit tests (fictional coordinates only) and verify the test suite and production build pass:
   ```sh
   npm run build
   npm test
   ```
4. Test the local UI (`npm start` → `http://127.0.0.1:4173`) at both desktop and mobile viewport widths using **Try demo**.
5. Before committing, run `git status` to verify no personal exports or generated media are staged, and document any new dependencies or asset licences.
