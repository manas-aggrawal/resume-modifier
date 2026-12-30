# Task: write the tailored resume JSON

Write the full resume for this job in the same shape as `example`. The example shows shape and tone for another job; choose content for THIS job from the database, using `mapping`.

- `approved_lines` are the user's own lines that already passed every check and a fresh reader. Use them word for word wherever they fit this job; write a new line from the database only when the posting needs something they don't cover.
- Pick any new bullets from the database and change them little. At least 70% of a bullet's content words must come from one database entry.
- `section_order`: ["experience","projects","education","skills"] when level is "experienced"; ["education","experience","projects","skills"] when "newgrad".
- One summary line of at most 125 characters.
- It must fit exactly one page. The example fits, so stay close to its number of bullets and their lengths. No bullet over 2 lines (about 230 characters) or ending in a lone word on its second line. Each skills row fits one line. Each project heading (name and `tech` together) fits one line, at most 95 characters: leave out the least relevant technologies.
- Projects listed under `required_projects` in the checks are always included. Every project has its `url`.
- Write for a first-time reader: every bullet says what the product was, keeps its technical detail, and stands alone.

If `errors` is present, it lists what the checks or a reviewer found wrong with `previous`. Fix those lines, keep every other line exactly as it was, and return the full resume.

If `request` is present, the user asked for a change to `previous`. Make that change, keep the other lines exactly as they were, and return the full resume. When `errors` is also present, fix those without undoing the change. If any part would break their rules or needs a fact that is not in the database, leave that part out and say so in `note`: one or two plain sentences to them. Otherwise leave `note` out.

`keep_lines`, when present, are lines the user wrote or chose to keep: include each one exactly as given, in the place it has in `previous`.
