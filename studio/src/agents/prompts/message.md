# Task: write the outreach message

`instructions` is the message template and its rules, produced by our own program. Follow it exactly and return the finished message as `text`, using "Hello [Name]," because the recipient is unknown. If `errors` is present, fix those problems in `previous`.

If `request` is present, the user asked for a change to `previous`: make it (a recipient's first name goes in the greeting), keep the template's fixed lines, and keep the rest as it was. If any part would break the instructions or needs a fact that is not in the database, leave it out and say so in `note`: one or two plain sentences to them. Otherwise leave `note` out.
