// 対象チェックから開く種別の一括設定と、その確定・取消を保持する。
import { useCallback, useState } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { Command } from '../domain/command/index';
import type { FeatureId } from '../domain/ids';
import type { TimePoint } from '../domain/time/time-point';
import { createBulkKindLabelCommandForRoot } from './bulk-kind-label-command';
import type { DomainRoot } from './consistency-context';
import type { DeleteFeatureCommand } from './delete-feature-command';
import { editTimeOf } from './property/edit-plan';
import { PROPERTY_STRINGS } from './property/index';
import type { StatusMessageStore } from './shell/status-message';
import type { SessionStore } from './state/store';

type CommitWithPropertyDraftCheck = (
  command: Command<DomainRoot> & Partial<Pick<DeleteFeatureCommand, 'allYearsDeleteTarget'>>,
  at: TimePoint,
  onCommitted: () => void,
  closeBeforeAsking?: () => void,
) => void;

export function useBulkKindLabelCommands(
  store: StoreApi<SessionStore<DomainRoot>>,
  commitWithPropertyDraftCheck: CommitWithPropertyDraftCheck,
  statusMessageStore: StatusMessageStore,
) {
  /**
   * 種別ラベルの一括設定画面を開く（増分 7 の中身 8）。確定は 1 つの複合コマンドになるため、335
   * 件でも Ctrl+Z 1 回で元に戻る。
   */
  const [bulkKindTargets, setBulkKindTargets] = useState<readonly FeatureId[] | null>(null);
  const openBulkKindLabel = useCallback((featureIds: ReadonlySet<FeatureId>): void => {
    if (featureIds.size === 0) return;
    // 読み込みの間はダイアログを出さずに断る（`requestDelete` と同じ。B120）。
    if (store.getState().refuseEditDuringLoad()) return;
    setBulkKindTargets([...featureIds]);
  }, [store]);

  const commitBulkKindLabel = useCallback(
    (kindLabel: string): void => {
      const targets = bulkKindTargets;
      if (targets === null) return;
      const s = store.getState();
      const at = editTimeOf(s.currentTime);
      const built = createBulkKindLabelCommandForRoot(s.domain, targets, kindLabel, at);
      if (built === null) {
        setBulkKindTargets(null);
        statusMessageStore.failure(PROPERTY_STRINGS.bulkKindNoChange);
        return;
      }
      const close = () => setBulkKindTargets((current) => current === targets ? null : current);
      commitWithPropertyDraftCheck(built.command, at, () => {
        close();
        // 確定したら、次の操作へ一括編集の印を持ち越さない。
        store.getState().clearFeatureMarks();
        statusMessageStore.success(PROPERTY_STRINGS.bulkKindDone(built.changedIds.length, kindLabel));
      }, close);
    },
    [bulkKindTargets, store, commitWithPropertyDraftCheck, statusMessageStore],
  );
  return { bulkKindTargets, setBulkKindTargets, openBulkKindLabel, commitBulkKindLabel };
}
