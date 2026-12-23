// 全部の年の削除（U31）を、根を丸ごと入れ替える 1 つの取り消し単位にする。

import { pruneSelectionRenames } from '../domain/selection/selection-renames';
import { createStateSwapCommand, defineCommandKind, type Command } from '../domain/command/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import type { DomainId, FeatureId } from '../domain/ids';
import { deleteFeatureFromHistories } from '../domain/deletion/index';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { type DomainRoot, calendar } from './consistency-context';
import { changedHistoryFeatureIds } from './consistency-command';
import { rejectionOfThrow } from './rejection-of-throw';

const DELETE_COMMIT_KIND = defineCommandKind('u44-delete-commit');

/** 全年削除の確定結果に結びつける、利用者が指定した地物。連鎖で消えた地物は含めない。 */
export type DeleteFeatureCommand = Command<DomainRoot> & { readonly allYearsDeleteTarget: FeatureId };

// --- U31 全錨削除 → DomainRoot whole-state-swap (FR-41 / FR-73 / FR-85) -------
//
// WHY THIS FILE (integration honesty, 教訓 5.7「ロジックがあっても UI から呼ばれず
// 機能しない状態を作らない」): U31 (src/domain/deletion) implements the indivisible
// 全錨 delete (sweep 全時間軸 + 双方向参照掃除 + 空集約の連鎖剪定, FR-41 / FR-35) as a
// pure {@link createDeleteFeatureCommand} over a flat {@link DeletionState} (an ordered
// anchor list). The LIVE truth root is U14's {@link DomainProject} (per-feature
// histories, each its own anchor series). This adapter is the ONE place that maps
// between the two so the 編集→削除 menu / Delete キー / (future) プロパティ削除ボタン all
// drive the SAME pure U31 logic — a single truth source for deletion (§4 / 教訓 5.30),
// never a second hand-rolled removal path.
//
// The map is positional: every anchor across every history is flattened in a stable
// (history, entry) order into the DeletionState; U31 rewrites each anchor in place
// (same id, same order) and may PRUNE features out of a snapshot; the swept anchors
// are folded back into their originating entries (start/end preserved), and a history
// whose every anchor snapshot is left empty is dropped wholesale (its feature ceased
// to exist across the whole timeline — 教訓 5.6 集約の連鎖消滅 / no幽霊 history).
// 2026-10-03: この写像と「束」（その時刻に全系列で効いている地物）への載せ方は
// ドメインの `deletion/bundle.ts`（deleteFeatureFromHistories）へ移した。ここは命令に
// 包むだけである。

/**
 * Build the indivisible 全錨 delete command for `targetId` over the live root, or
 * `null` when the feature is absent everywhere (a no-op the caller must NOT push —
 * 教訓 5.24 no幽霊 undo entry). The returned command is the SAME whole-state-swap
 * shape that {@link makeCommand} uses for add / knife / edit commits, so it records as
 * ONE undo unit and its CommandResult drives selection re-resolution identically
 * (教訓 5.11 / 5.23): the deleted ids drop out of selection, undo brings them back.
 */
export function createDeleteFeatureCommandForRoot(
  root: DomainRoot,
  targetId: FeatureId,
): DeleteFeatureCommand | null {
  // 「その時刻の全系列の束」での掃除（所有者の裁定 2026-09-07）は、ドメインの {@link deleteFeatureFromHistories} が
  // 1 か所で持つ（子・孫の記録はそれぞれ自分の歴史の錨にあるので、対象の歴史を落としても一緒には消えない。B58）:
  //   1. 消える親を指す子の parentId は同じ操作の掃除が外す（裁定「子は最上位へ」）。
  //   2. 錨ごとに、その錨を「その時刻に全系列で効いている地物の束」に載せて U31 の
  //      掃除＋連鎖剪定を走らせる。錨 1 枚だけを見ると、子が自分の系列を持つ集約地物
  //      （外へ移した子の行き先・連邦化で作った集約地物）が「下位領域を全部失った」と
  //      読まれて消えていた。
  //   3. 掃除した錨を元の系列・元の位置へ書き戻し、全部の錨が空になった系列は落とす。
  // 取り消しは構築時の root をそのまま戻す。
  const planned = deleteFeatureFromHistories(root.histories, targetId, calendar);
  if (planned === null) return null;
  const histories = planned.histories;

  // SPREAD to preserve ALL of root's fields — including the optional
  // DomainProject.uiSettings (FR-109/110). A `{ histories, settings, baseMap }` literal
  // silently DROPS uiSettings, so a 全錨削除 on a loaded project carrying a persisted
  // palette would lose it — paletteFromRoot then falls back to DEFAULT and the delete's
  // own auto-recolor (and every later one) paints with the wrong palette (Codex F1).
  const finalState: DomainRoot = pruneSelectionRenames({ ...root, histories });

  // 全部の年の削除は、対象と連鎖で消えた集約地物を選択から外すため、掃除が返す deleted を使う。
  // 掃除の survived は残った系列の持ち主すべて。命令の通知には makeCommand と同じく、記録が
  // 変わった地物だけを含める（B387）。削除の対象自身は deleted に入る。
  const { deleted } = planned;
  const changed = changedHistoryFeatureIds(root, finalState);
  const survived = new Set<DomainId>();
  for (const id of changed) {
    if (planned.survived.has(id)) survived.add(id);
  }
  // 取り消しは消えた地物を生まれた地物として言うので、選択の洗い直しが選び直せる。
  const forward: CommandResult = createCommandResult({ deleted, survived });
  return {
    ...createStateSwapCommand(DELETE_COMMIT_KIND, UI_COMMAND_LABEL.Delete, root, finalState, forward),
    allYearsDeleteTarget: targetId,
  };
}

/** 全部の年の削除の命令構築の結果。対象が居ない形と、構築が投げて断る形を混ぜない。 */
export type DeleteFeatureCommandResult =
  | { readonly kind: 'ready'; readonly command: DeleteFeatureCommand }
  | { readonly kind: 'absent' }
  | { readonly kind: 'refused'; readonly message: string };

/**
 * 削除の命令を、投げたら断りに変えて構築する（B295）。
 *
 * 構築はその場で削除の計画を走らせるので、データ整合性チェックが指摘する壊れた記録では
 * 後始末の確かめが投げることがある。形を無くす確定は束ねの守り（`runGuarded`）が同じ
 * 投げを内部の断りに変えるが、削除の構築2か所（確定と、影響の確認を出す前の漏斗）は
 * 受け止めておらず、状態行に何も出ないまま止まっていた。構築の1呼び出しだけを包み、
 * 文は {@link rejectionOfThrow} の1本に寄せる。投げた時点では記録も履歴も変わっていない。
 */
export function tryCreateDeleteFeatureCommandForRoot(
  root: DomainRoot,
  targetId: FeatureId,
): DeleteFeatureCommandResult {
  try {
    const command = createDeleteFeatureCommandForRoot(root, targetId);
    return command === null ? { kind: 'absent' } : { kind: 'ready', command };
  } catch (error) {
    return { kind: 'refused', message: rejectionOfThrow(error).message };
  }
}
