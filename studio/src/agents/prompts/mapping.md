# Task: map the job description to the career database

Return:
- `level`: "newgrad" only if the posting is a new-grad, early-career, campus, entry-level or associate role; otherwise "experienced".
- `points`: one entry per key requirement (usually 8 to 15).
  - `jd`: their exact wording, shortened if long.
  - `priority`: "must" or "nice".
  - `status`: "evidence" (backed by database entries), "confirmed" (listed in skills.user_confirmed) or "gap".
  - `db_refs`: real `id` values from the database. Required for "evidence", empty for "gap".
  - `use`: how it will appear on the resume. Empty for "gap".

If `errors` is present, it lists problems with `previous`; return a corrected full version.
