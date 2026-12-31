// 下のステータスバーの枠（FR-111）。中身は `StatusBarContent`。

import { type ReactNode } from 'react';

import { APP_STRINGS } from './strings';

export interface StatusBarProps {
  readonly children?: ReactNode;
}

export function StatusBar(props: StatusBarProps): JSX.Element {
  return (
    <footer
      className="statusbar"
      aria-label={APP_STRINGS.statusbarAriaLabel}
      data-testid="statusbar"
    >
      {props.children}
    </footer>
  );
}
