// まとめての種別付けを、根を丸ごと入れ替える 1 つの取り消し単位にする。

import { createEditProposal } from '../domain/consistency/index';
import { createStateSwapCommand, defineCommandKind, type Command } from '../domain/command/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import type { DomainId, FeatureId } from '../domain/ids';
import type { FeatureSnapshot } from '../domain/editing/index';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { featureByIdAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { withKindLabel, normalizeKindLabel } from '../domain/feature';
import type { TimePoint } from '../domain/time/time-point';
import { type DomainRoot, calendar } from './consistency-context';

/** 一括編集（まとめての種別付け）の識別子。 */
const BULK_EDIT_COMMIT_KIND = defineCommandKind('u44-bulk-edit-commit');

/**
 * チェックを付けた地物へ、いま見ている年に同じ種別ラベルを付けるコマンド。何件でも 1
 * 回の取り消しで戻る。
 *
 * 1 件ずつ、前の結果の根に重ねて適用する。集約地物の下位領域は親の系列に書かれるので、
 * 同じ根から別々に作ると、後の 1 件が前の 1 件を消す。
 *
 * - その年に存在しない地物と、すでに同じ種別ラベルの地物は飛ばす。1 件も変わらなければ `null`。
 * - 空文字（空白だけも）は、種別を外す意味になる。
 */
export function createBulkKindLabelCommandForRoot(
  root: DomainRoot,
  featureIds: readonly FeatureId[],
  kindLabel: string,
  at: TimePoint,
): { readonly command: Command<DomainRoot>; readonly changedIds: readonly FeatureId[] } | null {
  const next = normalizeKindLabel(kindLabel);
  let current = root;
  const changed: FeatureId[] = [];
  for (const featureId of featureIds) {
    const feature = featureByIdAt(current, at, featureId);
    if (feature === undefined) continue; // その年に居ない（印の掃除が追いつく前）。
    if ((feature.kindLabel ?? undefined) === next) continue; // 値が同じ。
    const snapshot: FeatureSnapshot = { feature: withKindLabel(feature, next), vertices: [] };
    const proposal = createEditProposal(featureId, at, snapshot);
    const applied = applyEditProposal(current, proposal, calendar);
    if (applied === current) continue; // 書ける系列が無かった（壊れたデータへの防御）。
    current = applied;
    changed.push(featureId);
  }
  if (changed.length === 0) return null;

  const touched: ReadonlySet<DomainId> = new Set<DomainId>(changed);
  const forward: CommandResult = createCommandResult({ survived: touched, touched });
  return {
    command: createStateSwapCommand(BULK_EDIT_COMMIT_KIND, UI_COMMAND_LABEL.BulkKindLabel, root, current, forward),
    changedIds: changed,
  };
}
