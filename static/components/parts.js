import { html } from '../htm-preact-standalone.js';

// 段階B の画面が共通で使う小部品。クラスは ui- 接頭辞(styles/parts.css)、目印は data-ui。
// 0 は表示する(`v &&` だと 0 が消える)
function has(v) { return v != null && v !== ''; }

// expanded を渡すと開閉ボタン(シートを開くチップ)。渡さなければ従来のチップ
export function Chip({ tone, active, onClick, expanded, ui, onRemove, removeLabel, children }) {
  var cls = 'ui-chip' + (tone ? ' ui-chip-' + tone : '') + (active ? ' ui-chip-active' : '') + (expanded !== undefined ? ' ui-chip-opener' : '');
  var d = ui || 'chip';
  if (onRemove) return html`<span class=${cls} data-ui=${d}>${children}<button type="button" class="ui-chip-remove" data-ui=${d + '-remove'} aria-label=${removeLabel} onClick=${onRemove}>×</button></span>`;
  if (expanded !== undefined) return html`<button type="button" class=${cls} data-ui=${d} aria-expanded=${!!expanded} aria-haspopup="dialog" onClick=${onClick}>${children}</button>`;
  if (onClick) return html`<button type="button" class=${cls} data-ui=${d} aria-pressed=${!!active} onClick=${onClick}>${children}</button>`;
  return html`<span class=${cls} data-ui=${d}>${children}</span>`;
}

export function ToggleGroup({ options, value, onChange, label, ui }) {
  return html`<div class="ui-toggle" role="group" aria-label=${label} data-ui=${ui || 'toggle'}>
    ${options.map(function (o) {
      return html`<button type="button" class="ui-toggle-btn" aria-pressed=${o.value === value} onClick=${function () { onChange(o.value); }}>${o.label}</button>`;
    })}
  </div>`;
}

// hero={label,value,unit?,aside?,note?}。hero なしは指標の dl だけ
export function Summary({ hero, items }) {
  return html`<div class="ui-summary" data-ui="summary">
    ${hero && html`<div class="ui-summary-hero" data-ui="summary-hero">
      <p class="ui-summary-label">${hero.label}</p>
      <p class="ui-summary-big"><strong>${hero.value}${has(hero.unit) && html`<small>${hero.unit}</small>`}</strong>${has(hero.aside) && html`<span>${hero.aside}</span>`}</p>
      ${has(hero.note) && html`<p class="ui-summary-note">${hero.note}</p>`}
    </div>`}
    <dl class="ui-summary-metrics">
      ${items.map(function (it) {
        return html`<div class=${'ui-summary-item' + (it.tone ? ' ui-summary-' + it.tone : '')}>
          <dt>${it.label}</dt>
          <dd>${it.value}${has(it.sub) && html`<small>${it.sub}</small>`}</dd>
        </div>`;
      })}
    </dl>
  </div>`;
}

// rows[i]: {key,main,sub?,dot?,aside?,asideTone?:'good'|'bad',bar?:{value:0-100,tone:'good'|'mid'|'bad',marker?:number},href?(外部リンク),tone?:'danger',expand?(行内に展開する要素。null で閉),expandId?(展開する要素の id)}
export function RowList({ rows, onSelect }) {
  return html`<ul class="ui-rows" data-ui="row-list">
    ${rows.map(function (r) {
      var bar = r.bar ? html`<span class="ui-row-bar" aria-hidden="true"><i class=${'ui-row-bar-fill ui-row-bar-' + r.bar.tone} style=${'width:' + r.bar.value + '%'}></i>${r.bar.marker != null && html`<b class="ui-row-bar-marker" style=${'left:' + r.bar.marker + '%'}></b>`}</span>` : null;
      var body = html`<span class="ui-row-main">${r.main}${has(r.sub) && html`<small>${r.sub}</small>`}${bar}</span>${r.dot && html`<span class="ui-row-dot" data-ui="row-dot" aria-hidden="true"></span><span class="visually-hidden">(更新あり)</span>`}${has(r.aside) && html`<span class=${'ui-row-aside' + (r.asideTone ? ' ui-row-aside-' + r.asideTone : '')}>${r.aside}</span>`}`;
      var cls = 'ui-row-btn' + (r.tone === 'danger' ? ' ui-row-danger' : '');
      var op = r.href
        ? html`<a class=${cls} href=${r.href} target="_blank" rel="noopener noreferrer">${body}</a>`
        : onSelect
          ? html`<button type="button" class=${cls} disabled=${!!r.disabled} aria-expanded=${r.expand !== undefined ? !!r.expand : undefined} aria-controls=${r.expand && r.expandId ? r.expandId : undefined} onClick=${function () { onSelect(r.key); }}>${body}</button>`
          : html`<div class="ui-row-body">${body}</div>`;
      return html`<li key=${r.key} class="ui-row">${op}${r.expand}</li>`;
    })}
  </ul>`;
}

// 全画面の左上に置く戻るボタン。見た目は「＜」だけで、to(戻り先の画面名)は読み上げに使う
export function BackButton({ to, ui, disabled, onClick }) {
  return html`<button type="button" class="search-back" data-ui=${ui} aria-label=${to + 'に戻る'} disabled=${disabled} onClick=${onClick}>
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" /></svg></button>`;
}

export function Notice({ tone = 'info', action, children }) {
  return html`<div class=${'ui-notice ui-notice-' + tone} role=${tone === 'error' ? 'alert' : 'status'} data-ui="notice">${children}${action && html`<button type="button" class="ui-action" data-ui="notice-action" onClick=${action.onClick}>${action.label}</button>`}</div>`;
}
