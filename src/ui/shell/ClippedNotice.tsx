// オプションバーの「次の一手」とステータスバーの「直前の結果」に入り切らない、断りの全文。
//
// どちらも 1 行で高さが固定なので、長い文は「…」で切れる。伸ばすと地図と時間軸が動くので、
// 切れているときだけ、地図の上の端に全文を重ねる。
//
//  - 出すのは断りだけ。案内と成功の知らせは `title` で読める。
//  - クリックは地図へ通す（`pointer-events: none`）。
//  - 読み上げは元の文に任せ、ここは `aria-hidden` にする。

import { useLayoutEffect, useState, useSyncExternalStore } from 'react';

import type { OptionBarStore } from './option-bar';
import { STATUS_TONE, type StatusMessageStore } from './status-message';

/** 断りの文が入る要素。 */
const NEXT_STEP_TEXT = '.option-bar__next-text';
const RESULT_TEXT = '.statusbar__frame--result .statusbar__result-text';

/** 文が枠で切れているか。レイアウトの無い環境では幅が 0 なので、切れていない扱いになる。 */
function isClipped(selector: string): boolean {
  const el = document.querySelector(selector);
  return el !== null && el.scrollWidth > el.clientWidth;
}

export interface ClippedNoticeProps {
  readonly optionBar: OptionBarStore;
  readonly status: StatusMessageStore;
}

export function ClippedNotice(props: ClippedNoticeProps): JSX.Element | null {
  const { optionBar, status } = props;
  const bar = useSyncExternalStore(
    (onChange) => optionBar.subscribe(onChange),
    () => optionBar.get(),
  );
  const result = useSyncExternalStore(
    (onChange) => status.subscribe(onChange),
    () => status.get(),
  );
  const nextStep = bar.nextStepIsRefusal ? bar.nextStep : null;
  const failure = result?.tone === STATUS_TONE.Failure ? result.text : null;
  const [clipped, setClipped] = useState({ nextStep: false, failure: false });

  // 文が変わったときと、枠の幅が変わったとき（ウィンドウの幅・設定欄の部品の出入り）に計測する。
  useLayoutEffect(() => {
    const measure = (): void => {
      const next = {
        nextStep: nextStep !== null && isClipped(NEXT_STEP_TEXT),
        failure: failure !== null && isClipped(RESULT_TEXT),
      };
      setClipped((prev) => (prev.nextStep === next.nextStep && prev.failure === next.failure ? prev : next));
    };
    measure();
    if ((nextStep === null && failure === null) || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const selector of [NEXT_STEP_TEXT, RESULT_TEXT]) {
      const el = document.querySelector(selector);
      if (el !== null) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [nextStep, failure]);

  // 同じ拒否のメッセージが両方に出ていることがある。現在の操作に対するもの（次の一手）を優先し、1
  // つだけ表示する。
  const text = nextStep !== null && clipped.nextStep ? nextStep : nextStep !== failure && clipped.failure ? failure : null;
  if (text === null) return null;
  return (
    <p className="clipped-notice" data-testid="clipped-notice" aria-hidden="true">
      {text}
    </p>
  );
}
