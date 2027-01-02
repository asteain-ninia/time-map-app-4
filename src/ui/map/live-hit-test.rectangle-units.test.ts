import { describe, expect, it } from 'vitest';

import { history, leafTile } from '../../domain/deletion/fixtures';
import type { DomainProject } from '../../domain/persistence';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';
import { screenToWorld, type Camera, type ScreenPoint, type Viewport } from '../../render';
import { buildEmptyProject } from '../file-ops/save-context';
import { verticesInRectangle } from './live-hit-test';

const time = timePointYear(1100);

function fixture(lon: number): { root: DomainProject; vertices: readonly Vertex[] } {
  const tile = leafTile('face', lon, 0, 4, 4);
  return {
    root: { ...buildEmptyProject(), histories: [history('face', [
      { year: 1000, features: [tile.feature], vertices: tile.vertices },
    ])] },
    vertices: tile.vertices,
  };
}

/** 独立した画素単位の全周走査。通常倍率のテストデータでは±100周より外の複製は画面に入らない。 */
function oracle(vertices: readonly Vertex[], camera: Camera, viewport: Viewport, a: ScreenPoint, b: ScreenPoint): string[] {
  const [left, right] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  return vertices.filter(v => {
    const { lon, lat } = v.coordinate;
    const y = viewport.heightCss / 2 - (lat - camera.centerLat) * camera.zoom;
    if (y < top || y > bottom) return false;
    for (let k = -100; k <= 100; k += 1) {
      const x = viewport.widthCss / 2 + ((lon + k * 360) - camera.centerLon) * camera.zoom;
      if (x >= 0 && x <= viewport.widthCss && x >= left && x <= right) return true;
    }
    return false;
  }).map(v => String(v.id)).sort();
}

function actual(root: DomainProject, camera: Camera, viewport: Viewport, a: ScreenPoint, b: ScreenPoint): string[] {
  const hit = verticesInRectangle({ root, time, wrap: { camera, viewport } },
    screenToWorld(a, camera, viewport), screenToWorld(b, camera, viewport));
  if (hit !== null) expect(hit.ownerFeatureId).toBe('face');
  return [...(hit?.vertexIds ?? [])].map(String).sort();
}

describe('矩形の周回候補は画素と度の単位をそろえる', () => {
  const viewport: Viewport = { widthCss: 800, heightCss: 600, devicePixelRatio: 1 };

  it.each([
    { lon: -180, from: { x: 60, y: 320 }, to: { x: -3140, y: 280 } },
    { lon: 176, from: { x: 740, y: 320 }, to: { x: 3940, y: 280 } },
  ])('画面外へ捕捉ドラッグを伸ばしても日付変更線側の画面内の頂点は落とさない ($lon)', ({ lon, from, to }) => {
    // 800px / 2px/度 = 400度。左右とも画面内に複製があり、矩形の中央だけが画面外に大きくはみ出す。
    const { root, vertices } = fixture(lon);
    const camera = { centerLon: 0, centerLat: 0, zoom: 2 };
    const expected = oracle(vertices, camera, viewport, from, to);
    expect(expected).toEqual(vertices.map(v => String(v.id)).sort());
    expect(actual(root, camera, viewport, from, to)).toEqual(expected);
    // 端点の順が逆でも同じ集合。
    expect(actual(root, camera, viewport, to, from)).toEqual(expected);
  });

  it('画面内の倍率・幅・周回・縁を変えて画素上の独立計算と照合する', () => {
    let cases = 0, selected = 0, empty = 0;
    // 保存経度は負側、正側、連続して180度を越える側、日付変更線にかからない対照用を含む。
    for (const lon of [-180, 176, 178, 10]) {
      const { root, vertices } = fixture(lon);
      // 0.1〜10000 は設定で許す倍率を含む。倍数は二進で正確な境界、非整数倍率も使う。
      for (const zoom of [0.1, 0.5, 1, 2, 3.25, 10, 100, 10000]) {
        for (const widthCss of [800, 1920, 4096]) {
          const vp = { widthCss, heightCss: 600, devicePixelRatio: widthCss === 1920 ? 2 : 1 };
          for (const turn of [-5, -1, 0, 3, 7]) {
            // 座標の中心を頂点近くに置き、同じ保存経度の別周の描画を調べる。
            const camera = { centerLon: lon + 2 + 360 * turn, centerLat: 2, zoom };
            const mid = widthCss / 2;
            const half = Math.min(mid, Math.max(1, 2 * zoom));
            const boxes: readonly [ScreenPoint, ScreenPoint][] = [
              [{ x: 0, y: 0 }, { x: widthCss, y: 600 }],
              [{ x: mid - half, y: 0 }, { x: mid, y: 600 }],
              [{ x: mid, y: 600 }, { x: mid + half, y: 0 }],
              [{ x: 0, y: 100 }, { x: mid, y: 299 }],
              [{ x: mid - 0.25, y: 299.75 }, { x: mid + 0.25, y: 300.25 }],
              [{ x: mid - half, y: 300 }, { x: mid + half, y: 300 }],
            ];
            for (const [a, b] of boxes) {
              const want = oracle(vertices, camera, vp, a, b);
              expect(actual(root, camera, vp, a, b),
                JSON.stringify({ lon, zoom, widthCss, turn, a, b })).toEqual(want);
              cases += 1;
              if (want.length === 0) empty += 1; else selected += 1;
            }
          }
        }
      }
    }
    expect(cases).toBe(2880);
    expect(selected).toBeGreaterThan(0);
    expect(empty).toBeGreaterThan(0);
  });

  it('画面外へのドラッグ距離、描画幅、複数周の中心、上辺・下辺で照合する', () => {
    let cases = 0;
    const mismatches: string[] = [];
    for (const lon of [-180, 176]) {
      const { root, vertices } = fixture(lon);
      for (const [zoom, widthCss] of [[2, 800], [3, 1920], [4, 1920], [8, 4096]] as const) {
        const vp = { widthCss, heightCss: 600, devicePixelRatio: 1 };
        for (const turn of [-5, 0, 7]) {
          const camera = { centerLon: 360 * turn, centerLat: 0, zoom };
          // 幅が360°以上あるので、全頂点に画面内の複製がある。
          const xs = vertices.flatMap(v => Array.from({ length: 201 }, (_, i) =>
            widthCss / 2 + (v.coordinate.lon + (i - 100) * 360 - camera.centerLon) * zoom))
            .filter(x => x >= 0 && x <= widthCss);
          for (const side of [-1, 1]) {
            const edge = side < 0 ? Math.min(...xs) : Math.max(...xs);
            const start = Math.max(0, Math.min(widthCss, edge - side * 8 * zoom));
            for (const distance of [360, 1000, 2000, 3200, 6000]) {
              for (const top of [0, 300]) {
                const a = { x: start, y: 320 }, b = { x: start + side * distance, y: top };
                const want = oracle(vertices, camera, vp, a, b);
                expect(want.length).toBeGreaterThan(0);
                const got = actual(root, camera, vp, a, b);
                if (got.join(',') !== want.join(',')) {
                  mismatches.push(JSON.stringify({ lon, zoom, widthCss, turn, side, distance, top, want, got }));
                }
                cases += 1;
              }
            }
          }
        }
      }
    }
    expect(cases).toBe(480);
    expect(mismatches, `${mismatches.length} / ${cases} mismatches; ${mismatches[0] ?? ''}`).toHaveLength(0);
  });

  it('周回入力を省いた呼び手は従来の基準・±1周だけを調べる', () => {
    const { root, vertices } = fixture(176);
    expect(verticesInRectangle({ root, time }, { lon: 175, lat: -1 }, { lon: 181, lat: 5 })?.vertexIds)
      .toEqual(new Set(vertices.map(v => v.id)));
    expect(verticesInRectangle({ root, time }, { lon: 895, lat: -1 }, { lon: 901, lat: 5 })).toBeNull();
  });
});
