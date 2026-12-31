import { saveMatchesToDB } from '/lib/db.js';
import { generateMatches, classRecord, USER_KEY, SCHEMA_VERSION } from './fixture.js';
import { currentPlayDay } from '/analysis/today.js';
import { markTourSeen, resetTours } from '/lib/guide.js';
import { GUIDE_TOURS } from '/lib/guide-text.js';

var matches = generateMatches();
// ?guide=1 は画面の案内をまだ見ていない端末を再現する。他では案内を出さない
if (new URLSearchParams(location.search).get('guide') === '1') resetTours();
else Object.keys(GUIDE_TOURS).forEach(markTourSeen);
// ?today=N は最後の N 試合を今日、その前の10試合を2日前に移し、今日の成績を再現する
var todayN = Number(new URLSearchParams(location.search).get('today'));
if (todayN > 0) {
  var today = currentPlayDay(new Date());
  var d = new Date(today + 'T12:00:00'); d.setDate(d.getDate() - 2);
  var prev = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  matches.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  matches.forEach(function (m, i) {
    var day = i >= matches.length - todayN ? today : i >= matches.length - todayN - 10 ? prev : null;
    if (day) m.date = day + ' ' + (m.date.slice(11, 13) < '05' ? '20' : m.date.slice(11, 13)) + m.date.slice(13);
  });
}
// ?focus=N は後ろから N 戦を「挑戦中」の対象にする。与ダメ12500以上(&line=N で変更)のミッションで、fixture では ✗ が3戦
var focusN = Number(new URLSearchParams(location.search).get('focus'));
if (focusN > 0) {
  var sorted = matches.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  var line = Number(new URLSearchParams(location.search).get('line')) || 12500;
  var goal = { key: 'dmg_given', line: line };
  localStorage.setItem('catalyzer_focus', JSON.stringify({ user_key: USER_KEY, by_ms: { '': {
    goal: goal, title: '与ダメ' + line + '以上を取る', condition: '与ダメ' + line + '以上', peer: new URLSearchParams(location.search).get('peer') === '1', laps: 0, since: sorted[sorted.length - focusN - 1].date, win_rate_from: 50, win_rate_to: 58,
  } } }));
}
// ?legacy=1 は全試合の対戦形式と連勝数を消し、それらの記録前に取り込んだデータだけの状態を再現する(形式不明なら階級も無い)
if (new URLSearchParams(location.search).get('legacy') === '1') matches.forEach(function (m) { delete m.mode; delete m.win_streak; delete m.grade; delete m.partner_grade; delete m.opponent1_grade; delete m.opponent2_grade; delete m.region; delete m.partner_region; delete m.opponent1_region; delete m.opponent2_region; });
// ?timeup=1 は最新の試合を制限時間切れ(230秒・センチ秒の端数あり)にする
if (new URLSearchParams(location.search).get('timeup') === '1') matches.reduce(function (a, b) { return a.date > b.date ? a : b; }).game_end_sec = 230.37;
// ?empty=1 は試合のキャッシュが無い端末、?empty=db はユーザーの記録だけ残って試合が消えた端末を再現する
var emptyP = new URLSearchParams(location.search).get('empty');
if (!emptyP) await saveMatchesToDB(USER_KEY, matches, SCHEMA_VERSION);
if (emptyP !== '1') localStorage.setItem('catalyzer_user_key', USER_KEY);
localStorage.setItem('catalyzer_class_record', JSON.stringify({ user_key: USER_KEY, record: classRecord() }));
// ?session=1 はログイン保持中の端末を再現する（/session のモックは失効を返す）
if (location.search.includes('session=1')) localStorage.setItem('catalyzer_has_session', '1');
// ?session=valid は有効なセッションを持つ端末を再現する（Cookie で /session のモックが valid を返す）
if (location.search.includes('session=valid')) {
  localStorage.setItem('catalyzer_has_session', '1');
  document.cookie = 'preview_session=valid; path=/';
}
// ?refreshing=1 はサーバーが公式サイトから取得中の状態にする(Cookie でモックの /auto-refresh が返す)
if (new URLSearchParams(location.search).get('refreshing') === '1') document.cookie = 'preview_refreshing=1; path=/';
// ?pins=N はメモのピン留め件数を N 件にする(Cookie でモックの GET /notes が返す)
var pinsP = new URLSearchParams(location.search).get('pins');
if (pinsP !== null) document.cookie = 'preview_pins=' + Number(pinsP) + '; path=/';
// ?reanalyze=partial|error|busy|scraping|lost は再分析の結果を選ぶ(Cookie でモックの POST /reanalyze が返す)
var reanalyzeP = new URLSearchParams(location.search).get('reanalyze');
if (reanalyzeP) document.cookie = 'preview_reanalyze=' + encodeURIComponent(reanalyzeP) + '; path=/';
// ?passkey=registered はパスキー登録済みの状態にする(Cookie でモックの GET /passkey が返す)
var passkeyP = new URLSearchParams(location.search).get('passkey');
if (passkeyP === 'registered') document.cookie = 'preview_passkey=registered; path=/';
// ?seen=N は各タブを試合数 N の時点で見たことにし、更新の点を再現する
var seenN = Number(new URLSearchParams(location.search).get('seen'));
if (seenN > 0) localStorage.setItem('catalyzer_tab_seen', JSON.stringify({ user_key: USER_KEY, seen: { home: seenN, report: seenN, search: seenN } }));
location.replace('/');
