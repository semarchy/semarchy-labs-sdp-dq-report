# Implement the kept tickets

Recipe of the dq-report skill ([SKILL.md](../../SKILL.md)). Read it after the owner has decided which tickets to keep. Section numbers are those the rest of the skill cites.

## 7. After the owner's decision: implement the kept tickets, then prove them

The report comes **before** the data quality rules of the model: the design implements the design
rules and defers the rules on the values: `DQ-*` validations, lists of values and the reference
data lookup (governance-check, "Design rules now, rules on the values after the audit"). The
reference checks of the audit read ReferenceData directly, so the gap of each coded field is
measured before any lookup exists. Once the owner has kept tickets:
1. **Validation tickets** become validations of the data product (sdp-design, sdp-validations): one
   per ticket, the scope the ticket says (rejected at load, or flagged on the golden record). Start
   from the ticket's **Validation spec**, not from its prose: `entity` and `attributes` say where
   (an attribute marked "not mapped" is found in the model), `condition` is the check as profiled, in
   the condition language of the [check catalog](../check-catalog.md) (sdp-semql writes the SemQL
   from it; never copy a regular expression without checking it against the attribute's normalised
   value), `records` and `bySource` are the counts the proof compares with. The validation's
   description ends with the spec's `description` line (`Rules: DQ-004, DQ-003. Check:
   iban-invalid.`), so that the proof (step 3) and governance-check §7 find it. Enrichment tickets go to sdp-enrichers,
   matching tickets to sdp-matching. A **reference** finding (codes not conform to a ReferenceData
   code set) is implemented with the lookup of the reference-data skill (§ 3, `lookup-bundle.mjs`),
   once the owner has sent its contributions (mappings, codes): the lookup then resolves what was
   approved and rejects the rest with its reason. Its ticket is an exception to "one validation per
   ticket": it is implemented by the generic validations of the lookup bundle
   (`<A>CodeSetMissing`, `<A>ValueMissing`, `<A>MappingMissing`), never by a new validation named
   after the ticket; the proof counts the records these validations reject. Never add a rule the report did not show or the
   owner did not keep.
2. Build, deploy and load again, with the owner's consent at each write; report the new
   implementations (governance-check §7) once that build is committed, so that the report names a
   commit, not a `-dirty` build.
3. **Prove each kept ticket on the new batch, not on the source files.** The source exports did not
   change, so profiling them again gives the same counts: that is expected, not a failed fix. The
   proof is the new load: for each validation, the records it rejected in the new batch (the
   integration batch and its errors, `sem dm data-locations integration-batches`, or the load
   errors), compared with the count of its finding. A loaded source (`format: rest`) read again
   still holds the masters of the earlier load: read it only once the data location has been
   reloaded from scratch.
4. Then profile and build the report again in the same output folder: `profile.mjs` keeps the
   previous profile (`profile.previous.json`) and the report shows each count with `(was N)` where it
   changed. Report which findings are now blocked at load (with the count of the batch), which
   stayed, and why (a flag on the golden record does not empty the source).
