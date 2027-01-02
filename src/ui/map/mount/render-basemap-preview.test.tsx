// B180 — 実物の結線の検査。`createMountRender`（アプリが地図を組み立てる本物の入口）を、本物の置き場
// （`BasemapStaging`）と本物の店で組み、設定で選んで置いた背景地図が地図に出ること・捨てたら元へ戻ること
// を、canvas に描かれた画像で見る。`render.ts` の `baseMap` の読み口が置き場を読まなくなる、または
// 置き場の合図で描き直さなくなると落ちる（ホストの単体 `host-ports-basemap.test.tsx` は手組みの読み口
// なので、ここの結線は守れない）。
//
// jsdom には 2D の文脈も `createImageBitmap` も無いので、文脈は記録する偽物に、復号は「バイトの長さで
// 見分けられる印」を返す偽物に差し替える。

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MutableRefObject } from 'react';

import { FakeContext2D } from '../../../render/fake-canvas';
import type { AddHostPorts } from '../../add/host-ports';
import { BasemapStaging } from '../../file-ops/basemap-staging';
import { buildEmptyProject } from '../../file-ops/index';
import { createSessionStore } from '../../state/store';

import { createMountRender } from './render';
import type { MountDomainRoot, MountTransients } from './shared';

const META = { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 };

/** 検証を通る最小の PNG ヘッダ。`extra` で長さを変えて、デコードの偽実装を区別できるようにする。 */
function pngBytes(extra: number): Uint8Array {
  const b = new Uint8Array(24 + extra);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.set([0x00, 0x00, 0x00, 0x0d], 8);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  b.set([0x00, 0x00, 0x10, 0x00], 16); // 幅 4096
  b.set([0x00, 0x00, 0x08, 0x00], 20); // 高さ 2048
  return b;
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const ref = <T,>(current: T): MutableRefObject<T> => ({ current });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('B180: 地図の組み立て（createMountRender）が、設定で選んで置いた背景地図を出す', () => {
  it('置いたら選んだ画像を描き、選び直したら最後のものを描き、捨てたら元の画像へ戻る', async () => {
    const ctx = new FakeContext2D();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ctx as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(
      () =>
        ({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON: () => ({}) }) as DOMRect,
    );
    // 復号の偽物: バイトの長さごとに 1 つの印を返す。
    const images = new Map<number, { readonly size: number }>();
    vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
      let image = images.get(blob.size);
      if (image === undefined) {
        image = { size: blob.size };
        images.set(blob.size, image);
      }
      return image;
    });

    const committedBytes = pngBytes(0);
    const firstPick = pngBytes(8);
    const secondPick = pngBytes(16);
    const empty = buildEmptyProject();
    const domain: MountDomainRoot = { ...empty, baseMap: { source: 'assets/basemap.img', meta: META } };
    const store = createSessionStore<MountDomainRoot>({ initialDomain: domain });
    const staging = new BasemapStaging();
    const el = document.createElement('div');
    document.body.appendChild(el);
    const transients: MountTransients = {
      liveEditSession: null,
      scheduleEditPreviewRedraw: (): void => {},
      flushRedraw: (): void => {},
    };

    const render = createMountRender({
      el,
      store,
      transients,
      rendererRef: ref<AddHostPorts | null>(null),
      zoomRangeRef: ref(null),
      baseMapImageRef: ref(committedBytes),
      basemapStaging: staging,
      fitCameraToFeatureRef: ref(null),
      fitCameraToAllRef: ref(null),
      zoomMapRef: ref(null),
      publishCameraHooks: (): void => {},
      publishVisibleCountHook: (): void => {},
      publishFrameHook: (): void => {},
    });
    const lastDrawnSize = (): number | undefined =>
      (ctx.drawnImages[ctx.drawnImages.length - 1] as { size?: number } | undefined)?.size;

    await flush();
    expect(lastDrawnSize()).toBe(committedBytes.length);

    // 選択すると地図に表示される（置き場の通知だけで再描画する。ストアもバイトの置き場も
    // 変更していない）。
    staging.stage({ source: 'assets/basemap.img', meta: META, bytes: firstPick }, staging.begin());
    await flush();
    expect(lastDrawnSize()).toBe(firstPick.length);

    // 選び直す → 最後に選んだものが出る。
    staging.stage({ source: 'assets/basemap.img', meta: META, bytes: secondPick }, staging.begin());
    await flush();
    expect(lastDrawnSize()).toBe(secondPick.length);

    // 捨てる（［キャンセル］・Esc・×）→ 元の画像へ戻る。
    staging.discard();
    await flush();
    expect(lastDrawnSize()).toBe(committedBytes.length);
    expect(store.getState().domain).toBe(domain);
    expect(store.getState().projectDirty).toBe(false);

    // 外したあとは、置き場の合図で描かない（購読を残さない）。
    render.dispose();
    const drawnAfterDispose = ctx.drawnImages.length;
    staging.stage({ source: 'assets/basemap.img', meta: META, bytes: firstPick }, staging.begin());
    await flush();
    expect(ctx.drawnImages.length).toBe(drawnAfterDispose);
    el.remove();
  });
});
