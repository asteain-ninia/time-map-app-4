// 地物を削除する前の確認ダイアログ。右サイドバーのボタン・Delete キー・右クリックの「削除」
// のいずれも、この確認ダイアログを表示する。削除対象と削除後の処理は呼び出し元が決める。

import { useCallback, useEffect, useRef } from 'react';

import { useModalKeydown, useModalRegistration } from '../a11y/index';
import { MSG_DELETE_CONFIRM_BODY, MSG_DELETE_CONFIRM_TITLE } from '../../domain/deletion/index';

import { PROPERTY_TEXT } from './messages';

export interface DeleteConfirmDialogProps {
  /** 消す地物の名前。分かるなら必ず渡す。無ければ名前の行を出さない。 */
  readonly featureName?: string | null;
  /** 「削除」を押した。 */
  readonly onConfirm: () => void;
  /** ［キャンセル］・Escape・背景のクリック。 */
  readonly onCancel: () => void;
  /** ダイアログが出ていることを知らせる関数。 */
  readonly onModalChange?: (open: boolean) => void;
}

export function DeleteConfirmDialog(props: DeleteConfirmDialogProps): JSX.Element {
  const { featureName = null, onConfirm, onCancel, onModalChange } = props;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // 出ている間は知らせておく。
  useModalRegistration(onModalChange, true);

  const cancel = useCallback(() => onCancel(), [onCancel]);
  // Escape で閉じ、Tab はダイアログの中で回る。
  const onKeyDown = useModalKeydown(dialogRef, cancel);

  // 開いたらフォーカスを移し、Escape と Tab を受け取る。
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={MSG_DELETE_CONFIRM_TITLE}
      className="delete-confirm"
      data-testid="delete-confirm"
      tabIndex={-1}
      ref={dialogRef}
      onKeyDown={onKeyDown}
    >
      <p>{MSG_DELETE_CONFIRM_BODY}</p>
      {featureName !== null && featureName !== '' && (
        <p className="delete-confirm__target" data-testid="delete-confirm-target">
          {PROPERTY_TEXT.deleteConfirmTargetPrefix}{featureName}
        </p>
      )}
      <div className="delete-confirm-actions">
        <button type="button" aria-label={PROPERTY_TEXT.deleteConfirmAriaLabel} onClick={onConfirm}>
          {PROPERTY_TEXT.deleteConfirmButton}
        </button>
        <button type="button" aria-label={PROPERTY_TEXT.deleteCancelAriaLabel} onClick={cancel}>
          {PROPERTY_TEXT.deleteCancelButton}
        </button>
      </div>
    </div>
  );
}
