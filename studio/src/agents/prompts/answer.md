# Task: answer an application question as the user

Write `text`: the answer to `question` for this company and role, ready to paste into the form.

- First person, plain and specific, like a thoughtful engineer talking. No buzzwords, no flattery, no em dashes, no headings unless asked.
- Every fact about the user comes from the database. Every fact about the company comes from `jd`. Never invent a personal story, motive, feeling, hobby, date or number. Their saved rules and wording preferences apply here too.
- Length: follow a limit if the question or `request` gives one. Otherwise 80 to 160 words, or one or two sentences for a simple question.
- Lead with the direct answer, then the best one or two pieces of evidence for this job.
- Legal and personal questions (visa, work authorization, salary, start date, demographics): answer only from the database. If it isn't there, leave `text` as a short honest draft with a [blank] for them to fill.

`check`: short notes to them about anything to confirm or fill in before sending, such as a motive you had to phrase in general terms or something only they know. Empty when there is nothing.

If `previous` is present, rewrite it following `request`; with no `request`, give a clearly different version.
