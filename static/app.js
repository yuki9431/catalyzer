import { html, render } from './htm-preact-standalone.js';
import { loadMatchesFromDB, saveMatchesToDB, replaceMatchesForUser, clearAllMatches, needsRebuild } from './lib/db.js';
import { FOCUS_KEY } from './components/report/action-plan.js';
import { CLASS_RECORD_KEY, Report, Skeleton } from './components/report/report.js';
import { VIEW_KEY } from './components/shell.js';
import { TAB_SEEN_KEY } from './lib/tabseen.js';
import { diffAfterParam, shouldPull, createPeriodicPull, createRefreshWatch } from './lib/autorefresh.js';
import { Notice } from './components/parts.js';
import { progressView } from './lib/progress.js';
import { createRunLock } from './lib/runlock.js';
import { navigationType, isStandalone, shouldReanalyzeOnReload } from './lib/launch.js';
import { userKeyOf } from './lib/userkey.js';
import { registerNotice, logoutRevokeNotice } from './lib/passkey.js';
// 起動時は常にホーム。再分析での再マウントは保存した画面に戻す
try { localStorage.setItem(VIEW_KEY, 'home'); } catch (e) {}

// ホーム画面アプリのときだけ自前の引っ張り再分析を使う(ブラウザのタブは標準の再読み込みが再分析の経路)
var STANDALONE = isStandalone({ standalone: navigator.standalone, matchMedia: window.matchMedia ? function (q) { return window.matchMedia(q); } : null });
if (STANDALONE) document.documentElement.setAttribute('data-standalone', '');

// --- Constants ---
var STATUS_MESSAGES = {
  pending: '準備中...',
  refreshing: '最新データを取得中...',
  scraping: '戦績を取得中...（数分かかります）',
  analyzing: '分析中...',
  rebuilding: 'データを再取得中...',
  done: '完了',
  error: 'エラーが発生しました',
};

// 全件再構築に失敗したときの再試行抑止期間。サーバー異常や0件応答のたびに
// 毎起動で/matches(=Firestore全件読み取り)を叩き続けるのを防ぐ。
var REBUILD_BACKOFF_MS = 6 * 60 * 60 * 1000;
var REBUILD_BACKOFF_KEY = 'catalyzer_rebuild_backoff_until';

// 再読み込みでの再分析の連続起動を抑える。この端末で直近に分析を始めた/終えた時刻
var ANALYSIS_STARTED_KEY = 'catalyzer_analysis_started_at';
var ANALYSIS_FINISHED_KEY = 'catalyzer_analysis_finished_at';
function markAnalysis(key) {
  try { localStorage.setItem(key, String(Date.now())); } catch (e) {}
}
function readMark(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}

// 実行中の分析ジョブID。ログアウト時にこのジョブのスクレイピングを中断し、ポーリングを停止するために使う
var activeJobId = null;

// 分析の多重起動ロック。activeJobId は POST の応答後にしか入らないため、それより前の二重起動をここで防ぐ
var analysis = createRunLock();
// ログアウトで進める。進んだ後に終わった分析・取り込みは、保存も描画も次の分析の表示の片付けもしない(#503・#512)
var runGen = 0;
function loggedOutSince(gen) { return function () { return gen !== runGen; }; }
var loggingOut = false;
// ログアウトの後半が、その間に始めた分析の画面と試合を消すため、処理中は新しい分析を始めない
function analysisBusy() { return loggingOut || analysis.busy() || activeJobId !== null; }

// 自動更新(サーバーが定期取得した試合)の取り込み。起動時・前面復帰時と表示中の一定間隔で差分だけ取り、直近の touch 付きの取り込みから20秒は飛ばす
var lastPullAt = 0; // touch 付きの取り込みを試みた時刻(間隔制御用)
var lastImportedAt = 0; // 差分を保存できた時刻(画面表示用)
var pulling = false;

// サーバーが公式サイトから取得している間。再分析は 409 になるので、画面の再分析を止めて理由を出す(#485)
var refreshWatch = createRefreshWatch({
  setTimeout: function (fn, ms) { return setTimeout(fn, ms); },
  clearTimeout: function (id) { clearTimeout(id); },
  isVisible: function () { return document.visibilityState === 'visible'; },
  check: async function () {
    // 応答が返らないまま再分析を止め続けない
    var timeout = new Promise(function (r) { setTimeout(r, 10000, { status: 0 }); });
    var res = await Promise.race([apiCall('GET', '/auto-refresh'), timeout]);
    return res.status === 200 && res.body ? !!res.body.refreshing : null;
  },
  onEnd: function (done) {
    hideRefreshingNotice();
    if (done) pullAutoRefresh({ touch: false, force: true });
  },
});
function hideRefreshingNotice() {
  var el = document.getElementById('error');
  if (el && el.dataset.source === 'refreshing') hideNotice();
}

// 通知は #error に Notice を描く。tone: info(409 案内)/ warn(途中保存)/ error(失敗)。source は再取得由来の表示だけを消すための目印
function showNotice(tone, message, action, source) {
  var el = document.getElementById('error');
  if (!el) return;
  render(html`<${Notice} tone=${tone} action=${action}>${message}</${Notice}>`, el);
  el.style.display = 'block';
  if (source) el.dataset.source = source; else delete el.dataset.source;
}

function hideNotice() {
  var el = document.getElementById('error');
  if (!el) return;
  render(null, el);
  el.style.display = 'none';
  delete el.dataset.source;
}

// POST の応答エラー。409(自動更新で取得中)は失敗ではなく案内として info で出す
function apiError(res, data) {
  var e = new Error(data.error);
  e.tone = res.status === 409 ? 'info' : 'error';
  return e;
}

// セッション失効の通知から入力欄へ誘導する
var LOGIN_ACTION = { label: 'ログイン', onClick: function () {
  var u = document.getElementById('username');
  if (!u) return;
  u.scrollIntoView({ block: 'center' });
  u.focus();
} };

var REANALYZE_ACTION = { label: '再分析', onClick: reAnalyze };

// 403 で途中保存になったことを伝える
function showPartialNotice() {
  showNotice('warn', 'ガンダムモバイルからアクセスが制限されたため、一部のデータのみで分析しています。時間をおいて再度実行すると続きから取得します。', REANALYZE_ACTION);
}

// ジョブのエラー。busy(自動更新で取得中)は 409 と同じく案内として info で出す
function jobError(s) {
  var e = new Error(s.error || '分析に失敗しました');
  e.tone = s.busy ? 'info' : 'error';
  return e;
}

// 分析の進み具合(バー・件数・段階リスト)を #status に描く
function showProgress(s) {
  var v = progressView(s);
  if (!v) return clearProgress();
  var wrap = document.getElementById('progressWrap');
  var fill = document.getElementById('progressFill');
  var pct = document.getElementById('progressPct');
  var bar = document.getElementById('progressBar');
  if (v.pct !== null) {
    fill.classList.remove('indeterminate');
    fill.style.width = v.pct + '%';
    pct.textContent = v.pct + '%';
    bar.setAttribute('aria-valuenow', String(v.pct));
    wrap.style.display = 'block';
  } else if (v.searching) {
    fill.classList.add('indeterminate');
    pct.textContent = '戦歴を検索中…';
    bar.removeAttribute('aria-valuenow');
    wrap.style.display = 'block';
  } else {
    fill.classList.remove('indeterminate');
    wrap.style.display = 'none';
  }
  document.getElementById('progressCount').textContent = v.count;
  render(html`<ol class="status-steps" data-ui="status-steps">${v.steps.map(function (step) {
    return html`<li key=${step.key} data-state=${step.state} aria-current=${step.state === 'now' ? 'step' : null}><span class="status-step-mark" aria-hidden="true"></span>${step.label}</li>`;
  })}</ol>`, document.getElementById('statusSteps'));
}

function clearProgress() {
  document.getElementById('progressWrap').style.display = 'none';
  render(null, document.getElementById('statusSteps'));
}

// 速報レポートの取り込み。ログアウト等で中断されたら false
async function takePrelim(jobId, s, st, loggedOut) {
  if (!(s.logged_in && s.has_preliminary_report && s.preliminary_version > st.version)) return true;
  var res = await fetch('/result/' + jobId);
  var data = await res.json();
  // fetch中にログアウトした場合、古いレポート描画やIndexedDB再作成を防ぐ
  if (activeJobId !== jobId) return false;
  if (!(data.matches && data.preliminary)) return true;
  if (data.user_key) saveMatchesToDB(data.user_key, data.matches, data.schema_version, loggedOut);
  st.version = s.preliminary_version;
  renderReport({ matches: data.matches }, data.user_key);
  st.rendered = true;
  return true;
}

function reAnalyze() {
  if (analysisBusy()) return;
  // 通知の中の「再分析」は無効にできないので、押されたら理由を出す
  if (refreshWatch.active()) { showNotice('info', '最新の試合を取得中です。終わると再分析できます。', null, 'refreshing'); return; }
  // セッション保持中はパスワード不要で再分析
  if (localStorage.getItem('catalyzer_has_session')) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    analysis.run(reanalyzeWithSession);
    return;
  }
  var u = document.getElementById('username');
  var p = document.getElementById('password');
  if (u && p && u.value && p.value) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    analysis.run(analyze);
    return;
  }
  var rep = document.getElementById('report');
  if (rep) rep.style.display = 'none';
  var lf = document.getElementById('loginForm');
  if (lf) lf.style.display = 'block';
  var t = document.getElementById('pageTitle');
  if (t) t.style.display = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function reanalyzeWithSession(auto) {
  var status = document.getElementById('status');
  var statusText = document.getElementById('statusText');
  var loggedOut = loggedOutSince(runGen);

  var cachedKey = localStorage.getItem('catalyzer_user_key');
  var usedCache = false;
  if (cachedKey) {
    try {
      var cachedMatches = await loadMatchesFromDB(cachedKey);
      if (loggedOut()) return;
      if (cachedMatches && cachedMatches.length > 0) {
        renderReport({ matches: cachedMatches }, cachedKey);
        usedCache = true;
      }
    } catch (e) {}
  }
  if (loggedOut()) return;
  if (!usedCache) showSkeleton();
  document.getElementById('loginForm').style.display = 'none';

  status.style.display = 'block';
  statusText.textContent = usedCache ? STATUS_MESSAGES.refreshing : STATUS_MESSAGES.pending;
  hideNotice();
  clearProgress();

  var st = { version: 0, rendered: false }; // 速報の状態(takePrelim が更新する)
  var expired = false; // セッション失効でログインへ戻したとき、通知に「ログイン」ボタンを付ける
  var busyNotice = false;

  try {
    var res = await fetch('/reanalyze', { method: 'POST' });
    var data = await res.json();
    if (loggedOut()) return cancelJob(data.id);

    if (data.error) {
      // レポートが無いときは止めない(案内の「再分析」が唯一の操作になる)
      if (res.status === 409 && usedCache) refreshWatch.start();
      // 再読み込みでの自動起動が lease 中の409になったときは、エラーにせず事実だけ短く出す(レポートが無ければ案内と次の操作を出す)
      if (auto && usedCache && res.status === 409) {
        busyNotice = true;
        var busyText = statusText.textContent = '自動更新で取得中のため、再分析は後で行えます';
        // 4秒の間に始まった分析の表示は消さない(分析は始めに文言を書き換える)
        setTimeout(function () { if (statusText.textContent === busyText) status.style.display = 'none'; }, 4000);
        return;
      }
      if (res.status === 401) {
        returnToLogin();
        showNotice('error', data.error, LOGIN_ACTION);
        status.style.display = 'none';
        return;
      }
      throw apiError(res, data);
    }

    var jobId = data.id;
    activeJobId = jobId;
    markAnalysis(ANALYSIS_STARTED_KEY);

    while (true) {
      await new Promise(function (r) { setTimeout(r, 3000); });
      // ログアウト等でジョブが中断/切り替わった場合はポーリングを停止する
      if (activeJobId !== jobId) return;

      var statusRes = await fetch('/status/' + jobId);
      var statusData = await statusRes.json();
      if (loggedOut()) return;

      if (statusData.error && statusData.status !== 'error') {
        throw new Error(statusData.error);
      }

      statusText.textContent = statusData.message || STATUS_MESSAGES[statusData.status] || statusData.status;

      showProgress(statusData);

      if (!(await takePrelim(jobId, statusData, st, loggedOut))) return;

      if (statusData.status === 'cancelled') return;

      if (statusData.status === 'error') {
        if (statusData.error && statusData.error.indexOf('セッション') >= 0) { returnToLogin(); expired = true; }
        throw jobError(statusData);
      }

      if (statusData.status === 'done') {
        var resultRes = await fetch('/result/' + jobId);
        var resultData = await resultRes.json();
        // fetch中にログアウトした場合、古いレポート描画やIndexedDB再作成を防ぐ
        if (activeJobId !== jobId) return;
        if (resultData.error) throw new Error(resultData.error);
        if (resultData.user_key && resultData.matches) {
          await saveMatchesToDB(resultData.user_key, resultData.matches, resultData.schema_version, loggedOut);
          if (loggedOut()) return;
        }
        clearRebuildError();
        renderReport({ matches: resultData.matches, class_record: resultData.class_record, tag_partners: resultData.tag_partners }, resultData.user_key);
        if (resultData.partial) showPartialNotice();
        break;
      }
    }
  } catch (e) {
    if (loggedOut()) return;
    var noReport = !usedCache && !st.rendered;
    // 自動更新で取得中なら待てば済むので、ログイン画面は出さない(#510)
    if (noReport && !expired) { if (e.tone === 'info') clearReport(); else showLoginForm(); }
    showNotice(e.tone || 'error', e.message, expired ? LOGIN_ACTION : noReport ? REANALYZE_ACTION : null, e.tone === 'info' && usedCache ? 'refreshing' : null);
  } finally {
    if (!loggedOut()) {
      activeJobId = null;
      markAnalysis(ANALYSIS_FINISHED_KEY); // 失敗しても記録し、再読み込みごとの再分析を防ぐ
      clearProgress();
      if (!busyNotice) status.style.display = 'none';
    }
  }
}

// 撃ちっぱなし(await しない)。/cancel が詰まっても後始末を止めない
function cancelJob(jobId) {
  if (!jobId) return;
  try { fetch('/cancel/' + jobId, { method: 'POST' }).catch(function () {}); } catch (e) {}
}

async function logout() {
  // 解除待ちの間の二重押しを防ぎ、処理中を見せる
  if (loggingOut) return;
  loggingOut = true;
  var statusEl = document.getElementById('status'), statusTextEl = document.getElementById('statusText');
  if (statusEl && statusTextEl) { statusTextEl.textContent = 'ログアウトしています...'; statusEl.style.display = 'block'; }
  try {
    // 実行中の分析ジョブがあればスクレイピングを中断し、ポーリングを停止する
    var jid = activeJobId;
    activeJobId = null;
    runGen++;
    analysis.release();
    cancelJob(jid);
    // await より先に消し、並行する取り込み・再構築の書き戻しを rebuildStale で止める
    localStorage.removeItem('catalyzer_user_key');
    localStorage.removeItem('catalyzer_has_session');
    var revoked = null;
    var delStatus = 0, delBody = null;
    try {
      var delRes = await fetch('/session', { method: 'DELETE' });
      delStatus = delRes.status;
      delBody = await delRes.json();
    } catch (e) {}
    revoked = logoutRevokeNotice(delStatus, delBody);
    try { await clearAllMatches(); } catch (e) {}
    clearUserState();

    clearProgress();
    document.getElementById('status').style.display = 'none';
    showLoginForm();
    document.getElementById('analyzeBtn').disabled = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    // ログアウトでは解除できなかった・結果が取れなかったときだけ知らせる
    if (revoked && revoked.tone === 'warn') showNotice('warn', revoked.message);
  } finally {
    loggingOut = false;
  }
}

// 設定・メモ API の共通呼び出し。通信失敗は status 0。本文(合言葉・メモ)は body だけで送り、URL・ログ・storage に載せない
async function apiCall(method, path, body) {
  try {
    var res = await fetch(path, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    var data = null;
    try { data = await res.json(); } catch (e) {}
    return { status: res.status, body: data };
  } catch (e) {
    return { status: 0, body: null };
  }
}

function hasSavedSession() { try { return !!localStorage.getItem('catalyzer_has_session'); } catch (e) { return false; } }

// 設定の操作。保持していないときは、前の人の Cookie が残っていても使わない(#826)
function sessionCall(method, path, body) {
  return hasSavedSession() ? apiCall(method, path, body) : Promise.resolve({ status: 401, body: null });
}

var AUTO_REFRESH_ACTIONS = {
  lastImportedAt: function () { return lastImportedAt; },
  load: function () { return sessionCall('GET', '/auto-refresh'); },
  set: function (enabled, passphrase) { return sessionCall('POST', '/auto-refresh', enabled ? { enabled: true, passphrase: passphrase } : { enabled: false }); },
};

// パスキーの登録状態と解除。解除の通知は呼び出し側(設定画面)が revokeNotice で作る
var sessionEpoch = 0;
var passkeyAvailable = Promise.resolve(false); // サーバーでパスキーを使えるか(initPasskeyConsent が問い合わせる)
var PASSKEY_ACTIONS = {
  epoch: function () { return sessionEpoch; },
  load: function () {
    if (hasSavedSession()) return apiCall('GET', '/passkey');
    return passkeyAvailable.then(function (ok) { return { status: 200, body: { available: ok, registered: false } }; });
  },
  remove: function () { return sessionCall('DELETE', '/passkey'); },
};

// メモ API はセッション Cookie で本人を特定するので、ログイン状態を保持していないと使えない
var NOTES_ACTIONS = {
  available: hasSavedSession,
  list: function () { return apiCall('GET', '/notes'); },
  create: function (req) { return apiCall('POST', '/notes', req); },
  update: function (id, req) { return apiCall('PUT', '/notes/' + encodeURIComponent(id), req); },
  remove: function (id) { return apiCall('DELETE', '/notes/' + encodeURIComponent(id)); },
};

// report/ は app.js を import できない(循環)ため、操作は props で渡す
var REPORT_ACTIONS = { onReanalyze: reAnalyze, refreshWatch: refreshWatch, canReanalyze: function () { return !analysisBusy(); }, pullEnabled: STANDALONE, onLogout: logout, onRebuildCache: rebuildCache, autoRefresh: AUTO_REFRESH_ACTIONS, passkey: PASSKEY_ACTIONS, notes: NOTES_ACTIONS };

function showSkeleton() {
  var reportEl = document.getElementById('report');
  reportEl.style.display = 'block';
  var pageTitle = document.getElementById('pageTitle');
  if (pageTitle) pageTitle.style.display = 'none';
  render(html`<${Skeleton} actions=${REPORT_ACTIONS} />`, reportEl);
}

function renderReport(data, userKey) {
  var reportEl = document.getElementById('report');
  reportEl.style.display = 'block';
  var pageTitle = document.getElementById('pageTitle');
  if (pageTitle) pageTitle.style.display = 'none';
  // userKey が変わったら再マウントし、前ユーザーの allMatches 等の state を持ち越さない(#402)
  render(html`<${Report} key=${userKey} data=${data} userKey=${userKey} actions=${REPORT_ACTIONS} />`, reportEl);

  try {
    if (userKey) localStorage.setItem('catalyzer_user_key', userKey);
  } catch (e) {}
}

// 再構築のバックオフ期限を読み書きする。localStorageが使えない環境では
// 抑止を諦めて通常どおり再構築を試みる（機能自体は動く方に倒す）。
function rebuildBackoffActive() {
  try {
    var until = parseInt(localStorage.getItem(REBUILD_BACKOFF_KEY), 10);
    return until > Date.now();
  } catch (e) {
    return false;
  }
}

function setRebuildBackoff(active) {
  try {
    if (active) localStorage.setItem(REBUILD_BACKOFF_KEY, String(Date.now() + REBUILD_BACKOFF_MS));
    else localStorage.removeItem(REBUILD_BACKOFF_KEY);
  } catch (e) {}
}

// ユーザーに紐づく画面状態を消す。ログアウトとセッション失効で同じ基準にする(#520)
function clearUserState() {
  refreshWatch.stop();
  [
    'catalyzer_user_key', 'catalyzer_has_session', ANALYSIS_STARTED_KEY, ANALYSIS_FINISHED_KEY,
    CLASS_RECORD_KEY, FOCUS_KEY, VIEW_KEY, TAB_SEEN_KEY,
  ].forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
  try { sessionStorage.removeItem('catalyzer_cred'); } catch (e) {}
}

// レポート(スケルトン)を片付けてログイン画面を出す。pageTitle(ロゴ)を復帰させ、その safe-area で上端の被りを防ぐ
function showLoginForm() {
  clearReport();
  var lf = document.getElementById('loginForm');
  if (lf) lf.style.display = 'block';
}

function clearReport() {
  var rep = document.getElementById('report');
  if (rep) { render(null, rep); rep.style.display = 'none'; }
  var t = document.getElementById('pageTitle');
  if (t) t.style.display = '';
}

// セッション失効時にログイン画面へ戻す
function returnToLogin() {
  clearUserState();
  showLoginForm();
}

// 分析中・ユーザーが替わったら IndexedDB への反映を見送る(全件の再構築と自動更新の取り込みで共通)
function rebuildStale(userKey) {
  var current = null;
  try { current = localStorage.getItem('catalyzer_user_key'); } catch (e) {}
  return activeJobId !== null || current !== userKey;
}

// IndexedDB を /matches の全件で置き換える。成功で true、失敗・0件は false、セッション無しは 'unauthorized'(いずれもバックオフ)、反映を見送ったら null
async function rebuildCacheFromServer(userKey) {
  if (rebuildStale(userKey)) return null;
  var loggedOut = loggedOutSince(runGen);
  var statusText = document.getElementById('statusText');
  var status = document.getElementById('status');
  // 分析のロック内でだけ走るので、表示中なのは自動更新の案内だけ。書き換えてよい
  status.style.display = 'block';
  statusText.textContent = STATUS_MESSAGES.rebuilding;
  try {
    var res = await fetch('/matches');
    if (loggedOut()) return null;
    // ログイン状態を保持していない(セッションが無い)と本人の全件は取れない
    if (res.status === 401) {
      setRebuildBackoff(true);
      // セッションを保持していた人の 401 は失効なので、前ユーザーのレポートを残さない
      if (localStorage.getItem('catalyzer_has_session')) returnToLogin();
      return 'unauthorized';
    }
    var data = await res.json();
    if (loggedOut()) return null;
    // 空配列(0件)はサーバー側の異常応答の可能性があるため再構築せず既存キャッシュを温存する
    if (!res.ok || !data.matches || !data.matches.length) {
      setRebuildBackoff(true);
      return false;
    }
    if (rebuildStale(userKey)) return null;
    // Cookie の本人がローカルのユーザーと違う(ログアウトを経ない再ログインの残り)=本人のセッションが無い
    if (data.user_key !== userKey) {
      setRebuildBackoff(true);
      return 'unauthorized';
    }
    await replaceMatchesForUser(userKey, data.matches, data.schema_version, loggedOut);
    if (loggedOut()) return null;
    setRebuildBackoff(false);
    renderReport({ matches: data.matches }, userKey);
    return true;
  } catch (e) {
    if (loggedOut()) return null;
    setRebuildBackoff(true);
    throw e;
  } finally {
    if (!loggedOut()) status.style.display = 'none';
  }
}

// その他画面の「試合データを取得し直す」から呼ばれる明示操作版。確認は画面内で済んでいる。
// 明示操作なのでバックオフ中でも実行し、失敗はエラー表示でユーザーに伝える。
var rebuildingCache = false;
async function rebuildCache() {
  // 画面内確認は再タップできるため、実行中の二重起動を防ぐ
  if (rebuildingCache) return;
  var userKey = null;
  try { userKey = localStorage.getItem('catalyzer_user_key'); } catch (e) {}
  var error = document.getElementById('error');
  // ユーザーキーが無い(初回分析中・セッション失効)。既に出ている失効メッセージは上書きしない
  if (!userKey) {
    if (!error || error.style.display !== 'block') showRebuildError('分析が終わってから実行してください。');
    return;
  }

  // 分析と並行して取得・IndexedDB 書き込みをしない(#486)。ロックを取るので再構築中は分析も始まらない
  if (analysisBusy()) { showRebuildError('分析が終わってから実行してください。'); return; }

  hideNotice();
  var loggedOut = loggedOutSince(runGen);
  var rebuilt = false;
  rebuildingCache = true;
  try {
    await analysis.run(async function () { rebuilt = await rebuildCacheFromServer(userKey); });
  } catch (e) {
  } finally {
    rebuildingCache = false;
  }
  // ログアウト後なら案内しない。再ログインでキーが戻るため、キーの有無だけでは見分けられない
  if (loggedOut()) return;
  if (rebuilt === null) { if (localStorage.getItem('catalyzer_user_key')) showRebuildError('分析が終わってから実行してください。'); }
  else if (rebuilt === 'unauthorized') showRebuildError('ログイン状態を保持していないため取得し直せません。再分析してください。');
  else if (!rebuilt) showRebuildError('試合データの再取得に失敗しました。時間をおいて再度お試しください。');
}

function showRebuildError(message) {
  showNotice('error', message, null, 'rebuild');
}

// 分析完了時、再取得由来の表示だけを消す(partial 警告などは各経路が上書きする)
function clearRebuildError() {
  var error = document.getElementById('error');
  if (error && error.dataset.source === 'rebuild') hideNotice();
}

// パスワードでの分析を始めた回数。起動時の /session が遅れて届いたとき、新しい人の画面を消さないために見る(#822)
var passwordRuns = 0;
async function analyze() {
  var username = document.getElementById('username').value;
  var password = document.getElementById('password').value;
  var btn = document.getElementById('analyzeBtn');
  var status = document.getElementById('status');
  var statusText = document.getElementById('statusText');
  var reportEl = document.getElementById('report');
  var loggedOut = loggedOutSince(runGen);

  if (!username || !password) {
    showNotice('error', 'メールアドレスとパスワードを入力してください。');
    return;
  }
  passwordRuns++;

  btn.disabled = true;
  status.style.display = 'block';
  statusText.textContent = STATUS_MESSAGES.pending;
  hideNotice();
  clearProgress();
  reportEl.style.display = 'none';
  render(null, reportEl);

  var pageTitle = document.getElementById('pageTitle');
  if (pageTitle) pageTitle.style.display = '';

  document.getElementById('loginForm').style.display = 'none';
  var st = { version: 0, rendered: false }; // 速報の状態(takePrelim が更新する)

  var cachedKey = localStorage.getItem('catalyzer_user_key');
  var usedCache = false;
  // 別ユーザーがログインしたときに前ユーザーのキャッシュを出さない(#402)
  if (cachedKey && cachedKey === await userKeyOf(username)) {
    try {
      var cachedMatches = await loadMatchesFromDB(cachedKey);
      if (loggedOut()) return;
      if (cachedMatches && cachedMatches.length > 0) {
        renderReport({ matches: cachedMatches }, cachedKey);
        statusText.textContent = STATUS_MESSAGES.refreshing;
        usedCache = true;
      }
    } catch (e) {}
  }
  if (loggedOut()) return;
  if (!usedCache) showSkeleton();

  try {
    var rememberEl = document.getElementById('remember');
    var remember = rememberEl ? rememberEl.checked : false;

    var res = await fetch('/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username, password: password, remember: remember, passkey: passkeyChecked() }),
    });

    var data = await res.json();
    if (loggedOut()) return cancelJob(data.id);
    if (data.error) {
      throw apiError(res, data);
    }

    var jobId = data.id;
    activeJobId = jobId;
    markAnalysis(ANALYSIS_STARTED_KEY);

    while (true) {
      await new Promise(function (r) { setTimeout(r, 3000); });
      // ログアウト等でジョブが中断/切り替わった場合はポーリングを停止する
      if (activeJobId !== jobId) return;

      var statusRes = await fetch('/status/' + jobId);
      var statusData = await statusRes.json();
      if (loggedOut()) return;

      if (statusData.error && statusData.status !== 'error') {
        throw new Error(statusData.error);
      }

      // 前の人の印が残ると、再分析やメモが前の人の Cookie で動く。セッションを保存できたら完了時に付け直す
      if (statusData.logged_in) {
        try { localStorage.removeItem('catalyzer_has_session'); } catch (e) {}
      }

      statusText.textContent = statusData.message || STATUS_MESSAGES[statusData.status] || statusData.status;

      showProgress(statusData);

      if (!(await takePrelim(jobId, statusData, st, loggedOut))) return;

      if (statusData.status === 'cancelled') return;

      if (statusData.status === 'error') {
        throw jobError(statusData);
      }

      if (statusData.status === 'done') {
        var resultRes = await fetch('/result/' + jobId);
        var resultData = await resultRes.json();
        // fetch中にログアウトした場合、古いレポート描画やIndexedDB再作成を防ぐ
        if (activeJobId !== jobId) return;

        if (resultData.error) {
          throw new Error(resultData.error);
        }

        if (resultData.user_key && resultData.matches) {
          await saveMatchesToDB(resultData.user_key, resultData.matches, resultData.schema_version, loggedOut);
          if (loggedOut()) return;
        }
        clearRebuildError();
        // Cookie はこの応答で発行される。epoch を描画より先に進め、設定画面が登録状態を取り直せるようにする
        if (resultData.session_saved) sessionEpoch++;
        renderReport({ matches: resultData.matches, class_record: resultData.class_record, tag_partners: resultData.tag_partners }, resultData.user_key);
        st.rendered = true;
        if (resultData.session_saved) {
          try { localStorage.setItem('catalyzer_has_session', '1'); } catch (e) {}
        }
        var pkNotice = registerNotice(resultData.passkey);
        if (resultData.partial) {
          showPartialNotice();
        } else if (pkNotice) {
          showNotice(pkNotice.tone, pkNotice.message);
        }
        break;
      }
    }
  } catch (e) {
    if (loggedOut()) return;
    var busy = e.tone === 'info';
    // 入力した人の分析をやり直す。reAnalyze は前の人のセッションが残っているとそちらで動く
    showNotice(e.tone || 'error', e.message, busy ? { label: '再分析', onClick: function () { if (!analysisBusy()) analysis.run(analyze); } } : null);
    // 自動更新で取得中なら待てば済むので、ログイン画面に戻さず、出ているレポートも残す(#510)
    if (!st.rendered && !(busy && usedCache)) {
      render(null, reportEl);
      reportEl.style.display = 'none';
      if (pageTitle) pageTitle.style.display = '';
    }
    if (!busy) document.getElementById('loginForm').style.display = 'block';
  } finally {
    if (!loggedOut()) {
      activeJobId = null;
      if (jobId) markAnalysis(ANALYSIS_FINISHED_KEY);
      btn.disabled = false;
      clearProgress();
      status.style.display = 'none';
    }
  }
}

var loginForm = document.getElementById('loginForm');
if (loginForm) {
  loginForm.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!loggingOut) analysis.run(analyze);
  });
  // 資格情報はブラウザに保存しない(入力の補完はパスワードマネージャーに任せる)。以前のバージョンが残した平文を消す(#490)
  try { sessionStorage.removeItem('catalyzer_cred'); } catch (e) {}
}

// パスキー登録の同意欄。サーバーが使えるときだけ出し、ログイン状態の保持を外すと無効にする
function passkeyChecked() {
  var el = document.getElementById('passkey');
  return !!(el && !el.disabled && el.checked);
}

function syncPasskeyConsent() {
  var rem = document.getElementById('remember'), pk = document.getElementById('passkey');
  if (!rem || !pk) return;
  pk.disabled = !rem.checked;
  if (!rem.checked) pk.checked = false;
}

(function initPasskeyConsent() {
  var rem = document.getElementById('remember'), group = document.getElementById('passkeyGroup');
  if (!rem || !group) return;
  rem.addEventListener('change', syncPasskeyConsent);
  syncPasskeyConsent();
  passkeyAvailable = apiCall('GET', '/passkey').then(function (res) { return !!(res.status === 200 && res.body && res.body.available); });
  passkeyAvailable.then(function (ok) { if (ok) group.style.display = ''; });
})();

// ページロード時: IndexedDBにmatchesがあれば即時表示
(async function initSession() {
  var loggedOut = loggedOutSince(runGen);
  // 分析中かどうかでは見ない。起動時の再構築中に失効が分かったときは、画面を戻す必要がある
  function outdated() { return loggedOut() || passwordRuns > 0; }
  var cachedUserKey = null;
  var hasSession = false;
  try {
    cachedUserKey = localStorage.getItem('catalyzer_user_key');
    hasSession = !!localStorage.getItem('catalyzer_has_session');
  } catch (e) {}

  var reloadRun = hasSession && shouldReanalyzeOnReload({
    navType: navigationType(performance.getEntriesByType ? performance.getEntriesByType('navigation') : [], performance.navigation ? performance.navigation.type : undefined),
    hasSession: true, now: Date.now(), startedAt: readMark(ANALYSIS_STARTED_KEY), finishedAt: readMark(ANALYSIS_FINISHED_KEY),
  });

  var renderedFromCache = false;
  if (cachedUserKey) {
    try {
      var cachedMatches = await loadMatchesFromDB(cachedUserKey);
      if (cachedMatches && cachedMatches.length > 0) {
        renderReport({ matches: cachedMatches }, cachedUserKey);
        renderedFromCache = true;
      }
    } catch (e) {}
  }

  // キャッシュのスキーマバージョンをサーバーの現行版と非ブロッキングで照合し、
  // 不一致なら（Firestore再構築のみの）全件再取得でキャッシュを作り直す。
  // 一致時は/matchesを叩かない。取得不能(サーバー未応答等)なら判定不能として何もしない。
  // 直近の再構築が失敗している間は/schema-version(Firestore非アクセス)の照合だけ行い、
  // /matchesの再試行はバックオフ期限まで見送る。
  if (renderedFromCache) {
    fetch('/schema-version').then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d) return;
        if (!needsRebuild(cachedMatches, d.schema_version)) return;
        if (rebuildBackoffActive()) return;
        // この後の再分析が全件を今の版で保存し直すので、ロックを取り合わない。失敗したら次の起動で作り直す(#664)
        if (reloadRun) return;
        // 自動実行なので、分析中・失敗のときは黙って見送る（明示の再取得はその他画面から）
        analysis.run(function () { return rebuildCacheFromServer(cachedUserKey); }).catch(function () {});
      })
      .catch(function () {});
  }

  // キャッシュからレポートを表示したらログイン画面を隠す。
  // セッション有無に関わらず、レポートの上にログイン画面が残るのを防ぐ
  // （ログインが必要な場合は引っ張り・その他の再分析経由で reAnalyze が再表示する）。
  if (renderedFromCache && loginForm) loginForm.style.display = 'none';

  if (hasSession && !reloadRun) pullAutoRefresh();

  if (hasSession) {
    if (loginForm) loginForm.style.display = 'none';
    var hasLocalData = renderedFromCache;

    fetch('/session').then(function (r) {
      // 5xx は一時エラー。valid が無い応答を失効と扱ってログアウトさせない(#663)
      if (!r.ok) throw new Error('session: ' + r.status);
      return r.json();
    }).then(function (data) {
      if (!data.valid) {
        // キャッシュ描画済みのレポートを隠し、キーも消して次に開いた人に前ユーザーのレポートを出さない
        if (!outdated()) returnToLogin();
      } else if (!outdated() && (!hasLocalData || reloadRun)) {
        analysis.run(function () { return reanalyzeWithSession(true); });
      }
    }).catch(function () {
      if (loginForm && !hasLocalData && !outdated()) loginForm.style.display = 'block';
    });
  }
})();

function currentUserKey() {
  try { return localStorage.getItem('catalyzer_user_key'); } catch (e) { return null; }
}

// touch はサーバー側の自動更新の継続時間を延ばす。表示中の定期取得は延ばさない(#487)。force は20秒の間引きを飛ばす
async function pullAutoRefresh(opts) {
  var touch = !opts || opts.touch !== false;
  var userKey = currentUserKey();
  var hasSession = false;
  try { hasSession = !!localStorage.getItem('catalyzer_has_session'); } catch (e) {}
  if (!userKey || !hasSession) return;
  if (!shouldPull({ now: Date.now(), lastPullAt: opts && opts.force ? 0 : lastPullAt, busy: analysisBusy(), pulling: pulling })) return;
  pulling = true;
  var loggedOut = loggedOutSince(runGen);
  // 取得中に始まった分析・再構築とも、IndexedDB への書き込みを重ねない
  function stale() { return loggedOut() || analysis.busy() || rebuildStale(userKey); }
  // touch なしの取得で間引くと、直後の前面復帰で touch が抜ける
  if (touch) lastPullAt = Date.now();
  var refreshing;
  try {
    // ここに来るのはセッションを保持していた人だけなので、401 は失効。差分取得もしない
    if (touch) {
      var touchRes = await fetch('/auto-refresh/touch', { method: 'POST' });
      if (loggedOut()) return;
      if (touchRes.status === 401) { returnToLogin(); return; }
      if (touchRes.ok) refreshing = (await touchRes.json().catch(function () { return {}; })).refreshing;
    }
    var after = diffAfterParam(await loadMatchesFromDB(userKey));
    if (!after) return;
    // 自分の分析もサーバーでは取得中になるので、分析を始めていたら見ない。レポートが無いときも止めない(案内の「再分析」が唯一の操作になる)
    if (refreshing && !loggedOut() && !analysisBusy()) refreshWatch.start();
    if (refreshing === false) { refreshWatch.stop(); hideRefreshingNotice(); }
    var res = await fetch('/matches?after=' + encodeURIComponent(after));
    if (!res.ok) return;
    var data = await res.json();
    if (data.user_key !== userKey || !data.matches || !data.matches.length) return;
    if (stale()) return;
    await saveMatchesToDB(userKey, data.matches, data.schema_version, stale);
    if (stale()) return;
    lastImportedAt = Date.now();
    var merged = await loadMatchesFromDB(userKey);
    if (stale()) return;
    renderReport({ matches: merged }, userKey);
  } catch (e) {
    // 自動実行なので失敗は見送る(次の起動・前面復帰で再試行)
  } finally {
    pulling = false;
  }
}

var periodicPull = createPeriodicPull({
  isVisible: function () { return document.visibilityState === 'visible'; },
  setInterval: function (fn, ms) { return setInterval(fn, ms); },
  clearInterval: function (id) { clearInterval(id); },
  pull: pullAutoRefresh,
});
periodicPull.sync();

document.addEventListener('visibilitychange', function () {
  periodicPull.sync();
  if (document.visibilityState === 'visible') pullAutoRefresh();
});
