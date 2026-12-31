import { describe, it } from 'node:test';
import assert from 'node:assert';
import { popoverStyle, createLayerStack, isEscape, hasOpenPopup, restoreFocus, usePopover, Popover } from '../components/popover.js';
import { html, render } from '../htm-preact-standalone.js';
import { fakeDocument } from './helpers/fake-dom.js';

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

describe('usePopover と見出しのあるシート', () => {
  const wait = () => new Promise((r) => setTimeout(r, 200));
  let doc, pop, trigger, prev;
  // 描く。effect を流し切ってから開かないと、順番の誤りが隠れる
  async function mount(width, before, withTrigger) {
    prev = { document: globalThis.document, window: globalThis.window };
    doc = globalThis.document = fakeDocument();
    globalThis.window = { innerWidth: width };
    if (before) before();
    function Box() {
      pop = usePopover({ mode: 'sheet-bottom', lockScroll: true });
      return html`<div ref=${pop.rootRef}><button ref=${(e) => { trigger = e; if (withTrigger) pop.triggerRef.current = e; }}>開く</button><${Popover} pop=${pop} title="期間" ui="panel" /></div>`;
    }
    const root = doc.createElement('div');
    render(html`<${Box} />`, root);
    await wait();
    return () => { render(null, root); globalThis.document = prev.document; globalThis.window = prev.window; };
  }
  // 実際の DOM は、フォーカス中の要素が外れると body に戻す
  async function close() { const el = doc.activeElement; pop.close(); if (el !== trigger) doc.activeElement = doc.body; await wait(); }

  it('開くとシートへ、閉じると開いたボタンへフォーカスが移る', async () => {
    const done = await mount(1280);
    trigger.focus();
    pop.open();
    await wait();
    assert.strictEqual(doc.activeElement.localName, 'div');
    await close();
    assert.strictEqual(doc.activeElement, trigger);
    done();
  });

  it('フォーカスを移さずに開いても(Safari)、開いたボタンへ戻る', async () => {
    const done = await mount(1280, null, true);
    pop.open();
    await wait();
    await close();
    assert.strictEqual(doc.activeElement, trigger);
    done();
  });

  it('スクロールの固定は、開いたときだけ書いて元の値へ戻す', async () => {
    const done = await mount(390, () => { doc.body.style.overflow = 'hidden'; });
    assert.strictEqual(doc.body.style.overflow, 'hidden');
    doc.body.style.overflow = 'clip';
    pop.open();
    await wait();
    assert.strictEqual(doc.body.style.overflow, 'hidden');
    await close();
    assert.strictEqual(doc.body.style.overflow, 'clip');
    done();
  });
});
