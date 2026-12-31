import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { html, render } from '../htm-preact-standalone.js';
import { MoreView, TAB_ITEMS, TAB_ICONS, VIEW_KEY, readView, tabOf, tabDot } from '../components/shell.js';
import { fakeDocument, texts } from './helpers/fake-dom.js';

function stubStorage(impl) {
  Object.defineProperty(globalThis, 'localStorage', { value: impl, configurable: true });
}

describe('shell', () => {
  afterEach(() => { delete globalThis.localStorage; });

  it('TAB_ITEMS は 5 項目が決まった順', () => {
    assert.deepStrictEqual(TAB_ITEMS.map((t) => [t.key, t.label]), [['home', 'ホーム'], ['report', 'レポート'], ['search', '試合一覧'], ['notes', 'メモ'], ['more', 'その他']]);
  });

  it('readView は保存された 5 値をそのまま返す', () => {
    TAB_ITEMS.forEach((t) => {
      stubStorage({ getItem: (k) => (k === VIEW_KEY ? t.key : null) });
      assert.strictEqual(readView(), t.key);
    });
  });

  it('readView は総合戦歴(その他の下の画面)の保存値もそのまま返す', () => {
    stubStorage({ getItem: () => 'classrecord' });
    assert.strictEqual(readView(), 'classrecord');
  });

  it('tabOf は総合戦歴をその他に寄せ、他とプロトタイプ名はそのまま返す', () => {
    assert.strictEqual(tabOf('classrecord'), 'more');
    assert.strictEqual(tabOf('notes'), 'notes');
    assert.strictEqual(tabOf('valueOf'), 'valueOf');
  });

  it('tabDot は表示中のタブ(下の画面なら親タブ)には出さない', () => {
    assert.strictEqual(tabDot({ report: true }, 'report', 'home'), true);
    assert.strictEqual(tabDot({ report: true }, 'report', 'report'), false);
    assert.strictEqual(tabDot({ more: true }, 'more', 'classrecord'), false);
    assert.strictEqual(tabDot({ report: true }, 'notes', 'home'), false);
    assert.strictEqual(tabDot({ report: true }, 'report', 'classrecord'), true);
    assert.strictEqual(tabDot(undefined, 'more', 'home'), false);
  });

  it('TAB_ICONS は全タブに関数を持ち、classrecord は持たない', () => {
    TAB_ITEMS.forEach((t) => assert.strictEqual(typeof TAB_ICONS[t.key], 'function', t.key));
    assert.ok(!('classrecord' in TAB_ICONS));
  });

  it('readView は未保存・未知・プロトタイプ名・例外で home(ログアウト後の再ログインもホームで開く)', () => {
    [null, 'foo', 'valueOf'].forEach((v) => {
      stubStorage({ getItem: () => v });
      assert.strictEqual(readView(), 'home');
    });
    stubStorage({ getItem: () => { throw new Error('denied'); } });
    assert.strictEqual(readView(), 'home');
  });
});

describe('MoreView', () => {
  afterEach(() => { delete globalThis.document; delete globalThis.window; });

  function draw(shareData) {
    globalThis.document = fakeDocument();
    globalThis.window = {};
    const root = document.createElement('div');
    const none = () => {};
    render(html`<${MoreView} shareData=${shareData} autoRefresh=${{ load: () => new Promise(none), lastImportedAt: () => 0 }}
      onLogout=${none} onRebuildCache=${none} onReanalyze=${none} onClassRecord=${none} />`, root);
    const out = texts(root);
    render(null, root);
    return out;
  }

  it('共有する内容が空の配列でも「0」を描画しない', () => {
    [[], null].forEach((v) => {
      const out = draw(v);
      assert.ok(out.includes('ログアウト'), '画面が描けている');
      assert.ok(!out.includes('0'), JSON.stringify(out));
      assert.ok(!out.includes('結果を共有'));
    });
  });
});

describe('shell ソース', () => {
  it('useCollapsingBar はスクロールロック中(シート表示中)に状態を更新しない', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../components/shell.js', import.meta.url), 'utf8');
    const apply = src.slice(src.indexOf('function apply()'), src.indexOf('function schedule()'));
    assert.ok(/scrollLocked\(\)\) return;/.test(apply));
  });

  it('MoreView は総合戦歴とトロフィーの行を持ち(更新の点なし)、メモは持たない', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../components/shell.js', import.meta.url), 'utf8');
    assert.match(src, /autoRefresh, refreshWatch, passkey, onClassRecord, onTrophies \}\)/);
    assert.ok(!src.includes('classRecordDot'));
    assert.ok(!src.includes("from './notes.js'"));
    assert.ok(!/notesRow|more-notes/.test(src));
  });

  it('shell.js が描く部品(<${X})は全て import か定義済み', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../components/shell.js', import.meta.url), 'utf8');
    const used = new Set(Array.from(src.matchAll(/<\$\{(\w+)\}/g)).map((m) => m[1]));
    used.forEach((n) => {
      assert.ok(new RegExp('import \\{[^}]*\\b' + n + '\\b[^}]*\\}').test(src) || new RegExp('function ' + n + '\\b').test(src), n);
    });
  });
});

describe('その他画面の再分析', () => {
  it('どちらの画面からも、起動時と同じホームへ移ってから始める', () => {
    const src = fs.readFileSync(new URL('../components/report/report.js', import.meta.url), 'utf8');
    const to = [...src.matchAll(/onNavigate\('(\w+)'\); actions\.onReanalyze\(\)/g)].map((m) => m[1]);
    assert.deepStrictEqual(to, ['home', 'home']);
  });
});
