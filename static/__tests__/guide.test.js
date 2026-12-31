import { describe, it, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { html, render } from '../htm-preact-standalone.js';
import { GuideView } from '../components/guide.js';
import { GUIDE_SEEN_KEY, markTourSeen, resetTours, tourSeen } from '../lib/guide.js';
import { GUIDE_ANALYSES, GUIDE_SCREENS, GUIDE_TOURS } from '../lib/guide-text.js';
import { fakeDocument, texts } from './helpers/fake-dom.js';

function draw(vnode) {
  globalThis.document = fakeDocument();
  const root = document.createElement('div');
  render(vnode, root);
  return { out: texts(root), root };
}

function fakeStorage(init) {
  const data = Object.assign({}, init);
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = v; }, removeItem: (k) => { delete data[k]; } };
}

describe('使い方ガイド', () => {
  const setStorage = (s) => Object.defineProperty(globalThis, 'localStorage', { value: s, configurable: true, writable: true });
  beforeEach(() => { setStorage(fakeStorage()); resetTours(); });
  afterEach(() => { delete globalThis.document; delete globalThis.localStorage; });

  it('案内を見たかは画面ごとに記録し、もう一度出せる', () => {
    markTourSeen('home');
    assert.deepEqual([tourSeen('home'), tourSeen('report')], [true, false]);
    markTourSeen('report');
    assert.deepEqual(JSON.parse(localStorage.getItem(GUIDE_SEEN_KEY)), { home: 1, report: 1 });
    resetTours();
    assert.deepEqual([tourSeen('home'), tourSeen('report')], [false, false]);
  });

  it('localStorage が使えないか壊れていても、開いている間は同じ案内を繰り返さない', () => {
    setStorage({ getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } });
    assert.equal(tourSeen('home'), false);
    markTourSeen('home');
    assert.equal(tourSeen('home'), true);
    setStorage(fakeStorage({ [GUIDE_SEEN_KEY]: '{' }));
    assert.equal(tourSeen('report'), false);
  });

  it('案内で照らす部品の名前が、画面のコードにある', () => {
    const dir = new URL('../components/', import.meta.url);
    const src = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.js') && f !== 'guide.js').map((f) => fs.readFileSync(new URL(f, dir), 'utf8')).join('\n');
    Object.values(GUIDE_TOURS).flat().forEach((s) => {
      const ui = /data-ui="([^"]+)"/.exec(s.at[0]);
      assert.ok(ui ? src.includes('ui="' + ui[1] + '"') : src.includes('role="tablist"'), s.title);
    });
  });

  it('説明を描ける', () => {
    const { out } = draw(html`<${GuideView} />`);
    assert.ok(out.includes('勝率アップミッション') && out.includes('こんなときに'));
  });

  it('レポートの見出しと、分析の説明がタブごとに1対1で揃っている', () => {
    const files = { '総合': 'overview', '立ち回り': 'playstyle', '覚醒': 'burst', '相性': 'matchup', '時間帯': 'time' };
    assert.deepEqual(GUIDE_ANALYSES.map((g) => g.group), Object.keys(files));
    GUIDE_ANALYSES.forEach((g) => {
      const src = fs.readFileSync(new URL('../components/report/' + files[g.group] + '.js', import.meta.url), 'utf8');
      const shown = new Set([...src.matchAll(/\$\{Panel\} title="([^"]+)"/g)].map((m) => m[1]));
      // 全国平均の有無で見出しが変わるパネルは、短い方の名前で説明する
      const dynamic = [...src.matchAll(/\$\{Panel\} title=\$\{.*? : '([^']+)'\}/g)].map((m) => m[1]);
      assert.equal([...src.matchAll(/\$\{Panel\} title=\$\{/g)].length, dynamic.length);
      assert.deepEqual(g.items.map((i) => i.title).sort(), [...shown, ...dynamic].sort());
    });
  });

  it('どの説明にも、分かること・使い方・想定する場面がある', () => {
    GUIDE_SCREENS.concat(GUIDE_ANALYSES.flatMap((g) => g.items)).forEach((i) => {
      assert.ok(i.what && i.use && i.scene, i.title);
    });
  });
});
