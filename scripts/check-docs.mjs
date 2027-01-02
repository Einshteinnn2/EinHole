// Rules live in checks. A new instruction or report file fails the gate.
// A role in .claude/agents stays short and is scoped or read-only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const allowed = /^(AGENTS|README(\.uk)?|CONTRIBUTING(\.uk)?)\.md$|^\.github\/|^\.claude\/agents\//;
const extra = execFileSync('git', ['ls-files', '--', '*.md'], { encoding: 'utf8' })
  .split('\n')
  .filter((file) => file && !allowed.test(file));
assert.deepEqual(extra, [], 'Extra documents. Write a check, not prose (AGENTS.md)');

// Edit and Write of an implementer pass the scope hook. Bash is not covered.
const scoped = /^ {4}- matcher: "Edit\|Write"\r?\n {6}hooks:\r?\n {8}- type: command\r?\n {10}command: node "\$CLAUDE_PROJECT_DIR\/\.claude\/hooks\/scope\.mjs" '\^src\/[^']+'\r?$/m;
for (const name of readdirSync('.claude/agents')) {
  const role = readFileSync(`.claude/agents/${name}`, 'utf8');
  const head = role.match(/^---\r?\n([\s\S]*?)\r?\n---\r?$/m)?.[1] ?? '';
  assert.ok(role.trimEnd().split('\n').length <= 30, `${name}: a role is at most 30 lines`);
  assert.ok(scoped.test(head) || /^tools: Read, Grep, Glob\r?$/m.test(head), `${name}: add the scope hook or make it read-only`);
}

// The invariant table names only tests that exist, and claims none without one.
const rows = readFileSync('AGENTS.md', 'utf8').split(/\r?\n/).filter((line) => /^\| \d+ \|/.test(line));
assert.deepEqual(rows.map((row) => Number(row.split('|')[1])), [1, 2, 3, 4, 5, 6, 7, 8], 'AGENTS.md keeps the eight invariants');
for (const row of rows) {
  const [, number, , tests, state] = row.split('|').map((cell) => cell.trim());
  const files = [...tests.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  for (const file of files) assert.ok(/\.test\.(ts|mjs)$|^scripts\/check-[\w-]+\.mjs$|^e2e\/[\w-]+\.spec\.mjs$/.test(file) && existsSync(file), `Invariant ${number}: no test file ${file}`);
  assert.match(state, /^(held$|part: |open$)/, `Invariant ${number}: state is held, part or open`);
  assert.equal(files.length === 0, state === 'open', `Invariant ${number}: only an open one has no test`);
}

// The local gate runs the same checks as CI, which runs each check:* script.
const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
const local = [...scripts.verify.matchAll(/npm run ([\w:-]+)/g)].map((match) => match[1]);
assert.deepEqual(local.filter((name) => !(name in scripts)), [], 'verify runs a script that package.json does not have');
assert.deepEqual(Object.keys(scripts).filter((name) => name.startsWith('check:') && !local.includes(name)), [], 'verify misses a check:* script');
