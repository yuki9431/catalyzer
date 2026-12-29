import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { adjustedRate, adviceTips, compareSameCost } from '../analysis/ms-compare.js';

// n 試合のうち最初の wins 試合が勝ち。日付は古い順
function ms(name, cost, n, wins) {
  return Array.from({ length: n }, function (_, i) {
    return { ms: name, ms_cost: cost, win: i < wins, date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10) + ' 20:00', dmg_given: 1000, dmg_taken: 500, kills: 1, deaths: 1, ex_dmg: 100, actions: [], partner_actions: [] };
  });
}
function names(g) { return g.rows.map(function (r) { return r.ms; }); }

describe('adjustedRate', function () {
  it('試合が少ないほど基準の勝率へ寄せる', function () {
    assert.equal(adjustedRate(0, 0, 40), 40);
    assert.equal(adjustedRate(20, 20, 50), 75);
    assert.ok(adjustedRate(200, 200, 50) > 95);
  });
});

function advice(matches) { return compareSameCost(matches)[0].advice; }

describe('compareSameCost', function () {
  it('5戦以上の機体が2機以上あるコストだけを、高い順に返す', function () {
    var r = compareSameCost(ms('A', 2000, 5, 1).concat(ms('B', 2000, 5, 1), ms('C', 3000, 5, 1), ms('D', 1500, 5, 1), ms('E', 1500, 4, 0), ms('F', 0, 5, 1), ms('G', 0, 5, 1), ms('', 2000, 5, 1), ms('H', 2500, 6, 3), ms('I', 2500, 6, 3)));
    assert.deepEqual(r.map(function (g) { return [g.cost, names(g).sort()]; }), [[2500, ['H', 'I']], [2000, ['A', 'B']]]);
    assert.deepEqual(compareSameCost([]), []);
  });
  it('5戦全勝の機体を、60戦で勝率75%の機体より上に置かない', function () {
    var g = compareSameCost(ms('少ない', 3000, 5, 5).concat(ms('主力', 3000, 60, 45), ms('苦手', 3000, 40, 12)))[0];
    assert.deepEqual(names(g), ['主力', '少ない', '苦手']);
    assert.deepEqual(g.rows.map(function (r) { return r.win_rate; }), [75, 100, 30]);
    assert.deepEqual(g.advice, { best: '主力', unclear: false, few: { ms: '少ない', matches: 5, more: 15 } });
  });
  it('補正後の勝率が同じなら、試合の多い機体を上に置く', function () {
    assert.deepEqual(names(compareSameCost(ms('A', 3000, 10, 5).concat(ms('B', 3000, 30, 15)))[0]), ['B', 'A']);
  });
  it('差が偶然のぶれに収まるなら、1位を勧めない', function () {
    // 100戦どうしの標準誤差は約7.1%。1.64倍の約11.6%が境目
    assert.equal(advice(ms('A', 3000, 100, 56).concat(ms('B', 3000, 100, 45))).best, null);
    assert.equal(advice(ms('A', 3000, 100, 56).concat(ms('B', 3000, 100, 44))).best, 'A');
    assert.equal(advice(ms('A', 3000, 100, 56).concat(ms('B', 3000, 100, 45))).unclear, true);
  });
  it('ぶれを超えていても、補正後の差が5%未満なら勧めない。ちょうど5%は勧める', function () {
    assert.equal(advice(ms('A', 3000, 2000, 1060).concat(ms('B', 3000, 2000, 980))).best, null);
    var g = compareSameCost(ms('A', 3000, 1980, 1040).concat(ms('B', 3000, 1980, 940)))[0];
    assert.deepEqual([g.rows[0].adjusted, g.rows[1].adjusted, g.advice.best], [52.5, 47.5, 'A']);
    g = compareSameCost(ms('A', 3000, 1980, 1269).concat(ms('B', 3000, 1980, 1170)))[0];
    assert.deepEqual([g.rows[0].adjusted, g.rows[1].adjusted, g.advice.best], [64.1, 59.1, 'A']);
  });
  it('2位だけでなく、20戦以上の全機と比べる', function () {
    var a = advice(ms('A', 3000, 200, 120).concat(ms('B', 3000, 200, 100), ms('C', 3000, 20, 9)));
    assert.deepEqual([a.best, a.unclear], [null, true]);
  });
  it('20戦に届く機体が1機だけなら、勧めも差の比較もしない', function () {
    assert.deepEqual(advice(ms('A', 3000, 20, 10).concat(ms('B', 3000, 19, 9))), { best: null, unclear: false, few: { ms: 'B', matches: 19, more: 1 } });
  });
  it('少ない機体は、並びの1位ならそれを、違えば最も多く乗ったものを挙げる', function () {
    assert.equal(advice(ms('A', 3000, 8, 8).concat(ms('B', 3000, 15, 6), ms('C', 3000, 40, 16))).few.ms, 'A');
    assert.equal(advice(ms('A', 3000, 8, 2).concat(ms('B', 3000, 15, 4), ms('C', 3000, 40, 30))).few.ms, 'B');
  });
  it('直近20戦の勝率は、試合の並びによらず新しい20戦で、それより前の試合があるときだけ出す', function () {
    var g = compareSameCost(ms('A', 3000, 21, 6).reverse().concat(ms('B', 3000, 20, 5)))[0];
    var recent = {}; g.rows.forEach(function (r) { recent[r.ms] = [r.recent, r.dmg_efficiency]; });
    assert.deepEqual(recent, { A: [25, 2], B: [null, 2] });
  });
});

describe('adviceTips', function () {
  var FEW = { ms: 'B', matches: 13, more: 7 };
  it('勧める機体・判断の保留・試合の少ない機体を文にする', function () {
    assert.deepEqual(adviceTips({ cost: 3000, advice: { best: 'A', unclear: false, few: FEW } }, false), ['コスト3000で20戦以上乗った機体の中では、**A**の勝率が最も高く出ています', '**B**は13戦と少ないので、あと7戦ほど乗ってから判断するのがおすすめです']);
    assert.deepEqual(adviceTips({ cost: 2000, advice: { best: null, unclear: true, few: null } }, false), ['コスト2000で20戦以上乗った機体の勝率に、まだはっきりした差は出ていません']);
  });
  it('絞り込んでいるときは、残りの試合数を言わない', function () {
    assert.deepEqual(adviceTips({ cost: 3000, advice: { best: null, unclear: false, few: FEW } }, true), ['**B**は、この絞り込みでは13戦と少ないので、期間や形式を広げて比べてください']);
  });
});
