import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { awakeClock } from '../src/sources.js';

const indexUrl = new URL('../src/index.js', import.meta.url).href;

// Session-end hooks start several pond processes at once. Each one must open the index without schema errors.
test('concurrent first opens of the index do not race on the schema', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pond-race-'));
  const vault = path.join(dir, 'vault');
  fs.mkdirSync(path.join(vault, 'learning'), { recursive: true });
  for (let i = 0; i < 300; i++) {
    fs.writeFileSync(path.join(vault, 'learning', `card-${i}.md`),
      `---\nid: card-${i}\ntype: learning\ntitle: Card ${i}\nsummary: Summary ${i}\nstatus: seed\n---\n\n## Lesson\nBody ${i}\n`);
  }
  const cfg = JSON.stringify({ vault, db: path.join(dir, 'index.sqlite') });
  const code = `import(${JSON.stringify(indexUrl)}).then(({ openIndex }) => { const db = openIndex(${cfg}); console.log(db.prepare('select count(*) n from cards').get().n); })`;
  const runs = await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (status) => resolve({ status, out: out.trim(), err }));
  })));
  for (const r of runs) {
    assert.equal(r.status, 0, r.err);
    assert.equal(r.out, '300');
    assert.doesNotMatch(r.err, /already exists|no such table/);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('awakeClock counts a long gap between ticks as one tick at most', async () => {
  const clock = awakeClock(20);
  await new Promise((r) => setTimeout(r, 120));
  const awake = clock.ms();
  assert.ok(awake >= 80 && awake < 400, `awake time ${awake}`);
  const realNow = Date.now;
  Date.now = () => realNow() + 3600_000; // the machine "slept" for an hour
  const afterSleep = clock.ms();
  Date.now = realNow;
  clock.stop();
  assert.ok(afterSleep - awake <= 40, `sleep counted as ${afterSleep - awake} ms`);
});
