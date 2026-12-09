import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { POND_HOME } from './config.js';
import { findSecrets } from './redact.js';

const HOME = os.homedir();
// the brew symlink survives upgrades, the versioned Cellar path does not
const NODE = fs.existsSync('/opt/homebrew/bin/node') ? '/opt/homebrew/bin/node' : process.execPath;
const BIN = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'pond.js');
export const PLIST = path.join(HOME, 'Library', 'LaunchAgents', 'com.pond.nightly.plist');
const LABEL = 'com.pond.nightly';
const stateFile = () => path.join(POND_HOME, 'state.json');

export function readState() { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; } }
export function writeState(patch) {
  fs.mkdirSync(POND_HOME, { recursive: true });
  fs.writeFileSync(stateFile(), JSON.stringify({ ...readState(), ...patch }, null, 2));
}

// A nightly that has not finished in 48 hours is broken (crashed mid-run, machine asleep, engine down). Say so wherever status is read.
export function nightlyStale(st = readState(), hours = 48) {
  if (!st.nightlyAt) return null;
  const h = (Date.now() - Date.parse(st.nightlyAt)) / 36e5;
  return h > hours ? `WARNING: no nightly run has completed in ${Math.round(h)} hours (last ${st.nightlyAt.slice(0, 10)}). New cards are not graded, catalogued or backed up. Check ~/.pond/work/nightly.out.log.` : null;
}

// One nightly run at a time. A lock whose process is gone is stale and gets taken over.
export function lock(work) {
  const f = path.join(work, 'nightly.lock');
  fs.mkdirSync(work, { recursive: true });
  try {
    const pid = Number(fs.readFileSync(f, 'utf8'));
    if (pid) { try { process.kill(pid, 0); return null; } catch {} }
  } catch {}
  fs.writeFileSync(f, String(process.pid));
  return () => { try { fs.rmSync(f, { force: true }); } catch {} };
}

const git = (vault, ...args) => execFileSync('git', args, { cwd: vault, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Commit everything new in the vault and push it. A card holding something that looks like a credential is never committed.
export function syncVault(cfg, { push = true, message } = {}) {
  const v = cfg.vault;
  if (!fs.existsSync(path.join(v, '.git'))) return { error: 'vault is not a git repo' };
  git(v, 'add', '-A');
  const changed = git(v, 'diff', '--cached', '--name-only').split('\n').filter(Boolean);
  const blocked = [];
  for (const f of changed) {
    let t = ''; try { t = fs.readFileSync(path.join(v, f), 'utf8'); } catch { continue; }
    if (findSecrets(t).length) { blocked.push(f); git(v, 'reset', '-q', '--', f); }
  }
  const staged = changed.length - blocked.length;
  let committed = false;
  if (staged > 0) { git(v, 'commit', '-qm', message || `Pond sync ${new Date().toISOString().slice(0, 10)}: ${staged} files`); committed = true; }
  let pushed = false, pushError = null;
  if (push) {
    try {
      const ahead = git(v, 'rev-list', '--count', '@{u}..HEAD').trim();
      if (Number(ahead) > 0) { git(v, 'push', '-q'); pushed = true; }
    } catch (e) { pushError = String(e.stderr || e.message).split('\n')[0].slice(0, 160); }
  }
  return { files: staged, committed, pushed, pushError, blocked };
}

// Read-only sweep of the whole vault for credential-shaped strings (what a push would publish).
export function scanVault(vault) {
  const bad = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.name.endsWith('.md')) { const h = findSecrets(fs.readFileSync(f, 'utf8')); if (h.length) bad.push({ file: path.relative(vault, f), hits: h.slice(0, 3) }); }
    }
  };
  walk(vault);
  return bad;
}

export function vaultPending(vault) {
  try {
    const dirty = git(vault, 'status', '--porcelain').split('\n').filter(Boolean).length;
    let ahead = 0; try { ahead = Number(git(vault, 'rev-list', '--count', '@{u}..HEAD').trim()); } catch {}
    return { dirty, ahead };
  } catch { return { dirty: 0, ahead: 0 }; }
}

// ---- launchd: nightly job ----
// No caffeinate: it held the Mac awake for whole nights (runs of 3-9 h wall clock). Mining is
// capped by awake time (awakeClock), so a run that sleeps simply resumes after wake.
const plist = (hour, minute) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${NODE}</string><string>${BIN}</string><string>nightly</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>${HOME}</string>
    <key>POND_MINING</key><string>1</string>
  </dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>
  <key>StandardOutPath</key><string>${POND_HOME}/work/nightly.out.log</string>
  <key>StandardErrorPath</key><string>${POND_HOME}/work/nightly.out.log</string>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
</dict></plist>
`;

export function scheduleInstall({ hour = 3, minute = 30 } = {}) {
  fs.mkdirSync(path.join(POND_HOME, 'work'), { recursive: true });
  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  fs.writeFileSync(PLIST, plist(hour, minute));
  const uid = String(process.getuid());
  try { execFileSync('launchctl', ['bootout', `gui/${uid}/${LABEL}`], { stdio: 'ignore' }); } catch {}
  execFileSync('launchctl', ['bootstrap', `gui/${uid}`, PLIST], { stdio: 'pipe' });
  return PLIST;
}

export function scheduleRemove() {
  try { execFileSync('launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`], { stdio: 'ignore' }); } catch {}
  fs.rmSync(PLIST, { force: true });
}

export function scheduleLoaded() {
  try { execFileSync('launchctl', ['print', `gui/${process.getuid()}/${LABEL}`], { stdio: 'ignore' }); return true; } catch { return false; }
}

// ---- Claude Code SessionEnd hook ----
const HOOK_FILE = path.join(HOME, '.claude', 'hooks', 'pond-session-end.sh');
const SETTINGS = path.join(HOME, '.claude', 'settings.json');

const hookScript = () => `#!/bin/sh
# Pond SessionEnd hook: mine the finished session in the background. Never blocks, never fails the session.
[ -n "$POND_MINING" ] && exit 0
tp=$(${NODE} -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).transcript_path||"")}catch{}})' 2>/dev/null)
[ -n "$tp" ] && [ -f "$tp" ] || exit 0
mkdir -p "${POND_HOME}/work"
( POND_MINING=1 nohup ${NODE} ${BIN} mine --session "$tp" --quiet >>"${POND_HOME}/work/hook.log" 2>&1 </dev/null & )
exit 0
`;

export function hookInstall() {
  fs.mkdirSync(path.dirname(HOOK_FILE), { recursive: true });
  fs.writeFileSync(HOOK_FILE, hookScript(), { mode: 0o755 });
  const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  s.hooks ||= {};
  s.hooks.SessionEnd ||= [{ hooks: [] }];
  const has = s.hooks.SessionEnd.some((g) => (g.hooks || []).some((h) => h.command === HOOK_FILE));
  if (!has) {
    fs.copyFileSync(SETTINGS, `${SETTINGS}.pond-backup`);
    s.hooks.SessionEnd[0].hooks.push({ type: 'command', command: HOOK_FILE });
    fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2) + '\n');
  }
  return { file: HOOK_FILE, added: !has };
}

export function hookRemove() {
  const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  let removed = false;
  for (const g of s.hooks?.SessionEnd || []) {
    const before = (g.hooks || []).length;
    g.hooks = (g.hooks || []).filter((h) => h.command !== HOOK_FILE);
    if (g.hooks.length !== before) removed = true;
  }
  if (removed) { fs.copyFileSync(SETTINGS, `${SETTINGS}.pond-backup`); fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2) + '\n'); }
  fs.rmSync(HOOK_FILE, { force: true });
  return removed;
}

export function hookInstalled() {
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).hooks?.SessionEnd?.some((g) => (g.hooks || []).some((h) => h.command === HOOK_FILE)) || false; } catch { return false; }
}
