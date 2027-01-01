// Rules live in checks. A new instruction or report file fails the gate.
// A role in .claude/agents stays short and is scoped or read-only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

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
