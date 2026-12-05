// パスキーの通知文言と設定行の純粋ロジック。import を持たない
var LIMIT_MESSAGE = 'バンダイナムコID のパスキーが上限の5件に達しているため、パスキーを登録しませんでした。不要なパスキーをバンダイナムコID のパスキー設定で削除すると、次回のログインで登録できます。';
var FAILED_MESSAGE = 'パスキーを登録できませんでした。次回もパスワードでログインしてください。';
var LOCAL_ONLY_MESSAGE = 'catalyzer に保存したパスキーは削除しましたが、バンダイナムコID 側のパスキーは削除できませんでした。バンダイナムコID のパスキー設定から削除してください。';

var REVOKE_FAILED_MESSAGE = '保存したパスキーを削除できませんでした。バンダイナムコID のパスキー設定から削除してください。';

// 登録結果(/result の passkey)の通知。limit/failed 以外は出さない
export function registerNotice(result) {
  if (result === 'limit') return { tone: 'warn', message: LIMIT_MESSAGE };
  if (result === 'failed') return { tone: 'warn', message: FAILED_MESSAGE };
  return null;
}

// 解除結果の通知。removed は設定画面だけで出す(ログアウトでは warn だけ出す)
export function revokeNotice(result) {
  if (result === 'local_only') return { tone: 'warn', message: LOCAL_ONLY_MESSAGE };
  if (result === 'failed') return { tone: 'warn', message: REVOKE_FAILED_MESSAGE };
  if (result === 'removed') return { tone: 'info', message: 'パスキーを解除しました。' };
  return null;
}

// 設定画面の行。解除ボタンは登録済みのときだけ
export function passkeyRow(registered) {
  return {
    key: 'passkey-status',
    main: 'パスキー',
    sub: registered ? '登録済み。バンダイナムコID のログインが切れたとき、ログイン状態の保持(30日間)の範囲内でパスキーで入り直します' : 'ログイン時に「パスキーを登録」を選ぶと登録できます',
    canRevoke: !!registered,
  };
}
