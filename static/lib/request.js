// 分析の API 呼び出しと、失敗を画面に出す文言にする純粋ロジック。DOM と import を持たない

export var NETWORK_ERROR = '通信に失敗しました。通信環境を確かめて、もう一度お試しください。';
export var SERVER_ERROR = 'サーバーに接続できませんでした。時間をおいてもう一度お試しください。';
export var UNKNOWN_ERROR = '分析に失敗しました。もう一度お試しください。';

// 画面にそのまま出せる文言の例外。retry はやり直せば済む失敗で、案内に「再分析」を付ける
export function userError(message, retry) {
  var e = new Error(message);
  e.forUser = true;
  e.retry = !!retry;
  return e;
}

// 応答を { res, data } で返す。落ちた直後のサーバーは JSON でない応答を返しうる
export async function requestJSON(url, opts) {
  var res, data;
  try { res = await fetch(url, opts); } catch (e) { throw userError(NETWORK_ERROR, true); }
  try { data = await res.json(); } catch (e) { throw userError(res.ok ? NETWORK_ERROR : SERVER_ERROR, true); }
  return { res: res, data: data };
}

// POST とジョブの応答エラー。409(他で取得中)は失敗ではなく案内として info で出す。404 はサーバーの再起動でジョブが消えたとき
export function apiError(res, data) {
  var e = userError(data.error, res.status === 404);
  e.tone = res.status === 409 ? 'info' : 'error';
  return e;
}

// 画面に出す文言。ブラウザやコードの例外(英語)はそのまま出さず、原因を追えるようコンソールに残す
export function failureMessage(e) {
  if (e.forUser) return e.message;
  console.error(e);
  return UNKNOWN_ERROR;
}
