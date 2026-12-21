#!/usr/bin/env node
// Serves a data quality report to the data product owner, with one button per recommended
// ticket. The owner pushes each ticket to the team's ticketing system:
//   github  the gh CLI creates the issue (the signed-in gh user is the author)
//   jira    the Jira REST API creates the issue, with JIRA_EMAIL and JIRA_API_TOKEN from the
//           environment (or .env); the token never goes in a file of the repository
//   none    no system: the button shows the ticket's Markdown to copy
// The system and its target come from sdp-toolkit.config.json (ticketing.*) unless given here.
//
//   node <plugin>/tools/serve.mjs --dir <output folder> [--port 4173] [--host 127.0.0.1]
//        [--ticketing github|jira|none] [--repo owner/name] [--jira-site https://x.atlassian.net]
//        [--jira-project KEY] [--jira-issue-type Task] [--dry-run]
//
// <dir>/report.html        the report (an HTML page or body), written by the agent
// <dir>/issues/<name>.md   one recommended ticket per file:
//     ---
//     title: "[validation] <DataProduct>: ..."
//     type: validation            (validation | enrichment | matching | other)
//     labels: [governance-rule, validation]
//     rules: [DQ-001, REF-004]
//     summary: one line shown on the button card
//     ---
//     <issue body, Markdown>
// A <div data-issue="<name>"></div> placed in the report receives that ticket's card;
// cards not placed in the report are listed in a "Recommended tickets" panel at the top.
// Created issues are remembered in <dir>/issues/<name>.created.json (no duplicate on a second click).
// <dir>/contributions/<name>.json  records for the referential data products (written by build.mjs);
// a <div data-contribution="<name>"></div> receives a button that, after the owner confirms, loads
// the new records (job CONTRIBUTION_INTAKE, publisher DQAUDIT) with the `sem auth token` token;
// existing keys are skipped. --dry-run prints the load instead. Sent: contributions/<name>.sent.json.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import os from 'node:os';
import { loadConfig, getKey } from './toolkit-config.mjs';
import { TARGETS, pushContribution, contributionItems, readSent, targetStatus } from './contribute.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const has = (k) => args.includes(`--${k}`);
if (!opt('dir')) { console.error('--dir <output folder of the report> is required'); process.exit(2); }
const DIR = path.resolve(opt('dir'));
const CFG = loadConfig();
const SYSTEM = opt('ticketing', getKey(CFG, 'ticketing.system') || 'none');
if (!['github', 'jira', 'none'].includes(SYSTEM)) { console.error(`ticketing ${SYSTEM}: github, jira or none`); process.exit(2); }
const JIRA = { site: String(opt('jira-site', getKey(CFG, 'ticketing.jira.site') || '')).replace(/\/+$/, ''),
  project: opt('jira-project', getKey(CFG, 'ticketing.jira.project') || ''), issueType: opt('jira-issue-type', getKey(CFG, 'ticketing.jira.issueType') || 'Task') };
// .env at the project root: only the JIRA_* variables are read, and only when not already set
if (SYSTEM === 'jira' && fs.existsSync('.env')) for (const l of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = /^\s*(JIRA_[A-Z_]+)\s*=\s*"?([^"]*)"?\s*$/.exec(l); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; }
const PORT = Number(opt('port', 4173));
const HOST = opt('host', '127.0.0.1');
const DRY = has('dry-run');
const ISSUES = path.join(DIR, 'issues');

const run = (cmd, a) => new Promise((res) => execFile(cmd, a, { windowsHide: true, maxBuffer: 1 << 20 }, (e, out, err) => res({ code: e ? (e.code ?? 1) : 0, out: String(out).trim(), err: String(err).trim() })));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function frontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(\w+):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    else v = v.replace(/^["']|["']$/g, '');
    meta[kv[1]] = v;
  }
  return { meta, body: m[2] };
}

function tickets() {
  if (!fs.existsSync(ISSUES)) return [];
  return fs.readdirSync(ISSUES).filter((f) => f.endsWith('.md') && !f.endsWith('.body.md')).sort().map((f) => {
    const name = f.slice(0, -3);
    const { meta, body } = frontMatter(fs.readFileSync(path.join(ISSUES, f), 'utf8'));
    const doneFile = path.join(ISSUES, `${name}.created.json`);
    const created = fs.existsSync(doneFile) ? JSON.parse(fs.readFileSync(doneFile, 'utf8')) : null;
    const labels = Array.isArray(meta.labels) ? meta.labels : meta.labels ? [meta.labels] : [];
    const rules = Array.isArray(meta.rules) ? meta.rules : meta.rules ? [meta.rules] : [];
    return { name, title: meta.title || name, type: meta.type || 'other', labels, rules, summary: meta.summary || '', body, created };
  });
}

let REPO = opt('repo', getKey(CFG, 'ticketing.github.repo') || '');
let LABELS = null;
async function init() {
  if (SYSTEM === 'none') { console.log('ticketing: none; the buttons show the Markdown of each ticket to copy'); return; }
  if (SYSTEM === 'jira') {
    if (!JIRA.site || !JIRA.project) { console.error('jira: ticketing.jira.site and ticketing.jira.project are needed (sdp-toolkit.config.json or --jira-site / --jira-project)'); process.exit(1); }
    if (!DRY && (!process.env.JIRA_EMAIL || !process.env.JIRA_API_TOKEN)) { console.error('jira: set JIRA_EMAIL and JIRA_API_TOKEN in the environment or in .env (never in a committed file), or use --dry-run'); process.exit(1); }
    console.log(`jira ${JIRA.site} project ${JIRA.project} (${JIRA.issueType}); issues will be created as ${process.env.JIRA_EMAIL || '(dry run)'}${DRY ? ' [dry run: nothing is created]' : ''}`);
    return;
  }
  if (!REPO) {
    const r = await run('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']);
    if (r.code) { console.error('gh repo view failed: is gh signed in (gh auth status)?\n' + r.err); process.exit(1); }
    REPO = r.out;
  }
  const who = await run('gh', ['api', 'user', '-q', '.login']);
  const l = await run('gh', ['label', 'list', '--repo', REPO, '--limit', '200', '--json', 'name', '-q', '.[].name']);
  LABELS = new Set(l.out.split(/\r?\n/).filter(Boolean));
  console.log(`repo ${REPO}; issues will be created as ${who.out || '(unknown gh user)'}${DRY ? ' [dry run: nothing is created]' : ''}`);
}
// a test run: missing labels were skipped, so issues came without their type; a test run: creating them all at
// start wrote to the repo before anyone pushed a ticket. Create a ticket's missing labels when it is pushed.
async function ensureLabels(t) {
  for (const x of t.labels.filter((l) => !LABELS.has(l))) {
    if (DRY) { console.log(`[dry run] would create the label ${x} in ${REPO}`); continue; }
    const c = await run('gh', ['label', 'create', x, '--repo', REPO, '--description', 'data quality report (dq-report)']);
    if (c.code && !/already exists/i.test(c.err)) console.log(`warning: label ${x} could not be created in ${REPO} (${c.err.trim().split('\n')[0]}); the issue is created without it`); else LABELS.add(x);
  }
}

const CSS = `
.dqr-panel{--f:var(--font-sans,Inter,system-ui,sans-serif);font:500 14px/20px var(--f);border:1px solid var(--border,#d9d9e0);border-radius:var(--radius-card,8px);padding:16px 24px;margin:16px 0;background:var(--card,#fff);color:var(--foreground,#1c2024)}
.dqr-panel h2{font:600 18px/24px var(--f);color:var(--heading,#003369);margin:0 0 8px}
.dqr-card{display:grid;grid-template-columns:1fr auto;gap:6px 16px;align-items:center;border-top:1px solid var(--border,#d9d9e0);padding:12px 0;font:500 14px/20px var(--font-sans,Inter,system-ui,sans-serif)}
.dqr-panel>.dqr-card:first-child,.dqr-panel>h2+.dqr-card{border-top:0}
.dqr-card .t{font-weight:600;color:var(--foreground,#1c2024)}.dqr-card .s{color:var(--muted-foreground,#60646c);font-size:14px}
.dqr-tag{display:inline-block;font:500 12px/16px var(--font-mono,"Geist Mono",ui-monospace,monospace);padding:2px 8px;margin:4px 4px 0 0;border-radius:var(--radius-frame,6px);background:var(--tag-neutral,#f0f0f3);color:var(--tag-neutral-foreground,#60646c);box-shadow:inset 0 0 0 1px var(--tag-neutral-border,#d9d9e0)}
.dqr-tag.type{font-family:var(--font-sans,Inter,system-ui,sans-serif);font-weight:600;background:var(--primary-subtle,#007aff17);color:var(--primary-subtle-foreground,#003369);box-shadow:inset 0 0 0 1px var(--primary-subtle-border,#92c5ff)}
.dqr-tag.type.validation{background:var(--tag-blue,#e6f4fe);color:var(--tag-blue-foreground,#006ec7);box-shadow:inset 0 0 0 1px var(--tag-blue-border,#acd8fc)}
.dqr-tag.type.enrichment{background:var(--tag-amber,#fff7c2);color:var(--tag-amber-foreground,#a55e00);box-shadow:inset 0 0 0 1px var(--tag-amber-border,#f3d673)}
.dqr-tag.type.matching{background:var(--tag-purple,#f7edfe);color:var(--tag-purple-foreground,#8145b5);box-shadow:inset 0 0 0 1px var(--tag-purple-border,#e0c4f4)}
.dqr-tag.type.other{background:var(--tag-neutral,#f0f0f3);color:var(--tag-neutral-foreground,#60646c);box-shadow:inset 0 0 0 1px var(--tag-neutral-border,#d9d9e0)}
.dqr-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 12px;border:0;border-radius:9999px;background:var(--primary,#003b72);color:var(--primary-foreground,#fff);font:600 14px/18px var(--font-sans,Inter,system-ui,sans-serif);letter-spacing:0;cursor:pointer;white-space:nowrap}
.dqr-card>*{min-width:0}.dqr-btn{max-width:100%}
.dqr-btn.warn,.dqr-btn.danger{white-space:normal;height:auto;min-height:36px;padding:8px 12px;border-radius:18px;text-align:left}
.dqr-btn:hover,.dqr-btn:active{background:var(--primary-hover,#184e86)}
.dqr-btn:focus-visible{outline:2px solid var(--ring,#296eba);outline-offset:2px}
.dqr-btn.warn{background:#ffc53d;color:#000;box-shadow:inset 0 0 0 1px #1c202426}
.dqr-btn.warn:hover,.dqr-btn.warn:active{background:#ffba18}
.dqr-btn.danger{background:#e5484d;color:#fff;box-shadow:inset 0 0 0 1px #1c202426}
.dqr-btn.danger:hover,.dqr-btn.danger:active{background:#dc3e42}
.dqr-btn[disabled]{background:var(--muted,#f0f0f3);color:var(--muted-foreground,#60646c);opacity:.5;cursor:default}
.dqr-btn.pending[disabled]{background:var(--primary,#003b72);color:var(--primary-foreground,#fff);cursor:progress}
.dqr-btn.pending::before{content:"";width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:dqr-spin .8s linear infinite}
@keyframes dqr-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.dqr-btn.pending::before{animation:none}}
.dqr-done{display:inline-block;font:600 12px/16px var(--font-sans,Inter,system-ui,sans-serif);color:var(--success-subtle-foreground,#177c52);background:var(--success-subtle,#e6f6eb);padding:4px 10px;border-radius:var(--radius-frame,6px);white-space:nowrap}
.dqr-done a{color:inherit}
.dqr-body{grid-column:1/-1}.dqr-body summary{cursor:pointer;color:var(--muted-foreground,#60646c);font-size:12px;line-height:16px}
.dqr-body pre{white-space:pre-wrap;font:500 12px/16px var(--font-mono,"Geist Mono",ui-monospace,monospace);background:var(--muted,#f0f0f3);border-radius:var(--radius-frame,6px);padding:12px;max-height:360px;overflow:auto}`;

const shortRef = (url) => url.replace(/^.*\/issues\//, '#').replace(/^.*\/browse\//, '');
// what the referential data products already hold, read once at start: an item already there (any
// status: proposed, approved, rejected) is shown as such, never offered again
const TSTAT = {};
for (const n of Object.keys(TARGETS)) TSTAT[n] = await targetStatus(DIR, n);
function contribCard(name) {
  const file = path.join(DIR, 'contributions', `${name}.json`);
  if (!fs.existsSync(file) || !TARGETS[name]) return '';
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  const sent = readSent(DIR, name);
  const label = (r) => r.Title ? `${r.Code} · ${r.RequirementLevel} · ${r.Title}` : r.Name && r.Status === 'PROPOSED' ? `${r.Code} · ${r.Name}` : r.SourceCode ? `${r.SourceCode} → ${r.StandardCode}` : [r.Subject, r.SourceSystemCode, r.SourceValue || r.ProposedCode].filter(Boolean).join(' · ');
  // one card per item: each contribution is a decision of the owner, sent alone
  return contributionItems(c).map(({ item, records }) => {
    const s = sent[item];
    const title = name === 'reference-mappings' ? `${records.length} mapping(s) ${item.replace('|', ' / ')}` : name === 'reference-codes' ? `New ${records[0].entity} ${label(records[0].record)}` : name === 'governance-rules' ? `New rule ${label(records[0].record)}` : label(records[0].record);
    const t = TSTAT[name]?.[item];
    const act = s ? `<span class="dqr-done">Sent: ${s.toSend} new, ${s.skipped} already there${s.missing ? `, ${s.missing.length} not landed` : ''}</span>`
      : t ? `<span class="dqr-done">Already in ${esc(c.dataProduct)} (${esc(t)}): not offered again</span>`
      : `<button class="dqr-btn dqr-contrib" data-contribution="${esc(name)}" data-item="${esc(item)}" data-target="${esc(`${c.dataProduct} (${c.dataLocation || 'no data location'})`)}" data-n="${records.length}">Send to ${esc(c.dataProduct)}</button>`;
    const sub = name === 'reference-mappings' ? records.map((x) => label(x.record)).join(' · ') : cut(records[0].record.Evidence || records[0].record.ProposedText || records[0].record.Description || records[0].record.Statement || '', 240);
    return `<div class="dqr-card"><div><div class="t">${esc(title)}</div><div class="s">${esc(sub)}</div></div><div>${act}</div><details class="dqr-body"><summary>Record(s)</summary><pre>${esc(JSON.stringify(records.map((x) => x.record), null, 2))}</pre></details></div>`;
  }).join('');
}
const cut = (t, n) => (String(t).length > n ? String(t).slice(0, n - 1) + '…' : String(t));

function card(t) {
  const tags = `<span class="dqr-tag type ${esc(t.type)}">${esc(t.type)}</span>${t.rules.map((r) => `<span class="dqr-tag">${esc(r)}</span>`).join('')}`;
  const act = t.created
    ? `<span class="dqr-done">Created: <a href="${esc(t.created.url)}" target="_blank" rel="noopener">${esc(shortRef(t.created.url))}</a></span>`
    : SYSTEM === 'none' ? `<button class="dqr-btn dqr-copy" data-issue="${esc(t.name)}">Copy the ticket</button>`
    : `<button class="dqr-btn" data-issue="${esc(t.name)}">Create the ticket in ${SYSTEM === 'jira' ? 'Jira' : 'GitHub'}</button>`;
  return `<div class="dqr-card" data-card="${esc(t.name)}"><div><div class="t">${esc(t.title)}</div><div class="s">${esc(t.summary)}</div>${tags}</div><div>${act}</div><details class="dqr-body"><summary>Ticket content</summary><pre>${esc(t.body)}</pre></details></div>`;
}

const SCRIPT = `<script>
document.addEventListener('click', async (e) => {
  const b = e.target.closest('.dqr-btn'); if (!b) return;
  if (b.classList.contains('dqr-copy')) {
    const c = b.closest('.dqr-card'); const t = c.querySelector('.t').textContent; const body = c.querySelector('pre').textContent;
    try { await navigator.clipboard.writeText('# ' + t + '\\n\\n' + body); b.textContent = 'Copied'; } catch { c.querySelector('details').open = true; b.textContent = 'Select the text below'; }
    return;
  }
  if (b.classList.contains('dqr-contrib')) {
    // two clicks instead of confirm(): embedded browsers (VS Code Simple Browser) return false from confirm() without showing it
    // armed confirmation = DS-2 warning intent
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.dataset.label = b.dataset.label || b.textContent; b.classList.remove('danger'); b.classList.add('warn'); b.textContent = 'Click again to send ' + b.dataset.n + ' record(s) to ' + b.dataset.target; b.title = 'Writes to the tenant: records waiting for review, never certified data'; setTimeout(() => { if (b.dataset.armed && !b.disabled) { delete b.dataset.armed; b.classList.remove('warn'); b.textContent = b.dataset.label; } }, 8000); return; }
    delete b.dataset.armed;
    b.classList.remove('warn'); b.classList.add('pending'); b.disabled = true; b.textContent = 'Sending…';
    try {
      const r = await fetch('/api/contributions/' + encodeURIComponent(b.dataset.contribution) + '?item=' + encodeURIComponent(b.dataset.item), { method: 'POST' });
      const j = await r.json().catch(() => ({ error: 'HTTP ' + r.status })); if (!r.ok) throw new Error(j.error || r.status);
      const s = document.createElement('span'); s.className = 'dqr-done';
      s.textContent = (j.dryRun ? 'Dry run: ' : 'Sent: ') + (j.toSend ?? 0) + ' new, ' + (j.skipped ?? 0) + ' already there' + (j.note ? ' (' + j.note + ')' : '') + (j.warning ? ' ⚠ ' + j.warning : '');
      b.replaceWith(s);
    } catch (err) { b.classList.remove('pending'); b.classList.add('danger'); b.disabled = false; b.textContent = 'Not sent, retry'; b.title = 'The send failed: ' + err.message + ' (see the console of serve.mjs)'; }
    return;
  }
  b.classList.remove('danger'); b.classList.add('pending'); b.disabled = true; b.textContent = 'Creating…';
  try {
    const r = await fetch('/api/issues/' + encodeURIComponent(b.dataset.issue), { method: 'POST' });
    const j = await r.json().catch(() => ({ error: 'HTTP ' + r.status }));
    if (!r.ok) throw new Error(j.error || r.status);
    const a = document.createElement('a'); a.href = j.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = j.url.replace(/^.*\\/issues\\//, '#').replace(/^.*\\/browse\\//, '');
    const s = document.createElement('span'); s.className = 'dqr-done'; s.append(j.dryRun ? 'Dry run: ' : 'Created: ', a);
    b.replaceWith(s);
  } catch (err) { b.classList.remove('pending'); b.classList.add('danger'); b.disabled = false; b.textContent = 'Not created, retry'; b.title = err.message + ' (see the console of serve.mjs)'; }
});
</script>`;

function page() {
  const file = path.join(DIR, 'report.html');
  let html = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '<!DOCTYPE html><html><body><p>No report.html yet.</p></body></html>';
  if (!/<html/i.test(html)) html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Data quality report</title></head><body>${html}</body></html>`;
  const ts = tickets();
  const placed = new Set();
  html = html.replace(/<div\s+data-issue="([^"]+)"\s*>\s*<\/div>/g, (m, n) => { const t = ts.find((x) => x.name === n); if (!t) return m; placed.add(n); return `<div class="dqr-panel">${card(t)}</div>`; });
  html = html.replace(/<div\s+data-contribution="([\w-]+)"\s*>\s*<\/div>/g, (m, n) => { const c = contribCard(n); return c ? `<div class="dqr-panel">${c}</div>` : m; });
  const rest = ts.filter((t) => !placed.has(t.name));
  const panel = rest.length ? `<div class="dqr-panel"><h2>Recommended tickets (${rest.length})</h2>${rest.map(card).join('')}</div>` : '';
  html = html.replace(/<\/head>/i, `<style>${CSS}</style></head>`);
  html = /<body[^>]*>/i.test(html) ? html.replace(/<body[^>]*>/i, (b) => b + panel) : panel + html;
  return html.replace(/<\/body>/i, SCRIPT + '</body>');
}

async function create(name) {
  const t = tickets().find((x) => x.name === name);
  if (!t) return [404, { error: 'unknown ticket' }];
  if (t.created) return [200, t.created];
  if (SYSTEM === 'none') return [400, { error: 'no ticketing system: copy the ticket' }];
  if (SYSTEM === 'jira') return createJira(name, t);
  const bodyFile = path.join(os.tmpdir(), `dq-issue-${process.pid}-${name}.md`);
  fs.writeFileSync(bodyFile, t.body);
  await ensureLabels(t);
  const a = ['issue', 'create', '--repo', REPO, '--title', t.title, '--body-file', bodyFile];
  for (const l of t.labels) if (LABELS.has(l)) a.push('--label', l);
  if (DRY) { fs.rmSync(bodyFile, { force: true }); console.log('[dry run] gh ' + a.map((x) => (/\s/.test(x) ? JSON.stringify(x) : x)).join(' ')); return [200, { url: `https://github.com/${REPO}/issues/0`, dryRun: true }]; }
  const r = await run('gh', a);
  fs.rmSync(bodyFile, { force: true });
  if (r.code) { console.error(`gh issue create failed for ${name}: ${r.err}`); return [500, { error: r.err.split('\n')[0] || 'gh failed' }]; }
  const done = { url: r.out.split(/\r?\n/).pop(), createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(ISSUES, `${name}.created.json`), JSON.stringify(done, null, 2));
  console.log(`${name}: ${done.url}`);
  return [200, done];
}

// Markdown of the ticket files -> Jira wiki markup (REST API v2 takes it as the description)
const wiki = (md) => md.split(/\r?\n/).map((l) => l
  .replace(/^###\s+(.*)$/, 'h3. $1').replace(/^##\s+(.*)$/, 'h2. $1').replace(/^- /, '* ')
  .replace(/\*\*([^*]+)\*\*/g, '*$1*').replace(/`([^`]+)`/g, '{{$1}}')).join('\n');
async function createJira(name, t) {
  const fields = { project: { key: JIRA.project }, issuetype: { name: JIRA.issueType }, summary: t.title.slice(0, 250),
    description: wiki(t.body), labels: t.labels.map((l) => l.replace(/\s+/g, '-')) };
  if (DRY) { console.log(`[dry run] POST ${JIRA.site}/rest/api/2/issue ${JSON.stringify({ fields: { ...fields, description: `(${fields.description.length} chars)` } })}`); return [200, { url: `${JIRA.site}/browse/${JIRA.project}-0`, dryRun: true }]; }
  const auth = Buffer.from(`${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`).toString('base64');
  const r = await fetch(`${JIRA.site}/rest/api/2/issue`, { method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ fields }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const msg = Object.values(j.errors || {})[0] || (j.errorMessages || [])[0] || `HTTP ${r.status}`; console.error(`jira create failed for ${name}: ${msg}`); return [500, { error: msg }]; }
  const done = { url: `${JIRA.site}/browse/${j.key}`, key: j.key, createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(ISSUES, `${name}.created.json`), JSON.stringify(done, null, 2));
  console.log(`${name}: ${done.url}`);
  return [200, done];
}

// a test run: one failed request must not stop the server the owner is clicking in
process.on('unhandledRejection', (e) => console.error(`${new Date().toISOString()} unhandled: ${e?.stack || e}`));
process.on('uncaughtException', (e) => console.error(`${new Date().toISOString()} uncaught: ${e?.stack || e}`));
await init();
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
  try {
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/report')) return send(200, page(), 'text/html');
    if (req.method === 'GET' && u.pathname === '/api/issues') return send(200, tickets().map(({ body, ...t }) => t));
    if (req.method === 'GET' && u.pathname === '/api/served') return send(200, { dir: DIR, pid: process.pid });
    const m = /^\/api\/issues\/([\w.-]+)$/.exec(u.pathname);
    if (req.method === 'POST' && m) { const [c, b] = await create(m[1]); return send(c, b); }
    const mc = /^\/api\/contributions\/([\w-]+)$/.exec(u.pathname);
    if (req.method === 'POST' && mc) { const { status, ...b } = await pushContribution(DIR, mc[1], { item: u.searchParams.get('item'), dryRun: DRY }); console.log(`${new Date().toISOString()} contribution ${mc[1]} [${b.item ?? '?'}] HTTP ${status}${b.dryRun ? ' dry run' : ''}: ${b.error ? `FAILED ${b.error}` : `sent ${b.toSend ?? 0}, skipped ${b.skipped ?? 0}, load ${b.loadId ?? '-'}, landed ${b.landed ?? '-'}`}${b.warning ? ` WARNING ${b.warning}` : ''}`); return send(status, b); }
    send(404, { error: 'not found' });
  } catch (e) { console.error(`${new Date().toISOString()} ${req.method} ${req.url} FAILED: ${e.message}`); try { send(500, { error: /nothing was sent/.test(e.message) ? e.message : `${e.message}: nothing was sent, retry` }); } catch {} }
}).on('error', async (e) => {
  // rehearsal 18 Dec: a busy port ended with exit 0 and the old server kept serving the old report;
  // (2) the server of an earlier session still held the port: say which folder and process it is
  if (e.code !== 'EADDRINUSE') { console.error(`server error: ${e.message}`); process.exit(1); }
  const url = `http://localhost:${PORT}/`;
  const other = await fetch(`${url}api/served`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (other && path.resolve(other.dir) === DIR) { console.log(`Data quality report: ${url}  (already served by process ${other.pid}, which reads this folder at each request)`); process.exit(0); }
  console.error(other ? `port ${PORT} is busy: process ${other.pid} serves the report of ${other.dir}. Stop that process, or use --port <n>.` : `port ${PORT} is busy (not a report server). Use --port <n>.`);
  process.exit(1);
}).listen(PORT, HOST, () => console.log(`Data quality report: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/  (Ctrl+C to stop)`));
