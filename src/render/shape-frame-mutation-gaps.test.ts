// 面の層（shape-layer）と描画の間隔（frame-scheduler）の境目を直接固定する検査。
//
// 変異検査（比較の向きを 1 か所ずつ変えて既存の検査が落ちるか見る）で、
// 既存の検査では落ちなかった境目だけをここに足す。絵の一致そのものは
// shape-layer.property.test.ts、間隔の通常の動きは frame-scheduler.test.ts が見る。

import { describe, expect, it } from 'vitest';

import type { Camera, Viewport } from './camera';
import { FrameScheduler, clampFps } from './frame-scheduler';
import type { PolygonShapePrimitive } from './map-renderer';
import { backingSize, pixelRatio, reuseShift, shapeTouches, type ShapeFrame } from './shape-layer';

const VIEWPORT: Viewport = { widthCss: 100, heightCss: 80, devicePixelRatio: 1 };
const CAMERA: Camera = { centerLon: 0, centerLat: 0, zoom: 1 };

/** 中心 0,0・倍率 1 で画面の x 40〜60、y 30〜50 に出る面。線の幅 0 でもはみ出しは 1 画素。 */
function square(lon: number, lat: number, fill = '色'): PolygonShapePrimitive {
  const ring = [
    { lon: lon - 10, lat: lat - 10 },
    { lon: lon + 10, lat: lat - 10 },
    { lon: lon + 10, lat: lat + 10 },
    { lon: lon - 10, lat: lat + 10 },
  ];
  return { kind: 'shape', pieces: [[ring]], fill, stroke: '縁', strokeWidthPx: 0 };
}

const frame = (
  shapes: readonly PolygonShapePrimitive[],
  camera: Camera = CAMERA,
  viewport: Viewport = VIEWPORT,
): ShapeFrame => ({ shapes, camera, viewport });

describe('面の層: 下地の大きさ', () => {
  it('画素比が 0 以下なら 1 として数える', () => {
    expect(pixelRatio({ ...VIEWPORT, devicePixelRatio: 0 })).toBe(1);
    expect(pixelRatio({ ...VIEWPORT, devicePixelRatio: -2 })).toBe(1);
    expect(backingSize({ ...VIEWPORT, devicePixelRatio: 0 })).toEqual({ width: 100, height: 80 });
  });
});

describe('面の層: 使い回すかどうかの境目', () => {
  const shape = square(0, 0);

  it('地図の幅だけ・高さだけが変わっても使い回さない', () => {
    const last = frame([shape]);
    expect(reuseShift(last, CAMERA, frame([shape], CAMERA, { ...VIEWPORT, widthCss: 101 }))).toBeNull();
    expect(reuseShift(last, CAMERA, frame([shape], CAMERA, { ...VIEWPORT, heightCss: 81 }))).toBeNull();
  });

  it('移動が地図の幅・高さちょうどなら使い回さず、1 画素手前なら使い回す', () => {
    const last = frame([shape]);
    const moved = (dx: number, dy: number): ShapeFrame =>
      frame([shape], { ...CAMERA, centerLon: -dx, centerLat: dy });
    expect(reuseShift(last, CAMERA, moved(100, 0))).toBeNull();
    expect(reuseShift(last, CAMERA, moved(-100, 0))).toBeNull();
    expect(reuseShift(last, CAMERA, moved(0, 80))).toBeNull();
    expect(reuseShift(last, CAMERA, moved(0, -80))).toBeNull();
    expect(reuseShift(last, CAMERA, moved(99, 0))).toEqual({ dx: 99, dy: 0 });
    expect(reuseShift(last, CAMERA, moved(0, 79))).toEqual({ dx: 0, dy: 79 });
  });

  it('端数が許す誤差（1/256 画素）ちょうどなら使い回し、それを超えたら使い回さない', () => {
    const zoomed: Camera = { centerLon: 0, centerLat: 0, zoom: 256 };
    const last = frame([], zoomed);
    // 移動 1 + 1/256 画素。2 進の小数でちょうど表せる値だけを使う。
    const at = (dx: number, dy: number): ShapeFrame =>
      frame([], { ...zoomed, centerLon: -dx / 256, centerLat: dy / 256 });
    expect(reuseShift(last, zoomed, at(1 + 1 / 256, 0))).toEqual({ dx: 1, dy: 0 });
    expect(reuseShift(last, zoomed, at(0, 1 + 1 / 256))).toEqual({ dx: 0, dy: 1 });
    expect(reuseShift(last, zoomed, at(1 + 2 / 256, 0))).toBeNull();
    expect(reuseShift(last, zoomed, at(0, 1 + 2 / 256))).toBeNull();
  });

  it('選んだ面の下に敷く白い線だけが変わっても使い回さない', () => {
    const halo = (color: string, widthPx: number): PolygonShapePrimitive => ({ ...shape, strokeHalo: { color, widthPx } });
    const white = halo('白', 5.5);
    expect(reuseShift(frame([white]), CAMERA, frame([halo('白', 5.5)]))).toEqual({ dx: 0, dy: 0 });
    for (const [before, after] of [[shape, white], [white, shape], [white, halo('赤', 5.5)], [white, halo('白', 8)]] as const) {
      expect(reuseShift(frame([before]), CAMERA, frame([after]))).toBeNull();
    }
  });

  it('残る範囲にかかる面が片方にだけ増えた・消えたら使い回さない', () => {
    const other = square(5, 5, '別の色');
    expect(reuseShift(frame([shape]), CAMERA, frame([shape, other]))).toBeNull();
    expect(reuseShift(frame([shape, other]), CAMERA, frame([shape]))).toBeNull();
  });
});

describe('面の層: 面が矩形にかかるかの境目', () => {
  const shape = square(0, 0);
  // 面は x 40〜60、y 30〜50、線のはみ出し 1 画素。ちょうど接するだけでは、かからない。
  it('4 辺とも、接するだけではかからず、1 画素入ればかかる', () => {
    expect(shapeTouches(shape, CAMERA, VIEWPORT, { x: 61, y: 0, width: 10, height: 80 })).toBe(false);
    expect(shapeTouches(shape, CAMERA, VIEWPORT, { x: 60, y: 0, width: 10, height: 80 })).toBe(true);
    expect(shapeTouches(shape, CAMERA, VIEWPORT, { x: 0, y: 0, width: 39, height: 80 })).toBe(false);
    expect(shapeTouches(shape, CAMERA, VIEWPORT, { x: 0, y: 0, width: 40, height: 80 })).toBe(true);
    expect(shapeTouches(shape, CAMERA, VIEWPORT, { x: 0, y: 51, width: 100, height: 10 })).toBe(false);
    expect(shapeTouches(shape, CAMERA, VIEWPORT, { x: 0, y: 50, width: 100, height: 10 })).toBe(true);
    expect(shapeTouches(shape, CAMERA, VIEWPORT, { x: 0, y: 0, width: 100, height: 29 })).toBe(false);
    expect(shapeTouches(shape, CAMERA, VIEWPORT, { x: 0, y: 0, width: 100, height: 30 })).toBe(true);
  });
});

describe('描画の間隔: 境目', () => {
  it('上限は 1 と 60 ちょうどでもその値になる', () => {
    expect(clampFps(1)).toBe(1);
    expect(clampFps(60)).toBe(60);
  });

  it('requestAnimationFrame が無い環境でも、頼む・今描く・片付けるが落ちない', () => {
    let draws = 0;
    const fs = new FrameScheduler({
      draw: () => {
        draws += 1;
      },
    });
    fs.request();
    expect(fs.isDirty).toBe(true);
    fs.flush(0);
    expect(draws).toBe(1);
    fs.request();
    fs.dispose();
    expect(fs.isDirty).toBe(false);
  });

  /** 上限 10（間隔 100ms）で t=0 に描いた後、次を `timeMs` に進めた結果。 */
  const afterFirst = (timeMs: number): { draws: number; lastDraw: number } => {
    const queue: ((t: number) => void)[] = [];
    let draws = 0;
    const fs = new FrameScheduler({
      draw: () => {
        draws += 1;
      },
      schedule: (cb) => queue.push(cb),
      cancel: () => undefined,
      fps: 10,
    });
    fs.request();
    queue.shift()!(0);
    fs.request();
    queue.shift()!(timeMs);
    return { draws, lastDraw: fs.lastDraw };
  };

  it('間隔に 2ms 届かない回は間隔どおりと読んで描き、それより早い回は見送る', () => {
    expect(afterFirst(98).draws).toBe(2);
    expect(afterFirst(97).draws).toBe(1);
  });

  it('遅れが 2ms ちょうどなら次の間隔はその回から数え、超えたら前の間隔の続きで数える', () => {
    expect(afterFirst(102).lastDraw).toBe(102);
    expect(afterFirst(103).lastDraw).toBe(100);
  });

  it('遅れが間隔ちょうどなら数え直し、手前なら前の間隔の続きで数える', () => {
    expect(afterFirst(199).lastDraw).toBe(100);
    expect(afterFirst(200).lastDraw).toBe(200);
  });

  it('上限 60 で 68Hz の画面では、揺れの幅の内側なので毎回描く（上限を少し超える）', () => {
    const queue: ((t: number) => void)[] = [];
    let draws = 0;
    const fs = new FrameScheduler({
      draw: () => {
        draws += 1;
      },
      schedule: (cb) => queue.push(cb),
      cancel: () => undefined,
      fps: 60,
    });
    for (let i = 0; i < 68; i += 1) {
      fs.request();
      queue.shift()!((i * 1000) / 68);
    }
    expect(draws).toBe(68);
  });
});
