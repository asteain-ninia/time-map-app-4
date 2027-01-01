// 一覧で印を付けた地物に、種別をまとめて付けるダイアログ。確定した変更は Ctrl+Z 1 回ですべて元に
// 戻せる。件数が多いと時間がかかるため、進捗を表示し、その間は操作を無効にする
// （`useDeferredCommit`）。

import { useCallback, useEffect, useRef, useState } from 'react';

import { keepFocusOnBackdropPress, useKeepFocusInModal, useModalKeydown, useModalRegistration } from '../a11y/index';
import { useDeferredCommit, type CommitScheduler } from '../shell/useDeferredCommit';

import { PROPERTY_STRINGS } from './messages';

export interface BulkKindLabelDialogProps {
  /** 相手の件数（見出しに出す）。 */
  readonly count: number;
  /** 右欄の破棄確認から戻ったときの、入力していた文字。 */
  readonly initialKindLabel?: string;
  /** 確定（入力した文字。空欄は「種別を外す」）。 */
  readonly onConfirm: (kindLabel: string) => void;
  readonly onCancel: () => void;
  /** 確定を遅らせる関数。検査では、すぐに実行するものを渡す。 */
  readonly commitScheduler?: CommitScheduler | undefined;
  /** ダイアログが出ていることを知らせる関数。 */
  readonly onModalChange?: (open: boolean) => void;
}

export function BulkKindLabelDialog(props: BulkKindLabelDialogProps): JSX.Element {
  const { count, onConfirm, onCancel, onModalChange } = props;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // 出ている間は知らせておく。
  useModalRegistration(onModalChange, true);
  const [kindLabel, setKindLabel] = useState(props.initialKindLabel ?? '');
  const deferred = useDeferredCommit(
    props.commitScheduler === undefined ? undefined : { schedule: props.commitScheduler },
  );

  // 確定は 1 コマ後に走る。その前に閉じたら、予約した確定は行わない。
  const cancelledRef = useRef(false);
  const cancel = useCallback(() => {
    cancelledRef.current = true;
    onCancel();
  }, [onCancel]);
  const onKeyDown = useModalKeydown(dialogRef, cancel);
  // 確定の処理中は確定ボタンが押せなくなり、フォーカスが外れる。
  useKeepFocusInModal(dialogRef);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const confirm = useCallback(() => {
    deferred.run(() => {
      if (!cancelledRef.current) onConfirm(kindLabel);
    });
  }, [deferred, onConfirm, kindLabel]);

  return (
    <div className="impact-confirm-root" data-testid="bulk-kind-root">
      <div
        className="impact-confirm-backdrop"
        data-testid="bulk-kind-backdrop"
        aria-hidden="true"
        onPointerDownCapture={(e) => {
          e.stopPropagation();
          keepFocusOnBackdropPress(e);
        }}
        onClickCapture={(e) => e.stopPropagation()}
      />
      <div
        className="impact-confirm-dialog"
        data-testid="bulk-kind-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={PROPERTY_STRINGS.bulkKindTitle(count)}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <h3 className="impact-confirm-dialog__title">{PROPERTY_STRINGS.bulkKindTitle(count)}</h3>
        <p className="impact-confirm-dialog__message">{PROPERTY_STRINGS.bulkKindHint}</p>
        <p className="impact-confirm-dialog__message">{PROPERTY_STRINGS.bulkKindEmptyNote}</p>
        <input
          type="text"
          data-testid="bulk-kind-input"
          aria-label={PROPERTY_STRINGS.bulkKindInputLabel}
          placeholder={PROPERTY_STRINGS.bulkKindInputLabel}
          value={kindLabel}
          onChange={(e) => setKindLabel(e.target.value)}
        />
        {deferred.busy && (
          <p
            className="impact-confirm-dialog__note"
            role="status"
            aria-live="polite"
            data-testid="bulk-kind-progress"
          >
            {PROPERTY_STRINGS.bulkKindCommitting}
          </p>
        )}
        <div className="impact-confirm-dialog__footer">
          <button type="button" data-testid="bulk-kind-cancel" onClick={cancel}>
            {PROPERTY_STRINGS.bulkKindCancel}
          </button>
          <button
            type="button"
            className="impact-confirm-dialog__confirm"
            data-testid="bulk-kind-confirm"
            disabled={deferred.busy}
            aria-busy={deferred.busy}
            onClick={confirm}
          >
            {PROPERTY_STRINGS.bulkKindConfirm}
          </button>
        </div>
      </div>
    </div>
  );
}
