// 作業メモを検索用の文字列に整える（FR-116）。

import { stripInvisible } from '../../domain/text';

/**
 * 見えない文字を除き、続く空白を 1 つにして両端を落とす。`*` や `<` は利用者が打った文字なので
 * 残す。見えない文字は `\s` に当たらないものがあるので、先に除く。
 */
export function toSearchableText(raw: string): string {
  return stripInvisible(raw).replace(/\s+/g, ' ').trim();
}
