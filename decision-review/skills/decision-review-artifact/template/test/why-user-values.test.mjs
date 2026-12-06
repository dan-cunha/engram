import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skillDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('deck-reference.md why_user table matches WHY_USER_VALUES in index.html', () => {
  const reference = readFileSync(join(skillDir, 'deck-reference.md'), 'utf8');
  const tableStart = reference.indexOf('| Value | Meaning |');
  assert.notEqual(tableStart, -1, 'why_user table not found');
  const tableEnd = reference.indexOf('\n\n', tableStart);
  const documented = [...reference.slice(tableStart, tableEnd).matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1]);

  const html = readFileSync(join(skillDir, 'template', 'index.html'), 'utf8');
  const declared = html.match(/const WHY_USER_VALUES = \[([^\]]*)\]/);
  assert.ok(declared, 'WHY_USER_VALUES not found in index.html');
  const implemented = [...declared[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

  assert.deepEqual(documented, implemented);
});
