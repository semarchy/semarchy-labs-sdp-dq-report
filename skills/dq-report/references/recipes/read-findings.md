# Read the findings

Recipe of the dq-report skill ([SKILL.md](../../SKILL.md)). Read it once the profile is done: auditors, findings.json, tickets. Section numbers are those the rest of the skill cites.

## 3. Read the findings, with parallel auditors

`rules.json` is the file `build.mjs --write-rules` wrote in § 2 (`{ source, readAt, records: [{ Code,
Title, Statement, RequirementLevel, Category }] }`): the auditors and the build read that file, so
every reading uses the same rules. Never read it whole into the conversation: give its path.

**Only the findings that counted records need a reading.** A check with count 0 is filled by the
build ("nothing found", or "fixed" when the previous profile counted records): no auditor for a
family whose findings are all 0. Write a reading for a 0 finding only to propose a preventive
ticket the owner asked for.

Launch in **one message** one `dq-auditor` agent per family with findings, mode `read`, with its
finding ids, the output folder, the paths of `profile.json` and `rules.json`, and the data product
folder (`src/<DataProduct>`, so that it reads the validations the model already has). Each writes
`findings/<family>.json`: rules, impact, fix and ticket for every finding of its family, and a risk
ranking. Without subagents (or in the runner's mode `audit`), write the same fragments yourself,
family by family, following `<plugin>/agents/dq-auditor.md`.

**Assemble.** Then write `findings.json` yourself, with the file tool (not a heredoc), from the fragments and their
risk rankings. Do not restate counts or examples: they come from the profile. Shape:

```json
{
  "summary": ["3 to 5 short lines for a business reader"],
  "topRisks": [{"finding": "<finding id>", "text": "one or two sentences"}, "... exactly 3"],
  "findings": { "<id>": {"rules": [], "impact": "…", "fix": "…", "ticket": "…"}, "...": "only the findings no fragment covers" },
  "extraFindings (optional)": [
    {"id": "kebab-case", "title": "…", "evidence": "what you saw, with numbers",
     "rules": [], "impact": "…", "fix": "…", "ticket": "validation | enrichment | matching | none"}
  ],
  "tickets": {
    "<finding id, for each finding whose ticket is not none>": {
      "title": "[<type of the finding's ticket>] <DataProduct>: …", "summary": "one line on the button card",
      "expectedBehaviour": ["…"], "ownerCheck": ["what the owner opens in the application"]}
  }
}
```

The build merges `findings/*.json` into `findings` and `tickets`; a finding or a ticket written twice
is refused. **One ticket per finding**: each is one decision of the owner (keep it or not), pushed
alone, and implemented alone in § 7; never group several findings in one ticket. The auditors write
the tickets of their own findings in their fragment.

Usual ticket mapping: codes written differently from the reference code sets are **enrichment**
(translate to the standard code); invalid identifiers, test records, records in countries not
approved, records with no identifier, cross-field inconsistencies, orphans and cardinality breaks
are **validation**; duplicates and their conflicts are
**matching**; an unregistered source system is a governance gap with no ticket. Use
`extraFindings` only for something the profile does not cover (for example, no rule says how to
treat test records).

**A ticket asks for a change of the data product, nothing else.** Before giving a finding a ticket,
read the objects of `src/<DataProduct>` it concerns. When the data product already does what the
finding calls for (a validation that rejects exactly these records, an enricher that already
translates these values, match rules that already merge these duplicates), the ticket is `none`:
the fix says what to correct at the source, and names the object that already catches it. When that
object is missing, does not catch these records (a validation that never fires, a value it lets
through) or does the wrong thing, the finding has a ticket that says what to change in it.
