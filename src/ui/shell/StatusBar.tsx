// UI layer (U20 / shell): the bottom status bar (FR-111).
//
// The "入れ物" for status text only; the actual status content (coordinates,
// scale, messages) is `StatusBarContent`.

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
