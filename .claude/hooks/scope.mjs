// PreToolUse for a role: refuse Edit and Write outside the paths of the role. Any doubt refuses.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

// Follow links through the part of the path that exists.
const real = (path) => (existsSync(path) ? realpathSync(path) : join(real(dirname(path)), basename(path)));
// The nearest checkout of the file: the main one or a worktree.
const checkout = (dir) => (existsSync(join(dir, '.git')) ? dir : dir === dirname(dir) ? null : checkout(dirname(dir)));

let refusal = 'The scope hook failed.';
try {
  const pattern = process.argv[2];
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const file = real(resolve(input.cwd ?? process.cwd(), input.tool_input.file_path));
  const root = checkout(dirname(file));
  const path = root && relative(root, file).replaceAll('\\', '/');
  if (pattern && path && new RegExp(pattern).test(path)) process.exit(0);
  refusal = `${path ?? file} is outside this role (${pattern}). Do not edit it. Report the needed change to the caller.`;
} catch (error) {
  refusal = `${refusal} ${error.message}`;
}
console.error(refusal);
process.exit(2);
