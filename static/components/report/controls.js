import { html, useEffect, useRef, useState } from '../../htm-preact-standalone.js';
import { Chip, ToggleGroup } from '../parts.js';
import { RangeCalendar } from '../ui.js';
import { Popover, usePopover } from '../popover.js';
import { MODE_LABELS, modeLabel } from '../../lib/match.js';
import { PARTNER_CHOICE_MIN } from '../../analysis/stats.js';

export var PERIOD_KEYS = ['all', '90d', '60d', '30d', '14d', '7d', '3d', '1d'];

// --- Time selector ---

var MINUTES_START = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
var MINUTES_END = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 59];

function TimeSelector({ hour, minute, onChangeHour, onChangeMinute, isEnd }) {
  var hours = [];
  for (var h = 0; h < 24; h++) hours.push(h);
  var minutes = isEnd ? MINUTES_END : MINUTES_START;

  return html`<div class="time-sel">
    <select class="time-select" value=${hour} onChange=${function (e) { onChangeHour(parseInt(e.target.value)); }}>
      ${hours.map(function (h) { return html`<option value=${h}>${String(h).padStart(2, '0')}時</option>`; })}
    </select>
    <span class="time-colon">:</span>
    <select class="time-select" value=${minute} onChange=${function (e) { onChangeMinute(parseInt(e.target.value)); }}>
      ${minutes.map(function (m) { return html`<option value=${m}>${String(m).padStart(2, '0')}分</option>`; })}
    </select>
  </div>`;
}

// --- Period selector (GCP/AWS style dropdown) ---

export function PeriodSelector({ periods, selected, onSelect, userKey, onCustomReport, openSignal, customRange }) {
  var keys = PERIOD_KEYS.filter(function (k) { return periods[k]; });
  var pop = usePopover({ mode: 'sheet-bottom', lockScroll: true });
  var isOpen = pop.isOpen;
  var customRef = useState(false);
  var showCustom = customRef[0], setShowCustom = customRef[1];
  var errorRef = useState('');
  var customError = errorRef[0], setCustomError = errorRef[1];

  // カスタム日時の状態（日付文字列 + 時/分）
  var startDateRef = useState('');
  var startDate = startDateRef[0], setStartDate = startDateRef[1];
  var startHourRef = useState(0);
  var startHour = startHourRef[0], setStartHour = startHourRef[1];
  var startMinRef = useState(0);
  var startMin = startMinRef[0], setStartMin = startMinRef[1];
  var endDateRef = useState('');
  var endDate = endDateRef[0], setEndDate = endDateRef[1];
  var endHourRef = useState(23);
  var endHour = endHourRef[0], setEndHour = endHourRef[1];
  var endMinRef = useState(59);
  var endMin = endMinRef[0], setEndMin = endMinRef[1];
  var timeRef = useState(false);
  var showTime = timeRef[0], setShowTime = timeRef[1];

  var customElRef = useRef(null);

  // 日付指定を開いたらカレンダーが見えるようドロップダウン内でスクロールする
  useEffect(function () {
    if (showCustom && customElRef.current) {
      customElRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [showCustom]);

  // 親が openSignal を増やすたびにシートを開く(空の状態の「期間を変更」)。再マウント時は消費済みとして開かない
  var seenSignal = useRef(openSignal);
  useEffect(function () {
    if (openSignal === seenSignal.current) return;
    seenSignal.current = openSignal;
    pop.open();
  }, [openSignal]);

  // hooks の後ろで判定する（#446）
  if (keys.length <= 1 && !userKey) return null;

  var currentLabel = selected === 'custom'
    ? (periods.custom ? periods.custom.label : '日付指定')
    : (periods[selected] ? periods[selected].label : '全期間');

  function selectPreset(k) {
    onSelect(k);
    pop.close();
    setShowCustom(false);
  }

  // 試合一覧で選んだ日付も入るので、開くときに現在の日付指定を読み込む(古い値で上書きしない)
  function fillCustom() {
    if (!customRange) return;
    var s = customRange.start || '', e = customRange.end || '';
    setStartDate(s.slice(0, 10)); setEndDate(e.slice(0, 10));
    setStartHour(s ? Number(s.slice(11, 13)) : 0); setStartMin(s ? Number(s.slice(14, 16)) : 0);
    setEndHour(e ? Number(e.slice(11, 13)) : 23); setEndMin(e ? Number(e.slice(14, 16)) : 59);
    setShowTime((!!s && s.slice(11) !== '00:00') || (!!e && e.slice(11) !== '23:59'));
  }

  function formatDt(date, hour, min) {
    return date + ' ' + String(hour).padStart(2, '0') + ':' + String(min).padStart(2, '0');
  }

  function handleCustomApply() {
    if (!startDate || !endDate) {
      setCustomError('開始日と終了日をカレンダーから選択してください');
      return;
    }
    var start = showTime ? formatDt(startDate, startHour, startMin) : startDate + ' 00:00';
    var end = showTime ? formatDt(endDate, endHour, endMin) : endDate + ' 23:59';
    setCustomError('');
    onCustomReport({ start: start, end: end });
    pop.close();
  }

  return html`<div class="period-selector" ref=${pop.rootRef}>
    <${Chip} ui="period-trigger" expanded=${isOpen} active=${selected !== 'all'} onClick=${pop.toggle}><span class="ui-chip-text">${currentLabel}</span></${Chip}>
    <${Popover} pop=${pop} panelClass="period-dropdown" backdropClass="period-backdrop" ui="period-panel" title="期間">
      <div class="period-dropdown-list">
        ${keys.map(function (k) {
          return html`<button data-ui="period-item" class=${'period-dropdown-item' + (selected === k ? ' active' : '')}
            onClick=${function () { selectPreset(k); }}>${periods[k].label}</button>`;
        })}
        ${userKey && html`<button data-ui="period-item" class=${'period-dropdown-item period-dropdown-custom' + (showCustom ? ' active' : '')}
          onClick=${function () { if (!showCustom) fillCustom(); setShowCustom(!showCustom); }}>日付指定</button>`}
      </div>
      ${showCustom && html`<div class="period-custom" ref=${customElRef}>
        <div class="period-custom-range">
          <div class="period-custom-col">
            <span class="period-custom-title">開始: ${startDate || '未選択'}${showTime ? ' ' + String(startHour).padStart(2, '0') + ':' + String(startMin).padStart(2, '0') : ''}</span>
          </div>
          <div class="period-custom-col">
            <span class="period-custom-title">終了: ${endDate || '未選択'}${showTime ? ' ' + String(endHour).padStart(2, '0') + ':' + String(endMin).padStart(2, '0') : ''}</span>
          </div>
        </div>
        <${RangeCalendar} startDate=${startDate} endDate=${endDate} onSelectStart=${setStartDate} onSelectEnd=${setEndDate} />
        ${showTime && html`<div class="period-custom-range" style="margin-top:8px">
          <div class="period-custom-col">
            <span style="font-size:0.875rem;color:var(--muted)">開始時刻</span>
            <${TimeSelector} hour=${startHour} minute=${startMin}
              onChangeHour=${setStartHour} onChangeMinute=${setStartMin} />
          </div>
          <div class="period-custom-col">
            <span style="font-size:0.875rem;color:var(--muted)">終了時刻</span>
            <${TimeSelector} hour=${endHour} minute=${endMin}
              onChangeHour=${setEndHour} onChangeMinute=${setEndMin} isEnd />
          </div>
        </div>`}
        <button class="period-time-toggle" onClick=${function () { setShowTime(!showTime); }}>
          ${showTime ? '時刻指定を解除' : '時刻を指定'}</button>
        <button class="period-custom-apply" data-ui="period-apply" onClick=${handleCustomApply}>適用</button>
        ${customError && html`<p class="period-custom-error">${customError}</p>`}
      </div>`}
    </${Popover}>
  </div>`;
}

var LIST_OPTIONS = [{ value: 'ms', label: '機体' }, { value: 'partner', label: '相方' }];
var MODE_OPTIONS = [{ value: 'all', label: '全形式' }, { value: 'shuffle', label: MODE_LABELS.shuffle }, { value: 'fixed', label: MODE_LABELS.fixed }];

// 未選択なら「絞り込み」、選んだら選んだものを出す。絞り込み行を1段に収めるため形式は略称(ui-check の oneRow で検査)
var CHIP_MODE_LABELS = { shuffle: 'シャフ', fixed: '固定' };
export var MS_CHIP_DEFAULT = '絞り込み';
// 相方も選ぶと3つを並べきれないので、2つ以上なら件数だけを出す
export function msChipLabel(selected, mode, partner) {
  if (partner) {
    var n = 1 + (selected ? 1 : 0) + (modeLabel(mode) ? 1 : 0);
    return n > 1 ? '絞り込み' + n + '件' : '相方1人';
  }
  var m = modeLabel(mode) ? CHIP_MODE_LABELS[mode] : '';
  if (selected) return m ? '1機・' + m : '1機選択';
  return m || MS_CHIP_DEFAULT;
}

// onMode を渡すとシートの先頭で対戦形式も選べる(絞り込み行を1段に収めるため同居させる)
// partners を渡すと、一覧を機体と相方で切り替えて相方でも絞れる
export function MsSelector({ entries, selected, onSelect, mode, onMode, partners, partner, onPartner }) {
  var listRef = useState('ms');
  var hasPartners = !!onPartner && (partners.length > 0 || !!partner);
  var list = hasPartners ? listRef[0] : 'ms';
  var pop = usePopover({ mode: 'sheet-bottom', lockScroll: true });
  var isOpen = pop.isOpen;
  var label = msChipLabel(selected, mode, partner);
  var isSelected = !!selected || !!modeLabel(mode) || !!partner;
  return html`<div class="ms-topbar-wrap" ref=${pop.rootRef}>
    <${Chip} ui="ms-trigger" expanded=${isOpen} active=${isSelected} onClick=${pop.toggle}><span class="ui-chip-text">${label}</span></${Chip}>
    <${Popover} pop=${pop} panelClass="ms-topbar-dropdown" backdropClass="ms-topbar-backdrop" ui="ms-panel" title=${(onMode ? '対戦形式・機体' : '機体') + (hasPartners ? '・相方' : '')}>
      ${onMode && html`<div class="ms-topbar-mode"><${ToggleGroup} ui="mode-toggle" label="対戦形式" options=${MODE_OPTIONS} value=${modeLabel(mode) ? mode : 'all'} onChange=${onMode} /></div>`}
      ${hasPartners && html`<div class="ms-topbar-mode"><${ToggleGroup} ui="filter-list" label="選ぶもの" options=${LIST_OPTIONS} value=${list} onChange=${listRef[1]} /></div>`}
      ${list === 'partner' ? html`
      <button data-ui="partner-item" aria-pressed=${!partner} class=${'ms-topbar-item' + (!partner ? ' active' : '')}
        onClick=${function () { onPartner(null); pop.close(); }}>全ての相方</button>
      ${partners.map(function (p) {
        return html`<button data-ui="partner-item" aria-pressed=${p.active} class=${'ms-topbar-item' + (p.active ? ' active' : '')}
          onClick=${function () { onPartner(p.name); pop.close(); }}>${p.name} <span style="color:var(--muted)">(${p.matches}戦)</span></button>`;
      })}
      <p class="ms-topbar-note">${PARTNER_CHOICE_MIN}試合以上組んだ相方を出しています</p>` : html`
      <button data-ui="ms-item" class=${'ms-topbar-item' + (!selected ? ' active' : '')}
        onClick=${function () { onSelect(null); pop.close(); }}>全機体</button>
      ${entries.map(function (e) {
        return html`<button data-ui="ms-item" class=${'ms-topbar-item' + (selected === e.name ? ' active' : '')}
          onClick=${function () { onSelect(e.name); pop.close(); }}>${e.name} <span style="color:var(--muted)">(${e.matches}戦)</span></button>`;
      })}`}
    </${Popover}>
  </div>`;
}

var LENS_OPTIONS = [{ value: 'all', label: '全体' }, { value: 'win', label: '勝利' }, { value: 'loss', label: '敗北' }];

export function LensToggle({ lens, onSelect }) {
  return html`<${ToggleGroup} ui="lens-toggle" label="勝敗" options=${LENS_OPTIONS} value=${lens} onChange=${onSelect} />`;
}
