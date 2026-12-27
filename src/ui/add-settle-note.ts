// B39 — 追加の確定のあとに、状態行で「上位領域を整えられなかった」と言うかの判定と、文のつなぎ方。
//
// `useToolHost.ts` の `recordAddCommit`（直接の確定）と、重なりの板を通った確定の両方がこれを通す。判定と文の組み立てを
// App から切り出したのは、動きを単体で固定するため（`add-settle-note.test.tsx`。2026-11-08 の審査の 5）。
//
// 整えられない年をこの確定が新しく作る形は確定の前に断る（`refuseUnsettledParent`）ので、ここで言うのは、確定の前から
// その形だったファイル（読み込みの修復で「そのまま残す」を選んだもの）へ足したときである。
//
// 「整えられなかった」は、描いた年の上位領域だけでなく、上位領域が **どこかの年で** 形を持ったまま下位領域を
// 持つ末端のまま残っているかで見る（`parentLeftLeafWithChildren`。描いた年には集約地物でも、後の年に末端へ戻る
// 錨の作り替えに失敗した形を見落とさない。審査の 3(c)）。

import { parentLeftLeafWithChildren } from '../domain/editing/settle-after-add';
import { FEATURE_KIND } from '../domain/feature';
import type { FeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/serialize';
import type { Calendar } from '../domain/time/calendar';
import type { TimePoint } from '../domain/time/time-point';
import { featureByIdAt } from './live-lookup';
import { APP_STRINGS } from './shell/strings';

/**
 * 確定した追加（`state` は確定後の状態、`newFeatureId` は足した地物、`at` は描いた年）について、上位領域を
 * その場で整えられなかったなら状態行の 1 文、整った・面でない・上位領域が無いなら null。
 */
export function addParentNotSettledNote(
  state: DomainProject,
  newFeatureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): string | null {
  const added = featureByIdAt(state, at, newFeatureId);
  if (added === undefined || added.kind !== FEATURE_KIND.Leaf || added.parentId === undefined) return null;
  return parentLeftLeafWithChildren(state, added.parentId, calendar) ? APP_STRINGS.addParentNotSettled : null;
}

/**
 * 重なりの板を通った確定の、状態行に表示する文。`resolved` は「◯◯の重なりを解消しました（年）」
 * （無ければ null）、`addNote` は {@link addParentNotSettledNote} の結果。両方あれば句点で区切ってつなぐ。
 * 解消の文が無くても「整えられなかった」は含める。どちらも無ければ null（状態行は変えない）。
 */
export function addCommitStatusText(resolved: string | null, addNote: string | null): string | null {
  if (addNote === null) return resolved;
  if (resolved === null) return addNote;
  return APP_STRINGS.resolvedThenAddParentNotSettled(resolved);
}
