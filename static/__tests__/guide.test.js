import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { html, render } from '../htm-preact-standalone.js';
import { GuideCard, GuideView } from '../components/guide.js';
import { GUIDE_SEEN_KEY } from '../lib/guide.js';
import { GUIDE_ANALYSES, GUIDE_SCREENS } from '../lib/guide-text.js';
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
    assert.ok(out.includes('勝率アップミッション') && out.includes('こんなときに'));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(s.data[GUIDE_SEEN_KEY], '1');
    render(null, root);
  });

  it('レポートの見出しと、分析の説明が1対1で揃っている', () => {
    const src = ['overview', 'playstyle', 'burst', 'matchup', 'time']
      .map((f) => fs.readFileSync(new URL('../components/report/' + f + '.js', import.meta.url), 'utf8')).join('\n');
    // 全国平均の有無で見出しが変わるパネルは、短い方の名前で説明する
    const shown = new Set([...src.matchAll(/\$\{Panel\} title="([^"]+)"/g)].map((m) => m[1]).concat('機体別の勝率比較'));
    assert.ok(src.includes("'機体別の勝率比較'"));
    assert.equal([...src.matchAll(/\$\{Panel\} title=\$\{/g)].length, 1);
    const titles = GUIDE_ANALYSES.flatMap((g) => g.items.map((i) => i.title));
    assert.deepEqual(titles.slice().sort(), [...shown].sort());
  });

  it('どの説明にも、分かること・使い方・想定する場面がある', () => {
    GUIDE_SCREENS.concat(GUIDE_ANALYSES.flatMap((g) => g.items)).forEach((i) => {
      assert.ok(i.what && i.use && i.scene, i.title);
    });
  });
});
