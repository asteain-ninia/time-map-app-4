// B725: 国の中に面を描くとき、隣の国との境の角はどちらの国の側にも数える（FR-29 の但し書き）。
// 国を作成した順と、頂点を置く順で、置けるかどうかが変わらない。

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ADD_TOOL_KIND } from '../../domain/add/index';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createBasicAttributes } from '../../domain/attributes';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { Camera, Viewport } from '../../render';
import type { DomainRoot } from '../consistency-context';
import { DEFAULT_FILTER_STATE } from '../discovery/index';
import { project, Y } from '../fixtures-vanish-shape';
import { box, circle, face, N, oneYear } from '../fixtures-world-circling';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';

import { finishAtOnce } from './fixtures';
import { createAddSnapPorts } from './snap-ports';
import { ADD_PHASE, useAddTool } from './useAddTool';

type Point = readonly [number, number];
type Face = Parameters<typeof oneYear>[0];

const VIEWPORT: Viewport = { widthCss: 1000, heightCss: 600, devicePixelRatio: 1 };
const CAMERA: Camera = { centerLon: 0, centerLat: 15, zoom: 8 };
const LEFT = face('左国', { at: [[-40, 0], [0, 0], [0, 30], [-40, 30]] });
const RIGHT = face('右国', { at: [[0, 0], [40, 0], [40, 30], [0, 30]] });
const ORDERS: [string, Face[]][] = [['左国が先', [LEFT, RIGHT]], ['右国が先', [RIGHT, LEFT]]];
const SOUTH: Point = [0, 0], NORTH: Point = [0, 30], IN_LEFT: Point = [-10, 10], IN_RIGHT: Point = [10, 10], SEA: Point = [0, -20];

function drawing(faces: readonly Face[], tool: (typeof ADD_TOOL_KIND)[keyof typeof ADD_TOOL_KIND] = ADD_TOOL_KIND.Face) {
  const context = {
    root: project(faces.map(oneYear)),
    time: Y(1000),
    displayControl: DEFAULT_DISPLAY_CONTROL,
    filter: DEFAULT_FILTER_STATE,
    snap: { enabled: true, vertex: true, tolerancePx: 12 },
  };
  const ports = createAddSnapPorts({ readContext: () => context, readCamera: () => ({ camera: CAMERA, viewport: VIEWPORT }) });
  let n = 0;
  const { result } = renderHook(() => useAddTool<DomainRoot>({
    ...ports,
    currentTime: Y(1000),
    gridSpacing: 10,
    ids: { nextFeatureId: () => asFeatureId('new'), nextVertexId: () => asVertexId(`new-${String((n += 1))}`) },
    nextRingId: () => asRingId('new-r'),
    startProcessWithProgress: finishAtOnce(() => ({ status: PROCESS_STATUS.Rejected, reason: '断り' }) as never),
    onCommitted: () => undefined,
  }));
  const start = () => { act(() => result.current.start(tool)); };
  start();
  const at = ([lon, lat]: Point) => ({ lon, lat });
  return {
    result,
    start,
    /** 順に置いて、それぞれ置けたかを返す。 */
    place: (...points: Point[]): boolean[] => points.map((p) => {
      const before = result.current.session!.vertices.length;
      act(() => { result.current.placeAt(at(p)); });
      return result.current.session!.vertices.length > before;
    }),
    hover: (p: Point): string | null => {
      act(() => { result.current.preview(at(p)); });
      return result.current.message;
    },
  };
}

const permutations = <T,>(items: readonly T[]): T[][] =>
  items.length === 0 ? [[]] : items.flatMap((x, i) => permutations(items.filter((_, j) => j !== i)).map((rest) => [x, ...rest]));

describe.each(ORDERS)('隣の国との境の角を使って、国の中に面を描く（B725。%s）', (_, faces) => {
  it.each([
    ['左国', [SOUTH, NORTH, IN_LEFT, [-20, 20]]],
    ['右国', [SOUTH, NORTH, IN_RIGHT, [20, 20]]],
  ] as [string, Point[]][])('%sの中と境の角には、どの順でも置ける', (_name, points) => {
    const refused = permutations(points).filter((order) => drawing(faces).place(...order).includes(false));
    expect(refused).toEqual([]);
  });

  it.each([
    ['左国の中 → 境の角 → 右国の中', [IN_LEFT, SOUTH, IN_RIGHT], '右国'],
    ['右国の中 → 境の角 → 左国の中', [IN_RIGHT, SOUTH, IN_LEFT], '左国'],
    ['境の角 → 左国の中 → 右国の中', [SOUTH, IN_LEFT, IN_RIGHT], '右国'],
    ['境の角 → 右国の中 → 左国の中', [SOUTH, IN_RIGHT, IN_LEFT], '左国'],
    ['海 → 境の角 → 左国の中', [SEA, SOUTH, IN_LEFT], '左国'],
    ['海 → 境の角 → 右国の中', [SEA, SOUTH, IN_RIGHT], '右国'],
  ] as [string, Point[], string][])('%sは、最後の点を断る', (_name, points, name) => {
    const { place, result } = drawing(faces);
    expect(place(...points)).toEqual([true, true, false]);
    expect(result.current.message).toContain(`「${name}の名」の内側`);
  });

  it('カーソルを乗せたときの予告も、置けるかどうかと同じになる', () => {
    const { place, hover } = drawing(faces);
    place(SOUTH);
    expect([hover(IN_LEFT), hover(IN_RIGHT)]).toEqual([expect.stringContaining('「左国の名」内の領域'), expect.stringContaining('「右国の名」内の領域')]);
    place(IN_LEFT);
    expect(hover(IN_RIGHT)).toContain('内側に配置できません');
  });

  it('1 つ戻すと、残りの頂点だけで決め直す', () => {
    const { place, result } = drawing(faces);
    expect(place(SOUTH, IN_LEFT, IN_RIGHT)).toEqual([true, true, false]);
    act(() => { result.current.undo(); });
    expect(place(IN_RIGHT, IN_LEFT)).toEqual([true, false]);
  });

  it('取り消して描き直すと、前の頂点は残らない', () => {
    const { place, result, start } = drawing(faces);
    place(SOUTH, IN_LEFT);
    act(() => { result.current.cancel(); });
    start();
    expect(place(SOUTH, IN_RIGHT, IN_LEFT)).toEqual([true, true, false]);
  });

  it('保存を断られた後に作図へ戻っても、置いた頂点の国を覚えている', () => {
    const { place, result } = drawing(faces);
    expect(place(SOUTH, NORTH, IN_LEFT)).toEqual([true, true, true]);
    act(() => { result.current.completeShape(); });
    act(() => { result.current.save({ attributes: createBasicAttributes('新', 1000, 9999), color: LEFT.feature.color }); });
    expect(result.current.phase).toBe(ADD_PHASE.Rejected);
    act(() => { result.current.resumeDrawing(); });
    expect(place(IN_RIGHT, [-20, 20])).toEqual([false, true]);
  });

  it('線は、どちらの国の中にも続けて置ける', () => {
    expect(drawing(faces, ADD_TOOL_KIND.Line).place(IN_LEFT, SOUTH, IN_RIGHT)).toEqual([true, true, true]);
  });
});

describe('ほかの形の境（B725）', () => {
  const four = ['a', 'b', 'c', 'd'].map((id, i) => {
    const [w, s] = [i % 2 === 0 ? -20 : 0, i < 2 ? 0 : 20];
    return face(id, { at: [[w, s], [w + 20, s], [w + 20, s + 20], [w, s + 20]] });
  });

  it('4 つの国が接する角の後は、どの国の中にも置ける', () => {
    const inside: Point[] = [[-10, 10], [10, 10], [-10, 30], [10, 30]];
    expect(inside.map((p) => drawing(four).place([0, 20], p))).toEqual(inside.map(() => [true, true]));
    // 2 つの国だけの境の点を足すと、その 2 国に絞られる。
    expect(inside.map((p) => drawing(four).place([0, 20], [0, 0], p)[2])).toEqual([true, true, false, false]);
  });

  it.each([['一周する国が先', false], ['一周する国が後', true]])('世界を一周する国との境でも同じ（%s）', (_, reversed) => {
    const cap = face('北国', circle(20, N));
    const south = face('南国', box(-10, 0, 10, 20));
    const faces = reversed ? [south, cap] : [cap, south];
    expect(drawing(faces).place([10, 20], [0, 10])).toEqual([true, true]);
    expect(drawing(faces).place([10, 20], [0, 30])).toEqual([true, true]);
    expect(drawing(faces).place([0, 10], [10, 20], [0, 30])).toEqual([true, true, false]);
  });

  it.each([['A が先', false], ['A が後', true]])('重なっている 2 国でも、全部の頂点が A の中なら置ける（%s）', (_, reversed) => {
    const [a, b] = [face('A', box(-40, 0, 5, 30)), face('B', box(-5, 0, 40, 30))];
    const faces = reversed ? [b, a] : [a, b];
    const points: Point[] = [[0, 10], [-20, 10], [-20, 20]];
    expect(permutations(points).filter((order) => drawing(faces).place(...order).includes(false))).toEqual([]);
    expect(drawing(faces).place([-20, 10], [0, 10], [20, 10])).toEqual([true, true, false]);
  });
});
