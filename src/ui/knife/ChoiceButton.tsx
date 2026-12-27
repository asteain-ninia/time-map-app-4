// 引き継ぎ先を選ぶ画面で、選択状態が分かるボタン。分割後の各片の選択と、飛び地の行き先の選択で
// 使う。

import type { ReactNode } from 'react';

export interface ChoiceButtonProps {
  readonly testId: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}

export function ChoiceButton({ testId, selected, onSelect, children }: ChoiceButtonProps): JSX.Element {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={selected}
      className={'knife-choice' + (selected ? ' knife-choice--selected' : '')}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}
