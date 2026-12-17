# Check, render and share

Recipe of the dq-report skill ([SKILL.md](../../SKILL.md)). Read it to build the report and serve it to the owner. Section numbers are those the rest of the skill cites.

## 4. Check and render

```
node <plugin>/tools/build.mjs --dir <output folder>
```

It refuses (exit 1, with the list) a missing finding, a rule code that is not in force, a ticket
with no finding or a finding with no ticket, a title without its prefix, or a count that differs
from the profile. Fix `findings.json` and run it again until it prints `OK`. It writes
`report.html` and `issues/<finding id>.md`. Never edit them by hand.

## 5. Share

Start the server in the background and give the URL:

```
node <plugin>/tools/serve.mjs --dir <output folder>
```

The *Contributions* buttons are described in §6.

A server started in the agent's background stops at the agent's background-task limit (2 hours in
Claude Code; a test run lost it in the middle of the review). For a review longer than a few minutes,
give the user the command to run in their own terminal (from the project root, so that
`sdp-toolkit.config.json` is found) and let them stop it with Ctrl+C. Before a long review, check the
sign-in lifetime (`toolkit-config.mjs doctor dq-report`): an expired sign-in makes every send fail
with "run `sem auth login`, then retry"; nothing is sent, and the same button can be used again.

http://localhost:4173/ — the buttons follow `ticketing.system`: *Create the ticket in GitHub* (gh
CLI), *Create the ticket in Jira* (REST API, the user's own credentials), or *Copy the ticket*.
Add `--dry-run` to show what would be created. Then answer in five lines: records, real records
after duplicates, the top three risks, and that the owner pushes the tickets from the report.
