import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nationalAtPlay } from '../analysis/national.js';

var HISTORY = { weeks: ['2026-10-05', '2026-10-12', '2026-11-02'], win_rate: { 'A': [40, 50, 60], 'B': [null, 55, null] } };
function rate(ms, dates, current) {
  var r = nationalAtPlay(dates.map(function (d) { return { ms: ms, date: d + ' 20:00' }; }), HISTORY, current || {})[ms];
  return r && r.win_rate;
}

describe('nationalAtPlay', function () {
  it('試合のあった週の値を、試合数で平均する', function () {
    assert.equal(rate('A', ['2026-10-05']), 40);
    assert.equal(rate('A', ['2026-10-11']), 40); // 週の最後の日曜
    assert.equal(rate('A', ['2026-10-12']), 50);
    assert.equal(rate('A', ['2026-10-06', '2026-10-13', '2026-10-13']), 46.7);
  });
  it('記録の無い時期は、値のある最も近い週を使う', function () {
    assert.equal(rate('A', ['2026-01-01']), 40);
    assert.equal(rate('A', ['2026-10-20']), 50);
    assert.equal(rate('A', ['2026-10-31']), 60);
    assert.equal(rate('A', ['2027-01-01']), 60);
    assert.equal(rate('B', ['2026-10-05']), 55);
  });
  it('履歴に無い機体と、履歴が取れないときは最新値のまま', function () {
    var current = { 'C': { win_rate: 48, usage_rate: 1 }, 'A': { win_rate: 45, usage_rate: 2 } };
    assert.equal(rate('C', ['2026-10-05'], current), 48);
    [null, {}, { weeks: null, win_rate: {} }].forEach(function (h) {
      assert.deepEqual(nationalAtPlay([{ ms: 'A', date: '2026-10-05 20:00' }], h, current), current);
    });
    assert.deepEqual(nationalAtPlay([{ ms: 'A', date: '2026-10-05 20:00' }], HISTORY, current).A, { win_rate: 40, usage_rate: 2 });
    assert.equal(current.A.win_rate, 45);
  });
});
