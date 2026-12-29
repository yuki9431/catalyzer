// プレイ日(朝5時区切り)の計算。import を持たない
// 深夜の試合を前日の続きとして扱うため、日付の切り替えを朝5時にする
var DAY_START_HOUR = 5;

// 試合日時は JST なので、端末のタイムゾーンに関わらず JST で数える
var JST_OFFSET_HOURS = 9;
var HOUR_MS = 3600e3;
function ymd(t) { return new Date(t).toISOString().slice(0, 10); }

// 'YYYY-MM-DD HH:MM' の試合日時を、差を取るための分にする
export function matchMinutes(date) {
  return Date.parse(date.slice(0, 10) + 'T' + (date.slice(11, 16) || '12:00') + ':00Z') / 60000;
}

// 試合日時が属するプレイ日
export function playDay(date) {
  return ymd(matchMinutes(date) * 60000 - DAY_START_HOUR * HOUR_MS);
}

export function currentPlayDay(now) {
  return ymd(now.getTime() + (JST_OFFSET_HOURS - DAY_START_HOUR) * HOUR_MS);
}

// 今の日時を、試合日時と同じ 'YYYY-MM-DD HH:MM'(JST)で返す
export function nowJst(now) {
  return new Date(now.getTime() + JST_OFFSET_HOURS * HOUR_MS).toISOString().slice(0, 16).replace('T', ' ');
}
