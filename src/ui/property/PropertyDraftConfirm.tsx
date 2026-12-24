// 右サイドバーの入力を捨てる前の確認（「入力中の内容があります」）。出すかどうかと答えの中身は
// 素性欄（`PropertyPanel`）が決め、ここは打ちかけの口（`PropertyDraftStatusStore`）から読んで、
// 削除や終了の確認と同じ器で画面全体を覆って出す。答えるまで地図・一覧・時間軸・設定は操作できない。

import { useSyncExternalStore } from 'react';

import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';

import type { PropertyDraftStatusStore } from './draft-status';
import { PROPERTY_STRINGS } from './messages';

export function PropertyDraftConfirm(props: {
  readonly draftStatus: PropertyDraftStatusStore;
  /** 「板が出ている」と名乗る口。 */
  readonly onModalChange?: (open: boolean) => void;
}): JSX.Element | null {
  const { draftStatus, onModalChange } = props;
  const view = useSyncExternalStore(draftStatus.subscribeDiscardConfirm, draftStatus.readDiscardConfirm);
  if (view === null) return null;
  return (
    <ImpactConfirmDialog
      testIdPrefix="draft-discard-confirm"
      title={PROPERTY_STRINGS.draftDiscardTitle}
      message={view.message}
      groups={[]}
      cancelLabel={PROPERTY_STRINGS.draftDiscardKeep}
      cancelBlockedReason={view.keepBlockedReason}
      confirmLabel={PROPERTY_STRINGS.draftDiscardDrop}
      onCancel={view.keep}
      onConfirm={view.drop}
      {...(onModalChange !== undefined ? { onModalChange } : {})}
    />
  );
}
