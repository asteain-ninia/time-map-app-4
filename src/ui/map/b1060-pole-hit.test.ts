// B1060: 保存した極の点を開き直すのではなく、現在の塗りに一致するよう面を選ぶ。
import { describe, expect, it } from 'vitest';
import { HIT_KIND } from '../../domain/selection';
import { serialize } from '../../domain/persistence';
import { buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES } from '../../render/feature-layer';
import { rendererPair } from '../../render/ledger-canvas';
import { screenToWorld, worldToScreen } from '../../render/vtransform';
import { face, oneYear, type LonLat, type RingSpec } from '../fixtures-world-circling';
import { F, issues, project, Y } from '../fixtures-vanish-shape';
import { leafAtPoint, leavesAtPointIncludingBoundary, setLeafIndexEnabledForTest } from '../live-lookup';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';
import { buildCommittedFeatures } from './committed-features';
import { drawnAreaAt, liveHitTestAt, setHitIndexEnabledForTest } from './live-hit-test';

const viewport = { widthCss: 41, heightCss: 41, devicePixelRatio: 1 };
const time = Y(1000);
const mirror = (ring: readonly LonLat[], sign: number): RingSpec =>
  ({ at: ring.map(([lon, lat]) => [lon, lat * sign]) });
const outer: readonly LonLat[] = [[10, 60], [40, 60], [25, 90]];
const aligned: readonly LonLat[] = [[10, 60], [40, 60], [40, 90], [10, 90]];
const hole: readonly LonLat[] = [[33, 80], [38, 80], [38, 85], [33, 85]];

function checkFill(sign: number, boundary: readonly LonLat[], holes: readonly (readonly LonLat[])[], example: readonly [number, number, boolean], invalidHole = false) {
  const f = face('A', mirror(boundary, sign), holes.map((h) => mirror(h, sign)));
  const root = project([oneYear(f)]);
  const saved = serialize(root);
  // 手書きの1点の極では、この穴の階層には既存の警告がある。警告も記録も直さず、現在の塗りだけを正とする。
  expect(issues(root)).toEqual(invalidHole ? ['ring-hierarchy-invalid/hole-not-contained[A]@1000'] : []);
  const drawn = buildCommittedFeatures(root, time, null, DEFAULT_DISPLAY_CONTROL).map((f) => ({ ...f, label: '' }));
  // 画素の中心を指定し、現在の塗りの形を固定する。経度の写しでも同じものを選ぶ。
  const [lon, lat, painted] = example;
  const center = { lon, lat: lat * sign };
  const mismatches: string[] = [];
  let count = 0;
  for (const turn of [-360, 0, 360]) {
    const camera = { centerLon: center.lon + turn, centerLat: center.lat, zoom: 4.23 };
    const input = { root, time, wrap: { camera, viewport } };
    const pair = rendererPair(viewport);
    pair.draw(camera, buildFeaturePrimitives(drawn, {
      camera, viewport, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod: true,
    }));
    expect(pair.plain.cells[20 * viewport.widthCss + 20]!.includes('fill:')).toBe(painted);
    expect(pair.reused.cells).toEqual(pair.plain.cells);
    for (let y = 0; y < viewport.heightCss; y += 1) for (let x = 0; x < viewport.widthCss; x += 1) {
      const pixel = pair.plain.cells[y * viewport.widthCss + x]!;
      const point = { x: x + 0.5, y: y + 0.5 };
      const pos = screenToWorld(point, camera, viewport);
      // 線の画素ではアンチエイリアスや境界の扱いがあり、この検査は塗りの内外だけを見る。
      if (pixel.includes('stroke:') || Math.abs(pos.lat) >= 90) continue;
      const expected = pixel.includes('fill:') ? F('A') : null;
      const indexed = drawnAreaAt(input, pos);
      const selected = liveHitTestAt({ ...input, point, handlesDrawn: false, toScreen: (w) => worldToScreen(w, camera, viewport) }, pos);
      const leaf = leafAtPoint(root, time, pos);
      try {
        setHitIndexEnabledForTest(false);
        setLeafIndexEnabledForTest(false);
        const scanned = drawnAreaAt(input, pos);
        const scannedLeaf = leafAtPoint(root, time, pos);
        const includingBoundary = leavesAtPointIncludingBoundary(root, time, pos);
        if (indexed !== expected || scanned !== expected || leaf !== expected || scannedLeaf !== expected ||
            (selected.kind === HIT_KIND.FeatureBody ? selected.featureId : null) !== expected ||
            (includingBoundary[0]?.featureId ?? null) !== expected) {
          mismatches.push(JSON.stringify({ pos, expected, indexed, scanned, leaf, scannedLeaf, selected, includingBoundary }));
        }
      } finally {
        setHitIndexEnabledForTest(true);
        setLeafIndexEnabledForTest(true);
      }
      count += 1;
    }
  }
  expect(count).toBeGreaterThan(1000);
  expect(mismatches.slice(0, 5)).toEqual([]);
  expect(serialize(root)).toEqual(saved);
}

it.each([1, -1])('極の1点が間引かれる縮尺でも塗りと面選択が一致する（%s）', (sign) => {
  const f = face('A', mirror([[10, 60], [40, 60], [40, 89.85], [39.9, 90], [10, 89.8]], sign));
  const root = project([oneYear(f)]);
  const saved = serialize(root);
  expect(issues(root)).toEqual([]);
  const bad: unknown[] = [];
  for (const selected of [null, F('A')]) for (const turn of [-360, 0, 360]) for (const zoom of [2, 16, 17, 32]) {
    const drawn = buildCommittedFeatures(root, time, selected, DEFAULT_DISPLAY_CONTROL).map((f) => ({ ...f, label: '' }));
    const camera = { centerLon: 39.85 + turn, centerLat: 89.9 * sign, zoom };
    const input = { root, time, activeFeature: selected, wrap: { camera, viewport } };
    const pair = rendererPair(viewport);
    pair.draw(camera, buildFeaturePrimitives(drawn, {
      camera, viewport, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod: true,
    }));
    expect(pair.reused.cells).toEqual(pair.plain.cells);
    for (let y = 0; y < viewport.heightCss; y += 1) for (let x = 0; x < viewport.widthCss; x += 1) {
      const point = { x: x + 0.5, y: y + 0.5 };
      const pos = screenToWorld(point, camera, viewport);
      const pixel = pair.plain.cells[y * viewport.widthCss + x]!;
      if (pixel.includes('stroke:') || Math.abs(pos.lat) >= 90) continue;
      const expected = pixel.includes('fill:') ? F('A') : null;
      const indexed = drawnAreaAt(input, pos);
      const clicked = liveHitTestAt({ ...input, point, handlesDrawn: false, toScreen: (w) => worldToScreen(w, camera, viewport) }, pos);
      try {
        setHitIndexEnabledForTest(false);
        const scanned = drawnAreaAt(input, pos);
        if (indexed !== expected || scanned !== expected ||
            (clicked.kind === HIT_KIND.FeatureBody ? clicked.featureId : null) !== expected) {
          bad.push({ pos, expected, indexed, scanned, clicked, camera });
        }
      } finally {
        setHitIndexEnabledForTest(true);
      }
    }
  }
  expect(bad.slice(0, 5)).toEqual([]);
  expect(serialize(root)).toEqual(saved);
});

describe.each([1, -1])('極付近の塗りと当たり判定（緯度の符号 %s）', (sign) => {
  it('極が1点の輪と、塗りの外周から出て見える穴の偶奇を同じに数える', () => {
    checkFill(sign, outer, [hole], [35, 83, true], true);
  });
  it('穴の無い1点の輪は、塗られない所を拾わない', () => {
    checkFill(sign, outer, [], [35, 83, false]);
  });
  it('極の点が2点でそろっている輪の穴は、透けたまま拾わない', () => {
    checkFill(sign, aligned, [hole], [35, 83, false]);
  });
  it('極の点が3点の輪の穴も変えない', () => {
    checkFill(sign, [[10, 60], [40, 60], [40, 90], [25, 90], [10, 90]], [hole], [35, 83, false]);
  });
  it('極を含まない輪の穴も変えない', () => {
    checkFill(sign, [[10, 60], [40, 60], [40, 88], [10, 88]], [hole], [35, 83, false]);
  });
});

it.each([1, -1])('1点極の飛び地を持っても、離れた普通の片の判定を変えない（%s）', (sign) => {
  const ordinary = mirror([[60,0],[62,0],[62,2],[61.8,2.1],[61.5,3],[60,2]], sign);
  const onePole = mirror([[10,60],[40,60],[25,90]], sign);
  const p = { lon: 61.5, lat: 2.5 * sign };
  const camera = { centerLon: p.lon, centerLat: p.lat, zoom: 2 };
  const point = worldToScreen(p, camera, viewport);
  for (const more of [[], [onePole]]) {
    const root = project([oneYear(face('A', ordinary, [], more))]);
    expect(issues(root)).toEqual([]);
    const input = { root, time, wrap: { camera, viewport } };
    expect(drawnAreaAt(input, p)).toBe(F('A'));
    expect(liveHitTestAt({ ...input, point, handlesDrawn: false, toScreen: (w) => worldToScreen(w, camera, viewport) }, p))
      .toMatchObject({ kind: HIT_KIND.FeatureBody, featureId: F('A') });
  }
});

it.each([1, -1])('警告のある孤立極片と普通片が実際に重なる場所では、塗りの偶奇を保つ（%s）', (sign) => {
  const f = face('A', mirror(outer, sign), [], [mirror([[30,77],[37,77],[37,84],[30,84]], sign)]);
  const root = project([oneYear(f)]);
  const p = { lon: 30.5, lat: 77.5 * sign };
  const camera = { centerLon: p.lon, centerLat: p.lat, zoom: 16 };
  expect(issues(root)).toContain('ring-hierarchy-invalid/enclaves-overlap[A]@1000');
  const drawn = buildCommittedFeatures(root, time, null, DEFAULT_DISPLAY_CONTROL).map((f) => ({...f, label: ''}));
  const pair = rendererPair(viewport);
  pair.draw(camera, buildFeaturePrimitives(drawn, { camera, viewport, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS }));
  expect(pair.plain.cells[20 * viewport.widthCss + 20]!.includes('fill:')).toBe(false);
  const input = { root, time, wrap: { camera, viewport } };
  expect(drawnAreaAt(input, p)).toBeNull();
  expect(leafAtPoint(root, time, p)).toBeNull();
});

it.each([1, -1])('閉じる点として同じ極の番号が繰り返されても、別の極の点とは数えない（%s）', (sign) => {
  const at: readonly LonLat[] = [[25,90],[10,60],[40,60],[25,90]];
  const f = face('A', mirror(at, sign), [mirror(hole, sign)]);
  const root = project([oneYear({ ...f, vertices: [...new Map(f.vertices.map((v) => [v.id, v])).values()] })]);
  const p = { lon: 35, lat: 83 * sign };
  const camera = { centerLon: p.lon, centerLat: p.lat, zoom: 32 };
  const drawn = buildCommittedFeatures(root, time, null, DEFAULT_DISPLAY_CONTROL).map((f) => ({...f, label: ''}));
  const pair = rendererPair(viewport);
  pair.draw(camera, buildFeaturePrimitives(drawn, { camera, viewport, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS }));
  expect(pair.plain.cells[20 * viewport.widthCss + 20]!.includes('fill:')).toBe(true);
  expect(drawnAreaAt({ root, time, wrap: { camera, viewport } }, p)).toBe(F('A'));
  expect(leafAtPoint(root, time, p)).toBe(F('A'));
});
