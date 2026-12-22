#!/usr/bin/env node
// Fixed profiling of a data product's source records for the data quality report.
// Same input, same numbers: every finding has a fixed id, a fixed definition and a count. What is
// profiled and how is declared in a profile configuration (see profile-config.example.json and the
// check catalog skills/dq-report/references/check-catalog.md); the agent never counts.
//
//   node <plugin>/tools/profile.mjs --config <profile-config.json> [--out <folder>]
//   node <plugin>/tools/profile.mjs --config <profile-config.json> --inventory
//        writes <out>/inventory.json instead: per entity and field, fill rate, distinct values, top
//        values, shapes and a few sample rows; what the auditors read to propose checks
//        --no-values: no top values and no sample rows (shapes, fill rates and lengths only), for a
//        blind run where the values must not be read before the audit (e2e tests)
//
// Sources are CSV or JSON exports, or the records loaded in a data location (REST, read only); each
// source feeds one entity (default: the main entity of the configuration). Reference checks read the
// ReferenceData code sets over REST with the token of `sem auth token` (never printed). The tenant and
// the data locations come from sdp-toolkit.config.json unless the profile configuration sets them.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { loadConfig, getKey, semToken, semTarget, httpErrorLine } from './toolkit-config.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const has = (k) => args.includes(`--${k}`);
function fail(m) { console.error(m); process.exit(2); }
if (!opt('config')) fail('--config <profile-config.json> is required (template: <plugin>/tools/profile-config.example.json)');
const CONF_FILE = path.resolve(opt('config'));
const C = JSON.parse(fs.readFileSync(CONF_FILE, 'utf8'));
const BASE = path.dirname(CONF_FILE);
const TK = loadConfig();
const DP = C.dataProduct || fail('dataProduct missing in the profile configuration');
const MAIN = C.entity || 'main';
const OUT = path.resolve(opt('out', path.resolve(BASE, C.output || 'output')));
const HOST = String(C.tenant || getKey(TK, 'tenant.url') || '').replace(/\/+$/, '');
// ReferenceData lives on the referentials target (referentials.url, else tenant.url); "tenant" in the
// profile configuration still sets both when referentials.url is not set (single tenant)
const REF_HOST = String(getKey(TK, 'referentials.url') ? semTarget(TK, 'referentials').url : HOST).replace(/\/+$/, '');
const REF_DL = C.referenceData?.dataLocation || getKey(TK, 'referenceData.dataLocation') || '';
const DP_DL = C.dataLocation || getKey(TK, `dataProducts.${DP}.dataLocation`) || '';
const ID = C.idField || 'id', NAME = C.nameField || 'name';
// ReferenceData configured: an offline format / allowed-values check on a field that a code set
// governs (country, currency...) proposes no mapping. Name those checks: the skill proposes a
// `reference` check (referenceEntity, mapping { codeSet, sourceSystems }) in their place.
const CODESET_FIELD = /country|currency|language|lang$|uom|unit.?of.?measure|incoterm|payment.?term/i;
if (REF_DL) {
  const refFields = new Set((C.checks || []).filter((c) => /^reference/.test(c.type)).map((c) => c.field));
  const offline = (C.checks || []).filter((c) => ['format', 'allowed-values'].includes(c.type) && CODESET_FIELD.test(String(c.field || '')) && !refFields.has(c.field));
  if (offline.length) console.log(`warning: ReferenceData is configured (${REF_DL}) but ${offline.map((c) => `${c.id} (${c.type} on ${c.field})`).join(', ')} check${offline.length > 1 ? '' : 's'} a code set offline: replace with a \`reference\` check (referenceEntity, mapping { codeSet, sourceSystems }) so that unresolved values become proposed mappings (check-catalog.md § 3)`);
}

// ---------- REST reads (read only) ----------
const tokens = {};
// which: 'tenant' (the data product's records) or 'referentials' (ReferenceData code sets and mappings)
async function gd(dl, entity, view = 'GD', filter = '', soft = false, which = 'tenant') {
  const host = which === 'referentials' ? REF_HOST : HOST;
  if (!host) fail(which === 'referentials' ? 'ReferenceData URL unknown: set referentials.url or tenant.url in sdp-toolkit.config.json' : 'tenant URL unknown: set tenant.url in sdp-toolkit.config.json (or "tenant" in the profile configuration)');
  if (!dl) fail(`data location unknown for ${entity}`);
  let token; try { token = (tokens[which] ??= semToken(which)); } catch (e) { fail(e.message); } // stops when the sem profile is signed in to another tenant
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const q = new URLSearchParams({ $limit: '1000', $offset: String(offset) }); if (filter) q.set('$f', filter);
    const r = await fetch(`${host}/dm/api/rest/query/${dl}/${entity}/${view}?${q}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) { if (soft) return []; fail(`${dl}/${entity}/${view}: ${httpErrorLine(r.status, await r.text().catch(() => ''))}`); }
    const recs = (await r.json()).records || [];
    out.push(...recs);
    if (recs.length < 1000) return out;
  }
}
const refCache = new Map();
// offline: referenceData.files { "<Entity>": "<file.json>" } (array of records, as the REST query
// returns them) replaces the REST read; a filter "Attr = 'value'" is applied to the file
const refFile = (spec) => {
  const e = spec.referenceEntity || spec.entity, file = C.referenceData?.files?.[e];
  if (!file) return null;
  let recs = JSON.parse(fs.readFileSync(path.resolve(BASE, file), 'utf8'));
  const m = /^\s*(\w+)\s*=\s*'([^']*)'\s*$/.exec(spec.filter || '');
  if (m) recs = recs.filter((r) => String(r[m[1]]) === m[2]);
  return Promise.resolve(recs);
};
const refEntity = (spec) => {
  const off = refFile(spec); if (off) return off;
  const dl = spec.dataLocation || REF_DL;
  if (!dl && spec.soft) return Promise.resolve([]);
  if (!dl) fail(`check on ${spec.entity}: no ReferenceData data location (referenceData.dataLocation in sdp-toolkit.config.json)`);
  const e = spec.referenceEntity || spec.entity, k = `${dl}/${e}/${spec.filter || ''}`;
  if (!refCache.has(k)) refCache.set(k, gd(dl, e, 'GD', spec.filter || '', !!spec.soft, 'referentials'));
  return refCache.get(k);
};

// ---------- sources, normalized to the field names of the configuration ----------
function csv(file, sep) {
  // RFC 4180: quoted fields may hold the separator, doubled quotes and line breaks
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"' && f === '') q = true;
    else if (c === sep) { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  const [cols, ...lines] = rows;
  // values are read as written (the whitespace check needs them); value() trims them for every other check
  return lines.map((l) => Object.fromEntries(l.map((v, i) => [cols[i], v])));
}
const pick = (o, p) => String(p).split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
const blank = (v) => v == null || String(v).trim() === '';
// a field is a column/path, or { from, map: {value: label}, empty, nonEmpty, match/then/else }, or a
// list of them: the first that is not empty (rehearsal 22 Dec: the golden records of two ERPs keep the
// source key in SrcSupplierId or SrcVendorCode; ["SrcSupplierId", "SrcVendorCode"] shows either)
function value(raw, spec) {
  if (Array.isArray(spec)) { for (const s of spec) { const v = value(raw, s); if (!blank(v)) return v; } return null; }
  if (typeof spec === 'string') { const v = pick(raw, spec); return blank(v) ? null : typeof v === 'string' ? v.trim() : v; }
  const v0 = pick(raw, spec.from), v = typeof v0 === 'string' ? v0.trim() : v0;
  if (spec.map && !blank(v) && String(v) in spec.map) return spec.map[String(v)];
  if (blank(v)) return spec.empty ?? null;
  if (spec.nonEmpty !== undefined) return spec.nonEmpty;
  if (spec.match) return new RegExp(spec.match, 'i').test(String(v)) ? (spec.then ?? true) : (spec.else ?? false);
  return v;
}
async function readSource(s) {
  let rows;
  if (s.format === 'rest') rows = await gd(s.dataLocation || DP_DL, s.restEntity || s.entity, s.view || 'MI', s.filter || '');
  else {
    const dir = path.resolve(BASE, C.sourcesFolder || '.');
    const f = fs.readdirSync(dir).find((x) => new RegExp(s.file, 'i').test(x));
    if (!f) fail(`source ${s.name}: no file matching ${s.file} in ${dir}`);
    const file = path.join(dir, f);
    if (s.format === 'csv') rows = csv(file, s.separator || ',');
    else if (s.format === 'json') { const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); rows = s.records ? pick(j, s.records) : j; }
    else fail(`source ${s.name}: format csv, json or rest`);
  }
  if (!Array.isArray(rows)) fail(`source ${s.name}: no record list (check "records")`);
  // the entity of the profile the source feeds; a REST source reads restEntity (default: the same name)
  const entity = s.entity || MAIN;
  return rows.map((raw) => {
    const r = { source: s.publisher || s.name, _entity: entity };
    // the raw value of each field is kept (not enumerable) for the whitespace check: value() trims
    const rawOf = {}; Object.defineProperty(r, '_raw', { value: rawOf, enumerable: false });
    const rawPick = (spec) => (Array.isArray(spec) ? spec.map(rawPick).find((v) => !blank(v)) ?? spec.map(rawPick).find((v) => v !== undefined) : pick(raw, typeof spec === 'string' ? spec : spec.from));
    if (s.fields) for (const [k, spec] of Object.entries(s.fields)) { r[k] = value(raw, spec); rawOf[k] = rawPick(spec); }
    else for (const [k, v] of Object.entries(raw)) { r[k] = blank(v) ? null : typeof v === 'string' ? v.trim() : v; rawOf[k] = v; }
    return r;
  });
}
const ALL = (await Promise.all((C.sources || []).map(readSource))).flat();
// uniqueness on records already loaded reads the golden records (GD): the master records (MI) of a
// merged group are still two rows, so a merge never showed in the report
const UNIQ = new Set(['unique', 'duplicates', 'fuzzy-duplicates', 'duplicate-conflicts']);
const GDALT = new Map();
// rehearsal 18 Dec: a source filtered on its publisher (PublisherID = 'ERP_FR') failed with HTTP 400
// on GD, where a golden record has no publisher. A publisher filter is dropped on GD, and the golden
// records of one entity are read once for all the sources that feed it (source "golden").
const GDREAD = new Set();
for (const s of (C.sources || []).filter((x) => x.format === 'rest' && (x.view || 'MI') !== 'GD' && x.uniquenessView !== 'MI')) {
  const byPublisher = /PublisherID/i.test(s.filter || '');
  const k = `${s.dataLocation || DP_DL}|${s.restEntity || s.entity || MAIN}|${byPublisher ? '' : s.filter || ''}`;
  if (GDREAD.has(k)) { GDALT.set(s.publisher || s.name, []); continue; }
  GDREAD.add(k);
  GDALT.set(s.publisher || s.name, await readSource({ ...s, view: 'GD', ...(byPublisher ? { filter: '', publisher: 'golden' } : {}) }));
}
if (!ALL.length) fail('no record read: check "sources" in the profile configuration');
const ENT = {};
for (const r of ALL) (ENT[r._entity] ??= []).push(r);
const rowsOf = (e) => ENT[e || MAIN] || fail(`no source feeds entity ${e || MAIN} (sources: ${Object.keys(ENT).join(', ')})`);
const count = (rows) => rows.reduce((a, r) => ((a[r.source] = (a[r.source] || 0) + 1), a), {});

// ---------- inventory mode ----------
if (has('inventory')) {
  const shape = (v) => String(v).replace(/[A-Z]/g, 'A').replace(/[a-z]/g, 'a').replace(/\d/g, '9').slice(0, 30);
  const inv = { dataProduct: DP, generatedAt: new Date().toISOString(), entities: {} };
  for (const [e, rows] of Object.entries(ENT)) {
    const fields = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !k.startsWith('_'));
    inv.entities[e] = { records: rows.length, bySource: count(rows), fields: Object.fromEntries(fields.map((f) => {
      const vals = rows.map((r) => r[f]).filter((v) => !blank(v)).map(String);
      const freq = (xs) => Object.entries(xs.reduce((a, v) => ((a[v] = (a[v] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]);
      const fv = freq(vals);
      return [f, { filled: vals.length, fillRate: Math.round((100 * vals.length) / rows.length), distinct: fv.length,
        top: args.includes('--no-values') ? undefined : fv.slice(0, 8), shapes: freq(vals.map(shape)).slice(0, 5), minLength: vals.length ? Math.min(...vals.map((v) => v.length)) : 0,
        maxLength: vals.length ? Math.max(...vals.map((v) => v.length)) : 0 }];
    })), sample: args.includes('--no-values') ? undefined : rows.slice(0, 5).map(({ _entity, ...r }) => r) };
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'inventory.json'), JSON.stringify(inv, null, 2));
  console.log(`inventory.json: ${Object.entries(ENT).map(([e, r]) => `${e} ${r.length}`).join(', ')} -> ${OUT}`);
  process.exit(0);
}

// ---------- helpers ----------
const key = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const ex = (r, v) => ({ source: r.source, id: r[ID] ?? null, name: r[NAME] ?? null, value: v ?? null });
// examples: first the distinct values, so three examples show three different problems
const examples = (rows, show) => {
  const f = typeof show === 'function' ? show : show ? (r) => r[show] : () => undefined;
  const seen = new Set(), first = [];
  for (const r of rows) { const k = String(f(r)); if (!seen.has(k)) { seen.add(k); first.push(r); } }
  return [...first, ...rows].filter((r, i, a) => a.indexOf(r) === i).slice(0, 3).map((r) => ex(r, f(r)));
};
const mod97 = (s) => { let rem = 0; for (const ch of s) { const d = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55); for (const x of d) rem = (rem * 10 + Number(x)) % 97; } return rem === 1; };
// ISO 13616: an IBAN is checked after moving its country code and check digits to the end.
const iban = (s) => s.length > 4 && mod97(s.slice(4) + s.slice(0, 4));
const CHECKSUM = { mod97, iban };
const formatOk = (chk, v) => {
  if (blank(v)) return true;
  const s = chk.upperCase ? String(v).toUpperCase() : String(v);
  if (chk.pattern && !new RegExp(chk.pattern).test(s)) return false;
  if (chk.checksum && !CHECKSUM[chk.checksum]?.(s)) return false;
  return true;
};
// well-known aliases of a code set: a value that is an existing code written differently (UK is GB,
// E is ES on a vehicle plate). Used for suggestions only when the target code exists; "aliases": false
// on a check turns them off, "aliases": {...} adds to them.
// a test run: a hard-coded translation contradicts reference-data ("never hard-code a translation"). The
// built-in aliases are only an offline fallback, when the code set is read from a snapshot file
// (referenceData.files) and not from ReferenceData; their suggestions say suggestionSource "builtin".
const KNOWN_ALIASES = {
  COUNTRY: { UK: 'GB', EL: 'GR', E: 'ES', D: 'DE', F: 'FR', I: 'IT', A: 'AT', B: 'BE', P: 'PT', NL: 'NL', IRL: 'IE', S: 'SE', FIN: 'FI', N: 'NO', L: 'LU', CH: 'CH', DK: 'DK', PL: 'PL', CZ: 'CZ', GBR: 'GB', DEU: 'DE', FRA: 'FR', ESP: 'ES', ITA: 'IT', AUT: 'AT', BEL: 'BE', NLD: 'NL', CHE: 'CH', USA: 'US' },
};
// codes withdrawn from their standard: never a code to create, never a mapping (an amount in FRF is
// not an amount in EUR); the record must be corrected at the source or rejected
const RETIRED = {
  CURRENCY: { FRF: 'EUR', DEM: 'EUR', ITL: 'EUR', ESP: 'EUR', BEF: 'EUR', NLG: 'EUR', ATS: 'EUR', PTE: 'EUR', FIM: 'EUR', IEP: 'EUR', LUF: 'EUR', GRD: 'EUR', SIT: 'EUR', CYP: 'EUR', MTL: 'EUR', SKK: 'EUR', EEK: 'EUR', LVL: 'EUR', LTL: 'EUR', HRK: 'EUR' },
};
const codeSetOf = (spec) => String(spec.mapping?.codeSet || spec.codeSet || spec.referenceEntity || spec.entity || '').toUpperCase();
const offlineRef = (spec) => !!C.referenceData?.files?.[spec.referenceEntity || spec.entity];
const builtinAliasesOf = (spec) => (spec.aliases === false || !offlineRef(spec) ? {} : KNOWN_ALIASES[codeSetOf(spec)] || {});
const aliasesOf = (spec) => (spec.aliases === false ? {} : { ...builtinAliasesOf(spec), ...(spec.aliases || {}) });
// lists usable as the value of in / notIn: "@EU", "@SEPA"
const LISTS = {
  EU: ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'],
  SEPA: ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'CH', 'GB', 'MC', 'SM', 'VA', 'AD', 'AL', 'MD', 'ME', 'MK', 'RS'],
};
const listOf = (b) => (typeof b === 'string' && b.startsWith('@') ? LISTS[b.slice(1).toUpperCase()] || fail(`unknown list ${b} (${Object.keys(LISTS).map((x) => '@' + x).join(', ')})`) : [b].flat());
// a value resolved to its standard code, as the data product will do it: the code itself, an ACTIVE
// source code mapping of the record's source system ("mapping": { codeSet, sourceSystems }), a
// matchOn attribute, a label of <Entity>Translation, or a known alias. Duplicate keys and rule
// checks compare resolved codes, so FRA, France and FR are the same country.
// a code still PROPOSED (or RETIRED) is not usable: only ACTIVE codes resolve, as the lookup of the
// data product does (a test run: a proposed XK made two records look resolved and "not approved")
const usable = (recs) => recs.filter((c) => c.Status == null || c.Status === 'ACTIVE');
async function resolver(spec) {
  const recs = usable(await refEntity(spec)), CA = spec.codeAttribute || 'Code';
  const by = new Map();
  for (const c of recs) for (const a of [CA, ...(spec.matchOn || [])]) if (!blank(c[a]) && !by.has(key(c[a]))) by.set(key(c[a]), c);
  const RE = spec.referenceEntity || spec.entity, TR = spec.translations ?? `${RE}Translation`;
  if (TR !== 'none') for (const t of (await refEntity({ entity: TR, dataLocation: spec.dataLocation, soft: true })) || []) {
    const code = t[`FID_${RE}`] ?? t[RE]?.[CA] ?? t[RE]; const c = recs.find((x) => String(x[CA]) === String(code));
    if (c && !blank(t.Label) && !by.has(key(t.Label))) by.set(key(t.Label), c);
  }
  for (const [alias, code] of Object.entries(aliasesOf(spec))) { const c = recs.find((x) => x[CA] === code); if (c && !by.has(key(alias))) by.set(key(alias), c); }
  const maps = new Map(), M = spec.mapping;
  if (M?.codeSet) for (const m of await refEntity({ entity: M.entity || 'SourceCodeMapping', dataLocation: M.dataLocation, filter: `CodeSet = '${M.codeSet}' AND Status = 'ACTIVE'` })) {
    const c = recs.find((x) => String(x[CA]) === String(m.StandardCode)); if (c) maps.set(`${m.FID_SourceSystem ?? m.SourceSystem?.Code ?? m.SourceSystem}|${key(m.SourceCode)}`, c);
  }
  const sys = (r) => (r ? M?.sourceSystems?.[r.source] ?? M?.sourceSystem ?? r.source : null);
  return (v, r) => (blank(v) ? null : maps.get(`${sys(r)}|${key(v)}`) || by.get(key(v)) || null);
}
const TODAY = process.env.DQ_TODAY || new Date().toISOString().slice(0, 10); // DQ_TODAY: tests freeze the date
const comparable = (v) => {
  if (blank(v)) return null;
  if (v === 'today') return TODAY;
  const s = String(v).trim();
  if (/^-?\d+([.,]\d+)?$/.test(s)) return Number(s.replace(',', '.'));
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s); if (m) return m[1];
  const d = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(s); if (d) return `${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}`;
  return s;
};
const norm = (v) => String(v ?? '').trim().toUpperCase();
// condition language: leaf { field, op, value | valueField } or { all | any: [...] } or { not }
function test(cond, ctx) {
  if (cond.all) return cond.all.every((c) => test(c, ctx));
  if (cond.any) return cond.any.some((c) => test(c, ctx));
  if (cond.not) return !test(cond.not, ctx);
  const a = pick(ctx, cond.field), b = cond.valueField ? pick(ctx, cond.valueField) : cond.value;
  switch (cond.op) {
    case 'empty': return blank(a);
    case 'notEmpty': return !blank(a);
    case 'eq': return norm(a) === norm(b);
    case 'ne': return norm(a) !== norm(b);
    case 'in': return listOf(b).map(norm).includes(norm(a));
    case 'notIn': return !blank(a) && !listOf(b).map(norm).includes(norm(a));
    case 'matches': return !blank(a) && new RegExp(b, 'i').test(String(a));
    case 'notMatches': return !blank(a) && !new RegExp(b, 'i').test(String(a));
    case 'startsWith': return !blank(a) && !blank(b) && norm(a).startsWith(norm(b));
    case 'lt': case 'lte': case 'gt': case 'gte': {
      const x = comparable(a), y = comparable(b);
      if (x == null || y == null) return true; // nothing to compare: not a violation of the order
      return { lt: x < y, lte: x <= y, gt: x > y, gte: x >= y }[cond.op];
    }
    default: fail(`unknown operator ${cond.op}`);
  }
}
const condFields = (c) => (c.all || c.any ? (c.all || c.any).flatMap(condFields) : c.not ? condFields(c.not) : [c.field, c.valueField].filter(Boolean));
// index of the parent entity for joins, orphans and cardinality
function indexOf(entity, keyField, sameSource) {
  const m = new Map();
  for (const r of rowsOf(entity)) if (!blank(r[keyField])) { const k = (sameSource ? r.source + '|' : '') + norm(r[keyField]); m.set(k, [...(m.get(k) || []), r]); }
  return m;
}
const LEGAL = /\b(s\.?a\.?s?\.?u?|s\.?a\.?r\.?l|sarl|sas|sasu|eurl|gmbh|ag|kg|ohg|ug|ltd|limited|plc|llc|llp|inc|corp|corporation|co|company|bv|nv|spa|srl|sl|oy|ab|as|aps|kft|zrt|sp\s?z\s?o\.?o|the)\b/g;
const nameKey = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\./g, '').replace(/[^a-z0-9 ]/g, ' ').replace(LEGAL, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
const PLACEHOLDERS = ['N/A', 'NA', 'N.A.', 'NONE', 'NULL', 'NIL', 'UNKNOWN', 'INCONNU', 'UNBEKANNT', 'TBD', 'TBC', 'TODO', 'XXX', 'XX', 'X', '-', '--', '.', '?', '0', '00000', '000000', '0000000000', '999999', '9999999999', '1900-01-01', '01/01/1900', '1111111111', 'TEST', 'DUMMY', 'DEFAULT'];
const PII = { email: '[\\w.+-]+@[\\w-]+\\.[\\w.]+', phone: '(\\+|00)\\d[\\d ().-]{7,}\\d', iban: '\\b[A-Z]{2}\\d{2}[A-Z0-9]{11,30}\\b' };
const FAMILY = { missing: 'completeness', 'missing-all': 'completeness', format: 'validity', 'pattern-by': 'validity', 'allowed-values': 'validity', range: 'validity',
  placeholder: 'validity', reference: 'reference', 'reference-flag': 'reference', 'reference-match': 'consistency', rule: 'consistency', orphan: 'cross-entity',
  cardinality: 'cross-entity', 'hierarchy-cycle': 'cross-entity', unique: 'uniqueness', duplicates: 'uniqueness', 'fuzzy-duplicates': 'uniqueness',
  'duplicate-conflicts': 'uniqueness', whitespace: 'validity', temporal: 'temporal', outlier: 'temporal', 'unregistered-source': 'source', matches: 'source', 'pii-in-text': 'source' };

// ---------- checks ----------
const F = [], byId = new Map(), rowsById = new Map();
const REFT = new Set(['reference', 'reference-flag', 'reference-match', 'unregistered-source']);
const push = (chk, rows, extra = {}) => {
  const f = { id: chk.id, family: chk.family || FAMILY[chk.type], entity: (REFT.has(chk.type) ? chk.sourceEntity : chk.entity) || MAIN, title: chk.title, definition: chk.definition,
    // the fields it reads: build.mjs uses them to catch two tickets for one fix
    fields: [...new Set([chk.field, ...(chk.fields || [])].filter((x) => typeof x === 'string'))],
    count: rows.length, bySource: count(rows),
    // issue #6: the check as declared (its condition, tool-neutral), for the validation spec of the ticket
    check: Object.fromEntries(Object.entries(chk).filter(([k]) => !['id', 'title', 'definition', 'family', 'technical'].includes(k))), ...extra };
  F.push(f); byId.set(f.id, f); rowsById.set(f.id, rows);
};
// union-find groups of rows on a list of keys (each key: a list of parts); returns { groups, merges }
function group(rows, keys, partOf) {
  const parent = rows.map((_, i) => i);
  const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const merges = [];
  for (const k of keys) {
    const m = new Map();
    rows.forEach((r, i) => { const kk = partOf(r, k); if (kk == null) return; m.set(kk, [...(m.get(kk) || []), i]); });
    const before = new Set(rows.map((_, i) => root(i))).size;
    for (const ids of m.values()) for (const i of ids.slice(1)) parent[root(i)] = root(ids[0]);
    merges.push({ key: k.label || k.fields.map((p) => (typeof p === 'string' ? p : p.field)).join(' + '), merges: before - new Set(rows.map((_, i) => root(i))).size });
  }
  const g = new Map(); rows.forEach((r, i) => g.set(root(i), [...(g.get(root(i)) || []), r]));
  return { all: [...g.values()], merges };
}
const groupFinding = (chk, rows, gr, show, extra = {}) => {
  const dup = gr.all.filter((g) => g.length > 1), cross = dup.filter((g) => new Set(g.map((r) => r.source)).size > 1);
  push(chk, dup.flat(), { groups: dup.length, crossSourceGroups: cross.length, mergesByKey: gr.merges, estimatedReal: gr.all.length, ...extra,
    examples: (cross.length ? cross : dup).slice(0, 3).map((g) => ({ group: g.map((r) => ex(r, show(r))) })) });
  Object.defineProperty(byId.get(chk.id), '_groups', { value: dup, enumerable: false });
};

for (const chk of C.checks || []) {
  if (!/^[a-z0-9-]+$/.test(chk.id || '')) fail(`check ${JSON.stringify(chk.id)}: a kebab-case id`);
  if (byId.has(chk.id)) fail(`check ${chk.id}: duplicate id`);
  if (!chk.title || !chk.definition) fail(`check ${chk.id}: title and definition are required`);
  if (!FAMILY[chk.type]) fail(`check ${chk.id}: unknown type ${chk.type} (${Object.keys(FAMILY).join(', ')})`);
  const t = chk.type;
  // reference checks: "entity" (or "referenceEntity") is the ReferenceData entity, "sourceEntity" the source rows
  // "sources": [..] limits any check to some sources (publisher or source name)
  let R0 = rowsOf(REFT.has(t) ? chk.sourceEntity : chk.entity);
  if (UNIQ.has(t) && GDALT.size) { const e = chk.entity || MAIN; R0 = R0.filter((r) => !GDALT.has(r.source)).concat([...GDALT.values()].flat().filter((r) => r._entity === e)); }
  const R = chk.sources ? R0.filter((r) => [chk.sources].flat().includes(r.source)) : R0;
  if (t === 'missing') { const bad = R.filter((r) => blank(r[chk.field])); push(chk, bad, { examples: examples(bad) }); }
  else if (t === 'missing-all') { const bad = R.filter((r) => chk.fields.every((f) => blank(r[f]))); push(chk, bad, { examples: examples(bad) }); }
  else if (t === 'format') {
    const bad = R.filter((r) => !formatOk(chk, r[chk.field]));
    const extra = { examples: examples(bad, chk.field) };
    if (chk.upperCase) { const lower = R.filter((r) => !blank(r[chk.field]) && String(r[chk.field]) !== String(r[chk.field]).toUpperCase() && formatOk(chk, r[chk.field])); extra.lowerCase = { count: lower.length, examples: examples(lower, chk.field) }; }
    push(chk, bad, extra);
  } else if (t === 'whitespace') {
    // leading or trailing spaces, doubled inner spaces, tabs or line breaks in the raw source value:
    // the load keeps them, and "ACME " and "ACME" are then two different values
    const badField = (r, f) => { const v = r._raw?.[f] ?? r[f]; return typeof v === 'string' && v.trim() !== '' && (v !== v.trim() || / {2,}|[\t\r\n]/.test(v)); };
    const per = {}; const bad = R.filter((r) => { let hit = false; for (const f of chk.fields) if (badField(r, f)) { per[f] = (per[f] || 0) + 1; hit = true; } return hit; });
    push(chk, bad, { byField: per, examples: examples(bad, (r) => chk.fields.filter((f) => badField(r, f)).map((f) => `${f}="${r._raw?.[f] ?? r[f]}"`).join(', ')) });
  } else if (t === 'pattern-by') {
    const bad = R.filter((r) => { if (blank(r[chk.field])) return false; const p = chk.patterns[norm(r[chk.by])] ?? chk.default; return p ? !new RegExp(p).test(String(r[chk.field]).trim()) : false; });
    push(chk, bad, { examples: examples(bad, (r) => `${r[chk.by]}: ${r[chk.field]}`) });
  } else if (t === 'allowed-values') {
    const ok = new Set(chk.values.map(norm)); const bad = R.filter((r) => !blank(r[chk.field]) && !ok.has(norm(r[chk.field])));
    push(chk, bad, { examples: examples(bad, chk.field), distinctValues: [...new Set(bad.map((r) => String(r[chk.field])))].sort() });
  } else if (t === 'range') {
    const bad = R.filter((r) => { const v = comparable(r[chk.field]); if (v == null) return false; const lo = chk.min ?? chk.minExclusive, hi = chk.max ?? chk.maxExclusive;
      return (chk.min != null && v < comparable(lo)) || (chk.minExclusive != null && v <= comparable(lo)) || (chk.max != null && v > comparable(hi)) || (chk.maxExclusive != null && v >= comparable(hi)); });
    push(chk, bad, { examples: examples(bad, chk.field) });
  } else if (t === 'placeholder') {
    const ph = new Set((chk.values || PLACEHOLDERS).map(norm));
    const per = {}; const bad = R.filter((r) => { let hit = false; for (const f of chk.fields) if (!blank(r[f]) && ph.has(norm(r[f]))) { per[f] = (per[f] || 0) + 1; hit = true; } return hit; });
    push(chk, bad, { byField: per, examples: examples(bad, (r) => chk.fields.filter((f) => ph.has(norm(r[f]))).map((f) => `${f}=${r[f]}`).join(', ')) });
  } else if (t === 'reference') {
    const all = await refEntity(chk), refs = usable(all), CA = chk.codeAttribute || 'Code';
    const codes = new Set(refs.map((c) => String(c[CA])));
    // trim and upper case are allowed normalisations (the lookup enrichers apply them): ' eur' is EUR
    const isCode = (v) => codes.has(String(v)) || (chk.normalize !== false && codes.has(norm(v)));
    // optional: source code mappings of ReferenceData resolve a source value (ACTIVE), or mark it
    // as already proposed (PROPOSED, or RETIRED: refused, never proposed again)
    const M = chk.mapping, sys = (r) => M?.sourceSystems?.[r.source] ?? M?.sourceSystem ?? r.source;
    const maps = new Map();
    if (M?.codeSet) for (const m of await refEntity({ entity: M.entity || 'SourceCodeMapping', dataLocation: M.dataLocation, filter: `CodeSet = '${M.codeSet}'` }))
      maps.set(`${m.FID_SourceSystem ?? m.SourceSystem?.Code ?? m.SourceSystem}|${m.SourceCode}`, m);
    const mapped = (r) => maps.get(`${sys(r)}|${r[chk.field]}`);
    const bad = R.filter((r) => (!blank(r[chk.field]) && !isCode(r[chk.field]) && mapped(r)?.Status !== 'ACTIVE') || (chk.required && blank(r[chk.field])));
    const extra = { examples: examples(bad, chk.field), distinctValues: [...new Set(bad.map((r) => r[chk.field] ?? ''))].map(String).sort() };
    if (M?.codeSet || chk.matchOn || chk.aliases) {
      // unresolved values, one per source system and value, with a suggested standard code: an
      // alias of the configuration, else a reference record whose code or matchOn attribute has
      // the same key (case, accents and punctuation ignored)
      const byKey = new Map();
      for (const c of refs) for (const a of [CA, ...(chk.matchOn || [])]) if (!blank(c[a]) && !byKey.has(key(c[a]))) byKey.set(key(c[a]), String(c[CA]));
      // labels of <Entity>Translation (Deutschland -> DE), as refdata resolve does; translations: "none" to skip
      const RE = chk.referenceEntity || chk.entity, TR = chk.translations ?? `${RE}Translation`;
      if (TR !== 'none') {
        const trs = await refEntity({ entity: TR, dataLocation: chk.dataLocation, soft: true });
        for (const t of trs || []) { const c = t[`FID_${RE}`] ?? t[RE]?.[CA] ?? t[RE]; if (c != null && !blank(t.Label) && !byKey.has(key(t.Label))) byKey.set(key(t.Label), String(c)); }
      }
      const al = Object.fromEntries(Object.entries(aliasesOf({ ...chk, codeSet: M?.codeSet })).filter(([, v]) => codes.has(String(v))).map(([k, v]) => [key(k), v]));
      const builtin = new Set(Object.keys(builtinAliasesOf({ ...chk, codeSet: M?.codeSet })).filter((k) => !(k in (chk.aliases || {}))).map(key));
      const suggest = (v) => (al[key(v)] != null ? [al[key(v)], builtin.has(key(v)) ? 'builtin' : 'config'] : byKey.has(key(v)) ? [byKey.get(key(v)), 'referenceData'] : [null, null]);
      const ret = RETIRED[String(M?.codeSet || chk.referenceEntity || chk.entity || '').toUpperCase()] || {};
      const u = new Map();
      for (const r of bad) { if (blank(r[chk.field])) continue; const k = `${sys(r)}|${r[chk.field]}`; const e = u.get(k) || { sourceSystem: sys(r), value: String(r[chk.field]), count: 0, ids: [] }; e.count++; if (e.ids.length < 3) e.ids.push(r[ID] ?? null); u.set(k, e); }
      // no code and no suggestion: the code is missing from the code set (missingCode), one request per value
      // a retired code (FRF) is neither a code to create nor a mapping: retired, with its replacement
      extra.unresolved = [...u.values()].map((e) => { const rv = ret[norm(e.value)]; const [suggestion, from] = rv ? [null, null] : suggest(e.value); return { ...e, suggestion, ...(suggestion ? { suggestionSource: from } : {}), missingCode: !suggestion && !rv, ...(rv ? { retired: true, replacedBy: rv } : {}), existingMapping: maps.get(`${e.sourceSystem}|${e.value}`)?.Status ?? null }; }).sort((a, b) => b.count - a.count);
      extra.contribution = { codeSet: M?.codeSet ?? null, referenceEntity: chk.referenceEntity || chk.entity, field: chk.field };
    }
    push(chk, bad, extra);
  } else if (t === 'reference-flag') {
    const res = await resolver(chk);
    const hit = R.filter((r) => { const c = res(r[chk.field], r); return c && c[chk.attribute] === chk.flagged; });
    push(chk, hit, { examples: examples(hit, chk.field), values: [...new Set(hit.map((r) => res(r[chk.field], r)[chk.codeAttribute || 'Code']))].sort() });
  } else if (t === 'reference-match') {
    // field resolves to a reference record; its attribute must equal another field of the record
    const res = await resolver(chk);
    const bad = R.filter((r) => { const c = res(r[chk.field], r); return c && !blank(c[chk.attribute]) && !blank(r[chk.equalsField]) && norm(c[chk.attribute]) !== norm(r[chk.equalsField]); });
    push(chk, bad, { examples: examples(bad, (r) => `${r[chk.field]} → ${res(r[chk.field], r)[chk.attribute]} ≠ ${r[chk.equalsField]}`) });
  } else if (t === 'rule') {
    // "derive": [{ "as": "CountryCode", "field": "Country", "resolve": { entity, mapping... } }]: the
    // resolved standard code of a field, usable in if / then (FRA and France compare as FR)
    const der = [];
    for (const d of chk.derive || []) der.push([d.as, d.field, await resolver(d.resolve), d.resolve.codeAttribute || 'Code']);
    const derived = (r) => (der.length ? Object.assign({}, r, Object.fromEntries(der.map(([as, fld, res, ca]) => [as, res(r[fld], r)?.[ca] ?? null]))) : r);
    let ctx = (r) => derived(r), joined = null;
    if (chk.join) {
      const idx = indexOf(chk.join.entity, chk.join.key || ID, chk.join.sameSource);
      joined = (r) => (blank(r[chk.join.field]) ? null : (idx.get((chk.join.sameSource ? r.source + '|' : '') + norm(r[chk.join.field])) || [])[0] || null);
      ctx = (r) => ({ ...derived(r), [chk.join.as || 'parent']: joined(r) || {} });
    }
    let bad = R.filter((r) => { if (joined && !joined(r)) return false; const c = ctx(r); return (!chk.if || test(chk.if, c)) && !test(chk.then, c); });
    const show = [...new Set([...condFields(chk.if || { all: [] }), ...condFields(chk.then)])];
    // a test run: a source with no column for a field the conditions read counted as "empty" (55 false
    // "IBAN missing" on ERP_DE). The fields read (derived names replaced by their field, joined ones
    // left out) are listed; the rows of a source with no such column are left out of the count and
    // the source is listed in notRead below.
    const jn = chk.join ? `${chk.join.as || 'parent'}.` : null;
    const read = [...new Set(show.flatMap((x) => { const d = der.find(([as]) => as === x); return d ? [d[1]] : jn && x.startsWith(jn) ? [] : [x]; }))];
    const noCol = new Set([...new Set(R.map((r) => r.source))].filter((src) => { const mine = R.filter((r) => r.source === src); return read.some((x) => mine.every((r) => r[x] === undefined)); }));
    if (noCol.size) bad = bad.filter((r) => !noCol.has(r.source));
    push(chk, bad, { fields: read, examples: examples(bad, (r) => { const c = ctx(r); return show.map((f) => `${f}=${pick(c, f) ?? '∅'}`).join(', '); }) });
  } else if (t === 'orphan') {
    const idx = indexOf(chk.target.entity, chk.target.field || ID, chk.sameSource);
    const bad = R.filter((r) => !blank(r[chk.field]) && !idx.has((chk.sameSource ? r.source + '|' : '') + norm(r[chk.field])));
    push(chk, bad, { examples: examples(bad, chk.field) });
  } else if (t === 'cardinality') {
    // issue #4: the children fields it reads (children.field and the where fields), named
    // <ChildEntity>.<field>; children of a source with no such column are left out of the count and the
    // source is listed in notRead; with sameSource, the parents of that source are left out too (they
    // would read as "too few")
    const CE = chk.children.entity, kidRows = rowsOf(CE);
    const kread = [...new Set([chk.children.field, ...condFields(chk.where || { all: [] })])];
    const kNoCol = {};
    for (const src of new Set(kidRows.map((c) => c.source))) { const mine = kidRows.filter((c) => c.source === src); const absent = kread.filter((x) => mine.every((c) => c[x] === undefined)); if (absent.length) kNoCol[src] = absent.map((x) => `${CE}.${x}`); }
    const kids = new Map();
    for (const c of kidRows) if (!kNoCol[c.source] && !blank(c[chk.children.field]) && (!chk.where || test(chk.where, c))) { const k = (chk.sameSource ? c.source + '|' : '') + norm(c[chk.children.field]); kids.set(k, (kids.get(k) || 0) + 1); }
    const n = (r) => kids.get((chk.sameSource ? r.source + '|' : '') + norm(r[chk.key || ID])) || 0;
    const bad = R.filter((r) => !(chk.sameSource && kNoCol[r.source]) && ((chk.min != null && n(r) < chk.min) || (chk.max != null && n(r) > chk.max)));
    push(chk, bad, { fields: kread.map((x) => `${CE}.${x}`), ...(Object.keys(kNoCol).length ? { notRead: kNoCol } : {}), tooFew: bad.filter((r) => chk.min != null && n(r) < chk.min).length, tooMany: bad.filter((r) => chk.max != null && n(r) > chk.max).length, examples: examples(bad, (r) => `${n(r)} ${chk.children.entity}`) });
  } else if (t === 'hierarchy-cycle') {
    const k = chk.key || ID, by = new Map(R.map((r) => [(chk.sameSource ? r.source + '|' : '') + norm(r[k]), r]));
    const bad = R.filter((r) => { const seen = new Set(); let cur = r; while (cur && !blank(cur[chk.field])) { const id = (chk.sameSource ? cur.source + '|' : '') + norm(cur[k]); if (seen.has(id)) return true; seen.add(id); cur = by.get((chk.sameSource ? cur.source + '|' : '') + norm(cur[chk.field])); if (cur === r) return true; } return false; });
    push(chk, bad, { examples: examples(bad, chk.field) });
  } else if (t === 'unique') {
    const m = new Map(); for (const r of R) { if (chk.fields.some((f) => blank(r[f]))) continue; const kk = (chk.scope === 'all' ? '' : r.source + '|') + chk.fields.map((f) => norm(r[f])).join('|'); m.set(kk, [...(m.get(kk) || []), r]); }
    const dup = [...m.values()].filter((g) => g.length > 1);
    push(chk, dup.flat(), { groups: dup.length, examples: dup.slice(0, 3).map((g) => ({ group: g.map((r) => ex(r, chk.fields.map((f) => r[f]).join(' / '))) })) });
  } else if (t === 'duplicates') {
    const excluded = new Set((chk.exclude || []).flatMap((id) => rowsById.get(id) || []));
    const real = R.filter((r) => !excluded.has(r));
    const resolvers = {};
    for (const k of chk.keys) for (const p of k.fields) if (typeof p === 'object' && p.resolve) resolvers[p.field] ??= await resolver(p.resolve);
    const part = (r, p) => {
      if (typeof p === 'string') return blank(r[p]) ? null : String(r[p]).replace(/[\s.\-/]/g, '').toUpperCase();
      if (blank(r[p.field])) return null;
      const c = resolvers[p.field]?.(r[p.field], r);
      return c ? String(c[p.resolve.codeAttribute || 'Code']) : key(r[p.field]);
    };
    const gr = group(real, chk.keys, (r, k) => {
      const valid = k.validIf ? C.checks.find((x) => x.id === k.validIf) : null;
      const f0 = (p) => (typeof p === 'string' ? p : p.field);
      // validIf checks the key part its format check reads (VatNumber), not every part (Country): run
      // of 18 Dec, a VAT + country key found 0 duplicates because the country failed the VAT pattern
      const checked = k.fields.map(f0).filter((f) => !valid?.field || f === valid.field);
      if (valid && !checked.every((f) => !blank(r[f]) && formatOk(valid, r[f]))) return null;
      const parts = k.fields.map((p) => part(r, p)); return parts.some((x) => x == null) ? null : parts.join('|');
    });
    const showKey = chk.keys[0].fields.map((p) => (typeof p === 'string' ? p : p.field));
    groupFinding(chk, real, gr, (r) => showKey.map((f) => r[f]).filter((x) => !blank(x)).join(' / ') || null, { excludedRecords: excluded.size });
  } else if (t === 'fuzzy-duplicates') {
    // no shared identifier: normalized name (legal forms, accents, word order) + the other fields as given
    const excluded = new Set((chk.exclude || []).flatMap((id) => rowsById.get(id) || []));
    const real = R.filter((r) => !excluded.has(r));
    const nameField = chk.nameField || NAME, others = chk.fields || [];
    const gr = group(real, [{ label: [nameField, ...others].join(' + '), fields: [nameField, ...others] }], (r) => {
      const n = nameKey(r[nameField]); if (n.length < (chk.minNameLength ?? 3) || others.some((f) => blank(r[f]))) return null;
      return [n, ...others.map((f) => key(r[f]))].join('|');
    });
    const dupKeyed = byId.get(chk.after);
    groupFinding(chk, real, gr, (r) => [r[nameField], ...others.map((f) => r[f])].join(' / '), { excludedRecords: excluded.size, estimatedReal: undefined, ...(dupKeyed ? { note: `compare with ${chk.after}` } : {}) });
  } else if (t === 'duplicate-conflicts') {
    const d = byId.get(chk.of); if (!d?._groups) fail(`check ${chk.id}: "of" must name a duplicates check declared before it`);
    const per = {}, hit = new Set();
    for (const f of chk.fields) { per[f] = 0; for (const g of d._groups) if (new Set(g.map((r) => key(r[f])).filter(Boolean)).size > 1) { per[f]++; hit.add(g); } }
    const f = { id: chk.id, family: chk.family || 'uniqueness', entity: chk.entity || MAIN, title: chk.title, definition: chk.definition, count: hit.size, unit: 'groups', conflictsByField: per,
      examples: [...hit].slice(0, 3).map((g) => ({ group: g.map((r) => ex(r, chk.fields.map((x) => r[x] ?? '–').join(', '))) })) };
    F.push(f); byId.set(f.id, f); rowsById.set(f.id, [...hit].flat());
  } else if (t === 'temporal') {
    const days = (v) => (Date.parse(TODAY) - Date.parse(comparable(v))) / 864e5;
    // issue #4: the where fields are read too; a source with no such column is left out (notRead below)
    const read = [...new Set([chk.field, ...condFields(chk.where || { all: [] })])];
    const noCol = new Set([...new Set(R.map((r) => r.source))].filter((src) => { const mine = R.filter((r) => r.source === src); return read.some((x) => mine.every((r) => r[x] === undefined)); }));
    const bad = R.filter((r) => { if (noCol.has(r.source)) return false; const v = comparable(r[chk.field]); if (v == null || typeof v !== 'string' || !/^\d{4}-/.test(v)) return false;
      return (chk.notFuture && v > TODAY) || (chk.olderThanDays != null && (!chk.where || test(chk.where, r)) && days(v) > chk.olderThanDays); });
    push(chk, bad, { fields: read, examples: examples(bad, chk.field) });
  } else if (t === 'outlier') {
    const vals = R.map((r) => comparable(r[chk.field])).filter((v) => typeof v === 'number').sort((a, b) => a - b);
    const q = (p) => vals[Math.min(vals.length - 1, Math.floor(p * (vals.length - 1)))];
    const q1 = q(0.25), q3 = q(0.75), k = chk.k ?? 3, lo = q1 - k * (q3 - q1), hi = q3 + k * (q3 - q1);
    const bad = vals.length < 8 ? [] : R.filter((r) => { const v = comparable(r[chk.field]); return typeof v === 'number' && (v < lo || v > hi); });
    push(chk, bad, { bounds: vals.length < 8 ? null : { low: lo, high: hi, median: q(0.5) }, examples: examples(bad, chk.field) });
  } else if (t === 'matches') {
    const re = new RegExp(chk.pattern, chk.flags ?? 'i');
    const hit = R.filter((r) => re.test(String(r[chk.field] ?? '')));
    push(chk, hit, { examples: examples(hit, chk.field), excludeFromDuplicates: !!chk.excludeFromDuplicates });
  } else if (t === 'pii-in-text') {
    const pats = (chk.patterns || Object.keys(PII)).map((p) => [p, new RegExp(PII[p] || p, 'i')]);
    const per = {}; const hit = R.filter((r) => { let h = false; for (const f of chk.fields) for (const [n, re] of pats) if (!blank(r[f]) && re.test(String(r[f]))) { per[n] = (per[n] || 0) + 1; h = true; } return h; });
    push(chk, hit, { byKind: per, examples: examples(hit, () => '(masked)') });
  } else if (t === 'unregistered-source') {
    const codes = new Set((await refEntity(chk)).map((c) => String(c[chk.codeAttribute || 'Code'])));
    // the source system of a row: its publisher (REST rows carry PublisherID; a file source has none
    // and is its own system), mapped to the SourceSystem code by publisherMap. A test run flagged every
    // loaded record because the REST source's name (LOADED) was compared instead.
    // A test run: the configuration mapped PublisherID to a field "publisher", r.PublisherID was undefined
    // and all 152 loaded rows fell back to "LOADED". The field read is the one the source maps from
    // PublisherID (or publisherField); "sources" and "sourceEntity" limit the rows (they were ignored).
    const pubField = Object.fromEntries((C.sources || []).map((s) => [s.publisher || s.name,
      Object.entries(s.fields || {}).find(([, v]) => (typeof v === 'string' ? v : v?.from) === 'PublisherID')?.[0] || 'PublisherID']));
    const sysOf = (r) => { const p = r[chk.publisherField || pubField[r.source] || 'PublisherID'] ?? r.source; return (chk.publisherMap || {})[p] ?? p; };
    const rows = (chk.sourceEntity ? rowsOf(chk.sourceEntity) : ALL).filter((r) => !chk.sources || [chk.sources].flat().includes(r.source));
    const unreg = [...new Set(rows.map(sysOf))].filter((s) => s != null && !codes.has(String(s)));
    push(chk, rows.filter((r) => unreg.includes(sysOf(r))), { systems: unreg, examples: [] });
  }
}
// a test run: a source with no column for a checked field counts 0 there, and 0 reads as "clean".
// Say which sources a check could not read (notRead), so the report does not credit them.
for (const f of F) {
  // a qualified field (parent.X of a join, <ChildEntity>.X of a cardinality) is not a column of this
  // entity: the check itself already left out what it could not read
  const rows = ENT[f.entity] || [], fl = (f.fields || []).filter((x) => !String(x).includes('.'));
  const notRead = { ...(f.notRead || {}) };
  // a check limited by "sources" does not read the others: no warning for a source it excludes
  const chk = (C.checks || []).find((c) => c.id === f.id), only = chk?.sources ? [chk.sources].flat() : null;
  for (const src of new Set(rows.map((r) => r.source))) {
    if (only && !only.includes(src)) continue;
    const mine = rows.filter((r) => r.source === src);
    const absent = fl.filter((x) => mine.every((r) => r[x] === undefined));
    if (absent.length) notRead[src] = absent;
  }
  if (Object.keys(notRead).length) { f.notRead = notRead; console.log(`warning: ${f.id} cannot read ${Object.entries(notRead).map(([s, x]) => `${x.join(', ')} in ${s}`).join('; ')} (no such column): its count leaves these records out`); }
}

const main = ENT[MAIN] || ALL;
const profile = {
  dataProduct: DP, entity: MAIN, entityLabel: C.entityLabel || 'record', entityLabelPlural: C.entityLabelPlural || `${C.entityLabel || 'record'}s`,
  dataLocation: DP_DL || null, generatedAt: new Date().toISOString(), records: main.length, bySource: count(main),
  entities: Object.fromEntries(Object.entries(ENT).map(([e, r]) => [e, r.length])),
  // issue #6: source field -> attribute of the data product model (Entity.Attribute), when known
  ...(C.attributes ? { attributes: C.attributes } : {}), findings: F };
fs.mkdirSync(OUT, { recursive: true });
// the previous profile is kept, so that the report shows each finding before and after a fix. A
// second run on the same records (the configuration changed, not the data) keeps the previous profile
// it compares with: run of 18 Dec, re-profiling after adding a check replaced the first audit.
profile.recordsFingerprint = createHash('sha256').update(JSON.stringify(ALL.map((r) => JSON.stringify(r)).sort())).digest('hex').slice(0, 16);
const PREV = path.join(OUT, 'profile.json');
if (fs.existsSync(PREV)) {
  let same = false; try { same = JSON.parse(fs.readFileSync(PREV, 'utf8')).recordsFingerprint === profile.recordsFingerprint; } catch {}
  if (same && fs.existsSync(path.join(OUT, 'profile.previous.json'))) console.log('same records as the last profile: profile.previous.json kept (the report still compares with the audit before)');
  else fs.copyFileSync(PREV, path.join(OUT, 'profile.previous.json'));
}
fs.writeFileSync(path.join(OUT, 'profile.json'), JSON.stringify(profile, null, 2));
console.log(`profile.json: ${Object.entries(profile.entities).map(([e, n]) => `${e} ${n}`).join(', ')} ${JSON.stringify(profile.bySource)} -> ${OUT}`);
for (const f of F) console.log(`  ${f.family.padEnd(13)} ${f.id.padEnd(30)} ${String(f.count).padStart(5)}${f.groups ? `  (${f.groups} groups${f.estimatedReal != null ? `, about ${f.estimatedReal} real ${profile.entityLabelPlural}` : ''})` : ''}`);
