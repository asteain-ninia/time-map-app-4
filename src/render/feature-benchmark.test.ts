// U19 benchmark-harness tests (NFR 5.1 / 5.2, 受け入れ基準 5). We do NOT assert a
// machine-dependent wall-clock 60FPS; we assert the harness EXISTS, produces a
// 5,000-feature synthetic set deterministically, and that clipping / LOD change
// the measured cost (primitive count / time) as required.

import { describe, expect, it, vi } from 'vitest';

import type { Camera, Viewport } from './camera';
import { FakeContext2D } from './fake-canvas';
import type { EvaluatedArea } from './feature-layer';
import {
  generateSyntheticFeatures,
  measureFrame,
  runBenchmark,
} from './feature-benchmark';

const VP: Viewport = { widthCss: 1280, heightCss: 720, devicePixelRatio: 1 };

describe('generateSyntheticFeatures (NFR 5.2 scale)', () => {
  it('produces the requested count, deterministically (NFR 5.8)', () => {
    const a = generateSyntheticFeatures(5000, 42);
    const b = generateSyntheticFeatures(5000, 42);
    expect(a.length).toBe(5000);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b)); // reproducible
  });

  it('mixes points / lines / areas', () => {
    const fs = generateSyntheticFeatures(30, 1);
    const kinds = new Set(fs.map((f) => f.kind));
    expect(kinds.has('point')).toBe(true);
    expect(kinds.has('line')).toBe(true);
    expect(kinds.has('area')).toBe(true);
  });
});

describe('受け入れ基準 5: clipping reduces primitive count', () => {
  it('a zoomed-in camera draws fewer primitives with clipping ON than OFF', () => {
    const features = generateSyntheticFeatures(5000, 7);
    // Zoomed in so only a small window is visible.
    const cam: Camera = { centerLon: 0, centerLat: 0, zoom: 30 };
    const on = measureFrame(features, cam, VP, { clip: true, lod: true }, 1);
    const off = measureFrame(features, cam, VP, { clip: false, lod: true }, 1);
    expect(on.primitiveCount).toBeLessThan(off.primitiveCount);
  });
});

describe('受け入れ基準 5: LOD reduces per-frame cost when zoomed out', () => {
  it('runBenchmark yields all four clip×LOD measurements', () => {
    const features = generateSyntheticFeatures(2000, 9);
    const cam: Camera = { centerLon: 0, centerLat: 0, zoom: 1.5 }; // zoomed out
    const report = runBenchmark(features, cam, VP, 2);
    expect(report.featureCount).toBe(2000);
    for (const [cell, clip, lod] of [
      [report.clipOnLodOn, true, true],
      [report.clipOnLodOff, true, false],
      [report.clipOffLodOn, false, true],
      [report.clipOffLodOff, false, false],
    ] as const) {
      expect([cell.clip, cell.lod]).toEqual([clip, lod]);
      expect(Number.isFinite(cell.avgMs)).toBe(true);
    }
    // The primitive counts are well-defined and clipping never increases them.
    expect(report.clipOnLodOn.primitiveCount).toBeLessThanOrEqual(
      report.clipOffLodOn.primitiveCount,
    );
  });

  it('LOD を有効にすると、同じ面を描いたまま線分が減る', () => {
    // 南辺に 0.125 度（0.1875 px）間隔の頂点が続く面。
    // 幅 300px・倍率 1.5 では画面に同じ面の写しは入らない。
    const area: EvaluatedArea = {
      kind: 'area', id: 'a', label: '', selected: false,
      style: { fill: '#ccc', stroke: '#333', selectedColor: '#fff' },
      shape: [[[
        { lon: -5, lat: -5 }, { lon: -4.875, lat: -5 }, { lon: -4.75, lat: -5 },
        { lon: 5, lat: -5 }, { lon: 5, lat: 5 }, { lon: -5, lat: 5 },
      ]]],
    };
    const camera: Camera = { centerLon: 0, centerLat: 0, zoom: 1.5 };
    const lineTo = vi.spyOn(FakeContext2D.prototype, 'lineTo');
    try {
      const draw = (clip: boolean, lod: boolean): number => {
        lineTo.mockClear();
        const frame = measureFrame([area], camera, { ...VP, widthCss: 300 }, { clip, lod }, 1);
        expect(frame.primitiveCount).toBe(1);
        return lineTo.mock.calls.length;
      };
      for (const clip of [true, false]) {
        const full = draw(clip, false);
        const coarse = draw(clip, true);
        expect(coarse).toBeGreaterThan(0);
        expect(coarse).toBeLessThan(full);
      }
    } finally {
      lineTo.mockRestore();
    }
  });
});
