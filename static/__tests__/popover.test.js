import { describe, it } from 'node:test';
import assert from 'node:assert';
import { popoverStyle, createLayerStack, isEscape, hasOpenPopup, restoreFocus } from '../components/popover.js';

var RECT = { bottom: 100 };

describe('popoverStyle', () => {
  it('anchor は常に空', () => {
    assert.deepStrictEqual(popoverStyle('anchor', RECT, 400), {});
  });

  it('sheet-top は 720 以下で top を返し、721 では空', () => {
    assert.deepStrictEqual(popoverStyle('sheet-top', RECT, 720), { top: '104px' });
    assert.deepStrictEqual(popoverStyle('sheet-top', RECT, 721), {});
  });

  it('sheet-bottom は 720 以下で下端固定、721 では空', () => {
    assert.deepStrictEqual(popoverStyle('sheet-bottom', RECT, 720), {
      position: 'fixed', top: 'auto', bottom: '0', left: '0', right: '0', width: '100%', minWidth: '0',
      maxHeight: '70vh', margin: '0', borderRadius: '8px 8px 0 0',
    });
    assert.deepStrictEqual(popoverStyle('sheet-bottom', RECT, 721), {});
  });

  it('rect が null の sheet-top は空', () => {
    assert.deepStrictEqual(popoverStyle('sheet-top', null, 400), {});
  });
});

describe('createLayerStack', () => {
  it('push した順に積まれ、最上位だけが isTop', () => {
    var st = createLayerStack(), a = {}, b = {};
    st.push(a); st.push(b);
    assert.strictEqual(st.isTop(b), true);
    assert.strictEqual(st.isTop(a), false);
  });
  it('最上位を remove すると下が isTop になる', () => {
    var st = createLayerStack(), a = {}, b = {};
    st.push(a); st.push(b); st.remove(b);
    assert.strictEqual(st.isTop(a), true);
    assert.strictEqual(st.isTop(b), false);
  });
  it('途中を remove しても順序が保たれ、空では誰も isTop でない', () => {
    var st = createLayerStack(), a = {}, b = {}, c = {};
    st.push(a); st.push(b); st.push(c); st.remove(b);
    assert.strictEqual(st.isTop(c), true);
    st.remove(c);
    assert.strictEqual(st.isTop(a), true);
    st.remove(a);
    assert.strictEqual(st.isTop(a), false);
    st.remove(a);
  });
});

describe('isEscape', () => {
  it('Escape だけ真。IME 変換中(isComposing・keyCode 229)は偽', () => {
    assert.strictEqual(isEscape({ key: 'Escape' }), true);
    assert.strictEqual(isEscape({ key: 'Enter' }), false);
    assert.strictEqual(isEscape({ key: 'Escape', isComposing: true }), false);
    assert.strictEqual(isEscape({ key: 'Escape', keyCode: 229 }), false);
    assert.strictEqual(isEscape({ key: 'Escape', target: { tagName: 'SELECT' } }), false);
    assert.strictEqual(isEscape({ key: 'Escape', target: { tagName: 'BUTTON' } }), true);
  });
});

describe('hasOpenPopup', () => {
  it('層の中に開いたポップアップ([aria-haspopup][aria-expanded="true"])があるときだけ真(開いたドロップダウンがあれば層は Esc で閉じない)', () => {
    var seen = [];
    var root = { querySelector: function (sel) { seen.push(sel); return sel === '[aria-haspopup][aria-expanded="true"]' ? {} : null; } };
    assert.strictEqual(hasOpenPopup(root), true);
    assert.strictEqual(hasOpenPopup({ querySelector: function () { return null; } }), false);
    assert.strictEqual(hasOpenPopup(null), false);
    assert.deepStrictEqual(seen, ['[aria-haspopup][aria-expanded="true"]']);
  });
});

describe('restoreFocus', () => {
  const body = {};
  const button = () => ({ focused: 0, focus() { this.focused++; } });
  it('フォーカスが body に落ちていたら開く前の場所へ戻す', () => {
    const back = button();
    restoreFocus({ body, activeElement: body }, back);
    restoreFocus({ body, activeElement: null }, back);
    assert.strictEqual(back.focused, 2);
  });
  it('別の部品へ移っていれば動かさず、戻す先が無ければ何もしない', () => {
    const back = button();
    restoreFocus({ body, activeElement: button() }, back);
    assert.strictEqual(back.focused, 0);
    restoreFocus({ body, activeElement: body }, body);
    restoreFocus({ body, activeElement: body }, null);
  });
});
