#!/usr/bin/env node
// Contributions of a data quality report to the referential data products: what the audit found
// missing in the reference data (mappings, codes) and in the governance rules, sent as records
// waiting for review, never as certified data.
//
//   reference-mappings   SourceCodeMapping, Status PROPOSED, in ReferenceData: an unresolved source
//                        value with a suggested standard code; reviewed in the Mapping review workflow
//   reference-codes      the missing code itself (Country, Currency...), Status PROPOSED, in ReferenceData:
//                        a missing code for which the agent proposes the code and its name; reviewed in
//                        the change workflow of the code set (Country change...), which approves it ACTIVE
//   reference-requests   ReferenceDataRequest, Status SUBMITTED, in ReferenceData: what is not a record
//                        yet: a missing code with no proposed code, a retired code, a new code set, other
//   governance-rules     the missing rule itself (GovernanceRule), LifecycleStatus IN_REVIEW, in
//                        GovernanceRules: a gap for which the agent writes the rule; reviewed in Rule review
//   governance-gaps      GovernanceGapRequest, Status SUBMITTED, in GovernanceRules: a gap with no rule
//                        written, an unclear rule, a missing attribute type, other
// Every target is reviewed in a workflow of its data product, started by the completed batch of the
// CONTRIBUTION_INTAKE job. Proposed codes and rules stay invisible to consumers until approved.
//
//   node <plugin>/tools/contribute.mjs --dir <report folder>                 writes contributions/*.json
//   node <plugin>/tools/contribute.mjs --dir <report folder> --push <name> --item <id> [--only <value>] [--dry-run] [--yes]
//        --only sends one record of the item: its source value (a mapping: Kosovo), its code (XK) or its
//        full key (ERP_FR|COUNTRY|Kosovo); the rest of the item stays to be decided
//
// Each contribution is one decision of the owner, sent alone from the report: one request or gap
// per item; mappings are grouped only by source system and code set (one item = one nomenclature
// of one source system). Pushing is the owner's decision: --push without --yes only prints what would be sent. Only new
// keys are sent: existing requests and mappings (any status, RETIRED included) are read first and
// skipped, never overwritten. A proposed rule is skipped only when GovernanceRules holds the same
// rule (same title or statement, any status); a different rule under the same code is sent under
// the next free code of the target (all statuses counted). The token comes from `sem auth token`
// and is never printed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfig, getKey, semToken, semTarget, httpErrorLine } from './toolkit-config.mjs';

const TKC = loadConfig();
// every target below is a referential (ReferenceData, GovernanceRules): referentials.url, else tenant.url
const HOST = semTarget(TKC, 'referentials').url;
export const TARGETS = {
  'reference-mappings': { dataProduct: 'ReferenceData', dl: getKey(TKC, 'referenceData.dataLocation') || '', entity: 'SourceCodeMapping', label: 'Proposed source code mappings', review: 'Mapping review' },
  'reference-codes': { dataProduct: 'ReferenceData', dl: getKey(TKC, 'referenceData.dataLocation') || '', entity: null, label: 'Proposed codes', review: 'change workflow of the code set (Country change, Currency change...)' },
  'reference-requests': { dataProduct: 'ReferenceData', dl: getKey(TKC, 'referenceData.dataLocation') || '', entity: 'ReferenceDataRequest', label: 'Reference data requests', review: 'Contribution review' },
  'governance-rules': { dataProduct: 'GovernanceRules', dl: getKey(TKC, 'governanceRules.dataLocation') || '', entity: 'GovernanceRule', label: 'Proposed rules', review: 'Rule review' },
  'governance-gaps': { dataProduct: 'GovernanceRules', dl: getKey(TKC, 'governanceRules.dataLocation') || '', entity: 'GovernanceGapRequest', label: 'Governance gaps', review: 'Contribution review' },
};
const JOB = 'CONTRIBUTION_INTAKE', PUBLISHER = 'DQAUDIT';
// code sets whose missing codes are proposed as records (Code, Name, Status): code set code -> entity.
// PRODUCT_CLASSIFICATION is a hierarchy (a node needs its parent): its missing codes stay requests.
export const CODE_ENTITIES = { COUNTRY: 'Country', CURRENCY: 'Currency', LANGUAGE: 'Language', REGION: 'Region', SALES_CHANNEL: 'SalesChannel', SPECIALTY: 'Specialty', HCO_TYPE: 'HcoType', DOSAGE_FORM: 'DosageForm', ROUTE_OF_ADMINISTRATION: 'RouteOfAdministration', UNIT_OF_MEASURE: 'UnitOfMeasure' };
const codeEntity = (subject) => { const k = String(subject || '').toUpperCase().replace(/[^A-Z]+/g, ''); return Object.entries(CODE_ENTITIES).find(([cs, e]) => cs.replace(/_/g, '') === k || e.toUpperCase() === k)?.[1] || null; };
const RULE_LEVELS = ['MUST', 'SHOULD', 'MAY'];
const cut = (s, n) => (s == null ? null : String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));
// a readable, stable key: the same gap found by the next audit gets the same key and is skipped
const reqKey = (...parts) => { const k = ['DQ', ...parts].map((p) => String(p ?? '').replace(/[^\w.-]+/g, '_')).join(':'); return k.length <= 120 ? k : `${k.slice(0, 100)}:${crypto.createHash('sha1').update(k).digest('hex').slice(0, 12)}`; };

// ---------- payloads, from profile.json and the agent's findings ----------
export function buildContributions(dir) {
  const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const P = read('profile.json');
  const A = fs.existsSync(path.join(dir, 'findings.json')) ? read('findings.json') : {};
  const AF = { ...(A.findings || {}) }; const extra = [...(A.extraFindings || [])]; const C = { reference: [...(A.contributions?.reference || [])], governance: [...(A.contributions?.governance || [])] };
  const frag = path.join(dir, 'findings');
  if (fs.existsSync(frag)) for (const f of fs.readdirSync(frag).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(frag, f), 'utf8'));
    Object.assign(AF, j.findings || {}); extra.push(...(j.extraFindings || []));
    C.reference.push(...(j.contributions?.reference || [])); C.governance.push(...(j.contributions?.governance || []));
  }
  // what the agent marked "send": false (or a technical check) is shown in the report, never sent
  C.reference = C.reference.filter((c) => c.send !== false); C.governance = C.governance.filter((c) => c.send !== false);
  const DP = P.dataProduct, by = `dq-report (${DP})`, on = P.generatedAt.slice(0, 10);
  const out = { 'reference-mappings': [], 'reference-codes': [], 'reference-requests': [], 'governance-rules': [], 'governance-gaps': [] };
  // option a: the agent proposes the code and its name -> the code itself, PROPOSED. Option b (fallback):
  // no proposed code, a retired code, a code set that is not a flat list -> a request for the steward.
  const proposedCodes = new Map(); // `${CODE_SET}|${source value}` -> proposal, to drop the request it replaces
  // a mapping proposed by the agent (a value that is an existing code written differently: UK -> GB):
  // { kind: "MAPPING", subject: <code set>, sourceSystem, sourceValue, proposedCode }
  for (const c of C.reference.filter((x) => x.kind === 'MAPPING' && x.sourceSystem && x.sourceValue && x.proposedCode)) {
    const cs = String(c.subject).toUpperCase();
    out['reference-mappings'].push({ key: `${c.sourceSystem}|${cs}|${c.sourceValue}`, item: `${c.sourceSystem}|${cs}`, record: { FID_SourceSystem: c.sourceSystem, CodeSet: cs, SourceCode: cut(c.sourceValue, 50), StandardCode: c.proposedCode, Status: 'PROPOSED', ProposedBy: `dq-report (${DP})`, Evidence: cut([c.text, c.evidence].filter(Boolean).join(' '), 4000) } });
    proposedCodes.set(`${cs}|${c.sourceValue}`, c.proposedCode);
  }
  C.reference = C.reference.filter((x) => x.kind !== 'MAPPING');
  for (const c of C.reference) {
    const entity = (c.kind || 'MISSING_CODE') === 'MISSING_CODE' && c.proposedCode && c.proposedLabel && !c.retired ? codeEntity(c.subject) : null;
    if (!entity) continue;
    const code = String(c.proposedCode).trim();
    const desc = [c.text, c.sourceValue && `Proposed for the source value "${c.sourceValue}"${c.sourceSystem ? ` of ${c.sourceSystem}` : ''}.`, c.evidence, `Proposed by dq-report (${DP}) on ${on}${c.findingId ? `, finding ${c.findingId}` : ''}.`].filter(Boolean).join(' ');
    // c.attributes: the other attributes the code set requires (mandatory ones, e.g. FID_Region of Country):
    // without them the intake job rejects the proposed code silently (authoring error, landed 0)
    out['reference-codes'].push({ key: `${entity}|${code}`, item: `${entity}|${code}`, entity, record: { ...(c.attributes || {}), Code: cut(code, 50), Name: cut(c.proposedLabel, 200), Description: cut(desc, 2000), Status: 'PROPOSED' } });
    if (c.sourceValue) proposedCodes.set(`${String(c.subject).toUpperCase()}|${c.sourceValue}`, code);
  }
  // a value with a suggestion: a mapping, grouped per source system and code set. With no code and
  // no suggestion (missingCode): one MISSING_CODE request per code set and value, whatever the source
  // system (a code is global); the steward adds the code or maps the value. Subject is the code set code.
  const missing = new Map();
  for (const f of P.findings.filter((x) => x.unresolved?.length)) {
    const cs = f.contribution?.codeSet;
    for (const u of f.unresolved) {
      if (u.existingMapping) continue; // already proposed, active or refused: never proposed again
      const ev = `${f.title}: ${u.count} record(s) of ${DP} carry "${u.value}" from ${u.sourceSystem} (check ${f.id}, profiled ${on}).`;
      const ex = u.ids.filter((x) => x != null).join(', ');
      if (cs && u.suggestion) { out['reference-mappings'].push({ key: `${u.sourceSystem}|${cs}|${u.value}`, item: `${u.sourceSystem}|${cs}`, record: { FID_SourceSystem: u.sourceSystem, CodeSet: cs, SourceCode: cut(u.value, 50), StandardCode: u.suggestion, Status: 'PROPOSED', ProposedBy: by, Evidence: cut(`${ev}${ex ? ` Examples: ${ex}.` : ''}`, 4000) } }); continue; }
      const subject = String(cs || f.contribution?.referenceEntity || '').toUpperCase();
      if (u.retired) {
        const k = reqKey(DP, f.id, 'UNRESOLVED_VALUE', subject, u.value);
        out['reference-requests'].push({ key: k, record: { RequestKey: k, Kind: 'UNRESOLVED_VALUE', Subject: cut(subject, 100), SourceSystemCode: cut(u.sourceSystem, 50), SourceValue: cut(u.value, 200), ProposedText: cut(`"${u.value}" is a retired ${subject} code${u.replacedBy ? `, replaced by ${u.replacedBy}` : ''}: not a code to create. The records must be corrected at the source${u.replacedBy ? ` (an amount in ${u.value} is not an amount in ${u.replacedBy}: a mapping would be wrong)` : ''}, or rejected.`, 4000), RequestingDataProduct: DP, FindingId: f.id, RecordCount: u.count, Examples: cut(ex, 2000), Evidence: cut(ev, 4000), RequestedBy: by, RequestedOn: on, Status: 'SUBMITTED' } });
        continue;
      }
      if (cs && u.missingCode && proposedCodes.has(`${subject}|${u.value}`)) {
        // the code itself is proposed; its mapping from the source value goes with it, or the records stay
        // rejected after the code is approved until a second review (Kosovo -> XK). Same value: no mapping.
        const code = proposedCodes.get(`${subject}|${u.value}`);
        if (code !== u.value) out['reference-mappings'].push({ key: `${u.sourceSystem}|${cs}|${u.value}`, item: `${u.sourceSystem}|${cs}`, record: { FID_SourceSystem: u.sourceSystem, CodeSet: cs, SourceCode: cut(u.value, 50), StandardCode: code, Status: 'PROPOSED', ProposedBy: by, Evidence: cut(`${ev}${ex ? ` Examples: ${ex}.` : ''} The code ${code} is proposed in the same contribution: approve the code first.`, 4000) } });
        continue;
      }
      if (cs && u.missingCode) {
        const k = reqKey(DP, f.id, 'MISSING_CODE', subject, u.value), prev = missing.get(k);
        if (prev) { const r = prev.record; r.SourceSystemCode = cut([...new Set([...r.SourceSystemCode.split(', '), u.sourceSystem])].join(', '), 50); r.RecordCount += u.count; r.Examples = cut([r.Examples, ex].filter(Boolean).join(', '), 2000); r.Evidence = cut(`${r.Evidence} ${ev}`, 4000); }
        else missing.set(k, { key: k, record: { RequestKey: k, Kind: 'MISSING_CODE', Subject: cut(subject, 100), SourceSystemCode: cut(u.sourceSystem, 50), SourceValue: cut(u.value, 200), ProposedText: cut(`No ${subject} code matches "${u.value}" and nothing suggests one: add the code, or map the value to an existing code.`, 4000), RequestingDataProduct: DP, FindingId: f.id, RecordCount: u.count, Examples: cut(ex, 2000), Evidence: cut(ev, 4000), RequestedBy: by, RequestedOn: on, Status: 'SUBMITTED' } });
        continue;
      }
      const k = reqKey(DP, f.id, subject, u.sourceSystem, u.value);
      out['reference-requests'].push({ key: k, record: { RequestKey: k, Kind: 'UNRESOLVED_VALUE', Subject: cut(subject, 100), SourceSystemCode: cut(u.sourceSystem, 50), SourceValue: cut(u.value, 200), ProposedCode: cut(u.suggestion, 50), RequestingDataProduct: DP, FindingId: f.id, RecordCount: u.count, Examples: cut(ex, 2000), Evidence: cut(ev, 4000), RequestedBy: by, RequestedOn: on, Status: 'SUBMITTED' } });
    }
  }
  out['reference-requests'].push(...missing.values());
  for (const c of C.reference) {
    if ((c.kind || 'MISSING_CODE') === 'MISSING_CODE' && c.proposedCode && c.proposedLabel && !c.retired && codeEntity(c.subject)) continue; // sent as a proposed code
    // the same missing value already requested from the profile: the agent's reading goes into it
    const dup = (c.kind || 'MISSING_CODE') === 'MISSING_CODE' && c.sourceValue && [...missing.values()].find((m) => m.record.Subject === String(c.subject || '').toUpperCase() && m.record.SourceValue === c.sourceValue);
    if (dup) { const r = dup.record; r.ProposedText = cut(c.text || r.ProposedText, 4000); r.ProposedCode ??= cut(c.proposedCode, 50); r.ProposedLabel ??= cut(c.proposedLabel, 500); continue; }
    const k = reqKey(DP, c.findingId || 'agent', c.kind, c.subject, c.proposedCode || c.sourceValue || c.text);
    const subj = /^[A-Za-z_]+$/.test(String(c.subject || '')) ? String(c.subject).toUpperCase() : c.subject; // code set codes are upper case
    out['reference-requests'].push({ key: k, record: { RequestKey: k, Kind: c.kind || 'MISSING_CODE', Subject: cut(subj, 100), SourceSystemCode: cut(c.sourceSystem, 50), SourceValue: cut(c.sourceValue, 200), ProposedCode: cut(c.proposedCode, 50), ProposedLabel: cut(c.proposedLabel, 500), ProposedText: cut(c.text, 4000), RequestingDataProduct: DP, FindingId: cut(c.findingId, 100), RecordCount: c.count ?? null, Evidence: cut(c.evidence, 4000), RequestedBy: by, RequestedOn: on, Status: 'SUBMITTED' } });
  }
  const pf = new Map(P.findings.map((f) => [f.id, f]));
  // a gap is a finding no rule covers; a check that found nothing (count 0) is not a finding
  const gaps = [...Object.entries(AF).filter(([, a]) => Array.isArray(a.rules) && !a.rules.length).map(([id, a]) => ({ id, ...pf.get(id), ...a })), ...extra.filter((x) => Array.isArray(x.rules) && !x.rules.length)]
    .filter((g) => g.count !== 0 && !g.technical && g.send !== false);
  // a gap with the rule written by the agent (rule: { code, title, statement, requirementLevel, category,
  // rationale }) -> the rule itself, IN_REVIEW; the steward adds its scope and citations in Rule review
  // Parallel auditors each take "the next free number" and collide (a test run: two different rules
  // both DQ-010, one silently lost). Codes are numbered here, against the rules in force
  // (rules.json) and the codes already given: an auditor writes a prefix (DQ-NEW) or a guess.
  let inForce = [];
  try { const j = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8')); inForce = (j.records ?? j).map((x) => x.Code).filter(Boolean); } catch { /* no referential */ }
  const taken = new Set(inForce); const seenTitle = new Map();
  // a test run: a proposed rule approved since the last report is in rules.json now; renumbering it gave a
  // new code and the report offered it again. A rule with the title of a rule in force keeps its code.
  try { const j = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8')); for (const x of j.records ?? j) if (x.Code && x.Title) seenTitle.set(String(x.Title).trim().toLowerCase(), x.Code); } catch { /* no referential */ }
  const numberRule = (want, title) => {
    const t = String(title).trim().toLowerCase();
    if (seenTitle.has(t)) return seenTitle.get(t); // the same rule proposed by two auditors
    const m = /^([A-Za-z]+)-?(\d+)?/.exec(String(want).trim()); const prefix = (m?.[1] || 'DQ').toUpperCase();
    let code = m?.[2] ? `${prefix}-${m[2].padStart(3, '0')}` : null;
    if (!code || taken.has(code)) code = nextFreeCode(prefix, taken);
    taken.add(code); seenTitle.set(t, code); return code;
  };
  // rehearsal 18 Dec (2): DQ-105 came back from Rule review with no ImplementationPattern (the steward
  // only adds the scope), so the next design did not know it was a validation: the rule says it,
  // from the auditor's implementationPattern or else from the ticket type of its finding
  const PATTERN = { validation: 'VALIDATION', enrichment: 'ENRICHER', matching: 'MATCHING_SURVIVORSHIP' };
  const PATTERNS = ['VALIDATION', 'ENRICHER', 'PRIVILEGE_ROW_FILTER', 'MATCHING_SURVIVORSHIP', 'WORKFLOW', 'RETENTION_POLICY', 'DESCRIPTION_AI_INSTRUCTION', 'NAMING_CONVENTION', 'REFERENCE_ENTITY'];
  const asRule = (r, ctx, ticket) => {
    if (!r?.code || !r.title || !r.statement || !RULE_LEVELS.includes(r.requirementLevel) || !r.category) return false;
    const pattern = PATTERNS.includes(r.implementationPattern) ? r.implementationPattern : PATTERN[ticket] ?? null;
    const code = numberRule(r.code, r.title);
    out['governance-rules'].push({ key: code, item: code, record: { Code: cut(code, 50), Title: cut(r.title, 200), Statement: cut(r.statement, 4000), Rationale: cut([r.rationale, ctx && `Proposed by dq-report (${DP}) on ${on}: ${ctx}`].filter(Boolean).join(' '), 4000), RequirementLevel: r.requirementLevel, Category: r.category, ...(pattern ? { ImplementationPattern: pattern } : {}), LifecycleStatus: 'IN_REVIEW' } });
    return true;
  };
  for (const g of gaps) {
    if (asRule(g.rule, `finding ${g.id || g.title}${g.count != null ? ` (${g.count} record(s))` : ''}.`, g.ticket)) continue;
    const k = reqKey(DP, g.id || g.title, 'MISSING_RULE');
    out['governance-gaps'].push({ key: k, record: { RequestKey: k, Kind: 'MISSING_RULE', Subject: cut(g.title, 100), ProposedText: cut(g.fix, 4000), RequestingDataProduct: DP, FindingId: cut(g.id, 100), RecordCount: g.count ?? null, Evidence: cut([g.definition || g.evidence, g.impact && `Impact: ${g.impact}`].filter(Boolean).join(' '), 4000), RequestedBy: by, RequestedOn: on, Status: 'SUBMITTED' } });
  }
  for (const c of C.governance) {
    if ((c.kind || 'MISSING_RULE') === 'MISSING_RULE' && asRule(c.rule, [c.findingId && `finding ${c.findingId}`, c.evidence].filter(Boolean).join('. '), AF[c.findingId]?.ticket)) continue;
    const k = reqKey(DP, c.findingId || 'agent', c.kind, c.subject);
    out['governance-gaps'].push({ key: k, record: { RequestKey: k, Kind: c.kind || 'MISSING_RULE', Subject: cut(c.subject, 100), ProposedText: cut(c.text, 4000), RequestingDataProduct: DP, FindingId: cut(c.findingId, 100), Evidence: cut(c.evidence, 4000), RequestedBy: by, RequestedOn: on, Status: 'SUBMITTED' } });
  }
  fs.mkdirSync(path.join(dir, 'contributions'), { recursive: true });
  const summary = {};
  for (const [name, list] of Object.entries(out)) {
    // a referential that is not configured receives nothing (the plugins work alone or together)
    if (!TARGETS[name].dl) { fs.rmSync(path.join(dir, 'contributions', `${name}.json`), { force: true }); summary[name] = []; continue; }
    const uniq = [...new Map(list.map((x) => [x.key, { ...x, item: x.item || x.key }])).values()];
    const file = path.join(dir, 'contributions', `${name}.json`);
    if (uniq.length) fs.writeFileSync(file, JSON.stringify({ ...TARGETS[name], dl: undefined, dataLocation: TARGETS[name].dl || null, job: JOB, publisher: PUBLISHER, records: uniq }, null, 2));
    else fs.rmSync(file, { force: true });
    summary[name] = uniq;
  }
  return summary;
}

// ---------- push: read what exists, send only new keys ----------
let token = null;
// a fresh token every 20 minutes: serve.mjs lives for hours and sem tokens expire in about one
// (a test run: every contribution sent after an hour failed with HTTP 500)
let tokenAt = 0;
const auth = () => { if (!token || Date.now() - tokenAt > 20 * 60e3) { token = semToken('referentials'); tokenAt = Date.now(); } return token; };
// GD and MI (master records not certified yet); MI is skipped for basic entities, which have none
const VIEWS = ['GD', 'MI'];
async function query(dl, entity, view, filter) {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const q = new URLSearchParams({ $limit: '1000', $offset: String(offset), $f: filter });
    // a 5xx while a certification job of the same data location runs is transient: retry before failing
    let r;
    for (let i = 0; i < 4; i++) {
      r = await fetch(`${HOST}/dm/api/rest/query/${dl}/${entity}/${view}?${q}`, { headers: { Authorization: `Bearer ${auth()}` } });
      if (r.status < 500) break;
      await new Promise((ok) => setTimeout(ok, 5000 * (i + 1)));
    }
    if (!r.ok) { if (view === 'MI') return out; throw new Error(`${dl}/${entity}/${view}: ${httpErrorLine(r.status, await r.text().catch(() => ''))}`); }
    const recs = (await r.json()).records || []; out.push(...recs);
    if (recs.length < 1000) return out;
  }
}
// the items of a contribution file: one per decision of the owner, with their records
export function contributionItems(c) {
  const m = new Map();
  for (const x of c.records) { const it = x.item || x.key; if (!m.has(it)) m.set(it, []); m.get(it).push(x); }
  return [...m].map(([item, records]) => ({ item, records }));
}
// the same rule: same title or same statement (case and spaces aside), whatever its code
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
export const sameRule = (a, b) => (!!norm(a.Title) && norm(a.Title) === norm(b.Title)) || (!!norm(a.Statement) && norm(a.Statement) === norm(b.Statement));
// the next free code of a prefix (DQ-105 -> DQ-106) against every code given: rules of any status
// (IN_REVIEW, proposed, rejected, retired included) and the codes already taken in this push
export function nextFreeCode(prefix, codes) {
  const nums = [...codes].map((c) => new RegExp(`^${prefix}-(\\d+)$`).exec(String(c))?.[1]).filter(Boolean).map(Number);
  return `${prefix}-${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, '0')}`;
}
// every rule (GD and MI, any status) whose code has the prefix of one of the given codes (DQ-105 -> DQ-%)
const prefixOf = (code) => String(code).replace(/-?\d+$/, '');
async function rulesOfPrefixes(dl, entity, codes) {
  const out = [];
  for (const p of new Set(codes.map(prefixOf).filter(Boolean))) for (const view of VIEWS) out.push(...await query(dl, entity, view, `Code LIKE '${p.replace(/'/g, "''")}-%'`));
  return out;
}
// key -> status of what the target already holds for these records (any status, RETIRED and
// REJECTED included): such a record is never sent again, and the report says so instead of offering it
async function existingKeys(c, name) {
  const out = new Map(), entity = c.records[0]?.entity || c.entity;
  const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
  if (name === 'governance-rules') {
    // rehearsal 22 Dec: a rule is "already there" only when the referential holds the same rule (same
    // title or statement), under its code or another one, any status. Another rule that holds the same
    // code (two participants both given DQ-105) is a collision: pushContribution renumbers it, it is
    // not skipped. Read: every rule of the codes' prefixes, and the rules of the same titles.
    const held = [...await rulesOfPrefixes(c.dataLocation, entity, c.records.map((x) => x.record.Code))];
    for (const view of VIEWS) held.push(...await query(c.dataLocation, entity, view, `Title IN (${c.records.map((x) => q(x.record.Title)).join(',')})`));
    for (const x of c.records) { const m = held.find((h) => sameRule(x.record, h)); if (m) out.set(x.key, `${m.LifecycleStatus} as ${m.Code}`); }
  } else if (name === 'reference-codes') {
    // a test run: one code entity per record (Country XK, Currency...), read in GD and MI, any status
    const byEntity = new Map(); for (const x of c.records) { const e = x.entity || entity; byEntity.set(e, [...(byEntity.get(e) || []), x]); }
    for (const [e, recs] of byEntity) for (const view of VIEWS) for (const m of await query(c.dataLocation, e, view, `Code IN (${recs.map((x) => q(x.record.Code)).join(',')})`)) out.set(`${e}|${m.Code}`, m.Status);
  } else if (name === 'reference-mappings') {
    for (const cs of new Set(c.records.map((x) => x.record.CodeSet)))
      for (const view of VIEWS) for (const m of await query(c.dataLocation, c.entity, view, `CodeSet = '${cs}'`)) out.set(`${m.FID_SourceSystem ?? m.SourceSystem?.Code ?? m.SourceSystem}|${cs}|${m.SourceCode}`, m.Status);
  } else {
    const dps = [...new Set(c.records.map((x) => x.record.RequestingDataProduct))];
    for (const view of VIEWS) for (const m of await query(c.dataLocation, c.entity, view, `RequestingDataProduct IN (${dps.map((d) => `'${d.replace(/'/g, "''")}'`).join(',')})`)) out.set(m.RequestKey, m.Status);
  }
  return out;
}
// item -> "status, status" for the items of a contribution file whose records are all on the target
// already (a test run: a re-audit offered again XK, DQ-106 and FRF, all decided). Errors leave it empty.
export async function targetStatus(dir, name) {
  const file = path.join(dir, 'contributions', `${name}.json`);
  if (!fs.existsSync(file) || !HOST) return {};
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!c.dataLocation || !c.records?.length) return {};
  try {
    const ex = await existingKeys(c, name), res = {};
    for (const { item, records } of contributionItems(c)) if (records.every((x) => ex.has(x.key))) res[item] = [...new Set(records.map((x) => ex.get(x.key) || 'present'))].join(', ');
    return res;
  } catch (e) { console.warn(`warning: cannot read ${c.dataProduct} for ${name} (${e.message}): its items are shown as not sent`); return {}; }
}

export const readSent = (dir, name) => { const f = path.join(dir, 'contributions', `${name}.sent.json`); const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}; return j.items || {}; };
// the value that selects one record of an item (--only): the full key, or its last part (source value, code)
const onlyMatch = (x, only) => x.key === only || String(x.key).split('|').pop() === only || x.record?.SourceCode === only || x.record?.Code === only;
export async function pushContribution(dir, name, { item, only, dryRun = false } = {}) {
  const file = path.join(dir, 'contributions', `${name}.json`);
  if (!TARGETS[name]) return { status: 404, error: `unknown contribution ${name}` };
  if (!fs.existsSync(file)) return { status: 404, error: 'nothing to contribute' };
  if (!item) return { status: 400, error: 'one item at a time: give the item to send (each contribution is a decision of the owner)' };
  const sentF = path.join(dir, 'contributions', `${name}.sent.json`);
  const sentAll = readSent(dir, name);
  // sent and landed: never again. Sent but missing (207, rejected at intake): it may be sent again once
  // the cause is fixed; the target is read below, so a record that did land is never sent twice
  const sentKey = only ? `${item}#${only}` : item;
  for (const k of [item, sentKey]) if (sentAll[k] && !sentAll[k].missing?.length) return { status: 200, ...sentAll[k], already: true };
  const c0 = JSON.parse(fs.readFileSync(file, 'utf8'));
  const c = { ...c0, records: c0.records.filter((x) => (x.item || x.key) === item) };
  if (!c.records.length) return { status: 404, error: `no item ${item} in ${name}` };
  if (only) {
    const one = c.records.filter((x) => onlyMatch(x, only));
    if (!one.length) return { status: 404, error: `no record ${only} in item ${item}: --only takes one of ${c.records.map((x) => String(x.key).split('|').pop()).join(', ')}` };
    c.records = one;
  }
  if (!HOST || !c.dataLocation) return { status: 400, error: `referentials.url (or tenant.url) and the data location of ${c.dataProduct} are needed in sdp-toolkit.config.json` };
  const entity = c.records[0].entity || c.entity;
  const byCode = name === 'reference-codes' || name === 'governance-rules';
  const codesIn = () => `Code IN (${fresh.map((x) => `'${String(x.record.Code).replace(/'/g, "''")}'`).join(',')})`;
  // a proposed code or rule is never sent over an existing one (any status): it would change it
  const existingMap = await existingKeys(c, name);
  const existing = new Set(existingMap.keys());
  let fresh = c.records.filter((x) => !existing.has(x.key));
  const alreadyThere = c.records.length - fresh.length;
  // rehearsal 22 Dec: a new rule whose code another rule already holds (any status: two participants
  // given DQ-105 from the same rules in force) gets the next free code of the target, so that both
  // rules land in review; only the same rule (same title or statement) is skipped, above
  const renumbered = {};
  if (name === 'governance-rules' && fresh.length) {
    const codes = new Set((await rulesOfPrefixes(c.dataLocation, entity, fresh.map((x) => x.record.Code))).map((m) => m.Code).filter(Boolean));
    const held = new Set(codes);
    fresh = fresh.map((x) => {
      if (!held.has(x.record.Code)) { codes.add(x.record.Code); return x; }
      const code = nextFreeCode(prefixOf(x.record.Code), codes); codes.add(code);
      renumbered[x.record.Code] = code;
      return { ...x, key: code, record: { ...x.record, Code: code } };
    });
  }
  // a mapping needs a source system of the SourceSystem code set: an unknown one is rejected by
  // ReferenceData without an error the load would report, so it is never sent
  let unknownSystems = [];
  if (name === 'reference-mappings') {
    const known = new Set((await query(c.dataLocation, 'SourceSystem', 'GD', "Code IS NOT NULL")).map((x) => x.Code));
    unknownSystems = [...new Set(fresh.map((x) => x.record.FID_SourceSystem).filter((x) => !known.has(x)))];
    if (unknownSystems.length) fresh = fresh.filter((x) => known.has(x.record.FID_SourceSystem));
  }
  const body = { action: 'CREATE_LOAD_AND_SUBMIT', programName: 'dq-report', loadDescription: `${c.label} from the data quality audit of ${c.records[0]?.record.RequestingDataProduct || c.records[0]?.record.ProposedBy || ''}`.trim(), jobName: c.job,
    persistOptions: { defaultPublisherId: c.publisher, missingIdBehavior: 'GENERATE', persistMode: 'ALWAYS', optionsPerEntity: { [entity]: { enrichers: [], validations: [] } } }, persistRecords: { [entity]: fresh.map((x) => x.record) } };
  const res = { item, ...(only ? { only } : {}), target: `${c.dataProduct} ${c.dataLocation} ${entity}`, toSend: fresh.length, skipped: alreadyThere,
    ...(Object.keys(renumbered).length ? { renumbered, note: Object.entries(renumbered).map(([a, b]) => `${a} is already the code of another rule in ${c.dataProduct}: sent as ${b}`).join('; ') } : {}),
    ...(unknownSystems.length ? { notSent: `source system(s) ${unknownSystems.join(', ')} unknown to the SourceSystem code set: request them first (Kind OTHER, Subject SOURCE_SYSTEM), then audit again` } : {}) };
  if (!fresh.length) return { status: unknownSystems.length ? 409 : 200, ...res, ...(unknownSystems.length ? { error: res.notSent } : { note: name === 'governance-rules' ? `the same rule is already in ${c.dataProduct} (${[...new Set(c.records.map((x) => existingMap.get(x.key)).filter(Boolean))].join(', ') || 'present'}): not sent again` : byCode ? `${item} already exists in ${entity}: propose a mapping or a change request instead` : 'everything already exists' }) };
  if (dryRun) { console.log(`[dry run] POST ${HOST}/dm/api/rest/loads/${c.dataLocation} ${entity} x${fresh.length} job ${c.job} publisher ${c.publisher}`); return { status: 200, ...res, dryRun: true }; }
  const r = await fetch(`${HOST}/dm/api/rest/loads/${c.dataLocation}`, { method: 'POST', headers: { Authorization: `Bearer ${auth()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const txt = await r.text().catch(() => ''); let j = {}; try { j = JSON.parse(txt); } catch {}
  // a test run: a bare "HTTP 500" said nothing; keep the platform's message and errorId, and log the body
  if (!r.ok) { console.error(`load ${c.dataLocation} ${entity}: ${httpErrorLine(r.status, txt)}`); return { status: 502, ...res, error: `${r.status === 401 ? 'sign-in expired (sem auth login), ' : ''}${j.message || j.error || httpErrorLine(r.status, txt)}${j.errorId ? ` (errorId ${j.errorId})` : ''}: nothing was sent, retry` }; }
  // a FINISHED load does not mean the records were accepted: count what landed (GD or MI), up to 2 min
  const keyOf = name === 'reference-codes' ? (m) => `${entity}|${m.Code}` : name === 'governance-rules' ? (m) => m.Code : name === 'reference-mappings' ? (m) => `${m.FID_SourceSystem ?? m.SourceSystem?.Code ?? m.SourceSystem}|${m.CodeSet}|${m.SourceCode}` : (m) => m.RequestKey;
  const want = new Set(fresh.map((x) => x.key)); let landed = new Set();
  for (let i = 0; i < 12 && landed.size < want.size; i++) {
    await new Promise((ok) => setTimeout(ok, 10000));
    const filter = byCode ? codesIn() : name === 'reference-mappings' ? `ProposedBy = '${String(fresh[0].record.ProposedBy).replace(/'/g, "''")}'` : `RequestingDataProduct = '${String(fresh[0].record.RequestingDataProduct).replace(/'/g, "''")}'`;
    landed = new Set(); for (const view of VIEWS) for (const m of await query(c.dataLocation, entity, view, filter)) if (want.has(keyOf(m))) landed.add(keyOf(m));
  }
  const missing = [...want].filter((k) => !landed.has(k));
  const done = { ...res, loadId: j.loadId ?? j.load?.loadId ?? null, batchId: j.batchId ?? null, sentAt: new Date().toISOString(), review: c.review, landed: landed.size,
    ...(missing.length ? { missing, warning: `${missing.length} record(s) sent but not in ${c.dataLocation}: rejected by a validation or still in the batch; check the batch before sending again` } : {}) };
  fs.writeFileSync(sentF, JSON.stringify({ items: { ...readSent(dir, name), [sentKey]: done } }, null, 2));
  return { status: missing.length ? 207 : 200, ...done };
}

// ---------- CLI ----------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
  const dir = opt('dir') && path.resolve(opt('dir'));
  if (!dir) { console.error('--dir <report folder> is required'); process.exit(2); }
  const s = buildContributions(dir);
  for (const [n, l] of Object.entries(s)) console.log(`${n.padEnd(20)} ${String(l.length).padStart(4)}  -> ${TARGETS[n].dataProduct} ${TARGETS[n].entity || 'code set entities'}`);
  const name = opt('push');
  if (name && !opt('item')) {
    const f = path.join(dir, 'contributions', `${name}.json`); const sent = readSent(dir, name);
    if (fs.existsSync(f)) for (const it of contributionItems(JSON.parse(fs.readFileSync(f, 'utf8')))) {
      console.log(`  ${sent[it.item] ? 'sent ' : '     '} --item "${it.item}"  (${it.records.length} record(s))`);
      if (it.records.length > 1) for (const x of it.records) console.log(`  ${sent[`${it.item}#${String(x.key).split('|').pop()}`] ? 'sent ' : '     '}     --only "${String(x.key).split('|').pop()}"`);
    }
    console.error('--item <id> is required: each contribution is sent alone, by the owner'); process.exit(2);
  }
  if (name) {
    const dry = args.includes('--dry-run') || !args.includes('--yes');
    if (dry && !args.includes('--dry-run')) console.log('(no --yes: dry run only; pushing writes to the tenant and is the owner\'s decision)');
    let r; try { r = await pushContribution(dir, name, { item: opt('item'), only: opt('only'), dryRun: dry }); } catch (e) { console.error(e.message); process.exit(1); } // a test run: an expired sign-in says so
    console.log(JSON.stringify(r, null, 2)); process.exit(r.status === 200 ? 0 : 1); // 207: sent, some records did not land; 409: nothing sendable
  }
}
