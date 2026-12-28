// 日付変更線をまたぐ形を、［0度中心］で地図の左右の端に分けて打っても、［180度中心］で続けて打ったときと、
// プレビューも確定結果も同じになることを確認する。隣り合う 2 点は、常に短いほうでつなぐ。面・線の追加、輪郭
// ツールの飛び地と穴、穴あけ、分割の開いた線と閉じた線を、App の画面操作を通して確認する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { FEATURE_KIND, type Feature } from '../domain/feature';
import { checkConsistency, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';
import { DEFAULT_ADD_STYLE } from '../render/add-batch';
import { Canvas2DMapRenderer } from '../render/canvas2d-renderer';
import { DEFAULT_DRILL_STYLE } from '../render/drill-batch';
import { DEFAULT_KNIFE_STYLE } from '../render/knife-batch';
import type { DrawPrimitive, RenderBatch } from '../render/map-renderer';
import { DEFAULT_RING_EDIT_STYLE } from '../render/ring-edit-batch';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { hist, leafOf, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { LONGITUDE_SHIFT_TEXT } from './map/strings';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  captured.stores.length = 0;
  vi.restoreAllMocks();
});

const YEAR = timePointYear(1200);
type Point = readonly [number, number];
const box = (west: number, east: number, south: number, north: number): readonly Point[] =>
  [[west, south], [east, south], [east, north], [west, north]];

/** 日付変更線をまたぐ国（170〜190 度）と、その西の辺を共有する隣（150〜170 度）。 */
function world(): DomainProject {
  const border = [['m0', 170, -20], ['m3', 170, 20]] as const;
  return {
    ...buildEmptyProject(),
    histories: [
      hist('国', [{ year: 0, features: [leafOf('国', ['m0', 'm1', 'm2', 'm3'])], vertices: verts([...border, ['m1', -170, -20], ['m2', -170, 20]]) }]),
      hist('隣', [{ year: 0, features: [leafOf('隣', ['n0', 'm0', 'm3', 'n3'])], vertices: verts([...border, ['n0', 150, -20], ['n3', 150, 20]]) }]),
    ],
  };
}

const round = (value: number): number => Math.round(value * 1e4) / 1e4 + 0;
const folded = (lon: number): number => round(((((lon + 180) % 360) + 360) % 360) - 180);
/** 辺 1 本を、周と向きによらず、渡る経度の量と向きは残す文字列にする。 */
function edgeText(a: readonly [number, number], b: readonly [number, number]): string {
  const text = (p: readonly [number, number], q: readonly [number, number]): string =>
    `${String(folded(p[0]))},${String(round(p[1]))} → ${String(round(q[0] - p[0]))},${String(round(q[1]))}`;
  return [text(a, b), text(b, a)].sort()[0]!;
}

const TOOL_STROKES: ReadonlySet<string> = new Set([
  DEFAULT_ADD_STYLE.edgeStroke, DEFAULT_ADD_STYLE.closingStroke, DEFAULT_ADD_STYLE.longEdgeStroke,
  DEFAULT_RING_EDIT_STYLE.holeStroke, DEFAULT_RING_EDIT_STYLE.enclaveStroke,
  `${DEFAULT_RING_EDIT_STYLE.holeStroke}66`, `${DEFAULT_RING_EDIT_STYLE.enclaveStroke}66`,
  DEFAULT_DRILL_STYLE.regionStroke, `${DEFAULT_DRILL_STYLE.regionStroke}66`,
  DEFAULT_KNIFE_STYLE.cutStroke,
]);
const TOOL_FILLS: ReadonlySet<string> = new Set([DEFAULT_ADD_STYLE.draftFill, DEFAULT_KNIFE_STYLE.closedFill]);

/** 描いている途中の線と塗りの縁の、辺の一覧。 */
function drawnEdges(primitives: readonly DrawPrimitive[]): readonly string[] {
  return primitives
    .flatMap((p) => {
      if (p.kind === 'line' && TOOL_STROKES.has(p.stroke)) return p.points.slice(1).map((q, i) => [p.points[i]!, q] as const);
      if (p.kind === 'polygon' && p.fill !== undefined && TOOL_FILLS.has(p.fill)) return p.ring.map((q, i) => [q, p.ring[(i + 1) % p.ring.length]!] as const);
      return [];
    })
    .map(([a, b]) => edgeText([a.lon, a.lat], [b.lon, b.lat]))
    .sort();
}

interface Shape {
  readonly name: string;
  readonly rings: readonly (readonly (readonly [string, number, number])[])[];
}

/** その年の地物の形。頂点の番号は出てくる順に付け直し、どの頂点を共有しているかは残す。 */
function shapesOf(app: AppBench): readonly Shape[] {
  const root = app.store.getState().domain;
  expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
  const store = verticesAt(root, YEAR);
  const order = new Map<string, string>();
  const idsOf = (f: Feature) =>
    f.kind === FEATURE_KIND.Leaf ? f.shape.rings.map((r) => r.vertexIds) : f.kind === FEATURE_KIND.Line ? [f.vertexIds] : [];
  return featuresAt(root, YEAR).map((f) => ({
    name: f.attributes.name,
    rings: idsOf(f).map((ids) =>
      ids.map((id): readonly [string, number, number] => {
        if (!order.has(id)) order.set(id, `v${String(order.size)}`);
        const at = getVertex(store, id)!.coordinate;
        return [order.get(id)!, at.lon, at.lat];
      }),
    ),
  }));
}
/** 記録した輪の辺（隣り合う頂点は短いほうでつながる）。 */
const ringEdges = (ring: Shape['rings'][number]): readonly string[] =>
  ring
    .map(([, lon, lat], i) => {
      const [, nextLon, nextLat] = ring[(i + 1) % ring.length]!;
      return edgeText([lon, lat], [lon + folded(nextLon - lon), nextLat]);
    })
    .sort();

/** 分断線が打った点どうしをつなぐ辺（試験材料は短いほうで連続する経度）。 */
const placedEdges = (points: readonly Point[]): readonly string[] =>
  points.slice(1).map((q, i) => edgeText(points[i]!, q)).sort();

interface Drawing {
  readonly layer: string;
  /** 道具を構え、要るなら対象を選ぶ。 */
  readonly start: (app: AppBench, onMap: (lon: number) => number) => Promise<void>;
  readonly points: readonly Point[];
  /** 打ち終えてからポインタを動かす先。 */
  readonly cursor: Point;
  readonly finish: (app: AppBench, onMap: (lon: number) => number) => Promise<void>;
}

/**
 * jsdom は画面を実際には描かない。この検査では描画の待機処理だけを進める。1 フレームで予約済みの
 * コールバックをまとめ、そこから新しく予約されたものは次のタスクで呼ぶ。実際の App・描画
 * スケジューラ・Canvas2D レンダラーはそのまま使う。フレームの時刻だけ単調に進めるため、FPS の
 * 制限もそのまま働く。
 */
function installTestFrames(): () => void {
  const pending = new Map<number, FrameRequestCallback>();
  let handle = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timestamp = performance.now();
  const schedule = (): void => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      timestamp = Math.max(timestamp + 17, performance.now());
      for (const id of [...pending.keys()]) {
        const callback = pending.get(id);
        pending.delete(id);
        callback?.(timestamp);
      }
      if (pending.size > 0) schedule();
    }, 0);
  };
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => {
    const id = ++handle;
    pending.set(id, callback);
    schedule();
    return id;
  });
  vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(id => {
    pending.delete(id);
    if (pending.size === 0 && timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  });
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending.clear();
  };
}

/**
 * ポインタの更新と、それに続く地図の描き直しを別々の描画フレームで実行する。60ms の経過を
 * 待つのではなく、テスト環境の描画フレームを待つ。
 */
async function waitForPaint(): Promise<void> {
  for (let i = 0; i < 2; i += 1) {
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  }
}

/** 確定は負荷によって複数の描画フレームに分かれる。状態が変わったことを待つ。 */
const WAIT = { interval: 10, timeout: 2000 };
const waitForDomainChange = (app: AppBench, before: DomainProject): Promise<void> =>
  waitFor(() => expect(app.store.getState().domain).not.toBe(before), WAIT);

async function nameAndSave(app: AppBench): Promise<void> {
  const input = await screen.findByTestId('add-name', undefined, WAIT);
  fireEvent.change(input, { target: { value: '新しい地物' } });
  const before = app.store.getState().domain;
  await app.click('add-save');
  await waitForDomainChange(app, before);
}
const addTool = (tool: string, points: readonly Point[], cursor: Point): Drawing => ({
  layer: 'add-input-layer',
  start: (app) => app.click(tool),
  points,
  cursor,
  finish: async (app) => {
    await app.click('add-complete');
    await nameAndSave(app);
  },
});
const onTarget = (tool: string, layer: string) => async (app: AppBench, onMap: (lon: number) => number): Promise<void> => {
  await app.click(tool);
  await app.tap(layer, onMap(172), 0);
};
const ringTool = (points: readonly Point[], cursor: Point): Drawing => ({
  layer: 'ring-edit-input-layer',
  start: onTarget('tool-edit.ring', 'ring-edit-input-layer'),
  points,
  cursor,
  finish: async (app) => {
    const before = app.store.getState().domain;
    await app.click('ring-edit-confirm');
    await waitForDomainChange(app, before);
    expect(app.text('ring-edit-message')).toBe('');
  },
});
const drillTool = (points: readonly Point[], cursor: Point): Drawing => ({
  layer: 'drill-input-layer',
  start: onTarget('tool-edit.drill', 'drill-input-layer'),
  points,
  cursor,
  finish: async (app) => {
    await app.click('drill-confirm');
    await nameAndSave(app);
    expect(app.text('drill-message')).toBe('');
  },
});
const knifeTool = (points: readonly Point[], closed: boolean): Drawing => ({
  layer: 'knife-input-layer',
  start: onTarget('tool-edit.knife', 'knife-input-layer'),
  points: closed ? [...points, points[0]!] : points,
  cursor: points[0]!,
  finish: async (app) => {
    await app.click('knife-confirm-cut');
    await waitFor(() => expect(screen.getByTestId('knife-confirm-inheritor')).not.toBeDisabled(), WAIT);
    expect(app.text('knife-message')).toBe('');
    await app.click('knife-confirm-inheritor');
    await nameAndSave(app);
  },
});

/** 1 つの道具で描いて確定する。`undo` なら、途中で 1 点余計に打って［1 つ戻す］。 */
async function draw(preset: string, onMap: (lon: number) => number, drawing: Drawing, undo?: Point) {
  const stopFrames = installTestFrames();
  try {
    return await drawWithFrames(preset, onMap, drawing, undo);
  } finally {
    cleanup();
    stopFrames();
    captured.stores.length = 0;
    vi.restoreAllMocks();
  }
}

async function drawWithFrames(preset: string, onMap: (lon: number) => number, drawing: Drawing, undo?: Point) {
  let last: RenderBatch | undefined;
  let paintCount = 0;
  const drawBatch = Canvas2DMapRenderer.prototype.drawBatch;
  vi.spyOn(Canvas2DMapRenderer.prototype, 'drawBatch').mockImplementation(function (this: Canvas2DMapRenderer, batch) {
    last = batch;
    paintCount += 1;
    drawBatch.call(this, batch);
  });
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world(), undefined, { waitForHover: waitForPaint });
  await app.moveTo(1200);
  await app.click('mode-view');
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: preset }));
  });
  await app.flush();
  await drawing.start(app, onMap);
  const frames: (readonly string[])[] = [];
  for (const [i, [lon, lat]] of drawing.points.entries()) {
    if (i > 0) {
      const beforeHover = paintCount;
      await app.hover(drawing.layer, onMap(lon), lat);
      const frame = drawnEdges(last!.primitives);
      if (drawing.layer === 'knife-input-layer') {
        // 分断線は打った点どうしを描き、ホバー中は線を増やさない。
        expect(frame).toEqual(placedEdges(drawing.points.slice(0, i)));
      } else {
        // カーソルを描く道具では古い絵を両方で比べて通らないようにする。
        expect(paintCount).toBeGreaterThan(beforeHover);
        if (drawing.layer === 'add-input-layer') {
          expect(frame).toContain(edgeText(drawing.points[i - 1]!, drawing.points[i]!));
        }
      }
      frames.push(frame);
    }
    if (undo !== undefined && i === 2) {
      await app.tap(drawing.layer, onMap(undo[0]), undo[1]);
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    }
    await app.tap(drawing.layer, onMap(lon), lat);
  }
  const beforeFinalHover = paintCount;
  await app.hover(drawing.layer, onMap(drawing.cursor[0]), drawing.cursor[1]);
  const end = drawing.points.at(-1)!;
  const finalFrame = drawnEdges(last!.primitives);
  if (drawing.layer === 'knife-input-layer') {
    const cut = placedEdges(drawing.points);
    const first = drawing.points[0]!;
    const closed = end[0] === first[0] && end[1] === first[1];
    if (closed) {
      // 閉じた線とその囲みの塗りの両方が、打った辺を持つ。
      expect(finalFrame).toEqual([...cut, ...cut].sort());
    } else {
      expect(finalFrame).toEqual(cut);
    }
  } else if (end[0] !== drawing.cursor[0] || end[1] !== drawing.cursor[1]) {
    expect(paintCount).toBeGreaterThan(beforeFinalHover);
    if (drawing.layer === 'add-input-layer') expect(finalFrame).toContain(edgeText(end, drawing.cursor));
  }
  frames.push(finalFrame);
  await drawing.finish(app, onMap);
  const shapes = shapesOf(app);
  return { frames, shapes };
}

const splitAtMapEdges = (lon: number): number => (lon > 180 ? lon - 360 : lon);
const drawSplit = (d: Drawing, undo?: Point) => draw(LONGITUDE_SHIFT_TEXT.presetPrimeMeridian, splitAtMapEdges, d, undo);
const drawThrough = (d: Drawing) => draw(LONGITUDE_SHIFT_TEXT.presetPacific, (lon) => lon, d);

const DRAWINGS: readonly (readonly [string, Drawing])[] = [
  ['面の追加（国の北の角へ吸着）', addTool('tool-add.area', [[170, 20], [190, 20], [188, 40], [172, 40]], [186, 50])],
  ['面の中の州の追加', addTool('tool-add.area', box(174, 186, -8, 8), [183, 0])],
  ['線の追加', addTool('tool-add.line', [[172, 30], [186, 34], [176, 40]], [188, 44])],
  ['最上位の飛び地', ringTool(box(174, 186, 40, 50), [184, 45])],
  ['穴', ringTool(box(174, 186, -8, 8), [184, 0])],
  ['縁に接する穴あけ', drillTool([[170, -5], [186, -5], [186, 5], [170, 5]], [184, 0])],
  ['開いた分断線', knifeTool([[165, 0], [195, 6]], false)],
  ['閉じた分断線', knifeTool([[176, -5], [186, -5], [186, 30], [176, 30]], true)],
];

it('描画の検査台は同じフレームの予約をまとめ、取り消しと次のフレームを区別する', async () => {
  const stop = installTestFrames();
  const calls: [string, number][] = [];
  try {
    let finished: () => void = () => {};
    const done = new Promise<void>(resolve => { finished = resolve; });
    requestAnimationFrame(t => {
      calls.push(['first', t]);
      requestAnimationFrame(next => { calls.push(['nested', next]); finished(); });
    });
    const cancelled = requestAnimationFrame(t => { calls.push(['cancelled', t]); });
    cancelAnimationFrame(cancelled);
    requestAnimationFrame(t => { calls.push(['second', t]); });
    expect(calls).toEqual([]);
    await done;
    expect(calls.map(([name]) => name)).toEqual(['first', 'second', 'nested']);
    expect(calls[0]![1]).toBe(calls[1]![1]);
    expect(calls[2]![1] - calls[1]![1]).toBeGreaterThan(16.9);
  } finally {
    stop();
    vi.restoreAllMocks();
  }
});

describe('日付変更線をまたぐ形は、地図の中心の経度によらず同じに描けて、同じ記録になる', () => {
  it.each(DRAWINGS)('%s', async (_name, drawing) => {
    const through = await drawThrough(drawing);
    expect(through.shapes).not.toEqual(shapesWithoutDrawing);
    const split = await drawSplit(drawing);
    expect(split).toEqual(through);
  });

  it('描き終えた線と閉じる線が、記録した輪の辺になる', async () => {
    const { frames, shapes } = await drawSplit(DRAWINGS[3]![1]);
    const enclave = ringEdges(shapes.find((s) => s.name === '国の名')!.rings[1]!);
    expect(enclave).toHaveLength(4);
    expect(frames.at(-1)).toEqual(expect.arrayContaining([...enclave]));
  });

  it('余計に打った点を［1 つ戻す］で消しても、続きが同じに描ける', async () => {
    const drawing = DRAWINGS[0]![1];
    const undone = await drawSplit(drawing, [-100, 60]);
    expect(undone.shapes).toEqual((await drawSplit(drawing)).shapes);
  });
});

const shapesWithoutDrawing: readonly Shape[] = [
  { name: '国の名', rings: [[['v0', 170, -20], ['v1', -170, -20], ['v2', -170, 20], ['v3', 170, 20]]] },
  { name: '隣の名', rings: [[['v4', 150, -20], ['v0', 170, -20], ['v3', 170, 20], ['v5', 150, 20]]] },
];
