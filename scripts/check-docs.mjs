// Rules live in checks. A new instruction or report file fails the gate.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const allowed = /^(AGENTS|README(\.uk)?|CONTRIBUTING(\.uk)?)\.md$|^\.github\//;
const extra = execFileSync('git', ['ls-files', '--', '*.md'], { encoding: 'utf8' })
  .split('\n')
  .filter((file) => file && !allowed.test(file));
assert.deepEqual(extra, [], 'Extra documents. Write a check, not prose (AGENTS.md)');
