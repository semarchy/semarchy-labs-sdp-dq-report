#!/usr/bin/env node
// Checks the agent's findings.json against profile.json and the governance rules in force, then
// renders report.html and issues/<ticket>.md from one fixed template. Exit code 1 with the list
// of problems when the check fails: fix findings.json and run it again.
//
//   node <plugin>/tools/build.mjs --dir <output folder of profile.mjs>
//
// The governance rules in force are read over REST from the GovernanceRules data location named in
// sdp-toolkit.config.json (governanceRules.dataLocation, entity, inForceFilter), with the token of
// `sem auth token` (never printed), or from --rules-file <json> (records with Code, Title, Statement).
//
//   node <plugin>/tools/build.mjs --dir <folder> --write-rules
//        only writes <folder>/rules.json (the rules in force, over REST) and stops: the main way to
//        get rules.json for the auditors (a test run: the MCP list of 65 rules was truncated by the client)
//
// <dir>/profile.json   written by profile.mjs: the numbers and examples (never edited by hand)
// <dir>/findings.json  written by the agent: the reading of the numbers (see the dq-report skill)
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, getKey, semToken, httpErrorLine } from './toolkit-config.mjs';
import { buildContributions, TARGETS, targetStatus } from './contribute.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
if (!opt('dir')) { console.error('--dir <output folder of profile.mjs> is required'); process.exit(2); }
const DIR = path.resolve(opt('dir'));
const TKC = loadConfig();
const HOST = String(opt('host', getKey(TKC, 'tenant.url') || '')).replace(/\/+$/, '');
const GOV = { dl: opt('rules-data-location', getKey(TKC, 'governanceRules.dataLocation') || ''), entity: getKey(TKC, 'governanceRules.entity') || 'GovernanceRule',
  filter: getKey(TKC, 'governanceRules.inForceFilter') || "LifecycleStatus = 'APPROVED'" };
async function fetchRules() {
  const q = new URLSearchParams({ $limit: '2000', $f: GOV.filter });
  const r = await fetch(`${HOST}/dm/api/rest/query/${GOV.dl}/${GOV.entity}/GD?${q}`, { headers: { Authorization: `Bearer ${semToken()}` } });
  if (!r.ok) { console.error(`${GOV.dl}/${GOV.entity}: ${httpErrorLine(r.status, await r.text().catch(() => ''))}`); process.exit(2); }
  return (await r.json()).records;
}
if (args.includes('--write-rules')) {
  if (!HOST || !GOV.dl) { console.error('--write-rules needs tenant.url and governanceRules.dataLocation in sdp-toolkit.config.json'); process.exit(2); }
  let recs; try { recs = await fetchRules(); } catch (e) { console.error(e.message); process.exit(2); }
  fs.mkdirSync(DIR, { recursive: true });
  // compact: the fields a reading needs (cost review 18 Dec: the full records, with rationale,
  // guidance and examples, were read by every auditor)
  const KEEP = ['Code', 'Title', 'Statement', 'RequirementLevel', 'Category'];
  const compact = recs.map((r) => Object.fromEntries(KEEP.filter((k) => r[k] != null).map((k) => [k, r[k]])));
  fs.writeFileSync(path.join(DIR, 'rules.json'), JSON.stringify({ source: `${GOV.dl}/${GOV.entity} GD ${GOV.filter}`, readAt: new Date().toISOString(), records: compact }, null, 1));
  console.log(`rules.json: ${recs.length} rule(s) in force (${GOV.filter}), fields ${KEEP.join(', ')} -> ${DIR}`);
  process.exit(0);
}
const read = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const P = read('profile.json');
// before / after: the counts of the previous profile (kept by profile.mjs), by finding id
const PREV = fs.existsSync(path.join(DIR, 'profile.previous.json')) ? JSON.parse(fs.readFileSync(path.join(DIR, 'profile.previous.json'), 'utf8')) : null;
const was = (f) => { const p = PREV?.findings?.find((x) => x.id === f.id); return p && p.count !== f.count ? ` <span class="mute" title="previous profile, ${esc(PREV.generatedAt?.slice(0, 10) || '')}">(was ${n(p.count)})</span>` : ''; };
// findings.json (summary, top risks, tickets) + one fragment per auditor in findings/<family>.json
// ({ findings: {...}, extraFindings: [...] }), merged here; a finding written twice is an error.
const A = fs.existsSync(path.join(DIR, 'findings.json')) ? read('findings.json') : {};
A.findings ??= {}; A.extraFindings ??= []; A.tickets ??= {};
const FRAG = path.join(DIR, 'findings');
const DOUBLE = [];
if (fs.existsSync(FRAG)) for (const f of fs.readdirSync(FRAG).filter((x) => x.endsWith('.json')).sort()) {
  const j = JSON.parse(fs.readFileSync(path.join(FRAG, f), 'utf8'));
  for (const [id, v] of Object.entries(j.findings || {})) { if (A.findings[id]) DOUBLE.push(`findings.${id}: written twice (findings/${f})`); A.findings[id] = v; }
  A.extraFindings.push(...(j.extraFindings || []));
  for (const [id, v] of Object.entries(j.tickets || {})) { if (A.tickets[id]) DOUBLE.push(`tickets.${id}: written twice (findings/${f})`); A.tickets[id] = v; }
}

// ---------- governance rules in force ----------
let ruleRecords;
const RULES_FILE = opt('rules-file') || (fs.existsSync(path.join(DIR, 'rules.json')) ? path.join(DIR, 'rules.json') : null);
if (RULES_FILE) { const j = JSON.parse(fs.readFileSync(RULES_FILE, 'utf8')); ruleRecords = j.records ?? j; }
else if (!HOST || !GOV.dl) {
  // no governance referential (the sdp-governance plugin is not used here): rule codes are not
  // checked; every finding must then say rules: [] and no governance gap is sent
  console.warn('governance rules: no governanceRules.dataLocation in sdp-toolkit.config.json (nor --rules-file); rule codes are not checked');
  ruleRecords = [];
} else {
  try { ruleRecords = await fetchRules(); } catch (e) { console.error(e.message); process.exit(2); }
}
const RULES = new Map(ruleRecords.map((x) => [x.Code, x]));
const DPN = P.dataProduct || 'Data product', ONE = P.entityLabel || 'record', MANY = P.entityLabelPlural || `${ONE}s`;

// ---------- check ----------
const E = [...DOUBLE];
const TICKETS = ['validation', 'enrichment', 'matching'];
const MANDATORY = P.findings.map((f) => f.id);
const PF = new Map(P.findings.map((f) => [f.id, f]));
const str = (v, where, min = 1) => { if (typeof v !== 'string' || v.trim().length < min) E.push(`${where}: text missing`); };
const rules = (v, where) => { if (!Array.isArray(v)) E.push(`${where}: a list of rule codes ([] for a governance gap)`); else for (const c of v) if (!RULES.has(c)) E.push(`${where}: ${c} is not a governance rule in force`); };

if (!Array.isArray(A.summary) || A.summary.length < 3 || A.summary.length > 5) E.push('summary: 3 to 5 lines');
if (!Array.isArray(A.topRisks) || A.topRisks.length !== 3) E.push('topRisks: exactly 3');
else A.topRisks.forEach((t, i) => { if (!PF.has(t.finding) && !(A.extraFindings || []).some((x) => x.id === t.finding)) E.push(`topRisks[${i}]: unknown finding ${t.finding}`); str(t.text, `topRisks[${i}].text`, 20); });
const AF = A.findings || {};
// a check that found nothing needs no auditor (cost review 18 Dec): with no reading written, it is
// filled here, "fixed" when the previous profile counted records
for (const f of P.findings) if (f.count === 0 && !AF[f.id]) {
  const p = PREV?.findings?.find((x) => x.id === f.id)?.count;
  AF[f.id] = { rules: null, impact: p ? `No record affected any more: ${p} in the previous profile.` : 'No record affected in the profiled data.',
    fix: p ? 'Fixed; keep the check.' : 'Nothing to fix.', ticket: 'none', auto: true };
}
for (const id of MANDATORY) {
  const p = PF.get(id), a = AF[id];
  if (!p) { E.push(`profile.json has no ${id}: run profile.mjs again`); continue; }
  if (!a) { E.push(`findings.${id}: missing`); continue; }
  if (!a.auto) rules(a.rules, `findings.${id}.rules`); str(a.impact, `findings.${id}.impact`, 30); str(a.fix, `findings.${id}.fix`, 15);
  if (![...TICKETS, 'none'].includes(a.ticket)) E.push(`findings.${id}.ticket: one of ${TICKETS.join(', ')} or none`);
  if ('count' in a && a.count !== p.count) E.push(`findings.${id}.count: ${a.count} differs from the profile (${p.count}); do not restate counts, they come from profile.json`);
}
for (const id of Object.keys(AF)) if (!PF.has(id)) E.push(`findings.${id}: not a profile finding; put it in extraFindings`);
(A.extraFindings || []).forEach((x, i) => {
  const w = `extraFindings[${i}]`;
  if (!/^[a-z0-9-]+$/.test(x.id || '') || PF.has(x.id)) E.push(`${w}.id: a new kebab-case id`);
  str(x.title, `${w}.title`); str(x.evidence, `${w}.evidence`, 20); str(x.impact, `${w}.impact`, 30); str(x.fix, `${w}.fix`, 15);
  if (x.rules?.length) rules(x.rules, `${w}.rules`);
  if (![...TICKETS, 'none'].includes(x.ticket)) E.push(`${w}.ticket: one of ${TICKETS.join(', ')} or none`);
});
// one ticket per finding that needs one (ticket validation, enrichment or matching), keyed by the
// finding id: each is one decision of the owner, pushed alone from the report
const TYPE = new Map([...MANDATORY.map((id) => [id, AF[id]?.ticket]), ...(A.extraFindings || []).map((x) => [x.id, x.ticket])].filter(([, t]) => TICKETS.includes(t)));
const USED = [...TYPE.keys()];
for (const id of Object.keys(A.tickets || {})) if (!TYPE.has(id)) E.push(`tickets.${id}: ${TICKETS.includes(id) ? 'tickets are keyed by finding id now, one per finding, not by type' : 'no finding with this id has a ticket; remove it, or give the finding a ticket type'}`);
// two tickets of the same type on the same field of the same entity are usually one fix written
// twice (a test run: payment terms range and outlier gave two tickets and two rules, DQ-106 = DQ-108).
// Keep one (ticket none on the other, "seeAlso" naming the one kept), or say why both are needed
// in "distinct" on one of them.
const fieldsOf = (id) => (PF.get(id)?.fields || (A.extraFindings || []).find((x) => x.id === id)?.fields || []);
const entOf = (id) => PF.get(id)?.entity || (A.extraFindings || []).find((x) => x.id === id)?.entity;
const noteOf = (id) => AF[id]?.distinct || (A.extraFindings || []).find((x) => x.id === id)?.distinct;
for (let i = 0; i < USED.length; i++) for (let j = i + 1; j < USED.length; j++) {
  const a = USED[i], b = USED[j];
  if (TYPE.get(a) !== TYPE.get(b) || entOf(a) !== entOf(b) || noteOf(a) || noteOf(b)) continue;
  const same = fieldsOf(a).filter((f) => fieldsOf(b).includes(f));
  if (same.length) E.push(`findings ${a} and ${b}: two ${TYPE.get(a)} tickets on ${same.join(', ')}; keep one (ticket none and seeAlso on the other) or write "distinct": "<why both>" on one`);
}
// a test run: four matching tickets for one duplicates defect (duplicates, fuzzy duplicates, conflicts,
// golden duplicates of the loaded copies). The duplicates of one entity (a Loaded<Entity> copy is the
// same entity) give one matching ticket; the others take ticket none and seeAlso, unless "distinct".
const base = (e) => String(e || '').replace(/^Loaded(?=[A-Z])/, '');
const MATCH = new Map(); for (const id of USED.filter((x) => TYPE.get(x) === 'matching' && !noteOf(x))) MATCH.set(base(entOf(id)), [...(MATCH.get(base(entOf(id))) || []), id]);
for (const [e, ids] of MATCH) if (ids.length > 1) E.push(`findings ${ids.join(', ')}: ${ids.length} matching tickets for the duplicates of ${e || 'the main entity'}; keep one (ticket none and seeAlso on the others) or write "distinct": "<why both>" on one`);
// a test run: tickets were given without reading the model. A finding with a ticket says which objects of
// the data product were read (modelRead, [] with modelReadNote when it has none): warned, not refused.
const modelRead = (id) => AF[id]?.modelRead ?? (A.extraFindings || []).find((x) => x.id === id)?.modelRead;
const unread = USED.filter((id) => !Array.isArray(modelRead(id)));
if (unread.length) console.warn(`warning: ${unread.length} finding(s) with a ticket do not say which model objects were read (modelRead): ${unread.join(', ')}`);
for (const id of USED) {
  const t = TYPE.get(id), k = A.tickets?.[id], w = `tickets.${id}`;
  if (!k) { E.push(`${w}: missing (the finding has ticket ${t})`); continue; }
  str(k.title, `${w}.title`, 10); if (!String(k.title).startsWith(`[${t}] ${DPN}: `)) E.push(`${w}.title: starts with "[${t}] ${DPN}: "`); str(k.summary, `${w}.summary`, 20);
  if (!Array.isArray(k.expectedBehaviour) || !k.expectedBehaviour.length) E.push(`${w}.expectedBehaviour: at least one line`);
  if (!Array.isArray(k.ownerCheck) || !k.ownerCheck.length) E.push(`${w}.ownerCheck: at least one line`);
}
if (E.length) { console.error(`findings.json: ${E.length} problem(s)\n- ` + E.join('\n- ')); process.exit(1); }

// ---------- render ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (x) => Number(x).toLocaleString('en-US');
const src = (o) => Object.entries(o || {}).map(([k, v]) => `${k} ${v}`).join(' · ');
const all = [
  ...MANDATORY.map((id) => ({ ...PF.get(id), ...AF[id], extra: false })),
  ...(A.extraFindings || []).map((x) => ({ ...x, count: null, examples: [], extra: true }))];
const SRC = Object.keys(P.bySource);
const COL = ['#2563eb', '#f59e0b', '#8b5cf6', '#10b981'];
const col = (s) => COL[SRC.indexOf(s) % COL.length];
const pct = (x) => Math.round((100 * x) / P.records);
const stack = (by, total = P.records, h = 14) => `<div class="stk" style="height:${h}px">${SRC.map((s) => (by?.[s] ? `<i style="width:${(100 * by[s]) / total}%;background:${col(s)}" title="${esc(s)}: ${by[s]}"></i>` : '')).join('')}</div>`;
const donut = (v, total = P.records, size = 74) => { const r = 30, c = 2 * Math.PI * r, f = Math.min(1, v / total); return `<svg class="don" viewBox="0 0 80 80" width="${size}" height="${size}" aria-hidden="true"><circle cx="40" cy="40" r="${r}" fill="none" stroke="#eee" stroke-width="12"/><circle cx="40" cy="40" r="${r}" fill="none" stroke="#e4002b" stroke-width="12" stroke-dasharray="${(f * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 40 40)"/><text x="40" y="46" text-anchor="middle" font-size="17" font-weight="800">${Math.round(f * 100)}%</text></svg>`; };
const chips = (vals, cls = '') => vals.map((v) => `<span class="chip ${cls}">${esc(v === '' ? '(empty)' : v)}</span>`).join('');
const rchips = (codes) => (codes?.length ? codes.map((c) => `<span class="rc" title="${esc(RULES.get(c)?.Statement || '')}"><b>${esc(c)}</b>${esc(RULES.get(c)?.Title || '')}</span>`).join('') : '<span class="rc gap"><b>GAP</b>No rule covers this case</span>');
const facts = (f) => [
  f.distinctValues && `<div class="vals"><span class="lbl">Values found</span>${chips(f.distinctValues)}</div>`,
  f.values?.length && `<div class="vals"><span class="lbl">Values</span>${chips(f.values, 'big')}</div>`,
  f.lowerCase?.count && `<p class="fact">+ ${f.lowerCase.count} valid values written in lower case.</p>`,
  f.groups && `<p class="fact"><b>${f.groups}</b> groups, ${f.crossSourceGroups} across sources · merges per key: ${(f.mergesByKey || []).map((m) => `${esc(m.key)} ${m.merges}`).join(', ')}.</p>`,
  f.conflictsByField && `<p class="fact">Groups that disagree, per field: ${Object.entries(f.conflictsByField).map(([k, v]) => `<b>${esc(k)}</b> ${v}`).join(' · ')}.</p>`,
  f.systems && `<div class="vals"><span class="lbl">Not registered</span>${chips(f.systems, 'big')}</div>`].filter(Boolean).join('');
const exTable = (ex) => !ex?.length ? '' : `<table class="ex"><thead><tr><th>Source</th><th>ID</th><th>Name</th><th>Value</th></tr></thead><tbody>${ex.flatMap((e, gi) => (e.group || [e]).map((g, k) => `<tr class="${e.group && k === 0 && gi ? 'grp' : ''}"><td><span class="dot" style="background:${col(g.source)}"></span>${esc(g.source)}</td><td>${esc(g.id)}</td><td>${esc(g.name)}</td><td>${g.value != null ? `<code>${esc(g.value)}</code>` : ''}</td></tr>`)).join('')}</tbody></table>`;
const TK = { validation: 'Validation', enrichment: 'Enrichment', matching: 'Matching', none: 'No ticket' };
const card = (f, i) => `<article class="f t-${esc(f.ticket)}" id="${esc(f.id)}">
<div class="fl">${f.count != null ? donut(f.count) + `<b class="big">${n(f.count)}</b><span class="mute">${f.unit || 'records'}${was(f)}</span>` : '<b class="big gapb">GAP</b><span class="mute">governance</span>'}</div>
<div class="fr"><header><span class="no">${String(i + 1).padStart(2, '0')}</span><h3>${esc(f.title)}</h3>${f.family ? `<span class="fam">${esc(f.family)}${f.entity && f.entity !== P.entity ? ` · ${esc(f.entity)}` : ''}</span>` : ''}<span class="tk ${esc(f.ticket)}">${TK[f.ticket]}</span></header>
<p class="def">${esc(f.definition || f.evidence)}</p>${f.bySource ? stack(f.bySource, f.count || 1, 10) + `<p class="leg">${SRC.filter((s) => f.bySource[s]).map((s) => `<span><span class="dot" style="background:${col(s)}"></span>${esc(s)} ${f.bySource[s]}</span>`).join('')}</p>` : ''}${facts(f)}
${exTable(f.examples)}<div class="rules">${f.rules === null ? '<span class="rc">nothing found: no rule reading needed</span>' : rchips(f.rules)}</div>
<div class="if"><div class="imp"><span class="lbl">Business impact</span>${esc(f.impact)}</div><div class="fix"><span class="lbl">Recommended fix</span>${esc(f.fix)}</div></div></div></article>`;
const CSS = `*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,sans-serif;color:#111;background:#f4f5f7}main{max-width:1180px;margin:0 auto;padding:0 24px 60px}
.hero{background:#111;color:#fff;padding:34px 24px 26px}.hero .in{max-width:1180px;margin:0 auto}.hero h1{font-size:38px;line-height:1.05;margin:0 0 6px;letter-spacing:-.02em}.hero h1 span{color:#ff3b5c}.hero p{margin:0;color:#bbb;font-size:14px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin:22px 0 0}.kpi{background:#1d1d1d;border-top:4px solid #555;padding:12px 14px}.kpi.r{border-top-color:#ff3b5c}.kpi b{display:block;font-size:40px;line-height:1;font-weight:800}.kpi.r b{color:#ff3b5c}.kpi span{font-size:13px;color:#bbb}
h2{font-size:22px;margin:34px 0 12px;display:flex;align-items:baseline;gap:10px}h2 small{font-size:13px;color:#666;font-weight:400}
.panel{background:#fff;border:1px solid #e3e3e3;padding:18px 20px}.two{display:grid;grid-template-columns:3fr 2fr;gap:18px}
.funnel .st{display:grid;grid-template-columns:150px 1fr 60px;gap:10px;align-items:center;margin:8px 0}.funnel .bar{height:30px;background:#111}.funnel .bar.r{background:#e4002b}.funnel .bar.g{background:#9ca3af}.funnel b{font-size:20px;text-align:right}.funnel .lb{font-size:13px;color:#444}
.srcs .s{margin:10px 0}.srcs .s .h{display:flex;justify-content:space-between;font-size:14px}.srcs .s .h b{font-size:18px}.sbar{height:10px;background:#eee}.sbar i{display:block;height:100%}
.sum{margin:0;padding-left:18px}.sum li{margin:4px 0}
.risks{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.risk{background:#fff;border-top:6px solid #e4002b;padding:14px 16px;position:relative}.risk .rn{position:absolute;top:8px;right:12px;font-size:44px;font-weight:800;color:#f1d3d9;line-height:1}.risk b{display:block;font-size:16px;margin-bottom:4px;padding-right:40px}.risk .v{font-size:30px;font-weight:800;color:#e4002b;line-height:1.1}
.glance .row{display:grid;grid-template-columns:28px minmax(0,2.2fr) minmax(0,3fr) 64px 100px;gap:10px;align-items:center;padding:7px 0;border-bottom:1px solid #eee;text-decoration:none;color:inherit}.glance .row:hover{background:#fafafa}.glance .row .c{font-weight:800;text-align:right;font-size:17px}.glance .no{color:#999;font-weight:700}
.stk{display:flex;background:#eee;width:100%}.stk i{display:block;height:100%}
.leg{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12.5px;color:#555;margin:4px 0 8px}.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px}
.f{display:grid;grid-template-columns:130px 1fr;gap:20px;background:#fff;border:1px solid #e3e3e3;border-left:6px solid #999;padding:18px 20px;margin:0 0 16px}.f.t-validation{border-left-color:#111}.f.t-enrichment{border-left-color:#e4002b}.f.t-matching{border-left-color:#6b7280}
.fl{display:flex;flex-direction:column;align-items:center;text-align:center}.fl .big{font-size:30px;font-weight:800;line-height:1.1;margin-top:4px}.gapb{color:#e4002b}
.f header{display:flex;gap:10px;align-items:baseline}.f h3{margin:0;font-size:19px;flex:1}.no{font-weight:800;color:#bbb;font-size:15px}.fam{font-size:11.5px;color:#666;border:1px solid #ccc;padding:2px 7px;white-space:nowrap}
.tk{font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;padding:3px 9px;background:#eee;white-space:nowrap}.tk.validation{background:#111;color:#fff}.tk.enrichment{background:#e4002b;color:#fff}.tk.matching{background:#6b7280;color:#fff}
.def{color:#555;font-size:14px;margin:4px 0 8px}.fact{font-size:14px;margin:6px 0}.lbl{display:block;font-size:11.5px;text-transform:uppercase;letter-spacing:.05em;color:#777;font-weight:700;margin-bottom:3px}
.vals{margin:8px 0}.chip{display:inline-block;font:12.5px ui-monospace,monospace;background:#fde3e8;color:#9b0020;padding:2px 7px;margin:0 5px 5px 0;border-radius:3px}.chip.big{font-size:15px;font-weight:700;padding:4px 10px}
table.ex{width:100%;border-collapse:collapse;font-size:13px;margin:10px 0}.ex th{text-align:left;font-size:11.5px;text-transform:uppercase;color:#777;border-bottom:2px solid #111;padding:4px 6px}.ex td{border-bottom:1px solid #eee;padding:5px 6px}.ex tr.grp td{border-top:2px solid #ccc}code{font-size:12.5px;background:#f3f3f3;padding:1px 4px}
.rules{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}.rc{display:inline-flex;gap:6px;align-items:baseline;border:1px solid #111;font-size:12.5px;padding:3px 8px;background:#fff}.rc b{background:#111;color:#fff;padding:0 5px;margin-left:-4px}.rc.gap{border-color:#e4002b;color:#e4002b}.rc.gap b{background:#e4002b}
.if{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:10px}.imp{background:#fff4f6;border-left:4px solid #e4002b;padding:8px 12px;font-size:14px}.fix{background:#f0fdf4;border-left:4px solid #16a34a;padding:8px 12px;font-size:14px}
.tix{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.tix section{background:#fff;border:1px solid #e3e3e3;border-top:6px solid #111;padding:12px 14px}.tix section.enrichment{border-top-color:#e4002b}.tix section.matching{border-top-color:#6b7280}.tix .dqr-panel{border:0;padding:0;margin:8px 0 0}.tix .dqr-card{grid-template-columns:1fr}
.tabs{position:sticky;top:0;z-index:5;display:flex;gap:2px;background:#f4f5f7;border-bottom:2px solid #111;margin:22px 0 0;padding-top:8px}.tabs button{font:600 14px system-ui,sans-serif;border:0;background:#e3e3e3;color:#333;padding:10px 16px;cursor:pointer}.tabs button[aria-selected=true]{background:#111;color:#fff}.tabs button b{margin-left:6px;font-weight:800;color:#e4002b}.tab[hidden]{display:none}.f,#tab-findings h2{scroll-margin-top:64px}@media(max-width:900px){.kpis,.risks,.tix{grid-template-columns:1fr 1fr}.two,.if{grid-template-columns:1fr}.f{grid-template-columns:1fr}.glance .row{grid-template-columns:24px 1fr 60px}.glance .row .stk,.glance .row .tk{display:none}}`;
const D = P.findings.find((f) => f.estimatedReal != null);
const TSTN = P.findings.filter((f) => f.excludeFromDuplicates).reduce((a, f) => a + f.count, 0);
const val = (id) => { const f = all.find((x) => x.id === id); return f?.estimatedReal != null ? `~${n(f.estimatedReal)}` : f?.count != null ? n(f.count) : 'gap'; };
const where = P.dataLocation ? `data as loaded in ${esc(P.dataLocation)}` : 'source data as exported';
const kpiRisks = A.topRisks.map((t) => all.find((f) => f.id === t.finding)).filter((f) => f && f.count != null && f.id !== D?.id).slice(0, D ? 2 : 3);
const funnel = D ? `<div class="panel funnel">
<div class="st"><span class="lb">Records</span><div class="bar" style="width:100%"></div><b>${n(P.records)}</b></div>
${TSTN ? `<div class="st"><span class="lb">Excluded (test…)</span><div class="bar r" style="width:${Math.max(1, pct(TSTN))}%"></div><b>−${TSTN}</b></div>` : ''}
<div class="st"><span class="lb">Duplicates folded</span><div class="bar g" style="width:${pct(P.records - TSTN - D.estimatedReal)}%"></div><b>−${P.records - TSTN - D.estimatedReal}</b></div>
<div class="st"><span class="lb">Real ${esc(MANY)}</span><div class="bar r" style="width:${pct(D.estimatedReal)}%"></div><b>${n(D.estimatedReal)}</b></div></div>` : '';
// contributions to the referential data products (contribute.mjs): written here, pushed by the owner from serve.mjs
const CONTRIB = buildContributions(DIR);
const CN = Object.entries(CONTRIB).filter(([, l]) => l.length);
// a test run: a rebuilt report offered again what was decided (XK ACTIVE, FRF ACCEPTED, DQ-105 APPROVED).
// The same lookup as serve.mjs: an item the target already holds (any status) says so.
const TST = {}; for (const [k] of CN) TST[k] = await targetStatus(DIR, k);
const itemOf = (x) => x.item || x.key;
const already = (k, l) => { const d = l.filter((x) => TST[k]?.[itemOf(x)]); return d.length ? ` <span class="mute">${d.length} already in ${esc(TARGETS[k].dataProduct)} (${esc([...new Set(d.map((x) => `${x.record.Code || x.record.SourceCode || x.record.SourceValue || x.record.Subject || itemOf(x)}: ${TST[k][itemOf(x)]}`))].slice(0, 6).join(', '))})</span>` : ''; };
const contribSection = CN.length ? `<h2>Contributions <small>missing reference data and governance rules, sent for review · pushed by the owner</small></h2><div class="tix">${CN.map(([k, l]) => `<section><span class="tk">${esc(TARGETS[k].dataProduct)}</span><p class="def" style="margin-top:8px"><b>${l.length}</b> ${esc(TARGETS[k].label.toLowerCase())}, reviewed in <i>${esc(TARGETS[k].review)}</i>: ${l.slice(0, 6).map((x) => esc(x.record.SourceCode ? `${x.record.SourceCode} → ${x.record.StandardCode}` : x.record.Name && x.entity ? `${x.entity} ${x.record.Code} ${x.record.Name}` : x.record.Title ? `${x.record.Code} ${x.record.Title}` : x.record.SourceValue || x.record.ProposedCode || x.record.Subject)).join(' · ')}${l.length > 6 ? ' …' : ''}${already(k, l)}</p><div data-contribution="${k}"></div></section>`).join('')}</div>` : '';
const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(DPN)} data quality report</title><style>${CSS}</style></head><body>
<div class="hero"><div class="in"><h1>${esc(DPN)} <span>data quality report</span></h1><p>For the data product owner · ${where} · profiled ${esc(P.generatedAt.slice(0, 16).replace('T', ' '))} UTC</p>
<div class="kpis"><div class="kpi"><b>${n(P.records)}</b><span>records from ${SRC.length} source${SRC.length > 1 ? 's' : ''}</span></div>${D ? `<div class="kpi r"><b>~${n(D.estimatedReal)}</b><span>real ${esc(MANY)} · ${D.groups} duplicate groups</span></div>` : ''}${kpiRisks.map((f) => `<div class="kpi r"><b>${n(f.count)}</b><span>${esc(f.title)}</span></div>`).join('')}</div></div></div><main>
<nav class="tabs" role="tablist"><button role="tab" data-tab="summary" aria-selected="true">Summary</button><button role="tab" data-tab="findings">Findings<b>${all.length}</b></button><button role="tab" data-tab="rules">Suggested rules<b>${USED.length}</b></button>${CN.length ? `<button role="tab" data-tab="contributions">ReferenceData &amp; Governance<b>${CN.reduce((a, [, l]) => a + l.length, 0)}</b></button>` : ''}</nav>
<section class="tab" id="tab-summary"><h2>${D ? `From records to real ${esc(MANY)}` : 'Records per source'}</h2><div class="${D ? 'two' : ''}">${funnel}
<div class="panel srcs"><span class="lbl">Records per source</span>${SRC.map((s) => `<div class="s"><div class="h"><span><span class="dot" style="background:${col(s)}"></span>${esc(s)}</span><b>${P.bySource[s]}</b></div><div class="sbar"><i style="width:${(100 * P.bySource[s]) / Math.max(...Object.values(P.bySource))}%;background:${col(s)}"></i></div></div>`).join('')}</div></div>
<h2>Summary</h2><div class="panel"><ul class="sum">${A.summary.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>
<h2>Top three risks</h2><div class="risks">${A.topRisks.map((t, i) => `<div class="risk"><span class="rn">${i + 1}</span><b>${esc(all.find((f) => f.id === t.finding)?.title)}</b><div class="v">${val(t.finding)}</div>${esc(t.text)}</div>`).join('')}</div>
<h2>All findings at a glance <small>share of the ${n(P.records)} records, by source · click a row</small></h2><div class="panel glance">${all.map((f, i) => `<a class="row" href="#${esc(f.id)}"><span class="no">${String(i + 1).padStart(2, '0')}</span><span>${esc(f.title)}</span>${f.bySource ? stack(f.bySource) : f.count != null ? `<div class="stk" style="height:14px"><i style="width:${(100 * f.count) / P.records}%;background:#6b7280"></i></div>` : '<span class="mute">governance gap</span>'}<span class="c">${f.count != null ? n(f.count) : '–'}${f.count != null ? was(f) : ''}</span><span class="tk ${esc(f.ticket)}">${TK[f.ticket]}</span></a>`).join('')}<p class="leg" style="margin-top:10px">${SRC.map((s) => `<span><span class="dot" style="background:${col(s)}"></span>${esc(s)}</span>`).join('')}</p></div>
</section>
<section class="tab" id="tab-findings" hidden><h2>Findings</h2>${all.map(card).join('')}</section>
<section class="tab" id="tab-rules" hidden><h2>Recommended rules <small>one ticket per finding, each pushed by the owner</small></h2><div class="tix">${USED.map((id) => { const t = TYPE.get(id), f = all.find((x) => x.id === id); return `<section class="${t}"><span class="tk ${t}">${TK[t]}</span><p class="def" style="margin-top:8px"><a href="#${esc(id)}">${esc(f.title)}</a></p><div data-issue="${esc(id)}"></div></section>`; }).join('')}</div></section>
${CN.length ? `<section class="tab" id="tab-contributions" hidden>${contribSection}</section>` : ''}
</main><script>(()=>{const show=(t)=>{document.querySelectorAll('.tab').forEach((s)=>{s.hidden=s.id!=='tab-'+t});document.querySelectorAll('.tabs button').forEach((b)=>b.setAttribute('aria-selected',String(b.dataset.tab===t)))};document.querySelectorAll('.tabs button').forEach((b)=>b.onclick=()=>{show(b.dataset.tab);history.replaceState(null,'','#'+b.dataset.tab)});const go=()=>{const h=decodeURIComponent(location.hash.slice(1));if(!h)return;if(document.getElementById('tab-'+h))return show(h);const el=document.getElementById(h);const tab=el&&el.closest('.tab');if(tab){show(tab.id.slice(4));el.scrollIntoView()}};addEventListener('hashchange',go);go()})();</script>
</body></html>`;

const issue = (id) => {
  const t = TYPE.get(id), k = A.tickets[id], fs_ = all.filter((f) => f.id === id);
  const codes = [...new Set(fs_.flatMap((f) => f.rules || []))];
  const body = [`### Data product`, DPN, ``,
    `### Governance rules`, ...codes.map((c) => `- **${c}** ${RULES.get(c).Title}: ${RULES.get(c).Statement || ''}`), ``,
    `### Finding`, ...fs_.map((f) => `- **${f.title}**${f.count != null ? ` (${f.count} records)` : ''}: ${f.definition || f.evidence}${f.examples?.length ? ` Examples: ${f.examples.slice(0, 2).map((e) => e.group ? e.group.map((g) => `${g.source} ${g.id}`).join(' = ') : `${e.source} ${e.id}${e.value != null ? ` \`${e.value}\`` : ''}`).join('; ')}.` : ''}`), ``,
    `### Business impact`, ...fs_.map((f) => `- ${f.impact}`), ``,
    `### Expected behaviour`, ...k.expectedBehaviour.map((x) => `- ${x}`), ``,
    `### How the owner checks it in the application${P.dataLocation ? ` (${P.dataLocation})` : ''}`, ...k.ownerCheck.map((x) => `- ${x}`), ``,
    `### Audit report`, `${DPN} data quality report, profiled ${P.generatedAt.slice(0, 10)} (${P.records} records).`].join('\n');
  return `---\ntitle: "${k.title.replace(/"/g, "'")}"\ntype: ${t}\nfinding: ${id}\nlabels: [governance-rule, ${t}]\nrules: [${codes.join(', ')}]\nsummary: ${k.summary.replace(/\n/g, ' ')}\n---\n${body}\n`;
};
fs.writeFileSync(path.join(DIR, 'report.html'), html);
fs.mkdirSync(path.join(DIR, 'issues'), { recursive: true });
for (const f of fs.readdirSync(path.join(DIR, 'issues')).filter((x) => x.endsWith('.md') && !USED.includes(x.slice(0, -3)))) fs.rmSync(path.join(DIR, 'issues', f));
for (const id of USED) fs.writeFileSync(path.join(DIR, 'issues', `${id}.md`), issue(id));
console.log(`OK: report.html and ${USED.length} ticket(s) issues/<finding>.md written in ${DIR}`);
if (CN.length) console.log(`contributions: ${CN.map(([k, l]) => `${k} ${l.length}${l.filter((x) => TST[k]?.[itemOf(x)]).length ? ` (${l.filter((x) => TST[k]?.[itemOf(x)]).length} already in ${TARGETS[k].dataProduct})` : ''}`).join(', ')} (contributions/*.json, pushed by the owner from serve.mjs)`);
