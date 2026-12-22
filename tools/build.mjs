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
import { loadConfig, getKey, semToken, semTarget, httpErrorLine } from './toolkit-config.mjs';
import { buildContributions, TARGETS, targetStatus } from './contribute.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
if (!opt('dir')) { console.error('--dir <output folder of profile.mjs> is required'); process.exit(2); }
const DIR = path.resolve(opt('dir'));
const TKC = loadConfig();
// the rules live on the referentials target (referentials.url, else tenant.url)
const HOST = String(opt('host', semTarget(TKC, 'referentials').url || '')).replace(/\/+$/, '');
const GOV = { dl: opt('rules-data-location', getKey(TKC, 'governanceRules.dataLocation') || ''), entity: getKey(TKC, 'governanceRules.entity') || 'GovernanceRule',
  filter: getKey(TKC, 'governanceRules.inForceFilter') || "LifecycleStatus = 'APPROVED'" };
async function fetchRules() {
  const q = new URLSearchParams({ $limit: '2000', $f: GOV.filter });
  const r = await fetch(`${HOST}/dm/api/rest/query/${GOV.dl}/${GOV.entity}/GD?${q}`, { headers: { Authorization: `Bearer ${semToken('referentials')}` } });
  if (!r.ok) { console.error(`${GOV.dl}/${GOV.entity}: ${httpErrorLine(r.status, await r.text().catch(() => ''))}`); process.exit(2); }
  return (await r.json()).records;
}
if (args.includes('--write-rules')) {
  if (!HOST || !GOV.dl) { console.error('--write-rules needs referentials.url (or tenant.url) and governanceRules.dataLocation in sdp-toolkit.config.json'); process.exit(2); }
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
const COL = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)']; // DS-2 chart-1…5
const col = (s) => COL[SRC.indexOf(s) % COL.length];
const pct = (x) => Math.round((100 * x) / P.records);
const stack = (by, total = P.records, h = 14) => `<div class="stk" style="height:${h}px">${SRC.map((s) => (by?.[s] ? `<i style="width:${(100 * by[s]) / total}%;background:${col(s)}" title="${esc(s)}: ${by[s]}"></i>` : '')).join('')}</div>`;
const donut = (v, total = P.records, size = 74) => { const r = 30, c = 2 * Math.PI * r, f = Math.min(1, v / total); return `<svg class="don" viewBox="0 0 80 80" width="${size}" height="${size}" aria-hidden="true"><circle cx="40" cy="40" r="${r}" fill="none" stroke="var(--muted)" stroke-width="12"/><circle cx="40" cy="40" r="${r}" fill="none" stroke="var(--destructive)" stroke-width="12" stroke-dasharray="${(f * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 40 40)"/><text x="40" y="46" text-anchor="middle" font-size="17" font-weight="800">${Math.round(f * 100)}%</text></svg>`; };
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
// DS-2 (Semarchy design system): L4 semantic tokens, Semarchy client, light
const CSS = `:root{--background:#fcfcfd;--foreground:#1c2024;--card:#fff;--primary-foreground:#fff;--muted:#f0f0f3;--muted-foreground:#60646c;--border:#d9d9e0;--input:#8b8d98;--ring:#296eba;--heading:#003369;--deep:#002950;--heading-on-deep:#cae3ff;--primary:#003b72;--primary-hover:#184e86;--primary-subtle:#007aff17;--primary-subtle-foreground:#003369;--primary-subtle-border:#92c5ff;--accent:#0000330f;--table-row-hover:#00005505;--destructive:#e5484d;--destructive-subtle:#feebec;--destructive-subtle-foreground:#ce2c31;--destructive-subtle-border:#fdbdbe;--destructive-foreground:#fff;--radius-notification:12px;--success-subtle:#e6f6eb;--success-subtle-foreground:#177c52;--chart-1:#003b72;--chart-2:#0090ff;--chart-3:#ffc53d;--chart-4:#8e4ec6;--chart-5:#d6409f;--shadow-md:0 20px 25px #0000000d;--radius-card:8px;--radius-frame:6px;--radius-item:4px;--tag-neutral:#f0f0f3;--tag-neutral-foreground:#60646c;--tag-neutral-border:#d9d9e0;--tag-blue:#e6f4fe;--tag-blue-foreground:#006ec7;--tag-blue-border:#acd8fc;--tag-amber:#fff7c2;--tag-amber-foreground:#a55e00;--tag-amber-border:#f3d673;--tag-purple:#f7edfe;--tag-purple-foreground:#8145b5;--tag-purple-border:#e0c4f4;--font-sans:Inter,system-ui,-apple-system,sans-serif;--font-mono:"Geist Mono",ui-monospace,monospace}
*{box-sizing:border-box}body{margin:0;font:500 14px/20px var(--font-sans);color:var(--foreground);background:var(--background)}main{max-width:1240px;margin:0 auto;padding:0 24px 48px}
a{color:var(--primary-subtle-foreground)}a:focus-visible,button:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.hero{background:var(--deep);color:var(--primary-foreground);padding:32px 0 24px}.hero .in{max-width:1240px;margin:0 auto;padding:0 24px}.hero h1{font:700 40px/48px var(--font-sans);margin:0 0 6px}.hero h1 span{color:var(--heading-on-deep)}.hero p{margin:0;color:var(--heading-on-deep);font-size:14px;line-height:18px}
.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:24px 0 0}.kpi{background:var(--card);color:var(--foreground);border-radius:var(--radius-card);padding:16px 24px}.kpi b{display:block;font:600 40px/48px var(--font-sans);color:var(--heading)}.kpi.r b{color:var(--destructive-subtle-foreground)}.kpi span{font-size:14px;line-height:18px;color:var(--muted-foreground)}
h2{font:600 24px/32px var(--font-sans);color:var(--heading);margin:24px 0 12px;display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}h2 small{font:500 14px/18px var(--font-sans);color:var(--muted-foreground)}
.mute{color:var(--muted-foreground)}
.panel{background:var(--card);border:1px solid var(--border);border-radius:var(--radius-card);padding:24px}.two{display:grid;grid-template-columns:3fr 2fr;gap:12px}
.funnel .st{display:grid;grid-template-columns:150px 1fr 60px;gap:12px;align-items:center;margin:8px 0}.funnel .bar{height:28px;background:var(--chart-1);border-radius:var(--radius-item)}.funnel .bar.r{background:var(--chart-2)}.funnel .bar.g{background:var(--input)}.funnel b{font:600 18px/24px var(--font-sans);text-align:right}.funnel .lb{font-size:14px;color:var(--muted-foreground)}
.srcs .s{margin:12px 0}.srcs .s .h{display:flex;justify-content:space-between;font-size:14px}.srcs .s .h b{font:600 18px/24px var(--font-sans)}.sbar{height:8px;background:var(--muted);border-radius:9999px;overflow:hidden}.sbar i{display:block;height:100%;border-radius:9999px}
.sum{margin:0;padding-left:18px}.sum li{margin:6px 0;font-size:16px;line-height:20px}
.riskzone{background:var(--destructive-subtle);border:1px solid var(--destructive-subtle-border);border-radius:var(--radius-notification);padding:24px;margin:24px 0 0}.rzh{display:flex;gap:12px;align-items:flex-start;margin-bottom:16px}.rzh h2{margin:0;color:var(--destructive-subtle-foreground)}.rzh p{margin:2px 0 0;color:var(--foreground);font-size:14px;line-height:18px}.rzi{flex:none;display:grid;place-items:center;width:40px;height:40px;border-radius:var(--radius-frame);background:var(--destructive);color:var(--destructive-foreground)}.rzi svg{width:22px;height:22px}
.risks{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.risk{display:flex;flex-direction:column;background:var(--card);border:1px solid var(--destructive-subtle-border);border-radius:var(--radius-card);padding:24px;position:relative;color:var(--muted-foreground);text-decoration:none;transition:box-shadow .15s}.risk:hover{box-shadow:var(--shadow-md)}.risk:focus-visible{outline:2px solid var(--ring);outline-offset:2px}.risk .rn{position:absolute;top:16px;right:16px;font:600 12px/16px var(--font-sans);color:var(--destructive-foreground);background:var(--destructive);border-radius:var(--radius-frame);padding:2px 8px}.risk .rn::before{content:"Risk "}.risk b{display:block;font:600 18px/24px var(--font-sans);color:var(--foreground);margin-bottom:8px;padding-right:64px}.risk .v{font:600 40px/48px var(--font-sans);color:var(--destructive-subtle-foreground)}.risk .u{font:500 12px/16px var(--font-sans);color:var(--muted-foreground);margin-bottom:8px}.rbar{height:6px;border-radius:9999px;background:var(--muted);overflow:hidden;margin-bottom:12px}.rbar i{display:block;height:100%;background:var(--destructive)}.risk p{margin:0 0 8px;font-size:14px;line-height:18px}.risk .go{margin-top:auto;padding-top:8px;display:flex;align-items:center;gap:6px;font:600 14px/18px var(--font-sans);color:var(--heading)}.risk .go svg{width:16px;height:16px;transition:transform .15s}.risk:hover .go svg{transform:translateX(3px)}
.parts{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}.part{display:flex;flex-direction:column;gap:8px;background:var(--card);border:1px solid var(--border);border-radius:var(--radius-card);padding:24px;text-decoration:none;color:var(--muted-foreground);transition:box-shadow .15s,border-color .15s}.part:hover{box-shadow:var(--shadow-md);border-color:var(--primary-subtle-border)}.part:focus-visible{outline:2px solid var(--ring);outline-offset:2px}.part .ph{display:flex;align-items:center;gap:8px;font:600 14px/18px var(--font-sans);color:var(--heading)}.part .ph svg{width:20px;height:20px;flex:none;color:var(--primary-subtle-foreground);background:var(--primary-subtle);border-radius:var(--radius-frame);padding:6px;box-sizing:content-box}.part .pn{font:600 40px/48px var(--font-sans);color:var(--foreground)}.part .pn small{font:500 14px/18px var(--font-sans);color:var(--muted-foreground);margin-left:6px}.part .pt{display:flex;flex-wrap:wrap;gap:6px}.part .go{margin-top:auto;padding-top:8px;display:flex;align-items:center;gap:6px;font:600 14px/18px var(--font-sans);color:var(--heading)}.part .go svg{width:16px;height:16px;transition:transform .15s}.part:hover .go svg{transform:translateX(3px)}.see{display:inline-flex;align-items:center;gap:6px;margin-top:12px;font:600 14px/18px var(--font-sans);color:var(--heading);text-decoration:none}.see:hover{text-decoration:underline}
.glance{padding:8px 0}.glance .row{display:grid;grid-template-columns:32px minmax(0,2.2fr) minmax(0,3fr) 72px 112px;gap:12px;align-items:center;padding:10px 24px;border-bottom:1px solid var(--border);text-decoration:none;color:inherit}.glance .row:last-of-type{border-bottom:0}.glance .row:hover{background:var(--table-row-hover)}.glance .row .c{font:600 16px/20px var(--font-sans);text-align:right}.glance .row .tk{justify-self:start}.glance .no{color:var(--muted-foreground);font:500 12px/16px var(--font-mono)}.glance .leg{padding:8px 24px 0}
.stk{display:flex;background:var(--muted);width:100%;border-radius:9999px;overflow:hidden}.stk i{display:block;height:100%}
.leg{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:12px;line-height:16px;color:var(--muted-foreground);margin:4px 0 8px}.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}
.f{display:grid;grid-template-columns:130px 1fr;gap:24px;background:var(--card);border:1px solid var(--border);border-radius:var(--radius-card);padding:24px;margin:0 0 12px;transition:box-shadow .2s}.f:hover{box-shadow:var(--shadow-md)}
.fl{display:flex;flex-direction:column;align-items:center;text-align:center}.fl .big{font:600 24px/32px var(--font-sans);margin-top:4px}.gapb{color:var(--destructive-subtle-foreground)}
.f header{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.f h3{margin:0;font:600 18px/24px var(--font-sans);color:var(--foreground);flex:1}.no{font:500 12px/16px var(--font-mono);color:var(--muted-foreground)}.fam{font:600 12px/16px var(--font-sans);color:var(--tag-neutral-foreground);background:var(--tag-neutral);box-shadow:inset 0 0 0 1px var(--tag-neutral-border);padding:2px 8px;border-radius:var(--radius-frame);white-space:nowrap}
.tk{display:inline-block;font:600 12px/16px var(--font-sans);padding:2px 8px;border-radius:var(--radius-frame);white-space:nowrap;background:var(--tag-neutral);color:var(--tag-neutral-foreground);box-shadow:inset 0 0 0 1px var(--tag-neutral-border)}.tk.validation{background:var(--tag-blue);color:var(--tag-blue-foreground);box-shadow:inset 0 0 0 1px var(--tag-blue-border)}.tk.enrichment{background:var(--tag-amber);color:var(--tag-amber-foreground);box-shadow:inset 0 0 0 1px var(--tag-amber-border)}.tk.matching{background:var(--tag-purple);color:var(--tag-purple-foreground);box-shadow:inset 0 0 0 1px var(--tag-purple-border)}
.def{color:var(--muted-foreground);font-size:14px;line-height:20px;margin:4px 0 8px}.fact{font-size:14px;margin:8px 0}.lbl{display:block;font:600 12px/16px var(--font-sans);color:var(--muted-foreground);margin-bottom:4px}
.vals{margin:8px 0}.chip{display:inline-block;font:500 12px/16px var(--font-mono);background:var(--destructive-subtle);color:var(--destructive-subtle-foreground);padding:2px 8px;margin:0 6px 6px 0;border-radius:var(--radius-frame)}.chip.big{font-size:14px;line-height:18px;padding:4px 10px}
table.ex{width:100%;border-collapse:separate;border-spacing:0;font-size:14px;margin:12px 0;border:1px solid var(--border);border-radius:var(--radius-frame);overflow:hidden}.ex th{text-align:left;font:600 14px/18px var(--font-sans);color:var(--muted-foreground);background:var(--muted);padding:8px 12px}.ex td{border-top:1px solid var(--border);padding:8px 12px}.ex tr:hover td{background:var(--table-row-hover)}.ex tr.grp td{border-top:2px solid var(--input)}code{font:500 12px/16px var(--font-mono);background:var(--muted);padding:1px 5px;border-radius:var(--radius-item)}
.rules{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}.rc{display:inline-flex;gap:6px;align-items:center;font-size:12px;line-height:16px;padding:2px 8px 2px 2px;background:var(--primary-subtle);color:var(--primary-subtle-foreground);box-shadow:inset 0 0 0 1px var(--primary-subtle-border);border-radius:var(--radius-frame)}.rc b{font:500 12px/16px var(--font-mono);background:var(--card);color:var(--primary-subtle-foreground);padding:1px 6px;border-radius:var(--radius-item)}.rc.gap{background:var(--destructive-subtle);color:var(--destructive-subtle-foreground);box-shadow:inset 0 0 0 1px var(--destructive-subtle-border)}.rc.gap b{color:var(--destructive-subtle-foreground)}
.if{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}.imp,.fix{border-radius:var(--radius-frame);padding:12px 16px;font-size:14px;line-height:20px}.imp{background:var(--destructive-subtle);color:var(--foreground)}.imp .lbl{color:var(--destructive-subtle-foreground)}.fix{background:var(--success-subtle);color:var(--foreground)}.fix .lbl{color:var(--success-subtle-foreground)}
.tix{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.tix section{background:var(--card);border:1px solid var(--border);border-radius:var(--radius-card);padding:16px 24px}.tix .dqr-panel{border:0;padding:0;margin:8px 0 0;background:transparent}.tix .dqr-card{grid-template-columns:1fr}
.tabs{position:sticky;top:0;z-index:5;display:flex;gap:4px;background:var(--background);box-shadow:inset 0 -1px 0 var(--border);margin:24px 0 0;padding-top:8px;overflow-x:auto;overflow-y:hidden}.tabs button{font:600 14px/18px var(--font-sans);border:0;background:transparent;color:var(--muted-foreground);padding:10px 12px;border-bottom:2px solid transparent;border-radius:var(--radius-item) var(--radius-item) 0 0;cursor:pointer;white-space:nowrap}.tabs button:hover{background:var(--accent);color:var(--primary-subtle-foreground)}.tabs button[aria-selected=true]{color:var(--heading);border-bottom-color:var(--heading)}.tabs button b{margin-left:8px;font:600 12px/16px var(--font-sans);color:var(--muted-foreground);background:var(--muted);padding:1px 6px;border-radius:var(--radius-frame)}.tab[hidden]{display:none}.f,#tab-findings h2{scroll-margin-top:64px}
@media(prefers-reduced-motion:reduce){.f{transition:none}}
@media(max-width:900px){.kpis,.risks,.tix{grid-template-columns:1fr 1fr}.two,.if{grid-template-columns:1fr}.f{grid-template-columns:1fr}.glance .row{grid-template-columns:28px 1fr 60px}.glance .row .stk,.glance .row .tk{display:none}}`;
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
const ICON = { findings: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>', rules: '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>', contributions: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>', go: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>' };
const svg = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
const byType = (types) => Object.keys(TK).map((t) => [t, types.filter((x) => x === t).length]).filter(([, c]) => c).map(([t, c]) => `<span class="tk ${t}">${c} ${esc(TK[t])}</span>`).join('');
const part = (tab, title, num, unit, text, tags, cta) => `<a class="part" href="#${tab}"><span class="ph">${svg(tab)}${esc(title)}</span><span class="pn">${num}<small>${esc(unit)}</small></span><span>${text}</span><span class="pt">${tags}</span><span class="go">${esc(cta)} ${svg('go')}</span></a>`;
ICON.alert = '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>';
const riskZone = () => `<section class="riskzone" aria-labelledby="risk-h"><div class="rzh"><span class="rzi">${svg('alert')}</span><div><h2 id="risk-h">Top three risks</h2><p>What would hurt the business first if nothing is fixed, and how much of the data it touches.</p></div></div><div class="risks">${A.topRisks.map((t, i) => { const f = all.find((x) => x.id === t.finding); const pct = f?.count != null && P.records ? Math.min(100, Math.round((100 * f.count) / P.records)) : null; const unit = f?.estimatedReal != null ? `real ${MANY} (estimate)${pct != null ? ` · ${n(f.count)} records in duplicate groups, ${pct}%` : ''}` : f?.count != null ? `records · ${pct}% of ${n(P.records)}` : 'no rule in force yet'; return `<a class="risk" href="#${esc(t.finding)}"><span class="rn">${i + 1}</span><b>${esc(f?.title)}</b><div class="v">${val(t.finding)}</div><div class="u">${esc(unit)}</div>${pct != null ? `<div class="rbar"><i style="width:${Math.max(pct, 2)}%"></i></div>` : ''}<p>${esc(t.text)}</p><span class="go">See the finding ${svg('go')}</span></a>`; }).join('')}</div></section>`;
const overview = () => `<h2>In this report</h2><div class="parts">${part('findings', 'Findings', all.length, all.length === 1 ? 'finding' : 'findings', `Each check that found something: the records it touches, the business impact and the fix.`, byType(all.map((f) => f.ticket)), 'Open the findings')}${part('rules', 'Suggested rules', USED.length, USED.length === 1 ? 'ticket' : 'tickets', `One ticket per finding, with the rule to add to ${esc(DPN)}, ready for the owner to push.`, byType(USED.map((id) => TYPE.get(id))), 'Review the tickets')}${CN.length ? part('contributions', 'ReferenceData & Governance', CN.reduce((a, [, l]) => a + l.length, 0), 'proposals', `Missing reference data and governance rules, sent for review in their own data product.`, Object.entries(CN.reduce((a, [k, l]) => ({ ...a, [TARGETS[k].dataProduct]: (a[TARGETS[k].dataProduct] || 0) + l.length }), {})).map(([d, c]) => `<span class="tk">${c} ${esc(d)}</span>`).join(''), 'Send the proposals') : ''}</div>`;

// a test run: a rebuilt report offered again what was decided (XK ACTIVE, FRF ACCEPTED, DQ-105 APPROVED).
// The same lookup as serve.mjs: an item the target already holds (any status) says so.
const TST = {}; for (const [k] of CN) TST[k] = await targetStatus(DIR, k);
const itemOf = (x) => x.item || x.key;
const already = (k, l) => { const d = l.filter((x) => TST[k]?.[itemOf(x)]); return d.length ? ` <span class="mute">${d.length} already in ${esc(TARGETS[k].dataProduct)} (${esc([...new Set(d.map((x) => `${x.record.Code || x.record.SourceCode || x.record.SourceValue || x.record.Subject || itemOf(x)}: ${TST[k][itemOf(x)]}`))].slice(0, 6).join(', '))})</span>` : ''; };
const contribSection = CN.length ? `<h2>Contributions <small>missing reference data and governance rules, sent for review · pushed by the owner</small></h2><div class="tix">${CN.map(([k, l]) => `<section><span class="tk">${esc(TARGETS[k].dataProduct)}</span><p class="def" style="margin-top:8px"><b>${l.length}</b> ${esc(TARGETS[k].label.toLowerCase())}, reviewed in <i>${esc(TARGETS[k].review)}</i>: ${l.slice(0, 6).map((x) => esc(x.record.SourceCode ? `${x.record.SourceCode} → ${x.record.StandardCode}` : x.record.Name && x.entity ? `${x.entity} ${x.record.Code} ${x.record.Name}` : x.record.Title ? `${x.record.Code} ${x.record.Title}` : x.record.SourceValue || x.record.ProposedCode || x.record.Subject)).join(' · ')}${l.length > 6 ? ' …' : ''}${already(k, l)}</p><div data-contribution="${k}"></div></section>`).join('')}</div>` : '';
const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(DPN)} data quality report</title><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700&family=Geist+Mono:wght@500&display=swap"><style>${CSS}</style></head><body>
<div class="hero"><div class="in"><h1>${esc(DPN)} <span>data quality report</span></h1><p>For the data product owner · ${where} · profiled ${esc(P.generatedAt.slice(0, 16).replace('T', ' '))} UTC</p>
<div class="kpis"><div class="kpi"><b>${n(P.records)}</b><span>records from ${SRC.length} source${SRC.length > 1 ? 's' : ''}</span></div>${D ? `<div class="kpi r"><b>~${n(D.estimatedReal)}</b><span>real ${esc(MANY)} · ${D.groups} duplicate groups</span></div>` : ''}${kpiRisks.map((f) => `<div class="kpi r"><b>${n(f.count)}</b><span>${esc(f.title)}</span></div>`).join('')}</div></div></div><main>
<nav class="tabs" role="tablist"><button role="tab" data-tab="summary" aria-selected="true">Summary</button><button role="tab" data-tab="findings">Findings<b>${all.length}</b></button><button role="tab" data-tab="rules">Suggested rules<b>${USED.length}</b></button>${CN.length ? `<button role="tab" data-tab="contributions">ReferenceData &amp; Governance<b>${CN.reduce((a, [, l]) => a + l.length, 0)}</b></button>` : ''}</nav>
<section class="tab" id="tab-summary">${overview()}${riskZone()}<h2>${D ? `From records to real ${esc(MANY)}` : 'Records per source'}</h2><div class="${D ? 'two' : ''}">${funnel}
<div class="panel srcs"><span class="lbl">Records per source</span>${SRC.map((s) => `<div class="s"><div class="h"><span><span class="dot" style="background:${col(s)}"></span>${esc(s)}</span><b>${P.bySource[s]}</b></div><div class="sbar"><i style="width:${(100 * P.bySource[s]) / Math.max(...Object.values(P.bySource))}%;background:${col(s)}"></i></div></div>`).join('')}</div></div>
<h2>Summary</h2><div class="panel"><ul class="sum">${A.summary.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>
<h2>All findings at a glance <small>share of the ${n(P.records)} records, by source · click a row</small></h2><div class="panel glance">${all.map((f, i) => `<a class="row" href="#${esc(f.id)}"><span class="no">${String(i + 1).padStart(2, '0')}</span><span>${esc(f.title)}</span>${f.bySource ? stack(f.bySource) : f.count != null ? `<div class="stk" style="height:14px"><i style="width:${(100 * f.count) / P.records}%;background:var(--input)"></i></div>` : '<span class="mute">governance gap</span>'}<span class="c">${f.count != null ? n(f.count) : '–'}${f.count != null ? was(f) : ''}</span><span class="tk ${esc(f.ticket)}">${TK[f.ticket]}</span></a>`).join('')}<p class="leg" style="margin-top:10px">${SRC.map((s) => `<span><span class="dot" style="background:${col(s)}"></span>${esc(s)}</span>`).join('')}</p></div><a class="see" href="#findings">See the ${all.length} findings in detail ${svg('go')}</a>
</section>
<section class="tab" id="tab-findings" hidden><h2>Findings</h2>${all.map(card).join('')}</section>
<section class="tab" id="tab-rules" hidden><h2>Recommended rules <small>one ticket per finding, each pushed by the owner</small></h2><div class="tix">${USED.map((id) => { const t = TYPE.get(id), f = all.find((x) => x.id === id); return `<section class="${t}"><span class="tk ${t}">${TK[t]}</span><p class="def" style="margin-top:8px"><a href="#${esc(id)}">${esc(f.title)}</a></p><div data-issue="${esc(id)}"></div></section>`; }).join('')}</div></section>
${CN.length ? `<section class="tab" id="tab-contributions" hidden>${contribSection}</section>` : ''}
</main><script>(()=>{const show=(t)=>{document.querySelectorAll('.tab').forEach((s)=>{s.hidden=s.id!=='tab-'+t});document.querySelectorAll('.tabs button').forEach((b)=>b.setAttribute('aria-selected',String(b.dataset.tab===t)))};document.querySelectorAll('.tabs button').forEach((b)=>b.onclick=()=>{show(b.dataset.tab);history.replaceState(null,'','#'+b.dataset.tab)});const go=()=>{const h=decodeURIComponent(location.hash.slice(1));if(!h)return;if(document.getElementById('tab-'+h)){show(h);return document.querySelector('.tabs').scrollIntoView({block:'start'})}const el=document.getElementById(h);const tab=el&&el.closest('.tab');if(tab){show(tab.id.slice(4));el.scrollIntoView()}};addEventListener('hashchange',go);go()})();</script>
</body></html>`;

// issue #6: what the validation must do, structured and tool-neutral, so that the agent that implements
// the ticket (sdp-validations) starts from the check itself, not from the prose. No SemQL here: the
// sdp-semql skill writes it. Attributes come from "attributes" of the profile configuration; a field
// without one says so and the implementer finds the attribute in the model.
function validationSpec(id, f, codes) {
  if (!f || f.extra) return [];
  const flds = [...new Set([...(f.fields || []), ...(typeof f.check?.field === 'string' ? [f.check.field] : [])])].filter((x) => !String(x).includes('.'));
  const attr = (x) => P.attributes?.[x] || `${x} (source field; attribute not mapped: find it in the model)`;
  const spec = { check: id, entity: f.entity, attributes: Object.fromEntries(flds.map((x) => [x, attr(x)])), meaning: f.definition,
    ...(f.check ? { condition: f.check } : {}), records: f.count, bySource: f.bySource, rules: codes,
    description: `${codes.length ? `Rules: ${codes.join(', ')}. ` : ''}Check: ${id}.` };
  if (!flds.length) delete spec.attributes;
  return ['### Validation spec', 'For the implementer (sdp-validations, SemQL by sdp-semql): one validation, its description ending with the `description` line below.', '```json', JSON.stringify(spec, null, 2), '```', ''];
}

const issue = (id) => {
  const t = TYPE.get(id), k = A.tickets[id], fs_ = all.filter((f) => f.id === id);
  const codes = [...new Set(fs_.flatMap((f) => f.rules || []))];
  const body = [`### Data product`, DPN, ``,
    `### Governance rules`, ...codes.map((c) => `- **${c}** ${RULES.get(c).Title}: ${RULES.get(c).Statement || ''}`), ``,
    `### Finding`, ...fs_.map((f) => `- **${f.title}**${f.count != null ? ` (${f.count} records)` : ''}: ${f.definition || f.evidence}${f.examples?.length ? ` Examples: ${f.examples.slice(0, 2).map((e) => e.group ? e.group.map((g) => `${g.source} ${g.id}`).join(' = ') : `${e.source} ${e.id}${e.value != null ? ` \`${e.value}\`` : ''}`).join('; ')}.` : ''}`), ``,
    `### Business impact`, ...fs_.map((f) => `- ${f.impact}`), ``,
    `### Expected behaviour`, ...k.expectedBehaviour.map((x) => `- ${x}`), ``,
    `### How the owner checks it in the application${P.dataLocation ? ` (${P.dataLocation})` : ''}`, ...k.ownerCheck.map((x) => `- ${x}`), ``,
    ...(t === 'validation' ? validationSpec(id, fs_[0], codes) : []),
    `### Audit report`, `${DPN} data quality report, profiled ${P.generatedAt.slice(0, 10)} (${P.records} records).`].join('\n');
  return `---\ntitle: "${k.title.replace(/"/g, "'")}"\ntype: ${t}\nfinding: ${id}\nlabels: [governance-rule, ${t}]\nrules: [${codes.join(', ')}]\nsummary: ${k.summary.replace(/\n/g, ' ')}\n---\n${body}\n`;
};
fs.writeFileSync(path.join(DIR, 'report.html'), html);
fs.mkdirSync(path.join(DIR, 'issues'), { recursive: true });
for (const f of fs.readdirSync(path.join(DIR, 'issues')).filter((x) => x.endsWith('.md') && !USED.includes(x.slice(0, -3)))) fs.rmSync(path.join(DIR, 'issues', f));
for (const id of USED) fs.writeFileSync(path.join(DIR, 'issues', `${id}.md`), issue(id));
console.log(`OK: report.html and ${USED.length} ticket(s) issues/<finding>.md written in ${DIR}`);
if (CN.length) console.log(`contributions: ${CN.map(([k, l]) => `${k} ${l.length}${l.filter((x) => TST[k]?.[itemOf(x)]).length ? ` (${l.filter((x) => TST[k]?.[itemOf(x)]).length} already in ${TARGETS[k].dataProduct})` : ''}`).join(', ')} (contributions/*.json, pushed by the owner from serve.mjs)`);
