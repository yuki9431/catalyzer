import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeActionPlan, evaluateGoal, focusSince, focusTargets, isValidGoal, computePeerPlan, splitByGoal, missionFor, advanceFocus } from '../analysis/coach.js';
import { TROPHY_KINDS } from '../lib/trophies.js';
import { goalPattern, testPattern } from '../analysis/patterns.js';

function makeMatch(overrides) {
  return Object.assign({
    date: '2025-06-15 14:30',
    win: true,
    ms: 'ガンダム',
    ms_cost: 3000,
    dmg_given: 1000,
    dmg_taken: 800,
    kills: 2,
    deaths: 1,
    ex_dmg: 150,
    bursts: 1,
    actions: [],
    partner_actions: [],
    partner_ms: 'ザク',
    partner_cost: 2000,
    opponent1_ms: 'シャアザク',
    opponent2_ms: 'ゲルググ',
  }, overrides);
}

function dateAt(i) {
  // 1日5試合ずつ、日付・時刻が単調増加するように振る
  var day = 1 + Math.floor(i / 5);
  var min = i % 5;
  return '2025-06-' + String(day).padStart(2, '0') + ' 20:0' + min;
}

// 覚醒中に撃墜された(bad)/覚醒が終わってから撃墜された試合。1機目の覚醒はどちらも使えている
function burstDeathMatch(i, bad, win, overrides) {
  return makeMatch(Object.assign({ date: dateAt(i), win: win, actions: [
    { action: 'exbst-f', action_start_sec: 30, action_end_sec: bad ? 60 : 40 }, { action: 'death', action_start_sec: 60 },
  ] }, overrides));
}

function keys(plan) { return plan.actions.map(function (a) { return a.key; }); }

describe('computeActionPlan', function () {
  it('returns insufficient when fewer than 10 matches', function () {
    var plan = computeActionPlan([makeMatch(), makeMatch()]);
    assert.equal(plan.insufficient, true);
    assert.equal(plan.matches, 2);
  });

  it('handles empty/undefined input', function () {
    assert.equal(computeActionPlan(undefined).insufficient, true);
    assert.equal(computeActionPlan([]).matches, 0);
  });

  it('returns no actions when nothing separates wins from losses', function () {
    var ms = [];
    for (var i = 0; i < 20; i++) ms.push(makeMatch({ date: dateAt(i), win: i % 2 === 0 }));
    var plan = computeActionPlan(ms);
    assert.equal(plan.insufficient, undefined);
    assert.equal(plan.win_rate, 50);
    assert.deepEqual(plan.actions, []);
  });

  it('コストオーバーは勝敗がルールで決まるのでミッションに出さない(#525)', function () {
    var ms = [];
    for (var i = 0; i < 20; i++) ms.push(makeMatch({ date: dateAt(i), deaths: i < 6 ? 2 : 1, win: i >= 6 }));
    assert.deepEqual(keys(computeActionPlan(ms)), []);
  });

  it('影響度は全体勝率の見込み上昇 % で、見込み勝率の上がり幅と一致する', function () {
    // 20戦12勝。覚醒中に撃墜された6戦(全敗)がそれ以外(14戦12勝)並みに勝てれば約17.1勝
    var ms = [];
    for (var i = 0; i < 20; i++) ms.push(burstDeathMatch(i, i < 6, i < 6 ? false : i % 10 !== 9));
    var a = computeActionPlan(ms).actions.find(function (x) { return x.key === 'burst_death'; });
    assert.ok(a, 'burst_death action expected');
    assert.match(a.detail, /^覚醒中に撃墜された試合は20戦中6戦（勝率0%）。/);
    assert.deepEqual([a.total, a.bad_win_rate, a.good_win_rate], [20, 0, 86]);
    assert.deepEqual([a.win_rate_from, a.win_rate_to, a.impact, a.level], [60, 85.7, 25.7, 'high']);
  });

  it('flags first-fall when it loses more than second-fall', function () {
    var ms = [];
    for (var i = 0; i < 20; i++) {
      var first = i < 10;
      ms.push(makeMatch({
        date: dateAt(i),
        win: first ? i % 5 === 0 : i % 5 !== 0,
        actions: [{ action: 'death', action_start_sec: first ? 50 : 100 }],
        partner_actions: [{ action: 'death', action_start_sec: first ? 100 : 50 }],
      }));
    }
    var plan = computeActionPlan(ms);
    var fo = plan.actions.find(function (a) { return a.key === 'fall_order'; });
    assert.ok(fo, 'fall_order action expected');
    assert.equal(fo.title, '自分が後落ちする');
    assert.deepEqual(fo.goal, { key: 'fall_order', avoid: 'first' });
    assert.match(fo.condition, /^相方より先に撃墜されない/);
  });

  it('flags holding burst until after the first death', function () {
    var ms = [];
    for (var i = 0; i < 20; i++) {
      var early = i % 2 === 0;
      ms.push(makeMatch({
        date: dateAt(i),
        win: early ? i % 10 !== 0 : i % 10 === 1,
        actions: [
          { action: 'exbst-f', action_start_sec: early ? 30 : 90 },
          { action: 'death', action_start_sec: 60 },
        ],
      }));
    }
    // スコア上は撃墜ありでも自機タイムラインに撃墜が無い試合は母数に入れない
    ms.push(makeMatch({ date: dateAt(20), deaths: 1, actions: [], partner_actions: [{ action: 'death', action_start_sec: 40 }] }));
    var plan = computeActionPlan(ms);
    var burst = plan.actions.find(function (x) { return x.key === 'burst'; });
    assert.ok(burst, 'burst action expected');
    assert.match(burst.detail, /^覚醒を使う前に撃墜された試合は20戦中10戦/);
  });

  it('flags consecutive falls within 15 seconds', function () {
    var ms = [];
    for (var i = 0; i < 20; i++) {
      var cf = i < 8;
      ms.push(makeMatch({
        date: dateAt(i),
        win: cf ? i === 0 : i % 6 !== 0,
        actions: [{ action: 'death', action_start_sec: 60 }],
        partner_actions: [{ action: 'death', action_start_sec: cf ? 72 : 120 }],
      }));
    }
    var a = computeActionPlan(ms).actions.find(function (x) { return x.key === 'consecutive_fall'; });
    assert.ok(a, 'consecutive_fall action expected');
    assert.equal(a.title, '順落ちしない');
    assert.match(a.detail, /^順落ちした試合は20戦中8戦/);
  });

  it('flags deaths during burst and burst count / EX damage below win medians', function () {
    var ms = [];
    for (var i = 0; i < 20; i++) {
      var bad = i % 2 === 0;
      ms.push(makeMatch({
        date: dateAt(i),
        win: bad ? i % 10 === 0 : i % 10 !== 1,
        bursts: bad ? 1 : 2,
        ex_dmg: bad ? 100 : 400,
        actions: [
          { action: 'exbst-s', action_start_sec: 50, action_end_sec: bad ? 70 : 62 },
          { action: 'death', action_start_sec: 70 },
        ],
      }));
    }
    var plan = computeActionPlan(ms);
    var ks = keys(plan);
    ['burst_death', 'burst_count', 'ex_dmg'].forEach(function (k) { assert.ok(ks.indexOf(k) >= 0, k); });
    var count = plan.actions.find(function (x) { return x.key === 'burst_count'; });
    assert.equal(count.title, '覚醒を2回以上使う');
    assert.deepEqual(count.goal, { key: 'burst_count', line: 2 });
    var ex = plan.actions.find(function (x) { return x.key === 'ex_dmg'; });
    assert.match(ex.detail, /^覚醒した試合のうちEXダメ400未満は20戦中10戦/);
  });

  it('reports the worst enemy as info, not as a mission', function () {
    var ms = [];
    for (var i = 0; i < 20; i++) {
      var vsEnemy = i < 6;
      ms.push(makeMatch({
        date: dateAt(i),
        opponent1_ms: vsEnemy ? 'ストライクフリーダム' : 'シャアザク',
        dmg_taken: vsEnemy ? 1300 : 800,
        win: vsEnemy ? false : i % 7 !== 0,
      }));
    }
    var plan = computeActionPlan(ms);
    assert.equal(keys(plan).indexOf('enemy'), -1);
    assert.equal(plan.weak_enemy.enemy, 'ストライクフリーダム');
    assert.equal(plan.weak_enemy.matches, 6);
    assert.equal(plan.weak_enemy.win_rate, 0);
    assert.match(plan.weak_enemy.fact, /^被ダメは平均より\d+多い$/);
  });

  it('reports matches right after a 3-loss streak as info, not as a mission', function () {
    var ms = [];
    // 負けが続く日（3連敗後の2試合も負け）と勝ちが続く日を交互に
    for (var i = 0; i < 25; i++) ms.push(makeMatch({ date: dateAt(i), win: Math.floor(i / 5) % 2 === 1 }));
    var plan = computeActionPlan(ms);
    assert.equal(keys(plan).indexOf('tilt'), -1);
    assert.deepEqual(plan.after_streak, { streak: 3, total: 25, matches: 6, win_rate: 0, other_win_rate: 53 });
  });

  it('連敗は朝5時区切りの日で数える(0時では切れず、5時で切れる)', function () {
    function matchesAfter(time) {
      var ms = [];
      for (var d = 1; d <= 5; d++) {
        var day = '2026-06-' + String(d * 2).padStart(2, '0'), next = '2026-06-' + String(d * 2 + 1).padStart(2, '0');
        ['23:30', '23:40', '23:50'].forEach(function (t) { ms.push(makeMatch({ date: day + ' ' + t, win: false })); });
        ms.push(makeMatch({ date: next + ' ' + time, win: false }), makeMatch({ date: next + ' 12:00', win: true }), makeMatch({ date: next + ' 12:10', win: true }));
      }
      var s = computeActionPlan(ms).after_streak;
      return s && s.matches;
    }
    assert.equal(matchesAfter('00:10'), 5);
    assert.equal(matchesAfter('04:59'), 5);
    assert.equal(matchesAfter('05:00'), null);
  });

  it('returns all actions sorted by impact', function () {
    var ms = [];
    for (var i = 0; i < 40; i++) {
      var bad = i % 3 === 0;
      ms.push(makeMatch({
        date: dateAt(i),
        win: !bad,
        deaths: bad ? 2 : 1,
        dmg_taken: bad ? 1200 : 700,
        dmg_given: bad ? 700 : 1100,
        opponent1_ms: bad ? 'ストライクフリーダム' : 'シャアザク',
      }));
    }
    var plan = computeActionPlan(ms);
    assert.deepEqual(keys(plan).slice().sort(), ['dmg_given', 'dmg_taken']);
    for (var j = 1; j < plan.actions.length; j++) {
      assert.ok(plan.actions[j - 1].impact >= plan.actions[j].impact);
    }
  });

  it('reports metrics that worsened in recent matches', function () {
    var ms = [];
    for (var i = 0; i < 40; i++) {
      var recent = i >= 20;
      ms.push(makeMatch({ date: dateAt(i), win: !recent || i % 3 === 0, dmg_taken: recent ? 1000 : 800 }));
    }
    var plan = computeActionPlan(ms);
    assert.equal(plan.recent.matches, 20);
    assert.ok(plan.recent.win_rate < plan.recent.before_win_rate);
    var taken = plan.recent.worsened.find(function (w) { return w.label === '被ダメ'; });
    assert.deepEqual(taken, { label: '被ダメ', recent: 1000, before: 800, delta: 200 });
  });

  it('omits recent trend when there are too few matches', function () {
    var ms = [];
    for (var i = 0; i < 12; i++) ms.push(makeMatch({ date: dateAt(i) }));
    assert.equal(computeActionPlan(ms).recent, null);
  });

  it('discounts outcome metrics (damage) relative to behavioral ones', function () {
    // 被ダメ超過と覚醒中の撃墜が同じ試合で起きる場合、同じ勝率差でも行動の側(burst_death)が上位に来る
    var ms = [];
    for (var i = 0; i < 30; i++) {
      var bad = i % 3 === 0;
      ms.push(burstDeathMatch(i, bad, !bad, { dmg_taken: bad ? 1200 : 700 }));
    }
    var plan = computeActionPlan(ms);
    var death = plan.actions.find(function (a) { return a.key === 'burst_death'; });
    var taken = plan.actions.find(function (a) { return a.key === 'dmg_taken'; });
    assert.ok(death && taken);
    assert.ok(Math.abs(taken.impact - death.impact / 2) <= 0.1);
    assert.ok(plan.actions.indexOf(death) < plan.actions.indexOf(taken));
  });

  it('uses percentages only for win rates', function () {
    var ms = [];
    for (var i = 0; i < 40; i++) {
      var bad = i % 3 === 0;
      ms.push(makeMatch({ date: dateAt(i), win: !bad, deaths: bad ? 2 : 1, dmg_taken: bad ? 1200 : 700, dmg_given: bad ? 700 : 1100 }));
    }
    computeActionPlan(ms).actions.forEach(function (a) {
      var pcts = a.detail.match(/\d+%/g) || [];
      var rates = a.detail.match(/勝率\d+%/g) || [];
      assert.equal(pcts.length, rates.length, a.detail);
      assert.doesNotMatch(a.title + a.detail, /落ち/);
    });
  });
});

describe('evaluateGoal', function () {
  it('counts achieved matches and the current streak', function () {
    var ms = [1, 2, 1, 1].map(function (d, i) { return makeMatch({ date: dateAt(i), deaths: d }); });
    assert.deepEqual(evaluateGoal({ key: 'deaths' }, ms), {
      total: 4, achieved: 3, streak: 2,
      marks: [
        { date: dateAt(0), ok: true }, { date: dateAt(1), ok: false },
        { date: dateAt(2), ok: true }, { date: dateAt(3), ok: true },
      ],
    });
  });

  it('judges consecutive falls and deaths during burst per match', function () {
    var cf = makeMatch({ actions: [{ action: 'death', action_start_sec: 60 }], partner_actions: [{ action: 'death', action_start_sec: 75 }] });
    var apart = makeMatch({ actions: [{ action: 'death', action_start_sec: 60 }], partner_actions: [{ action: 'death', action_start_sec: 76 }] });
    var ev = evaluateGoal({ key: 'consecutive_fall' }, [cf, apart]);
    assert.deepEqual(ev.marks.map(function (x) { return x.ok; }), [false, true]);
    // 浮動小数で差が 15.000000000000002 になる組も #407 と同じく15秒ちょうどとして順落ち
    var edge = makeMatch({ actions: [{ action: 'death', action_start_sec: 1.1 }], partner_actions: [{ action: 'death', action_start_sec: 16.1 }] });
    assert.deepEqual(evaluateGoal({ key: 'consecutive_fall' }, [edge]).marks.map(function (x) { return x.ok; }), [false]);
    // 撃墜で覚醒が終わるため、終了時刻ちょうどの撃墜は覚醒中とみなす
    var inBurst = makeMatch({ actions: [{ action: 'exbst-f', action_start_sec: 50, action_end_sec: 70 }, { action: 'death', action_start_sec: 70 }] });
    var after = makeMatch({ actions: [{ action: 'exbst-f', action_start_sec: 50, action_end_sec: 62 }, { action: 'death', action_start_sec: 70 }] });
    var noBurst = makeMatch({ actions: [{ action: 'death', action_start_sec: 70 }] });
    ev = evaluateGoal({ key: 'burst_death' }, [inBurst, after, noBurst]);
    assert.deepEqual(ev.marks.map(function (x) { return x.ok; }), [false, true]);
  });

  it('excludes matches without burst from the EX damage goal', function () {
    var ms = [makeMatch({ bursts: 0, ex_dmg: 0 }), makeMatch({ bursts: 1, ex_dmg: 250 }), makeMatch({ bursts: 2, ex_dmg: 300 })];
    var ev = evaluateGoal({ key: 'ex_dmg', line: 300 }, ms);
    assert.equal(ev.total, 2);
    assert.equal(ev.achieved, 1);
  });

  it('treats a match without deaths as achieving burst/first-fall goals', function () {
    var m = makeMatch({ deaths: 0, actions: [{ action: 'exbst-f', action_start_sec: 30 }] });
    assert.equal(evaluateGoal({ key: 'burst' }, [m]).achieved, 1);
    assert.equal(evaluateGoal({ key: 'fall_order', avoid: 'first' }, [m]).achieved, 1);
    assert.equal(evaluateGoal({ key: 'fall_order', avoid: 'second' }, [m]).total, 0);
  });

  it('returns an empty result for a missing goal and caps marks with limit', function () {
    assert.deepEqual(evaluateGoal(undefined, [makeMatch()]), { total: 0, achieved: 0, streak: 0, marks: [] });
    var ms = [1, 1, 2, 1].map(function (d, i) { return makeMatch({ date: dateAt(i), deaths: d }); });
    var ev = evaluateGoal({ key: 'deaths' }, ms, 3);
    assert.deepEqual([ev.total, ev.achieved, ev.streak], [3, 2, 0]);
  });

  it('judges damage, burst count and unknown cost', function () {
    var m = makeMatch({ dmg_taken: 700, dmg_given: 900, bursts: 1, actions: [{ action: 'exbst-f', action_start_sec: 30, action_end_sec: 40 }] });
    assert.equal(evaluateGoal({ key: 'dmg_taken', line: 700 }, [m]).achieved, 1);
    assert.equal(evaluateGoal({ key: 'dmg_given', line: 950 }, [m]).achieved, 0);
    assert.equal(evaluateGoal({ key: 'burst_count', line: 2 }, [m]).total, 1);
    assert.equal(evaluateGoal({ key: 'burst_count', line: 2 }, [m]).achieved, 0);
    assert.equal(evaluateGoal({ key: 'deaths' }, [makeMatch({ ms_cost: 0 })]).total, 0);
  });

  it('judges a match with no own events but a timeline as 0 deaths / 0 bursts', function () {
    var m = makeMatch({ deaths: 0, bursts: 0, actions: [], partner_actions: [{ action: 'death', action_start_sec: 80 }] });
    assert.deepEqual(evaluateGoal({ key: 'burst' }, [m]).marks.map(function (x) { return x.ok; }), [true]);
    assert.deepEqual(evaluateGoal({ key: 'fall_order', avoid: 'first' }, [m]).marks.map(function (x) { return x.ok; }), [true]);
    assert.deepEqual(evaluateGoal({ key: 'consecutive_fall' }, [m]).marks.map(function (x) { return x.ok; }), [true]);
    assert.deepEqual(evaluateGoal({ key: 'burst_count', line: 1 }, [m]).marks.map(function (x) { return x.ok; }), [false]);
    // タイムライン自体が無い試合は判定しない
    assert.equal(evaluateGoal({ key: 'burst' }, [makeMatch({ actions: [], partner_actions: [] })]).total, 0);
  });

  it('skips consecutive-fall for team 0 deaths and fall order for simultaneous deaths', function () {
    var none = makeMatch({ actions: [{ action: 'exbst-f', action_start_sec: 30, action_end_sec: 40 }], partner_actions: [] });
    assert.equal(evaluateGoal({ key: 'consecutive_fall' }, [none]).total, 0);
    var same = makeMatch({ actions: [{ action: 'death', action_start_sec: 60 }], partner_actions: [{ action: 'death', action_start_sec: 60 }] });
    assert.equal(evaluateGoal({ key: 'fall_order', avoid: 'first' }, [same]).total, 0);
  });
});

describe('computeActionPlan thresholds', function () {
  function burstDeathPlan(badWins, goodWins, goodTotal) {
    var ms = [];
    for (var i = 0; i < 4; i++) ms.push(burstDeathMatch(i, true, i < badWins));
    for (var j = 0; j < goodTotal; j++) ms.push(burstDeathMatch(4 + j, false, j < goodWins));
    return computeActionPlan(ms);
  }

  it('adopts a gap of exactly 8pt and rejects a smaller one', function () {
    // bad 4戦2勝(50%) / good 50戦29勝(58%) → 差8pt
    assert.ok(keys(burstDeathPlan(2, 29, 50)).indexOf('burst_death') >= 0);
    // good 7戦4勝(57.1%) → 差7.1pt
    assert.equal(keys(burstDeathPlan(2, 4, 7)).indexOf('burst_death'), -1);
  });

  it('requires at least 4 matches on each side', function () {
    var ms = [];
    for (var i = 0; i < 3; i++) ms.push(burstDeathMatch(i, true, false));
    for (var j = 0; j < 17; j++) ms.push(burstDeathMatch(3 + j, false, true));
    assert.equal(keys(computeActionPlan(ms)).indexOf('burst_death'), -1);
  });

  it('uses all matches as the impact denominator even when a mission covers a subset', function () {
    // 覚醒した30戦（EXダメ低い10戦は全敗、高い20戦は全勝）＋覚醒なし30戦（半々）
    var ms = [];
    for (var i = 0; i < 60; i++) {
      var burst = i < 30;
      var low = burst && i < 10;
      ms.push(makeMatch({ date: dateAt(i), bursts: burst ? 1 : 0, ex_dmg: burst ? (low ? 100 : 400) : 0, win: burst ? !low : i % 2 === 0 }));
    }
    var ex = computeActionPlan(ms).actions.find(function (x) { return x.key === 'ex_dmg'; });
    // 10戦 × 勝率差100pt × 割引0.5 = 5勝 → 全60戦に対して +8.3pt（部分集合30戦が分母なら16.7）
    assert.equal(ex.impact, 8.3);
    assert.equal(ex.level, 'mid');
    assert.equal(Math.round((ex.win_rate_to - ex.win_rate_from) * 10) / 10, 8.3);
  });
});

describe('isValidGoal', function () {
  it('requires the fields each judge needs', function () {
    assert.equal(isValidGoal({ key: 'deaths' }), true);
    assert.equal(isValidGoal({ key: 'dmg_taken', line: 700 }), true);
    assert.equal(isValidGoal({ key: 'dmg_taken' }), false);
    assert.equal(isValidGoal({ key: 'fall_order', avoid: 'first' }), true);
    assert.equal(isValidGoal({ key: 'fall_order' }), false);
    assert.equal(isValidGoal({ key: 'enemy', enemy: 'X' }), false);
    assert.equal(isValidGoal(null), false);
    assert.equal(isValidGoal({ key: 'dmg_taken', line: '700' }), false);
    assert.equal(isValidGoal({ key: 'ex_dmg', line: Infinity }), false);
    assert.equal(isValidGoal({ key: 'fall_order', avoid: 'none' }), false);
    assert.equal(isValidGoal({ key: 'valueOf', line: 1 }), false);
    assert.equal(evaluateGoal({ key: 'valueOf', line: 1 }, [makeMatch()]).total, 0);
  });
});

// 負け試合は「覚醒前に先落ち・順落ち・覚醒中に撃墜」、勝ち試合は覚醒を先に使って落ちない、という二極のデータ
function polarMatches() {
  var ms = [];
  for (var i = 0; i < 40; i++) {
    var win = i % 3 === 0;
    var d = function (t) { return { action: 'death', action_start_sec: t, action_end_sec: 0 }; };
    var b = function (s, e) { return { action: 'exbst-f', action_start_sec: s, action_end_sec: e }; };
    ms.push(makeMatch(win ? {
      date: dateAt(i), win: true, deaths: 1, dmg_given: 1500 + i, dmg_taken: 500 + i, ex_dmg: 400, bursts: 2,
      actions: [b(10, 20), b(60, 70), d(90)], partner_actions: [d(50)],
    } : {
      date: dateAt(i), win: false, deaths: 3, dmg_given: 600 + i, dmg_taken: 1500 + i, ex_dmg: i % 2 ? 100 : 0, bursts: i % 2,
      actions: i % 2 ? [b(40, 50), d(20), d(45), d(120)] : [d(20 + (i % 5)), d(100)], partner_actions: [d(30 + (i % 5))],
    }));
  }
  return ms;
}

describe('computeActionPlan unachieved', function () {
  it('unachieved equals the N in the detail text and the testPattern count for every mission', function () {
    var ms = polarMatches();
    var plan = computeActionPlan(ms);
    assert.ok(plan.actions.length >= 5, 'keys: ' + keys(plan));
    plan.actions.forEach(function (a) {
      var n = Number(/戦中(\d+)戦/.exec(a.detail)[1]);
      var cond = goalPattern(a.goal);
      var count = ms.filter(function (m) { return testPattern(cond, m) === true; }).length;
      assert.equal(a.unachieved, n, a.key);
      assert.equal(a.unachieved, count, a.key);
    });
  });

  it('keeps unachieved consistent for a subset of matches', function () {
    var ms = polarMatches().slice(0, 30);
    computeActionPlan(ms).actions.forEach(function (a) {
      var cond = goalPattern(a.goal);
      assert.equal(a.unachieved, ms.filter(function (m) { return testPattern(cond, m) === true; }).length, a.key);
    });
  });

  it('does not treat held_burst or fall_first goals as valid missions', function () {
    assert.equal(isValidGoal({ key: 'fall_first' }), false);
    assert.equal(isValidGoal({ key: 'held_burst' }), false);
  });
});

describe('burst-endgame missions', function () {
  function ovMatch(i, solo, win) {
    var b = { action: 'exbst-f', action_start_sec: 10, action_end_sec: 30 };
    var o = { action: 'exbst-ov', action_start_sec: solo ? 50 : 20, action_end_sec: solo ? 60 : 40 };
    return makeMatch({ date: dateAt(i), win: win, actions: [b, o] });
  }
  function lastCostMatch(i, held, win) {
    var d = { action: 'death', action_start_sec: 30, action_end_sec: 0 };
    var e = { action: 'ex', action_start_sec: held ? 20 : 100, action_end_sec: 90 };
    return makeMatch({ date: dateAt(i), win: win, partner_cost: 3000, actions: held ? [d, e] : [d] });
  }
  function build(make) {
    var ms = [];
    for (var i = 0; i < 20; i++) ms.push(make(i, i < 10, i >= 8 && i < 10 ? true : i >= 14));
    return ms;
  }
  it('offers both missions with the specified wording and unachieved equal to the search count', function () {
    var cases = [
      { key: 'ov_solo', ms: build(ovMatch), title: 'オーバーリミットは覚醒と重ねて使う', head: '覚醒と重ねずにオーバーリミットを使った試合は' },
      { key: 'last_cost_burst', ms: build(function (i, bad, win) { return lastCostMatch(i, !bad, win); }), title: '最後のコストで覚醒を使えるようにする', head: '最後のコストの間に覚醒が無かった試合は' },
    ];
    cases.forEach(function (c) {
      var a = computeActionPlan(c.ms).actions.filter(function (x) { return x.key === c.key; })[0];
      assert.ok(a, c.key);
      assert.equal(a.title, c.title);
      assert.ok(a.detail.indexOf(c.head) === 0, a.detail);
      assert.deepEqual(a.goal, { key: c.key });
      assert.equal(a.unachieved, c.ms.filter(function (m) { return testPattern(goalPattern(a.goal), m) === true; }).length);
      assert.equal(a.unachieved, Number(/戦中(\d+)戦/.exec(a.detail)[1]));
      assert.equal(isValidGoal(a.goal), true);
    });
  });
  it('excludes matches the pattern cannot judge from the missions', function () {
    var ms = build(ovMatch).concat([makeMatch({ date: dateAt(20), actions: [] })]);
    var a = computeActionPlan(ms).actions.filter(function (x) { return x.key === 'ov_solo'; })[0];
    assert.match(a.detail, /20戦中10戦/);
  });
});

describe('focusSince', function () {
  var NOW = new Date('2026-11-03T21:00:00+09:00');
  it('挑戦を始めた時刻(JST)を起点にし、まだ取り込んでいない過去の試合を数えない', function () {
    assert.equal(focusSince([makeMatch({ date: '2026-11-03 19:30' })], NOW), '2026-11-03 21:00');
    assert.equal(focusSince([], NOW), '2026-11-03 21:00');
    assert.equal(focusSince(null, NOW), '2026-11-03 21:00');
  });
  it('端末の時計が遅れていれば、最新の試合を起点にする', function () {
    assert.equal(focusSince([makeMatch({ date: '2026-11-03 21:30' }), makeMatch({ date: '2026-11-03 20:00' })], NOW), '2026-11-03 21:30');
  });
});

describe('同階級以上の試合だけの診断', function () {
  function act(t) { return { action: t[0], action_start_sec: t[1], action_end_sec: t[2] || 0 }; }
  function make(peer, n, wins, over) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(makeMatch(Object.assign({ date: dateAt(i), win: i < wins, grade: 35, opponent1_grade: peer ? 36 : 20, opponent2_grade: 35 }, over)));
    return out;
  }
  var FIRST = { actions: [act(['death', 30])], partner_actions: [act(['death', 60])] };
  var SECOND = { actions: [act(['exbst-f', 40, 50]), act(['death', 90])], partner_actions: [act(['death', 60])] };
  var NONE = { deaths: 0, actions: [act(['exbst-f', 40, 50])], partner_actions: [act(['death', 60])] };
  function plan(lower) { return computePeerPlan(make(true, 20, 4, FIRST).concat(make(true, 20, 16, SECOND), lower)); }
  function mark(p, key) { return p.actions.find(function (a) { return a.key === key; }).small_gap_lower; }

  it('goal の分け方は、診断の候補と同じ件数になる', function () {
    var ms = make(true, 20, 4, FIRST).concat(make(true, 20, 16, SECOND), make(true, 10, 10, NONE));
    var p = computeActionPlan(ms);
    assert.ok(p.actions.length >= 2);
    p.actions.forEach(function (a) {
      var s = splitByGoal(a.goal, ms);
      assert.deepEqual([s.bad.length, s.bad.length + s.good.length], [a.unachieved, a.total], a.key);
    });
  });
  it('階級が下の相手との試合で差が小さければ印を付ける。撃墜されなかった試合は比べる側に混ぜない', function () {
    var p = plan(make(false, 20, 14, FIRST).concat(make(false, 20, 14, SECOND), make(false, 20, 20, NONE)));
    assert.equal(p.matches, 40);
    ['fall_order', 'burst'].forEach(function (k) { assert.deepEqual(mark(p, k), { matches: 40, bad_win_rate: 70, good_win_rate: 70 }, k); });
  });
  it('階級が下の相手との試合でも差が大きい・逆転している・試合が少ないなら印を付けない', function () {
    [[4, 16, 20], [18, 6, 20], [10, 11, 20], [5, 5, 9]].forEach(function (c) {
      var p = plan(make(false, c[2], c[0], FIRST).concat(make(false, c[2], c[1], SECOND)));
      assert.equal(mark(p, 'fall_order'), undefined, String(c));
    });
  });
  it('間の階級が下の相手との試合を飛ばして連敗と数えない', function () {
    assert.equal(plan([]).after_streak, null);
    assert.equal(computePeerPlan([]).insufficient, true);
  });
  it('挑戦中の判定は、peer で始めたら同階級以上だけ、古い保存値なら全試合を数える', function () {
    var ms = make(true, 4, 0).concat(make(false, 4, 0), make(true, 4, 0, { ms: 'ザク' }), [makeMatch({ date: dateAt(3) })]);
    var count = function (f, sel) { return focusTargets(Object.assign({ since: dateAt(0) }, f), ms, sel).length; };
    assert.deepEqual([count({ peer: true }), count({ peer: true }, 'ザク'), count({}), count({ peer: false }, 'ザク')], [6, 3, 10, 3]);
  });
});

describe('missionFor', function () {
  var ms = Array.from({ length: 20 }, function (_, i) { return makeMatch({ date: dateAt(i), win: i % 2 === 0, dmg_given: i % 2 ? 900 : 1220, dmg_taken: 1000, ex_dmg: 200, bursts: 2, actions: [{ action: 'exbst-f', action_start_sec: 40, action_end_sec: 50 }] }); });
  it('棚の全種類で、判定できる goal と名前・達成条件を作る', function () {
    TROPHY_KINDS.forEach(function (k) {
      var m = missionFor(k.key, ms);
      assert.ok(m && isValidGoal(m.goal) && m.title && m.condition, k.key);
      assert.equal(m.goal.key, k.key);
    });
    assert.deepEqual(missionFor('dmg_given', ms).goal, { key: 'dmg_given', line: 1200 });
  });
  it('勝ち試合が足りず目標の数値を決められない種類は null', function () {
    assert.deepEqual(['burst_count', 'ex_dmg', 'dmg_taken', 'dmg_given'].map(function (k) { return missionFor(k, []); }), [null, null, null, null]);
    assert.equal(missionFor('burst', []).title, '1機目で覚醒する');
    assert.equal(missionFor('deaths', ms), null, '今は出していない種類');
  });
  it('診断と同じ種類なら、名前と goal も同じになる', function () {
    var plan = computeActionPlan(ms.map(function (m, i) { return Object.assign({}, m, { dmg_given: m.win ? 1220 + i * 20 : 900 }); }));
    assert.ok(plan.actions.length > 0);
    plan.actions.forEach(function (a) {
      var m = missionFor(a.key, ms.map(function (x, i) { return Object.assign({}, x, { dmg_given: x.win ? 1220 + i * 20 : 900 }); }));
      assert.deepEqual([m.goal, m.title, m.condition], [a.goal, a.title, a.condition]);
    });
  });
});

describe('advanceFocus', function () {
  function focus(over) { return Object.assign({ goal: { key: 'dmg_given', line: 1000 }, title: '与ダメ1000以上を取る', since: dateAt(0), laps: 0 }, over); }
  // oks は試合ごとの達成。1戦目は dateAt(1)
  function played(oks, ms) { return oks.map(function (ok, i) { return makeMatch({ date: dateAt(i + 1), ms: ms || 'ザク', dmg_given: ok ? 1200 : 500 }); }); }
  function lap(n) { return Array.from({ length: 10 }, function (_, i) { return i < n; }); }
  it('10戦ごとに周を区切り、6戦以上達成した周だけトロフィーにして、残りを次の周に数える', function () {
    var ms = played(lap(8).concat(lap(5), lap(10), [true, false]));
    var f = focus(), r = advanceFocus(f, '', ms);
    assert.deepEqual(r.trophies.map(function (t) { return [t.since, t.completed, t.achieved]; }), [[dateAt(0), dateAt(10), 8], [dateAt(20), dateAt(30), 10]]);
    assert.deepEqual([r.focus.since, r.focus.laps, r.focus.last], [dateAt(30), 3, { since: dateAt(20), until: dateAt(30), achieved: 10 }]);
    assert.equal(evaluateGoal(r.focus.goal, focusTargets(r.focus, ms, ''), 10).marks.length, 2);
    assert.equal(f.laps, 0, '元の挑戦は書き換えない');
  });
  it('進めた後にもう一度見ても、同じ周を数え直さない', function () {
    var ms = played(lap(8).concat([true])), f = advanceFocus(focus(), '', ms).focus;
    var again = advanceFocus(f, '', ms);
    assert.equal(again.focus, f);
    assert.deepEqual(again.trophies, []);
  });
  it('10戦で終わりだった頃の挑戦は、最初の10戦だけを数えて最新の試合から始め直す', function () {
    var ms = played(lap(8).concat(lap(10), lap(10), [true])), old = focus();
    delete old.laps;
    var r = advanceFocus(old, '', ms);
    assert.deepEqual(r.trophies.map(function (t) { return t.achieved; }), [8]);
    assert.deepEqual([r.focus.laps, r.focus.since, r.focus.last.until], [1, dateAt(31), dateAt(10)]);
    var running = advanceFocus(old, '', ms.slice(0, 9));
    assert.equal(running.focus, old, '途中なら今までどおり数え続ける');
  });
  it('機体を選んだ挑戦は、その機体の試合だけを数える', function () {
    var ms = played(lap(10), 'ザク');
    assert.equal(advanceFocus(focus(), 'ザク', ms).trophies[0].ms, 'ザク');
    var g = focus();
    assert.equal(advanceFocus(g, 'ジム', ms).focus, g);
  });
});
