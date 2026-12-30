# Resume Modifier

Makes a one-page resume and a short outreach message for each job you pick, using only facts you have checked. Claude writes, a script checks every number and skill against your own career database, and a fresh reader has to understand every line before you see it.

- **Resume Studio** (`studio/`): a local web app and Chrome extension. It lists jobs from your Google Sheet, makes the resumes, answers application questions and marks jobs applied.
- **Claude Code in this folder** (`CLAUDE.md`, `tools/`): the same steps from a chat.

Everything runs on your computer. Your career data goes only to Claude, on your own account, and your job list stays in your Google Sheet.

## Set up

You need [Docker Desktop](https://www.docker.com/products/docker-desktop), [Node.js](https://nodejs.org) 22 or newer, a Claude subscription and a Google account.

**1. Install**

    cd tools && npm install && cd ..
    cp examples/resume_db.json resume_db.json
    cp studio/.env.example studio/.env

**2. Fill in `resume_db.json`.** It holds your whole career, one entry per achievement. The quickest way is to open Claude Code here, give it your resume and project notes, and ask:

> Fill resume_db.json from these, in the same shape as the example. Ask me whenever a number is unclear.

Then check every number yourself. The resumes are only as honest as this file.

**3. Make the Google Sheet.** It needs two tabs with these headings in row 1, in any order:

| Tab | Needed | Used when present |
| --- | --- | --- |
| `To Apply` | Company, Role, Apply link | Location, Salary, Sponsorship, First seen, Applied, Match |
| `Applied` | Date applied, Company, Role, Status, Link | Location |

**4. Let the app use the sheet.**

1. In [Google Cloud](https://console.cloud.google.com), make a project and turn on the **Google Sheets API**.
2. Under **IAM & Admin > Service Accounts**, create an account, then add a **JSON key** to it.
3. Share your sheet with the account's email as **Editor**.
4. In `studio/.env`, set `GOOGLE_SHEET_ID`, `GOOGLE_CLIENT_EMAIL` and `GOOGLE_PRIVATE_KEY`. The file says where each one comes from.

**5. Start it**

    cd studio && npm start

Press **Connect Claude** on the page the first time. The [studio README](studio/README.md) covers the Chrome extension and daily use.

## Make it yours

These files are gitignored, so they never leave your computer through git:

| File | What it is for |
| --- | --- |
| `studio/.env` | Sheet, Google key, tab names, where PDFs are saved, port, model. Every setting is explained in `studio/.env.example`. |
| `resume_db.json` | Your facts. |
| `CLAUDE.local.md` | Your own writing rules, in plain English. They win over `CLAUDE.md`. |
| `tools/apply.config.local.json` | Your own check settings: banned words, main employers, projects to always include, message template. `tools/apply.config.local.example.json` shows the options. |
| `recommendations.json` | Optional quotes from people you worked with. |
| `jobs/`, `tailored/`, `studio/data/` | What the tools make. |

`.gitignore` tracks only the shared folders, so new files at the top level stay private too.

## Good to know

- Tested on a Mac. Resume Studio should also run on Linux, or on Windows inside WSL, but that hasn't been tried.
- Making resumes from a chat needs a Mac, because `tools/apply.js` uses Pages for the PDF. Resume Studio uses LibreOffice instead.
- Tests: `cd studio && npm install && npm test`. They use only the example data.
