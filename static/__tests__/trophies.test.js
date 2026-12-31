import { describe, it, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TROPHY_KEY, STAR_STEPS, TROPHY_KINDS, createTrophyStore, loadTrophies, mergeTrophies, queueNews, rankOf, saveTrophies, starsOf, trophyFrom, trophyNews, trophyShelf, unsavedTrophies } from '../lib/trophies.js';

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
  it('棚は種類ごとに一番上の段階と記録をまとめ、今は出していない種類は持っているときだけ足す', function () {
    var a = trophy({ achieved: 6 }), b = trophy({ since: '2026-11-01 20:00', achieved: 10 }), old = trophy({ goal_key: 'deaths', title: '2落ちしない' });
    assert.deepEqual(trophyShelf([]).map(function (k) { return [k.key, k.best]; }), TROPHY_KINDS.map(function (k) { return [k.key, null]; }));
    var shelf = trophyShelf([b, a, old]);
    assert.equal(shelf.length, TROPHY_KINDS.length + 1);
    assert.deepEqual(shelf.filter(function (k) { return k.best; }).map(function (k) { return [k.key, k.best.key, k.items.length, k.retired, k.counts]; }), [['dmg_given', 'gold', 2, false, { gold: 1, silver: 0, bronze: 1 }], ['deaths', 'silver', 1, true, { gold: 0, silver: 1, bronze: 0 }]]);
  });
  it('★は段階ごとの重みでたまり、次までの残りと進みを返す', function () {
    function items(gold, silver, bronze) { return [[gold, 10], [silver, 8], [bronze, 6]].flatMap(function (x) { return Array(x[0]).fill(trophy({ achieved: x[1] })); }); }
    assert.deepEqual(starsOf([]), { stars: 0, left: 5, ratio: 0 });
    assert.deepEqual(starsOf(items(1, 0, 1)), { stars: 0, left: 1, ratio: 0.8 });
    assert.deepEqual(starsOf(items(1, 1, 0)), { stars: 1, left: 15, ratio: 0 });
    assert.deepEqual(starsOf(items(66, 1, 0)), { stars: STAR_STEPS.length, left: 0, ratio: 1 });
  });
  it('獲得の知らせは、★・昇格・初めてを分け、続けて獲得した分を1件にまとめる', function () {
    var other = trophy({ goal_key: 'burst', achieved: 10 });
    function got(achieved, i) { return trophy({ since: '2026-12-0' + (i + 1) + ' 20:00', achieved: achieved }); }
    function news(list, ns) { var r = trophyNews(list, ns.map(got)); return [r.rank.key, r.before && r.before.key, r.promoted, r.count, r.others, r.star.stars, r.starUp]; }
    assert.deepEqual(news([other], [6]), ['bronze', null, false, 1, 0, 0, false]);
    assert.deepEqual(news([trophy({ achieved: 8 })], [10]), ['gold', 'silver', true, 1, 0, 1, true]);
    assert.deepEqual(news([trophy({ achieved: 8 })], [6]), ['bronze', 'silver', false, 1, 0, 0, false]);
    assert.deepEqual(news([], [6, 10, 8, 10]), ['gold', null, false, 2, 3, 1, true]);
  });
});

describe('知らせ待ち', function () {
  it('まだ表示していない分は同じ挑戦をまとめ、表示中の1件目は変えない', function () {
    var a = trophy(), b = trophy({ since: 'b' }), c = trophy({ since: 'c' }), other = trophy({ ms: 'ザク' });
    var q = queueNews([], [[a]]);
    q = queueNews(q, [[b], [other]]);
    q = queueNews(q, [[c]]);
    assert.deepEqual(q, [[a], [b, c], [other]]);
  });
});

describe('種類', function () {
  it('棚の種類は、サーバーが受け取る種類に全部入っている', function () {
    var go = fs.readFileSync(new URL('../../internal/server/trophies.go', import.meta.url), 'utf8');
    var keys = go.slice(go.indexOf('var trophyGoalKeys'), go.indexOf('}', go.indexOf('trophyGoalKeys = map') + 60));
    TROPHY_KINDS.forEach(function (k) { assert.ok(keys.includes('"' + k.key + '"'), k.key); });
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

describe('端末とサーバーの突き合わせ', function () {
  var server, opts, last;
  beforeEach(function () {
    var store = {};
    globalThis.localStorage = { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = v; } };
    server = { user: 'a', items: [], posts: [] };
    opts = { available: true, add: 200 };
    last = null;
  });
  afterEach(function () { delete globalThis.localStorage; });
  function open(key) {
    return createTrophyStore(key || 'a', {
      available: function () { return opts.available; },
      list: function () { return Promise.resolve({ status: opts.list || 200, body: { user_key: server.user, trophies: server.items.slice() } }); },
      add: function (t) { server.posts.push(t); if (opts.add === 200) server.items.push(t); return Promise.resolve({ status: opts.add }); },
    }, function (s) { last = s; });
  }
  var T1 = trophy(), T2 = trophy({ ms: 'ザク' }), T3 = trophy({ ms: 'ジム' });

  it('獲得を端末とサーバーに1回だけ保存し、送るときは利用者を添える', async function () {
    var s = open();
    await s.sync();
    await s.award(T1);
    await s.award(T1);
    assert.deepEqual(server.posts, [Object.assign({ user_key: 'a' }, T1)]);
    assert.deepEqual([last.status, loadTrophies('a')], ['synced', [T1]]);
  });
  it('サーバーの分と端末の分を合わせ、サーバーに無い分だけを送る', async function () {
    server.items = [T1];
    saveTrophies('a', [T1, T2]);
    await open().sync();
    assert.deepEqual(server.posts.map(function (t) { return t.ms; }), ['ザク']);
    assert.equal(loadTrophies('a').length, 2);
  });
  it('一時的な失敗は未送信として残し、次の機会に送り直す', async function () {
    var s = open();
    opts.add = 503;
    await s.award(T1);
    assert.deepEqual([last.status, server.posts.length], ['pending', 1]);
    opts.add = 200;
    await s.sync();
    assert.deepEqual([last.status, server.items.length], ['synced', 1]);
  });
  it('一覧を読めなかったときは、未保存ではなく読み込みの失敗とする', async function () {
    var s = open();
    assert.equal(s.state().status, 'loading');
    opts.list = 500;
    await s.sync();
    assert.deepEqual([last.status, server.posts], ['error', []]);
    opts.list = 200;
    await s.sync();
    assert.equal(last.status, 'synced');
  });
  it('断られた分は繰り返し送らず、残りは送る', async function () {
    var s = open();
    opts.add = 409;
    await s.award(T1);
    opts.add = 200;
    await s.award(T2);
    await s.sync();
    assert.deepEqual([server.posts.length, server.items.length, last.status], [2, 1, 'synced']);
  });
  it('応答が別の利用者のものなら、何も送らず取り込まない', async function () {
    server.user = 'b'; server.items = [T2];
    var s = open();
    await s.award(T1);
    assert.deepEqual([server.posts, loadTrophies('a')], [[], [T1]]);
  });
  it('ログイン状態を保持していなければ、端末にだけ残す', async function () {
    opts.available = false;
    await open().award(T1);
    assert.deepEqual([server.posts, last.status, loadTrophies('a')], [[], 'local', [T1]]);
  });
  it('閉じた後に届いた応答では、端末の保存を書き換えない', async function () {
    server.items = [T1];
    var s = open(), p = s.sync();
    s.close();
    await p;
    assert.deepEqual(loadTrophies('a'), []);
  });
  it('同期を終えた後に別のタブで増えた未送信分も、次の同期で送る', async function () {
    var s = open();
    await s.sync();
    saveTrophies('a', [T3]);
    await s.sync();
    assert.deepEqual([server.posts.map(function (t) { return t.ms; }), last.list.length, last.status], [['ジム'], 1, 'synced']);
  });
  it('別のタブで増えた分を消さない', async function () {
    opts.available = false;
    var s = open();
    saveTrophies('a', [T3]);
    assert.deepEqual([s.has(T3), s.has(T1)], [true, false]);
    await s.award(T1);
    assert.equal(s.has(T1), true);
    assert.equal(loadTrophies('a').length, 2);
  });
});
