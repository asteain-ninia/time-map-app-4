// 時間軸の右クリックのメニュー。地図のもの（`map/MapContextMenu.tsx`）と同じ作り。Escape は先に
// 受けて止める。止めないと、同じキーで後ろの選択まで外れる。外を押したら閉じる動きは、
// 開いた後で付ける。

import { useEffect } from 'react';

import { useModalRegistration, useRestoreFocusOnClose } from '../a11y/index';
import { useMenuInWindow } from '../shell/useMenuInWindow';

import type { RailMenuItem, RailMenuItemId } from './rail-menu';

export interface RailContextMenuProps {
  readonly clientX: number;
  readonly clientY: number;
  /** 印の上か空白か（観測と検査のため `data-rail-target` に出す）。 */
  readonly target: 'anchor' | 'empty';
  readonly items: readonly RailMenuItem[];
  readonly onSelect: (id: RailMenuItemId) => void;
  readonly onClose: () => void;
  /** 「板が出ている」と名乗る口（司令塔の決定 (13)）。 */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
}

export function RailContextMenu(props: RailContextMenuProps): JSX.Element {
  const { clientX, clientY, target, items, onSelect, onClose, onModalChange } = props;
  useModalRegistration(onModalChange, true);
  // レールは窓の下端に居るので、上へ開く（下へ開くと窓の外へ切れる）。
  const placed = useMenuInWindow(clientX, clientY, 'up');
  // 開いたらフォーカスをメニューへ移し、閉じたら開く前へ戻す（B1557、地図の右クリック
  // メニューと同じ）。移さないと、開いている間に Tab が背後の部品へ抜け、項目から開いた
  // 画面の戻り先も無くなる。
  const { publishOpener } = useRestoreFocusOnClose(true, placed.ref);
  useEffect(() => {
    placed.ref.current?.focus();
  }, [placed.ref]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    const onDown = (): void => onClose();
    window.addEventListener('keydown', onKey, true);
    const t = setTimeout(() => window.addEventListener('pointerdown', onDown), 0);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown);
      clearTimeout(t);
    };
  }, [onClose]);

  return (
    <ul
      role="menu"
      className="context-menu"
      data-testid="context-menu"
      data-rail-target={target}
      ref={placed.ref}
      tabIndex={-1}
      style={placed.style}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const enabled = Array.from(
          e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])'),
        );
        const at = enabled.indexOf(document.activeElement as HTMLElement);
        switch (e.key) {
          case 'ArrowDown':
            e.preventDefault();
            e.stopPropagation();
            enabled[at < 0 ? 0 : (at + 1) % enabled.length]?.focus();
            return;
          case 'ArrowUp':
            e.preventDefault();
            e.stopPropagation();
            enabled[at <= 0 ? enabled.length - 1 : at - 1]?.focus();
            return;
          case 'Home':
            e.preventDefault();
            e.stopPropagation();
            enabled[0]?.focus();
            return;
          case 'End':
            e.preventDefault();
            e.stopPropagation();
            enabled[enabled.length - 1]?.focus();
            return;
          case 'Tab':
            e.preventDefault();
            e.stopPropagation();
            onClose();
            return;
          default:
            return;
        }
      }}
    >
      {items.map((it) => (
        <li key={it.id} role="none">
          <button
            type="button"
            role="menuitem"
            className="context-menu__item"
            data-testid="context-menu-item"
            data-rail-item={it.id}
            disabled={!it.enabled}
            aria-disabled={!it.enabled}
            title={it.reason ?? undefined}
            onClick={() => {
              if (!it.enabled) return;
              // 項目が確認の画面を開くとメニューが先に消えるので、開く前の部品を保存し、
              // その画面を閉じたときにそこへ戻せるようにする（B1557）。保存した情報は
              // 1 秒で無効になるので、項目の処理（影響を数えるなど）の後に保存する
              // （地図の右クリックメニューの `choose` と同じ）。
              onClose();
              onSelect(it.id);
              publishOpener();
            }}
          >
            {it.label}
          </button>
        </li>
      ))}
    </ul>
  );
}
