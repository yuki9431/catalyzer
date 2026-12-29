// --- やめどきの目安: 過去の戦績から崩れ始める所を出し、今日の状況と比べる ---
import { fatigueContext, jsWinRate as winRate } from './stats.js';
import { currentPlayDay, nowJst, playDay } from '../lib/play-day.js';

var MIN_SIDE = 20;   // 境目の前後それぞれの最低試合数
var MIN_GAP = 8;     // 崩れたとみなす勝率差（%）

function round1(n) { return Math.round(n * 10) / 10; }

// cuts は緩い順。最初に条件を満たした所を「崩れ始める所」とする
var AXES = [
  { key: 'losses', cuts: [2, 3, 4, 5] },
  { key: 'nth', cuts: [6, 11, 16, 21, 31] },
  { key: 'minutes', cuts: [60, 120, 180, 240] },
];

// 軸ごとの崩れ始める所 {key, from, matches, win_rate, other_win_rate}。見つからない軸は含めない
export function findSlumps(matches) {
  var ctx = fatigueContext(matches);
  var out = [];
  AXES.forEach(function (axis) {
    axis.cuts.some(function (from) {
      var after = matches.filter(function (m) { return ctx.get(m)[axis.key] >= from; });
      var before = matches.filter(function (m) { return ctx.get(m)[axis.key] < from; });
      if (after.length < MIN_SIDE || before.length < MIN_SIDE) return false;
      if (round1(winRate(before) - winRate(after)) < MIN_GAP) return false;
      out.push({ key: axis.key, from: from, matches: after.length, win_rate: Math.round(winRate(after)), other_win_rate: Math.round(winRate(before)) });
      return true;
    });
  });
  return out;
}

// 次の1戦が崩れ始める所に当てはまるなら、当てはまったものを勝率差の大きい順に返す。今日の試合が無ければ空
export function stopAdvice(matches, now) {
  var today = currentPlayDay(now);
  var played = (matches || []).filter(function (m) { return playDay(m.date) === today; });
  if (!played.length) return [];
  // 今日の試合を境目の計算に入れると、今日の負けで目安が動く
  var past = matches.filter(function (m) { return playDay(m.date) < today; });
  var next = { date: nowJst(now), win: false };
  var state = fatigueContext(played.concat([next])).get(next);
  return findSlumps(past).filter(function (s) { return state[s.key] >= s.from; })
    .map(function (s) { return Object.assign({ now: state[s.key] }, s); })
    .sort(function (a, b) { return (b.other_win_rate - b.win_rate) - (a.other_win_rate - a.win_rate); });
}
