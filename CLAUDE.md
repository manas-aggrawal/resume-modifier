# Resume Modifier

Your own rules go in `CLAUDE.local.md` and your own check settings in `tools/apply.config.local.json` (both gitignored). Where they differ from this file, they win.

`resume_db.json` is the user's master career database: every role, project, research, teaching, skill, recommendation, and verified metric, with each achievement tagged by `themes` and `tech`. It is the only source of truth for resume content.

## Workflow script (mandatory)

Every resume or hiring-team message goes through `node tools/apply.js`. It enforces the steps below in order and refuses to build until each one is recorded. Never call `tools/make_resume.js` or export a PDF by hand for a job. Run `node tools/apply.js status <slug>` at any time to see the next step.

1. **Intake**: **don't ask** what to make. Every job gets the tailored resume and the outreach message. Run `node tools/apply.js new <slug> --company "<Company>" --role "<Role>" --source <url> --level newgrad|experienced`. The slug is `<company>-<role>-<YYYY-MM-DD>`.
2. **Mapping draft:** fill `jobs/<slug>/mapping.json` with one entry per key JD point. Each entry has `jd` (their exact wording), `priority` (must or nice), `status`, `db_refs` (DB ids) and `use` (how it will appear). Status is one of:
   - `evidence`: backed by the DB entries in `db_refs`.
   - `confirmed`: the user confirmed it and it is recorded in `skills.user_confirmed`.
   - `gap`: no evidence.
3. **Gaps**: run `node tools/apply.js gaps <slug>`. It records the gaps itself. **Don't ask the user about gaps and don't list them in chat or reports**; unconfirmed skills simply stay off the resume. If the user volunteers new facts, record them in `resume_db.json` as before.
4. **Mapping**: run `node tools/apply.js mapping <slug>`. It records the mapping itself. Inform the user with a short summary of what will be featured, **don't ask for sign-off**, and go straight on to the build. Editing `mapping.json` afterwards just means re-running `mapping`.
5. **Resume:** write `tailored/<slug>.json`, then run `node tools/apply.js build <slug>`. The build runs these checks:
   - **Lint:** no banned terms or excluded entries; summary present and one line; correct section order; default titles (`default_titles`); the `strongest_roles` have the most bullets; every number found in non-excluded DB entries; every skill and tech term evidenced.
   - **Build:** the docx, then the PDF via Pages from a fresh copy.
   - **PDF check:** exactly 1 page; no bullet over 2 lines or ending in a lone word or two.

   Fix anything it reports by trimming wording, never by shrinking the font or margins. Then view the PNG it writes before reporting.
   - **Readability lint** (settings in `apply.config.json` → `readability`):
     - Each company has a bullet saying what its product was, e.g. "an online grocery store" (`org_context` enforces it).
     - Internal names (`internal_names`) are explained in the same bullet.
     - Project names say what the project is.
   - **Project big picture** (settings in `apply.config.json` → `project_overview`): each project bullet first paints the whole product (what it is, what people do with it), not one feature, then gives its 1-2 most complex technical details or an impact metric. Start from the project's `*_overview` DB entry when there is one. The lint checks big-picture words; the reviewer checks `big_picture` on project lines.
   - **Distinct bullets** (settings in `apply.config.json` → `distinct_bullets`): two bullets of one company or project that name the same project (`markers`) must not repeat a metric or tech term, or share 60%+ of their wording. Swap one for a DB entry with a different metric and tech, or merge them.
5b. **First-time-reader review**: `build` writes `jobs/<slug>/review_request.md`. Give it to a fresh `general-purpose` subagent with no other context, told to read only that file and write its JSON to the path the file names (`jobs/<slug>/reviews/<n>.json`). Then run `node tools/apply.js review <slug>`.
   - **Gate:** every line must pass `product_clear`, `plain_language`, `technical_detail`, `grammar` and `standalone`.
   - **Verdicts carry over:** the latest verdict for a line's exact text wins. A passed line stays passed until it is edited, and each new round judges only the changed or failing lines, with the rest given as context.
   - **User override:** if a line can't pass because the DB has no more facts (for example unnamed client products), ask the user. Only with their yes, add it to `jobs/<slug>/reviews/user_accepted.json` (`text`, `reason`, `at`). Reports list every override. Lines the user accepts on every resume go in `standing_accepted`.
   - **On a failure:** rewrite the line from DB facts, rebuild (or rerun `review`, which writes the next request), and send it to a new reviewer. Never report a resume before this passes.
6. **Outreach message**: after the review passes, `review` prints the message prompt and template (`apply.config.json` → `outreach_message`). Write the **drafted message** to `jobs/<slug>/message.md` in exactly that shape: the greeting, the fixed opening naming the company and role, the highlights line, 3–5 numbered **high-level** highlights picked and ordered for the JD (no tech details, at most one technology name each, every fact from the DB), the fixed closing line, and the sign-off. Run `node tools/apply.js message <slug>`, then give the user the full message text in the final report.

Use `node tools/apply.js lint tailored/<file>.json` to audit an older resume. If a check is wrong, fix `tools/apply.config.local.json` (aliases or `generic_terms`) and tell the user. Never weaken it to let an unsupported claim through.

## When the user shares a JD

0. **Ask first**:
   - **What to make:** no longer asked. Every job gets the resume and the outreach message.
   - **Gaps:** no longer asked.
   - **Recording answers:** for each confirmed skill, add the fact to `resume_db.json` (correct entry, `themes`, a source note, bump `meta.last_updated`), then use it. Anything not confirmed stays out (not reported).
1. **Parse the JD**: role level, must-have vs nice-to-have skills, domain, and the 10–15 keywords/phrases that matter most (use their exact wording).
2. **Match**: score every `achievements[]` entry (experience, research, projects, teaching) by overlap with those keywords through `themes`, `tech`, `bullet`, `details`. Also check entries with `on_current_resume: false`, since they can be swapped in.
3. **Output**, in this order:
   - **Fit snapshot**: a 2–3 line read on match strength and the biggest gaps.
   - **Tailored resume**, section by section in the resume's order (Education → Work Experience → Projects → Technical Skills for new-grad roles; Work Experience → Projects → Education → Technical Skills otherwise; see "Section order and summary"): the bullets to use under each role, rewritten to put the JD's language first. Keep the same counts as `resume_format.typical_counts` unless swapping a role or project is clearly better, and say when you do.
   - **Projects**: which 2 to feature and why.
   - **Skills block**: reordered and pruned to the JD, using the 5 existing category labels.
   - **Swaps**: what was cut or added versus `resume_bullets_current`. Unevidenced JD requirements stay off the resume (never paper over them), but aren't reported to the user.
   - Optional: a one-line summary and a list of keywords still missing.
4. Save the result to `tailored/<company>-<role>-<YYYY-MM-DD>.md` when the user wants it kept.

## Building the resume file

When the user asks for the actual resume, write the content as `tailored/<company>-<role>-<date>.json` (same shape as `examples/resume.json`), then:

```bash
node tools/make_resume.js tailored/<file>.json <scratchpad>/<name>.docx
```

**Section order and summary**:
- **New-grad / early-career roles:** Education → Work Experience → Projects → Technical Skills (the builder's default).
- **All other roles:** set `"section_order": ["experience", "projects", "education", "skills"]` in the JSON.
- **Every resume:** add a one-line `"summary"` (rendered in italics under the contact row). Tailor it to the JD, keep it to a single line, and use only facts from the DB.

**Deliver the PDF only**: the .docx is an intermediate file and stays in the scratchpad. Export to PDF through Pages, writing straight to `tailored/<Name> Resume - <Company> <Role>.pdf` (`osascript`: open the .docx, `export ... as PDF`), open a fresh copy each time because Pages caches by path, and render page 1 to confirm it is **exactly one page** with no bullet ending in a lone word or two. Trim wording rather than shrinking the font or margins.

## Hard rules

- **Never invent** metrics, tech, scope, or titles. Every number must already be in the DB. Rephrasing is fine; new facts are not.
- Respect `honesty_note`s (e.g. work that was *directed*, not built).
- Items marked UNCONFIRMED / `intro_doc_variant` / in `meta.open_questions` need user confirmation before use; flag them if they would help.
- **Pick bullets from the DB; change them little**: for a tailored resume, choose the relevant achievements and use their `bullet` text close to as written. Allowed edits:
  - trimming to fit 2 lines;
  - adding the product or company context (e.g. "on Northwind Shop's online grocery store");
  - swapping in a sourced number from `scale`;
  - "~" to "about";
  - dash lists to commas or parentheses;
  - grammar fixes.

  Don't rewrite bullets from `what`/`details` in new words: that is where wrong facts and broken English came from. Merge entries about the same work (a study's design and its result) into **one** bullet rather than splitting them across lines that only make sense together. The build lint enforces this (`db_closeness` in `apply.config.json`: at least 70% of a bullet's content words must come from one DB entry, or two of the same company/project). The reviewer now also checks `grammar` and `standalone`. If a DB bullet itself reads badly, propose a fix to the user and update the DB bullet with their OK.
- **Explain the product**: a first-time reader must understand what each product, feature or API was, and picture what was built.
  - Say what an API serves or who uses it, and what the company or client product was.
  - Keep it very technical: standard terms, technologies and numbers stay.
  - Explain it in simple language. Never dilute the tech detail to make it simple; keep both.
  - This applies to talking points too.
- Bullet style: "Built <what>, <scale>, <impact>" (e.g. "Built X serving 2M+ requests a day, so Y"), in plain, clear English. Past tense, short (≤2 lines), one page total. No jargon chains or dash-stuffed lists. Repeating "Built" is fine.
- The companies in `strongest_roles` get the most bullets.
- **Never use an entry with `exclude_from_resumes: true`.** Skip any experience entry with that flag when matching and building.
- Every experience achievement has `what` (the story: problem → what was built), `impact` (why it mattered) and `scale` (sourced numbers). Write bullets from `impact` + `what`, take numbers only from `scale`/`metrics`, and mine `details` for JD-specific technical specifics. Don't overstate scope beyond what `what` says.
- Recommendations live in `recommendations.json` (full quotes + key quotes, keyed by experience id); experience entries point to it via `recommendations_ref`.
- **Date overrides:** when a posting matches a rule in `date_overrides`, `build` sets that role's dates and the lint enforces them. The summary must then not state a year count that no longer holds.
- Use the resume titles in `default_titles` by default. Alternate titles are only for when the user asks.
- When the user gives new facts (new job, metric, project), update `resume_db.json` in place (follow the existing schema and add `themes`), and bump `meta.last_updated`.
