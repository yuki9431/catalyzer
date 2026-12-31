import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../../htm-preact-standalone.js';
import { PERIOD_DAYS, computeBasicStats, computeBurstCount, computeBurstCross, computeBurstEndDeath, computeBurstTiming, computeBurstType, computeConsecutiveFall, computeCostPair, computeDailyTrend, computeDayOfWeek, computeDmgContribution, computeEnemyMatchup, computeFallGap, computeFallOrder, computeFixedPartners, computeGameDuration, computeMsPair, computeMsSummary, computeOpponentGrade, computeOpponentRegion, computeOverlimit, computePartner, computeScoreRank, computeSeason, computeTeamDeathsImpact, computeTimeOfDay, computeWinLossPattern, filterByMode, filterByPlayDays } from '../../analysis/stats.js';
import { computeActionPlan, computePeerPlan, evaluateGoal, focusSince, focusTargets, missionFor } from '../../analysis/coach.js';
import { buildReportMarkdown, exportMsOptions } from '../../analysis/report-export.js';
import { emptyFilters } from '../../analysis/search.js';
import { loadMatchesFromDB } from '../../lib/db.js';
import { AppShell, MoreView, REFRESHING_TEXT, useRefreshing, useTabBadges, useView } from '../shell.js';
import { SearchView } from '../search.js';
import { ClassRecordView } from '../classrecord.js';
import { TrophiesView, TrophyPopup, useTrophies } from '../trophies.js';
import { TROPHY_MATCHES } from '../../lib/trophies.js';
import { loadFocus, loadFocuses, saveFocus } from './action-plan.js';
import { BackButton, Chip } from '../parts.js';
import { NoteSheet, NotesView, PinnedNotes, useNotes } from '../notes.js';
import { msChoices, lastPlayedMs } from '../../lib/notes.js';
import { BurstPane } from './burst.js';
import { LensToggle, MS_CHIP_DEFAULT, MsSelector, PERIOD_KEYS, PeriodSelector } from './controls.js';
import { MatchupPane } from './matchup.js';
import { OverviewPane } from './overview.js';
import { PlaystylePane } from './playstyle.js';
import { ReportSummary } from './summary.js';
import { TimePane } from './time.js';
import { HomeView } from '../home.js';
import { GuideView, Tour } from '../guide.js';
import { modeLabel } from '../../lib/match.js';
import { applyScope, customRangeLabel, inCustomRange, searchScope } from '../../lib/scope.js';

var TAB_DEFS = [
  ['overview', '総合'],
  ['playstyle', '立ち回り'],
  ['burst', '覚醒'],
  ['matchup', '相性'],
  ['time', '時間帯'],
];

// 要約の上に出す対象範囲。期間・対戦形式・機体・勝敗レンズを「・」で連結する
function scopeText(periodKey, periods, ms, lens, mode) {
  var parts = [periodKey === 'all' ? '全期間' : periodKey === 'custom' ? (periods.custom ? periods.custom.label : '日付指定') : '直近' + periods[periodKey].label];
  if (modeLabel(mode)) parts.push(modeLabel(mode));
  if (ms) parts.push(ms);
  if (lens === 'win') parts.push('勝利のみ');
  else if (lens === 'loss') parts.push('敗北のみ');
  return parts.join('・');
}

// 広い画面の再分析ボタン(スマホ幅は CSS で非表示)。分析中は押せない
function ReanalyzeButton({ actions }) {
  var refreshing = useRefreshing(actions.refreshWatch);
  // 分析中の判定は押したときに行う。描画時に無効にすると、分析の終わりに再描画が無く無効のまま残る
  return html`<button type="button" class="controls-reanalyze" data-ui="reanalyze-button" disabled=${refreshing} title=${refreshing ? REFRESHING_TEXT : undefined} onClick=${actions.onReanalyze}>${refreshing ? '取り込み中' : '再分析'}</button>`;
}

function reanalyzeButton(actions) { return html`<${ReanalyzeButton} actions=${actions} />`; }

function pullAction(actions) { return actions.pullEnabled ? actions.onReanalyze : null; }

var FOCUS_STORE = { load: loadFocuses, save: saveFocus };

export function Report({ data, userKey, actions }) {
  // 期間・日付指定・対戦形式は試合一覧と共有する1つの状態。連続で更新されても合成されるよう関数形で更新する
  var scopeRef = useState({ period: 'all', customRange: null, mode: 'all' });
  var scope = scopeRef[0], setScope = scopeRef[1];
  var selectedPeriod = scope.period, customRange = scope.customRange, mode = scope.mode;
  function patchScope(patch) { setScope(function (prev) { return Object.assign({}, prev, patch); }); }
  function setSelectedPeriod(k) { patchScope({ period: k }); }
  function setMode(m) { patchScope({ mode: m }); }
  var tabRef = useState('overview');
  var activeTab = tabRef[0], setActiveTab = tabRef[1];
  var msRef = useState(null);
  var selectedMs = msRef[0], setSelectedMs = msRef[1];
  var lensRef = useState('all');
  var lens = lensRef[0], setLens = lensRef[1];
  var periodOpenRef = useState(0);
  var periodOpen = periodOpenRef[0], setPeriodOpen = periodOpenRef[1];
  var nav = useView();
  var view = nav.view;
  // 試合一覧の条件。画面を切り替えても残し、ミッションから開いたときはその条件で上書きする
  var searchState = useRef(null);
  var matchesRef = useState(data.matches || null);
  var allMatches = matchesRef[0], setAllMatches = matchesRef[1];
  var tagPartnersRef = useState(null);
  var tagPartners = tagPartnersRef[0], setTagPartners = tagPartnersRef[1];
  var msImagesRef = useState(null);
  var msImages = msImagesRef[0], setMsImages = msImagesRef[1];
  // key=userKey で再マウントされるが、念のため userKey ごとに値を持ち別ユーザーの値を表示しない
  var classRecordRef = useState(function () { return { key: userKey, record: loadClassRecord(userKey) }; });
  var classRecordState = classRecordRef[0], setClassRecordState = classRecordRef[1];
  var classRecord = classRecordState.key === userKey ? classRecordState.record : null;
  // class_record を含まない再描画（速報・キャッシュ再構築）では消さない
  useEffect(function () {
    if (data.class_record) {
      setClassRecordState({ key: userKey, record: data.class_record });
      saveClassRecord(userKey, data.class_record);
    } else if (classRecordState.key !== userKey) {
      setClassRecordState({ key: userKey, record: loadClassRecord(userKey) });
    }
  }, [data, userKey]);
  // 分析直後は結果に相方が入っている(ログイン状態を保持していなくても出せる)
  useEffect(function () {
    if (data.tag_partners) setTagPartners(data.tag_partners);
  }, [data]);
  var msNationalRef = useState(null);
  var msNational = msNationalRef[0], setMsNational = msNationalRef[1];

  // 機体名→画像URLのマップを一度だけ取得（試合一覧のサムネイル表示用）。
  useEffect(function () {
    fetch('/ms-list')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (list) {
        if (!list) return;
        var map = {};
        // 色違いは同名で後ろに並ぶ。先勝ちにして公式ランキングの画像を使う
        list.forEach(function (m) { if (m && m.Name && !map[m.Name]) map[m.Name] = m.ImageURL; });
        setMsImages(map);
      })
      .catch(function () {});
  }, []);

  // 機体名→全国統計（勝率・使用率）のマップを取得（自分の勝率との比較表示用）。
  // サーバーが起動時に読み込む静的データなので一度だけでよい。
  useEffect(function () {
    fetch('/national-ms-stats')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (list) {
        if (!list || !list.length) return;
        var map = {};
        list.forEach(function (m) { if (m && m.name) map[m.name] = m; });
        setMsNational(map);
      })
      .catch(function () {});
  }, []);

  // renderReport は同じインスタンスを再利用するため useState の初期値は初回しか効かない。
  // 速報の段階更新を受け取るには data の差し替えを明示的に取り込む必要がある。
  useEffect(function () {
    var m = data.matches;
    if (!m || !m.length) return;
    setAllMatches(function (prev) {
      return prev && prev.length >= m.length ? prev : m;
    });
  }, [data]);

  useEffect(function () {
    if (!userKey) return;
    loadMatchesFromDB(userKey).then(function (matches) {
      if (matches && matches.length > 0) setAllMatches(function (prev) {
        return prev && prev.length >= matches.length ? prev : matches;
      });
    }).catch(function () {});
    fetch('/tag-partners')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d && d.tag_partners && d.user_key === userKey) setTagPartners(d.tag_partners); })
      .catch(function () {});
  }, [userKey]);

  // view 切替時にスクロールロック解除と先頭復帰。再マウント時にも効かせるため onNavigate と二重に持つ。描画後に走ると利用者のスクロールを先頭へ戻すので layout で行う(#555)
  useLayoutEffect(function () {
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    window.scrollTo(0, 0);
  }, [view]);

  var PERIOD_LABELS = { all: '全期間', '90d': '90日', '60d': '60日', '30d': '30日', '14d': '14日', '7d': '7日', '3d': '3日', '1d': '1日' };
  var periods = {};
  PERIOD_KEYS.forEach(function (k) { periods[k] = { label: PERIOD_LABELS[k] }; });
  if (customRange) periods.custom = { label: customRangeLabel(customRange) };

  var frontendData = useMemo(function () {
    if (!allMatches || !allMatches.length) return null;
    var periodFiltered = allMatches;
    var days = PERIOD_DAYS[selectedPeriod];
    if (days) periodFiltered = filterByPlayDays(allMatches, days);
    if (selectedPeriod === 'custom' && customRange) {
      periodFiltered = allMatches.filter(function (m) { return inCustomRange(m.date, customRange); });
    }
    if (!periodFiltered.length) return { empty: true };
    // 対戦形式は期間と同じく母集団を絞る(機体一覧の件数・機体別比較も形式で揃える)
    var modeFiltered = filterByMode(periodFiltered, mode);
    if (!modeFiltered.length) return { empty: true, emptyMode: true };
    var msSummary = computeMsSummary(modeFiltered);
    var filtered = modeFiltered;
    if (selectedMs) filtered = filtered.filter(function (m) { return m.ms === selectedMs; });
    // 勝敗レンズ: 選択時はレポート全体を勝ち/負け試合のみに絞る（MS一覧は母集団のまま）
    if (lens === 'win') filtered = filtered.filter(function (m) { return m.win; });
    else if (lens === 'loss') filtered = filtered.filter(function (m) { return !m.win; });
    if (!filtered.length) return { ms_summary: msSummary };
    return {
      ms_summary: msSummary,
      time_of_day: computeTimeOfDay(filtered),
      day_of_week: computeDayOfWeek(filtered),
      daily_trend: computeDailyTrend(filtered, selectedPeriod === 'custom'),
      season: computeSeason(filtered),
      basic_stats: computeBasicStats(filtered),
      win_loss_pattern: computeWinLossPattern(filtered),
      enemy_matchup: computeEnemyMatchup(filtered),
      opponent_grade: computeOpponentGrade(filtered),
      opponent_region: computeOpponentRegion(filtered),
      partner: computePartner(filtered),
      cost_pair: computeCostPair(filtered),
      ms_pair: computeMsPair(filtered),
      dmg_contribution: computeDmgContribution(filtered),
      team_deaths: computeTeamDeathsImpact(filtered),
      burst_count: computeBurstCount(filtered),
      fall_order: computeFallOrder(filtered),
      consecutive_fall: computeConsecutiveFall(filtered),
      fall_gap: computeFallGap(filtered),
      score_rank: computeScoreRank(filtered),
      burst_timing: computeBurstTiming(filtered),
      burst_type: computeBurstType(filtered),
      burst_cross: computeBurstCross(filtered),
      burst_end_death: computeBurstEndDeath(filtered),
      overlimit: computeOverlimit(filtered),
      game_duration: computeGameDuration(filtered),
      fixed_partners: computeFixedPartners(filtered, tagPartners),
    };
  }, [allMatches, selectedPeriod, selectedMs, lens, mode, tagPartners, customRange]);

  var msStats = (frontendData && frontendData.ms_summary) || {};
  var msEntries = useMemo(function () {
    return Object.keys(msStats).sort(function (a, b) { return msStats[b].matches - msStats[a].matches; }).map(function (name) {
      return { name: name, matches: msStats[name].matches };
    });
  }, [msStats]);

  // ホームは期間で絞らないため、期間内に無い機体の解除はレポート表示中だけ行う
  useEffect(function () {
    if (view === 'report' && selectedMs && !msStats[selectedMs]) setSelectedMs(null);
  }, [msStats, view]);

  var exportReport = useMemo(function () {
    if (!allMatches || !allMatches.length) return null;
    return { msOptions: function (period) { return exportMsOptions(allMatches, period); }, build: function (scope) { return buildReportMarkdown(allMatches, tagPartners, new Date(), scope); } };
  }, [allMatches, tagPartners]);
  // ホームは期間で絞らないが、対戦形式はレポート・試合一覧と同じく効かせる
  var homeMatches = useMemo(function () { return filterByMode(allMatches || [], mode); }, [allMatches, mode]);
  var homeMsEntries = useMemo(function () {
    var counts = {};
    homeMatches.forEach(function (m) { if (m.ms) counts[m.ms] = (counts[m.ms] || 0) + 1; });
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).map(function (name) { return { name: name, matches: counts[name] }; });
  }, [homeMatches]);
  // ホーム画面のミッションは期間に依らず全期間で診断する
  var homeTargets = useMemo(function () {
    return selectedMs ? homeMatches.filter(function (m) { return m.ms === selectedMs; }) : homeMatches;
  }, [homeMatches, selectedMs]);
  var peerRef = useState(false);
  var peerOnly = peerRef[0], setPeerOnly = peerRef[1];
  var homePlan = useMemo(function () {
    return peerOnly ? computePeerPlan(homeTargets) : computeActionPlan(homeTargets);
  }, [homeTargets, peerOnly]);
  // ホームで選んだ形式に無い機体は外す(レポートの解除と同じ。チップが「1機選択」のまま空にならないように)
  useEffect(function () {
    if (view !== 'home' || !selectedMs || !homeMatches.length) return;
    if (!homeMsEntries.some(function (e) { return e.name === selectedMs; })) setSelectedMs(null);
  }, [homeMsEntries, view]);

  function showMatches(link) {
    var f = emptyFilters();
    f.myMsList = selectedMs ? [selectedMs] : [];
    f.goal = link.goal;
    f.peerOnly = link.peer === true;
    if (link.focusRange) f.focusRange = link.focusRange;
    searchState.current = { filters: f };
    // ミッションは全期間・挑戦中の枠は全形式で数えているので、試合一覧の件数と揃うよう外す
    patchScope(link.focusRange ? { period: 'all', mode: 'all' } : { period: 'all' });
    nav.onNavigate('search');
  }

  var searchScopeValue = useMemo(function () { return searchScope(selectedPeriod, customRange, mode); }, [selectedPeriod, customRange, mode]);
  function onSearchScope(key, value) { setScope(function (prev) { return applyScope(key, value, prev); }); }

  function handleCustomReport(range) {
    patchScope({ period: 'custom', customRange: range });
  }

  var fePd = useMemo(function () {
    if (frontendData && frontendData.basic_stats) {
      return { basic_stats: frontendData.basic_stats, win_loss_pattern: frontendData.win_loss_pattern };
    }
    return { basic_stats: null, win_loss_pattern: null };
  }, [frontendData]);

  // 試合一覧ビュー: allMatches（IndexedDBキャッシュ）をフロントエンドで絞り込む。期間・対戦形式だけ共有する
  var count = allMatches ? allMatches.length : null;
  // メモは Report が持つ。書くシートはどの画面からも同じものを開く
  var notes = useNotes(userKey, actions.notes, data);
  var trophies = useTrophies(userKey, actions.trophies, data, allMatches, FOCUS_STORE);
  function showTrophies() { nav.onNavigate('trophies'); }
  // どの画面でも出す。メモを書いている間は、書き終わるまで待つ
  var popup = !notes.draft && (trophies.news.length ? html`<${TrophyPopup} trophies=${trophies} onShowTrophies=${showTrophies} />`
    : html`<${Tour} key=${'tour-' + view} view=${view} onOpenGuide=${function () { nav.onNavigate('guide'); }} />`);
  var noteChoices = useMemo(function () { return msChoices(msImages, allMatches); }, [msImages, allMatches]);
  var lastMs = useMemo(function () { return lastPlayedMs(allMatches); }, [allMatches]);
  nav.badges = useTabBadges(userKey, { home: count, report: count, search: count }, view);
  if (view === 'home') {
    var msOnly = html`<div class="controls-row" data-ui="filter-bar">
        <${MsSelector} entries=${homeMsEntries} selected=${selectedMs} onSelect=${setSelectedMs} mode=${mode} onMode=${setMode} />
        ${reanalyzeButton(actions)}
      </div>`;
    return html`<${AppShell} nav=${nav} filters=${msOnly} onPull=${pullAction(actions)} canPull=${actions.canReanalyze} refreshWatch=${actions.refreshWatch}>
      <${PinnedNotes} notes=${notes} myMs=${lastMs} />
      ${modeLabel(mode) && allMatches && allMatches.length && !homeMatches.length
        ? html`<${EmptyMode} scope=${modeLabel(mode)} onReset=${function () { setMode('all'); }} />`
        : html`<${HomeView} matches=${homeMatches} focusMatches=${allMatches || []} selectedMs=${selectedMs} userKey=${userKey} plan=${homePlan} peerOnly=${peerOnly} onPeerOnly=${setPeerOnly} modeFiltered=${!!modeLabel(mode)} onShowMatches=${showMatches} laps=${trophies.laps} />`}
      <${NoteSheet} notes=${notes} choices=${noteChoices} backTo="ホーム" />
      ${popup}
    </${AppShell}>`;
  }
  if (view === 'search') {
    return html`<${AppShell} nav=${nav} trailing=${reanalyzeButton(actions)} onPull=${pullAction(actions)} canPull=${actions.canReanalyze} refreshWatch=${actions.refreshWatch}>
      <${SearchView} matches=${allMatches || []} msImages=${msImages || {}} initial=${searchState.current} scope=${searchScopeValue} onScope=${onSearchScope} notes=${notes} onChange=${function (st) { searchState.current = st; }} />
      <${NoteSheet} notes=${notes} choices=${noteChoices} backTo="試合詳細" />
      ${popup}
    </${AppShell}>`;
  }

  if (view === 'notes') {
    return html`<${AppShell} nav=${nav}>
      <${NotesView} notes=${notes} myMs=${lastMs} />
      <${NoteSheet} notes=${notes} choices=${noteChoices} backTo="メモ" />
      ${popup}
    </${AppShell}>`;
  }

  if (view === 'classrecord') {
    return html`<${AppShell} nav=${nav} trailing=${reanalyzeButton(actions)} onPull=${pullAction(actions)} canPull=${actions.canReanalyze} refreshWatch=${actions.refreshWatch}>
      <button type="button" class="search-back" data-ui="classrecord-back" aria-label="その他に戻る" onClick=${function () { nav.onNavigate('more'); }}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" /></svg>その他</button>
      <${ClassRecordView} record=${classRecord} analyzedCount=${(allMatches || []).length} />
      ${popup}
    </${AppShell}>`;
  }

  if (view === 'guide') return guideScreen(nav, popup);

  if (view === 'trophies') {
    var focus = loadFocus(userKey, selectedMs);
    var done = focus ? evaluateGoal(focus.goal, focusTargets(focus, allMatches, selectedMs), TROPHY_MATCHES).marks.length : 0;
    var challenge = {
      current: done ? { title: focus.title, done: done } : null, key: focus ? focus.goal.key : null, target: selectedMs || '全機体',
      missionFor: function (key) { return missionFor(key, homeTargets); },
      start: function (m) {
        saveFocus(userKey, selectedMs, Object.assign({ peer: false, laps: 0, since: focusSince(allMatches, new Date()) }, m));
        nav.onNavigate('home');
      },
    };
    return html`<${AppShell} nav=${nav}>
      <${BackButton} ui="trophies-back" to="その他" onClick=${function () { nav.onNavigate('more'); }} />
      <${TrophiesView} trophies=${trophies} challenge=${challenge} />
      ${popup}
    </${AppShell}>`;
  }

  if (view === 'more') {
    return html`<${AppShell} nav=${nav}>
      <${MoreView} report=${exportReport} onLogout=${actions.onLogout} onRebuildCache=${actions.onRebuildCache} onReanalyze=${function () { nav.onNavigate('home'); actions.onReanalyze(); }} autoRefresh=${actions.autoRefresh} refreshWatch=${actions.refreshWatch} passkey=${actions.passkey} onClassRecord=${function () { nav.onNavigate('classrecord'); }} onTrophies=${showTrophies} onGuide=${function () { nav.onNavigate('guide'); }} />
      ${popup}
    </${AppShell}>`;
  }

  if (!frontendData) {
    return html`<${Skeleton} actions=${actions} nav=${nav} />`;
  }

  var pane;
  if (frontendData.emptyMode) {
    pane = html`<${EmptyMode} scope=${scopeText(selectedPeriod, periods, null, 'all', mode)} onReset=${function () { setMode('all'); }} />`;
  } else if (frontendData.empty) {
    pane = html`<${EmptyPeriod} scope=${scopeText(selectedPeriod, periods, null, 'all')} onChangePeriod=${function () { setPeriodOpen(periodOpen + 1); }} />`;
  } else if (activeTab === 'playstyle') {
    pane = html`<${PlaystylePane} frontendData=${frontendData} />`;
  } else if (activeTab === 'burst') {
    pane = html`<${BurstPane} frontendData=${frontendData} />`;
  } else if (activeTab === 'matchup') {
    pane = html`<${MatchupPane} frontendData=${frontendData} lens=${lens} notes=${notes} selectedMs=${selectedMs} lastMs=${lastMs} />`;
  } else if (activeTab === 'time') {
    var timePd = { time_of_day: frontendData.time_of_day, day_of_week: frontendData.day_of_week, daily_trend: frontendData.daily_trend, season: frontendData.season };
    pane = html`<${TimePane} pd=${timePd} />`;
  } else {
    pane = html`<${OverviewPane} pd=${fePd} selectedMs=${selectedMs} lens=${lens} frontendData=${frontendData} msNational=${msNational || {}} />`;
  }

  var filters = html`<div class="controls-row" data-ui="filter-bar">
        <${PeriodSelector} periods=${periods} selected=${selectedPeriod} onSelect=${setSelectedPeriod}
          userKey=${userKey} onCustomReport=${handleCustomReport} openSignal=${periodOpen} customRange=${customRange} />
        <${MsSelector} entries=${msEntries} selected=${selectedMs} onSelect=${setSelectedMs} mode=${mode} onMode=${setMode} />
        <${LensToggle} lens=${lens} onSelect=${setLens} />
        ${reanalyzeButton(actions)}
      </div>`;
  var tabs = html`<div class="tabs" role="tablist">${TAB_DEFS.map(function (t) {
        return html`<button data-ui="tab" role="tab" aria-selected=${activeTab === t[0]} class=${'tab' + (activeTab === t[0] ? ' active' : '')}
          onClick=${function () { setActiveTab(t[0]); }}>${t[1]}</button>`;
      })}</div>`;

  return html`<${AppShell} filters=${filters} tabs=${tabs} onPull=${pullAction(actions)} canPull=${actions.canReanalyze} refreshWatch=${actions.refreshWatch} nav=${nav}>
    ${!frontendData.empty && html`<${ReportSummary} activeTab=${activeTab} frontendData=${frontendData} scope=${scopeText(selectedPeriod, periods, selectedMs, lens, mode)} />`}

    ${pane}
    <${NoteSheet} notes=${notes} choices=${noteChoices} backTo="レポート" />
    ${popup}
  </${AppShell}>`;
}

// 日付指定で期間内の試合が0件のとき、本文の代わりに出す(絞り込み行は本物のまま残し、期間を変えて戻れる)
function EmptyPeriod({ scope, onChangePeriod }) {
  return html`<div class="report-empty" data-ui="empty-state" role="status">
    <b>この期間の試合はありません</b>
    <p>${scope} に試合がありません。期間を広げると表示されます。</p>
    <button type="button" class="ui-action" data-ui="empty-action" onClick=${onChangePeriod}>期間を変更</button>
  </div>`;
}

// 対戦形式で絞って0件のとき。形式は機能追加後に取り込んだ試合にしか無いので、その旨と戻す操作を出す
function EmptyMode({ scope, onReset }) {
  return html`<div class="report-empty" data-ui="empty-state" role="status">
    <b>この対戦形式の試合はありません</b>
    <p>${scope} に試合がありません。対戦形式は、この機能の追加後に取り込んだ試合にだけ記録されています。</p>
    <button type="button" class="ui-action" data-ui="empty-action" onClick=${onReset}>全形式に戻す</button>
  </div>`;
}

// 試合データが要らないので、読み込み中(Skeleton)でも同じものを出す
function guideScreen(nav, popup) {
  return html`<${AppShell} nav=${nav}>
    <${BackButton} ui="guide-back" to="その他" onClick=${function () { nav.onNavigate('more'); }} />
    <${GuideView} />
    ${popup}
  </${AppShell}>`;
}

// ログイン成功後、データ到着までのダッシュボード骨組み表示
export function Skeleton({ actions, nav }) {
  var own = useView();
  var n = nav || own;
  function bar(w, h, mb) {
    return html`<div class="skel" data-ui="skeleton" style=${{ width: w, height: h + 'px', marginBottom: (mb || 0) + 'px' }}></div>`;
  }
  var filters = html`<div class="controls-row" style=${{ opacity: 0.5, pointerEvents: 'none' }}>
        <${Chip} expanded=${false}><span class="ui-chip-text">全期間</span></${Chip}>
        <${Chip} expanded=${false}><span class="ui-chip-text">${MS_CHIP_DEFAULT}</span></${Chip}>
        <${LensToggle} lens=${'all'} onSelect=${function () {}} />
      </div>`;
  var tabs = html`<div class="tabs" role="tablist" style=${{ opacity: 0.5, pointerEvents: 'none' }}>
        ${TAB_DEFS.map(function (t) {
          return html`<button data-ui="tab" role="tab" aria-selected=${t[0] === 'overview'} class=${'tab' + (t[0] === 'overview' ? ' active' : '')} disabled>${t[1]}</button>`;
        })}
      </div>`;
  if (n.view === 'guide') return guideScreen(n);
  if (n.view === 'home') {
    var msOnly = html`<div class="controls-row" style=${{ opacity: 0.5, pointerEvents: 'none' }}>
        <${Chip} expanded=${false}><span class="ui-chip-text">${MS_CHIP_DEFAULT}</span></${Chip}>
      </div>`;
    return html`<${AppShell} filters=${msOnly} nav=${n}>
      <div class="panel">${bar('40%', 16, 14)}${[0, 1, 2].map(function () { return bar('100%', 14, 10); })}</div>
      <div class="panel">${bar('30%', 16, 14)}${bar('100%', 160)}</div>
    </${AppShell}>`;
  }
  if (n.view === 'more') {
    return html`<${AppShell} nav=${n}>
      <${MoreView} onLogout=${actions.onLogout} onRebuildCache=${actions.onRebuildCache} onReanalyze=${function () { n.onNavigate('home'); actions.onReanalyze(); }} autoRefresh=${actions.autoRefresh} refreshWatch=${actions.refreshWatch} passkey=${actions.passkey} onClassRecord=${function () { n.onNavigate('classrecord'); }} onTrophies=${function () { n.onNavigate('trophies'); }} onGuide=${function () { n.onNavigate('guide'); }} />
    </${AppShell}>`;
  }
  return html`<${AppShell} filters=${filters} tabs=${tabs} nav=${n}>
    <div class="report-summary">
      <div class="ui-summary">${bar('30%', 14, 10)}${bar('40%', 44, 20)}${bar('100%', 56)}</div>
    </div>
    <div class="panel">
      ${bar('30%', 16, 14)}${bar('100%', 220)}
    </div>
    <div class="panel">
      ${bar('24%', 16, 14)}
      ${[0, 1, 2, 3].map(function () { return bar('100%', 14, 10); })}
    </div>
  </${AppShell}>`;
}

// 通算戦績は /result でしか届かないため、リロード後も表示できるよう最終取得値を user_key 付きで保持する
export var CLASS_RECORD_KEY = 'catalyzer_class_record';

function loadClassRecord(userKey) {
  try {
    var v = JSON.parse(localStorage.getItem(CLASS_RECORD_KEY));
    return userKey && v && v.user_key === userKey && v.record && v.record.total ? v.record : null;
  } catch (e) {
    return null;
  }
}

function saveClassRecord(userKey, record) {
  if (!userKey) return;
  try { localStorage.setItem(CLASS_RECORD_KEY, JSON.stringify({ user_key: userKey, record: record })); } catch (e) {}
}
