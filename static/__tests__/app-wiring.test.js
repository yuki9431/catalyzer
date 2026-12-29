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
    assert.ok(clear < b.indexOf('takePrelim('), '速報の描画より後に消している');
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
