// 地図の描画口と、土地の形に合わせた面情報の名前（FR-86 / FR-110）。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeContext2D } from '../../render/fake-canvas';
import { circlingRing, oneTurnRings, type WorldArea } from '../../domain/world-ring/world-ring';
import { NamePlanner } from '../../render/name-planner';
import type { EvaluatedArea, EvaluatedFeature } from '../../render/feature-layer';

import { hostPortsOptions } from './fixtures';
import { createAddHostPorts } from './host-ports';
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
  vi.useFakeTimers();
  ctx = new FakeContext2D();
  // 名前の絵の下地は作れない環境にして、地図のキャンバスに描いた字を見る。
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
