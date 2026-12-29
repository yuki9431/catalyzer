// --- やめどきの目安: 過去の戦績から崩れ始める所を出し、今日の状況と比べる ---
import { SESSION_GAP_MIN, fatigueContext, jsWinRate as winRate } from './stats.js';
import { currentPlayDay, matchMinutes, nowJst, playDay } from '../lib/play-day.js';

var MIN_SIDE = 20;   // 境目の前後それぞれの最低試合数
var MIN_GAP = 8;     // 崩れたとみなす勝率差（%）
var MIN_Z = 2.5;     // 勝率差が誤差の何倍以上なら偶然でないとみなすか（何か所も順に試すので、1か所だけ見るときの基準より厳しくする）

function round1(n) { return Math.round(n * 10) / 10; }

// 2つの勝率の差が、差の標準誤差の何倍か
function zScore(before, after) {
  var p1 = winRate(before) / 100, p2 = winRate(after) / 100, n1 = before.length, n2 = after.length;
  var p = (p1 * n1 + p2 * n2) / (n1 + n2);
  var se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  return se > 0 ? (p1 - p2) / se : 0;
}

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
      if (round1(winRate(before) - winRate(after)) < MIN_GAP || zScore(before, after) < MIN_Z) return false;
      out.push({ key: axis.key, from: from, matches: after.length, win_rate: Math.round(winRate(after)), other_win_rate: Math.round(winRate(before)) });
      return true;
    });
  });
  return out;
}

// 次の1戦が崩れ始める所に当てはまるなら、当てはまったものを勝率差の大きい順に返す。今日の試合が無いか、最後の試合から時間が空いた(もう切り上げている)なら空
export function stopAdvice(matches, now) {
  var today = currentPlayDay(now);
  var played = (matches || []).filter(function (m) { return playDay(m.date) === today; });
  if (!played.length) return [];
  var last = played.reduce(function (a, m) { return m.date > a ? m.date : a; }, '');
  if (matchMinutes(nowJst(now)) - matchMinutes(last) > SESSION_GAP_MIN) return [];
  // 今日の試合を境目の計算に入れると、今日の負けで目安が動く
  var past = matches.filter(function (m) { return playDay(m.date) < today; });
  var next = { date: nowJst(now), win: false };
  var state = fatigueContext(played.concat([next])).get(next);
  return findSlumps(past).filter(function (s) { return state[s.key] >= s.from; })
    .map(function (s) { return Object.assign({ now: state[s.key], last: last }, s); })
    .sort(function (a, b) { return (b.other_win_rate - b.win_rate) - (a.other_win_rate - a.win_rate); });
}
