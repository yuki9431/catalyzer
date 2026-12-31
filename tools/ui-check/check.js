import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, InfraError } from './cdp.js';
import { listen } from './server.js';
import { SCREENS, THEMES, shotsOf } from './screens.js';
import { shardOf } from './shard.js';
import { determinismSource, clockSource } from './page-determinism.js';
import { GUIDE_SEEN_KEY } from '../../static/lib/guide.js';
import { GUIDE_TOURS } from '../../static/lib/guide-text.js';

var HERE = path.dirname(fileURLToPath(import.meta.url));
var ACTUAL = path.resolve(HERE, '../../tmp/ui-check/actual');
var CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
var TOTAL_TIMEOUT = Number(process.env.UI_CHECK_TIMEOUT_MS) || 300000;
var WAIT_MS = 10000, NAV_MS = 15000, MAX_PX = 16384, QUIET_MS = 100;
var ONLY = process.argv.slice(2);
var START_URL = { login: '/', 'login-passkey': '/__preview/passkey-login', report: '/__preview/', 'report-passkey': '/__preview/?session=valid&passkey=registered', 'report-session': '/__preview/?session=1', 'report-session-valid': '/__preview/?session=valid', 'report-session-partial': '/__preview/?session=valid&reanalyze=partial', 'report-session-empty-error': '/__preview/?session=valid&reanalyze=error&empty=1', 'report-session-empty-busy': '/__preview/?session=valid&reanalyze=busy&empty=1', 'report-session-scraping': '/__preview/?session=valid&reanalyze=scraping', 'report-session-empty-refreshing': '/__preview/?session=valid&reanalyze=busy&refreshing=1&empty=db', 'report-refreshing': '/__preview/?session=valid&refreshing=1', 'report-session-pins0': '/__preview/?session=valid&pins=0', 'report-session-pins3': '/__preview/?session=valid&pins=3', 'report-today-3': '/__preview/?today=3', 'report-today-12': '/__preview/?today=12', 'report-focus': '/__preview/?focus=8', 'report-focus-peer': '/__preview/?focus=50&peer=1', 'report-seen': '/__preview/?seen=50', 'report-guide': '/__preview/?session=valid&guide=1', 'report-legacy': '/__preview/?legacy=1', 'report-timeup': '/__preview/?timeup=1', parts: '/__preview/parts.html', 'report-focus-failed': '/__preview/?focus=14&line=14500', 'report-focus-done': '/__preview/?focus=14&session=valid', 'report-focus-many': '/__preview/?focus=50', 'report-focus-gold': '/__preview/?focus=14&line=1', 'report-focus-bronze': '/__preview/?focus=14&line=13500', 'report-session-lost': '/__preview/?session=valid&reanalyze=lost' };
var INJECT = {};
(process.env.UI_CHECK_INJECT || '').split('\n').filter(Boolean).forEach(function (s) {
  var i = s.indexOf(':');
  if (i < 0) throw new Error('UI_CHECK_INJECT は「画面id:JS」の形で書く: ' + s);
  INJECT[s.slice(0, i)] = s.slice(i + 1);
});

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// ページ内で selector+text に合致する可視要素の件数を返す式
function countExpr(sel, text) {
  return '(function(s,t){return Array.from(document.querySelectorAll(s)).filter(function(e){' +
    'return e.getClientRects().length>0&&(!t||e.textContent.indexOf(t)>=0)}).length})(' + JSON.stringify(sel) + ',' + JSON.stringify(text || null) + ')';
}

// selector+text の最初の可視要素の中心がビューポート内にあり、その点の最前面が自身か子孫かを返す式（無ければ false）
function inviewExpr(sel, text) {
  return '(function(s,t){var e=Array.from(document.querySelectorAll(s)).filter(function(e){' +
    'return e.getClientRects().length>0&&(!t||e.textContent.indexOf(t)>=0)})[0];if(!e)return false;' +
    'var r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;' +
    'if(x<0||y<0||x>innerWidth||y>innerHeight)return false;var top=document.elementFromPoint(x,y);' +
    'return !!top&&(top===e||e.contains(top))})(' + JSON.stringify(sel) + ',' + JSON.stringify(text || null) + ')';
}

// 行の可視の子が1段に並ぶか。over は子の幅+gap の合計が行の幅を超えた px(負なら余り)
function oneRowExpr(sel) {
  return '(function(s){var e=document.querySelector(s);if(!e)return{};var cs=Array.from(e.children).filter(function(c){return c.getClientRects().length>0});' +
    'var lo=1e9,hi=-1e9,w=0;cs.forEach(function(c){var r=c.getBoundingClientRect();lo=Math.min(lo,r.top);hi=Math.max(hi,r.top);w+=r.width});var g=parseFloat(getComputedStyle(e).columnGap)||0;' +
    'return{rows:hi-lo>8?2:1,over:Math.round(w+g*Math.max(0,cs.length-1)-e.clientWidth)}})(' + JSON.stringify(sel) + ')';
}

// 上部バーの下端+下部タブバーの高さ(fixed)と、タブ行の上に残る帯の高さ(band)を返す式。対象が無ければ fixed=-1
var FIXED_EXPR = '(function(){var bar=document.querySelector(\'[data-ui="topbar"]\'),tab=document.querySelector(\'[data-ui="tabbar"]\');' +
  'if(!bar||!tab)return{fixed:-1,band:0};var H=innerHeight,cl=function(v){return Math.min(Math.max(v,0),H)};' +
  'var br=bar.getBoundingClientRect(),tr=tab.getBoundingClientRect(),tl=bar.querySelector(\'[role="tablist"]\'),pt=parseFloat(getComputedStyle(bar,"::before").top)||0;' +
  'return{fixed:Math.round(cl(br.bottom)+cl(H-tr.top)),band:tl?Math.round(tl.getBoundingClientRect().top-Math.max(0,br.top+pt)):0}})()';

// 画面の左右端をまたぐ要素（横スクロールする祖先の中と、全体が画面外のものは除く）の最初の1件を返す式
var OVERFLOW_EXPR = '(function(){var W=innerWidth,all=document.body.querySelectorAll("*");' +
  'for(var i=0;i<all.length;i++){var e=all[i],r=e.getBoundingClientRect();if(r.width<1||r.height<1)continue;' +
  'if(!((r.left<-1&&r.right>0)||(r.right>W+1&&r.left<W)))continue;if(getComputedStyle(e).visibility==="hidden")continue;' +
  'for(var p=e.parentElement;p&&p!==document.body;p=p.parentElement){if(getComputedStyle(p).overflowX!=="visible")break}' +
  'if(p&&p!==document.body)continue;' +
  'return e.tagName.toLowerCase()+(e.className&&typeof e.className==="string"?"."+e.className.trim().split(/\\s+/).join("."):"")+" (x "+Math.round(r.left)+"〜"+Math.round(r.right)+", 画面幅 "+W+")"}' +
  'return null})()';

// 表示中の全テキスト(::before/::after を含む)の最小 font-size が 14px 未満の最初の1件を返す式
var SMALL_TEXT_EXPR = '(function(){var all=document.body.querySelectorAll("*");for(var i=0;i<all.length;i++){var e=all[i];' +
  'if(!e.getClientRects().length)continue;var cs=getComputedStyle(e);if(cs.visibility==="hidden")continue;' +
  'var own=Array.prototype.some.call(e.childNodes,function(n){return n.nodeType===3&&n.textContent.trim()});' +
  'var px=own?parseFloat(cs.fontSize):99;["::before","::after"].forEach(function(p){var s=getComputedStyle(e,p),c=s.content;' +
  'if(c&&c!=="none"&&c!=="normal"&&c!==\'""\')px=Math.min(px,parseFloat(s.fontSize))});' +
  'if(px<14)return e.tagName.toLowerCase()+(typeof e.className==="string"&&e.className?"."+e.className.trim().split(/\\s+/).join("."):"")+" "+px+"px"}return null})()';

// DOM の変化と動きが QUIET_MS の間止まるまで待つ式。落ち着けば true、WAIT_MS を過ぎたら false。canvas の描き直しは見ない
var QUIET_EXPR = '(function(quiet,max){return new Promise(function(r){var t,o=new MutationObserver(arm),end=setTimeout(function(){done(false)},max);' +
  'function done(v){o.disconnect();clearTimeout(t);clearTimeout(end);r(v)}' +
  'function arm(){clearTimeout(t);t=setTimeout(function(){document.getAnimations().some(function(a){return a.playState==="running"})?arm():requestAnimationFrame(function(){done(true)})},quiet)}' +
  // 大きさやスクロールの変化への反応は次の描画で起きるので、描画を待ってから数え始める
  'o.observe(document,{childList:true,subtree:true,attributes:true,characterData:true});requestAnimationFrame(function(){requestAnimationFrame(arm)})})})(' + QUIET_MS + ',' + WAIT_MS + ')';

// selector に合致する可視要素の件数と、高さ 44px 未満の要素(文字列先頭20字+高さ)を返す式
function tapExpr(sel) {
  return '(function(s){var all=Array.from(document.querySelectorAll(s)).filter(function(e){return e.getClientRects().length>0});' +
    'return{count:all.length,small:all.map(function(e){return[(e.textContent||"").trim().slice(0,20),e.getBoundingClientRect().height]}).filter(function(x){return x[1]<44}).map(function(x){return x[0]+" "+Math.round(x[1])+"px"})}})(' + JSON.stringify(sel) + ')';
}

async function runScreen(conn, origin, screen, theme) {
  var ctx = await conn.send('Target.createBrowserContext', {});
  var ctxId = ctx.browserContextId;
  var targetId = (await conn.send('Target.createTarget', { url: 'about:blank', browserContextId: ctxId })).targetId;
  var sid = (await conn.send('Target.attachToTarget', { targetId: targetId, flatten: true })).sessionId;
  var send = function (m, p, t) { return conn.send(m, p, sid, t); };
  var consoleErrors = [], external = [], dialogs = [];
  var loadWaiters = [];
  var off = conn.onEvent(function (method, p, s) {
    if (s !== sid) return;
    if (method === 'Runtime.exceptionThrown') consoleErrors.push(p.exceptionDetails.exception ? p.exceptionDetails.exception.description : p.exceptionDetails.text);
    else if (method === 'Runtime.consoleAPICalled' && p.type === 'error') consoleErrors.push(p.args.map(function (a) { return a.value !== undefined ? a.value : a.description; }).join(' '));
    else if (method === 'Log.entryAdded' && p.entry.level === 'error') consoleErrors.push(p.entry.text + (p.entry.url ? ' ' + p.entry.url : ''));
    else if (method === 'Page.javascriptDialogOpening') {
      dialogs.push(p.message);
      send('Page.handleJavaScriptDialog', { accept: false }).catch(function () {});
    } else if (method === 'Page.loadEventFired') loadWaiters.splice(0).forEach(function (f) { f(); });
    else if (method === 'Fetch.requestPaused') {
      var u = p.request.url;
      if (u === origin || u.indexOf(origin + '/') === 0) send('Fetch.continueRequest', { requestId: p.requestId }).catch(function () {});
      else if (p.resourceType === 'Image') {
        send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }],
          body: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' }).catch(function () {});
      } else {
        external.push(u);
        send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(function () {});
      }
    }
  });
  var evalJs = async function (expr, awaitPromise) {
    var r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: !!awaitPromise });
    if (r.exceptionDetails) throw new Error('評価エラー: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  };
  var waitCount = async function (sel, text, min) {
    var end = Date.now() + WAIT_MS;
    for (;;) {
      if (await evalJs(countExpr(sel, text)) >= min) return true;
      if (Date.now() > end) return false;
      await sleep(100);
    }
  };
  var fail = function (reason) { return { id: screen.id, ok: false, reason: reason }; };
  var missing = async function (list, wait) {
    for (var i = 0; i < list.length; i++) {
      var r = list[i], min = r[2] || 1;
      var ok = wait ? await waitCount(r[0], r[1], min) : (await evalJs(countExpr(r[0], r[1]))) >= min;
      if (!ok) return r[0] + (r[1] ? ' (' + r[1] + ')' : '');
    }
    return null;
  };
  try {
    await Promise.all(['Page.enable', 'Runtime.enable', 'Log.enable'].map(function (m) { return send(m); }));
    await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: determinismSource });
    var metrics = function (height) { return send('Emulation.setDeviceMetricsOverride', { width: screen.viewport.width, height: height, deviceScaleFactor: 1, mobile: false }); };
    await metrics(screen.viewport.height);
    if (screen.ops.some(function (o) { return o.pull || o.swipe || o.touchTap; })) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    // 分析から始める画面は /__preview/ を通らないので、画面の案内をここで見たことにする
    if (screen.start === 'login') await send('Page.addScriptToEvaluateOnNewDocument', { source: 'try{localStorage.setItem(' + JSON.stringify(GUIDE_SEEN_KEY) + ',' + JSON.stringify(JSON.stringify(Object.fromEntries(Object.keys(GUIDE_TOURS).map(function (v) { return [v, 1]; })))) + ')}catch(e){}' });
    if (screen.standalone) await send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(Navigator.prototype,'standalone',{configurable:true,get:function(){return true}})" });
    if (screen.clock) {
      if (Number.isNaN(Date.parse(screen.clock))) throw new InfraError('不正な clock: ' + screen.clock);
      await send('Page.addScriptToEvaluateOnNewDocument', { source: clockSource(screen.clock) });
    }
    await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' });
    await send('Emulation.setLocaleOverride', { locale: 'ja-JP' });
    // 動き続ける演出があるとどの瞬間が写るか決まらないので、動きを減らす設定で撮る画面がある
    var motion = screen.reducedMotion ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [];
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }].concat(motion) });

    if (!START_URL[screen.start]) throw new InfraError('未知の start: ' + screen.start);
    var loaded = new Promise(function (resolve, reject) {
      loadWaiters.push(resolve);
      setTimeout(function () { reject(new InfraError('ナビゲーションタイムアウト')); }, NAV_MS).unref();
    });
    await send('Page.navigate', { url: origin + START_URL[screen.start] });
    await loaded;
    if (screen.start.startsWith('report')) {
      var navEnd = Date.now() + NAV_MS;
      for (;;) {
        try { if (await evalJs('location.pathname==="/"&&document.readyState==="complete"')) break; } catch (e) { if (e instanceof InfraError) throw e; }
        if (Date.now() > navEnd) throw new InfraError('ナビゲーションタイムアウト(/ への遷移)');
        await sleep(100);
      }
    }

    var waitDepth = async function (cond) {
      for (var end = Date.now() + WAIT_MS; !(await evalJs('((history.state&&history.state.layerDepth)||0)' + cond));) {
        if (Date.now() > end) return false;
        await sleep(50);
      }
      return true;
    };
    for (var i = 0; i < screen.ops.length; i++) {
      var op = screen.ops[i], kind = Object.keys(op)[0], a = op[kind];
      if (!['click', 'type', 'scroll', 'wait', 'reload', 'scrollBy', 'pull', 'swipe', 'touchTap', 'release', 'absentNow', 'waitGone', 'colorScheme', 'key', 'resume', 'back', 'layerDepth', 'pause'].includes(kind)) throw new InfraError('未知の操作: ' + kind);
      if ((kind === 'scrollBy' || kind === 'pull') && typeof a[0] !== 'number') throw new InfraError(kind + ' の第1引数は数値');
      if (kind === 'waitGone') {
        for (var goneEnd = Date.now() + WAIT_MS; await evalJs(countExpr(a[0], a[1] || null));) {
          if (Date.now() > goneEnd) return fail('消えない要素 ' + a[0] + (a[1] ? ' (' + a[1] + ')' : ''));
          await new Promise(function (r) { setTimeout(r, 50); });
        }
        continue;
      }
      if (kind === 'key') {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: a[0], code: a[0] });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: a[0], code: a[0] });
        await evalJs('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(r)})})', true);
        continue;
      }
      if (kind === 'resume') {
        if (!screen.clock) throw new InfraError('resume には clock が要る');
        var pulls = function () { return evalJs('performance.getEntriesByType("resource").filter(function(e){return e.name.indexOf("/matches?after=")>=0&&e.responseEnd>0}).length'); };
        var resEnd = Date.now() + WAIT_MS, before;
        while (!(before = await pulls())) {
          if (Date.now() > resEnd) return fail('起動時の取り込みが無い');
          await sleep(50);
        }
        await evalJs('document.cookie="preview_imported=1; path=/";window.__advanceClock(' + a[0] + ')');
        // 起動時の取り込みの保存・再描画が終わるまでは飛ばされるので、次の取り込みが走るまで送り直す
        resEnd = Date.now() + WAIT_MS;
        while ((await pulls()) === before) {
          if (Date.now() > resEnd) return fail('前面に戻しても取り込みが走らない');
          await evalJs('document.dispatchEvent(new Event("visibilitychange"))');
          await sleep(100);
        }
        continue;
      }
      // 遅れて出る部品が「出ない」ことは、その遅れより長く待たないと確かめられない
      if (kind === 'pause') { await sleep(a[0]); continue; }
      if (kind === 'layerDepth') {
        if (!(await waitDepth('===' + Number(a[0])))) return fail('層の履歴が ' + a[0] + ' 件にならない');
        continue;
      }
      if (kind === 'back') {
        // 履歴への反映は描画の後なので、積まれるのを待ってから戻る
        if (!(await waitDepth('>0'))) return fail('戻る操作の前に層の履歴が積まれない');
        await evalJs('new Promise(function(r){addEventListener("popstate",function(){requestAnimationFrame(function(){requestAnimationFrame(r)})},{once:true});setTimeout(r,' + WAIT_MS + ');history.back()})', true);
        continue;
      }
      if (kind === 'absentNow') {
        if (await evalJs(countExpr(a[0], null))) return fail('在ってはいけない要素 ' + a[0]);
        continue;
      }
      if (kind === 'colorScheme') {
        if (!THEMES.includes(a[0])) throw new InfraError('不正な colorScheme: ' + a[0]);
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: a[0] }] });
        // 配色切替だけだと上部バーの backdrop-filter 層が古いまま残り角が1階調ずれるので、再レイアウトで描き直させる
        await evalJs('var y=scrollY;document.documentElement.style.display="none";document.body.offsetHeight;document.documentElement.style.display="";scrollTo(0,y);new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(r)})})', true);
        continue;
      }
      if (kind === 'swipe') {
        // 要素の中央から横に指を滑らせて離す。a = [セレクタ, 横の移動 px]
        if (typeof a[1] !== 'number') throw new InfraError('swipe の第2引数は数値');
        if (!(await waitCount(a[0], null, 1))) return fail('必須要素なし ' + a[0]);
        var at = await evalJs('(function(){var r=document.querySelector(' + JSON.stringify(a[0]) + ').getBoundingClientRect();return [Math.round(r.left+r.width/2),Math.round(r.top+r.height/2)]})()');
        var swipeTouch = function (type, x) { return send('Input.dispatchTouchEvent', { type: type, touchPoints: type === 'touchEnd' ? [] : [{ x: x, y: at[1] }] }); };
        await swipeTouch('touchStart', at[0]);
        for (var si = 1; si <= 10; si++) await swipeTouch('touchMove', at[0] + Math.round(a[1] * si / 10));
        await swipeTouch('touchEnd', 0);
        await evalJs('new Promise(function(r){setTimeout(function(){requestAnimationFrame(function(){requestAnimationFrame(r)})},300)})', true);
        continue;
      }
      if (kind === 'touchTap') {
        // 指で1回タップする(合成の click ではなく touch → pointer → click の順に届く)。a = [セレクタ, 含むテキスト?]
        if (!(await waitCount(a[0], a[1] || null, 1))) return fail('必須要素なし ' + a[0]);
        var tp = await evalJs('(function(s,t){var e=Array.from(document.querySelectorAll(s)).filter(function(e){return e.getClientRects().length>0&&(!t||e.textContent.indexOf(t)>=0)})[0];var r=e.getBoundingClientRect();return [Math.round(r.left+r.width/2),Math.round(r.top+r.height/2)]})(' + JSON.stringify(a[0]) + ',' + JSON.stringify(a[1] || null) + ')');
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tp[0], y: tp[1] }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await evalJs('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(r)})})', true);
        continue;
      }
      if (kind === 'release') {
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await evalJs('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(r)})})', true);
        continue;
      }
      if (kind === 'scrollBy') {
        // 描画途中でページが短いと scrollBy が頭打ちになり、後から伸びても scroll が起きない。届くか高さが落ち着くまで待つ
        await evalJs('(function(n,ms){var end=Date.now()+ms,h=-1,since=0;return new Promise(function(r){(function f(){var d=document.documentElement;' +
          'if(d.scrollHeight!==h){h=d.scrollHeight;since=Date.now()}' +
          'if(h-innerHeight>=scrollY+n||Date.now()-since>=500||Date.now()>end)return r();setTimeout(f,50)})()})})(' + a[0] + ',' + WAIT_MS + ')' +
          '.then(function(){window.scrollBy(0,' + a[0] + ');return new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(r)})})})', true);
        continue;
      }
      if (kind === 'pull') {
        var tx = Math.round(screen.viewport.width / 2);
        var touch = function (type, y) { return send('Input.dispatchTouchEvent', { type: type, touchPoints: type === 'touchEnd' ? [] : [{ x: tx, y: y }] }); };
        await touch('touchStart', 300);
        for (var pi = 1; pi <= 10; pi++) await touch('touchMove', 300 + Math.round(a[0] * pi / 10));
        if (a[1] === 'release') await touch('touchEnd', 0);
        await evalJs('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(r)})})', true);
        continue;
      }
      if (kind === 'reload') {
        var reloaded = new Promise(function (resolve, reject) {
          loadWaiters.push(resolve);
          setTimeout(function () { reject(new InfraError('再読み込みタイムアウト')); }, NAV_MS).unref();
        });
        await send('Page.reload', {});
        await reloaded;
        continue;
      }
      if (!(await waitCount(a[0], kind === 'click' || kind === 'wait' ? a[1] : null, 1))) {
        // CI でだけ起きる待ち切れの切り分け用に、その時点のスクロール位置を添える
        var at = await evalJs('"scrollY "+Math.round(scrollY)+" / 高さ "+(document.documentElement.scrollHeight-innerHeight)');
        return fail('必須要素なし ' + a[0] + ' (' + at + ')');
      }
      if (kind === 'wait') {
        // 閉じる処理(外側クリック・Esc)の登録は描画の後なので、要素が出た直後に操作すると取りこぼす
        await evalJs('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(function(){setTimeout(r,0)})})})', true);
        continue;
      }
      if (kind === 'scroll') {
        await evalJs('Array.from(document.querySelectorAll(' + JSON.stringify(a[0]) + ')).filter(function(e){return e.getClientRects().length>0})[0].scrollIntoView({block:"center"})');
      } else if (kind === 'click') {
        await evalJs('(function(s,t){var e=Array.from(document.querySelectorAll(s)).filter(function(e){return e.getClientRects().length>0&&(!t||e.textContent.indexOf(t)>=0)})[0];e.click()})(' + JSON.stringify(a[0]) + ',' + JSON.stringify(a[1] || null) + ')');
      } else {
        await evalJs('(function(s,v){var e=document.querySelector(s);e.value=v;e.dispatchEvent(new Event("input",{bubbles:true}))})(' + JSON.stringify(a[0]) + ',' + JSON.stringify(a[1]) + ')');
      }
    }

    var m = await missing(screen.required, true);
    if (m) return fail('必須要素なし ' + m);
    if (INJECT[screen.id]) await evalJs(INJECT[screen.id]);
    m = await missing(screen.required, false);
    if (m) return fail('必須要素なし ' + m);

    var inview = screen.inview || [];
    for (var vi = 0; vi < inview.length; vi++) {
      if (!(await evalJs(inviewExpr(inview[vi][0], inview[vi][1])))) return fail('画面内に見えない ' + inview[vi][0] + (inview[vi][1] ? ' (' + inview[vi][1] + ')' : ''));
    }

    var outview = screen.outview || [];
    for (var oi = 0; oi < outview.length; oi++) {
      if (!(await evalJs(countExpr(outview[oi][0], outview[oi][1])))) return fail('outview の対象なし ' + outview[oi][0]);
      if (await evalJs(inviewExpr(outview[oi][0], outview[oi][1]))) return fail('画面内に見える ' + outview[oi][0] + (outview[oi][1] ? ' (' + outview[oi][1] + ')' : ''));
    }
    var absent = screen.absent || [];
    for (var ai = 0; ai < absent.length; ai++) {
      if (await evalJs(countExpr(absent[ai][0], absent[ai][1]))) return fail('在ってはいけない要素 ' + absent[ai][0] + (absent[ai][1] ? ' (' + absent[ai][1] + ')' : ''));
    }
    var oneRow = screen.oneRow || [];
    for (var ri = 0; ri < oneRow.length; ri++) {
      var row = await evalJs(oneRowExpr(oneRow[ri]));
      if (row.over == null) return fail('oneRow の対象なし ' + oneRow[ri]);
      if (row.rows > 1) return fail('1段に収まらない ' + oneRow[ri] + ' (はみ出し ' + row.over + 'px)');
    }
    var note = '';
    if (screen.fixedMax != null) {
      var fx = await evalJs(FIXED_EXPR);
      if (fx.fixed < 0) return fail('固定高さの対象なし');
      if (fx.band > 0) return fail('上部バーの帯 ' + fx.band + 'px(タブ行の上)');
      if (fx.fixed > screen.fixedMax) return fail('固定高さ ' + fx.fixed + 'px が上限 ' + screen.fixedMax + 'px を超える');
      note = '固定 ' + fx.fixed + 'px 帯 0px';
    }

    await evalJs('Promise.race([new Promise(function(r){setTimeout(r,5000)}),Promise.all([document.fonts.ready].concat(Array.from(document.images).map(function(i){i.loading="eager";return i.complete?1:new Promise(function(r){i.onload=i.onerror=r})})))]).then(function(){' + (screen.keepScroll ? '' : 'window.scrollTo(0,0);') + 'return new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(r)})})})', true);

    var shot = async function () {
      var p = { format: 'png' };
      if (!screen.full) return Buffer.from((await send('Page.captureScreenshot', p)).data, 'base64');
      var h = await evalJs('Math.max(document.documentElement.scrollHeight,document.body.scrollHeight)');
      if (h > MAX_PX) throw new Error('高さ ' + h + 'px が上限 ' + MAX_PX + ' を超える');
      // ビューポートを全高に広げて撮る。固定要素(下部タブバー)が画面途中に写り込むのを防ぐ
      await metrics(h);
      try {
        // 高さを変えるとグラフなどが描き直される
        if (!(await evalJs(QUIET_EXPR, true))) throw new Error('画面が落ち着かない');
        p.clip = { x: 0, y: 0, width: screen.viewport.width, height: h, scale: 1 };
        return Buffer.from((await send('Page.captureScreenshot', p)).data, 'base64');
      } finally {
        await metrics(screen.viewport.height);
      }
    };
    if (!(await evalJs(QUIET_EXPR, true))) return fail('画面が落ち着かない');
    var png = await shot();

    fs.mkdirSync(ACTUAL, { recursive: true });
    fs.writeFileSync(path.join(ACTUAL, screen.id + '-' + theme + '.png'), png);
    if (external.length) return fail('外部リクエスト ' + external[0]);
    if (dialogs.length) return fail('ダイアログ ' + dialogs[0]);
    // 4xx 応答はブラウザが console エラーに出す。応答自体が画面の主題のとき(合言葉誤りの 403 等)だけ screen.expectConsole で許す
    consoleErrors = consoleErrors.filter(function (e) { return !(screen.expectConsole || []).some(function (x) { return String(e).includes(x); }); });
    if (consoleErrors.length) return fail('console エラー ' + consoleErrors[0]);
    var overflow = await evalJs(OVERFLOW_EXPR);
    if (overflow) return fail('画面の左右にはみ出し ' + overflow);
    var small = await evalJs(SMALL_TEXT_EXPR);
    if (small) return fail('14px 未満の文字 ' + small);
    var taps = screen.tap || [];
    for (var ti = 0; ti < taps.length; ti++) {
      var tapRes = await evalJs(tapExpr(taps[ti]));
      if (!tapRes.count) return fail('タップ領域の対象なし ' + taps[ti]);
      if (tapRes.small.length) return fail(tapRes.small.map(function (x) { return 'タップ領域 44px 未満 ' + taps[ti] + ' ' + x; }).join(' / '));
    }

    return { id: screen.id, ok: true, note: note };
  } finally {
    off();
    await conn.send('Target.disposeBrowserContext', { browserContextId: ctxId }).catch(function () {});
  }
}

async function main() {
  var known = SCREENS.map(function (s) { return s.id; });
  var unknown = ONLY.concat(Object.keys(INJECT)).filter(function (id) { return !known.includes(id); });
  if (unknown.length) throw new InfraError('存在しない画面 id: ' + unknown.join(', '));
  var shots = shardOf(shotsOf(SCREENS.filter(function (s) { return !ONLY.length || ONLY.includes(s.id); })), process.env.UI_CHECK_SHARD);
  if (!shots.length) throw new InfraError('対象の画面が0件');
  var userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalyzer-ui-check-'));
  var chrome = null, srv = null;
  var cleanup = function () {
    if (chrome) chrome.kill();
    if (srv) srv.server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) {}
  };
  var timer = setTimeout(function () {
    console.log('ui-check: 全体タイムアウト ' + TOTAL_TIMEOUT + 'ms');
    cleanup();
    process.exit(2);
  }, TOTAL_TIMEOUT);
  ['SIGINT', 'SIGTERM'].forEach(function (sig) {
    process.on(sig, function () { cleanup(); process.exit(130); });
  });
  try {
    if (ONLY.length) shots.forEach(function (x) { fs.rmSync(path.join(ACTUAL, x.screen.id + '-' + x.theme + '.png'), { force: true }); });
    else fs.rmSync(ACTUAL, { recursive: true, force: true });
    srv = await listen(0);
    chrome = await launchChrome(CHROME, userDataDir);
    var origin = 'http://127.0.0.1:' + srv.port;
    var okCount = 0, total = 0;
    for (var i = 0; i < shots.length; i++) {
      var r, label = shots[i].screen.id + ' (' + shots[i].theme + ')';
      total++;
      try {
        r = await runScreen(chrome.conn, origin, shots[i].screen, shots[i].theme);
      } catch (e) {
        if (e instanceof InfraError) throw e;
        r = { ok: false, reason: e.message };
      }
      console.log(r.ok ? 'OK ' + label + (r.note ? ' ' + r.note : '') : 'FAIL ' + label + ': ' + r.reason);
      if (r.ok) okCount++;
    }
    console.log('ui-check: ' + okCount + '/' + total + ' OK');
    return okCount === total ? 0 : 1;
  } finally {
    clearTimeout(timer);
    cleanup();
  }
}

main().then(function (code) { process.exit(code); }, function (e) {
  console.log('ui-check: 基盤エラー: ' + e.message);
  process.exit(2);
});
