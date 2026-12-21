---
name: dq-report
description: Produce the data quality report of a Semarchy data product for its owner, in a fixed and repeatable format — fixed profiling checks declared in a configuration (proposed from a catalog of MDM check types, cross-field and cross-entity consistency included, when none is defined), audited by specialised subagents in parallel, findings checked against the governance rules in force, one template — then serve it with one button per recommended ticket that pushes it to the team's ticketing system (GitHub, Jira, or copy). Use whenever a data quality report, audit or profiling of a data product's source or loaded data is asked for its owner. Asks for the tenant, data locations, MCP servers and ticketing system when they are not known yet.
metadata:
  domain: quality
  group: quality
---


# Data quality report

The report always has the same shape and the same numbers for the same data. You do not write HTML
and you do not count records yourself: a fixed profiling script counts, you read the counts and the
governance rules and write the business reading, a check refuses anything incomplete, and one
template renders the page and the tickets. **Never create the tickets yourself**: the owner pushes
them from the report.

`<plugin>` is the folder two levels above this file (the sdp-dq-report plugin). Tools, run from the
project root: `node <plugin>/tools/<script>` — `profile.mjs`, `build.mjs`, `contribute.mjs`,
`serve.mjs`, `toolkit-config.mjs`, template `profile-config.example.json`; check types:
[references/check-catalog.md](references/check-catalog.md); auditor subagent `dq-auditor` of this
plugin (`sdp-dq-report:dq-auditor`).

Works alone or with the other SDP plugins: with the GovernanceRules data location known
(sdp-governance), findings are checked against the rules in force and governance gaps can be sent;
with the ReferenceData data location known (sdp-reference-data), reference checks use its code sets
and mappings and missing ones can be sent. Without them the report still runs: rule codes are not
checked (every finding says `rules: []`) and no contribution is offered.

Before anything: `node <plugin>/tools/toolkit-config.mjs doctor dq-report` (node, `sem` sign-in when
a tenant is used, `gh` for GitHub tickets) and fix what it reports with the user.

## Docs (on demand)
- Check types and how to write them: [check-catalog](references/check-catalog.md).
- The auditor's instructions (also when you audit a family yourself): `<plugin>/agents/dq-auditor.md`.

## Decide
- **Where the audit runs.** The audit takes many steps; each one re-reads the whole conversation.
  When the conversation already holds other work (a design, an earlier skill), or
  whenever the agent can launch subagents, run the script steps in the `sdp-dq-report:dq-audit-runner`
  agent (fresh context) and keep only its summaries here. The flow: § 0 (context) here; the runner
  in mode `propose` when there is no configuration, its table shown to the user; the runner in mode
  `prepare` (§ 1, § 2) with their decisions; **here**, in one message, one `sdp-dq-report:dq-auditor`
  per family it returned (§ 3, in parallel: a subagent cannot launch subagents, so only this session
  can); the runner in mode `finish` (findings.json, § 4); then § 5 (serve) and § 6 here. The runner's
  mode `audit` does all of it alone, family after family, for a host that runs only one subagent at a
  time. Do the steps yourself only when no subagent can be launched. Either way, never read
  `inventory.json`, `profile.json` or `rules.json` whole: the scripts print summaries.
- **No profile configuration** (`<DP folder>/dq-report/profile-config.json`): propose the checks first,
  with the user: [propose-checks](references/recipes/propose-checks.md). With one, it is fixed: two
  reports compare.
- **Families**: only the families whose findings counted records are read (the build fills the
  others), one `dq-auditor` per such family, all launched in one message, whatever their number.
  Without subagents, audit them yourself, one after the other.
- **GovernanceRules known**: findings cite the rules in force, gaps can be sent. **ReferenceData
  known**: reference checks read its code sets and mappings, missing ones can be sent; offline
  `format` / `allowed-values` checks on a code-set field (country, currency...) are proposed as
  `reference` checks instead ([propose-checks](references/recipes/propose-checks.md) step 5,
  also for an existing configuration when `profile.mjs` warns). Neither:
  `rules: []` everywhere, no contribution.
- **Tickets**: `ticketing.system` (github, jira, none) decides the report's buttons.

## Recipes
Read the recipe of the step you are in, before doing it; every one is part of this skill.

| Recipe | Read it |
|---|---|
| [context](references/recipes/context.md) | first, every time (§ 0) |
| [propose-checks](references/recipes/propose-checks.md) | no profile configuration yet (§ 0b) |
| [profile-and-rules](references/recipes/profile-and-rules.md) | to profile and read the rules in force (§ 1, § 2) |
| [read-findings](references/recipes/read-findings.md) | once the profile is done (§ 3) |
| [render-and-share](references/recipes/render-and-share.md) | to build and serve the report (§ 4, § 5) |
| [contributions](references/recipes/contributions.md) | the report proposes contributions, or the user asks to send them (§ 6) |
| [implement-tickets](references/recipes/implement-tickets.md) | after the owner kept tickets (§ 7) |

## What refuses
- `build.mjs` refuses (exit 1, with the list) a missing finding, a rule not in force, a ticket with no
  finding or a finding with no ticket, a title without its prefix, a count that differs from the
  profile. Fix `findings.json` and run it again until `OK`.
- `contribute.mjs --push` without `--yes` only prints what would be sent.
- `toolkit-config.mjs check` reports what the context misses: ask the user, never guess.

## Until the product checks it
- You never count: `profile.mjs` counts, you read. Never edit `profile.json`, `report.html` or `issues/`.
- Never create the tickets: the owner pushes them from the report.
- Never send contributions yourself: say how many of each the report proposes and leave the decision
  to the owner ([contributions](references/recipes/contributions.md)).
- One ticket per finding; never add a rule the report did not show or the owner did not keep.
- Never ask for or write a token, password or API key.
## Known limits, not false findings

Duplicates are found on the keys of the configuration only (identifiers, then composite keys): do
not claim name matching finds more unless a check says so.

## Done when
- `build.mjs` printed `OK`; the report is served and its URL given, with the five-line answer
  (records, real records after duplicates, the top three risks, the owner pushes the tickets).
- The contributions the report proposes are counted for the owner, not sent.
