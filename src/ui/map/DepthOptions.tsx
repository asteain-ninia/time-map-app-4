// UI 層（map）: 「深さ ▾」ポップオーバー（増分 5a、設計書 §B.4・§C.4）。
//
// 課題の解消: 階層深度スライダーと個別フォーカスの 4 部品は、起動から終了までアプリバーに
// 常設されていた。選択の有無で占有幅が変わると上部バーの折り返し段数が変わり地図の上端がずれる問題
// （K-3）を常設と無効化で防いでいたためであり、その結果、起動直後から灰色のボタンが400px 弱の領域を
// 占めていた（現状分析 N-33、D-02）。
//
// 設計書 §B.4 の方針に従い、固定寸法の枠に収めて中身だけを差し替える。
// 個別フォーカスの 4 部品はアプリバーから外し、オプションバーの「深さ ▾」ポップオーバーへ移す。
// アプリバーを 32px 固定にできたのはこの移動によるものである。
//
// 中身には `GlobalDepthControl` をそのまま配置し、役割と `testid` は変更しない（T-1）。
// 配置方法（`position: fixed`、`[hidden]` の打ち消し、背面オーバーレイを置かないこと、
// 状態遷移で閉じること）は共通コンポーネント `shell/OptionPopover` に任せ、
// 重複実装を作らない（教訓 5.44、5.56）。

import type { ReactNode } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { OptionPopover } from '../shell/OptionPopover';
import { DISPLAY_CONTROL_STRINGS } from '../shell/strings';
import type { SessionStore } from '../state/store';

export interface DepthOptionsProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 開閉状態の通知コールバック（`focusOwner` の導出用。設計書 §D.1）。 */
  readonly onOpenChange?: (open: boolean) => void;
  /** パネルの中身（`GlobalDepthControl` を配線した要素）。 */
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
