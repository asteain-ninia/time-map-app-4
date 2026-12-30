// 背景地図の画像が 2:1 でないとき、補正するか、そのまま使うかを聞く画面。補正できないほど
// 離れていれば［補正する］を出さない。Esc は［キャンセル］。
//
// 設定の画面（z-index 1000）を開いたまま出るので、`document.body` へ出し、背後を覆う層ごと手前に
// 置く（教訓 §5.14）。キー操作の持ち主は自分で名乗る（`useModalRegistration`）。

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { keepFocusOnBackdropPress, useModalKeydown, useModalRegistration } from '../a11y/index';

import {
  BASEMAP_ASPECT_CHOICE,
  correctShiftAxis,
  type BasemapAspectPromptStore,
} from './basemap-aspect';
import { BASEMAP_ASPECT_STRINGS } from './strings';

export interface BasemapAspectDialogProps {
  readonly store: BasemapAspectPromptStore;
  /** 出ている間、キー操作の持ち主を名乗る。 */
  readonly onModalChange: ((open: boolean) => void) | undefined;
}

export function BasemapAspectDialog(props: BasemapAspectDialogProps): JSX.Element | null {
  const { store, onModalChange } = props;
  const question = useSyncExternalStore(store.subscribe, store.get, store.get);
  useModalRegistration(onModalChange, question !== null);
  if (question === null) return null;
  return createPortal(<AspectPanel store={store} />, document.body);
}

function AspectPanel(props: { readonly store: BasemapAspectPromptStore }): JSX.Element | null {
  const { store } = props;
  const question = useSyncExternalStore(store.subscribe, store.get, store.get);
  const closeRefused = useSyncExternalStore(store.subscribe, store.wasCloseRefused, store.wasCloseRefused);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const cancel = useCallback(() => store.answer(BASEMAP_ASPECT_CHOICE.Cancel), [store]);
  const onKeyDown = useModalKeydown(rootRef, cancel);

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  if (question === null) return null;
  return (
    <div className="basemap-aspect-root" data-testid="basemap-aspect-root">
      {/* 背後（設定の画面・地図）を押せなくする層。答えるまで先へ進めない。 */}
      <div
        className="basemap-aspect-backdrop"
        data-testid="basemap-aspect-backdrop"
        aria-hidden="true"
        onPointerDown={keepFocusOnBackdropPress}
      />
      <div
        className="basemap-aspect-dialog"
        data-testid="basemap-aspect-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={BASEMAP_ASPECT_STRINGS.title}
        tabIndex={-1}
        ref={rootRef}
        onKeyDown={onKeyDown}
      >
        <h2 className="basemap-aspect-dialog__title">{BASEMAP_ASPECT_STRINGS.title}</h2>
        <p className="basemap-aspect-dialog__question" data-testid="basemap-aspect-question">
          {question.correctable
            ? BASEMAP_ASPECT_STRINGS.question(question.ratioLabel)
            : question.correctionTooLarge === true
              ? BASEMAP_ASPECT_STRINGS.questionCorrectionTooLarge(question.ratioLabel)
              : BASEMAP_ASPECT_STRINGS.questionUncorrectable(question.ratioLabel)}
        </p>
        <p className="basemap-aspect-dialog__explain">
          {question.correctable
            ? BASEMAP_ASPECT_STRINGS.explainCorrectable
            : BASEMAP_ASPECT_STRINGS.explainUncorrectable}
        </p>
        {/* 補正で地図の上の絵がずれることを言う。 */}
        {question.correctable && (
          <p className="basemap-aspect-dialog__explain" data-testid="basemap-aspect-shift">
            {BASEMAP_ASPECT_STRINGS.explainCorrectShift(correctShiftAxis(question))}
          </p>
        )}
        <div className="basemap-aspect-dialog__actions">
          {question.correctable && (
            <button
              type="button"
              data-testid="basemap-aspect-correct"
              onClick={() => store.answer(BASEMAP_ASPECT_CHOICE.Correct)}
            >
              {BASEMAP_ASPECT_STRINGS.correct}
            </button>
          )}
          <button
            type="button"
            data-testid="basemap-aspect-keep"
            onClick={() => store.answer(BASEMAP_ASPECT_CHOICE.Keep)}
          >
            {BASEMAP_ASPECT_STRINGS.keep}
          </button>
          <button type="button" data-testid="basemap-aspect-cancel" onClick={cancel}>
            {BASEMAP_ASPECT_STRINGS.cancel}
          </button>
        </div>
        {/* 状態行は設定の画面とこの画面の 2 枚の覆いの後ろで読めないので、理由はここに出す。 */}
        {closeRefused && (
          <p className="basemap-aspect-dialog__refusal" role="alert" data-testid="basemap-aspect-close-refused">
            {BASEMAP_ASPECT_STRINGS.closeRefused}
          </p>
        )}
      </div>
    </div>
  );
}
