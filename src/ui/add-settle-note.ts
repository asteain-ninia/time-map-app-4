// 追加の確定の後に、「上位領域を整えられなかった」と状態行で言うかの判定と、文のつなぎ方。
// 直接の確定と、重なりを解決した後の確定の両方が使う。
//
// 整えられない年を新しく作る確定は、その前に断る（`refuseUnsettledParent`）。ここで言うのは、
// 確定の前からその形だったファイルへ追加したとき。
//
// 描いた年だけでなく、上位領域がどこかの年で、形を持ったまま下位領域を持っていないかを見る。
// 描いた年には集約地物でも、より新しい年の錨の作り替えに失敗していることがある。

import { parentLeftLeafWithChildren } from '../domain/editing/settle-after-add';
import { FEATURE_KIND } from '../domain/feature';
import type { FeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/serialize';
import type { Calendar } from '../domain/time/calendar';
import type { TimePoint } from '../domain/time/time-point';
import { featureByIdAt } from './live-lookup';
import { APP_STRINGS } from './shell/strings';

/**
 * 上位領域を整えられなかった場合に状態行の文を返す。整った場合、面でない場合、上位領域が無い場合は
 * null。`state` は確定後の状態、`at` は描いた年。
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
 * 重なりを解決して確定した後に、状態行に表示する文。`resolved` は解決の文、`addNote` は
 * {@link addParentNotSettledNote} の結果。両方あれば句点でつなぎ、どちらも無ければ null。
 */
export function addCommitStatusText(resolved: string | null, addNote: string | null): string | null {
  if (addNote === null) return resolved;
  if (resolved === null) return addNote;
  return APP_STRINGS.resolvedThenAddParentNotSettled(resolved);
}
