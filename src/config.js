import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
export const POND_HOME = process.env.POND_HOME || path.join(HOME, '.pond');

export function loadConfig() {
  let user = {};
  try { user = JSON.parse(fs.readFileSync(path.join(POND_HOME, 'config.json'), 'utf8')); } catch {}
  return {
    vault: process.env.POND_VAULT || user.vault || path.join(HOME, 'pond-vault'),
    engines: user.engines || ['claude', 'codex', 'gemini'],
    claudeModel: user.claudeModel || 'sonnet',
    geminiEnvFile: user.geminiEnvFile || path.join(HOME, '.config', 'secrets', 'gemini.env'),
    cache: path.join(POND_HOME, 'cache'),
    db: path.join(POND_HOME, 'index.sqlite'),
    work: path.join(POND_HOME, 'work'),
  };
}

// Claude Code names project folders after their path with every character other than A-Z, a-z and
// 0-9 turned into "-", so the home directory shows up as a prefix such as "-Users-name". Strip it to
// get a readable project name. The slug holds only letters, digits and "-", so it is regex-safe.
export const HOME_SLUG_RE = new RegExp('^' + HOME.replace(/[^a-zA-Z0-9]/g, '-') + '-?');
