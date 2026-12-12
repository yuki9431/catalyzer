// 文字列検索の照合用の正規化。import を持たない

// 全角半角(NFKC)と大文字小文字を区別しない形にする
export function foldWidth(s) {
  return String(s == null ? '' : s).normalize('NFKC').toLowerCase();
}
