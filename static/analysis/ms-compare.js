// --- 同じコストの自分の機体を比べる ---
import { COST_LABEL, computeBasicStats, jsWinRate as winRate } from './stats.js';

export var ENOUGH = 20;     // これより少ない機体は「もう少し乗ってから」とする試合数。勝率を寄せる強さにも使う
var CLEAR_GAP = 5;          // 補正後の勝率差がこれ以上なら、1位の機体を勧める（%）

function round1(n) { return Math.round(n * 10) / 10; }

// 試合の少ない機体ほど、同じコスト全体の勝率へ寄せる（ENOUGH 試合分の平均的な結果を足した勝率）
export function adjustedRate(wins, matches, base) {
  return (wins + ENOUGH * base / 100) / (matches + ENOUGH) * 100;
}

function advise(rows) {
  var enough = rows.filter(function (r) { return r.matches >= ENOUGH; });
  // 少ない機体のうち、最もよく乗っているもの
  var few = rows.filter(function (r) { return r.matches < ENOUGH; }).sort(function (a, b) { return b.matches - a.matches; })[0];
  return {
    best: enough.length > 1 && enough[0].adjusted - enough[1].adjusted >= CLEAR_GAP ? enough[0].ms : null,
    close: enough.length > 1 && enough[0].adjusted - enough[1].adjusted < CLEAR_GAP,
    few: few ? { ms: few.ms, matches: few.matches, more: ENOUGH - few.matches } : null,
  };
}

// コストごとに2機以上乗ったものを返す [{cost, rows: [{ms, matches, win_rate, adjusted, recent, dmg_efficiency}], advice}]。
// rows は補正後の勝率の高い順。recent は直近 ENOUGH 戦の勝率で、それより前の試合が無ければ null
export function compareSameCost(matches) {
  var byCost = {};
  matches.forEach(function (m) {
    if (!m.ms || !COST_LABEL[m.ms_cost]) return;
    var g = byCost[m.ms_cost] || (byCost[m.ms_cost] = {});
    (g[m.ms] || (g[m.ms] = [])).push(m);
  });
  return Object.keys(byCost).map(Number).sort(function (a, b) { return b - a; }).map(function (cost) {
    var names = Object.keys(byCost[cost]);
    var base = winRate(names.reduce(function (all, ms) { return all.concat(byCost[cost][ms]); }, []));
    var rows = names.map(function (ms) {
      var data = byCost[cost][ms].slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
      var s = computeBasicStats(data);
      return {
        ms: ms, matches: s.matches, win_rate: s.win_rate, adjusted: round1(adjustedRate(s.wins, s.matches, base)),
        recent: data.length > ENOUGH ? round1(winRate(data.slice(-ENOUGH))) : null, dmg_efficiency: s.dmg_efficiency,
      };
    }).sort(function (a, b) { return b.adjusted - a.adjusted || b.matches - a.matches; });
    return { cost: cost, rows: rows, advice: advise(rows) };
  }).filter(function (g) { return g.rows.length > 1; });
}
