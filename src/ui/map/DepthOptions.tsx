// オプションバーの「深さ ▾」。中身は `GlobalDepthControl`、開閉と置き方は `shell/OptionPopover` に
// 任せる。

import type { ReactNode } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { OptionPopover } from '../shell/OptionPopover';
import { DISPLAY_CONTROL_STRINGS } from '../shell/strings';
import type { SessionStore } from '../state/store';

export interface DepthOptionsProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 開閉の通知（`focusOwner` を決めるのに使う）。 */
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
}

export function DepthOptions<S>(props: DepthOptionsProps<S>): JSX.Element {
  const { store, children, onOpenChange } = props;
  // K-5「状態が移ったら閉じる」判定用のキー。表示 ▾ と同じ 4 つの状態を参照する。
  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  const currentTime = useStore(store, (s) => s.currentTime);
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);

  return (
    <OptionPopover
      label={DISPLAY_CONTROL_STRINGS.depthMenuLabel}
      buttonTestId="option-depth-button"
      panelTestId="option-depth-panel"
      buttonClassName="option-popover__button"
      panelClassName="option-popover__panel option-popover__panel--depth"
      ariaLabel={DISPLAY_CONTROL_STRINGS.depthMenuLabel}
      closeKey={`${mode}|${activeTool ?? ''}|${String(currentTime)}|${projectLoadNonce}`}
      {...(onOpenChange ? { onOpenChange } : {})}
    >
      {() => children}
    </OptionPopover>
  );
}
