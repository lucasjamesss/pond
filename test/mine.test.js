import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locateQuote, chunk, gotchaScore } from '../src/mine.js';

const text = 'Env vars are set per project. Any change you make to environment variables are not applied to previous deployments, they only apply to new deployments. Done.';

test('locateQuote recovers the verbatim span when small words were dropped', () => {
  const span = locateQuote('Any change you make environment variables not applied previous deployments, only apply new deployments', text);
  assert.ok(span.startsWith('Any change you make'));
  assert.ok(span.endsWith('new deployments'));
});

test('locateQuote rejects a quote that is not in the text', () => {
  assert.equal(locateQuote('Secrets are encrypted with a rotating hardware key every hour', text), null);
});

test('chunk overlaps and covers the text', () => {
  const t = 'x'.repeat(25000);
  const c = chunk(t, 10000, 400);
  assert.equal(c.length, 3);
  assert.ok(c.every((x) => x.length <= 10000));
});

test('gotchaScore ranks warning text above plain prose', () => {
  assert.ok(gotchaScore('You must not exceed the limit; this fails with an error unless set.') > gotchaScore('Welcome to the docs. Here is a friendly overview of the product.'));
});
