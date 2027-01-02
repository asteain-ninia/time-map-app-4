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
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './property/messages';
import type { StatusMessageStore } from './shell/status-message';
import type { SessionStore } from './state/store';

type CommitWithPropertyDraftCheck = (
  command: Command<DomainRoot> & Partial<Pick<DeleteFeatureCommand, 'allYearsDeleteTarget'>>,
  at: TimePoint,
  onCommitted: () => void,
  closeBeforeAsking?: () => void,
  onNotCommitted?: () => void,
) => void;

export interface BulkKindLabelDraft {
  readonly targets: readonly FeatureId[];
  readonly kindLabel: string;
}

type HeldBulkKindDraft = BulkKindLabelDraft & {
  readonly waiting: boolean;
  /** ダイアログを開いた年。確定はこの年の姿に効く（開いた後に年を動かしても変えない）。 */
  readonly at: TimePoint;
};

export function useBulkKindLabelCommands(
  store: StoreApi<SessionStore<DomainRoot>>,
  commitWithPropertyDraftCheck: CommitWithPropertyDraftCheck,
  statusMessageStore: StatusMessageStore,
) {
  /**
   * 種別ラベルの一括設定の画面を開く。確定は 1 つのコマンドなので、何件でも 1 回の取り消しで
   * 戻る。
   */
  const [held, setHeld] = useState<HeldBulkKindDraft | null>(null);
  const bulkKindDialog = held !== null && !held.waiting ? held : null;
  const closeBulkKindLabel = useCallback(() => setHeld(null), []);
  const openBulkKindLabel = useCallback((featureIds: ReadonlySet<FeatureId>): void => {
    if (featureIds.size === 0) return;
    // 読み込みの間は、ダイアログを出さずに断る。
    if (store.getState().refuseEditDuringLoad()) return;
    setHeld({ targets: [...featureIds], kindLabel: '', waiting: false, at: editTimeOf(store.getState().currentTime) });
  }, [store]);

  const commitBulkKindLabel = useCallback(
    (rawKindLabel: string): void => {
      if (bulkKindDialog === null) return;
      const targets = bulkKindDialog.targets;
      const kindLabel = rawKindLabel.trim();
      const s = store.getState();
      const at = bulkKindDialog.at;
      const built = createBulkKindLabelCommandForRoot(s.domain, targets, kindLabel, at);
      if (built === null) {
        // すべての対象が開いた年から消えたら、やり直しで戻ることもある。入力と元の対象を残す。
        if (!targets.some((id) => featureByIdAt(s.domain, at, id) !== undefined)) {
          if (!s.refuseEditDuringLoad()) statusMessageStore.failure(PROPERTY_TEXT.editTargetMissingAtTime);
          return;
        }
        setHeld((current) => current === bulkKindDialog ? null : current);
        statusMessageStore.failure(PROPERTY_STRINGS.bulkKindNoChange);
        return;
      }
      // 中間の確認の間だけ画面を隠す。同じ要求がまだ待っているときだけ戻す。
      const waiting: HeldBulkKindDraft = { targets, kindLabel: rawKindLabel, waiting: true, at };
      const closeBeforeAsking = () => setHeld((current) => current === bulkKindDialog ? waiting : current);
      const close = () => setHeld((current) => current === bulkKindDialog || current === waiting ? null : current);
      const reopen = (): void => {
        const live = store.getState();
        if (live.projectLoadNonce !== s.projectLoadNonce) return;
        const remaining = targets.filter((id) => featureByIdAt(live.domain, at, id) !== undefined);
        setHeld((current) => current === waiting ? {
          targets: remaining.length === 0 ? targets : remaining,
          kindLabel: rawKindLabel,
          waiting: false,
          at,
        } : current);
      };
      commitWithPropertyDraftCheck(built.command, at, () => {
        close();
        // 確定したら、次の操作へ一括編集の印を持ち越さない。
        store.getState().clearFeatureMarks();
        statusMessageStore.success(PROPERTY_STRINGS.bulkKindDone(built.changedIds.length, kindLabel));
      }, closeBeforeAsking, reopen);
    },
    [bulkKindDialog, store, commitWithPropertyDraftCheck, statusMessageStore],
  );
  return { bulkKindDialog, closeBulkKindLabel, openBulkKindLabel, commitBulkKindLabel };
}
