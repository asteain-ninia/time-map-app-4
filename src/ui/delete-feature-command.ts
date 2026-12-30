// 全部の年の削除（U31）を、根を丸ごと入れ替える 1 つの取り消し単位にする。

import { leafPeriodMint } from '../domain/affiliation/aggregate-leaf-period';
import { separateReturnedCorners } from '../domain/affiliation/returned-corners';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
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

// --- 全部の年の削除 → 根を丸ごと入れ替える命令（FR-41 / FR-73 / FR-85） -------
//
// 削除の中身（対象の記録を落とす・全部の年の参照を外す・どの年にも存在しなくなった集約地物を記録ごと落とす）は、
// 中核の `deletion/bundle.ts` の `deleteFeatureFromHistories` が 1 か所で持つ。編集→削除のメニュー・Delete キー・
// 右サイドバーの削除は、どれもここを通る（削除の道を 2 本にしない。§4 / 教訓 5.30）。ここは命令に包むだけである。

/**
 * `targetId` をすべての年から削除する不可分なコマンドを構築する。対象がどの年にも存在しなければ `null` を返す（取り
 * 消し履歴に追加しない。教訓 5.24）。追加・分割・通常編集の確定と同じ「ルートを丸ごと入れ替える」形なので、取り
 * 消しの 1 段階として扱われ、選択の更新も同じ `CommandResult` で動く（教訓 5.11 / 5.23）。取り消し時は構築時の root
 * をそのまま戻す。
 */
export function createDeleteFeatureCommandForRoot(
  root: DomainRoot,
  targetId: FeatureId,
): DeleteFeatureCommand | null {
  const planned = deleteFeatureFromHistories(root.histories, targetId, calendar);
  if (planned === null) return null;
  // 対象と一緒に終わったままだった下位領域は、対象が無くなると最上位で存在する。隣と食い違う頂点は分ける（B730）。
  const histories = separateReturnedCorners(
    root.histories, planned.histories, calendar, () => leafPeriodMint(planned.histories, collectRawIds(root)),
  );

  // SPREAD to preserve ALL of root's fields, including the optional ones
  // (snapMarks, origins …), which a field-by-field literal would silently drop.
  const finalState: DomainRoot = pruneSelectionRenames({ ...root, histories });

  // すべての年からの削除では、対象と、どの年にも存在しなくなって記録ごと削除した集約地物を選択から外すため、
  // 削除処理が返す deleted を使う。削除の survived は残った系列の持ち主すべて。コマンドの通知には makeCommand
  // と同じく、記録が変わった地物だけを含める（B387）。削除の対象自身は deleted に入る。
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
 * 構築はその場で削除の後の記録を組む。組み立てが投げると、形を無くす確定は束ねの守り（`runGuarded`）が
 * 内部の断りに変えるが、削除の構築 2 か所（確定と、影響の確認を出す前の漏斗）は受け止めておらず、状態行に何も
 * 出ないまま止まっていた。構築の 1 呼び出しだけを包み、文は {@link rejectionOfThrow} の 1 本に寄せる。投げた時点では
 * 記録も履歴も変わっていない。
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
