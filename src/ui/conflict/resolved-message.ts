// 重なりを解消した後に、状態行へ出す文。どの重なりを片付けたかを言う。

import type { Conflict } from '../../domain/consistency/index';
import type { FeatureId } from '../../domain/ids';
import { formatTimePoint } from '../timeline/time-display';

import { RESOLVED_STRINGS } from './strings';

/**
 * 作ろうとした地物 `createdIds` のうち、どの年にも残らなかったものを伝える文。無ければ空文字列。
 * 言わないと、「実行しました」だけで作れたように読める。直轄領は自動でできるものなので渡さない。
 */
export function neverCreatedText(
  createdIds: readonly FeatureId[],
  answered: readonly Conflict[],
  after: {
    readonly histories: readonly { readonly featureId: FeatureId; readonly series: { readonly entries: readonly unknown[] } }[];
  },
): string {
  const names = createdIds
    .filter((id) => !after.histories.some((h) => h.featureId === id && h.series.entries.length > 0))
    .flatMap((id) => answered.flatMap(({ a, b }) => [a, b]).find((side) => side.featureId === id)?.displayName ?? []);
  return names.length === 0 ? '' : RESOLVED_STRINGS.neverCreated(names);
}

/**
 * 解消した重なりから、状態行の文を作る。年は、最初の 1 件の重なりの年（範囲なら最初の年）。
 * 一覧が空なら null。
 */
export function conflictResolvedMessage(conflicts: readonly Conflict[]): string | null {
  const first = conflicts[0];
  if (first === undefined) return null;
  const when = formatTimePoint(first.time.kind === 'point' ? first.time.at : first.time.from);
  return conflicts.length === 1
    ? RESOLVED_STRINGS.one(first.a.displayName, first.b.displayName, when)
    : RESOLVED_STRINGS.many(first.a.displayName, first.b.displayName, conflicts.length - 1, when);
}
