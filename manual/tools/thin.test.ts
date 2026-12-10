import { describe, expect, it } from 'vitest';

import { osmOuterRing } from './osm';
import { maxDeviationM, ringSelfCrosses, segmentsCross, thinPath, thinRing, type LonLat } from './thin';

/** 赤道のそばで 0.001 度ごとに並べた、ほぼまっすぐな列（途中に 1 つだけ大きく外れた点）。 */
const PATH: LonLat[] = Array.from({ length: 101 }, (_, i): LonLat => [i * 0.001, i === 50 ? 0.01 : (i % 2) * 0.000001]);

describe('点の列の間引き', () => {
  it('開いた列は両端と大きく外れた点を残し、上限の数に収め、残すのは元の点だけ', () => {
    const t = thinPath(PATH, { maxPoints: 5 });
    expect(t.points.length).toBeLessThanOrEqual(5);
    expect(t.points[0]).toEqual(PATH[0]);
    expect(t.points.at(-1)).toEqual(PATH[100]);
    expect(t.points).toContainEqual(PATH[50]);
    for (const [k, i] of t.indices.entries()) expect(t.points[k]).toBe(PATH[i]);
    // 細かいゆれ（約 0.1 m）は落ちる。
    expect(t.maxDeviationM).toBeLessThan(1);
    expect(t.maxDeviationM).toBeCloseTo(maxDeviationM(PATH, t.points, false), 6);
  });

  it('点の間の下限を守るまで許す幅を広げる', () => {
    // 0.001 度（約 111 m）ごとに、0.0005 度（約 56 m）の振れ幅でぎざぎざに並べた列。
    const zigzag = Array.from({ length: 41 }, (_, i): LonLat => [i * 0.001, (i % 2) * 0.0005]);
    const loose = thinPath(zigzag, { maxPoints: 41 });
    const spaced = thinPath(zigzag, { maxPoints: 41, minSpacingM: 500 });
    expect(loose.points).toHaveLength(41);
    expect(spaced.toleranceM).toBeGreaterThan(loose.toleranceM);
    const gaps = spaced.points.slice(1).map((p, i) => Math.hypot(p[0] - spaced.points[i]![0], p[1] - spaced.points[i]![1]) * 111_195);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(500);
  });

  it('輪は閉じる点を数えずに上限へ収め、自分と交わらない', () => {
    const ring: LonLat[] = Array.from({ length: 72 }, (_, i): LonLat => {
      const a = (i / 72) * 2 * Math.PI;
      return [Math.cos(a) * 0.01, Math.sin(a) * 0.01];
    });
    const t = thinRing(ring, { maxPoints: 12 });
    expect(t.points.length).toBeLessThanOrEqual(12);
    expect(t.points.length).toBeGreaterThanOrEqual(3);
    expect(ringSelfCrosses(t.points)).toBe(false);
    expect(t.maxDeviationM).toBeGreaterThan(0);
  });

  it('交わりの判定: 8 の字の輪は交わり、四角は交わらない', () => {
    expect(ringSelfCrosses([[0, 0], [1, 1], [1, 0], [0, 1]])).toBe(true);
    expect(ringSelfCrosses([[0, 0], [1, 0], [1, 1], [0, 1]])).toBe(false);
    expect(segmentsCross([0, 0], [2, 2], [0, 2], [2, 0])).toBe(true);
    expect(segmentsCross([0, 0], [1, 0], [0, 1], [1, 1])).toBe(false);
  });
});

describe('OpenStreetMap の関係の外周', () => {
  const xml = `<?xml version="1.0"?><osm version="0.6">
 <node id="1" lat="0" lon="0"/><node id="2" lat="0" lon="1"/><node id="3" lat="1" lon="1"/><node id="4" lat="1" lon="0"/>
 <way id="10"><nd ref="1"/><nd ref="2"/><nd ref="3"/></way>
 <way id="11"><nd ref="1"/><nd ref="4"/><nd ref="3"/></way>
 <relation id="99" version="7" timestamp="2026-01-01T00:00:00Z">
  <member type="node" ref="1" role="admin_centre"/>
  <member type="way" ref="10" role="outer"/><member type="way" ref="11" role="outer"/>
 </relation></osm>`;

  it('outer の way を端でつなぎ（向きが逆の way は裏返す）、閉じた 1 本の輪にする', () => {
    const r = osmOuterRing(xml, 99);
    expect(r.nodeIds).toEqual(['1', '2', '3', '4']);
    expect(r.ring).toEqual([[0, 0], [1, 0], [1, 1], [0, 1]]);
    expect(r).toMatchObject({ relationId: 99, version: 7, timestamp: '2026-01-01T00:00:00Z' });
  });

  it('閉じない外周と、無い関係を断る', () => {
    expect(() => osmOuterRing(xml.replace('<nd ref="4"/><nd ref="3"/>', '<nd ref="4"/>'), 99)).toThrow();
    expect(() => osmOuterRing(xml, 98)).toThrow();
  });
});
