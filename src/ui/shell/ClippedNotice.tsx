// UI layer (U20 / shell): 帯の枠に入り切らない断りの全文（B734）。
//
// 断りの文は、オプションバーの「次の一手」とステータスバーの「直前の結果」に出る。どちらの帯も高さが固定で
// 1 行しか入らないため、長い文は「…」で切れ、後ろにある「次にできること」が読めなかった。帯を伸ばすと地図と
// 時間軸が知らせのたびに動くので、切れているときだけ、地図の上の端に全文を重ねて出す。
//
//  - 出すのは断りだけ。普通の案内と成功の知らせは、切れていても地図には重ねない（`title` で読める）。
//  - クリックは地図へ通す（`pointer-events: none`。K-2）。
//  - 消える契機は元の文と同じ。文が替わる・閉じる・枠に入る幅になると、一緒に消える。
//  - 読み上げは元の文が受け持つので、ここは `aria-hidden` にする。

import { useLayoutEffect, useState, useSyncExternalStore } from 'react';

import type { OptionBarStore } from './option-bar';
import { STATUS_TONE, type StatusMessageStore } from './status-message';

/** 断りの文が入る要素（`OptionBar.tsx` と `StatusBarContent.tsx` のクラス）。 */
const NEXT_STEP_TEXT = '.option-bar__next-text';
const RESULT_TEXT = '.statusbar__frame--result .statusbar__result-text';

/** 文が枠で切れているか。レイアウトを計算しない環境では幅が 0 になり、切れていない扱いになる。 */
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

  // 文が替わったときと、枠の幅が変わったとき（窓の幅・設定欄の部品の出入り）に測る。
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

  // 同じ断りが両方の帯に出ていることがある。今の操作への断り（次の一手）を優先し、1 つだけ出す。
  const text = nextStep !== null && clipped.nextStep ? nextStep : nextStep !== failure && clipped.failure ? failure : null;
  if (text === null) return null;
  return (
    <p className="clipped-notice" data-testid="clipped-notice" aria-hidden="true">
      {text}
    </p>
  );
}
