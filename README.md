# CaliLog

A personal calisthenics training log that runs in the browser. Log sets with reps or seconds and RIR, follow a weekly plan, learn skills step by step, and watch an animated figure for every exercise.

Plain HTML, CSS and JavaScript. No build step and no dependencies.

The training guidance is general information, not medical advice.

## Run it locally

```
node tools/serve.js 4174
```

Then open http://localhost:4174. The preview is only reachable from the same computer. It always shows the files as they are on disk; the offline copy exists only on the published site (`node tools/test-site.js` tests it).

## Your data

Sessions are stored in your browser. Sync is optional: it writes JSON files under `data/cali/` in a private GitHub repository you choose in the app's Settings.

The app refuses to connect to a public repository. It checks this when you connect, not on every later sync, so keep that repository private afterwards.

The only other thing the app contacts is Google Fonts, for its two typefaces.

## Tests

Run these from the project folder:

```
node tools/validate-library.js
node tools/test-store.js
node tools/test-logic.js
node tools/test-figure-core.js
node tools/browser.js index.html --strict --eval tools/check-shell.js
node tools/browser.js index.html --strict --eval tools/check-days.js
node tools/browser.js index.html --strict --eval tools/check-week.js
node tools/browser.js index.html --strict --eval tools/check-plan.js
node tools/test-publish.js
node tools/test-site.js
```

The four `tools/browser.js` lines and `tools/test-site.js` need Microsoft Edge or Google Chrome installed. `tools/test-site.js` builds the site from the last commit exactly as it would be published and drives a browser through it, including an offline start, so commit before you run it. `tools/test-publish.js` works in a throw-away copy of the repository and never pushes.

## Publishing

The public site is the `gh-pages` branch, and it holds only the files the app needs to run. Developer pages, tools, tests and this README stay on `main` and are never served. Keep it that way: every page on the site shares the app's saved data, including the sync token.

To publish, commit your changes on `main`, then:

```
node tools/publish.js
node tools/check-live.js --wait 300
```

The first command builds the site from the last commit and pushes `main` and `gh-pages`. The second compares the live site with what was published, file by file, and confirms nothing else is being served.

Things to know:

- **Pages setting.** In the repository's Settings, under Pages, the source must be "Deploy from a branch" with `gh-pages` and `/ (root)`. Never point it at `main`.
- **Identity.** The repository is public, so `tools/publish.js` only publishes commits signed with a GitHub private relay address (`<id>+<name>@users.noreply.github.com`) and that same name. Set both with `git config user.name` and `git config user.email` in this repository before committing.
- **Time zone.** A commit made in local time shows the offset of the place it was made in. Commit in UTC (`TZ=UTC git commit ...`); `tools/publish.js` stops when a commit that is not online yet carries another offset, and says how to redo it.
- **Versions.** Nothing is numbered by hand. `tools/publish.js` writes the list of the site's files, with a checksum for each, into the published `sw.js`; any change to any file makes a new version.
- **How devices update.** A device looks for a new version when the app is opened (and when it is brought back to the front after ten minutes or more). It downloads the new version completely and checks every file while it keeps running the old one; a half-finished upload is refused as a whole. The new version then takes over the next time the app is opened after being closed, or at once when "Reload" is pressed, either in the notice the app shows or under Settings, About. So without pressing Reload it takes two openings: one to download, one to run. The app runs one whole version at a time. The only exceptions: the very first visit, and a visit right after the browser has cleared the stored copy, load the files straight from the server.
- **The first published version.** Devices that still have it are moved to the current version as soon as they have downloaded it, without waiting for the app to be closed.
- **Other sites.** Do not publish other sites under the same GitHub account without checking them first: they would share this app's saved data.
