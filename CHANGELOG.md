# Changelog

All notable changes to this plugin. Versions follow the plugin version in
`.claude-plugin/plugin.json`.

## [0.5.4] - 2026-12-22

- Validation tickets carry a **Validation spec** (issue #6): the check id, entity, model attributes,
  business meaning, the condition as profiled (tool-neutral, no SemQL), the counts, the rules, and
  the description line the validation must end with (`Rules: ... Check: <id>.`). The
  implement-tickets recipe starts from it; SEML and SemQL stay with sdp-data-product.
- Profile configuration: optional `"attributes"` (source field -> `Entity.Attribute`), proposed when
  the model exists; `profile.json` keeps each check as declared (`check`) and the attributes.

## [0.5.3] - 2026-12-22

- Profile: `cardinality` and `temporal` checks declare the fields their `where` reads (and, for
  `cardinality`, the children fields, as `<ChildEntity>.<field>`). A source without such a column
  is left out of the count and listed in the finding's `notRead`, instead of being counted as if
  the condition held; with `sameSource`, the parents of that source are left out too.

## [0.5.2] - 2026-12-22

- README, Prerequisites: tested with Claude Code in full agent sessions; other agents have not
  been tested.

## [0.5.1] - 2026-12-22

Rehearsal of the Semarchy Labs session of 6 January 2027.

- `contribute.mjs`: two different rules proposed by two reports both got DQ-105 (numbered against
  the rules in force only) and the second was skipped as "already there". A proposed rule is now
  skipped only when GovernanceRules holds the same rule (same title or statement, any status, any
  code); a different rule whose code is taken is sent under the next free code of the referential,
  every status counted (IN_REVIEW, rejected, retired), and the push says so (`renumbered`, note).
  Both rules land in review.
- `profile.mjs`: a field of a source may be a list of columns, the first non-empty wins
  (`"id": ["SrcSupplierId", "SrcVendorCode"]`), so that the golden records read for the uniqueness
  checks show the source key of either ERP instead of an empty id.

## [0.5.0] - 2026-12-22

- Referentials on another tenant: the optional keys `referentials.url` and `referentials.semProfile`
  of `sdp-toolkit.config.json` point to the tenant of GovernanceRules and ReferenceData when it is
  not `tenant.url`. The rules in force (`build.mjs --write-rules`), the ReferenceData reads of `profile.mjs` and the contributions (`contribute.mjs`) go there; the records of the data product stay on `tenant.url`.
- Every `sem` call passes `-p <profile>`: `tenant.semProfile` for the data products,
  `referentials.semProfile` for the referentials, so that no one has to switch the active profile.
  Without these keys, nothing changes (one tenant, the active profile).
- `toolkit-config.mjs doctor` checks each profile against its URL, and the data locations and roles
  on their own tenant.

## [0.4.4] - 2026-12-21

- Semarchy Labs banner at the top of the README.
- Same version for the three plugins of the December 2026 Labs release (sdp-governance,
  sdp-reference-data, sdp-dq-report).

## [0.4.3] - 2026-12-18

- Agent `dq-auditor`: a finding cites a rule only when its statement requires what the finding
  checks; a nearby rule on the same attribute (its format, its duplicates) is not coverage, and the
  auditor writes the missing rule instead. Seen in a demo recording: a VAT prefix vs country finding
  cited the format and duplicates rules, so no rule was proposed.

## [0.4.2] - 2026-12-18

Second rehearsal of the simple supplier demo.

- The auditors run in parallel again: the agent `dq-audit-runner` has the modes `prepare` (profile
  and rules; returns the families with findings) and `finish` (findings.json and build), and the
  skill launches one `dq-auditor` per family with findings, in one message, between them (a
  subagent cannot launch subagents). Mode `audit` stays as the one-agent fallback. The `propose`
  table is one line per family.
- A proposed governance rule carries its implementation pattern (`implementationPattern` of the
  auditor, else the ticket type of its finding), so that the design after its review knows how to
  implement it.
- `serve.mjs`: when the port is taken by a report server of the same folder, it says so and exits
  0; of another folder, it names the folder and the process.
- `toolkit-config.mjs`: `doctor` and `check` accept the plugin name (`sdp-dq-report`) and refuse an
  unknown skill in one line; the sign-in line no longer warns that the token expires in minutes
  (sem renews it at each call).
- Recipe `implement-tickets`: the implementations are reported once the build is committed.

## [0.4.1] - 2026-12-18

Fixes and cost reductions found in the rehearsal of the simple supplier demo.

- Agent `dq-audit-runner`: runs the audit (proposal, profile, rules, reading, build) in a fresh
  context and returns a short summary, so that a long design conversation is not re-read at every
  step of the audit. The skill delegates to it whenever it can launch subagents.
- Agent `dq-auditor` runs on Sonnet; only the families whose findings counted records are read. A
  check that found nothing is filled by `build.mjs` ("nothing found", or "fixed" with the previous
  count).
- `build.mjs --write-rules` writes a compact `rules.json` (code, title, statement, requirement
  level, category).
- `profile.mjs`: uniqueness checks on loaded data read the golden records even when the source is
  filtered on its publisher (it failed with HTTP 400, and the workaround kept counting duplicates
  after the merge); `validIf` on a duplicates key checks only the key part its format check reads;
  profiling the same records again keeps the previous profile the report compares with.
- `serve.mjs` stops with an error when the port is busy (it ended with exit 0 while an older server
  kept serving an older report).
- A matching ticket states survivorship only when a rule or a field of the data decides it.

## [0.4.0] - 2026-12-17

First public release as a Semarchy Labs project.

- Skill `dq-report`: a data quality report of a Semarchy data product for its owner, in a fixed
  format. Checks are proposed from a catalog of MDM check types (completeness, validity, reference,
  consistency, cross-entity, uniqueness, temporal, source), fixed in a profile configuration, and
  counted by a script, so two reports on the same data give the same numbers.
- Agent `dq-auditor`: one auditor per family of checks, run in parallel.
- `profile.mjs`, `build.mjs`, `serve.mjs`: profiling of CSV or JSON exports or of loaded data,
  checked rendering, and a local page with one button per recommended ticket (GitHub, Jira or copy).
- `contribute.mjs`: optional contributions of missing reference data (mappings, codes, requests)
  and governance rules, sent as records waiting for review.
- Demo data: two fictional supplier exports in `examples/supplier-files`.
- When ReferenceData is configured, code-set fields are checked against it (`reference` checks),
  so missing mappings are proposed.
- `contribute.mjs --item <id> --only <value>` sends a single record of an item.
- Every tenant call first checks the active `sem` profile against `tenant.url`; HTTP errors print
  one line.
- A check limited to some sources no longer reports the other sources as not read.
