// 初めて使うときの案内の、共通の枠（FR-118）。
//
// `onSuppress` で「今後表示しない」にしたものは、設定ダイアログからまた出せるようにする。

import type { ReactNode } from 'react';

/** ガイド 1 枚ぶんの中身。文言は呼び出し側の `strings.ts` が持つ。 */
export interface GuideContent {
  readonly heading: string;
  readonly steps: readonly string[];
  /** 恒久 OFF のボタン。 */
  readonly dismiss: string;
  /** 今回だけ閉じるボタン。 */
  readonly close: string;
}

export interface GuidePanelProps {
  readonly content: GuideContent;
  /** 器の class（既存の見た目をそのまま持ち越すため）。 */
  readonly className: string;
  readonly testId: string;
  /** 今回だけ閉じる。 */
  readonly onClose: () => void;
  /** 恒久 OFF（設定へ書く）。渡さなければそのボタンを出さない。 */
  readonly onSuppress?: (() => void) | undefined;
  /** 手順の下に足す中身（任意）。 */
  readonly children?: ReactNode;
}

export function GuidePanel(props: GuidePanelProps): JSX.Element {
  const { content, className, testId, onClose, onSuppress, children } = props;
  return (
    <section className={className} data-testid={testId} aria-label={content.heading} data-press-screen>
      <h3>{content.heading}</h3>
      <ol>
        {content.steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
      {children}
      <div className={`${className}__actions`}>
        {onSuppress !== undefined && (
          <button
            type="button"
            data-testid={`${testId}-dismiss`}
            onClick={() => {
              onClose();
              onSuppress();
            }}
          >
            {content.dismiss}
          </button>
        )}
        <button type="button" data-testid={`${testId}-close`} onClick={onClose}>
          {content.close}
        </button>
      </div>
    </section>
  );
}
