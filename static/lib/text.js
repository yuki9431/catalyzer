// 文字列検索の照合用の正規化。import を持たない

// 全角半角(NFKC)・大文字小文字・ひらがなカタカナを区別しない形にする。ひらがなはカタカナに寄せる
export function foldSearch(s) {
  return String(s == null ? '' : s).normalize('NFKC').toLowerCase()
    .replace(/[ぁ-ゖ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 0x60); });
}
