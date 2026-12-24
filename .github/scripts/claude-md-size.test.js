import { it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

// CLAUDE.md は全リクエストに載る。超えたら上限を上げず、詳細を docs/ へ移す
var MAX_CHARS = 8000;

it('CLAUDE.md が上限の文字数に収まる', function () {
  var chars = Array.from(fs.readFileSync(new URL('../../CLAUDE.md', import.meta.url), 'utf8')).length;
  assert.ok(chars <= MAX_CHARS, chars + ' 字ある（上限 ' + MAX_CHARS + ' 字）。詳細を docs/ へ移す');
});
