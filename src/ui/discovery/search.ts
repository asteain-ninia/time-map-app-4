// 地物一覧の絞り込み。名前と種別を続けて検索する旧来の意味を保ち、作業メモだけの一致を区別する。

import { toSearchableText } from './sanitize';

export function foldForFilter(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

export interface LedgerSearch {
  readonly label: string;
  readonly memo: string;
}

/** 空欄はすべての行。作業メモは文字どおり検索し、見えない文字や空白の揺れを整える。 */
export function ledgerSearch(query: string): LedgerSearch {
  const trimmed = query.trim();
  return { label: foldForFilter(trimmed), memo: foldForFilter(toSearchableText(trimmed)) };
}

export const LEDGER_MATCH = { Label: 'label', Memo: 'memo', None: 'none' } as const;
export type LedgerMatch = (typeof LEDGER_MATCH)[keyof typeof LEDGER_MATCH];

/**
 * 名前・種別（通史だけは従来の年付き見出し）に当たれば今までの表示。作業メモだけに当たればその理由を出す。
 * 年など他の記録の属性値を検索対象に足さない。
 */
export function matchLedgerSearch(
  query: LedgerSearch, label: string, kindLabel: string, workingMemo: string,
): LedgerMatch {
  if (query.label === '' || foldForFilter(`${label} ${kindLabel}`).includes(query.label)) return LEDGER_MATCH.Label;
  if (query.memo !== '' && foldForFilter(toSearchableText(workingMemo)).includes(query.memo)) return LEDGER_MATCH.Memo;
  return LEDGER_MATCH.None;
}
