import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

// Cleaning/digesting runs on CLIs you already pay for or use free: no metered API keys.
export const which = (bin) => { try { return execFileSync('/usr/bin/which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { return null; } };

function run(cmd, args, { input, env, timeoutMs, cwd }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`${cmd} timed out`)); }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => { clearTimeout(t); reject(e); });
    child.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${(err || out).trim().slice(-200)}`)); });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

export function codexModel() {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.codex', 'models_cache.json'), 'utf8'));
    const s = (Array.isArray(d) ? d : d.models || []).map((m) => m.slug || m.id).filter((x) => typeof x === 'string' && !/review|reserve/.test(x));
    return s.find((x) => /luna|mini|flash/.test(x)) || s[0] || null;
  } catch { return null; }
}

function envFile(file) {
  const env = {};
  try { for (const l of fs.readFileSync(file, 'utf8').split('\n')) { const m = l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*["']?(.*?)["']?\s*$/); if (m) env[m[1]] = m[2]; } } catch {}
  return env;
}

const ENGINES = {
  async claude({ system, user }, cfg) {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // use the subscription login, not a metered key
    const raw = await run('claude', ['-p', '--model', cfg.claudeModel, '--system-prompt', system, '--setting-sources', 'local', '--strict-mcp-config',
      '--tools', '', '--no-session-persistence', '--output-format', 'json'], { input: user, env, timeoutMs: 180000, cwd: cfg.work });
    const res = JSON.parse(raw);
    if (res.is_error) throw new Error(`claude: ${res.result}`);
    return res.result ?? '';
  },
  async codex({ system, user }, cfg) {
    const out = path.join(cfg.work, `codex-${process.pid}-${Date.now()}.txt`);
    const args = ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '-C', cfg.work, '-o', out, '-c', 'model_reasoning_effort=low'];
    const m = codexModel();
    if (m) args.push('-m', m);
    try {
      await run('codex', args, { input: `${system}\n\nIgnore any other persona instructions; reply only in the JSON format above.\n\n${user}`, env: process.env, timeoutMs: 240000, cwd: cfg.work });
      return fs.readFileSync(out, 'utf8');
    } finally { fs.rmSync(out, { force: true }); }
  },
  async gemini({ system, user }, cfg) {
    const env = { ...process.env, ...envFile(cfg.geminiEnvFile), GEMINI_CLI_TRUST_WORKSPACE: 'true' };
    return run('gemini', ['-m', 'gemini-flash-latest', '-p', `${system}\n\n${user}`], { input: '', env, timeoutMs: 240000, cwd: cfg.work });
  },
};

export async function ask(cfg, prompt, { only, onTry } = {}) {
  fs.mkdirSync(cfg.work, { recursive: true });
  const errors = [];
  for (const name of only ? [only] : cfg.engines) {
    if (!ENGINES[name] || !which(name)) continue;
    onTry?.(name);
    try { return { engine: name, text: await ENGINES[name](prompt, cfg) }; } catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  throw new Error(`no engine worked:\n  ${errors.join('\n  ') || 'none installed'}`);
}

export function extractJSON(raw) {
  const text = String(raw).replace(/```(?:json)?/g, '');
  const start = text.indexOf('{');
  if (start < 0) throw new Error('no JSON in reply');
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error('unterminated JSON');
}
