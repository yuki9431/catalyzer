// --- 同じコストの自分の機体を比べる ---
import { COST_FATAL_DEATHS, computeBasicStats, jsWinRate as winRate } from './stats.js';

export var ENOUGH = 20;     // これより少ない機体は「もう少し乗ってから」とする試合数。勝率を寄せる強さにも使う
var MIN_LISTED = 5;         // これより少ない機体は並べない
var CLEAR_GAP = 5;          // 1位の機体を勧めるのに要る補正後の勝率差（%）
var CLEAR_Z = 1.64;         // 同じく、実際の勝率の差が偶然のぶれ（標準誤差）の何倍要るか

function round1(n) { return Math.round(n * 10) / 10; }

// 試合の少ない機体ほど、同じコスト全体の勝率へ寄せる（ENOUGH 試合分の平均的な結果を足した勝率）
export function adjustedRate(wins, matches, base) {
  return (wins + ENOUGH * base / 100) / (matches + ENOUGH) * 100;
}

// a の勝率が b より高いと言えるか。固定の差だけで決めると、差の無い2機でも4割以上で片方を勧めてしまう
function clearlyBetter(a, b, base) {
  var p = base / 100, se = Math.sqrt(p * (1 - p) * (1 / a.matches + 1 / b.matches)) * 100;
  return round1(a.adjusted - b.adjusted) >= CLEAR_GAP && a.win_rate - b.win_rate >= CLEAR_Z * se;
}

function advise(rows, base) {
  var enough = rows.filter(function (r) { return r.matches >= ENOUGH; });
  var few = rows.filter(function (r) { return r.matches < ENOUGH; });
  // 並びの1位が少ない機体ならそれを、違えば最もよく乗っているものを挙げる
  var pick = rows[0].matches < ENOUGH ? rows[0] : few.sort(function (a, b) { return b.matches - a.matches; })[0];
  var top = enough[0], clear = enough.length > 1 && enough.slice(1).every(function (r) { return clearlyBetter(top, r, base); });
  return {
    best: clear ? top.ms : null,
    unclear: enough.length > 1 && !clear,
    few: pick ? { ms: pick.ms, matches: pick.matches, more: ENOUGH - pick.matches } : null,
  };
}

// どの機体を練習するかの一言。narrowed は期間・形式で絞っているか(通算の試合数が分からないので「あとN戦」と言わない)
export function adviceTips(g, narrowed) {
  var a = g.advice, tips = [];
  if (a.best) tips.push('コスト' + g.cost + 'で' + ENOUGH + '戦以上乗った機体の中では、**' + a.best + '**の勝率が最も高く出ています');
  if (a.unclear) tips.push('コスト' + g.cost + 'で' + ENOUGH + '戦以上乗った機体のうち、どれが一番かはまだはっきりしません');
  if (a.few) {
    tips.push(narrowed ? '**' + a.few.ms + '**は、この絞り込みでは' + a.few.matches + '戦と少ないので、期間や形式を広げて比べてください'
      : '**' + a.few.ms + '**は' + a.few.matches + '戦と少ないので、あと' + a.few.more + '戦ほど乗ってから判断するのがおすすめです');
  }
  return tips;
}

// コストごとに、MIN_LISTED 戦以上の機体が2機以上あるものを返す [{cost, rows: [{ms, matches, win_rate, adjusted, recent, dmg_efficiency}], advice}]。
// rows は補正後の勝率の高い順。recent は直近 ENOUGH 戦の勝率で、それより前の試合が無ければ null
export function compareSameCost(matches) {
  var byCost = {};
  matches.forEach(function (m) {
    if (!m.ms || !COST_FATAL_DEATHS[m.ms_cost]) return;
    var g = byCost[m.ms_cost] || (byCost[m.ms_cost] = {});
    (g[m.ms] || (g[m.ms] = [])).push(m);
  });
  return Object.keys(byCost).map(Number).sort(function (a, b) { return b - a; }).map(function (cost) {
    var names = Object.keys(byCost[cost]).filter(function (ms) { return byCost[cost][ms].length >= MIN_LISTED; });
    if (names.length < 2) return null;
    var base = winRate(names.reduce(function (all, ms) { return all.concat(byCost[cost][ms]); }, []));
    var rows = names.map(function (ms) {
      var data = byCost[cost][ms].slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
      var s = computeBasicStats(data);
      return {
        ms: ms, matches: s.matches, win_rate: s.win_rate, adjusted: round1(adjustedRate(s.wins, s.matches, base)),
        recent: data.length > ENOUGH ? round1(winRate(data.slice(-ENOUGH))) : null, dmg_efficiency: s.dmg_efficiency,
      };
    }).sort(function (a, b) { return b.adjusted - a.adjusted || b.matches - a.matches; });
    return { cost: cost, rows: rows, advice: advise(rows, base) };
  }).filter(Boolean);
}
