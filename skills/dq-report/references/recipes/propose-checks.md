# Propose the checks

Recipe of the dq-report skill ([SKILL.md](../../SKILL.md)). Read it when the data product has no profile configuration yet. Section numbers are those the rest of the skill cites.

## 0b. Propose the checks (no configuration yet), with parallel auditors

1. **Sources.** Ask where the source exports are, or whether to profile the records loaded in the
   data location (source `"format": "rest"`), and which entities they hold (main entity, children
   such as contacts or addresses, a parent such as a group). Read the first lines of each file (in a
   blind run, or when the user asks not to read the values: the header line only, then the shapes of
   `--inventory --no-values`) and write `profile-config.json` with the `sources` only (field mapping to plain names, `entity` on
   every source that does not feed the main entity) and `"checks": []`. When both the exports and the
   loaded records are profiled, the REST source gets its own `entity` (`Loaded<Entity>`, `restEntity`
   naming the entity it reads): the loaded records are copies of the exported ones, and one entity
   counts every record twice.
2. **Inventory.** `node <plugin>/tools/profile.mjs --config <config> --inventory` writes
   `inventory.json` (fill rates, distinct and top values, shapes, samples per entity and field).
3. **One auditor per family, in parallel.** In **one message**, launch one `sdp-dq-report:dq-auditor` agent
   per family that the data allows, mode `propose`: completeness,
   validity, reference (only when a ReferenceData data location is known), consistency,
   cross-entity (only with two entities or more, or a self-reference), uniqueness, temporal, source.
   Give each one: its family, mode, the output folder, the data product and what it is about, the
   ReferenceData code sets known, and the catalog path
   `<plugin>/skills/dq-report/references/check-catalog.md`. Reuse what the other skills already
   produced, do not derive it again: when `output/governance-checklist.md` (governance-check) exists,
   give its path to the auditors with `rules.json` (classification of the attributes, rules in scope).
   A quick profile written earlier by another skill (`output/profile-loaded.md`) is replaced by the
   profile of this skill: no need to give it. Each writes `proposals/<family>.json`.
   With fewer than three families or under 20 fields, or when the agent cannot launch subagents (an
   agent other than Claude Code), do it yourself, one family after the other, following
   `<plugin>/agents/dq-auditor.md` as your instructions for each family.
4. **Choose with the user.** Merge the proposals (unique ids, keep `duplicates` before
   `duplicate-conflicts`; across families, two checks on the same field that catch the same records
   for the same reason become one, and checks for different reasons stay apart: placeholder name and
   test record are two; ask the auditors only for counts and ids, never record values), show one table — family, check, why, ticket — plus the `notPossible` gaps,
   and let the user keep, drop or add (AskUserQuestion, multiSelect, per family when long). Write the
   kept checks into `profile-config.json` (drop the `why` field) and get a yes before the first run.
   When the data product model exists under `src/`, also write `"attributes"`: each source field a
   kept check reads, mapped to the attribute of the model it lands in (`"iban": "Supplier.Iban"`, the
   attribute a validation would check). Leave out a field you cannot map with certainty: the ticket
   then says it is not mapped and the implementer finds it.
5. **Reference data replaces offline code checks.** When ReferenceData is configured
   (`referenceData.dataLocation` set), a `format` or `allowed-values` check on a field that a
   ReferenceData code set governs (country, currency, language, unit of measure...) finds the bad
   values but proposes nothing. Propose to replace each one with a `reference` check on the same
   field: `referenceEntity` (Country, Currency...) and `mapping: { "codeSet": "<CODE SET>",
   "sourceSystems": { "<source name>": "<SourceSystem code>" } }` (shape in
   [check-catalog](../check-catalog.md) § 3), so that the unresolved values become proposed mappings
   and reference data requests. Keep the offline check only when the user says so (no code set for
   that field). The same applies to an existing configuration once ReferenceData becomes known:
   `profile.mjs` prints a warning naming those checks; propose the replacement to the user before the
   run (the configuration is fixed otherwise, so say that the next report will not compare on them).
