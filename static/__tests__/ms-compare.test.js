import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { adjustedRate, compareSameCost } from '../analysis/ms-compare.js';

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

describe('compareSameCost', function () {
  it('同じコストに2機以上あるものだけを、コストの高い順に返す', function () {
    var r = compareSameCost(ms('A', 2000, 3, 1).concat(ms('B', 2000, 3, 1), ms('C', 3000, 3, 1), ms('D', 1500, 1, 1), ms('E', 1500, 1, 0), ms('F', 0, 5, 1), ms('', 2000, 5, 1)));
    assert.deepEqual(r.map(function (g) { return [g.cost, names(g).sort()]; }), [[2000, ['A', 'B']], [1500, ['D', 'E']]]);
    assert.deepEqual(compareSameCost([]), []);
  });
  it('3戦全勝の機体を、60戦で勝率65%の機体より上に置かない', function () {
    var g = compareSameCost(ms('少ない', 3000, 3, 3).concat(ms('主力', 3000, 60, 39), ms('苦手', 3000, 40, 12)))[0];
    assert.deepEqual(names(g), ['主力', '少ない', '苦手']);
    assert.deepEqual(g.rows.map(function (r) { return r.win_rate; }), [65, 100, 30]);
    assert.deepEqual(g.advice, { best: '主力', close: false, few: { ms: '少ない', matches: 3, more: 17 } });
  });
  it('補正後の差が5%に届かなければ、1位を勧めず差が小さいとする', function () {
    var g = compareSameCost(ms('A', 3000, 40, 21).concat(ms('B', 3000, 40, 19)))[0];
    assert.deepEqual(g.advice, { best: null, close: true, few: null });
    g = compareSameCost(ms('A', 3000, 40, 22).concat(ms('B', 3000, 40, 18)))[0];
    assert.deepEqual([g.rows[0].adjusted, g.rows[1].adjusted, g.advice.best], [53.3, 46.7, 'A']);
  });
  it('20戦に届く機体が1機だけなら、勧めも差の比較もしない', function () {
    assert.deepEqual(compareSameCost(ms('A', 3000, 20, 10).concat(ms('B', 3000, 19, 10)))[0].advice, { best: null, close: false, few: { ms: 'B', matches: 19, more: 1 } });
  });
  it('直近20戦の勝率は、それより前の試合があるときだけ出す', function () {
    var g = compareSameCost(ms('A', 3000, 21, 6).concat(ms('B', 3000, 20, 5)))[0];
    var recent = {}; g.rows.forEach(function (r) { recent[r.ms] = r.recent; });
    assert.deepEqual(recent, { A: 25, B: null });
  });
});
