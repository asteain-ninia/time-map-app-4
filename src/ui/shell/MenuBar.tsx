// 上のメニューバー（FR-111）。項目が押せるかの判定は、ショートカットと同じ
// `resolveCommandEnabled`を使う。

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
  /** ショートカットの表記に使う OS。省略すると自動で調べる。 */
  readonly platform?: Platform;
  /** メニューが開いた／閉じたことの通知。別のメニューへ切り替えただけでは呼ばない。 */
  readonly onOpenChange?: (open: boolean) => void;
}

export function MenuBar(props: MenuBarProps): JSX.Element {
  const { registry, mode, onOpenChange } = props;
  const platform = useMemo(() => props.platform ?? detectPlatform(), [props.platform]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** 上の段のボタン。メニューを閉じたらフォーカスをここへ戻す。 */
  const topRefs = useRef(new Map<string, HTMLButtonElement>());
  /** 矢印で開いたとき、開いた直後にどの項目へ焦点を置くか。 */
  const [itemFocusReq, setItemFocusReq] = useState<{ which: 'first' | 'last'; n: number } | null>(null);

  const openWithFocus = (key: string, which: 'first' | 'last'): void => {
    // 先に上の階層へフォーカスを移す。メニューの項目は消えるため、フォーカスを置いたままだと
    // 失われる。
    focusTop(key);
    // 同じメニューへ入り直すときも effect が動くように、毎回新しい値にする。
    setItemFocusReq((r) => ({ which, n: (r?.n ?? 0) + 1 }));
    setOpenKey(key);
  };
  const focusTop = (key: string): void => {
    topRefs.current.get(key)?.focus();
  };
  /**
   * F10 で移動する前にフォーカスがあった部品（どこにも無ければ `el` が null）。F10 による
   * 移動でなければ null。
   */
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
    // 地図など、フォーカスが無い状態から移ってきたときは同じ状態へ戻す。戻さないと、地図の単一
    // キーが効かない。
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

  // Escape と外側の操作で閉じる。
  useEffect(() => {
    if (openKey === null) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      // キャプチャフェーズで捕捉して伝播を止める。止めないと、メニューを閉じた 1 回の Escape で
      // 選択まで解除される。
      e.stopPropagation();
      // 閉じたら上段のボタンへフォーカスを戻す（戻さないとフォーカスが失われる）。
      if (openKey !== null) focusTop(openKey);
      setOpenKey(null);
    };
    const onDown = (e: PointerEvent): void => {
      // バーの中のクリックは、ボタンが処理する。
      const root = rootRef.current;
      if (root !== null && e.target instanceof Node && root.contains(e.target)) {
        return;
      }
      setOpenKey(null);
    };
    window.addEventListener('keydown', onKey, true);
    // 開いたクリックで閉じないように、次の周回で聞き始める。
    const t = setTimeout(() => window.addEventListener('pointerdown', onDown), 0);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown);
      clearTimeout(t);
    };
  }, [openKey]);

  // 開いているかどうかが変わったときだけ知らせる。
  //
  // 関数は ref から読む。依存に入れると、関数が替わるたびに後片付けが走り、開いているのに
  // `false`が流れる。開いたまま部品が消えるときも、閉じたと知らせる。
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
        // 開いているメニューの Esc は、上位のキャプチャフェーズが先に受け取ってメニューだけを
        // 閉じる。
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
                    // メニューを閉じて上段のボタンへフォーカスを戻し、Tab の既定の動作（次／前の部品への
                    // 移動）に任せる。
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
                const guide = registry.guideHintOf(it.commandId) ?? TOOLTIPS[it.commandId] ?? it.label;
                // 編集ロックを解除すれば使える項目だけに、その理由を出す。
                const unavailableHint = runnable ? undefined : registry.unavailableHintOf(it.commandId);
                const tip = unavailableHint ?? (
                  runnable &&
                  isViewOnlyRefusal(it.commandId, mode) &&
                  it.commandId !== COMMAND_ID.ToolsSelect
                    ? SHELL_TEXT.viewOnlyHint(guide)
                    : guide
                );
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
                          const origin = originRef.current;
                          if (origin !== null) {
                            // F10 で来たときは、実行の前に F10 の前の所へ戻す（B1556）。上の段の
                            // ボタンへ戻すと、項目から開いた画面がそのボタンを開き元として記録し、
                            // 閉じた後にそこへ残って地図の単一キーが効かなくなる。先に戻しておけば、
                            // 開いた画面は F10 の前の部品を開き元として記録する。どこにも無かった
                            // ときは、同じくどこにも無い状態へ戻す。
                            originRef.current = null;
                            if (origin.el?.isConnected === true) origin.el.focus();
                            const active = document.activeElement;
                            if (active instanceof HTMLElement && rootRef.current?.contains(active) === true) {
                              active.blur();
                            }
                          } else {
                            // 項目は選ぶと消えるので、先に上の段のボタンへフォーカスを戻す。
                            focusTop(menu.key);
                          }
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
