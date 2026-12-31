// 自動更新の純粋ロジック(取り込みの要否・差分の起点・定期取得の開始停止・状態表示の文言)。通信と描画は持たない

// 前回の取り込みからこの間隔(ms)は次の取り込みを飛ばす
export var PULL_MIN_INTERVAL_MS = 20000;

function pad2(n) { return String(n).padStart(2, '0'); }

// キャッシュ済み試合の最新日時(YYYY-MM-DD HH:MM)の1分前を /matches?after= の値にする。
// サーバーの after は厳密な「より後」なので、同じ分の未取得試合を落とさないよう1分戻す(重複は match_id で上書きされる)。空なら ''
export function diffAfterParam(matches) {
  var latest = '';
  (matches || []).forEach(function (m) {
    if (m && typeof m.date === 'string' && m.date > latest) latest = m.date;
  });
  var p = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(latest);
  if (!p) return '';
  var t = new Date(Date.UTC(+p[1], +p[2] - 1, +p[3], +p[4], +p[5]) - 60000);
  return t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate()) + ' ' + pad2(t.getUTCHours()) + ':' + pad2(t.getUTCMinutes());
}

// 分析・手動の再構築中・取り込み実行中・直前の取り込みから20秒以内は取り込まない
export function shouldPull(s) {
  if (s.busy || s.pulling) return false;
  return s.now - s.lastPullAt >= PULL_MIN_INTERVAL_MS;
}

// 表示中の画面が差分を取りに行く間隔(ms)
export var PERIODIC_PULL_MS = 3 * 60 * 1000;

// 表示中だけ一定間隔で touch なしの pull を呼ぶ。sync は表示状態が変わるたびに呼ぶ
export function createPeriodicPull(o) {
  var timer = null;
  return {
    sync: function () {
      if (o.isVisible()) {
        if (timer === null) timer = o.setInterval(function () { if (o.isVisible()) o.pull({ touch: false }); }, PERIODIC_PULL_MS);
      } else if (timer !== null) {
        o.clearInterval(timer);
        timer = null;
      }
    },
  };
}

// 取得中(refreshing)の終わりを確かめる間隔(ms)。長引いたら間を空ける
export var WATCH_MS = 5000, WATCH_SLOW_MS = 30000, WATCH_FAST_TRIES = 12;

// サーバーが公式サイトから取得している間だけ active になる。check は true(取得中)/ false(終わった)/ null(分からない)を返す。
// 分からないときは再分析を使える状態に戻す(取得中ならサーバーが 409 で断る)。onEnd(done) の done は終わったと確かめられたか
export function createRefreshWatch(o) {
  var active = false, timer = null, tries = 0, gen = 0, subs = new Set();
  function set(v) { active = v; subs.forEach(function (fn) { fn(v); }); }
  function schedule() { timer = o.setTimeout(tick, tries < WATCH_FAST_TRIES ? WATCH_MS : WATCH_SLOW_MS); }
  function stop() {
    gen++;
    o.clearTimeout(timer);
    if (active) set(false);
  }
  function tick() {
    if (!o.isVisible()) { schedule(); return; }
    tries++;
    var g = gen;
    o.check().then(function (refreshing) {
      if (g !== gen) return;
      if (refreshing === true) { schedule(); return; }
      stop();
      o.onEnd(refreshing === false);
    });
  }
  return {
    active: function () { return active; },
    start: function () {
      if (active) return;
      tries = 0;
      set(true);
      schedule();
    },
    stop: stop,
    subscribe: function (fn) { subs.add(fn); return function () { subs.delete(fn); }; },
  };
}

var STOP_REASONS = {
  session_expired: 'ログイン状態の期限が切れたため停止しています。再度ログインしてください',
  access_denied: 'ガンダムモバイルにアクセスを拒否されたため停止しています',
  no_session: '保存されたログイン状態が無いため停止しています',
  error: '取り込みの失敗が続いたため停止しています',
};

function hhmm(t) { return pad2(t.getHours()) + ':' + pad2(t.getMinutes()); }

// infra/app の Scheduler の schedule(JST)と揃える
var ACTIVE_HOURS = '10:00〜翌1:00';

// GET /auto-refresh の応答を、状態行の { aside, sub } にする。lastImportedAt はこの端末で最後に差分を保存できた時刻(ms、0 は未取得)
export function describeStatus(st, lastImportedAt) {
  if (!st || !st.available) return { aside: '利用不可', sub: '現在この機能は使えません' };
  var last = lastImportedAt ? '最終取り込み ' + hhmm(new Date(lastImportedAt)) : '';
  if (!st.enabled || st.status === 'off') return { aside: '無効', sub: 'ガンダムモバイルの新しい試合を自動で取り込みます(' + ACTIVE_HOURS + ')' };
  if (st.status === 'stopped') return { aside: '停止中', sub: STOP_REASONS[st.reason] || '問題が起きたため停止しています' };
  if (st.status === 'idle') return { aside: '有効', sub: ['休止中。' + ACTIVE_HOURS + 'にアプリを開くと再開します', last].filter(Boolean).join(' / ') };
  return { aside: '有効', sub: [ACTIVE_HOURS + 'に約5分ごとに新しい試合を取り込みます。アプリを開いてから約10分で休み、開き直すと再開します', last].filter(Boolean).join(' / ') };
}

var ERROR_MESSAGES = {
  400: '合言葉が長すぎます。',
  401: 'ログイン状態を保持していません。「ログイン状態を保持する」を選んでログインし直してください。',
  403: '合言葉が違います。',
  409: '自動更新にはログイン状態の保持が必要です。「ログイン状態を保持する」を選んでログインし直してください。',
  429: '合言葉の試行回数の上限に達しました。しばらく時間をおいてから再度お試しください。',
  503: '自動更新は現在利用できません。',
};

// HTTP ステータス(0=通信失敗)を、画面に出す事実の文にする
export function errorMessage(status) {
  return ERROR_MESSAGES[status] || '自動更新の操作に失敗しました。時間をおいて再度お試しください。';
}
