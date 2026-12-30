# Resume Studio

Set it up first: see the [main README](../README.md).

Pick jobs from your Google Sheet, press **Modify**, get a one-page resume and a message for each. It runs in Docker, so nothing opens on your screen except the page.

    cd studio
    npm start     # opens http://127.0.0.1:4848
    npm stop

After the first start it comes back by itself whenever Docker is running. Bookmark the page.

**First time:** press **Connect Claude** on the page, approve it, and paste the code back.

## Chrome extension (once)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Press **Load unpacked** and choose this folder's `extension/`.
3. Pin **Resume Studio** and click it on any job page. It opens on the right.

It needs the app running. After changes to `extension/` itself, press the reload arrow on `chrome://extensions`; everything else updates with `npm start`.

## Good to know

- **To apply** and **Applied** show every column of the sheet. The app changes the sheet in two cases only: **Mark applied** and **Remove job** (and undoing them). A job that isn't in the sheet is added to Applied.
- **Remove job** takes a job off the sheet and out of the app. **Undo**, or **Removed** > **Put back**, restores it with its resume and chat.
- **Europe** is hidden. To bring it back, set `SHOW_EUROPE=1` in `studio/.env` and run `npm start`.
- **Save resume** puts the PDF in `RESUME_SAVE_DIR` from `studio/.env` (`../tailored/` unless you change it). It never replaces a file the app didn't write; it adds `v2` instead.
- **Redo** and chat changes keep the current version until the new one has passed every check. **Go back to previous** swaps them.
- **Chat** can suggest a rule or a career fact to remember. Nothing is saved until you press Save. Rules go to `data/rules.json`, facts to `../resume_db.json` (with a backup in `data/backups/`).
- The extension reads a page only when you press a button that needs it (Generate, Use this job, Find on this page).
- If a site won't let the app read a posting, the page you are on is used, or you paste the description.
- If a posting mentions citizenship, clearance or no sponsorship, it asks before making anything. `CHECK_WORK_AUTH=0` turns that off.
- The rules, checks and database are copied fresh before every job, so your edits always count.
- `data/` (resumes, chats) and `.env` (the Google key) stay out of git.

## How it works

`src/resume.js` runs the same steps as Claude Code: match, write, build, fresh-reader review, message. Claude (`claude -p`, on your own sign-in, no tools) only writes text; `tools/apply.js` decides what passes. LibreOffice stands in for the Mac apps `tools/apply.js` calls (`docker/bin/`). `src/sheet.js` talks to the sheet, `src/chat.js` to you. The extension is a thin shell around the app's `/panel` page.

Tests: `npm test`.
