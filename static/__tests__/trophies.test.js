import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { TROPHY_KEY, countByRank, loadTrophies, mergeTrophies, rankOf, saveTrophies, trophyFrom, unsavedTrophies } from '../lib/trophies.js';

function trophy(over) { return Object.assign({ title: '与ダメ1200以上を取る', goal_key: 'dmg_given', ms: '', since: '2026-10-01 20:00', completed: '2026-10-02 21:00', achieved: 8 }, over); }
function result(n, achieved) {
  return { achieved: achieved, marks: Array.from({ length: n }, function (_, i) { return { date: '2026-10-02 20:' + String(i).padStart(2, '0'), ok: i < achieved }; }) };
}
var FOCUS = { goal: { key: 'dmg_given', line: 1200 }, title: '与ダメ1200以上を取る', since: '2026-10-01 20:00' };

describe('トロフィーの段階', function () {
  it('10戦中6・8・10戦の達成で上がる', function () {
    assert.deepEqual([5, 6, 7, 8, 9, 10].map(function (n) { var r = rankOf(n); return r && r.key; }), [null, 'bronze', 'bronze', 'silver', 'silver', 'gold']);
  });
  it('10戦そろって6戦以上達成したときだけ作る', function () {
    assert.equal(trophyFrom(FOCUS, '', result(9, 9)), null);
    assert.equal(trophyFrom(FOCUS, '', result(10, 5)), null);
    assert.deepEqual(trophyFrom(FOCUS, 'ザク', result(10, 6)), trophy({ ms: 'ザク', completed: '2026-10-02 20:09', achieved: 6 }));
    assert.equal(trophyFrom(FOCUS, null, result(10, 10)).ms, '');
  });
});

describe('トロフィーの一覧', function () {
  it('同じ挑戦は1つにまとめ、新しい順に並べ、壊れた値は捨てる', function () {
    var old = trophy({ since: '2026-09-01 20:00', completed: '2026-09-02 21:00' });
    var list = mergeTrophies([old, null, { title: 'x' }, trophy({ since: 'z', achieved: 3 })], [trophy(), trophy({ achieved: 6 })]);
    assert.deepEqual(list, [trophy(), old]);
  });
  it('サーバーに無い分だけを送り直す', function () {
    var other = trophy({ ms: 'ザク' });
    assert.deepEqual(unsavedTrophies([trophy(), other], [trophy()]), [other]);
  });
  it('段階ごとの数を上の段階から返す', function () {
    assert.deepEqual(countByRank([trophy(), trophy({ achieved: 10 }), trophy({ achieved: 9 })]).map(function (c) { return [c.rank.key, c.count]; }), [['gold', 1], ['silver', 2], ['bronze', 0]]);
  });
});

describe('端末への保存', function () {
  afterEach(function () { delete globalThis.localStorage; });
  it('同じ利用者の分だけを読み、壊れていれば空にする', function () {
    var store = {};
    globalThis.localStorage = { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = v; } };
    saveTrophies('a', [trophy()]);
    assert.deepEqual([loadTrophies('a'), loadTrophies('b')], [[trophy()], []]);
    store[TROPHY_KEY] = '{';
    assert.deepEqual(loadTrophies('a'), []);
  });
});
