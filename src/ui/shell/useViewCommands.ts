// 表示メニューのコマンド（編集ロック・全体表示・拡大・縮小）を登録する。

import { useEffect } from 'react';
import { COMMAND_ID } from './commands';
import { setShellLocked } from './useShell';
import { EDIT_MODE } from '../state/session';
import type { MutableRefObject } from 'react';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';
import type { CommandRegistry } from './commands';
import type { ZoomDirection } from '../map/keyboard-zoom';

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

  // 全体表示。地図が出るまでは押せない。
  useEffect(() => {
    registry.register(COMMAND_ID.ViewFitAll, {
      run: () => fitCameraToAllRef.current?.(),
      canRun: () => fitCameraToAllRef.current !== null,
    });
    return () => {
      registry.unregister(COMMAND_ID.ViewFitAll);
    };
  }, [registry]);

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
