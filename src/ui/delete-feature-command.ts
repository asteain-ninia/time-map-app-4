// 全部の年の削除を、根を丸ごと入れ替える 1 つの取り消し単位にする。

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

/**
 * `targetId` をすべての年から削除するコマンドを作る。対象がどの年にも存在しなければ `null`。
 * メニュー・Delete キー・右サイドバーの削除は、どれもここを通る。削除の実処理は
 * `deleteFeatureFromHistories` が行い、ここは根を丸ごと入れ替えるコマンドにまとめるだけ。取り
 * 消しは、作ったときの根へ戻す。
 */
export function createDeleteFeatureCommandForRoot(
  root: DomainRoot,
  targetId: FeatureId,
): DeleteFeatureCommand | null {
  const planned = deleteFeatureFromHistories(root.histories, targetId, calendar);
  if (planned === null) return null;
  const histories = planned.histories;

  // 欄を 1 つずつ書くと、省略できる欄（`snapMarks` など）を落とすので、広げて写す。
  const finalState: DomainRoot = pruneSelectionRenames({ ...root, histories });

  // 対象と、どの年にも存在しなくなった集約地物を選択から外すため、削除処理が返す `deleted` を使う。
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
 * 削除のコマンドを作る。作る途中の例外は、断りに変えて返す。例外を捕捉しないと、状態行に何も
 * 出ないまま処理が止まる。例外が起きた時点では、記録も履歴も変わっていない。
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
