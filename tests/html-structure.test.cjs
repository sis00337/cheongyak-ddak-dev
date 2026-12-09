const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('index.html has no duplicated ids (a duplicated block broke the desktop layout)', () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(dup, []);
});

test('div tags in the main page are balanced', () => {
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  const open = (main.match(/<div[\s>]/g) || []).length;
  const close = (main.match(/<\/div>/g) || []).length;
  assert.equal(open, close);
});
