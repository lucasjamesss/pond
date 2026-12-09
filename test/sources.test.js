import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redact, findSecrets } from '../src/redact.js';
import { pending, markMined, loadManifest } from '../src/sources.js';

test('redact strips credentials and emails before text reaches a model', () => {
  const t = 'key sk-ant-api03-abcdefghijklmnopqrstuvwx and ghp_abcdefghijklmnopqrstuvwxyz0123456789 mail me at someone@example.com';
  const r = redact(t);
  assert.ok(!/sk-ant|ghp_|someone@/.test(r));
  assert.ok(r.includes('[redacted]'));
});

test('findSecrets flags credentials but not commit SHAs or plain prose', () => {
  assert.equal(findSecrets('pinned at 3f2a9c1d4e5b6a7f8091a2b3c4d5e6f708192a3b and the docs say to rotate tokens').length, 0);
  assert.ok(findSecrets('RESEND_API_KEY=re_abcdefghijklmnopqrstuvwxyz123456').length > 0);
});

const mk = () => ({ work: fs.mkdtempSync(path.join(os.tmpdir(), 'pond-src-')) });
const src = (o) => ({ key: 'claude:a', kind: 'claude', sig: '100', size: 100, mtime: Date.now() - 3600e3, ...o });

test('pending skips a transcript still being written', () => {
  const cfg = mk();
  assert.equal(pending(cfg, [src({ mtime: Date.now() - 60e3 })]).length, 0);
  assert.equal(pending(cfg, [src({ mtime: Date.now() - 60e3 })], { force: true }).length, 1);
});

test('pending re-reads a transcript only after it grew a lot, and a note on any edit', () => {
  const cfg = mk();
  markMined(cfg, 'claude:a', { sig: '100', size: 100000 });
  assert.equal(pending(cfg, [src({ size: 110000 })]).length, 0);
  assert.equal(pending(cfg, [src({ size: 200000 })]).length, 1);
  markMined(cfg, 'note:n.md', { sig: '10:1' });
  const note = { key: 'note:n.md', kind: 'note', sig: '10:1', mtime: 1 };
  assert.equal(pending(cfg, [note]).length, 0);
  assert.equal(pending(cfg, [{ ...note, sig: '12:2' }]).length, 1);
});

test('legacy entries stay skipped until the file changes after the hand-run campaigns', () => {
  const cfg = mk();
  markMined(cfg, 'claude:old', { legacy: true });
  assert.equal(pending(cfg, [src({ key: 'claude:old', mtime: Date.parse('2026-11-01') })]).length, 0);
  assert.equal(pending(cfg, [src({ key: 'claude:old', mtime: Date.parse('2026-11-07') })]).length, 1);
  assert.ok(loadManifest(cfg)['claude:old']);
});
