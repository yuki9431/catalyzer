import { html, useEffect, useRef, useState } from '../htm-preact-standalone.js';
import { loadDecision, responseOutcome } from '../lib/notes.js';
import { RANKS, TROPHY_MATCHES, countByRank, loadTrophies, mergeTrophies, rankOf, saveTrophies, trophyId, unsavedTrophies } from '../lib/trophies.js';
import { Notice, RowList } from './parts.js';
import { Panel } from './ui.js';

// 獲得済みのトロフィー。端末に必ず残し、ログイン状態を保持していればサーバーにも保存する。api は app.js の TROPHY_ACTIONS
export function useTrophies(userKey, api, data) {
  var ref = useState(function () { return { list: loadTrophies(userKey), synced: false }; });
  var state = ref[0], setState = ref[1];
  var latest = useRef(state.list);
  var settled = useRef(null), loading = useRef(null), alive = useRef(true);
  useEffect(function () {
    alive.current = true;
    return function () { alive.current = false; };
  }, []);

  function put(list, synced) {
    latest.current = list;
    saveTrophies(userKey, list);
    setState(function (prev) { return { list: list, synced: synced === undefined ? prev.synced : synced }; });
  }

  // 初回ログインでは分析の完了時に使えるようになるため、data の更新でも判定し直す
  useEffect(function () {
    var available = !!(api && api.available());
    if (loadDecision(userKey, available, settled.current, loading.current) !== 'load') return;
    loading.current = userKey;
    api.list().then(function (res) {
      loading.current = null;
      if (!alive.current || responseOutcome(userKey, userKey, res) !== 'on' || !Array.isArray(res.body.trophies)) return;
      settled.current = userKey;
      unsavedTrophies(latest.current, res.body.trophies).forEach(function (t) { api.add(t); });
      put(mergeTrophies(res.body.trophies, latest.current), true);
    });
  }, [userKey, data]);

  // 保存に失敗しても端末には残り、次に開いたときに送り直す
  function award(t) {
    if (latest.current.some(function (x) { return trophyId(x) === trophyId(t); })) return;
    put(mergeTrophies([t], latest.current));
    if (api && api.available()) api.add(t);
  }

  return { list: state.list, synced: state.synced, award: award };
}

export function TrophyIcon({ rank }) {
  return html`<svg class=${'trophy-icon ' + rank.key} viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0zM7 5H4v1a4 4 0 0 0 4 4M17 5h3v1a4 4 0 0 1-4 4M12 14v4M8 20h8" /></svg>`;
}

export var RANK_RULE = TROPHY_MATCHES + '戦中、' + RANKS.slice().reverse().map(function (r) { return r.min + '戦達成で' + r.label; }).join('、');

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
      ${!trophies.synced && html`<${Notice}>この端末に保存した分だけを出しています。ログイン状態を保持すると、他の端末でも見られます。ログアウトすると、この端末の分は消えます。</${Notice}>`}
      ${list.length ? html`<div data-ui="trophy-list"><${RowList} rows=${rows} /></div>` : html`<p class="action-empty" data-ui="trophy-empty">まだトロフィーがありません。</p>`}
    </${Panel}>
  </div>`;
}
