// UI layer (U20 / shell): the top standard menu bar (FR-111).
//
// Renders the five standard menus (ファイル・編集・表示・ツール・ヘルプ) from the
// single STANDARD_MENUS definition (menu.ts). Each item's enabled state comes
// from the SAME resolution shortcuts use (resolveCommandEnabled): an editing
// menu item disables in view-only mode together with its shortcut (教訓 5.13),
// and an unregistered command is disabled (未登録 == 無効, spec スコープ). Each
// item shows a Japanese tooltip (FR-112). Item实处理 is registered by later
// units; this bar only dispatches the command id.

import { useEffect, useMemo, useRef, useState } from 'react';

import { COMMAND_ID, type CommandRegistry } from './commands';
import { isViewOnlyRefusal, resolveCommandEnabled } from './permissions';
import type { EditMode } from '../state/session';
import { STANDARD_MENUS } from './menu';
import { Tooltip } from './Tooltip';
import { APP_STRINGS, SHELL_TEXT, TOOLTIPS } from './strings';
import { detectPlatform, formatShortcut, type Platform } from './shortcuts';

export interface MenuBarProps {
  readonly registry: CommandRegistry;
  readonly mode: EditMode;
  /**
   * The OS the accelerator labels render for. Defaults to the detected renderer
   * platform; injectable so tests pin a platform without a DOM (HB-2 根本対応).
   */
  readonly platform?: Platform;
  /**
   * メニューが開いた／閉じたことの通知（増分 5 の手直し D4 / 設計書 §D.1 の「鍵盤の持ち主」）。
   * **`openKey` が `null` かどうかが変わったときだけ**呼ぶ。メニューを「ファイル」から「編集」へ
   * 切り替えても、開いていることに変わりはないので通知しない。
   */
  readonly onOpenChange?: (open: boolean) => void;
}

export function MenuBar(props: MenuBarProps): JSX.Element {
  const { registry, mode, onOpenChange } = props;
  // Resolve once per mount: "Ctrl" on Windows/Linux, "⌘" on macOS — never "Mod".
  const platform = useMemo(() => props.platform ?? detectPlatform(), [props.platform]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** 上の段のボタン（メニューを閉じたら焦点をここへ戻す。バグ狩り 2026-11-08 の 3 回目 1-7 / 1-8）。 */
  const topRefs = useRef(new Map<string, HTMLButtonElement>());
  /** 矢印で開いたとき、開いた直後にどの項目へ焦点を置くか。 */
  const [itemFocusReq, setItemFocusReq] = useState<{ which: 'first' | 'last'; n: number } | null>(null);

  const openWithFocus = (key: string, which: 'first' | 'last'): void => {
    // 先にメニューバーの上段へフォーカスを移す。開いていたメニューの項目は消えるため、置いたままだと
    // フォーカスが画面上のどこにも無くなり、F10 で移動してくる前の場所も失われる。
    focusTop(key);
    // 開いたままの同じメニューへ入るときも効くように、要求を毎回新しい値にする
    // （`openKey` が変わらないと effect が走らない）。
    setItemFocusReq((r) => ({ which, n: (r?.n ?? 0) + 1 }));
    setOpenKey(key);
  };
  const focusTop = (key: string): void => {
    topRefs.current.get(key)?.focus();
  };
  /** F10 で来る前にフォーカスのあった部品（どこにも無ければ `el` が null）。F10 で来ていなければ null。 */
  const originRef = useRef<{ readonly el: HTMLElement | null } | null>(null);
  useEffect(() => {
    registry.register(COMMAND_ID.ViewFocusMenuBar, {
      run: () => {
        const active = document.activeElement;
        if (rootRef.current?.contains(active) !== true) {
          originRef.current = { el: active instanceof HTMLElement && active !== document.body ? active : null };
        }
        focusTop(STANDARD_MENUS[0]!.key);
      },
    });
    return () => registry.unregister(COMMAND_ID.ViewFocusMenuBar);
  }, [registry]);
  /** メニューバーを離れて、F10 を押す前の所へ戻る。 */
  const leaveToOrigin = (origin: { readonly el: HTMLElement | null }): void => {
    originRef.current = null;
    setOpenKey(null);
    if (origin.el?.isConnected === true) origin.el.focus();
    // 地図など、どの部品にもフォーカスが無い所から来たときは、同じ状態へ戻す（地図の単一キーが効く）。
    const active = document.activeElement;
    if (active instanceof HTMLElement && rootRef.current?.contains(active) === true) active.blur();
  };
  const enabledItems = (): HTMLButtonElement[] =>
    Array.from(
      rootRef.current?.querySelectorAll<HTMLButtonElement>('.menubar__item:not([disabled])') ?? [],
    );
  const keys: string[] = STANDARD_MENUS.map((m) => m.key);
  const neighbour = (key: string, delta: 1 | -1): string => {
    const i = keys.indexOf(key);
    return keys[(i + delta + keys.length) % keys.length] as string;
  };

  // 矢印で開いた直後は、先頭（または末尾）の項目へ焦点を置く。
  useEffect(() => {
    if (openKey === null || itemFocusReq === null) return;
    const items = enabledItems();
    (itemFocusReq.which === 'first' ? items[0] : items[items.length - 1])?.focus();
  }, [itemFocusReq]);

  // Close契機: Escape key and any outside interaction — same離脱経路 the other
  // overlays (設定/競合/ヘルプ) and the context menu offer, so an open menu does
  // not stay up and block背面操作 (UX一貫性, ContextMenu と同型). Only armed while
  // a menu is open so the listeners do nothing in the common closed state.
  useEffect(() => {
    if (openKey === null) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      // **捕捉段で受けて、そこで止める**（増分 5 の手直し D4）。バブル段で聞いていた
      // 頃は、大域の Escape（選択を外す・道具を戻す＝設計書 §D.4 の階段）と同時に走り、
      // **メニューを閉じた 1 回の Escape で選択まで外れて**いた。捕捉段は大域の
      // window リスナーより先に走るので、ここで `stopPropagation()` すれば
      // 「開いているものを閉じる」だけで 1 段が終わる。
      e.stopPropagation();
      // 閉じたら上の段のボタンへ焦点を戻す（戻さないと焦点が画面のどこにも無くなる）。
      if (openKey !== null) focusTop(openKey);
      setOpenKey(null);
    };
    const onDown = (e: PointerEvent): void => {
      // A click inside the bar (re-open/switch/dispatch) is handled by the
      // buttons themselves; only outside interaction closes here.
      const root = rootRef.current;
      if (root !== null && e.target instanceof Node && root.contains(e.target)) {
        return;
      }
      setOpenKey(null);
    };
    window.addEventListener('keydown', onKey, true);
    // Defer the outside-click listener so the opening click does not self-close.
    const t = setTimeout(() => window.addEventListener('pointerdown', onDown), 0);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown);
      clearTimeout(t);
    };
  }, [openKey]);

  // 開閉の報せ（増分 5 の手直し D4）。**開いているかどうかが変わったときだけ**呼ぶ。
  //
  // 報せ口は ref 越しに読む（`OptionPopover` と同じ作法）。依存に関数そのものを入れると、
  // 呼び出し側が毎レンダー新しい関数を渡した瞬間に後片付けと登録が毎回走り、開いて
  // いるのに `false` が流れる。**部品ごと消えるときも閉じたことにする** ―― 開いたまま
  // 消えると、呼び出し側の「鍵盤の持ち主」がメニューのまま固まって戻らない（K-5）。
  const open = openKey !== null;
  const openChangeRef = useRef(onOpenChange);
  openChangeRef.current = onOpenChange;
  useEffect(() => {
    openChangeRef.current?.(open);
  }, [open]);
  useEffect(
    () => () => {
      openChangeRef.current?.(false);
    },
    [],
  );

  return (
    <div
      ref={rootRef}
      className="menubar"
      role="menubar"
      aria-label={APP_STRINGS.menubarAriaLabel}
      data-testid="menubar"
      data-platform={platform}
      onBlur={(e) => {
        // 焦点がメニューの外へ出たら閉じる（Tab で出ても開いたまま残さない）。
        const next = e.relatedTarget;
        if (next instanceof Node && e.currentTarget.contains(next)) return;
        originRef.current = null;
        if (openKey !== null && next instanceof Node) setOpenKey(null);
      }}
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const origin = originRef.current;
        if (origin === null) {
          // マウスか Tab で開いたメニューの F10 は、メニューを閉じて上の段へ戻る。
          if (e.key !== 'F10' || openKey === null) return;
          e.preventDefault();
          e.stopPropagation();
          focusTop(openKey);
          setOpenKey(null);
          return;
        }
        // 開いているメニューの Esc は、上の捕捉段が先に受けてメニューだけを閉じる。
        if (e.key !== 'F10' && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) leaveToOrigin(origin);
      }}
    >
      {STANDARD_MENUS.map((menu) => (
        <div key={menu.key} className="menubar__menu" role="none">
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={openKey === menu.key}
            data-testid={`menu-${menu.key}`}
            ref={(el) => {
              if (el === null) topRefs.current.delete(menu.key);
              else topRefs.current.set(menu.key, el);
            }}
            onClick={() => setOpenKey((k) => (k === menu.key ? null : menu.key))}
            onKeyDown={(e) => {
              if (e.altKey || e.ctrlKey || e.metaKey) return;
              switch (e.key) {
                case 'ArrowDown':
                  e.preventDefault();
                  openWithFocus(menu.key, 'first');
                  return;
                case 'ArrowUp':
                  e.preventDefault();
                  openWithFocus(menu.key, 'last');
                  return;
                case 'ArrowRight':
                case 'ArrowLeft': {
                  e.preventDefault();
                  const next = neighbour(menu.key, e.key === 'ArrowRight' ? 1 : -1);
                  if (openKey !== null) openWithFocus(next, 'first');
                  else focusTop(next);
                  return;
                }
                default:
                  return;
              }
            }}
          >
            {menu.title}
          </button>
          {openKey === menu.key && (
            <ul
              className="menubar__items"
              role="menu"
              data-testid={`menu-items-${menu.key}`}
              onKeyDown={(e) => {
                if (e.altKey || e.ctrlKey || e.metaKey) return;
                const items = enabledItems();
                const at = items.indexOf(document.activeElement as HTMLButtonElement);
                switch (e.key) {
                  case 'ArrowDown':
                    e.preventDefault();
                    items[at < 0 ? 0 : (at + 1) % items.length]?.focus();
                    return;
                  case 'ArrowUp':
                    e.preventDefault();
                    items[at <= 0 ? items.length - 1 : at - 1]?.focus();
                    return;
                  case 'Home':
                    e.preventDefault();
                    items[0]?.focus();
                    return;
                  case 'End':
                    e.preventDefault();
                    items[items.length - 1]?.focus();
                    return;
                  case 'ArrowRight':
                  case 'ArrowLeft':
                    e.preventDefault();
                    openWithFocus(neighbour(menu.key, e.key === 'ArrowRight' ? 1 : -1), 'first');
                    return;
                  case 'Tab':
                    // メニューを閉じて上の段のボタンへ戻し、Tab の既定の動き（次／前の部品へ）に任せる。
                    focusTop(menu.key);
                    setOpenKey(null);
                    return;
                  default:
                    return;
                }
              }}
            >
              {menu.items.map((it) => {
                const runnable = registry.isRunnable(it.commandId);
                const enabled = resolveCommandEnabled(it.commandId, { runnable, mode });
                const guide = TOOLTIPS[it.commandId] ?? it.label;
                // 編集ロックを解除すれば使える項目だけが、その理由を表示する（B588。解除しても対象が無くて
                // 押せない項目には表示しない）。「選択」は閲覧のみでもできるので、ツールバーと同じく
                // 表示しない。
                const tip =
                  runnable &&
                  isViewOnlyRefusal(it.commandId, mode) &&
                  it.commandId !== COMMAND_ID.ToolsSelect
                    ? SHELL_TEXT.viewOnlyHint(guide)
                    : guide;
                return (
                  <li key={it.commandId} role="none">
                    <Tooltip text={tip} placement="beside-menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="menubar__item"
                        data-command={it.commandId}
                        disabled={!enabled}
                        aria-disabled={!enabled}
                        tabIndex={-1}
                        onClick={() => {
                          if (!enabled) return;
                          // 項目を選んだら、先にメニューバー上段のボタンへフォーカスを戻す。
                          // 項目はこのあと消えるため、戻さないとフォーカスが失われ、ダイアログが開く
                          // 場合も「開いた所」が無くなる。
                          focusTop(menu.key);
                          registry.dispatch(it.commandId);
                          setOpenKey(null);
                        }}
                      >
                        <span className="menubar__item-label">{it.label}</span>
                        {it.shortcut !== undefined && (
                          <span
                            className="menubar__item-accel"
                            data-testid={`menu-accel-${it.commandId}`}
                          >
                            {formatShortcut(it.shortcut, platform)}
                          </span>
                        )}
                      </button>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
