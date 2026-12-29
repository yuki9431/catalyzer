import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findSlumps, stopAdvice } from '../analysis/stop.js';
import { nowJst } from '../lib/play-day.js';

// 1日分。results の1文字が1試合(W/L)、5分おき
function day(d, results, hour) {
  return results.split('').map(function (r, i) {
    var min = (hour || 12) * 60 + i * 5;
    return { date: d + ' ' + String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0'), win: r === 'W' };
  });
}
function days(n, results) {
  var out = [];
  for (var i = 1; i <= n; i++) out = out.concat(day('2026-09-' + String(i).padStart(2, '0'), results));
  return out;
}
// 1日おきに勝ち負けを入れ替え、何戦目でも勝率50%になるようにした試合
function flat(n) { return days(n, 'WLWLWLWL').map(function (m) { return Object.assign({}, m, { win: Number(m.date.slice(8, 10)) % 2 ? m.win : !m.win }); }); }
var AT = function (t) { return new Date('2026-10-08T' + t + ':00+09:00'); };

describe('findSlumps', function () {
  it('勝率が落ちる最初の所を軸ごとに返す', function () {
    // 2連敗した後は必ず負ける
    assert.deepEqual(findSlumps(days(12, 'WWLWLLLL')), [
      { key: 'losses', from: 2, matches: 24, win_rate: 0, other_win_rate: 50 },
      { key: 'nth', from: 6, matches: 36, win_rate: 0, other_win_rate: 60 },
    ]);
  });
  it('差が小さい・試合が少ないなら出さない', function () {
    assert.deepEqual(findSlumps(flat(12)), []);
    assert.deepEqual(findSlumps(days(5, 'WWLWLLLL')), []);
    assert.deepEqual(findSlumps([]), []);
  });
});

describe('stopAdvice', function () {
  var past = days(12, 'WWLWLLLL');
  function keys(today, at) { return stopAdvice(past.concat(day('2026-10-08', today)), AT(at)).map(function (s) { return [s.key, s.now]; }); }
  it('次の1戦が崩れ始める所に当てはまるときだけ返す', function () {
    assert.deepEqual(keys('WLL', '12:20'), [['losses', 2]]);
    assert.deepEqual(keys('LLW', '12:20'), []);
    assert.deepEqual(keys('WWLWLLL', '12:40'), [['nth', 8], ['losses', 3]]);
  });
  it('今日の試合が無ければ出さない。朝5時までは前日の続き', function () {
    assert.deepEqual(stopAdvice(past, AT('12:00')), []);
    assert.deepEqual(stopAdvice([], AT('12:00')), []);
    var night = past.concat(day('2026-10-07', 'WLL', 23));
    assert.equal(stopAdvice(night, AT('04:59')).length, 1);
    assert.equal(stopAdvice(night, AT('05:00')).length, 0);
  });
  it('今日の負けで目安は動かない', function () {
    assert.deepEqual(stopAdvice(flat(12).concat(day('2026-10-08', 'L'.repeat(40))), AT('15:20')), []);
  });
  it('時間は今から見て数え、1時間より空いたら0に戻る', function () {
    // 1時間を過ぎると負ける日を重ねる(13試合目=60分から)
    var ms = days(12, 'WLWLWLWLWLWL' + 'LLLLLLLL').concat(day('2026-10-08', 'WLWLWLWLWLWW'));
    var has = function (t) { return stopAdvice(ms, AT(t)).some(function (s) { return s.key === 'minutes'; }); };
    assert.deepEqual([has('12:59'), has('13:00'), has('13:55'), has('13:56')], [false, true, true, false]);
  });
});

describe('nowJst', function () {
  it('端末の時刻を試合日時と同じ形の JST にする', function () { assert.equal(nowJst(new Date('2026-10-08T16:05:00Z')), '2026-10-09 01:05'); });
});
