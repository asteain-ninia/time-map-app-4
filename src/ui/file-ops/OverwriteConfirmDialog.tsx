// 上書き保存の確認。保存先の名前とフルパスを見せる。似た名前のファイルの取り違えを防ぐ。
//
// 聞くのは、保存先ごとに初回だけ。毎回聞くと、読まずに押すようになる。Esc と閉じるボタンは
// 「やめる」。

import { useCallback, useEffect, useRef } from 'react';

import { DraggablePanel } from '../shell/DraggablePanel';
import { useModalKeydown } from '../a11y/index';
import { OVERWRITE_STRINGS } from './strings';

export interface OverwriteConfirmDialogProps {
  /** 上書きする先の絶対パス。 */
  readonly savePath: string;
  /** 画面に出すファイル名（拡張子込み）。 */
  readonly fileName: string;
  /** 真なら上書きする。偽ならやめる（Esc と閉じるボタンも）。 */
  readonly onDecide: (confirmed: boolean) => void;
  readonly zIndex?: number;
}

export function OverwriteConfirmDialog(props: OverwriteConfirmDialogProps): JSX.Element {
  const { savePath, fileName, onDecide, zIndex } = props;
  const rootRef = useRef<HTMLDivElement | null>(null);

  const cancel = useCallback(() => onDecide(false), [onDecide]);
  const onKeyDown = useModalKeydown(rootRef, cancel);

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  return (
    <div
      className="unsaved-modal-root"
      data-testid="overwrite-modal-root"
      role="dialog"
      aria-modal="true"
      aria-label={OVERWRITE_STRINGS.title}
      tabIndex={-1}
      ref={rootRef}
      onKeyDown={onKeyDown}
    >
      <DraggablePanel
        id="overwrite-confirm"
        title={OVERWRITE_STRINGS.title}
        initialPosition="center"
        // 終了・差し替えの確認に続いて出るので、同じ高さ（1200）にし、重なりの解決の
        // 画面（1000）より手前に出す。未保存の確認は、この画面が出る前に閉じている。
        zIndex={zIndex ?? 1200}
        onClose={cancel}
      >
        <div className="unsaved-dialog" data-testid="overwrite-dialog">
          <p className="unsaved-dialog__body" data-testid="overwrite-body">
            {OVERWRITE_STRINGS.body(fileName)}
          </p>
          {/* 同名ファイルの取り違えはフルパスでしか見分けられないので必ず出す。 */}
          <p className="unsaved-dialog__path" data-testid="overwrite-path">
            {OVERWRITE_STRINGS.pathLabel}: {savePath}
          </p>
          <div className="unsaved-dialog__choices">
            <button
              type="button"
              className="unsaved-dialog__save"
              data-testid="overwrite-confirm"
              onClick={() => onDecide(true)}
            >
              {OVERWRITE_STRINGS.confirm}
            </button>
            <button
              type="button"
              className="unsaved-dialog__cancel"
              data-testid="overwrite-cancel"
              onClick={cancel}
            >
              {OVERWRITE_STRINGS.cancel}
            </button>
          </div>
        </div>
      </DraggablePanel>
    </div>
  );
}
