// 地図の描画口と、土地の形に合わせた面情報の名前（FR-86 / FR-110）。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Canvas2DMapRenderer } from '../../render/canvas2d-renderer';
import { FakeContext2D } from '../../render/fake-canvas';
import { circlingRing, oneTurnRings, type WorldArea } from '../../domain/world-ring/world-ring';
import { NamePlanner } from '../../render/name-planner';
import type { EvaluatedArea, EvaluatedFeature } from '../../render/feature-layer';

import { hostPortsOptions } from './fixtures';
import { createAddHostPorts, type AddHostPorts } from './host-ports';
import type { FrameSummary } from './host-frame';

const LAND: EvaluatedArea = {
  kind: 'area',
  id: 'a',
  shape: [[[{ lon: -60, lat: -20 }, { lon: 60, lat: -20 }, { lon: 60, lat: 20 }, { lon: -60, lat: 20 }]]],
  style: { fill: '#3366cc', stroke: '#123456', selectedColor: '#00e5ff' },
  label: 'デーレ国',
  selected: false,
};

let ctx: FakeContext2D;

beforeEach(() => {
  // 名前の計算と溶け替えは performance.now() で時間を測るので、タイマーと同じ時計にする。
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  ctx = new FakeContext2D();
  // 名前の描画用下地を作れない環境にし、地図のキャンバスに描かれた文字を確認する。
  let first = true;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const own = first ? ctx : null;
    first = false;
    return own as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON: () => ({}) }) as DOMRect,
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mount(setting: { fit: boolean; dragging: boolean }, land = LAND) {
  const frames: FrameSummary[] = [];
  const ports = createAddHostPorts(
    document.createElement('div'),
    hostPortsOptions({
      committedFeatures: () => [land],
      gridVisible: () => false,
      fitNamesToArea: () => setting.fit,
      editPreviewActive: () => setting.dragging,
      onFrameComposed: (summary) => frames.push(summary),
    }),
  );
  return { ports, labelCount: () => frames.at(-1)!.label };
}
const drawnText = (): string => ctx.fillTexts.map((t) => t.text).join('');

describe('面情報の名前の切り替え', () => {
  it('一定の大きさでは描画用の字で幅を測り、再描画でも同じ 2 行を使う（B949）', () => {
    const label = 'W'.repeat(24);
    const measureText = vi.fn((s: string) => ({ width: s.length * 11 }));
    Object.assign(ctx, { measureText });
    const { ports, labelCount } = mount({ fit: false, dragging: false }, { ...LAND, label });
    expect(labelCount()).toBe(1);
    expect(ctx.fillTexts.slice(-2).map((t) => t.text)).toEqual([label.slice(0, 12), label.slice(12)]);
    measureText.mockClear();
    ports.redraw();
    expect(measureText).toHaveBeenCalledTimes(0);
    ports.dispose();
  });

  it('名前の違う点が 1 万件あっても、画面の外の名前は測らず、画面の中の名前は 1 回だけ測る（B949）', () => {
    const measureText = vi.fn((s: string) => ({ width: s.length * 11 }));
    Object.assign(ctx, { measureText });
    const points = (lonOf: (i: number) => number): EvaluatedFeature[] => Array.from({ length: 10_000 }, (_, i) => ({
      kind: 'point', id: `p${String(i)}`, at: { lon: lonOf(i), lat: 0 }, style: LAND.style, label: `点${String(i)}`, selected: false,
    }));
    let features: EvaluatedFeature[] = [];
    const ports = createAddHostPorts(document.createElement('div'), hostPortsOptions({
      committedFeatures: () => features, gridVisible: () => false, fitNamesToArea: () => false,
    }));
    ports.writeCamera({ centerLon: 0, centerLat: 0, zoom: 50 });
    features = points(() => 100);
    ports.redraw();
    expect(measureText).toHaveBeenCalledTimes(0);
    features = points((i) => i / 10_000);
    ports.redraw();
    expect(measureText).toHaveBeenCalledTimes(10_000);
    ports.redraw();
    expect(measureText).toHaveBeenCalledTimes(10_000);
    ports.dispose();
  });

  it('入れると、計算が終わってから 1 字ずつ描き、切ると 1 つの名前をまん中に描く', () => {
    const setting = { fit: true, dragging: false };
    const { ports, labelCount } = mount(setting);
    expect(labelCount()).toBe(0);
    vi.runAllTimers();
    expect(labelCount()).toBe(1);
    expect(ctx.fillTexts.slice(-4).map((t) => t.text)).toEqual(['デ', 'ー', 'レ', '国']);

    setting.fit = false;
    ports.redraw();
    expect(labelCount()).toBe(1);
    expect(ctx.fillTexts.at(-1)!.text).toBe('デーレ国');
    ports.dispose();
  });

  it('頂点や面を引いているあいだは計算せず、離したあとに描く', () => {
    const setting = { fit: true, dragging: true };
    const { ports } = mount(setting);
    vi.runAllTimers();
    expect(drawnText()).not.toContain('デ');
    setting.dragging = false;
    ports.redraw();
    vi.runAllTimers();
    expect(drawnText()).toContain('デ');
    ports.dispose();
  });

  it('地図を閉じたら、計算も描き直しも止める', () => {
    const { ports } = mount({ fit: true, dragging: false });
    ports.dispose();
    const before = ctx.clearRects;
    vi.runAllTimers();
    expect(ctx.clearRects).toBe(before);
  });
});

it('B1126: 一周する面は範囲だけでなく世界の輪の情報も名前の予約に渡す', () => {
  const world: WorldArea = [{
    outer: circlingRing([{ lon: 100, lat: -55 }], 'south'),
    holes: [circlingRing([{ lon: -120, lat: -70 }], 'south')],
  }];
  const shape = oneTurnRings(world);
  const request = vi.spyOn(NamePlanner.prototype, 'placementOf');
  const ports = createAddHostPorts(document.createElement('div'), hostPortsOptions({
    committedFeatures: () => [{ ...LAND, shape, world, label: '南極国' }],
    fitNamesToArea: () => true,
    gridVisible: () => false,
  }));
  try {
    ports.writeCamera({ centerLon: 0, centerLat: -62.5, zoom: 50 });
    vi.runAllTimers();
    expect(request).toHaveBeenCalled();
    expect(request.mock.calls.some(([r]) => r.world === world && r.shape === shape)).toBe(true);
  } finally {
    ports.dispose();
  }
});



it('B907: 一定の大きさの名前は、半面積をまたぐパンでも座を保ち、別ホストや別の確定一覧へ持ち出さない', () => {
  Object.assign(ctx, { measureText: (text: string) => ({ width: text.length * 12 }) });
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(
    function (this: HTMLCanvasElement) {
      return this.parentElement === null ? null : ctx as unknown as CanvasRenderingContext2D;
    },
  );
  const drawBatch = vi.spyOn(Canvas2DMapRenderer.prototype, 'drawBatch');
  const land: EvaluatedArea = {
    ...LAND, label: '王国',
    shape: [[[
      { lon: -30, lat: -30 }, { lon: 30, lat: -30 }, { lon: 30, lat: 30 }, { lon: -30, lat: 30 },
    ]]],
  };
  let committed: readonly EvaluatedFeature[] = [land];
  const create = () => createAddHostPorts(document.createElement('div'), hostPortsOptions({
    committedFeatures: () => committed, gridVisible: () => false, fitNamesToArea: () => false,
    loadPresetBaseMapImage: async () => null,
  }));
  const firstHost = create();
  const otherHost = create();
  try {
    const at = (ports: AddHostPorts, centerLon: number) => {
      ports.writeCamera({ centerLon, centerLat: 0, zoom: 40 });
      const label = drawBatch.mock.calls.at(-1)![0].primitives.find((p) => p.kind === 'label' && p.text === land.label);
      if (label?.kind === 'label') return label.at;
      throw new Error('名前の描画命令が無い');
    };
    // 800px / 40 = 20度。中心名が左端を0.5pxだけまたぐ。
    const near = 9.9875, over = 10.0125;
    const otherFirst = at(otherHost, near);
    const original = at(firstHost, near);
    expect(original.lon).toBeCloseTo(0, 8);
    expect(otherFirst).toEqual(original);
    const relocated = at(firstHost, over);
    expect(relocated.lon).toBeGreaterThan(original.lon);
    for (const lon of [near, over, near]) expect(at(firstHost, lon)).toEqual(relocated);
    // 別ホストの描画が履歴を引き継いだり、元のホストの履歴を消したりしない。
    expect(at(otherHost, near)).toEqual(original);
    expect(at(firstHost, near)).toEqual(relocated);
    // 確定一覧の参照が変わると以前の履歴は使わない。
    committed = [...committed];
    expect(at(firstHost, near)).toEqual(original);
  } finally {
    firstHost.dispose();
    otherHost.dispose();
  }
});

it('地図が止まるまでは名前を動かさず、止まったら画面の中へ溶け替え、終わったら描くのを止める', () => {
  const drawBatch = vi.spyOn(Canvas2DMapRenderer.prototype, 'drawBatch');
  const frames: FrameSummary[] = [];
  const ports = createAddHostPorts(document.createElement('div'), hostPortsOptions({
    committedFeatures: () => [LAND], gridVisible: () => false, fitNamesToArea: () => true,
    loadPresetBaseMapImage: async () => null, onFrameComposed: (summary) => frames.push(summary),
  }));
  const names = () => drawBatch.mock.calls.at(-1)![0].primitives.filter((p) => p.kind === 'placedName');
  try {
    vi.runAllTimers();
    const whole = names()[0]!;
    for (let lon = 0; lon <= 50; lon += 5) {
      ports.writeCamera({ centerLon: lon, centerLat: 0, zoom: 40 });
      vi.advanceTimersByTime(100);
      expect(names().map((p) => p.uncapped)).toEqual([whole.uncapped]);
    }
    expect(frames.at(-1)!.namesSettled).toBe(false);
    vi.advanceTimersByTime(350);
    expect(names().some((p) => p.opacity !== undefined)).toBe(true);
    vi.runAllTimers();
    expect(frames.at(-1)!.namesSettled).toBe(true);
    expect(names()).toHaveLength(1);
    const { at } = names()[0]!.name;
    expect(Math.abs(at.lon - 50)).toBeLessThan(10);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    ports.dispose();
  }
});
