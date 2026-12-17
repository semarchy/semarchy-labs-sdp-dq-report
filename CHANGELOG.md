# Changelog

All notable changes to this plugin. Versions follow the plugin version in
`.claude-plugin/plugin.json`.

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
