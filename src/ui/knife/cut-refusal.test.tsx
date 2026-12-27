// 切り口が隣の輪郭を壊して確定できない分割を、名前を入力する前に、線を確定した所で断る（B937）。
//
//   npx vitest run src/ui/knife/cut-refusal.test.tsx
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../../domain/coordinate';
import type { LeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { asRingId, asVertexId } from '../../domain/ids';
import { ISLAND_PLACE } from '../../domain/knife/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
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

/** 道具で `T` に線を引いて［分断線を確定］を押す。返すのは、いまの道具を読む関数。 */
function cutWithTool(root: ReturnType<typeof project>, line: readonly LonLat[], { closed = true } = {}) {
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
  if (closed) act(() => { result.current.clickInsideCircle(createCoordinate(line[0]![0], line[0]![1]), true); });
  act(() => { result.current.confirmCut(); });
  return () => result.current;
}
const confirmCut = (...args: Parameters<typeof cutWithTool>) => cutWithTool(...args)();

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

describe('飛び地のある国の分断線の確定（B69）', () => {
  const MAIN: Corners = { m0: [-4, -4], m1: [4, -4], m2: [4, 4], m3: [-4, 4] };
  const b1: LonLat = [21.3378934, -2.7492956];
  const b2: LonLat = [22.9966594, 0.607139];
  const ISLAND: Corners = { b0: [18.4980291, -2.6632064], b1, b2, b3: [19.8081534, 3.0515209], b4: [17.1858715, 1.1955192] };
  const countryOf = (main: Corners) => {
    const country: LeafFeature = {
      ...leafOf('T', Object.keys(main)),
      shape: createShape([main, ISLAND].map((corners, i) =>
        createTerritoryRing(asRingId(`r${String(i)}`), Object.keys(corners).map(asVertexId)))),
    };
    return hist('T', [{
      year: 1000,
      features: [country],
      vertices: verts(Object.entries({ ...main, ...ISLAND }).map(([v, [lon, lat]]) => [v, lon, lat])),
    }]);
  };
  const T = countryOf(MAIN);
  const open = (points: readonly LonLat[], root = project([T])) => confirmCut(root, points, { closed: false });

  it.each<[string, readonly LonLat[], string]>([
    ['本土は分けられても、飛び地の中で折り返して同じ道を戻る', [[-6, 0], [20, 0], [10, 0]], '片側に面が残りません'],
    ['本土は分けられても、飛び地の中で終わる', [[-6, 0], [20, 0]], '2 つに分割されていません'],
    ['飛び地は分けられても、本土の中で終わる', [[25, 0], [0, 0]], '2 つに分割されていません'],
    ['どの土地も通り抜けない', [[-6, 6], [10, 6], [10, -6]], '2 つに分割されていません'],
  ])('%s線は、線を確定した所で断り、線を残す', (_, line, reason) => {
    const { flow, message, state } = open(line);
    expect(flow).toBe(KNIFE_FLOW.DrawingCut);
    expect(message).toContain(reason);
    expect(state).toMatchObject({ line: { points: { length: line.length } } });
  });

  it.each<[string, readonly LonLat[]]>([
    ['本土だけ', [[-6, 0], [10, 0]]],
    ['飛び地だけ', [[10, 0], [25, 0]]],
    ['両方', [[-6, 0], [25, 0]]],
  ])('%sを通り抜ける線は、引き継ぎ先を選ぶ画面へ進む', (_, line) => {
    expect(open(line)).toMatchObject({ flow: KNIFE_FLOW.ChoosingInheritor, message: null });
  });

  describe('飛び地の切り口だけが隣の輪郭を壊す線（B937）', () => {
    const neighbour = land('C', { b1, b2, c: [22.7090955, -1.3388479] });
    const LINE: readonly LonLat[] =
      [[24.5909123, -0.6150517], [22.9966593, 0.607139], [19.8081533, 3.0515208], [18.2139003, 4.273712], [1, 8], [1, -8]];

    it('行き先を選ぶ画面へ進み、分割するままなら確定の検査と同じ理由で断り、ほかの行き先にすれば進む', () => {
      const root = project([T, neighbour]);
      const tool = cutWithTool(root, LINE, { closed: false });
      expect(tool()).toMatchObject({ flow: KNIFE_FLOW.ChoosingInheritor, message: null });
      act(() => { tool().confirmInheritor(); });
      expect(tool().flow).toBe(KNIFE_FLOW.ChoosingInheritor);
      expect(tool().message).toContain('輪郭が自分自身と交わる');
      expect(trySplit(root, 'T', LINE)).toMatchObject({ status: 'rejected', message: tool().message });

      act(() => { tool().placeIsland(0, ISLAND_PLACE.Keep); });
      expect(tool().message).toBeNull();
      act(() => { tool().confirmInheritor(); });
      expect(tool()).toMatchObject({ flow: KNIFE_FLOW.EnteringProperties, message: null });
      expect(trySplit(root, 'T', LINE, { places: new Map([[0, ISLAND_PLACE.Keep]]) }).status).toBe('committed');
    });

    it('断られた後に分断線へ戻ると、断りの文は消える', () => {
      const tool = cutWithTool(project([T, neighbour]), LINE, { closed: false });
      act(() => { tool().confirmInheritor(); });
      act(() => { tool().backToCut(); });
      expect(tool()).toMatchObject({ flow: KNIFE_FLOW.DrawingCut, message: null });
    });

    it('その土地がいつも切る土地なら、線を確定した所で断り、線を残す', () => {
      const small: Corners = { m0: [-1.5, -1.5], m1: [1.5, -1.5], m2: [1.5, 1.5], m3: [-1.5, 1.5] };
      const { flow, message, state } = open(LINE, project([countryOf(small), neighbour]));
      expect(flow).toBe(KNIFE_FLOW.DrawingCut);
      expect(message).toContain('輪郭が自分自身と交わる');
      expect(state).toMatchObject({ line: { points: { length: LINE.length } } });
    });

    it('隣が居なければ、分割するまま進む', () => {
      const tool = cutWithTool(project([T]), LINE, { closed: false });
      act(() => { tool().confirmInheritor(); });
      expect(tool()).toMatchObject({ flow: KNIFE_FLOW.EnteringProperties, message: null });
    });
  });
});
