import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openIndex } from '../src/index.js';
import { recordUse } from '../src/use.js';
import { writeCard, parseCard } from '../src/card.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pond-use-'));
  const cfg = { vault: path.join(dir, 'vault'), db: path.join(dir, 'i.sqlite') };
  writeCard(cfg.vault, { meta: { id: 'x-lesson', type: 'learning', title: 'X', summary: 's', grade: 'E1', status: 'seed' }, body: '## Lesson\nDo it.' });
  return cfg;
}

test('worked lifts a lesson to E4 and logs the use', () => {
  const cfg = setup();
  const r = recordUse(cfg, openIndex(cfg), { id: 'x-lesson', outcome: 'worked', project: 'my-app', note: 'fixed it' });
  assert.equal(r.grade, 'E4');
  const body = parseCard(fs.readFileSync(path.join(cfg.vault, 'learning', 'x-lesson.md'), 'utf8')).body;
  assert.match(body, /## Used in\n- \d{4}-\d\d-\d\d worked in my-app/);
});

test('two failures drop the grade and mark the card stale', () => {
  const cfg = setup();
  recordUse(cfg, openIndex(cfg), { id: 'x-lesson', outcome: 'failed' });
  const r = recordUse(cfg, openIndex(cfg), { id: 'x-lesson', outcome: 'outdated' });
  assert.equal(r.grade, 'E0');
  assert.equal(r.status, 'stale');
});

test('rejects unknown cards and bad outcomes', () => {
  const cfg = setup();
  assert.ok(recordUse(cfg, openIndex(cfg), { id: 'nope', outcome: 'worked' }).error);
  assert.ok(recordUse(cfg, openIndex(cfg), { id: 'x-lesson', outcome: 'meh' }).error);
});
