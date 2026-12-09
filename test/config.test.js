import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { HOME_SLUG_RE } from '../src/config.js';

test('HOME_SLUG_RE strips the home prefix from a Claude Code project folder name', () => {
  const slug = os.homedir().replace(/[^a-zA-Z0-9]/g, '-');
  assert.equal(`${slug}-Developer-my-app`.replace(HOME_SLUG_RE, ''), 'Developer-my-app');
  assert.equal(slug.replace(HOME_SLUG_RE, ''), '');
  assert.equal('-elsewhere-app'.replace(HOME_SLUG_RE, ''), '-elsewhere-app');
});
