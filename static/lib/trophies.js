// ミッションのトロフィーの純粋ロジックと端末への保存。形の上限はサーバー(internal/server/trophies.go)が正。

export var TROPHY_KEY = 'catalyzer_trophies';
export var TROPHY_MATCHES = 10;   // 1回の挑戦の試合数

// 上の段階から並べる。min は10戦中の達成数
export var RANKS = [
  { key: 'gold', label: 'ゴールド', min: 10 },
  { key: 'silver', label: 'シルバー', min: 8 },
  { key: 'bronze', label: 'ブロンズ', min: 6 },
];

export function rankOf(achieved) {
  return RANKS.find(function (r) { return achieved >= r.min; }) || null;
}

// 挑戦の結果からトロフィーを作る。まだ10戦に届かないか、ブロンズに届かなければ null
export function trophyFrom(focus, ms, ev) {
  if (ev.marks.length < TROPHY_MATCHES || !rankOf(ev.achieved)) return null;
  return {
    title: focus.title, goal_key: focus.goal.key, ms: ms || '', since: focus.since,
    completed: ev.marks[TROPHY_MATCHES - 1].date, achieved: ev.achieved,
  };
}

// 同じ挑戦かどうか。サーバーの trophyID と同じ項目で比べる
export function trophyId(t) { return JSON.stringify([t.since, t.goal_key, t.ms, t.title]); }

function isTrophy(t) {
  return !!t && ['title', 'goal_key', 'ms', 'since', 'completed'].every(function (k) { return typeof t[k] === 'string'; }) && !!rankOf(t.achieved);
}

// 2つの一覧を合わせ、新しい順に並べる。同じ挑戦は先の一覧のものを残す
export function mergeTrophies(a, b) {
  var seen = {};
  return a.concat(b).filter(function (t) {
    if (!isTrophy(t) || seen[trophyId(t)]) return false;
    return (seen[trophyId(t)] = true);
  }).sort(function (x, y) { return x.completed < y.completed ? 1 : x.completed > y.completed ? -1 : 0; });
}

// list のうち saved に無いもの(サーバーへ送り直す分)
export function unsavedTrophies(list, saved) {
  var ids = {};
  saved.forEach(function (t) { ids[trophyId(t)] = true; });
  return list.filter(function (t) { return !ids[trophyId(t)]; });
}

export function countByRank(list) {
  return RANKS.map(function (r) { return { rank: r, count: list.filter(function (t) { return rankOf(t.achieved) === r; }).length }; });
}

export function loadTrophies(userKey) {
  try {
    var v = JSON.parse(localStorage.getItem(TROPHY_KEY));
    return v && v.user_key === userKey && Array.isArray(v.list) ? mergeTrophies(v.list, []) : [];
  } catch (e) { return []; }
}

export function saveTrophies(userKey, list) {
  try { localStorage.setItem(TROPHY_KEY, JSON.stringify({ user_key: userKey, list: list })); } catch (e) {}
}

// 端末とサーバーの突き合わせ。端末に必ず残し、ログイン状態を保持していればサーバーに無い分を1件ずつ送る。
// 送れなかった分は、次の sync(分析の完了時・開き直したとき・次の獲得時)で送り直す
export function createTrophyStore(userKey, api, onChange) {
  var list = loadTrophies(userKey), saved = null, refused = [], busy = false, failed = false, closed = false;
  function unsent() { return unsavedTrophies(list, saved.concat(refused)); }
  function status() {
    if (!api || !api.available()) return 'local';
    if (busy) return 'loading';
    if (saved === null) return failed ? 'error' : 'loading';
    return unsavedTrophies(list, saved).length ? 'pending' : 'synced';
  }
  function changed() { onChange({ list: list, status: status() }); }
  // 別のタブで増えた分を消さないよう、端末の保存と合わせてから書く
  function put(more) {
    list = mergeTrophies(more, mergeTrophies(list, loadTrophies(userKey)));
    saveTrophies(userKey, list);
  }
  async function exchange() {
    put([]); // 別のタブで増えた未送信分も送る
    if (saved === null) {
      var res = await api.list();
      if (closed || res.status !== 200 || !res.body || res.body.user_key !== userKey || !Array.isArray(res.body.trophies)) return;
      saved = res.body.trophies;
      put(saved);
    }
    for (var t = unsent()[0]; t; t = unsent()[0]) {
      var r = await api.add(Object.assign({ user_key: userKey }, t));
      if (closed) return;
      if (r.status === 200) saved = saved.concat([t]);
      // 何度送っても通らない(値が不正・件数の上限)
      else if (r.status === 400 || r.status === 409) refused.push(t);
      else return;
    }
  }
  function sync() {
    if (busy || closed || !userKey || !api || !api.available()) return Promise.resolve();
    busy = true;
    changed();
    return exchange().then(function () { busy = false; failed = saved === null; if (!closed) changed(); });
  }
  function award(t) {
    if (list.some(function (x) { return trophyId(x) === trophyId(t); })) return Promise.resolve();
    put([t]);
    changed();
    return sync();
  }
  return { state: function () { return { list: list, status: status() }; }, sync: sync, award: award, close: function () { closed = true; } };
}
