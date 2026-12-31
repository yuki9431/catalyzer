// 画面の言葉が docs/wording.md の決まりから外れていないかの静的検査
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const ROOT = new URL('../../', import.meta.url);
const BANNED = [
  [/取得(?!し直)/, '取り込み（ガンダムモバイルから）か、読み込み（保存済みのもの）'],
  [/再取得/, '取得し直す'],
  [/公式サイト/, 'ガンダムモバイル'],
  [/その前 /, '前回'],
  [/(与|被|EX)ダメージ/, '与ダメ・被ダメ・EXダメ'],
  [/味方|対面/, '相方・僚機・相手・敵機'],
  // 「判定できた試合」のような言い方は対象外
  [/(?<![一-龠])(できなかった|できた)試合|未達成/, '達成した試合・失敗した試合'],
  [/同格|格上/, '同階級以上'],
];

function list(dir, ext) {
  return fs.readdirSync(new URL(dir, ROOT), { recursive: true }).filter((f) => f.endsWith(ext)).map((f) => dir + f);
}

// 行のコメントを除く。文字列の中の URL(https://)は残す
function code(path) {
  return fs.readFileSync(new URL(path, ROOT), 'utf8').split('\n').map((l) => l.replace(/(^|\s)(\/\/|\/\*|\*\s|<!--).*$/, ''));
}

function violations(paths, keep) {
  return paths.flatMap((p) => code(p).flatMap((l, i) => (keep(l) ? BANNED.filter(([re]) => re.test(l)).map(([re, use]) => `${p}:${i + 1} ${l.match(re)[0]} → ${use}`) : [])));
}

describe('画面の言葉(docs/wording.md)', () => {
  it('画面の文言に、使わないと決めた言い方が無い', () => {
    const files = list('static/', '.js').filter((f) => !/__tests__|htm-preact-standalone|chart\.umd/.test(f)).concat('static/index.html');
    assert.ok(files.length > 30);
    assert.deepEqual(violations(files, () => true), []);
  });

  it('サーバーが画面に返す文言にも無い', () => {
    const files = ['internal/server/', 'internal/pipeline/'].flatMap((d) => list(d, '.go')).filter((f) => !f.endsWith('_test.go'));
    assert.ok(files.length > 5);
    // ログと内部のエラーは画面に出ない
    assert.deepEqual(violations(files, (l) => !/\blog\.|slog\.|Errorf|errors\.New/.test(l)), []);
  });

  it('決めた言い方の表に、検査する言葉が全部載っている', () => {
    const doc = fs.readFileSync(new URL('docs/wording.md', ROOT), 'utf8');
    BANNED.forEach(([re]) => assert.match(doc, re));
  });
});
