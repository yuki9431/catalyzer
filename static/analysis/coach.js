// --- 勝率アップミッション: 負け筋の状態とそれ以外の勝率差から、取り組むと勝率が上がりそうな行動を示す ---
import { groupByEnemy, isPeerMatch, jsWinRate as winRate, jsAvg as avg, jsGetDeathEvents } from './stats.js';
import { hasTimeline, goalPattern, testPattern } from './patterns.js';
import { nowJst, playDay } from '../lib/play-day.js';
import { TROPHY_MATCHES, trophyFrom } from '../lib/trophies.js';

var MIN_MATCHES = 10;     // これ未満は診断しない
var MIN_SIDE = 4;         // 二分した各側の最低試合数
var MIN_GAP = 8;          // 採用する最低勝率差（%）
var SAME_GAP = 5, SAME_SIDE = 10; // 「差が出ない」と言う基準。差があると言う基準(MIN_GAP・MIN_SIDE)より厳しくする
var MIN_ENEMY = 5;        // 苦手機体として扱う最低対戦数
var RECENT_N = 20;        // 直近比較の試合数（上限）
var TILT_STREAK = 3;      // この回数連敗した直後の試合を「連敗直後」とみなす

// 与ダメ・被ダメ・EXダメは勝敗の結果側でもあり勝率差が大きく出るため、影響度を割り引く
var OUTCOME_WEIGHT = 0.5;
// 影響度（全体勝率の見込み上昇 %）のラベル分け閾値
var IMPACT_HIGH = 10;
var IMPACT_MID = 5;

function median(arr) {
  if (!arr.length) return 0;
  var s = arr.slice().sort(function (a, b) { return a - b; });
  var mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function roundTo(n, step) { return Math.round(n / step) * step; }
function round1(n) { return Math.round(n * 10) / 10; }
function sortByDate(ms) {
  return ms.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
}

// 試合が展開 cond に当てはまる（true）／当てはまらない（false）かで二分する述語
function isBad(key, line) { var cond = { key: key, line: line }; return function (m) { return testPattern(cond, m) === true; }; }
function isGood(key, line) { var cond = { key: key, line: line }; return function (m) { return testPattern(cond, m) === false; }; }
function notNull(key) { var cond = { key: key }; return function (m) { return testPattern(cond, m) !== null; }; }

// bad/good の二分から候補を作る。total は「{total}戦中{n}戦」の分母、gain_wins は bad 側が good 並みに勝てた場合の増加勝利数
function candidate(key, bad, good, total, build, weight) {
  if (bad.length < MIN_SIDE || good.length < MIN_SIDE) return null;
  var badWr = winRate(bad), goodWr = winRate(good);
  var gap = goodWr - badWr;
  if (round1(gap) < MIN_GAP) return null;
  var c = build({ badWr: Math.round(badWr), goodWr: Math.round(goodWr), count: total + '戦中' + bad.length + '戦' });
  c.key = key;
  c.unachieved = bad.length;
  c.total = total;
  c.bad_win_rate = Math.round(badWr);
  c.good_win_rate = Math.round(goodWr);
  if (!c.goal) c.goal = { key: key };
  Object.assign(c, missionText(c.goal));
  c.gain_wins = bad.length * gap / 100 * (weight || 1);
  return c;
}

// ミッションの名前と達成条件。goal から決まるので、診断とトロフィーの棚で同じものを使う
function missionText(goal) {
  var line = goal.line;
  switch (goal.key) {
    case 'fall_order': return goal.avoid === 'first'
      ? { title: '自分が後落ちする', condition: '相方より先に撃墜されない（撃墜されなかった試合も達成）' }
      : { title: '自分が先落ちする', condition: '相方より先に撃墜される（自分が撃墜されなかった試合は対象外）' };
    case 'burst': return { title: '1機目で覚醒する', condition: '1回目の被撃墜より前に覚醒（撃墜されなかった試合も達成）' };
    case 'consecutive_fall': return { title: '順落ちしない', condition: '自分と相方が15秒以内に続けて撃墜されない（どちらも撃墜されなかった試合は対象外）' };
    case 'burst_death': return { title: '覚醒中に撃墜されない', condition: '覚醒中に撃墜されない（覚醒しなかった試合は対象外）' };
    case 'ov_solo': return { title: 'オーバーリミットは覚醒と重ねて使う', condition: 'オーバーリミットを覚醒中に発動する（オーバーリミットを使わなかった試合は対象外）' };
    case 'last_cost_burst': return { title: '最後のコストで覚醒を使えるようにする', condition: '最後のコスト（次にどちらが落ちても負け）の間に覚醒を使える状態がある（溜まってすぐ落ちたものは除く。入らなかった試合は対象外）' };
    case 'burst_count': return { title: '覚醒を' + line + '回以上使う', condition: '覚醒' + line + '回以上' };
    case 'ex_dmg': return { title: 'EXダメ' + line + '以上を取る', condition: 'EXダメ' + line + '以上（覚醒しなかった試合は対象外）' };
    case 'dmg_taken': return { title: '被ダメを' + line + '以下に抑える', condition: '被ダメ' + line + '以下' };
    case 'dmg_given': return { title: '与ダメ' + line + '以上を取る', condition: '与ダメ' + line + '以上' };
    default: return {};
  }
}

function hasBurst(m) { return m.bursts > 0; }

// 目標の数値：勝ち試合の中央値。勝ち試合が足りないか、目標にならない値なら null
var LINE_OF = {
  burst_count: { of: hasTimeline, value: function (m) { return m.bursts; }, step: 1, min: 1 },
  ex_dmg: { of: hasBurst, value: function (m) { return m.ex_dmg; }, step: 50, min: 1 },
  dmg_taken: { value: function (m) { return m.dmg_taken; }, step: 50, min: 0 },
  dmg_given: { value: function (m) { return m.dmg_given; }, step: 50, min: 0 },
};
function goalLine(key, ms) {
  var d = LINE_OF[key];
  var wins = ms.filter(function (m) { return m.win && (!d.of || d.of(m)); });
  if (wins.length < MIN_SIDE) return null;
  var line = roundTo(median(wins.map(d.value)), d.step);
  return line < d.min ? null : line;
}

function worseFall(first, second) { return winRate(first) < winRate(second) ? 'first' : 'second'; }

// トロフィーの棚から挑戦するときのミッション {goal, title, condition}。勝率差が無くても作る。目標の数値を決められないか、今は出していない種類なら null
export function missionFor(key, matches) {
  var goal = { key: key };
  if (key === 'fall_order') {
    var first = matches.filter(isBad('fall_first')), second = matches.filter(isBad('fall_second'));
    goal.avoid = first.length && second.length ? worseFall(first, second) : 'first';
  } else if (LINE_OF[key]) {
    goal.line = goalLine(key, matches);
    if (goal.line === null) return null;
  }
  var text = missionText(goal);
  return text.title ? Object.assign({ goal: goal }, text) : null;
}

// 相方より先に撃墜されたか／後に撃墜されたか：勝率の低い方を避ける
function fallOrderCandidate(ms) {
  var first = ms.filter(isBad('fall_first')), second = ms.filter(isBad('fall_second'));
  var total = first.length + second.length;
  if (!total) return null;
  var firstWorse = worseFall(first, second) === 'first';
  var bad = firstWorse ? first : second, good = firstWorse ? second : first;
  return candidate('fall_order', bad, good, total, function (s) {
    return firstWorse ? {
      detail: '相方より先に撃墜された試合は' + s.count + '（勝率' + s.badWr + '%）。相方より後の試合は勝率' + s.goodWr + '%',
      goal: { key: 'fall_order', avoid: 'first' },
    } : {
      detail: '相方より後に撃墜された試合は' + s.count + '（勝率' + s.badWr + '%）。相方より先の試合は勝率' + s.goodWr + '%',
      goal: { key: 'fall_order', avoid: 'second' },
    };
  });
}

// 覚醒を1回目の被撃墜より前に使えているか
function burstCandidate(ms) {
  var valid = ms.filter(function (m) { return jsGetDeathEvents(m.actions).length > 0; });
  return candidate('burst', valid.filter(isBad('burst')), valid.filter(isGood('burst')), valid.length, function (s) {
    return {
      detail: '覚醒を使う前に撃墜された試合は' + s.count + '（勝率' + s.badWr + '%）。撃墜される前に覚醒を使えた試合は勝率' + s.goodWr + '%',
    };
  });
}

// 順落ち：自分と相方が続けて撃墜された試合
function consecutiveFallCandidate(ms) {
  var valid = ms.filter(notNull('consecutive_fall'));
  return candidate('consecutive_fall', valid.filter(isBad('consecutive_fall')), valid.filter(isGood('consecutive_fall')), valid.length, function (s) {
    return {
      detail: '順落ちした試合は' + s.count + '（勝率' + s.badWr + '%）。順落ちしなかった試合は勝率' + s.goodWr + '%',
    };
  });
}

// 覚醒中に撃墜された試合
function burstDeathCandidate(ms) {
  var valid = ms.filter(notNull('burst_death'));
  return candidate('burst_death', valid.filter(isBad('burst_death')), valid.filter(isGood('burst_death')), valid.length, function (s) {
    return {
      detail: '覚醒中に撃墜された試合は' + s.count + '（勝率' + s.badWr + '%）。覚醒中に撃墜されなかった試合は勝率' + s.goodWr + '%',
    };
  });
}

// オーバーリミットを覚醒と重ねずに使った試合
function ovSoloCandidate(ms) {
  var valid = ms.filter(notNull('ov_solo'));
  return candidate('ov_solo', valid.filter(isBad('ov_solo')), valid.filter(isGood('ov_solo')), valid.length, function (s) {
    return {
      detail: '覚醒と重ねずにオーバーリミットを使った試合は' + s.count + '（勝率' + s.badWr + '%）。重ねた試合は勝率' + s.goodWr + '%',
    };
  });
}

// 最後のコスト（次にどちらが落ちても負け）の間に覚醒が無かった試合
function lastCostBurstCandidate(ms) {
  var valid = ms.filter(notNull('last_cost_burst'));
  return candidate('last_cost_burst', valid.filter(isBad('last_cost_burst')), valid.filter(isGood('last_cost_burst')), valid.length, function (s) {
    return {
      detail: '最後のコストの間に覚醒が無かった試合は' + s.count + '（勝率' + s.badWr + '%）。覚醒があった試合は勝率' + s.goodWr + '%',
    };
  });
}

// 覚醒回数：勝ち試合の中央値を目標回数にする
function burstCountCandidate(ms) {
  var valid = ms.filter(hasTimeline);
  var line = goalLine('burst_count', ms);
  if (line === null) return null;
  return candidate('burst_count', valid.filter(isBad('burst_count', line)),
    valid.filter(isGood('burst_count', line)), valid.length, function (s) {
      return {
        detail: '覚醒' + line + '回未満の試合は' + s.count + '（勝率' + s.badWr + '%）。' + line + '回以上の試合は勝率' + s.goodWr + '%',
        goal: { key: 'burst_count', line: line },
      };
    });
}

// EXダメ（覚醒中の与ダメ）：覚醒した試合のうち勝ち試合の中央値を目標ラインにする
function exDmgCandidate(ms) {
  var valid = ms.filter(hasBurst);
  var line = goalLine('ex_dmg', ms);
  if (line === null) return null;
  return candidate('ex_dmg', valid.filter(isBad('ex_dmg', line)),
    valid.filter(isGood('ex_dmg', line)), valid.length, function (s) {
      return {
        detail: '覚醒した試合のうちEXダメ' + line + '未満は' + s.count + '（勝率' + s.badWr + '%）。' + line + '以上の試合は勝率' + s.goodWr + '%',
        goal: { key: 'ex_dmg', line: line },
      };
    }, OUTCOME_WEIGHT);
}

// 被ダメ：勝ち試合の中央値を目標ラインにする
function dmgTakenCandidate(ms) {
  var line = goalLine('dmg_taken', ms);
  if (line === null) return null;
  return candidate('dmg_taken', ms.filter(isBad('dmg_taken', line)),
    ms.filter(isGood('dmg_taken', line)), ms.length, function (s) {
      return {
        detail: '被ダメ' + line + '超の試合は' + s.count + '（勝率' + s.badWr + '%）。' + line + '以下の試合は勝率' + s.goodWr + '%',
        goal: { key: 'dmg_taken', line: line },
      };
    }, OUTCOME_WEIGHT);
}

// 与ダメ：勝ち試合の中央値を目標ラインにする
function dmgGivenCandidate(ms) {
  var line = goalLine('dmg_given', ms);
  if (line === null) return null;
  return candidate('dmg_given', ms.filter(isBad('dmg_given', line)),
    ms.filter(isGood('dmg_given', line)), ms.length, function (s) {
      return {
        detail: '与ダメ' + line + '未満の試合は' + s.count + '（勝率' + s.badWr + '%）。' + line + '以上の試合は勝率' + s.goodWr + '%',
        goal: { key: 'dmg_given', line: line },
      };
    }, OUTCOME_WEIGHT);
}

// 苦手機体（最も勝率を落としている相手1機）。対戦相手に依存しミッションにできないため参考情報として返す
function weakEnemy(ms) {
  var byEnemy = groupByEnemy(ms);
  var avgTaken = avg(ms.map(function (m) { return m.dmg_taken; }));
  var avgGiven = avg(ms.map(function (m) { return m.dmg_given; }));
  var best = null, bestScore = 0;
  Object.keys(byEnemy).forEach(function (enemy) {
    var vs = byEnemy[enemy];
    if (vs.length < MIN_ENEMY) return;
    var others = ms.filter(function (m) { return m.opponent1_ms !== enemy && m.opponent2_ms !== enemy; });
    if (others.length < MIN_SIDE) return;
    var gap = winRate(others) - winRate(vs);
    var score = vs.length * gap;
    if (round1(gap) < MIN_GAP || score <= bestScore) return;
    var taken = avg(vs.map(function (m) { return m.dmg_taken; }));
    var given = avg(vs.map(function (m) { return m.dmg_given; }));
    bestScore = score;
    best = {
      enemy: enemy,
      matches: vs.length,
      win_rate: Math.round(winRate(vs)),
      other_win_rate: Math.round(winRate(others)),
      fact: taken - avgTaken >= 100 ? '被ダメは平均より' + Math.round(taken - avgTaken) + '多い'
        : avgGiven - given >= 100 ? '与ダメは平均より' + Math.round(avgGiven - given) + '少ない' : '',
    };
  });
  return best;
}

// 同じプレイ日(朝5時区切り)の中で TILT_STREAK 連敗した直後の試合の勝率。休憩の有無をデータで判定できずミッションにできないため参考情報として返す
function afterStreak(ms) {
  var after = [], normal = [];
  var streak = 0, day = null;
  sortByDate(ms).forEach(function (m) {
    var d = playDay(m.date);
    if (d !== day) { day = d; streak = 0; }
    (streak >= TILT_STREAK ? after : normal).push(m);
    streak = m.win ? 0 : streak + 1;
  });
  if (after.length < MIN_SIDE || normal.length < MIN_SIDE) return null;
  if (round1(winRate(normal) - winRate(after)) < MIN_GAP) return null;
  return { streak: TILT_STREAK, total: ms.length, matches: after.length, win_rate: Math.round(winRate(after)), other_win_rate: Math.round(winRate(normal)) };
}

// 直近 RECENT_N 試合とそれ以前を比較し、悪化した指標を返す
function recentTrend(ms) {
  var sorted = sortByDate(ms);
  var n = Math.min(RECENT_N, Math.floor(sorted.length / 2));
  if (n < 8) return null;
  var recent = sorted.slice(-n), before = sorted.slice(0, -n);
  function mean(rows, key) { return avg(rows.map(function (m) { return m[key]; })); }
  var specs = [
    // [ラベル, キー, 悪化判定の閾値, 大きいほど悪いか, 小数桁]
    ['与ダメ', 'dmg_given', 60, false, 0],
    ['被ダメ', 'dmg_taken', 60, true, 0],
    ['被撃墜', 'deaths', 0.2, true, 2],
    ['覚醒回数', 'bursts', 0.2, false, 2],
  ];
  var worsened = [];
  specs.forEach(function (sp) {
    var rows = sp[1] === 'bursts' ? { r: recent.filter(hasTimeline), b: before.filter(hasTimeline) } : { r: recent, b: before };
    if (!rows.r.length || !rows.b.length) return;
    var r = mean(rows.r, sp[1]), b = mean(rows.b, sp[1]);
    var delta = r - b;
    if ((sp[3] ? delta : -delta) >= sp[2]) {
      var f = Math.pow(10, sp[4]);
      worsened.push({ label: sp[0], recent: Math.round(r * f) / f, before: Math.round(b * f) / f, delta: Math.round(delta * f) / f });
    }
  });
  return {
    matches: n,
    win_rate: round1(winRate(recent)),
    before_win_rate: round1(winRate(before)),
    worsened: worsened,
  };
}

// 試合配列からミッションを影響度（全体勝率の見込み上昇 %）の大きい順に返す。データ不足時は { matches, insufficient: true }
export function computeActionPlan(matches) {
  var ms = matches || [];
  if (ms.length < MIN_MATCHES) return { matches: ms.length, insufficient: true, min_matches: MIN_MATCHES };
  var wr = winRate(ms);
  // 勝敗がルールで決まる条件(コストオーバー)は、必ず負ける試合との比較になるので候補にしない(#525)
  var candidates = [
    fallOrderCandidate(ms),
    burstCandidate(ms),
    dmgTakenCandidate(ms),
    dmgGivenCandidate(ms),
    consecutiveFallCandidate(ms),
    burstDeathCandidate(ms),
    ovSoloCandidate(ms),
    lastCostBurstCandidate(ms),
    burstCountCandidate(ms),
    exDmgCandidate(ms),
  ].filter(Boolean);
  candidates.forEach(function (c) {
    c.impact = round1(c.gain_wins / ms.length * 100);
    c.level = c.impact >= IMPACT_HIGH ? 'high' : c.impact >= IMPACT_MID ? 'mid' : 'low';
    c.win_rate_from = round1(wr);
    c.win_rate_to = round1(Math.min(100, wr + c.impact));
    delete c.gain_wins;
  });
  candidates.sort(function (a, b) { return b.impact - a.impact; });
  return {
    matches: ms.length,
    win_rate: round1(wr),
    actions: candidates,
    recent: recentTrend(ms),
    weak_enemy: weakEnemy(ms),
    after_streak: afterStreak(ms),
  };
}

// goal の bad/good を、診断の候補と同じ母集団で分ける(testPattern の false には自分が撃墜されなかった試合も入る)
export function splitByGoal(goal, ms) {
  if (goal.key === 'fall_order') {
    var first = ms.filter(isBad('fall_first')), second = ms.filter(isBad('fall_second'));
    return goal.avoid === 'first' ? { bad: first, good: second } : { bad: second, good: first };
  }
  var valid = goal.key === 'burst' ? ms.filter(function (m) { return jsGetDeathEvents(m.actions).length > 0; }) : ms;
  return { bad: valid.filter(isBad(goal.key, goal.line)), good: valid.filter(isGood(goal.key, goal.line)) };
}

// 同階級以上の試合だけの診断。階級が下の相手との試合では勝率差が小さい癖に small_gap_lower の印を付ける。
// 間の階級が下の相手との試合を飛ばすと連敗にならないので、連敗直後の勝率は出さない
export function computePeerPlan(matches) {
  var plan = computeActionPlan(matches.filter(function (m) { return isPeerMatch(m) === true; }));
  if (!plan.actions) return plan;
  var lower = matches.filter(function (m) { return isPeerMatch(m) === false; });
  return Object.assign({}, plan, { after_streak: null, actions: plan.actions.map(function (a) {
    var s = splitByGoal(a.goal, lower);
    if (s.bad.length < SAME_SIDE || s.good.length < SAME_SIDE) return a;
    if (Math.abs(round1(winRate(s.good) - winRate(s.bad))) >= SAME_GAP) return a;
    return Object.assign({}, a, { small_gap_lower: { matches: s.bad.length + s.good.length, bad_win_rate: Math.round(winRate(s.bad)), good_win_rate: Math.round(winRate(s.good)) } });
  }) });
}

// 挑戦中のミッションの判定に使う試合。peer で始めた挑戦は同階級以上の試合だけを数える(peer の無い古い保存値は全試合)
export function focusTargets(focus, matches, selectedMs) {
  return (matches || []).filter(function (m) {
    return m.date > focus.since && (!selectedMs || m.ms === selectedMs) && (!focus.peer || isPeerMatch(m) === true);
  });
}

// 終わった周を数え、挑戦を今の周まで進める。{ focus(進めた挑戦。終わった周が無ければ元のまま), trophies(終わった周の分) }。
// 進めた since を保存するので、後から試合が増えても終わった周の区切りは変わらない。
// laps の無い挑戦は10戦で終わりだった頃のもの。たまった試合を全部周に数えないよう、最初の10戦だけを数えて今から始め直す
export function advanceFocus(focus, ms, matches) {
  var marks = evaluateGoal(focus.goal, focusTargets(focus, matches, ms)).marks;
  var next = focus, trophies = [];
  var old = focus.laps === undefined;
  if (old) marks = marks.slice(0, TROPHY_MATCHES);
  for (var i = 0; i + TROPHY_MATCHES <= marks.length; i += TROPHY_MATCHES) {
    var lap = marks.slice(i, i + TROPHY_MATCHES);
    var achieved = lap.filter(function (x) { return x.ok; }).length, until = lap[TROPHY_MATCHES - 1].date;
    var t = trophyFrom(next, ms, { marks: lap, achieved: achieved });
    if (t) trophies.push(t);
    next = Object.assign({}, next, { since: until, laps: (next.laps || 0) + 1, last: { since: next.since, until: until, achieved: achieved } });
  }
  if (old && next !== focus) next.since = matches.reduce(function (d, m) { return m.date > d ? m.date : d; }, next.since);
  return { focus: next, trophies: trophies };
}

// 保存値などから復元した goal が判定に必要な項目を備えているか
export function isValidGoal(goal) {
  return goalPattern(goal) !== null;
}

// ミッションの判定の起点。最新試合より後で、かつ挑戦を始めた時刻より後の試合だけを数える。
// 最新試合だけを見ると、遊び終えてまだ取り込んでいない試合で達成できてしまう
export function focusSince(matches, now) {
  var since = nowJst(now);
  (matches || []).forEach(function (m) { if (m.date > since) since = m.date; });
  return since;
}

// 選択したミッション（goal）の達成状況を古い順に最大 limit 件で返す: { total, achieved, streak（末尾からの連続達成）, marks: [{date, ok}] }
export function evaluateGoal(goal, matches, limit) {
  var cond = goalPattern(goal);
  var marks = [];
  if (cond) {
    sortByDate(matches || []).forEach(function (m) {
      var t = testPattern(cond, m);
      if (t !== null) marks.push({ date: m.date, ok: !t });
    });
  }
  if (limit) marks = marks.slice(0, limit);
  var achieved = marks.filter(function (x) { return x.ok; }).length;
  var streak = 0;
  for (var i = marks.length - 1; i >= 0 && marks[i].ok; i--) streak++;
  return { total: marks.length, achieved: achieved, streak: streak, marks: marks };
}
