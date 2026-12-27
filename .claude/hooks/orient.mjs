// SessionStart: tell the agent where it is, and bring a clean main up to date.
import { execFileSync } from 'node:child_process';

const git = (...args) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 }).trim();
  } catch {
    return null;
  }
};

const fetched = git('fetch', '--prune', 'origin') !== null;
const branch = git('branch', '--show-current') || '(detached)';
const dirty = git('status', '--porcelain') !== '';
const before = git('rev-parse', 'HEAD');
if (fetched && branch === 'main' && !dirty) git('merge', '--ff-only', 'origin/main');
const newPackages = git('diff', '--name-only', before, 'HEAD', '--', 'package-lock.json');
const [ahead, behind] = (git('rev-list', '--left-right', '--count', 'HEAD...origin/main') ?? '? ?').split(/\s+/);
const gone = (git('for-each-ref', '--format=%(refname:short) %(upstream:track)', 'refs/heads') ?? '')
  .split('\n')
  .filter((line) => line.endsWith('[gone]'))
  .map((line) => line.split(' ')[0]);

console.log([
  `Environment: ${process.env.CLAUDE_CODE_REMOTE === 'true' ? '☁ cloud' : '💻 user computer'}, ${process.platform}, ${process.cwd()}`,
  `Git: ${branch}, ahead ${ahead}, behind ${behind} of origin/main, ${dirty ? 'uncommitted changes' : 'clean'}`,
  fetched ? '' : 'Fetch failed: the state of origin/main is old.',
  gone.length ? `Branches already removed on GitHub: ${gone.join(', ')}` : '',
  newPackages ? 'package-lock.json changed: run npm ci.' : '',
  'Route: AGENTS.md',
].filter(Boolean).join('\n'));
