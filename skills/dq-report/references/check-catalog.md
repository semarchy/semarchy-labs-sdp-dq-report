# Catalog of MDM data quality checks

What `dq-report` proposes when a data product has no profile configuration yet. Each row is a check
type that `<plugin>/tools/profile.mjs` runs as declared (`"type"` in `profile-config.json`). Checks
are grouped in **families**: one specialised auditor (subagent) per family proposes and reads them.

Propose a check only when the data has the fields it needs (read the first lines of each source) and
when it answers a business risk of the data product. Prefer few checks that matter over a long list.

**Model attributes (optional, top level of the configuration).** `"attributes": { "<field>":
"<Entity>.<Attribute>" }` maps the source fields to the attributes of the data product model. The
validation spec of each validation ticket names them, so that the implementer does not guess.

**Parameters every check takes**
- `"sources": ["ERP_FR"]`: the check runs on these sources only (a rule that holds for one system).
- `"technical": true` on the finding (read mode): a check about the audit itself, never a gap or a ticket.

**Write the check for the population it is about.** Before proposing a rule, look in the data for
the legitimate records it would hit and exclude them in `if`: a VAT number is required for EU
suppliers (`"op": "in", "value": "@EU"`), an IBAN for SEPA countries (`"@SEPA"`), not for a US
supplier. A check that hits legitimate records becomes a validation that rejects good data.
Lists: `@EU` (27 member states), `@SEPA`.

**Compare resolved codes, not values as written.** When a field holds a code written in several
ways (FRA, France, FR), give the rule a derived field: `"derive": [{ "as": "countryCode", "field":
"country", "resolve": { "entity": "Country", "mapping": { "codeSet": "COUNTRY" } } }]`, then use
`countryCode` in `if` and `then`. The resolution follows the data product: the code itself, ACTIVE
source code mappings of the record's source system, translations, known aliases (UK → GB). The same
`resolve` goes on a `duplicates` key part, so that duplicates across sources are found.

## 1. completeness

| Type | What it finds | Example | Typical ticket |
|---|---|---|---|
| `missing` | a field is empty | customer with no legal name | validation |
| `missing-all` | none of several fields is filled | no LEI and no tax number: cannot be matched on an identifier | validation |
| `rule` (if → then notEmpty) | a field required **only in a context** | US or CA address without a state; company without a registration number | validation |

## 2. validity (one field, alone)

| Type | What it finds | Example | Ticket |
|---|---|---|---|
| `format` | a value does not match a pattern, or fails a check digit (`checksum: iban` for an IBAN, ISO 13616; `checksum: mod97` for a LEI, ISO 17442) | LEI, IBAN, e-mail syntax | validation |
| `pattern-by` | the pattern depends on another field | postal code format per country (FR 5 digits, GB alphanumeric, CA `A9A 9A9`) | validation / enrichment |
| `allowed-values` | a value outside a closed list that has no reference code set | status not in ACTIVE, BLOCKED, PROSPECT | validation |
| `range` | a number or a date out of bounds: `min` / `max` inclusive, `minExclusive` / `maxExclusive` | credit limit < 0; payment terms of 0 days (`minExclusive: 0`); discount > 100 % | validation |
| `whitespace` | leading, trailing, doubled spaces, tabs or line breaks in the raw source value (`fields`); propose it **by default** on every name, code and key field | `'ACME '`, `'Delmar   Office'` | enrichment (trim) |
| `placeholder` | default or dummy values that look filled | `N/A`, `UNKNOWN`, `TBD`, `000000`, `1900-01-01`, `-` | validation |

## 3. reference (conformity to managed reference data)

| Type | What it finds | Example | Ticket |
|---|---|---|---|
| `reference` | a code is not a code of a ReferenceData code set, written exactly | country `France` or `FRA` instead of `FR`; SAP language key `E` | enrichment (translate) |
| `reference-flag` | the code resolves (code, alias, name) to a reference record with a blocking flag | country not approved for business; currency withdrawn; code past its validity | validation |

Reference checks name the ReferenceData entity in `entity` (or `referenceEntity`) and the source
rows in `sourceEntity` (default: the main entity). Options of `reference`:
`mapping: { "codeSet": "COUNTRY", "sourceSystems": { "<source name>": "<SourceSystem code>" } }`
reads the source code mappings (ACTIVE resolves the value); `matchOn: ["Name"]` and
`aliases: { "Deutschland": "DE" }` suggest the standard code. With any of them the finding lists
`unresolved` values (source system, value, count, suggestion and its `suggestionSource`, existing
mapping), which become the
contributions of the report (proposed mappings, reference data requests). On **loaded** records
(MI, MD or GD view), check the resolved reference, never the raw source attribute: a `missing` check
on the reference attribute (`FID_Country`) counts the records the lookup left without a code. A
`format` or `reference` check on the raw value (`SrcCountry`) grows when the lookup succeeds,
because the resolved records pass certification and are counted while still written the source way.
The translation itself is measured on the source files. Offline,
`referenceData.files: { "Country": "ref/Country.json" }` in the configuration replaces the REST read.
Suggestions come from ReferenceData (codes, `matchOn` names, translations, mappings:
`suggestionSource: "referenceData"`) or from the configuration's `aliases` (`"config"`). The
built-in aliases of the tool (UK → GB, E → ES...) are used only offline, when the code set is read
from a snapshot file (`"builtin"`); say so in the report, they are not governed translations.

## 4. consistency (several fields of the same record)

| Type | What it finds | Example | Ticket |
|---|---|---|---|
| `rule` (if → then) | a combination of values that cannot be true | status BLOCKED without a block reason; type PERSON with a company registration number; B2C customer with a VAT number | validation |
| `rule` (`startsWith` + `valueField`) | one field must agree with the prefix of another | VAT number `DE…` while the country is FR; IBAN country ≠ bank country | validation |

Compare a prefix only with a **code**: when the country field holds source values (`FRA`, `France`, `D`), add `{ "field": "country", "op": "matches", "value": "^[A-Z]{2}$" }` to the `if`, or every non-ISO value is counted a second time (the reference check already reports it). A rule that holds only in a region (an EU VAT number) says so in its `if` (`country in [EU codes]`).
| `rule` (`lt`, `lte` + `valueField`) | dates or amounts in the wrong order | valid-to before valid-from; end of contract before its start; min order > max order | validation |
| `reference-match` | a field must equal an attribute of the reference record another field points to | currency ≠ default currency of the country; phone prefix ≠ country calling code; region not in the country | enrichment / validation |

## 5. cross-entity (integrity between entities)

Sources declare their `entity`; a check names the entity it reads and the one it joins.

| Type | What it finds | Example | Ticket |
|---|---|---|---|
| `orphan` | a child points to a parent that does not exist | contact of a customer ID absent from the customer export; product of an unknown supplier | validation / matching |
| `cardinality` | a parent has too few or too many children (optionally filtered) | customer without any address; more than one **primary** address; product without a price | validation |
| `rule` with `join` | a child disagrees with its parent | active contact of a blocked customer; ship-to country outside the sales area of its sold-to; site country ≠ legal entity country with no exception flag | validation / workflow |
| `hierarchy-cycle` | a self-reference that loops or points to itself | company group where A owns B owns A; classification node that is its own parent | validation |

## 6. uniqueness (identity and duplicates)

| Type | What it finds | Example | Ticket |
|---|---|---|---|
| `unique` | the same key twice **within one source** (`scope: "source"`, default) or across all (`scope: "all"`), on `fields` | two CRM accounts with the same account number | validation |
| `duplicates` | the same real-world object across records, by identifiers in order (union-find): `keys: [{ label, fields: ["taxId", { "field": "country", "resolve": {...} }], validIf: "<format check id>" }]` (validIf checks only the key part its format check reads), `exclude: [<check ids>]` (test records), resolved codes compared | same LEI, then same tax number in the same country (FRA = FR) | matching |
| `fuzzy-duplicates` | likely duplicates with no shared identifier: normalized name (legal forms and accents removed, tokens sorted) + other fields | `ACME S.A.S.` Paris and `Acme SAS` Paris | matching |
| `duplicate-conflicts` | duplicate groups whose records disagree | blocked in one source, active in another; two different cities | matching (survivorship) |

## 7. temporal and plausibility

| Type | What it finds | Example | Ticket |
|---|---|---|---|
| `temporal` (`notFuture`) | dates in the future that cannot be | creation date or birth date after today | validation |
| `temporal` (`olderThanDays`) | stale records | supplier not updated for 3 years while active | workflow / stewardship |
| `outlier` | numeric values far from the others (IQR) | annual revenue 1000 × the median; weight in grams instead of kg | validation (review) |

## 8. source and governance

| Type | What it finds | Example | Ticket |
|---|---|---|---|
| `unregistered-source` | the source system is not a registered SourceSystem | a new portal feeding records nobody declared | governance gap |
| `matches` | records to exclude, by a name pattern | test, dummy, do not use | validation |
| `pii-in-text` | personal data typed in free-text fields | e-mail or phone number in a comment or a name field | validation / privacy |

## Parameters by type (what `profile.mjs` reads)

Every check has `id`, `type`, `title`, `definition`; `entity` (the source entity, default the main
one) and `sources` (restrict to some sources) are optional. Reference types read `sourceEntity`
instead of `entity`. Patterns are **JavaScript** regular expressions (no POSIX classes). A test run: six
auditors out of eight guessed these names.

| Type | Parameters |
|---|---|
| `missing` | `field` |
| `missing-all` | `fields: [..]` |
| `format` | `field`, `pattern` (JS regex), `checksum` (`iban`, `mod97`), `upperCase` (compare upper-cased; lower-case values counted apart) |
| `whitespace` | `fields` |
| `pattern-by` | `field`, `by` (the field that selects), `patterns: { <value>: <regex> }`, `default` |
| `allowed-values` | `field`, `values` |
| `range` | `field`, `min`, `max`, `minExclusive`, `maxExclusive` |
| `placeholder` | `fields`, `values` |
| `reference` | `field`, `referenceEntity` (ReferenceData entity), `codeAttribute` (default `Code`), `matchOn`, `mapping`, `aliases` (`false` to disable), `translations`, `normalize`, `required`, `dataLocation` |
| `reference-flag` | the `reference` parameters + `attribute` (flag of the reference record) and `flagged` (the value that blocks) |
| `reference-match` | the `reference` parameters + `attribute` and `equalsField` |
| `rule` | `if`, `then` (condition language below), `derive: [{ as, field, resolve: { <reference parameters> } }]`, `join: { entity, field, key, as, sameSource }` |
| `orphan` | `field`, `target: { entity, field }`, `sameSource` |
| `cardinality` | `children: { entity, field }`, `key`, `min`, `max`, `where`, `sameSource` |
| `hierarchy-cycle` | `field` (the parent reference), `key`, `sameSource` |
| `unique` | `fields`, `scope` (`source` default, or `all`) |
| `duplicates` | `keys: [{ label, fields: [<field> \| { field, resolve }], validIf }]`, `exclude: [<check ids>]` |
| `fuzzy-duplicates` | `nameField`, `fields` (plain field names compared as they are), `minNameLength`, `exclude`, `after` |
| `duplicate-conflicts` | `of` (a `duplicates` check declared **before** it), `fields` |
| `temporal` | `field`, `notFuture: true` or `olderThanDays` (+ `where`) |
| `outlier` | `field`, `k` (IQR multiplier, default 3; needs 8 values or more) |
| `matches` | `field`, `pattern`, `flags` (default `i`), `excludeFromDuplicates` |
| `pii-in-text` | `fields`, `patterns` (names of the built-in patterns, or regexes) |
| `unregistered-source` | `referenceEntity` (SourceSystem), `codeAttribute`, `publisherField` (default `PublisherID`; a file source is its own system), `publisherMap: { <publisher>: <SourceSystem code> }` |

**Two checks, one rule.** Before writing a check, look for one that finds the same records for the
same reason (a `range` and an `outlier` on the same field, two `rule`s with the same `then`): keep
one, so that the report has one finding, one ticket and one proposed rule (a test run: DQ-106 and
DQ-108 were the same payment-terms rule). Same field AND same records AND same reason: a placeholder
check and a test-record check on the name are two fixes and stay two checks.

**Sources without the column.** A check counts only the sources that have the fields it reads; the
others are listed in the finding's `notRead` (and in the console), never counted as clean. The
fields of a `where` count as read (`rule`, `cardinality`, `temporal`). A `cardinality` lists the
children fields as `<ChildEntity>.<field>`; children of a source without the column are not counted,
and with `sameSource` the parents of that source are left out too.

**Uniqueness on loaded records.** The `unique`, `duplicates`, `fuzzy-duplicates` and
`duplicate-conflicts` checks read the golden records (view GD) of a REST source, whatever its
`view`, so that merges done by matching show in the count. A source filtered on its publisher
(`"filter": "PublisherID = 'ERP_FR'"`) needs nothing more: a golden record has no publisher, so the
golden records of the entity are read once, unfiltered, for all such sources (source `golden`),
with the `fields` of the first of them. When each source keeps its key in its own attribute
(`SrcSupplierId`, `SrcVendorCode`), map the field to a list, first non-empty wins:
`"id": ["SrcSupplierId", "SrcVendorCode"]`, so that every golden record shows a source key.
Never set `"uniquenessView": "MI"` to work around an error: it keeps the master-record view, and
the duplicates of a merged group are then still counted after the fix. Use it only to measure
what matching has to merge before any matching exists.

**One configuration for every audit.** Re-profiling the same records (a check added or corrected)
keeps `profile.previous.json`, so the report still compares with the audit before the fix. Change
the configuration between audits only to correct a check; a check added later shows as new, with
no "was" value.

## Condition language (`rule`, `cardinality.where`)

A condition is a leaf `{ "field": "...", "op": "...", "value": ... }` or `{ ..., "valueField": "..." }`
(compare with another field), or `{ "all": [...] }`, `{ "any": [...] }`, `{ "not": {...} }`.
Operators: `empty`, `notEmpty`, `eq`, `ne`, `in`, `notIn`, `matches`, `notMatches`, `startsWith`,
`lt`, `lte`, `gt`, `gte` (numbers, or ISO dates; `"value": "today"`). Text comparisons ignore case and
surrounding spaces. With a `join`, the parent's fields are `parent.<field>`.

```json
{ "id": "vat-country-mismatch", "type": "rule", "family": "consistency",
  "if":   { "all": [{ "field": "taxId", "op": "matches", "value": "^[A-Z]{2}" }, { "field": "country", "op": "notEmpty" }] },
  "then": { "field": "taxId", "op": "startsWith", "valueField": "country" },
  "title": "VAT numbers of another country", "definition": "An EU VAT number starts with the country code of the address." }

{ "id": "active-contact-blocked-customer", "type": "rule", "entity": "Contact", "family": "cross-entity",
  "join": { "entity": "Customer", "field": "customerId", "key": "id", "sameSource": true },
  "if":   { "field": "parent.status", "op": "eq", "value": "BLOCKED" },
  "then": { "field": "status", "op": "ne", "value": "ACTIVE" },
  "title": "Active contacts of blocked customers", "definition": "A contact of a blocked customer is not active." }
```
