import { html, useState, useRef, useEffect, useLayoutEffect } from '../htm-preact-standalone.js';
import { createLayerHistory } from '../lib/layer-history.js';

// responsive.css のモバイル切替幅と揃える。
export var SHEET_MAX_WIDTH = 720;

var BOTTOM_SHEET = {
  position: 'fixed', top: 'auto', bottom: '0', left: '0', right: '0', width: '100%', minWidth: '0',
  maxHeight: '70vh', margin: '0', borderRadius: '8px 8px 0 0',
};

// パネルの追加 style。anchor はトリガー直下(CSS 任せ)、sheet-top/bottom はモバイル幅のみ。
export function popoverStyle(mode, triggerRect, viewportWidth) {
  if (viewportWidth > SHEET_MAX_WIDTH) return {};
  if (mode === 'sheet-top') return triggerRect ? { top: triggerRect.bottom + 4 + 'px' } : {};
  if (mode === 'sheet-bottom') return Object.assign({}, BOTTOM_SHEET);
  return {};
}

// IME の変換中の Esc は変換の取り消し、<select> の中の Esc は選択肢を閉じる操作なので、閉じる操作として扱わない。
export function isEscape(e) {
  return e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !(e.target && e.target.tagName === 'SELECT');
}

// 閉じて消えた要素にフォーカスがあったら(body に落ちたら)、開く前の場所へ戻す。外側の別の部品を選んで閉じたときは動かさない
export function restoreFocus(doc, back) {
  if (doc.activeElement && doc.activeElement !== doc.body) return;
  if (back && back !== doc.body && back.focus) back.focus({ preventScroll: true });
}

// 層の中でポップアップ(aria-haspopup)が開いている間の Esc はそれを閉じるためのもの。開閉欄(aria-expanded のみ)は対象外。
export function hasOpenPopup(root) { return !!root && !!root.querySelector('[aria-haspopup][aria-expanded="true"]'); }

// 外側クリックと Esc で閉じる処理の唯一の登録箇所。rootRef が null なら Esc のみ。
export function useDismiss(active, rootRef, onDismiss) {
  var cbRef = useRef(onDismiss);
  cbRef.current = onDismiss;
  var hasRoot = !!rootRef;
  useEffect(function () {
    if (!active) return;
    function onClick(e) { if (rootRef.current && !rootRef.current.contains(e.target)) cbRef.current(); }
    function onKey(e) { if (isEscape(e)) cbRef.current(); }
    if (hasRoot) document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey);
    return function () {
      if (hasRoot) document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [active, hasRoot]);
}

export function usePopover(opts) {
  var o = opts || {};
  var mode = o.mode || 'anchor';
  var openRef = useState(false);
  var isOpen = openRef[0], setOpen = openRef[1];
  var rootRef = useRef(null);
  var triggerRef = useRef(null);

  function close() { setOpen(false); if (o.onClose) o.onClose(); }
  useDismiss(isOpen, rootRef, close);

  // 次に開く全画面の層が古い値を覚えないよう、描画と同時に戻す
  useLayoutEffect(function () {
    // 開いたときだけ書き、閉じたら元の値へ戻す。常に書くと、表示中の全画面の層のロックを外してしまう
    if (!o.lockScroll || !isOpen || window.innerWidth > SHEET_MAX_WIDTH) return;
    var prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return function () { document.body.style.overflow = prev; };
  }, [isOpen]);

  // 中の部品の useEffect が先にフォーカスを移すので、その前に走る useLayoutEffect で覚える
  useLayoutEffect(function () {
    if (!isOpen) return;
    // Safari はボタンを押してもフォーカスを移さないので、開いたボタンを先に使う
    var own = triggerRef.current || (rootRef.current && rootRef.current.querySelector('[aria-haspopup]'));
    var back = own || document.activeElement;
    return function () { restoreFocus(document, back); };
  }, [isOpen]);

  var rect = isOpen && mode !== 'anchor' && triggerRef.current ? triggerRef.current.getBoundingClientRect() : null;
  return {
    isOpen: isOpen, mode: mode, rootRef: rootRef, triggerRef: triggerRef,
    open: function () { setOpen(true); },
    close: close,
    toggle: function () { if (isOpen) close(); else setOpen(true); },
    panelStyle: popoverStyle(mode, rect, window.innerWidth),
  };
}

// 見出しのあるシート。開いたら中へフォーカスを移し、読み上げとキーボードの操作を続けられるようにする
function Sheet({ pop, panelClass, ui, title, children }) {
  var ref = useRef(null);
  useEffect(function () { if (ref.current) ref.current.focus({ preventScroll: true }); }, []);
  return html`<div class=${panelClass} style=${pop.panelStyle} data-ui=${ui} role="dialog" aria-label=${title} tabindex="-1" ref=${ref}><div class="ui-sheet-head"><h3>${title}</h3><button type="button" class="ui-sheet-close" data-ui="sheet-close" onClick=${pop.close}>閉じる</button></div>${children}</div>`;
}

// 閉なら何も描かない。クラス名は呼び出し側が渡す(既存 CSS を変えないため)。
export function Popover({ pop, panelClass, backdropClass, ui, title, children }) {
  if (!pop.isOpen) return null;
  var bc = backdropClass || (pop.mode === 'sheet-bottom' ? 'popover-backdrop' : null);
  return html`${bc && html`<div class=${bc} onClick=${pop.close} />`}${title
    ? html`<${Sheet} pop=${pop} panelClass=${panelClass} ui=${ui} title=${title}>${children}</${Sheet}>`
    : html`<div class=${panelClass} style=${pop.panelStyle} data-ui=${ui}>${children}</div>`}`;
}

// 開いている全画面の層の順序。Esc で閉じるのは最上位の1枚だけにする。
export function createLayerStack() {
  var tokens = [];
  return {
    push: function (t) { tokens.push(t); },
    remove: function (t) { var i = tokens.indexOf(t); if (i >= 0) tokens.splice(i, 1); },
    isTop: function (t) { return tokens.length > 0 && tokens[tokens.length - 1] === t; },
  };
}

var layerStack = createLayerStack();
// Node のテストには window が無い
var openLayerHistory = typeof window === 'undefined' ? null : createLayerHistory({
  get history() { return window.history; },
  onPop: function (fn) { window.addEventListener('popstate', fn); },
  defer: function (fn) { setTimeout(fn, 0); },
  onGesture: function (fn) {
    function run(e) {
      // Esc はブラウザが利用者の操作と数えない
      if (e.key === 'Escape') return;
      window.removeEventListener('click', run, true); window.removeEventListener('keydown', run, true);
      fn();
    }
    window.addEventListener('click', run, true); window.addEventListener('keydown', run, true);
  },
});

// 全画面の層。onClose が false を返すと、戻る操作でも開いたままにする。一覧はマウントしたまま背面に残し、背面スクロールは body・html の overflow で止める。
export function Layer({ ui, label, className, head, foot, footUi, onClose, children }) {
  var ref = useRef(null);
  var tokenRef = useRef(null);
  var closeRef = useRef(onClose);
  closeRef.current = onClose;
  if (!tokenRef.current) { tokenRef.current = {}; layerStack.push(tokenRef.current); }
  // document の keydown は全ての層が聞くので、最上位でなければ何もしない
  useDismiss(true, null, function () { if (layerStack.isTop(tokenRef.current) && !hasOpenPopup(ref.current)) onClose(); });
  useEffect(function () {
    // 戻る操作は Esc と違い、層の中のポップアップが開いていても層ごと閉じる
    var leaveHistory = openLayerHistory(function () { return closeRef.current(); });
    var y = window.scrollY, back = document.activeElement, el = ref.current;
    var b = document.body.style.overflow, h = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden'; document.documentElement.style.overflow = 'hidden';
    // 背面（祖先ごとの兄弟）を inert にして Tab・クリックを層の外に出さない。
    var dimmed = [];
    for (var n = ref.current; n && n.parentNode && n !== document.documentElement; n = n.parentNode) {
      Array.prototype.forEach.call(n.parentNode.children, function (sib) {
        if (sib !== n && !sib.inert && sib.tagName !== 'SCRIPT') { sib.inert = true; dimmed.push(sib); }
      });
    }
    if (ref.current) ref.current.focus({ preventScroll: true });
    return function () {
      leaveHistory();
      layerStack.remove(tokenRef.current);
      dimmed.forEach(function (d) { d.inert = false; });
      document.body.style.overflow = b; document.documentElement.style.overflow = h;
      if (window.scrollY !== y) window.scrollTo(0, y);
      // 層の中の <dialog> が開いたままだと、背面へフォーカスを戻せない
      if (el) el.querySelectorAll('dialog[open]').forEach(function (d) { d.close(); });
      if (back && back.focus) back.focus({ preventScroll: true });
    };
  }, []);
  return html`<div class=${'search-layer' + (className ? ' ' + className : '')} data-ui=${ui} role="dialog" aria-modal="true" aria-label=${label} tabindex="-1" ref=${ref}>
    ${head && html`<div class="search-layer-head">${head}</div>`}
    <div class="search-layer-body">${children}</div>
    ${foot && html`<div class="search-layer-foot" data-ui=${footUi}>${foot}</div>`}
  </div>`;
}
