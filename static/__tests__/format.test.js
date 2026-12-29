import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { X_TEXT_MAX, buildShareText, xTextLength, pct, countOf, ratio, num, cellValue, cellDisplay, wrMark, wrTone, wrBarTone, signed, sortNumber, isTimeUp, TIMEUP_SEC } from '../lib/format.js';

describe('xTextLength', function () {
  it('半角は1、日本語と絵文字は2、URL は長さによらず23と数える', function () {
    assert.deepEqual(['abc 1', 'あア漢', '🤖', '①', 'https://example.com/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'あ\nhttp://a.b'].map(xTextLength), [5, 6, 2, 2, 23, 26]);
  });
});

describe('buildShareText', function () {
  var ITEMS = [{ type: 'top_ms', ms: 'エアリアル', count: 120 }, { type: 'strong_enemy', enemy: 'ガルーダ零', wr: 67 }, { type: 'weak_enemy', enemy: 'ミニマルガード', wr: 35 }, { type: 'dmg_efficiency', ms: 'エアリアル', value: 0.938 }];
  before(function () { globalThis.location = { origin: 'https://example.com' }; });
  after(function () { delete globalThis.location; });
  it('課題を選ばなければ戦績だけを出す', function () {
    assert.equal(buildShareText(ITEMS, null), ['【EXVS2IB 戦績診断】', '🤖 最多使用: エアリアル（120戦）', '💪 ガルーダ零相手に勝率67%！', '😈 ミニマルガードに勝率35%...天敵かも', '⚔ エアリアルの与被ダメ比: 0.938（被ダメが上回ってます）', '', '▶ 自分も診断してみる', 'https://example.com'].join('\n'));
    assert.ok(buildShareText([{ type: 'dmg_efficiency', ms: 'A', value: 1 }], null).includes('⚔ Aの与被ダメ比: 1（与ダメが上回ってます）'));
  });
  it('課題を選ばなくても、X の上限を超えるときは戦績の行を後ろから外す', function () {
    var long = 'あ'.repeat(28), t = buildShareText([{ type: 'top_ms', ms: long, count: 120 }, { type: 'strong_enemy', enemy: long, wr: 67 }, { type: 'weak_enemy', enemy: long, wr: 35 }, { type: 'dmg_efficiency', ms: long, value: 0.938 }], null);
    assert.ok(xTextLength(t) <= X_TEXT_MAX);
    assert.ok(t.includes('最多使用') && t.includes('💪') && !t.includes('⚔'));
  });
  it('選んだ課題を順に入れる。機体を絞らない課題は機体名を付けない', function () {
    assert.ok(buildShareText(ITEMS.slice(0, 1), { ms: 'エアリアル', titles: ['2落ちしない', '1機目で覚醒する'] }).includes('📝 エアリアルの課題\n①2落ちしない\n②1機目で覚醒する\n'));
    assert.ok(buildShareText(ITEMS.slice(0, 1), { ms: null, titles: ['2落ちしない'] }).includes('📝 全機体の課題\n①2落ちしない\n'));
  });
  it('X の上限を超えるときは、課題を残して戦績の行を後ろから外す', function () {
    var titles = ['1機目で覚醒を使ってから落ちる', '被ダメを1050以下に抑える', '後のコストで覚醒を使わずに負けない'];
    var t = buildShareText(ITEMS, { ms: 'エアリアル', titles: titles });
    titles.forEach(function (x) { assert.ok(t.includes(x), x); });
    assert.ok(t.includes('最多使用') && t.includes('💪') && !t.includes('与被ダメ比'));
    assert.ok(xTextLength(t) <= X_TEXT_MAX);
  });
  it('課題だけで上限を超えるなら、課題も後ろから外す', function () {
    var t = buildShareText(ITEMS, { ms: 'エアリアル', titles: ['あ'.repeat(60), 'い'.repeat(60)] });
    assert.ok(t.includes('あ'.repeat(60)) && !t.includes('い') && xTextLength(t) <= X_TEXT_MAX);
  });
});

// --- 勝率以外の割合 ---

describe('countOf / ratio', function () {
  it('% を付けない', function () {
    assert.equal(countOf(39, 60), '39 / 60試合');
    assert.equal(countOf(0, 60), '0 / 60試合');
    assert.equal(ratio(52.3), '0.52');
    assert.equal(ratio(0), '0.00');
    assert.equal(ratio(100), '1.00');
  });
  it('分からない値は -', function () {
    assert.equal(countOf(null, 60), '-');
    assert.equal(countOf(3, null), '-');
    assert.equal(ratio(null), '-');
  });
});

// --- pct ---

describe('pct', function () {
  it('formats number as percentage', function () {
    assert.equal(pct(50.123), '50.1%');
  });

  it('formats zero', function () {
    assert.equal(pct(0), '0.0%');
  });

  it('returns dash for null', function () {
    assert.equal(pct(null), '-');
  });

  it('returns dash for undefined', function () {
    assert.equal(pct(undefined), '-');
  });
});

// --- num ---

describe('num', function () {
  it('formats with default 0 decimals', function () {
    assert.equal(num(123.456), '123');
  });

  it('formats with specified decimals', function () {
    assert.equal(num(123.456, 2), '123.46');
  });

  it('returns dash for null', function () {
    assert.equal(num(null), '-');
  });

  it('returns dash for undefined', function () {
    assert.equal(num(undefined, 3), '-');
  });
});

// --- sortNumber ---

describe('sortNumber', function () {
  it('カンマ入りの数値文字列を数値として読む (#401)', function () {
    assert.equal(sortNumber('1,000戦'), 1000);
    assert.equal(sortNumber('12,345'), 12345);
    assert.ok(sortNumber('1,000戦') > sortNumber('26戦'));
  });

  it('単位・符号付きの文字列と sortValue を読む', function () {
    assert.equal(sortNumber('53.8%'), 53.8);
    assert.equal(sortNumber('+3.9'), 3.9);
    assert.equal(sortNumber({ sortValue: 7, display: '7件' }), 7);
    assert.equal(sortNumber(5), 5);
  });

  it('数値として読めない文字列は NaN', function () {
    assert.ok(Number.isNaN(sortNumber('ヴァルキュリア')));
    assert.ok(Number.isNaN(sortNumber('-')));
  });
});

// --- cellValue ---

describe('cellValue', function () {
  it('extracts sortValue from object', function () {
    assert.equal(cellValue({ sortValue: 42, display: 'formatted' }), 42);
  });

  it('returns primitive as-is', function () {
    assert.equal(cellValue(100), 100);
    assert.equal(cellValue('text'), 'text');
  });

  it('handles null', function () {
    assert.equal(cellValue(null), null);
  });

  it('handles object without sortValue', function () {
    var obj = { display: 'text' };
    assert.deepEqual(cellValue(obj), obj);
  });
});

// --- cellDisplay ---

describe('cellDisplay', function () {
  it('extracts display from object', function () {
    assert.equal(cellDisplay({ sortValue: 42, display: 'formatted' }), 'formatted');
  });

  it('returns primitive as-is', function () {
    assert.equal(cellDisplay(100), 100);
    assert.equal(cellDisplay('text'), 'text');
  });

  it('handles null', function () {
    assert.equal(cellDisplay(null), null);
  });
});

// --- isTimeUp ---

describe('isTimeUp', function () {
  it('returns true when game_end_sec reaches the time limit', function () {
    assert.equal(isTimeUp({ game_end_sec: TIMEUP_SEC }), true);
    assert.equal(isTimeUp({ game_end_sec: TIMEUP_SEC + 5 }), true);
  });

  it('returns false when the match ended before the time limit', function () {
    assert.equal(isTimeUp({ game_end_sec: 143 }), false);
    assert.equal(isTimeUp({ game_end_sec: TIMEUP_SEC - 1 }), false);
  });

  it('returns false when game_end_sec is missing or zero', function () {
    assert.equal(isTimeUp({ game_end_sec: 0 }), false);
    assert.equal(isTimeUp({}), false);
    assert.equal(isTimeUp(null), false);
  });
});

// --- wrMark / wrTone / wrBarTone ---

describe('勝率の色分け', function () {
  it('wrMark は 60 以上 ▲ / 40 以下 ▼', function () {
    assert.equal(wrMark(60), '▲ ');
    assert.equal(wrMark(59.9), '');
    assert.equal(wrMark(40.1), '');
    assert.equal(wrMark(40), '▼ ');
    assert.equal(wrMark(null), '');
  });

  it('wrTone は 60 以上 good / 40 以下 bad', function () {
    assert.equal(wrTone(60), 'good');
    assert.equal(wrTone(59.9), '');
    assert.equal(wrTone(40.1), '');
    assert.equal(wrTone(40), 'bad');
    assert.equal(wrTone(null), '');
  });

  it('wrBarTone は 60/50 境界の3段階', function () {
    assert.equal(wrBarTone(60), 'good');
    assert.equal(wrBarTone(59.9), 'mid');
    assert.equal(wrBarTone(50), 'mid');
    assert.equal(wrBarTone(49.9), 'bad');
    assert.equal(wrBarTone(null), null);
  });
});

describe('signed', function () {
  it('符号付きで小数1桁、丸め後に符号を判定して -0.0 を出さない', function () {
    assert.equal(signed(3.94), '+3.9');
    assert.equal(signed(-10.8), '-10.8');
    assert.equal(signed(0), '+0.0');
    assert.equal(signed(-0.04), '+0.0');
  });
});
