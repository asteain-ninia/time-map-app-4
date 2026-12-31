// 地物一覧の絞り込み。名前と種別を続けて検索する旧来の意味を保ち、作業メモだけの一致を区別する。

import { stripInvisible, stripInvisibleThenTrim } from '../../domain/text';
import { toSearchableText } from './sanitize';

export function foldForFilter(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

export interface LedgerSearch {
  /** 実際に入力が空か。不可視文字だけの入力は、空欄とは区別する。 */
  readonly empty: boolean;
  readonly label: string;
  readonly memo: string;
}

/** 空欄はすべての行。作業メモは文字どおり検索し、見えない文字や空白の揺れを整える。 */
export function ledgerSearch(query: string): LedgerSearch {
  const trimmed = query.trim();
  return {
    empty: trimmed === '',
    // 名前・種別は従来どおり、語の途中の空白を畳まない。不可視文字は双方から取り除く。
    label: foldForFilter(stripInvisibleThenTrim(trimmed)),
    memo: foldForFilter(toSearchableText(trimmed)),
  };
}

export const LEDGER_MATCH = { Label: 'label', Memo: 'memo', None: 'none' } as const;
export type LedgerMatch = (typeof LEDGER_MATCH)[keyof typeof LEDGER_MATCH];

// 一覧の材料または錨の地物を覚えに使う。入力を 1 文字変えるたびに長い作業メモを整えない。
// 地物の材料が無くなればこの覚えも捨てられる。文そのものが変わった場合は新しく整える。
const searchableMemos = new WeakMap<object, { readonly raw: string; readonly folded: string }>();
function searchableMemo(raw: string, source?: object): string {
  if (raw === '') return '';
  if (source === undefined) return foldForFilter(toSearchableText(raw));
  const cached = searchableMemos.get(source);
  if (cached !== undefined && cached.raw === raw) return cached.folded;
  const folded = foldForFilter(toSearchableText(raw));
  searchableMemos.set(source, { raw, folded });
  return folded;
}

/**
 * 名前・種別（通史だけは従来の年付き見出し）に当たれば今までの表示。作業メモだけに当たればその理由を出す。
 * 年など他の記録の属性値を検索対象に足さない。
 */
export function matchLedgerSearch(
  query: LedgerSearch, label: string, kindLabel: string, workingMemo: string, memoSource?: object,
): LedgerMatch {
  if (query.empty || (query.label !== '' && foldForFilter(stripInvisible(`${label} ${kindLabel}`)).includes(query.label))) {
    return LEDGER_MATCH.Label;
  }
  if (query.memo !== '' && searchableMemo(workingMemo, memoSource).includes(query.memo)) return LEDGER_MATCH.Memo;
  return LEDGER_MATCH.None;
}
