// ステータスバーの、カーソルの座標（FR-111）。カーソルが動くたびに描き直すのは、この部品だけにする。
//
// カーソルが地図の外にあるときは「—」を出す。

import { useSyncExternalStore } from 'react';

import { cursorCoordinateTexts, type CursorPositionStore } from './cursor-position';
import { STATUS_STRINGS } from './strings';

export interface CursorCoordinateStatusProps {
  readonly store: CursorPositionStore;
}

export function CursorCoordinateStatus(props: CursorCoordinateStatusProps): JSX.Element {
  const { store } = props;
  const position = useSyncExternalStore(
    (onChange) => store.subscribe(onChange),
    () => store.get(),
    () => null,
  );
  const texts = cursorCoordinateTexts(position);
  if (texts === null) {
    return (
      <span className="statusbar__muted" data-testid="statusbar-cursor-coords">
        {STATUS_STRINGS.coordsAway}
      </span>
    );
  }
  return (
    <span className="statusbar__coords" data-testid="statusbar-cursor-coords">
      <span className="statusbar__coords-part">{texts.lat}</span>{' '}
      <span className="statusbar__coords-part">{texts.lon}</span>
    </span>
  );
}
