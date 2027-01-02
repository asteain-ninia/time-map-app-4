// 重なりを解消した後に、状態行へ表示する文。どの重なりを解消したかを示す。

import type { Conflict } from '../../domain/consistency/index';
import type { FeatureId } from '../../domain/ids';
import { formatTimePoint } from '../timeline/time-display';

import { RESOLVED_STRINGS } from './strings';

/**
 * 作成しようとした地物 `createdIds` のうち、どの年にも残らなかったものを通知するメッセージ。
 * 無ければ空文字。表示しないと、「実行しました」だけでは作成できたように見えてしまう。直轄領は
 * 自動生成されるため渡さない。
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
 * 解消した重なりから、ステータスバーに表示するメッセージを作成する。年は最初の 1 件の重なりの年
 * （範囲の場合は最初の年）を使う。一覧が空なら null。
 */
export function conflictResolvedMessage(conflicts: readonly Conflict[]): string | null {
  const first = conflicts[0];
  if (first === undefined) return null;
  const when = formatTimePoint(first.time.kind === 'point' ? first.time.at : first.time.from);
  return conflicts.length === 1
    ? RESOLVED_STRINGS.one(first.a.displayName, first.b.displayName, when)
    : RESOLVED_STRINGS.many(first.a.displayName, first.b.displayName, conflicts.length - 1, when);
}
