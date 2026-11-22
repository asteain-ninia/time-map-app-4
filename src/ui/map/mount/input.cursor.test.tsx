// 状態行のカーソル座標（`mount/input.ts` の `publishCursorPosition`）。拡大縮小などでカメラだけが
// 変わっても、最後のポインタ位置から座標を出し直す（BH1-26）。地図の外にある間は出し直さない。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { timePointYear } from '../../../domain/time/time-point';
import { TOOL_ID } from '../../shell/tools';
import { CursorPositionStore } from '../../shell/cursor-position';
import { EDIT_MODE } from '../../state/session';
import { createSessionStore } from '../../state/store';
import type { EditSessionPort, MapCameraInput } from '../ports';

import { createMountInput, type MountInput } from './input';
import type { MountStore, MountTransients } from './shared';

type Domain = ReturnType<MountStore['getState']>['domain'];

const VIEWPORT = { widthCss: 800, heightCss: 600, devicePixelRatio: 1 };

describe('状態行のカーソル座標 — カメラが変わったときの出し直し（BH1-26）', () => {
  let input: MountInput;
  let store: MountStore;
  let target: HTMLDivElement;
  let cursor: CursorPositionStore;
  let zoom: number;

  const move = (clientX = 100, clientY = 50): void => {
    target.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, bubbles: true, clientX, clientY }));
  };
  const setZoom = (next: number): void => {
    zoom = next;
    store.getState().setCamera({ ...store.getState().camera, zoom: next });
    vi.advanceTimersByTime(1000);
  };

  beforeEach(() => {
    // 座標の出し直しは間引かれる。時計を止めて、最後の 1 回が出るまで進める。
    vi.useFakeTimers();
    zoom = 4;
    store = createSessionStore({
      initialDomain: { tag: 'd0' } as unknown as Domain,
      existence: { featureExistsAt: () => true, vertexExistsAt: () => true },
      initial: { mode: EDIT_MODE.Edit, activeTool: TOOL_ID.EditVertex, currentTime: timePointYear(1500) },
    }) as unknown as MountStore;
    target = document.createElement('div');
    document.body.appendChild(target);
    cursor = new CursorPositionStore();
    const cameraInput: { current: MapCameraInput | null } = { current: null };
    input = createMountInput({
      store,
      ports: {
        readCamera: () => ({ camera: { centerLon: 0, centerLat: 0, zoom }, viewport: VIEWPORT }),
        writeCamera: () => {},
        effectiveZoomRange: () => undefined,
        // 同じ画面の位置でも、倍率で指す世界の座標が変わる。
        screenToWorld: (clientX: number, clientY: number) => ({ lon: clientX / zoom, lat: clientY / zoom }),
      } as unknown as Parameters<typeof createMountInput>[0]['ports'],
      hookTarget: target,
      mapCell: target,
      transients: { flushRedraw: () => {} } as unknown as MountTransients,
      cursorPositionStore: cursor,
      cameraInputRef: cameraInput,
      hitTester: { hitTest: () => ({ kind: 'empty' }) as never },
      selectionPort: { start: () => {}, move: () => {}, end: () => {}, cancel: () => {} },
      editSession: {
        begin: () => true,
        update: () => {},
        release: () => {},
        cancel: () => {},
      } as unknown as EditSessionPort,
      contextMenu: { request: () => {} },
      boardOpenedRef: { current: null },
      loadStartedRef: { current: null },
    });
  });

  afterEach(() => {
    input.dispose();
    target.remove();
    vi.useRealTimers();
  });

  it('マウスを動かさずに倍率が変わっても、最後の位置から座標を出し直す', () => {
    move();
    expect(cursor.get()).toEqual({ lon: 25, lat: 12.5 });
    setZoom(5);
    expect(cursor.get()).toEqual({ lon: 20, lat: 10 });
  });

  it('出し直すのは最後に動いた位置から（途中の位置ではない）', () => {
    move(100, 50);
    move(200, 80);
    setZoom(5);
    expect(cursor.get()).toEqual({ lon: 40, lat: 16 });
  });

  it('間引きの間に動いた最後の位置は、時間が経てば出る（保留が成り立っている）', () => {
    move();
    move(200, 80);
    expect(cursor.get()).toEqual({ lon: 25, lat: 12.5 });
    vi.advanceTimersByTime(1000);
    expect(cursor.get()).toEqual({ lon: 50, lat: 20 });
  });

  it('保留中の出し直しがあっても、地図の外へ出たら出ない', () => {
    move();
    // 間引きの間に 2 回目を入れて、保留の出し直しを作る。
    move(200, 80);
    target.dispatchEvent(new PointerEvent('pointerleave', { pointerId: 1 }));
    vi.advanceTimersByTime(1000);
    expect(cursor.get()).toBeNull();
  });

  it('破棄したあとは、カメラが変わっても出し直さない', () => {
    move();
    input.dispose();
    cursor.clear();
    setZoom(5);
    expect(cursor.get()).toBeNull();
  });

  it('ポインタが地図の外へ出たあとは、カメラが変わっても出し直さない', () => {
    move();
    target.dispatchEvent(new PointerEvent('pointerleave', { pointerId: 1 }));
    expect(cursor.get()).toBeNull();
    setZoom(5);
    expect(cursor.get()).toBeNull();
  });

  it('ポインタがまだ地図に入っていないときも、出さない', () => {
    setZoom(5);
    expect(cursor.get()).toBeNull();
  });
});
