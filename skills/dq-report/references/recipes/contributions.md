# Contributions

Recipe of the dq-report skill ([SKILL.md](../../SKILL.md)). Read it when the report proposes mappings, codes, requests or rules, and when the owner asks to send them. Section numbers are those the rest of the skill cites.

## 6. Contributions: what is missing in the reference data and the governance rules

`build.mjs` also writes `contributions/*.json` (with `contribute.mjs`), shown in a *Contributions*
section of the report, one card and one button per contribution:

| File | Sent to | From | Reviewed in |
|---|---|---|---|
| `reference-mappings` | ReferenceData `SourceCodeMapping`, Status PROPOSED | unresolved values of `reference` checks with a `mapping.codeSet` and a suggestion (alias, code or `matchOn` attribute) | Mapping review |
| `reference-codes` | ReferenceData code set entity (`Country`, `Currency`...), Status PROPOSED | missing codes for which an auditor proposes the code and its name (`proposedCode`, `proposedLabel`) | change workflow of the code set (Country change...) |
| `reference-requests` | ReferenceData `ReferenceDataRequest`, Status SUBMITTED | unresolved values with no suggestion and no proposed code, retired codes, other requests of the auditors | Contribution review |
| `governance-rules` | GovernanceRules `GovernanceRule`, LifecycleStatus IN_REVIEW | gaps for which an auditor writes the rule (`rule`) | Rule review: the steward, in "Prepare the review request", adds the scope (domain, attribute type) and submits; the owner approves |
| `governance-gaps` | GovernanceRules `GovernanceGapRequest`, Status SUBMITTED | findings with `rules: []` and no rule written; `contributions.governance` of the auditors | Contribution review |

- **The contribution is the object itself whenever it can be** (option a): a proposed code or rule
  is created as a record waiting for approval, like a mapping, so approving it creates it. A request
  (option b) is kept for what is not a record yet: no sure code, a retired code, an unclear rule.
  Proposed codes and rules stay invisible to consumers (named queries and copies read ACTIVE or
  APPROVED only). A proposed code or rule is never sent over an existing one (409-like note).
  A proposed rule is skipped only when GovernanceRules already holds the **same rule** (same title
  or statement, any status, any code). A different rule whose code is taken (another report sent
  DQ-105 first, still IN_REVIEW) is sent under the next free code of the referential, all statuses
  counted, and the push says so (`renumbered`): both rules land in review.

- A source value already mapped (ACTIVE) is resolved, not a finding; one already proposed or
  refused (PROPOSED, RETIRED) is never proposed again.
- The **owner** sends: the button asks for confirmation, then loads only the new keys (existing
  requests and mappings are read first, never overwritten) with the job CONTRIBUTION_INTAKE,
  publisher DQAUDIT and the token of `sem auth token`. The user needs the `ReferenceDataContributor`
  or `GovernanceContributor` role (or a steward role). `serve.mjs --dry-run` prints the load.
- **One decision at a time**: each request and each gap is sent alone, from its own button, so the
  owner accepts or leaves each one. Only mappings are grouped, by source system and code set (one
  card = one nomenclature of one source system). Mappings and
  missing codes are grouped by code set: a value with no code and no suggestion (labels of
  `<Entity>Translation` included) is one MISSING_CODE request per code set and value, all source
  systems listed. `Subject` is the code set code (COUNTRY). Trim and upper case are allowed
  normalisations: `eur` is EUR, not a finding. A check that found nothing (count 0) sends no governance gap.
- Each push is logged on the console of `serve.mjs` (item, HTTP status, load, landed), and a failure
  shows on its button. Check the tenant before reporting that a contribution was sent.
- A mapping is sent only for a source system of the ReferenceData `SourceSystem` code set: an
  unknown one is rejected by ReferenceData silently, so the push refuses it (409, `notSent`) and
  says to request the source system first. The reference checks need the real source system codes
  (`sourceSystem` of the profile configuration), not publisher codes.
- After a send, the push counts what landed in the target (up to 2 minutes): 207 with `missing`
  means some records were sent but rejected or not yet certified. Report it, never resend blindly.
- Never send contributions yourself: say how many of each the report proposes and leave the
  decision to the owner. Without a tenant, `node <plugin>/tools/contribute.mjs --dir <output>
  --push <name>` lists the items; `--item <id>` without `--yes` is a dry run of one.
  An item of mappings holds every value of one source system and code set; when the owner decides
  on one value only, add `--only <source value>` (or the code, or the full key) to send that record
  alone; the others stay to be decided. The report's buttons send whole items.
- The completed batch of CONTRIBUTION_INTAKE starts the review workflows; if no task appears (not
  yet proven after a REST load), the steward starts the review from the *Contributions* folder.
