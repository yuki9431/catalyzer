import { html, useEffect, useMemo, useState } from '../htm-preact-standalone.js';
import { RANKS, TROPHY_MATCHES, countByRank, createTrophyStore, rankOf, trophyId } from '../lib/trophies.js';
import { Notice, RowList } from './parts.js';
import { Panel } from './ui.js';

// 獲得済みのトロフィー {list, status, award}。api は app.js の TROPHY_ACTIONS
export function useTrophies(userKey, api, data) {
  var ref = useState(null);
  var store = useMemo(function () { return createTrophyStore(userKey, api, ref[1]); }, [userKey]);
  // ログアウトの後に届いた応答で、消した端末の保存を書き戻さない
  useEffect(function () { return store.close; }, [store]);
  // 初回ログインでは分析の完了時に使えるようになるため、data の更新でも突き合わせる
  useEffect(function () { store.sync(); }, [store, data]);
  return Object.assign({ award: store.award }, ref[0] || store.state());
}

export function TrophyIcon({ rank }) {
  return html`<svg class=${'trophy-icon ' + rank.key} viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0zM7 5H4v1a4 4 0 0 0 4 4M17 5h3v1a4 4 0 0 1-4 4M12 14v4M8 20h8" /></svg>`;
}

export var RANK_RULE = TROPHY_MATCHES + '戦中、' + RANKS.slice().reverse().map(function (r) { return r.min + '戦達成で' + r.label; }).join('、');

var NOTICE = {
  local: 'この端末に保存した分だけを出しています。ログイン状態を保持すると、他の端末でも見られます。ログアウトすると、この端末の分は消えます。',
  error: 'サーバーのトロフィーを読み込めませんでした。この端末に保存した分だけを出しています。',
  pending: 'サーバーに保存できていないトロフィーがあります。ログアウトすると、その分は消えます。',
};

export function TrophiesView({ trophies }) {
  var list = trophies.list;
  var rows = list.map(function (t) {
    var rank = rankOf(t.achieved);
    return {
      key: trophyId(t), main: html`<span class="trophy-title"><${TrophyIcon} rank=${rank} />${t.title}</span>`,
      sub: rank.label + '・' + (t.ms || '全機体') + '・' + t.completed.slice(0, 10).replace(/-/g, '/'), aside: TROPHY_MATCHES + '戦中' + t.achieved + '戦',
    };
  });
  return html`<div class="tabpane">
    <${Panel} title="トロフィー">
      <p class="more-lead">ホームの「勝率アップミッション」に挑戦すると獲得できます。${RANK_RULE}です。</p>
      <ul class="trophy-counts" data-ui="trophy-counts">${countByRank(list).map(function (c) {
        return html`<li><${TrophyIcon} rank=${c.rank} /><span>${c.rank.label}</span><strong>${c.count}個</strong></li>`;
      })}</ul>
      ${NOTICE[trophies.status] && html`<${Notice}>${NOTICE[trophies.status]}</${Notice}>`}
      ${list.length ? html`<div data-ui="trophy-list"><${RowList} rows=${rows} /></div>` : html`<p class="action-empty" data-ui="trophy-empty">まだトロフィーがありません。</p>`}
    </${Panel}>
  </div>`;
}
