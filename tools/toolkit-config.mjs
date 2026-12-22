#!/usr/bin/env node
// Reads and writes the project context shared by the SDP plugins (sdp-dq-report, sdp-governance,
// sdp-reference-data and others; each ships an identical copy of this file in its tools/ folder): sdp-toolkit.config.json at
// the project root (git-ignored; template: sdp-toolkit.config.example.json). Skills call `check`
// first and ask the user for every missing value, then save each answer with `set`.
//
//   node tools/toolkit-config.mjs check <skill> [--data-product <Name>]   missing keys, exit 1 if any
//   node tools/toolkit-config.mjs get <dotted.key>                        prints the value (JSON for objects)
//   node tools/toolkit-config.mjs set <dotted.key> <value>                creates the file when needed
//   node tools/toolkit-config.mjs show                                     the whole context
//   node tools/toolkit-config.mjs doctor <skill>                           prerequisites: commands, sign-in, context
//   options: --file <path> (default: ./sdp-toolkit.config.json, or $SDP_TOOLKIT_CONFIG)
//
// Secrets never go in this file: the scripts get tokens from the CLI sign-in (`sem auth token`,
// `gh auth`) or from environment variables.
//
// Two targets (semTarget): `tenant` (tenant.url, tenant.semProfile) holds the data products being
// designed; `referentials` (referentials.url, referentials.semProfile) holds GovernanceRules and
// ReferenceData. referentials.* is optional: without it the referentials live on tenant.url and
// every call is made as before. Every `sem` call passes `-p <profile>` when a profile is set.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
export const CONFIG_FILE = path.resolve(opt('file', process.env.SDP_TOOLKIT_CONFIG || 'sdp-toolkit.config.json'));

export function loadConfig(file = CONFIG_FILE) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}
export function getKey(cfg, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), cfg);
}
const empty = (v) => v == null || v === '' || (typeof v === 'string' && /^<.*>$|\s\|\s/.test(v));

// What each skill needs. `when` limits a key to a configuration (for example ticketing.system).
// The referentials need a URL: referentials.url, else tenant.url (single tenant).
const refUrlSet = (c) => !empty(getKey(c, 'referentials.url'));
const NEEDS = {
  'governance-check': (dp) => ['governanceRules.mcpServer'],
  'reference-data': (dp) => [{ key: 'tenant.url', when: (c) => !refUrlSet(c) }, 'referenceData.dataLocation'],
  // governanceRules.* and referenceData.* are optional for dq-report: without them the report does
  // not check rule codes and sends no contributions (the plugins work alone or together)
  // tenant.url only when a data location is read (a profile of exported files needs none)
  'dq-report': (dp) => [
    'ticketing.system',
    { key: 'tenant.url', when: (c) => !!((!refUrlSet(c) && (getKey(c, 'governanceRules.dataLocation') || getKey(c, 'referenceData.dataLocation'))) || (dp && getKey(c, `dataProducts.${dp}.dataLocation`))) },
    ...(dp ? [`dataProducts.${dp}.folder`, `dataProducts.${dp}.dataLocation`] : ['dataProducts']),
    { key: 'ticketing.github.repo', when: (c) => getKey(c, 'ticketing.system') === 'github' },
    { key: 'ticketing.jira.site', when: (c) => getKey(c, 'ticketing.system') === 'jira' },
    { key: 'ticketing.jira.project', when: (c) => getKey(c, 'ticketing.system') === 'jira' }],
  // tenant.semProfile is optional for every skill: without it, the active sem profile is used.
  // referentials.url and referentials.semProfile are optional too: without them, tenant.* is used.
};
// the keys the toolkit reads (sdp-toolkit.config.example.json)
const KNOWN = [/^tenant\.(url|semProfile)$/, /^referentials\.(url|semProfile)$/, /^governanceRules\.(dataLocation|mcpServer|entity|inForceFilter)$/, /^referenceData\.(dataLocation|mcpServer)$/,
  /^ticketing\.system$/, /^ticketing\.github\.repo$/, /^ticketing\.jira\.(site|project|issueType)$/, /^dataProducts\.[\w-]+\.(folder|dataLocation|mcpServer)$/];
const KNOWN_HELP = 'tenant.url|semProfile, referentials.url|semProfile, governanceRules.dataLocation|mcpServer|entity|inForceFilter, referenceData.dataLocation|mcpServer, ticketing.system, ticketing.github.repo, ticketing.jira.site|project|issueType, dataProducts.<Name>.folder|dataLocation|mcpServer';
const KEYS = ['tenant.url', 'tenant.semProfile', 'referentials.url', 'referentials.semProfile', 'governanceRules.dataLocation', 'governanceRules.mcpServer', 'governanceRules.entity', 'governanceRules.inForceFilter',
  'referenceData.dataLocation', 'referenceData.mcpServer', 'ticketing.system', 'ticketing.github.repo', 'ticketing.jira.site', 'ticketing.jira.project', 'ticketing.jira.issueType'];
const lev = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
function closest(k) {
  const dp = /^dataProducts\.([\w-]+)\./.exec(k);
  const cands = dp ? ['folder', 'dataLocation', 'mcpServer'].map((x) => `dataProducts.${dp[1]}.${x}`) : KEYS;
  const low = k.toLowerCase(), last = low.split('.').pop();
  const best = cands.map((c) => ({ c, d: Math.min(lev(low, c.toLowerCase()), lev(last, c.toLowerCase().split('.').pop()) + (c.toLowerCase().startsWith(low.split('.')[0]) ? 0 : 3)) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= Math.max(4, Math.floor(k.length / 3)) ? best.c : null;
}
export function missing(cfg, skill, dp) {
  const need = NEEDS[skill];
  if (!need) throw new Error(`unknown skill ${skill}: ${Object.keys(NEEDS).join(', ')}`);
  return need(dp).map((n) => (typeof n === 'string' ? { key: n } : n))
    .filter((n) => !n.when || n.when(cfg)).map((n) => n.key).filter((k) => empty(getKey(cfg, k)));
}

// ---------- doctor: what each skill needs on the machine ----------
import { spawnSync } from 'node:child_process';
// without a shell first (arguments stay intact); with one when the command is a Windows .cmd shim
const run = (cmd, a = []) => {
  let r = spawnSync(cmd, a, { encoding: 'utf8' });
  if (r.error && process.platform === 'win32') r = spawnSync(cmd, a.map((x) => (/\s/.test(x) ? `"${x}"` : x)), { encoding: 'utf8', shell: true });
  return r.status === 0 ? (r.stdout || r.stderr || '').trim() : null;
};
// ---------- the two targets: tenant (data products designed) and referentials ----------
const hostOf = (u) => String(u || '').replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').toLowerCase();
const val = (cfg, k) => { const v = getKey(cfg, k); return empty(v) ? '' : String(v); };
// { which, url, profile, urlKey, profileKey }: where the calls of one target go, and as which sem
// profile. which = 'referentials' for GovernanceRules and ReferenceData, 'tenant' otherwise.
// referentials.url unset: the referentials are on tenant.url, with tenant.semProfile (unchanged
// behaviour). referentials.url on another host: referentials.semProfile, else the active profile.
export function semTarget(cfg = loadConfig(), which = 'tenant') {
  const t = { which: 'tenant', url: val(cfg, 'tenant.url').replace(/\/+$/, ''), profile: val(cfg, 'tenant.semProfile'), urlKey: 'tenant.url', profileKey: 'tenant.semProfile' };
  if (which !== 'referentials') return t;
  const url = val(cfg, 'referentials.url').replace(/\/+$/, ''), profile = val(cfg, 'referentials.semProfile');
  if (!url) return { ...t, which: 'referentials', profile: profile || t.profile, profileKey: profile ? 'referentials.semProfile' : t.profileKey };
  const same = hostOf(url) === hostOf(t.url);
  return { which: 'referentials', url, profile: profile || (same ? t.profile : ''), urlKey: 'referentials.url', profileKey: profile || !same ? 'referentials.semProfile' : t.profileKey };
}
// true when the referentials are on another tenant than the data products (two sign-ins)
export const splitTargets = (cfg = loadConfig()) => { const a = semTarget(cfg, 'tenant'), b = semTarget(cfg, 'referentials'); return hostOf(a.url) !== hostOf(b.url) || a.profile !== b.profile; };
// the `-p <profile>` arguments of a sem call for a target ([] when no profile is set: active profile)
const SAFE_PROFILE = /^[\w.@-]+$/;
export function semArgs(target) {
  const p = typeof target === 'string' ? target : target?.profile;
  if (!p) return [];
  if (!SAFE_PROFILE.test(p)) throw new Error(`sem profile name not allowed: ${JSON.stringify(p)} (letters, digits, . _ - @)`);
  return ['-p', p];
}
// the same, as a string for a shell command line (execSync)
export const semFlags = (target) => semArgs(target).map((x) => ` ${x}`).join('');
// the sem session token, in memory only (never printed). A test run: an expired sign-in surfaced as
// "Command failed: sem auth token"; say what to do instead. expiresAt: the "will expire at" line of
// the CLI's message (not the token), null when absent. profile: the sem profile (default: active).
export function semSession(profile = '') {
  const r = spawnSync(`sem auth token${semFlags(profile)}`, { encoding: 'utf8', shell: true });
  const token = r.status === 0 ? String(r.stdout || '').trim().split(/\r?\n/).pop() : '';
  const m = /will expire at\s+([\d-]+[ T][\d:]+)/i.exec(`${r.stderr || ''}\n${r.stdout || ''}`);
  return { token, expiresAt: m ? new Date(m[1].replace(' ', 'T')) : null };
}
const profileChecked = new Set();
// The token of a target ('tenant' or 'referentials'), after checking that its sem profile is signed in
// to its URL (once per target and process).
export function semToken(which = 'tenant') {
  const cfg = loadConfig(), t = semTarget(cfg, which);
  // the profile first: a token of another tenant gets an HTML error page back, not a 401
  if (!profileChecked.has(which)) { assertSemProfile(cfg, which); profileChecked.add(which); }
  const { token } = semSession(t.profile);
  if (!token) throw new Error(`the sem sign-in has expired: run \`sem auth login${semFlags(t)}\`${t.url ? ` (${t.url})` : ''}, then retry; nothing was sent`);
  return token;
}
// The sem profile of a target against its URL: every REST call takes its token from that profile, so
// a profile signed in to another tenant gets an HTTP 500 page back instead of data (tutorial run).
// semProfileMismatch reads the output of `sem profiles` (the active line starts with *; a name may be
// shown as [name]): the line of `profile` when given, else the active one. null when it points to the
// tenant of url, else { profile, signedTo }. Pure, for the contract tests.
const profileName = (l) => (l.trim().replace(/^\*\s*/, '').split(/\s+/)[0] || '').replace(/^\[|\]$/g, '');
export function semProfileLine(profilesOut, profile = '') {
  const lines = String(profilesOut || '').split(/\r?\n/).filter((l) => l.trim());
  return (profile ? lines.find((l) => profileName(l) === profile) : lines.find((l) => l.trim().startsWith('*'))) || '';
}
export function semProfileMismatch(url, profilesOut, profile = '') {
  const line = semProfileLine(profilesOut, profile);
  if (profile && !line) return { profile, signedTo: 'no tenant (no such profile)' };
  if (line.toLowerCase().includes(hostOf(url))) return null;
  const t = line.trim().replace(/^\*\s*/, '').replace(/\s+as\s+\S+@\S+.*$/, '').split(/\s+/).filter(Boolean);
  return { profile: profileName(line) || 'none', signedTo: t.find((x) => /^https?:\/\/|\./.test(x) && x !== t[0]) || t[1] || 'no tenant' };
}
// Throws before any call when the sem profile of the target is signed in to another tenant than its URL.
// Silent when sem cannot list its profiles (the call then fails on its own, with its own message).
export function assertSemProfile(cfg = loadConfig(), which = 'tenant') {
  const t = semTarget(cfg, which); if (!t.url) return;
  const out = run('sem', ['profiles']); if (out == null) return;
  const m = semProfileMismatch(t.url, out, t.profile);
  if (m) throw new Error(`the sem profile ${m.profile} is signed in to ${m.signedTo}, not ${t.url}: run \`sem auth login\` with a profile for ${t.url} (\`sem profiles\` lists them) and set it in ${t.profileKey}, then retry; nothing was sent`);
}
// One line for an HTTP error whose body is not JSON (an HTML error page): status and a short hint.
export function httpErrorLine(status, body = '') {
  const txt = String(body || '');
  if (/^\s*[{[]/.test(txt)) return `HTTP ${status} ${txt.replace(/\s+/g, ' ').slice(0, 300)}`;
  const hint = status === 401 ? 'sign-in expired or for another tenant: `sem auth login`' : status === 403 ? 'missing role on the data location'
    : status === 404 ? 'unknown data location or entity' : status >= 500 ? 'server error: is the sem profile signed in to tenant.url? (`toolkit-config.mjs doctor <skill>`)' : 'unexpected answer';
  return `HTTP ${status} (${hint})`;
}
const TOOLS = {
  node: () => (Number(process.versions.node.split('.')[0]) >= 18 ? `node ${process.versions.node}` : null),
  sem: () => (run('sem', ['version']) != null ? 'sem CLI' : null),
  'sem sign-in': () => 'checked per target below',
  python: () => run('python', ['--version']) || run('python3', ['--version']),
  pyyaml: () => (run('python', ['-c', 'import yaml']) != null || run('python3', ['-c', 'import yaml']) != null ? 'PyYAML' : null),
  git: () => run('git', ['--version']),
  gh: () => (run('gh', ['auth', 'status']) != null ? 'gh signed in' : null),
};
const DOCTOR = {
  'dq-report': (c) => ['node', ...(getKey(c, 'tenant.url') || refUrlSet(c) ? ['sem', 'sem sign-in'] : []), ...(getKey(c, 'ticketing.system') === 'github' ? ['gh'] : [])],
  'governance-check': () => ['node', 'python', 'pyyaml', 'git', 'sem', 'sem sign-in'],
  'reference-data': () => ['node', 'sem', 'sem sign-in'],
};
const HINT = { sem: 'install the Semarchy CLI (sem)', 'sem sign-in': 'run `sem auth login` (the profile must point to the tenant of tenant.url, or of referentials.url for the referentials)',
  python: 'install Python 3', pyyaml: 'pip install pyyaml', git: 'install git', gh: 'install gh and run `gh auth login`', node: 'install Node.js 18 or later' };
export function doctor(cfg, skill, dp) {
  if (!DOCTOR[skill]) throw new Error(`unknown skill ${skill}: ${Object.keys(DOCTOR).join(', ')}`);
  const rows = DOCTOR[skill](cfg).filter((t) => t !== 'sem sign-in').map((t) => { const v = TOOLS[t](); return { item: t, ok: !!v, detail: v || HINT[t] }; });
  // context: every key the skill needs, present or not, then the values checked against the tenant
  const miss = new Set(missing(cfg, skill, dp));
  for (const n of NEEDS[skill](dp).map((x) => (typeof x === 'string' ? { key: x } : x)).filter((x) => !x.when || x.when(cfg)))
    rows.push(miss.has(n.key) ? { item: `context ${n.key}`, ok: false, detail: 'ask the user, then `toolkit-config.mjs set`' }
      : { item: `context ${n.key}`, ok: true, detail: typeof getKey(cfg, n.key) === 'object' ? 'set' : String(getKey(cfg, n.key)) });
  // the MCP servers of the referentials: connected, or the skill falls back to REST (slower).
  // ReferenceData too since 18 Dec: the design reads it through MCP, as it reads the rules
  for (const [key, skills] of [['governanceRules.mcpServer', ['governance-check', 'dq-report']], ['referenceData.mcpServer', ['reference-data']]]) {
    const mcp = getKey(cfg, key);
    if (!mcp || empty(mcp) || !skills.includes(skill)) continue;
    const out = run('claude', ['mcp', 'get', mcp]);
    const st = ((out || '').match(/Status:\s*(.+)/) || [])[1] || '';
    const ok = /connected/i.test(st) && !/fail|needs/i.test(st);
    rows.push({ item: `MCP server ${mcp}`, ok, detail: out == null ? 'not configured in Claude Code: `claude mcp add` (see the README of the plugin)' : ok ? 'connected' : `${st.trim() || 'not connected'}: run /mcp to sign in; the skill falls back to the REST API meanwhile` });
  }
  // one pass per target (tenant, then referentials when they are on another tenant or profile): the
  // sem profile must point to the URL of its target, or every REST call reads another tenant
  if (!TOOLS.sem()) return rows;
  const prof = run('sem', ['profiles']) || '';
  const targets = [semTarget(cfg, 'tenant'), ...(splitTargets(cfg) ? [semTarget(cfg, 'referentials')] : [])].filter((t) => t.url);
  // the data locations, each on its target: the referentials on referentials.url, the data products on tenant.url
  const refT = semTarget(cfg, 'referentials');
  const ofRef = (t) => t.which === 'referentials' || hostOf(t.url) === hostOf(refT.url) && t.profile === refT.profile;
  for (const t of targets) {
    const sfx = targets.length > 1 ? ` (${t.which})` : '';
    const host = hostOf(t.url);
    const mm = semProfileMismatch(t.url, prof, t.profile);
    rows.push({ item: `sem profile = ${t.urlKey}${t.profile ? ` (${t.profile})` : ''}`, ok: !mm, detail: !mm ? host : `the sem profile ${mm.profile} is signed in to ${mm.signedTo}, not ${t.url}: run \`sem auth login\` with a profile for ${t.url} and set it in ${t.profileKey}` });
    if (DOCTOR[skill](cfg).includes('sem sign-in')) {
      // the token lasts minutes but sem renews it at each call: its expiry is no reason to sign in
      // again (rehearsal 18 Dec: "expires in 5 min" repeated for hours of a working session)
      const { token } = semSession(t.profile);
      rows.push({ item: `sem sign-in${sfx}`, ok: !!token, detail: token ? 'signed in (token not shown; sem renews it at each call)' : `run \`sem auth login${semFlags(t)}\` on ${t.url}` });
    }
    const pa = semArgs(t);
    const dls = [...(ofRef(t) ? [['governanceRules.dataLocation', skill !== 'reference-data'], ['referenceData.dataLocation', skill !== 'governance-check']] : []),
      ...(dp && t.which === 'tenant' ? [[`dataProducts.${dp}.dataLocation`, skill === 'dq-report']] : [])];
    // roles: what the signed-in user holds (sem dm admin users), never the `emails` field of a role,
    // which only lists notification addresses. Review workflows need a steward and an owner.
    const user = (semProfileLine(prof, t.profile).match(/\bas\s+(\S+@\S+)/) || [])[1];
    const ROLES = { 'dq-report': [['ReferenceDataContributor', 'referenceData.dataLocation'], ['GovernanceContributor', 'governanceRules.dataLocation']],
      'reference-data': [['ReferenceDataContributor', 'referenceData.dataLocation']], 'governance-check': [['GovernanceContributor', 'governanceRules.dataLocation']] };
    const REVIEW = { 'referenceData.dataLocation': ['ReferenceDataSteward', 'ReferenceDataOwner'], 'governanceRules.dataLocation': ['GovernanceSteward', 'GovernanceOwner'] };
    if (user && ofRef(t)) {
      let held = null; try { held = new Set(JSON.parse(run('sem', ['dm', 'admin', 'users', 'get', user, '--json', ...pa]) || '{}').roles || []); } catch { /* no admin access */ }
      for (const [role, k] of ROLES[skill] || []) {
        if (!getKey(cfg, k) || empty(getKey(cfg, k))) continue;
        rows.push(held ? { item: `role ${role}${sfx}`, ok: held.has(role) || held.has(REVIEW[k][0]), detail: held.has(role) || held.has(REVIEW[k][0]) ? 'held by the signed-in user' : `not held: \`sem dm admin users assign <user> ${role}${semFlags(t)}\` (contributions are refused with 403)` }
          : { item: `role ${role}${sfx}`, ok: false, detail: 'cannot read the user\'s roles (needs an admin): ask an administrator to check' });
        // the review tasks fail with "Candidates are required" when no user holds these roles
        const rv = REVIEW[k].filter((r) => held && !held.has(r));
        if (held && !rv.length) rows.push({ item: `review roles ${REVIEW[k].join(', ')}`, ok: true, detail: 'held by the signed-in user' });
        if (held && rv.length) rows.push({ item: `review roles ${REVIEW[k].join(', ')}`, ok: true, detail: `warning: the signed-in user does not hold ${rv.join(', ')}; someone must, or the review tasks fail with "Candidates are required"` });
      }
    }
    for (const [k, wanted] of dls) {
      const dl = getKey(cfg, k); if (!wanted || !dl || empty(dl)) continue;
      const out = run('sem', ['dm', 'data-locations', 'get', dl, '--json', ...pa]);
      let status = null; try { status = JSON.parse(out).status; } catch { /* not found or no access */ }
      rows.push({ item: `data location ${dl}`, ok: status === 'DL_READY', detail: status ? `${status}${status === 'DL_READY' ? '' : ' (not ready: deploying or failed)'}` : `not found on ${host}, or no access (${k})` });
    }
  }
  return rows;
}

function setKey(cfg, key, raw) {
  let v = raw;
  try { if (/^[[{]|^(true|false|null|-?\d+(\.\d+)?)$/.test(raw)) v = JSON.parse(raw); } catch { /* keep the string */ }
  const ks = key.split('.'); let o = cfg;
  for (const k of ks.slice(0, -1)) o = o[k] && typeof o[k] === 'object' ? o[k] : (o[k] = {});
  o[ks.at(-1)] = v;
}

if (/toolkit-config\.mjs$/.test(process.argv[1] || '')) {
  let [cmd, a1, a2] = args.filter((x, i) => !x.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
  const cfg = loadConfig();
  if (cmd === 'check' || cmd === 'doctor') {
    // rehearsal 18 Dec: `doctor sdp-dq-report` (the plugin name) ended in a stack trace
    const PLUGIN = { 'sdp-dq-report': 'dq-report', 'sdp-governance': 'governance-check', 'sdp-reference-data': 'reference-data' };
    a1 = PLUGIN[a1] || a1;
    if (!DOCTOR[a1]) { console.error(`unknown skill ${a1 || '(none)'}: use one of ${Object.keys(DOCTOR).join(', ')}`); process.exit(2); }
  }
  if (cmd === 'check') {
    const m = missing(cfg, a1, opt('data-product'));
    if (!fs.existsSync(CONFIG_FILE)) console.log(`no ${path.basename(CONFIG_FILE)} yet: it is created by the first set`);
    console.log(m.length ? `missing for ${a1}:\n${m.map((k) => `  ${k}`).join('\n')}` : `context complete for ${a1}`);
    process.exit(m.length ? 1 : 0);
  } else if (cmd === 'get') {
    const v = getKey(cfg, a1);
    if (v === undefined) process.exit(1);
    console.log(typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));
  } else if (cmd === 'set') {
    if (!a1 || a2 === undefined) { console.error('set <dotted.key> <value>'); process.exit(2); }
    // a test run: `set ticketing.repository` was accepted silently and the real key stayed empty
    // a test run: the warning scrolled by and the wrong key was kept; refuse it and name the closest key
    if (!KNOWN.some((re) => re.test(a1)) && !process.argv.includes('--force')) {
      const near = closest(a1);
      console.error(`${a1} is not a key the toolkit reads; not saved.${near ? ` Did you mean ${near}?` : ''}\nknown: ${KNOWN_HELP}\n(--force saves it anyway)`);
      process.exit(2);
    }
    setKey(cfg, a1, a2);
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n');
    console.log(`${a1} saved in ${path.basename(CONFIG_FILE)}`);
  } else if (cmd === 'doctor') {
    const rows = doctor(cfg, a1, opt('data-product'));
    for (const r of rows) console.log(`${r.ok ? 'ok     ' : 'MISSING'} ${r.item.padEnd(34)} ${r.detail}`);
    process.exit(rows.every((r) => r.ok) ? 0 : 1);
  } else if (cmd === 'show') {
    console.log(JSON.stringify(cfg, null, 2));
  } else {
    console.error('usage: check <skill> [--data-product <Name>] | doctor <skill> | get <key> | set <key> <value> | show'); process.exit(2);
  }
}
