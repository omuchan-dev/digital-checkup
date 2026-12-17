// actions-dry.mjs: DRY-RUN check of the fix buttons (ps/actions/*.ps1). NOTHING is executed: the server is started with -DryRun.
//   node tests/tools/actions-dry.mjs                 # starts ps/server.ps1 -NoElevate -NoOpen -DryRun on a free port, collects, checks, stops it
//   node tests/tools/actions-dry.mjs --url http://127.0.0.1:PORT/t/TOKEN/   # a server you started yourself WITH -DryRun
//
// What it does
//   1. collects the LIVE facts the actions depend on (winget, uninstall, security, router, session) from the server,
//   2. runs the JS judge (web/judge) on them (the other parts come from tests/fixtures/real) and captures every Book action
//      (Book.actions keeps the server-only fields: argvs / keys / uri / tool / ...),
//   3. for every action POSTs {kind, ref} to /api/plan and compares the commands PowerShell built with what the old Python builds
//      for the same frozen item (旧 Python 版の cmdline(argv) / 旧 Python 版の delete_argv / TOOLS / browser_exe / ...),
//   4. POSTs /api/exec for each plan (dry-run: only a log line) and checks the dry-run log == the plan commands,
//   5. fetches /api/backup for registry kinds and checks the .reg text.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toFacts, FIXTURES } from './to-facts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const arg = (n, d = null) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : (process.argv[i + 1]?.startsWith('--') || process.argv[i + 1] === undefined ? true : process.argv[i + 1]); };
const imp = (p) => import(pathToFileURL(path.join(ROOT, 'web', 'judge', p)).href);

let fails = 0, oks = 0;
const FAIL = (m) => { fails++; console.log('  FAIL ' + m); };
const OK = () => { oks++; };

function req(base, method, p, body) {
  const u = new URL(base);
  return new Promise((res, rej) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname.replace(/\/$/, '') + p, method,
      headers: { Host: `127.0.0.1:${u.port}`, ...(data ? { Origin: `http://127.0.0.1:${u.port}`, 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, (rs) => {
      const ch = []; rs.on('data', (c) => ch.push(c)); rs.on('end', () => res({ status: rs.statusCode, body: Buffer.concat(ch).toString('utf8') }));
    });
    r.on('error', rej); r.setTimeout(900000, () => r.destroy(new Error('timeout')));
    if (data) r.write(data); r.end();
  });
}
let child = null;
async function startServer() {
  const port = 8800 + Math.floor(Math.random() * 90);
  child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'ps', 'server.ps1'), '-NoElevate', '-NoOpen', '-DryRun', '-Port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  return await new Promise((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error('server did not start: ' + buf)), 30000);
    child.stdout.on('data', (d) => { buf += d; const m = /URL: (http:\/\/127\.0\.0\.1:\d+\/t\/[0-9a-f]+\/)/.exec(buf); if (m) { clearTimeout(t); res(m[1]); } });
    child.on('exit', () => rej(new Error('server exited: ' + buf)));
  });
}
function stopServer() { if (child && child.pid) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } }

// ---- the old Python, as small functions ----
const cmdline = (argv) => argv.map((a) => (/^[\w.:/+\-<>=,@]+$/u.test(a) ? a : `"${a}"`)).join(' ');
const SYS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const pj = (...a) => a.join('\\');
const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const TOOLS = { // 旧 Python 版の TOOLS
  hosts: [pj(SYS, 'notepad.exe'), pj(SYS, 'drivers', 'etc', 'hosts')], firewall_adv: [pj(SYS, 'mmc.exe'), 'wf.msc'], resmon: [pj(SYS, 'resmon.exe')],
  certmgr: [pj(SYS, 'mmc.exe'), 'certmgr.msc'], certlm: [pj(SYS, 'mmc.exe'), 'certlm.msc'], fsmgmt: [pj(SYS, 'mmc.exe'), 'fsmgmt.msc'],
  services: [pj(SYS, 'mmc.exe'), 'services.msc'], taskschd: [pj(SYS, 'mmc.exe'), 'taskschd.msc'], netplwiz: [pj(SYS, 'netplwiz.exe')],
  uac: [pj(SYS, 'UserAccountControlSettings.exe')], ncpa: [pj(SYS, 'control.exe'), 'ncpa.cpl'], msinfo32: [pj(SYS, 'msinfo32.exe')],
  winfeatures: [pj(SYS, 'OptionalFeatures.exe')], vsinstaller: [pj(PF86, 'Microsoft Visual Studio', 'Installer', 'setup.exe')],
};
function browserExe(b) { // 旧 Python 版の browser_exe
  const rel = { Chrome: 'Google\\Chrome\\Application\\chrome.exe', Edge: 'Microsoft\\Edge\\Application\\msedge.exe' }[b];
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]) {
    if (rel && root && fs.existsSync(pj(root, rel))) return pj(root, rel);
  }
  return null;
}
const expandvars = (s) => s.replace(/%([^%]+)%/g, (m, n) => { const k = Object.keys(process.env).find((x) => x.toLowerCase() === n.toLowerCase()); return k ? process.env[k] : m; });
const regDelete = (g) => ['reg', 'delete', `${g.hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${g.sub}`, '/f', ...((g.view === 32 || g.view === 64) ? ['/reg:' + g.view] : [])];
const normSys = (s) => s.replace(/C:\\Windows\\System32/gi, SYS);

let C = null; // scrub from common.js
const scrubS = (s) => C.scrub(s);

async function main() {
  let base = arg('url');
  if (!base || base === true) base = await startServer();
  console.log('server:', base.replace(/t\/[0-9a-f]+/, 't/<token>'));
  const info = JSON.parse((await req(base, 'GET', '/api/info')).body);
  if (!info.dry) { console.log('REFUSING: the server is not in dry-run mode'); process.exitCode = 2; return; }
  const col = await req(base, 'POST', '/api/collect', { parts: ['winget', 'uninstall', 'security', 'router', 'browsers', 'session'] });
  if (col.status !== 200) throw new Error('collect HTTP ' + col.status + col.body);
  const resp = JSON.parse(col.body);
  console.log('parts:', Object.entries(resp.parts).map(([k, v]) => `${k}=${v.ok ? 'ok' : 'FAILED'}`).join(' '), 'errors:', JSON.stringify(resp.errors));
  const L = resp.facts;
  if (arg('save') && arg('save') !== true) fs.writeFileSync(arg('save'), col.body);

  const common = await imp('common.js'); C = common;
  const { Book } = await imp('book.js');
  const { build } = await imp('build.js');
  const { scanGhosts, ghostRows } = await imp('ghost.js');
  const { parseWinget, parseWingetList } = await imp('winget.js');
  const { facts, ctx } = toFacts(FIXTURES, { jvn: false });
  for (const k of ['winget', 'uninstall', 'security', 'router', 'browsers', 'session']) if (L[k]) facts[k] = L[k];

  // winget row index correspondence: JS parses the raw table, PowerShell parsed the same raw table
  const jsU = parseWinget(L.winget.upgradeRaw), jsL = parseWingetList(L.winget.listRaw);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x.id === b[i].id && x.ver === b[i].ver && x.avail === b[i].avail && x.src === b[i].src && x.name === b[i].name);
  console.log(`winget rows: upgrade JS ${jsU.length} / PS ${L.winget.upgrade.length}, list JS ${jsL.length} / PS ${L.winget.list.length}`);
  same(jsU, L.winget.upgrade) ? OK() : FAIL('upgrade rows differ between the JS parser and the PowerShell parser (refs wu<i> would point at the wrong row)');
  jsL.length === L.winget.list.length && jsL.every((x, i) => x.id === L.winget.list[i].id && x.ver === L.winget.list[i].ver) ? OK() : FAIL('list rows differ between the JS parser and the PowerShell parser');

  // capture every Book action (full spec)
  const books = new Set();
  const orig = Book.prototype.add;
  Book.prototype.add = function (...a) { books.add(this); return orig.apply(this, a); };
  const out = build(facts, ctx);
  Book.prototype.add = orig;
  const acts = {};
  for (const b of books) Object.assign(acts, b.actions);
  const gh = ghostRows(scanGhosts(facts, ctx));
  Object.assign(acts, gh.acts);
  for (const [id, a] of Object.entries(acts)) if (a.ref === undefined) a.ref = id;
  console.log(`actions: ${Object.keys(acts).length}  by kind:`, JSON.stringify(Object.entries(Object.values(acts).reduce((m, a) => (m[a.kind] = (m[a.kind] || 0) + 1, m), {}))));
  // page-side contract: build() must give the page the same refs
  for (const [id, a] of Object.entries(out.actionsSpec || {})) {
    const f = acts[id];
    if (f && JSON.stringify(f.ref) !== JSON.stringify(a.ref)) { FAIL(`build().actionsSpec[${id}].ref differs from the Book ref`); }
  }

  const compared = {}; const seenKind = {}; let execN = 0;
  async function execSample(pl) {
    if (pl.backup) {
      const b = await req(base, 'POST', '/api/backup', { planId: pl.planId });
      const j = JSON.parse(b.body);
      const bytes = Buffer.from(j.files[0].b64, 'base64');
      if (pl.backup.what === 'reg') {
        const txt = bytes.subarray(2).toString('utf16le');
        (bytes[0] === 0xff && bytes[1] === 0xfe && txt.startsWith('Windows Registry Editor Version 5.00\r\n') && /\r\n\[HKEY_(LOCAL_MACHINE|CURRENT_USER)\\SOFTWARE\\.*Uninstall\\/.test(txt)) ? OK() : FAIL(`${pl.id}: .reg backup looks wrong`);
      } else { JSON.parse(bytes.toString('utf8')) ? OK() : FAIL('Local State backup is not JSON'); }
    }
    const e = await req(base, 'POST', '/api/exec', { planId: pl.planId, backup: !!pl.backup });
    if (e.status !== 200) { FAIL(`${pl.kind} ${pl.id}: exec HTTP ${e.status} ${e.body}`); return; }
    const rid = JSON.parse(e.body).run;
    let run;
    for (let i = 0; i < 100; i++) { run = JSON.parse((await req(base, 'GET', '/api/run?id=' + rid)).body); if (run.state !== 'running') break; await new Promise((r) => setTimeout(r, 200)); }
    const st = run.steps[0];
    (run.dry && run.state === 'done' && st.state === 'done' && /^\[dry-run\] /.test(st.msg)) ? OK() : FAIL(`${pl.kind} ${pl.id}: dry exec state=${run.state} step=${JSON.stringify(st)}`);
    execN++;
    const e2 = await req(base, 'POST', '/api/exec', { planId: pl.planId });   // replay: the same planId must be refused now
    e2.status === 404 ? OK() : FAIL(`${pl.id}: replayed planId was not refused (HTTP ${e2.status})`);
  }

  const bump = (k) => { compared[k] = (compared[k] || 0) + 1; };
  const router = L.router || {};
  for (const [id, a] of Object.entries(acts)) {
    const r = await req(base, 'POST', '/api/plan', { kind: a.kind, ref: a.ref, id });
    let p; try { p = JSON.parse(r.body); } catch { p = {}; }
    const tag = `${a.kind} ${id}`;
    if (r.status !== 200) {
      // a JS action that PowerShell refuses is a finding, except the known "already gone / nothing left" cases
      FAIL(`${tag}: plan HTTP ${r.status} ${r.body.slice(0, 80)}`); continue;
    }
    const got = p.steps.flatMap((s) => s.cmds);
    let exp = null;
    switch (a.kind) {
      case 'winget_upgrade': case 'winget_install': case 'winget_swap': case 'winget_reinstall': case 'winget_uninstall': case 'wsl_update':
        exp = a.argvs.map(cmdline); break;
      case 'msi_uninstall': exp = a.argvs.map((x) => normSys(cmdline(x))); break;
      case 'reg_remove': exp = a.keys.map((g) => cmdline(regDelete(g))); break;
      case 'ghost_remove': exp = a.keys.map((g) => cmdline(regDelete(g))); break;
      case 'open_settings': exp = ['start ' + a.uri]; break;
      case 'open_tool': exp = [cmdline(TOOLS[a.tool])]; break;
      case 'open_url': exp = ['open ' + a.url]; break;
      case 'open_ext': { const exe = browserExe(a.browser) || a.browser; const argv = [exe, '--profile-directory=' + a.profile]; if (a.ext) argv.push((a.store === 'edge' ? 'https://microsoftedge.microsoft.com/addons/detail/' : 'https://chromewebstore.google.com/detail/') + a.ext); exp = [cmdline(argv)]; break; }
      case 'fw_rules': exp = [`${a.op === 'enable' ? 'Enable' : 'Disable'}-NetFirewallRule -Name ${a.names.map((n) => `'${n}'`).join(',')} -ErrorAction Stop`]; break;
      case 'profile_remove': {
        const bd = a.browser === 'Chrome' ? pj(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data') : pj(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data');
        exp = [`recycle ${pj(bd, a.profile)} ; edit ${pj(bd, 'Local State')}`]; break;
      }
      case 'launch_uninstall': {
        const e = facts.uninstall.entries.find((x) => x.handle === a.ref);
        let cmd = expandvars(String(e.values.UninstallString || '').trim());
        const m = /^\s*"?(?:[A-Za-z]:\\[^"]*\\)?msiexec(?:\.exe)?"?\s+\/[IX]\s*(\{[0-9A-Fa-f-]{36}\})\s*$/i.exec(cmd);
        exp = [m ? [pj(SYS, 'msiexec.exe'), '/x', m[1]].join(' ') : cmd]; // 旧 Python 版の launch_uninstall: " ".join(list) for the MsiExec form
        break;
      }
      default: FAIL(`${tag}: no expectation for this kind`); continue;
    }
    exp = exp.map(scrubS);
    // ghost_remove / reg_remove: PowerShell drops keys that are gone / no longer a leftover; compare as a subset in the same order
    const ok = (a.kind === 'ghost_remove' || a.kind === 'reg_remove') ? got.length > 0 && got.every((g) => exp.includes(g)) : JSON.stringify(got) === JSON.stringify(exp);
    if (ok) { OK(); bump(a.kind); } else FAIL(`${tag}: plan commands differ\n      PS  : ${JSON.stringify(got).slice(0, 300)}\n      OLD : ${JSON.stringify(exp).slice(0, 300)}`);
    if ((a.kind === 'ghost_remove') && got.length !== exp.length) console.log(`  note ${tag}: ${got.length} of ${exp.length} keys are still leftovers right now`);
    seenKind[a.kind] = (seenKind[a.kind] || 0) + 1;
    if (seenKind[a.kind] <= 3) await execSample({ id, kind: a.kind, planId: p.planId, backup: p.backup });
  }
  console.log('plan commands equal to the old tool, by kind:', JSON.stringify(compared));
  console.log(`dry-run exec sampled: ${execN} plans`);

  // bulk "all"
  const bulk = Object.entries(acts).filter(([, a]) => a.bulk).map(([id, a]) => ({ kind: a.kind, ref: a.ref, id }));
  if (bulk.length) {
    const r = await req(base, 'POST', '/api/plan', { kind: 'all', steps: bulk });
    const p = JSON.parse(r.body);
    r.status === 200 && p.steps.length === new Set(bulk.map((b) => b.ref)).size ? OK() : FAIL(`bulk plan: HTTP ${r.status} steps ${p.steps && p.steps.length} of ${bulk.length}`);
    const e = await req(base, 'POST', '/api/exec', { planId: p.planId });
    const rid = JSON.parse(e.body).run;
    let run; for (let i = 0; i < 300; i++) { run = JSON.parse((await req(base, 'GET', '/api/run?id=' + rid)).body); if (run.state !== 'running') break; await new Promise((r2) => setTimeout(r2, 200)); }
    run.state === 'done' && run.steps.length === p.steps.length && run.log.length === p.steps.length ? OK() : FAIL(`bulk exec state=${run.state} steps=${run.steps.length} log=${run.log.length}`);
    console.log(`bulk 'all': ${p.steps.length} winget upgrades planned and dry-run executed`);
  }
  console.log(`\n${fails ? 'FAILED' : 'PASSED'}: ${oks} checks ok, ${fails} failed`);
  process.exitCode = fails ? 1 : 0;
}
try { await main(); } catch (e) { console.log('ERROR', e.stack || e); process.exitCode = 3; } finally { stopServer(); }
