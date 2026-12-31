import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FEATURE_KIND } from '../domain/feature';
import { timePointYear } from '../domain/time/time-point';
import { mountApp, clientOf, expectConsistent } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { project } from './fixtures-vanish-shape';
import { circle, face, N, oneYear } from './fixtures-world-circling';
import { featuresAt } from './live-lookup';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('B1312: 全体図で一周の輪を離れた所で閉じない', () => {
  it.each(['面の追加', '穴・飛び地'] as const)('%s: 遠い点は追加し、近い点は閉じる', async (kind) => {
    const ring = kind === '穴・飛び地';
    const app = await mountApp(latestStore, project(ring ? [oneYear(face('A', circle(20, N)))] : []));
    await app.moveTo(1000);
    await app.click('mode-view');
    const tool = ring ? 'tool-edit.ring' : 'tool-add.area';
    const layer = ring ? 'ring-edit-input-layer' : 'add-input-layer';
    const count = ring ? 'ring-edit-vertex-count' : 'add-vertex-count';
    await app.click(tool);
    act(() => app.store.getState().setSnapSettings({ tolerancePx: 50, enabled: true }));
    await app.flush();
    const pxPer12Deg = Math.abs(clientOf(-150, 60).clientX - clientOf(-162, 60).clientX);
    expect(pxPer12Deg).toBeLessThan(50); // 上限を付けなければ閉じる位置。
    if (ring) await app.tap(layer, 10, 40);
    for (const [lon, lat] of [[-150, 60], [-60, 55], [30, 62], [100, 58]] as const) {
      await app.tap(layer, lon, lat);
    }
    expect(app.text(count)).toBe('4');
    await app.tap(layer, -162, 60);
    expect(app.text(count)).toBe('5');
    await app.tap(layer, -155, 60);
    expect(app.text(count)).toBe('5');
    if (ring) {
      await app.click('ring-edit-confirm');
    } else {
      await app.click('add-complete');
      act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい国' } }); });
      await app.click('add-save');
    }
    const leaves = featuresAt(app.store.getState().domain, timePointYear(1000))
      .filter((f) => f.kind === FEATURE_KIND.Leaf);
    expect(leaves).toHaveLength(1);
    const rings = leaves[0]!.shape.rings;
    expect(rings).toHaveLength(ring ? 2 : 1);
    expect(rings.at(-1)).toMatchObject({ circlingSide: N });
    expect(rings.at(-1)!.vertexIds).toHaveLength(5);
    expectConsistent(app.store.getState().domain);
  });
});
