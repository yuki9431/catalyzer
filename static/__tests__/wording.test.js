// 画面の言葉が docs/wording.md の決まりから外れていないかの静的検査
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const ROOT = new URL('../../', import.meta.url);
const BANNED = [
  [/取得(?!し直)/, '取り込み（ガンダムモバイルから）か、読み込み（保存済みのもの）'],
  [/再取得/, '取得し直す'],
  [/公式サイト/, 'ガンダムモバイル'],
  [/その前(?!半|に(?!遊))/, '前回'],
  [/(与|被|EX)ダメージ/, '与ダメ・被ダメ・EXダメ'],
  [/味方|対面/, '相方・僚機・相手・敵機'],
  // 「判定できた試合」のような言い方は対象外
  [/(?<![一-龠])(できなかった|できた)試合|達成でき(なかった|た)(試合|時)|未達成/, '達成した試合・失敗した試合'],
  [/同格|格上/, '同階級以上'],
  [/(?<!総合)戦歴/, '戦績（画面名は「総合戦歴」）'],
  [/(苦手|得意)機体|敵機体|相方機体/, '苦手な敵機・得意な敵機・敵機・僚機'],
  [/最近\d+(日|戦)/, '直近'],
];

function list(dir, ext) {
  return fs.readdirSync(new URL(dir, ROOT), { recursive: true }).filter((f) => f.endsWith(ext)).map((f) => dir + f);
}

// HTML のコメントを、行番号が変わらないように改行だけ残して除く
function withoutHtmlComments(text) {
  return text.split('<!--').map((part, i) => {
    if (i === 0) return part;
    const end = part.indexOf('-->');
    const comment = end < 0 ? part : part.slice(0, end);
    return '\n'.repeat(comment.split('\n').length - 1) + (end < 0 ? '' : part.slice(end + 3));
  }).join('');
}

// 行のコメントを除く。文字列の中の URL(https://)は残す
function code(path) {
  const text = fs.readFileSync(new URL(path, ROOT), 'utf8');
  return (path.endsWith('.html') ? withoutHtmlComments(text) : text).split('\n')
    .map((l) => l.replace(/\/\*.*?\*\//g, '').replace(/^\s*\*.*$|(^|\s)(\/\/|\/\*).*$/, ''));
}

function violations(paths, keep) {
  return paths.flatMap((p) => code(p).flatMap((l, i) => (keep(l) ? BANNED.filter(([re]) => re.test(l)).map(([re, use]) => `${p}:${i + 1} ${l.match(re)[0]} → ${use}`) : [])));
}

describe('画面の言葉(docs/wording.md)', () => {
  // 直す前の実際の文。検査が見逃すと、同じ言い方に戻っても気づけない
  it('直す前の文を見つける', () => {
    [
      "'今日' : '前回'} ${c.is_today ? '前回' : 'その前'} ${md(c.prev_day)}", "table(['ミッション', '達成できなかった試合'", '達成できなかった時の勝率', '「できた試合」と「できなかった試合」',
      '最後に遊んだ日と、その前に遊んだ日の成績', '最新の試合を取得中', 'サーバーから全件を再取得します', '公式サイトの新しい試合', '平均与ダメージ', '味方タッグ名', '戦歴を検索中', '苦手機体:',
    ].forEach((l) => assert.ok(BANNED.some(([re]) => re.test(l)), l));
    ['試合データを取得し直す', '覚醒できた試合の勝率', '総合戦歴', 'その前に', 'その前半・後半', 'ダメージ貢献率'].forEach((l) => assert.ok(!BANNED.some(([re]) => re.test(l)), l));
  });

  it('HTML のコメントは除き、行番号と文言は残す', () => {
    assert.equal(withoutHtmlComments('a<!-- 取得\n中 -->b\nc<!--d'), 'a\nb\nc');
  });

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
