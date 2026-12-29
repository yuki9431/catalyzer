import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { html, render } from '../htm-preact-standalone.js';
import { GuideCard, GuideView } from '../components/guide.js';
import { GUIDE_SEEN_KEY } from '../lib/guide.js';
import { fakeDocument, texts } from './helpers/fake-dom.js';

function draw(vnode) {
  globalThis.document = fakeDocument();
  const root = document.createElement('div');
  render(vnode, root);
  return { out: texts(root), root };
}

function fakeStorage(init) {
  const data = Object.assign({}, init);
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = v; } };
}

describe('使い方ガイド', () => {
  afterEach(() => { delete globalThis.document; delete globalThis.localStorage; });
  const setStorage = (s) => Object.defineProperty(globalThis, 'localStorage', { value: s, configurable: true, writable: true });

  it('まだ見ていない端末にだけ案内を出す', () => {
    setStorage(fakeStorage());
    assert.ok(draw(html`<${GuideCard} />`).out.includes('使い方を見る'));
    setStorage(fakeStorage({ [GUIDE_SEEN_KEY]: '1' }));
    assert.deepEqual(draw(html`<${GuideCard} />`).out, []);
  });

  it('localStorage が使えない端末では、毎回出ないよう案内を出さない', () => {
    setStorage({ getItem() { throw new Error('denied'); } });
    assert.deepEqual(draw(html`<${GuideCard} />`).out, []);
  });

  it('説明を開いたら、見たものとして記録する', async () => {
    const s = fakeStorage();
    setStorage(s);
    const { out, root } = draw(html`<${GuideView} />`);
    assert.ok(out.includes('勝率アップミッション'));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(s.data[GUIDE_SEEN_KEY], '1');
    render(null, root);
  });
});
