import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

var src = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');

// 関数宣言の本体(次のトップレベルの閉じ括弧まで)を取り出す
function body(name) {
  var m = src.match(new RegExp('function ' + name + '\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n\\}\\n'));
  assert.ok(m, name + ' が見つからない');
  return m[1];
}

describe('試合データの取得し直し(#486)', function () {
  var b = body('rebuildCache');
  it('分析中は再構築を始めない', function () {
    var guard = b.search(/if \(analysisBusy\(\)\) \{[^}]*return; \}/);
    assert.ok(guard >= 0, 'analysisBusy() で戻る判定が無い');
    assert.ok(guard < b.indexOf('rebuildCacheFromServer('), '判定が再構築の呼び出しより後にある');
  });
  it('再構築は分析の多重起動ロックの中で走る', function () {
    assert.match(b, /analysis\.run\(async function \(\) \{ rebuilt = await rebuildCacheFromServer\(userKey\); \}\)/);
  });
});

describe('起動時の自動再構築(#664)', function () {
  it('分析の多重起動ロックの中で走り、再読み込みでの再分析に譲る', function () {
    assert.match(src, /if \(reloadRun\) return;[\s\S]{0,200}analysis\.run\(function \(\) \{ return rebuildCacheFromServer\(cachedUserKey\); \}\)/);
    var calls = src.match(/rebuildCacheFromServer\(/g).length, locked = src.match(/analysis\.run\([^\n]*rebuildCacheFromServer\(/g).length;
    assert.equal(calls - 1, locked, 'ロックの外からの呼び出しがある');
  });
  it('自動更新の取り込みは、取得中に始まった分析・再構築があれば書き込まない', function () {
    var b = body('pullAutoRefresh');
    assert.match(b, /function stale\(\) \{ return loggedOut\(\) \|\| analysis\.busy\(\) \|\| rebuildStale\(userKey\); \}/);
    assert.match(b, /if \(stale\(\)\) return;\n\s+await saveMatchesToDB\(/);
  });
});

describe('ログアウト後に終わった分析(#503・#512)', function () {
  it('ログアウトは await より先に世代を進める', function () {
    var b = body('logout');
    assert.ok(b.indexOf('runGen++;') >= 0 && b.indexOf('runGen++;') < b.indexOf('await '));
  });
  it('IndexedDB への保存はすべてログアウトの判定を渡す', function () {
    var saves = src.match(/(?:saveMatchesToDB|replaceMatchesForUser)\([^\n]*\);/g);
    assert.equal(saves.length, 4);
    saves.forEach(function (c) { assert.match(c, /, (?:loggedOut|stale)\);$/, c); });
  });
  it('応答を待つ間にログアウトしたら、進捗・ログイン画面・再試行の抑止に触らない', function () {
    assert.match(body('waitForResult'), /await requestJSON\('\/status\/' \+ jobId\);\n[^\n]*\n\s+if \(loggedOut\(\)\) return null;/);
    assert.match(body('waitForResult'), /await requestJSON\('\/result\/' \+ jobId\);\n[^\n]*\n[^\n]*\n\s+if \(activeJobId !== jobId\) return null;/);
    assert.match(body('waitForResult'), /await saveMatchesToDB\([^\n]*\);\n\s+if \(loggedOut\(\)\) return null;/);
    assert.match(body('waitForResult'), /if \(statusData\.status === 'cancelled'\) return null;/);
    ['analyze', 'reanalyzeWithSession'].forEach(function (name) {
      assert.match(body(name), /await waitForResult\(jobId, st, loggedOut[^]*?\);\n\s+if \(!resultData\) return;\n/, name);
    });
    var rebuild = body('rebuildCacheFromServer');
    assert.match(rebuild, /await fetch\('\/matches'\);\n\s+if \(loggedOut\(\)\) return null;/);
    assert.match(rebuild, /catch \(e\) \{\n\s+if \(loggedOut\(\)\) return null;/);
    assert.match(rebuild, /finally \{\n\s+if \(!loggedOut\(\)\) status\.style\.display = 'none';/);
  });
  it('ログアウト後に終わった再構築は、再ログイン後の画面に通知を出さない', function () {
    assert.match(body('rebuildCache'), /if \(loggedOut\(\)\) return;\n\s+if \(rebuilt === null\)/);
  });
  it('パスワードの分析が取得中で断られたときの「再分析」は、入力した人の分析をやり直す', function () {
    assert.match(body('analyze'), /busy \? \{ label: '再分析', onClick: function \(\) \{ if \(!analysisBusy\(\)\) analysis\.run\(analyze\); \} \} : null/);
  });
  it('自動更新の案内のタイマーは、文言が案内のままのときだけ消す', function () {
    assert.match(body('reanalyzeWithSession'), /setTimeout\(function \(\) \{ if \(statusText\.textContent === busyText\) status\.style\.display = 'none'; \}, 4000\)/);
  });
  it('ログアウトの処理中は新しい分析を始めない', function () {
    assert.match(src, /function analysisBusy\(\) \{ return loggingOut \|\| /);
    assert.match(src, /if \(!loggingOut\) analysis\.run\(analyze\);/);
  });
  it('分析の finally はログアウト後なら進捗表示に触らない', function () {
    ['analyze', 'reanalyzeWithSession'].forEach(function (name) {
      var fin = body(name).split('} finally {')[1].trim();
      assert.match(fin, /^if \(!loggedOut\(\)\) \{/, name);
    });
  });
});

describe('表示中の定期取得(#487)', function () {
  it('touch は touch: false のときに送らない', function () {
    var b = body('pullAutoRefresh');
    assert.match(b, /var touch = !opts \|\| opts\.touch !== false;/);
    assert.match(b, /if \(touch\) \{\n\s+var touchRes = await fetch\('\/auto-refresh\/touch'/);
    assert.equal(b.match(/\/auto-refresh\/touch/g).length, 1, 'touch の送信が条件の外にもある');
  });
  it('touch なしの取得は20秒の間引きを進めない', function () {
    var b = body('pullAutoRefresh');
    assert.match(b, /if \(touch\) lastPullAt = Date\.now\(\);/);
    assert.equal(b.match(/lastPullAt =/g).length, 1, '条件の外でも lastPullAt を進めている');
  });
  it('分析・再構築のロック中は取り込まない', function () {
    assert.match(body('pullAutoRefresh'), /shouldPull\(\{[^}]*busy: analysisBusy\(\)/);
  });
  it('定期取得は pullAutoRefresh を使い、表示状態の変化で開始・停止する', function () {
    assert.match(src, /createPeriodicPull\(\{[\s\S]*?pull: pullAutoRefresh,[\s\S]*?\}\);/);
    assert.match(src, /addEventListener\('visibilitychange', function \(\) \{\n\s+periodicPull\.sync\(\);/);
  });
});

describe('パスワードでのログイン(#663)', function () {
  it('ログインできたら前の人のセッションの印を速報より先に消し、保存できたときだけ付け直す', function () {
    var b = body('analyze');
    var clear = b.search(/if \(statusData\.logged_in\) \{\n\s+try \{ localStorage\.removeItem\('catalyzer_has_session'\)/);
    assert.ok(clear >= 0, '印を消す処理が無い');
    assert.match(b, /waitForResult\(jobId, st, loggedOut, function \(statusData\) \{\n[^\n]*\n\s+if \(statusData\.logged_in\) \{\n\s+try \{ localStorage\.removeItem\('catalyzer_has_session'\)/, '状態を受け取るたびに呼ばれない');
    assert.match(body('waitForResult'), /if \(onStatus\) onStatus\(statusData\);[\s\S]*takePrelim\(/, '速報の描画より先に呼ばれない');
    assert.ok(b.search(/if \(resultData\.session_saved\) \{\n\s+try \{ localStorage\.setItem\('catalyzer_has_session'/) > clear);
  });
});

describe('パスキーの登録状態の取り直し', function () {
  it('セッション確立の epoch は描画より先に進む', function () {
    var inc = src.indexOf('if (resultData.session_saved) sessionEpoch++;');
    assert.ok(inc >= 0, 'epoch を進める処理が無い');
    var render = src.indexOf('renderReport({ matches: resultData.matches', inc);
    assert.ok(render > inc && render - inc < 400, 'epoch の増加が描画の直前に無い');
    assert.match(src, /epoch: function \(\) \{ return sessionEpoch; \}/);
  });
  it('設定画面は epoch の変化で取り直す', function () {
    var shell = fs.readFileSync(new URL('../components/shell.js', import.meta.url), 'utf8');
    assert.match(shell, /passkey\.epoch \? passkey\.epoch\(\) : 0/);
    assert.match(shell, /\}, \[epoch\]\);/);
  });
});

describe('取得中は再分析を止める(#485)', function () {
  it('手動の再分析は、取得中なら通信を始めず理由を出す', function () {
    var b = body('reAnalyze');
    var guard = b.search(/if \(refreshWatch\.active\(\)\) \{ showNotice\('info', [^;]*; return; \}/);
    assert.ok(guard >= 0 && guard < b.indexOf('analysis.run('));
  });
  it('409 か touch の応答で止め始め、自分の分析中の touch は見ない', function () {
    assert.match(body('reanalyzeWithSession'), /if \(res\.status === 409 && usedCache\) refreshWatch\.start\(\);/);
    assert.match(body('reanalyzeWithSession'), /var watch = e\.tone === 'info' && !noReport;[\s\S]*if \(watch\) refreshWatch\.start\(\);/, 'ジョブが取得中で終わったときも見張る');
    assert.match(body('pullAutoRefresh'), /if \(!after\) return;[\s\S]*if \(refreshing && !loggedOut\(\) && !analysisBusy\(\)\) refreshWatch\.start\(\);/, 'レポートが無いときは止めない');
  });
  it('ログアウトと失効で止める', function () {
    assert.match(body('clearUserState'), /^  refreshWatch\.stop\(\);/);
  });
});

describe('前の人のセッションを使わない(#826)', function () {
  function actions(name) { return src.match(new RegExp('var ' + name + ' = \\{\\n([\\s\\S]*?)\\n\\};'))[1]; }
  it('保持していないとき、自動更新とパスキーの操作は API を呼ばない', function () {
    assert.match(body('sessionCall'), /^  return hasSavedSession\(\) \? apiCall\(method, path, body\) : Promise\.resolve\(\{ status: 401, body: null \}\);$/);
    assert.doesNotMatch(actions('AUTO_REFRESH_ACTIONS'), /apiCall\(/);
    var pk = actions('PASSKEY_ACTIONS');
    assert.equal(pk.match(/apiCall\(/g).length, 1);
    [actions('AUTO_REFRESH_ACTIONS'), pk].forEach(function (src) { assert.doesNotMatch(src, /fetch\(/); });
    assert.match(pk, /remove: function \(\) \{ return sessionCall\('DELETE', '\/passkey'\); \}/);
    assert.match(pk, /if \(hasSavedSession\(\)\) return apiCall\('GET', '\/passkey'\);/);
  });
});

describe('遅れて届いた起動時の /session(#822)', function () {
  it('ログアウト後かパスワードでの分析が始まった後なら、画面を消さずログイン欄も出さない', function () {
    var init = src.slice(src.indexOf('(async function initSession()'));
    assert.match(init, /function outdated\(\) \{ return loggedOut\(\) \|\| passwordRuns > 0; \}/);
    assert.match(init, /if \(!outdated\(\)\) returnToLogin\(\);/);
    assert.match(init, /if \(loginForm && !hasLocalData && !outdated\(\)\) loginForm\.style\.display = 'block';/);
  });
  it('入力が揃った分析だけを数え、最初の await より先に進める', function () {
    var b = body('analyze');
    assert.ok(b.indexOf('passwordRuns++;') > b.indexOf('を入力してください'));
    assert.ok(b.indexOf('passwordRuns++;') < b.indexOf('await '));
  });
});

describe('再分析のセッション切れ', function () {
  it('ジョブがセッション切れで終わったら、ログイン画面へ戻して「ログイン」を出す', function () {
    assert.match(body('jobError'), /e\.expired = !!s\.error && s\.error\.indexOf\('セッション'\) >= 0;/);
    var c = body('reanalyzeWithSession').split('} catch (e) {').pop();
    assert.match(c, /if \(loggedOut\(\)\) return;\n\s+if \(e\.expired\) returnToLogin\(\);/);
    assert.match(c, /e\.expired \? LOGIN_ACTION/);
  });
});

describe('分析の失敗を英語のまま出さない(#875)', function () {
  it('分析の通信は requestJSON を通し、例外の文言は failureMessage で出す', function () {
    ['analyze', 'reanalyzeWithSession', 'waitForResult', 'takePrelim'].forEach(function (name) {
      assert.match(body(name), /await requestJSON\(/, name);
      assert.doesNotMatch(body(name), /await fetch\(|\be\.message/, name);
    });
    assert.match(body('reanalyzeWithSession'), /noReport \|\| e\.retry \? REANALYZE_ACTION/, 'レポートが出ていても、やり直せる失敗には再分析を付ける');
    ['analyze', 'reanalyzeWithSession'].forEach(function (name) {
      assert.match(body(name), /showNotice\(e\.tone \|\| 'error', failureMessage\(e\)/, name);
    });
  });
});
