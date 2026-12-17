# Tutorial: audit supplier files, read the report, push a ticket, send a contribution

This walkthrough uses the demo data of this repository, two fictional supplier exports in
[examples/supplier-files](../examples/supplier-files). Allow about 20 minutes; the first report
comes in about 10.

You need the plugin installed (see the [README](../README.md#install)), Node.js 20 or later, and,
for step 6, a sandbox tenant with `sem` signed in to that tenant (`toolkit-config.mjs doctor
dq-report` reports a `sem` profile that points to another tenant). Every command below is run by the skill
for you; they are shown so you know what happens and can rerun one yourself. `<plugin>` is the
folder where Claude Code installed the plugin.

## 1. Prepare a project folder

```bash
mkdir supplier-audit && cd supplier-audit
mkdir sources
cp <this repository>/examples/supplier-files/*.csv sources/
git init          # optional, but the report folder is easier to compare between runs
claude
```

## 2. Ask for the report

In Claude Code:

> Produce the data quality report of the supplier files in sources/, for a data product named
> Supplier. Tickets: none.

The skill first runs `node <plugin>/tools/toolkit-config.mjs doctor dq-report` and
`check dq-report --data-product Supplier`, then asks, in one round, for what the project context
`sdp-toolkit.config.json` does not hold yet:

| Question | Answer for this tutorial |
|---|---|
| Folder of the data product | `.` (this folder; the profile configuration goes in `dq-report/`) |
| Data location where it is deployed for test | the name of the sandbox data location you will use, for example `SUPPLIER_DEV`; only the files are profiled in this tutorial |
| Tenant URL | your sandbox tenant, `https://<tenant>.semarchy.net` |
| Ticketing system | `none` (the report shows each ticket to copy); `github` or `jira` in step 5 |
| GovernanceRules, ReferenceData data locations | leave empty for now (step 6) |

Each answer is saved with `toolkit-config.mjs set`; see [configuration](configuration.md).

## 3. Approve the checks

There is no profile configuration yet, so the skill proposes one:

1. It reads the header of each file and writes `dq-report/profile-config.json` with the two
   sources (`ERP_FR`, separator `;`; `ERP_DE`, separator `,`) and the field mapping.
2. `node <plugin>/tools/profile.mjs --config dq-report/profile-config.json --inventory` writes the
   inventory: fill rates, distinct values, shapes per field.
3. One `dq-auditor` per family of checks proposes the checks of its family, in parallel.
4. You get one table (family, check, why, ticket). Keep, drop or add checks, then say yes.

The configuration is now fixed: the next report on the same files gives the same numbers.

## 4. Read the report

The skill profiles (`profile.mjs --config ...`), the auditors write the business reading of each
family, and `build.mjs --dir <output>` checks the result (`<output>` is the `output` folder of the
profile configuration, `output/dq-report` by default): it refuses a finding without a ticket, a
count that differs from the profile, or a ticket title without its prefix, until it prints `OK`.
It also refuses two tickets of the same type on the same field (or two matching tickets on the
same entity): they would become two validations or enrichers doing the same job. The auditor keeps
one, gives the other `ticket: none` and `seeAlso` naming the one kept, or writes `distinct` on one
of them to say why both are needed.
Then `serve.mjs --dir <output>` serves the report and the skill gives you the URL, by default
http://localhost:4173/, and a five-line answer: records, real records after duplicates, the top
three risks, and that you push the tickets.

In the report:

- each finding has a fixed id, a definition, a count, a few examples, its impact and the fix;
- duplicates are found on the keys of the configuration (identifiers, then composite keys);
- each recommended ticket has a card: type (validation, enrichment, matching, other), the rules it
  cites, a one-line summary.

Look for the findings you would expect in a supplier master: missing tax identifiers, malformed
IBANs or e-mails, countries and currencies that are not ISO codes, dates in two formats, the same
supplier in both ERPs.

## 5. Push a ticket

With `ticketing.system` set to `none`, the button shows the ticket's Markdown to copy. To create
real tickets, change the context and serve the report again:

```bash
node <plugin>/tools/toolkit-config.mjs set ticketing.system github
node <plugin>/tools/toolkit-config.mjs set ticketing.github.repo <owner>/<name>
node <plugin>/tools/serve.mjs --dir <output> --dry-run      # shows what would be created
node <plugin>/tools/serve.mjs --dir <output>
```

Click **Create the ticket in GitHub** on one card. The issue is created with your `gh` sign-in
and remembered (`issues/<name>.created.json`): a second click creates no duplicate. For Jira, set
`ticketing.jira.site`, `ticketing.jira.project` and the `JIRA_EMAIL` / `JIRA_API_TOKEN` environment
variables. Never let the agent create the tickets for you: the owner decides.

With the sdp-data-product plugin installed, ask Claude to implement a ticket you kept; each
validation cites the finding it comes from.

## 6. Send a contribution (with sdp-reference-data or sdp-governance)

Contributions need a ReferenceData or GovernanceRules data product on your tenant (see their
repositories). Give their data locations:

```bash
node <plugin>/tools/toolkit-config.mjs set referenceData.dataLocation REFERENCE_DATA
node <plugin>/tools/toolkit-config.mjs set governanceRules.dataLocation GOVERNANCE_RULES
```

and ask for the report again. With ReferenceData configured, the skill proposes to replace the
offline checks on the country and currency fields (`format`, `allowed-values`) with `reference`
checks that name the code set and the source systems (`profile.mjs` also prints a warning naming
them): accept them, or no mapping is proposed. Reference checks then resolve the country and
currency values through the governed code sets and the source code mappings of `ERP_FR` and
`ERP_DE`, and findings cite the governance rules in force. The report gets a *Contributions* section:

| Contribution | Lands in | As |
|---|---|---|
| reference-mappings | ReferenceData `SourceCodeMapping` | PROPOSED, reviewed in *Mapping review* |
| reference-codes | the code set (`Country`, `Currency`...) | PROPOSED, reviewed in the change workflow of the code set |
| reference-requests | `ReferenceDataRequest` | SUBMITTED |
| governance-rules | `GovernanceRule` | IN_REVIEW, reviewed in *Rule review* |
| governance-gaps | `GovernanceGapRequest` | SUBMITTED |

Click one button, read what will be sent, confirm. Only new keys are sent (existing mappings and
requests are never overwritten), through the job `CONTRIBUTION_INTAKE` with the publisher
`DQAUDIT`. You need the `ReferenceDataContributor` or `GovernanceContributor` role. The same can
be done from the command line, as a dry run first:

```bash
node <plugin>/tools/contribute.mjs --dir <output> --push reference-mappings            # lists the items
node <plugin>/tools/contribute.mjs --dir <output> --push reference-mappings --item <id> # dry run of one
node <plugin>/tools/contribute.mjs --dir <output> --push reference-mappings --item <id> --yes
```

A mappings item holds every unresolved value of one source system and code set. To send one
mapping only, add `--only <source value>` (for example `--only Kosovo`); the command lists the
values of each item when `--item` is left out. The other values stay to be decided.

The steward and the owner then review the proposals in the ReferenceData or GovernanceRules
application. Nothing becomes a standard code or a rule in force before their approval.

## What next

- Run the report again after a new export: same configuration, comparable numbers.
- Profile the loaded data instead of the files: add a source with `"format": "rest"` to the
  profile configuration (see `tools/profile-config.example.json`).
- Something failed: [troubleshooting](troubleshooting.md).
