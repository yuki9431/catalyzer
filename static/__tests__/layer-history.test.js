import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createLayerHistory } from '../lib/layer-history.js';

// ブラウザの履歴のまね。go は非同期(flush するまで state も popstate も動かない)
function fakeBrowser(initial) {
  var entries = [{ page: 'previous' }, initial || null], at = 1;
  var queue = [], pop = null, gesture = null;
  var b = {
    history: {
      get state() { return entries[at]; },
      pushState: function (s) { entries = entries.slice(0, at + 1).concat([s]); at++; },
      go: function (n) { queue.push(function () { at += n; pop(); }); },
    },
    onPop: function (fn) { pop = fn; },
    defer: function (fn) { queue.push(fn); },
    onGesture: function (fn) { gesture = fn; },
    tap: function () { var g = gesture; gesture = null; if (g) g(); b.flush(); },
    flush: function () { while (queue.length) queue.shift()(); },
    back: function () { b.history.go(-1); b.flush(); },
    forward: function () { b.history.go(1); b.flush(); },
    pos: function () { return at; },
  };
  return b;
}
// 閉じたら後始末まで行う層
function layer(open, log, name) {
  var leave = open(function () { log.push(name); leave(); });
  return leave;
}

describe('createLayerHistory', () => {
  it('戻る操作で層だけが閉じ、ページは戻らない', () => {
    var b = fakeBrowser(), open = createLayerHistory(b), log = [];
    layer(open, log, 'detail'); b.flush();
    assert.strictEqual(b.pos(), 2);
    b.back();
    assert.deepStrictEqual(log, ['detail']);
    assert.strictEqual(b.pos(), 1);
  });

  it('重なった層は最上位から1枚ずつ閉じる', () => {
    var b = fakeBrowser(), open = createLayerHistory(b), log = [];
    layer(open, log, 'detail'); b.flush();
    layer(open, log, 'note'); b.flush();
    b.back();
    assert.deepStrictEqual(log, ['note']);
    b.back();
    assert.deepStrictEqual(log, ['note', 'detail']);
    assert.strictEqual(b.pos(), 1);
  });

  it('ボタンで閉じたら積んだ履歴を1件戻し、下の層は閉じない', () => {
    var b = fakeBrowser(), open = createLayerHistory(b), log = [];
    layer(open, log, 'detail'); b.flush();
    var leave = layer(open, log, 'note'); b.flush();
    leave(); b.flush();
    assert.deepStrictEqual(log, []);
    assert.strictEqual(b.pos(), 2);
    b.back();
    assert.deepStrictEqual(log, ['detail']);
  });

  it('同じ描画で層が入れ替わっても履歴は1件のまま', () => {
    var b = fakeBrowser(), open = createLayerHistory(b), log = [];
    var leave = layer(open, log, 'sheet'); b.flush();
    leave(); layer(open, log, 'detail'); b.flush();
    assert.strictEqual(b.pos(), 2);
    b.back();
    assert.deepStrictEqual(log, ['detail']);
  });

  it('戻している途中で開いた層も、戻る操作で閉じられる', () => {
    var b = fakeBrowser(), open = createLayerHistory(b), log = [];
    var leave = layer(open, log, 'a'); b.flush();
    leave();
    b.defer(function () { layer(open, log, 'b'); });
    b.flush();
    assert.strictEqual(b.pos(), 2);
    assert.deepStrictEqual(log, []);
    b.back();
    assert.deepStrictEqual(log, ['b']);
  });

  it('層を開いたまま再読み込みした後は、残った履歴を先に戻しておく', () => {
    var b = fakeBrowser({ layerDepth: 1 });
    createLayerHistory(b); b.flush();
    assert.strictEqual(b.pos(), 0);
  });

  it('一度に2件戻ると、上の層から順に両方閉じる', () => {
    var b = fakeBrowser(), open = createLayerHistory(b), log = [];
    layer(open, log, 'detail'); b.flush();
    layer(open, log, 'note'); b.flush();
    b.history.go(-2); b.flush();
    assert.deepStrictEqual(log, ['note', 'detail']);
    assert.strictEqual(b.pos(), 1);
  });

  it('閉じるのを断った層は開いたまま残り、下の層も閉じず、次の操作で履歴を積み直す', () => {
    var b = fakeBrowser(), open = createLayerHistory(b), log = [], stay = true;
    layer(open, log, 'detail'); b.flush();
    var leave = open(function () { if (stay) { log.push('ask'); return false; } log.push('note'); leave(); }); b.flush();
    b.back();
    assert.strictEqual(b.pos(), 2);
    b.back();
    assert.deepStrictEqual(log, ['ask', 'ask']);
    b.tap();
    assert.strictEqual(b.pos(), 3);
    stay = false;
    b.back();
    assert.deepStrictEqual(log, ['ask', 'ask', 'note']);
    assert.strictEqual(b.pos(), 2);
  });

  it('進む操作では何も開かず閉じず元の位置へ戻り、次に開いた層は戻る操作で閉じる', () => {
    var b = fakeBrowser(), open = createLayerHistory(b), log = [];
    layer(open, log, 'a'); b.flush(); b.back(); b.forward();
    assert.deepStrictEqual(log, ['a']);
    assert.strictEqual(b.pos(), 1);
    layer(open, log, 'b'); b.flush(); b.back();
    assert.deepStrictEqual(log, ['a', 'b']);
    assert.strictEqual(b.pos(), 1);
  });

  it('履歴にある他の state を消さない', () => {
    var b = fakeBrowser({ keep: 1 }), open = createLayerHistory(b);
    layer(open, [], 'a'); b.flush();
    assert.deepStrictEqual(b.history.state, { keep: 1, layerDepth: 1 });
  });
});
