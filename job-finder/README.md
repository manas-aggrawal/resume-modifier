# Job finder

Fills your Google Sheet with new jobs that fit you, best match first. Resume Studio then makes the resumes. It has no dependencies and runs on its own, so you can use one without the other.

It reads company job boards directly (Ashby, Greenhouse, Lever, Workday) and the Hacker News hiring thread. Then it drops jobs that break your rules, skips any it has already seen, and scores the rest against your career database.

## Set up

You need [Node.js](https://nodejs.org) 22 or newer, a Google Sheet and a service account ([steps 3 and 4 of the main README](../README.md#set-up)).

1. If you filled in `studio/.env`, there is nothing to do here. Otherwise run `cp .env.example .env` and fill it in.
2. `node sweep.js setup` makes the two tabs with their headings. Tabs that already have headings are left alone. **To Apply** must keep the column order it creates.
3. `node sweep.js check` writes nothing. It should show your sheet's row counts and how many keywords it found in `resume_db.json`.

## Make it fit your profile

Copy `rules.local.example.json` to `rules.local.json` (gitignored) and change it. The example is for backend roles. `rules.json` explains every key.

- **Job titles:** `title.want`, `title.tooSenior`, `title.wrongField`
- **Level and pay:** `maxYears`, `salaryTopMin`
- **Kind of work:** `focus` for the script, `judge` in plain words for the assistant
- **Place:** `usOnly`. With `false`, jobs from every country are kept.
- **Visa:** set `CHECK_WORK_AUTH=0` in `.env` if you don't need sponsorship.
- **Companies:** add them to `boards.json`, as `{"site": "greenhouse", "org": "<name in the board's address>", "company": "<Name>"}`. It also learns companies from the links in your sheet.
- **Match %:** `keywords.json` lists the skills it looks for. Those in your `resume_db.json` count in full, close ones in part.

## Run it

**With an AI assistant (recommended).** Many posts are unclear to a script: no date, vague location, mixed duties. An assistant can judge those, and search sites that have no API. Open Claude Code in this folder and say:

> Follow PROMPT.md

To repeat it every hour while Claude Code is open: `/loop 1h Follow PROMPT.md`. Any assistant that can run commands and search the web can use the same file.

**Without one:** `npm run find` adds only the jobs that clearly pass every rule. Unclear ones wait in `data/candidates.json`.

To look before anything is written, run `node sweep.js collect`, then `node sweep.js commit --dry-run`.

## Good to know

- It writes to the sheet only in `setup` and `commit`. `commit` adds rows to To Apply, sorts that tab by match, and removes rows whose job is already in Applied.
- It never applies to anything.
- `data/` holds what it has seen. Delete it and old jobs can come back.
- Tests: `npm test`. They use made-up jobs and a pretend sheet.
