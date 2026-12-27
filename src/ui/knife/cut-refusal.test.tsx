// 切り口が隣の輪郭を壊して確定できない分割を、名前を入力する前に、線を確定した所で断る（B937）。
//
//   npx vitest run src/ui/knife/cut-refusal.test.tsx
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../../domain/coordinate';
import { createGeoParams } from '../../domain/geo/geo-params';
import { F, Y, hist, leafOf, project, verts } from '../fixtures-vanish-shape';
import type { LonLat } from '../fixtures-world-circling';
import { createKnifeBootstrap, createSharedIdMint } from '../tool-bootstraps';
import { trySplit } from './fixtures-split';
import { KNIFE_FLOW, useKnifeTool } from './useKnifeTool';

type Corners = Readonly<Record<string, LonLat>>;
const land = (id: string, corners: Corners) => hist(id, [{
  year: 1000,
  features: [leafOf(id, Object.keys(corners))],
  vertices: verts(Object.entries(corners).map(([v, [lon, lat]]) => [v, lon, lat])),
}]);

/** 道具で `T` に閉じた線を引いて［分断線を確定］を押す。 */
function confirmCut(root: ReturnType<typeof project>, line: readonly LonLat[]) {
  const { ids, reusableVertex, cutRefusal, resolveFeature, resolveStore, startProcess } =
    createKnifeBootstrap(() => root, () => Y(1000), createSharedIdMint(() => root), () => true);
  const { result } = renderHook(() => useKnifeTool({
    ids, reusableVertex, cutRefusal, resolveFeature, resolveStore, startProcess,
    resolveGeoParams: () => createGeoParams(40000, 0),
    anchorTime: () => Y(1000),
    onCommitted: () => undefined,
  }));
  act(() => { result.current.start(); });
  act(() => { result.current.selectTarget(F('T')); });
  for (const [lon, lat] of line) act(() => { result.current.placeCutPoint(createCoordinate(lon, lat)); });
  act(() => { result.current.clickInsideCircle(createCoordinate(line[0]![0], line[0]![1]), true); });
  act(() => { result.current.confirmCut(); });
  return result.current;
}

describe('切り口が隣の輪郭を壊す分割', () => {
  const p0: LonLat = [95.2204161, 80.4503934];
  const p1: LonLat = [94.5644149, 80.2131692];
  const T = land('T', { p0, p1, p2: [94.6589137, 79.3030322], p3: [95.6053849, 79.703733] });
  const neighbour = land('C', { p0, p1, c: [95.0335292, 80.5281173] });
  const LINE: readonly LonLat[] = [[94.5644149, 80.2131693], [95.3642235, 79.9483103], [95.3642255, 79.9483123]];

  it('線を確定した所で、確定の検査と同じ理由を言って断り、線を残す', () => {
    const root = project([T, neighbour]);
    const { flow, message, state } = confirmCut(root, LINE);
    expect(flow).toBe(KNIFE_FLOW.DrawingCut);
    expect(message).toContain('輪郭が自分自身と交わる');
    expect(trySplit(root, 'T', LINE, { closed: true })).toMatchObject({ status: 'rejected', message });
    expect(state).toMatchObject({ line: { points: { length: 3 } } });
  });

  it('隣が居なければ、片を選ぶ画面へ進む', () => {
    expect(confirmCut(project([T]), LINE)).toMatchObject({ flow: KNIFE_FLOW.ChoosingInheritor, message: null });
  });

  it('重なりの解決へ進める分割は、断らない', () => {
    const [a, b]: readonly LonLat[] = [[95.2382556, 43.5986707], [94.5522327, 43.1782]];
    const [c, d]: readonly LonLat[] = [[94.7743221, 42.4329339], [95.8930549, 42.6445867]];
    const root = project([
      land('T', { p0: a!, p1: b!, p2: c!, p3: d! }),
      land('C0', { p0: a!, p1: b!, c0: [94.7662067, 43.4473805] }),
      land('C1', { p1: b!, p2: c!, c1: [94.525636, 42.914659] }),
      land('C2', { p2: c!, p3: d!, c2: [95.0255843, 42.3997096] }),
      land('C3', { p3: d!, p0: a!, c3: [95.7775622, 43.6219621] }),
    ]);
    const line: readonly LonLat[] =
      [[94.7743222, 42.4329339], [95.893055, 42.6445866], [95.2382557, 43.5986707], [95.0821145, 43.5584023]];
    expect(trySplit(root, 'T', line, { closed: true }).status).toBe('conflicts-pending');
    expect(confirmCut(root, line)).toMatchObject({ flow: KNIFE_FLOW.ChoosingInheritor, message: null });
  });
});
