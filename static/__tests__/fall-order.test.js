import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FallOrderContent, ConsecutiveFallContent, DmgContributionSubSection } from '../components/charts.js';
import { ratioAxis } from '../components/chart-canvas.js';

function stat(count, v) { return { count: count, rate: 0, win_rate: v, avg_dmg_given: v, avg_dmg_taken: v, dmg_efficiency: v }; }

// vnode ツリーから rows を持つ Table を探す
function findRows(v) {
  if (!v || typeof v !== 'object') return null;
  if (Array.isArray(v)) return v.reduce(function (a, c) { return a || findRows(c); }, null);
  if (v.props && Array.isArray(v.props.rows)) return v.props.rows;
  var kids = v.props && v.props.children;
  if (kids == null) return null;
  return [].concat(kids).reduce(function (a, c) { return a || findRows(c); }, null);
}

describe('FallOrderContent', function () {
  it('0戦の行は勝率・与ダメ・被ダメ・与被ダメ比が "-"（色付けしない）', function () {
    var rows = findRows(FallOrderContent({ fallOrder: { total: 10, tips: [], no_fall: stat(4, 70), first_fall: stat(6, 40), second_fall: stat(0, 0), same_time: stat(0, 0) } }));
    var second = rows.find(function (r) { return r[0] === '後落ち'; });
    assert.deepEqual(second.slice(1), ['0戦', '-', '-', '-', '-']);
    var first = rows.find(function (r) { return r[0] === '先落ち'; });
    assert.equal(first[2].sortValue, 40);
    assert.ok(!rows.some(function (r) { return r[0] === '同時落ち'; }));
  });
});

describe('ConsecutiveFallContent', function () {
  it('0戦の群は勝率・与被ダメ比が "-"（色付けしない）', function () {
    var rows = findRows(ConsecutiveFallContent({ consecutiveFall: { total: 10, mid_fall: stat(0, 0), finish_fall: stat(3, 0), no_fall: stat(7, 60) } }));
    var mid = rows.find(function (r) { return r[0] === '順落ち（試合継続）'; });
    assert.deepEqual(mid.slice(1), ['0 / 10試合', '-', '-']);
    var none = rows.find(function (r) { return r[0] === '順落ちなし'; });
    assert.equal(none[2].sortValue, 60);
  });
});

describe('ダメージ貢献率', function () {
  it('表は全体を1とした小数で、差分も表の値どうしの引き算と合う（% を付けない）', function () {
    var cost = function (all, win, lose) { return { matches: 10, avg_contribution: all, avg_win_contribution: win, avg_lose_contribution: lose }; };
    var rows = findRows(DmgContributionSubSection({ dmg: { by_cost: [cost(48.5, 52.4, 45.6), cost(50, 44, 47), cost(50, null, 47)] } }));
    assert.deepEqual(rows, [[10, '0.49', '0.52', '0.46', '+0.06'], [10, '0.50', '0.44', '0.47', '-0.03'], [10, '0.50', '-', '0.47', '-']]);
  });
  it('グラフの軸は 0〜1 の小数', function () {
    var axis = ratioAxis(function () { return ''; });
    assert.deepEqual([axis.min, axis.max, axis.ticks.callback(0.5)], [0, 1, '0.5']);
  });
});
