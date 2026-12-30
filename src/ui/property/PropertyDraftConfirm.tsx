// 右サイドバーの入力を捨てる前の確認（「入力中の内容があります」）。出すかどうかと、
// 答えた後の処理は `PropertyPanel` が決め、`PropertyDraftStatusStore` を通して受け取る。
// 画面全体を覆うので、答えるまでほかの操作はできない。

import { useSyncExternalStore } from 'react';

import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';

import type { PropertyDraftStatusStore } from './draft-status';
import { PROPERTY_STRINGS } from './messages';

export function PropertyDraftConfirm(props: {
  readonly draftStatus: PropertyDraftStatusStore;
  /** 確認が出ていることを知らせる関数。 */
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
