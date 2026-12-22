// 表示メニューの命令（読むだけと編集の切り替え・全体表示・拡大・縮小）を、メニューとショートカットが読む
// 命令の登録簿へ登録する hook。組み立て（App.tsx）が 1 か所で呼ぶ。

import { useEffect } from 'react';
import { COMMAND_ID } from './commands';
import { setShellLocked } from './useShell';
import { EDIT_MODE } from '../state/session';
import type { MutableRefObject } from 'react';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';
import type { CommandRegistry } from './commands';
import type { ZoomDirection } from '../map/keyboard-zoom';

/** {@link useViewCommands} が組み立て（App.tsx）から受け取るもの。 */
export interface ViewCommandsDeps {
  readonly registry: CommandRegistry;
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly fitCameraToAllRef: MutableRefObject<(() => void) | null>;
  readonly onSetLocked?: ((locked: boolean) => void) | undefined;
  readonly zoomMapRef: MutableRefObject<((direction: ZoomDirection) => void) | null>;
}

export function useViewCommands({
  registry,
  store,
  fitCameraToAllRef,
  zoomMapRef,
  onSetLocked,
}: ViewCommandsDeps): void {
  // The View menu and toolbar lock use the same transition, including the
  // draft confirmation before closing the lock (HB-4 / B414).
  useEffect(() => {
    registry.register(COMMAND_ID.ViewToggleViewMode, {
      run: () => {
        const locked = store.getState().mode !== EDIT_MODE.View;
        if (onSetLocked !== undefined) onSetLocked(locked);
        else setShellLocked(store, locked);
      },
    });
    return () => {
      registry.unregister(COMMAND_ID.ViewToggleViewMode);
    };
  }, [registry, store, onSetLocked]);

  // 全体表示 (COMMAND_ID.ViewFitAll) — register the 表示メニュー / Ctrl+Home handler (the
  // chord lives in menu.ts; D58 records why it is NOT Ctrl+0) on the
  // SAME registry the menu + the global shortcut dispatcher read (教訓 5.13 単一の権限/
  // 真実源), so the menu row and the accelerator are one behaviour and enable/disable
  // together. The work itself is the late-bound `fitCameraToAllRef` (assigned in
  // onMapMount, where the single camera write path is in scope). `canRun` gates on the
  // map actually being mounted, so before mount the menu row is greyed rather than a
  // silent no-op (未登録==無効 と同じ体験, commands.ts の規約).
  useEffect(() => {
    registry.register(COMMAND_ID.ViewFitAll, {
      run: () => fitCameraToAllRef.current?.(),
      canRun: () => fitCameraToAllRef.current !== null,
    });
    return () => {
      registry.unregister(COMMAND_ID.ViewFitAll);
    };
  }, [registry]);

  // 拡大 / 縮小 (COMMAND_ID.ViewZoomIn / ViewZoomOut) — register the 表示メニュー rows +
  // the Ctrl+= / Ctrl+- accelerators on the SAME registry, so the menu row and the chord
  // are ONE behaviour (教訓 5.13). These chords were declared in menu.ts but never
  // registered, so both導線 were silent no-ops (and the OS menu stole them as page zoom).
  useEffect(() => {
    const canRun = (): boolean => zoomMapRef.current !== null;
    registry.register(COMMAND_ID.ViewZoomIn, { run: () => zoomMapRef.current?.('in'), canRun });
    registry.register(COMMAND_ID.ViewZoomOut, { run: () => zoomMapRef.current?.('out'), canRun });
    return () => {
      registry.unregister(COMMAND_ID.ViewZoomIn);
      registry.unregister(COMMAND_ID.ViewZoomOut);
    };
  }, [registry]);
}
