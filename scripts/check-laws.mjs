// Physics and the look of bodies change only with a law test that names its source.
// It cannot tell whether the source is right or whether the touched test covers the change.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const governed = /^src\/(physics|scenes|render)\//;
const lawTest = /^src\/.+\.law\.test\.ts$/;
const source = /^ \* Source: https:\/\/(doi\.org\/10\.\d{4,}\/\S+|arxiv\.org\/abs\/\S+)/m;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const list = (...args) => git(...args).split('\n').filter(Boolean);

const unsourced = list('ls-files', '--cached', '--others', '--exclude-standard', 'src')
  .filter((file) => lawTest.test(file) && existsSync(file) && !source.test(readFileSync(file, 'utf8')));
assert.deepEqual(unsourced, [], 'Law test without a "Source:" DOI or arXiv link');

// On main itself the change under test is the last commit.
let base = git('merge-base', 'origin/main', 'HEAD');
if (base === git('rev-parse', 'HEAD') && !git('status', '--porcelain')) base = git('rev-parse', 'HEAD^');

const changed = [...list('diff', '--name-only', '--no-renames', base), ...list('ls-files', '--others', '--exclude-standard')];
const physics = changed.filter((file) => governed.test(file) && !file.endsWith('.test.ts'));
const laws = changed.filter((file) => lawTest.test(file) && existsSync(file));
assert.ok(!physics.length || laws.length,
  `Physics or look changed without a sourced *.law.test.ts in the same change: ${physics.join(', ')}`);
