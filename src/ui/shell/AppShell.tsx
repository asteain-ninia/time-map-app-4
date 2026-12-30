// アプリ全体の配置（FR-111 / FR-114）。上から、メニューバー、オプションバー、主行（左にツールバー、
// 中央に地図、右にサイドバー）、時間軸、ステータスバー。
//
// 地図の描画の状態は React に持たない。

import { useMemo, type ReactNode } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { SessionStore } from '../state/store';
import { CommandRegistry, type CommandId } from './commands';
import type { ToolKeyStroke } from './tool-keys';
import { buildDefaultKeymap } from './default-keymap';
import { useShortcuts } from './useShortcuts';

import { MenuBar } from './MenuBar';
import { LockButton } from './LockButton';
import { Toolbar } from './Toolbar';
import { MapContainer } from './MapContainer';
import { Sidebar, type SidebarProps } from './Sidebar';
import { StatusBar } from './StatusBar';

export interface AppShellProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** コマンドの登録先。省略すると新しく作る。 */
  readonly registry?: CommandRegistry;
  readonly sidebar?: SidebarProps;
  /** メニューバーの行の右側に置くもの。地図には重ならない。 */
  readonly topBar?: ReactNode;
  /** 開いているファイルと未保存の印。メニューの右隣に置く。 */
  readonly appIdentity?: ReactNode;
  /** オプションバー。地図の外の行なので、地図のクリックを妨げない。空なら行が無くなる。 */
  readonly optionBar?: ReactNode;
  readonly timeline?: ReactNode;
  readonly status?: ReactNode;
  /** 地図の置き場の要素を 1 回だけ渡す。 */
  readonly onMapMount?: (el: HTMLDivElement) => (() => void) | void;
  /** パネル・ダイアログ・右クリックメニュー。 */
  readonly overlay?: ReactNode;
  /** 地図の区画の中だけに置くもの。 */
  readonly mapOverlay?: ReactNode;
  /**
   * キーボードショートカットを無効にする。ダイアログや作図中のツールがキーボードを使っている間は
   * 真にする。無効にしないと、Ctrl+Z がダイアログを通り抜けて背後に効いたり、頂点の取り消しと二重に
   * 動いたりする。
   */
  readonly suspended?: boolean;
  /**
   * 止めている間でも通すコマンド。ツールがキーボードを使っているときだけ渡す（保存など）。
   * ダイアログのときは渡さない。
   */
  readonly alwaysAllowedShortcuts?: ReadonlySet<CommandId> | undefined;
  /** 未確定の入力が無い欄でも通さないコマンド（ツールが点を持っている間）。 */
  readonly editablePassthroughBlocked?: ReadonlySet<CommandId> | undefined;
  /** 止めている間にショートカットを押したことの通知。 */
  readonly onSuspendedShortcut?: ((id: CommandId, stroke: ToolKeyStroke) => void) | undefined;
  /** スライダーにフォーカスがあるために止めたショートカットの通知。 */
  readonly onSliderShortcut?: ((id: CommandId) => void) | undefined;
  /** メニューが開閉したことの通知。開いている間はメニューがキーボードを受け取る。 */
  readonly onMenuOpenChange?: (open: boolean) => void;
  readonly onSetLocked?: ((locked: boolean) => void) | undefined;
}

export function AppShell<S>(props: AppShellProps<S>): JSX.Element {
  const {
    store,
    sidebar,
    topBar,
    appIdentity,
    optionBar,
    timeline,
    status,
    onMapMount,
    overlay,
    mapOverlay,
    suspended = false,
    alwaysAllowedShortcuts,
    editablePassthroughBlocked,
    onSuspendedShortcut,
    onSliderShortcut,
    onMenuOpenChange,
  } = props;

  const registry = useMemo(() => props.registry ?? new CommandRegistry(), [props.registry]);
  const keymap = useMemo(() => buildDefaultKeymap(), []);

  const mode = useStore(store, (s) => s.mode);

  useShortcuts({
    keymap,
    registry,
    mode,
    suspended,
    ...(alwaysAllowedShortcuts ? { alwaysAllowed: alwaysAllowedShortcuts } : {}),
    ...(editablePassthroughBlocked ? { editablePassthroughBlocked } : {}),
    ...(onSuspendedShortcut ? { onSuspendedRefusal: onSuspendedShortcut } : {}),
    ...(onSliderShortcut ? { onSliderRefusal: onSliderShortcut } : {}),
  });

  return (
    <div className="app-shell" data-testid="app-shell">
      <header className="app-shell__menubar">
        <MenuBar
          registry={registry}
          mode={mode}
          {...(onMenuOpenChange ? { onOpenChange: onMenuOpenChange } : {})}
        />
        {appIdentity != null && (
          <div className="app-shell__identity" data-testid="app-shell-identity">
            {appIdentity}
          </div>
        )}
        {topBar != null && (
          <div className="app-shell__topbar" data-testid="app-shell-topbar">
            {topBar}
          </div>
        )}

        {/* 編集ロック。文言が変わっても切れない幅を `shell.css` の `.app-shell__lock`で
           固定している。 */}
        <div className="app-shell__lock" data-testid="app-shell-lock">
          <LockButton store={store} onSetLocked={props.onSetLocked} />
        </div>
      </header>

      {optionBar != null && (
        <div className="app-shell__optionbar" data-testid="app-shell-optionbar">
          {optionBar}
        </div>
      )}

      <div className="app-shell__main">
        <div className="app-shell__toolbar">
          <Toolbar store={store} />
        </div>

        <div className="app-shell__map">
          <MapContainer
            {...(onMapMount ? { onMount: onMapMount } : {})}
            {...(mapOverlay != null ? { mapOverlay } : {})}
          />
        </div>

        <div className="app-shell__sidebar">
          <Sidebar {...(sidebar ?? {})} />
        </div>
      </div>

      <div className="app-shell__timeline">{timeline}</div>

      <div className="app-shell__statusbar">
        <StatusBar>{status}</StatusBar>
      </div>

      {/* パネルやダイアログは地図の入力層より上に置く。 */}
      {overlay != null && (
        <div className="app-shell__overlay" data-testid="app-shell-overlay">
          {overlay}
        </div>
      )}
    </div>
  );
}
