// 世界を一周する輪を持つ面（技術方針 §6.27）を、地図でつかむ・範囲を測る・選択中の印を出す。
//
//   npx vitest run src/ui/map/world-circling-map.test.ts

import { afterEach, describe, expect, it } from 'vitest';

import { computeHandles } from '../../domain/editing/handles';
import { withLeafShape, type Feature, type LeafFeature } from '../../domain/feature';
import { asRingId, asVertexId } from '../../domain/ids';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide } from '../../domain/ring';
import { HIT_KIND } from '../../domain/selection';
import { createVertexStore } from '../../domain/vertex';
import { DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES, buildFeaturePrimitives } from '../../render/feature-layer';
import { rendererPair } from '../../render/ledger-canvas';
import { placeName } from '../../render/name-placement';
import { screenToWorld, worldToScreen, type Camera, type Viewport } from '../../render';
import type { DomainRoot } from '../consistency-context';
import { aggOf, F, hist, leafOf, project, verts, Y } from '../fixtures-vanish-shape';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';

import { buildContextOutlinePrimitives } from './active-feature-handles';
import { buildCommittedFeatures } from './committed-features';
import { allFeaturesBoundsAt, featureBoundsAt } from './feature-bounds';
import { drawnAreaAt, liveHitTestAt, setHitIndexEnabledForTest } from './live-hit-test';

type Points = readonly (readonly [string, number, number])[];
const T = Y(1000);
const VIEWPORT: Viewport = { widthCss: 60, heightCss: 36, devicePixelRatio: 1 };
const idsOf = (points: Points) => points.map(([v]) => asVertexId(v));

function circling(id: string, points: Points, side: PoleSide, parent?: string, hole?: { readonly points: Points; readonly side?: PoleSide }): LeafFeature {
  const outer = asRingId(`r-${id}`);
  return withLeafShape(leafOf(id, points.map(([v]) => v), parent === undefined ? {} : { parent }), createShape([
    createTerritoryRing(outer, idsOf(points), undefined, side),
    ...(hole === undefined ? [] : [createHoleRing(asRingId(`h-${id}`), idsOf(hole.points), outer, hole.side)]),
  ]));
}
const box = (p: string, west: number, south: number, east: number, north: number): Points =>
  [[`${p}0`, west, south], [`${p}1`, east, south], [`${p}2`, east, north], [`${p}3`, west, north]];
const one = (feature: Feature, points: Points = []) => hist(String(feature.id), [{ year: 1000, features: [feature], vertices: verts(points) }]);

const CAP: Points = [['a0', 0, 60], ['a1', 120, 50], ['a2', -120, 55]];
const SOUTH: Points = [['s0', 170, -60]];
const HOLE: Points = [['h0', 40, 75]];
const NEAR = box('b', 170, 0, 190, 20);

/** 帯に見える北の面・南の 1 点の面・日付変更線をまたぐ普通の面。北と普通の面は集約地物 N の下位領域にもできる。 */
function world(aggregated: boolean): DomainRoot {
  const parent = aggregated ? 'N' : undefined;
  return project([
    ...(aggregated ? [one(aggOf('N'))] : []),
    one(circling('A', CAP, 'north', parent, { points: HOLE, side: 'north' }), [...CAP, ...HOLE]),
    one(circling('S', SOUTH, 'south'), SOUTH),
    one(leafOf('B', NEAR.map(([v]) => v), aggregated ? { parent: 'N' } : {}), NEAR),
  ]);
}

describe('一周の輪を持つ面をクリックする', () => {
  afterEach(() => setHitIndexEnabledForTest(true));

  it.each([[true, false], [true, true], [false, true]])('塗られた画素だけが、その面に当たる（索引 %s・集約地物 %s）', (indexed, aggregated) => {
    setHitIndexEnabledForTest(indexed);
    const root = world(aggregated);
    const features = buildCommittedFeatures(root, T, null, DEFAULT_DISPLAY_CONTROL);
    const wrong: string[] = [];
    const seen = new Set<string | null>();
    for (const camera of [
      ...[0, 90, 180, 500].map((centerLon): Camera => ({ centerLon, centerLat: 0.013, zoom: 0.19 })),
      { centerLon: 33, centerLat: 74.9, zoom: 12 },
      { centerLon: 180, centerLat: -88.8, zoom: 12 },
    ]) {
      const { plain, draw } = rendererPair(VIEWPORT);
      draw(camera, buildFeaturePrimitives(features, {
        camera, viewport: VIEWPORT, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod: false,
      }).filter((p) => p.kind === 'shape'));
      for (let y = 0; y < VIEWPORT.heightCss; y += 1) {
        for (let x = 0; x < VIEWPORT.widthCss; x += 1) {
          const at = screenToWorld({ x: x + 0.5, y: y + 0.5 }, camera, VIEWPORT);
          const hit = drawnAreaAt({ root, time: T, displayControl: DEFAULT_DISPLAY_CONTROL, wrap: { camera, viewport: VIEWPORT } }, at);
          seen.add(hit);
          if (plain.cells[y * VIEWPORT.widthCss + x]!.includes('|fill:') !== (hit !== null)) wrong.push(`${String(x)},${String(y)} ${JSON.stringify(camera)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(seen).toEqual(new Set(aggregated ? ['N', 'S', null] : ['A', 'S', 'B', null]));
  });

  it('頂点の無い所を押すと面が、頂点の上を押すと頂点が、穴の中を押すと何も選ばれない', () => {
    const root = world(false);
    const camera: Camera = { centerLon: 60, centerLat: 60, zoom: 10 };
    const press = (lon: number, lat: number) => {
      const toScreen = (p: { lon: number; lat: number }) => worldToScreen(p, camera, VIEWPORT);
      const hit = liveHitTestAt({ root, time: T, toScreen, point: toScreen({ lon, lat }), wrap: { camera, viewport: VIEWPORT } }, { lon, lat });
      return hit.kind === HIT_KIND.Empty ? hit.kind : `${hit.kind} ${String(hit.featureId)}`;
    };
    expect([press(60, 70), press(0, 60), press(60, 80), press(60, 40)])
      .toEqual([`${HIT_KIND.FeatureBody} A`, `${HIT_KIND.Vertex} A`, HIT_KIND.Empty, HIT_KIND.Empty]);
  });
});

describe('一周の輪を持つ面の名前', () => {
  it.each([['north', 89.35], ['south', -89.35]] as const)('極のすぐ近くを一周する狭い国にも、読める大きさで名前を置く（%s）', (side, lat) => {
    const points: Points = [['n0', -120, lat], ['n1', 0, lat], ['n2', 120, lat]];
    const [feature] = buildCommittedFeatures(project([one(circling('A', points, side), points)]), T, null, DEFAULT_DISPLAY_CONTROL);
    if (feature?.kind !== 'area') throw new Error('面が無い');
    const steps = placeName(feature.shape, '燕', 11 / 50);
    let step = steps.next();
    while (step.done !== true) step = steps.next();
    expect(step.value.kind).toBe('placed');
  });
});

// B726: 普通の輪の州だけで世界を一周する国。州の境が 1 本だけ、国の輪郭線として描かれていた。
describe('普通の輪の下位領域だけで世界を一周する集約地物', () => {
  const STATES = [-180, -60, 60].map((west, i) => box(`t${String(i)}`, west, -20, west + 120, 40));
  const root = project([one(aggOf('N')), ...STATES.map((points, i) => one(leafOf(`P${String(i)}`, points.map(([v]) => v), { parent: 'N' }), points))]);

  it.each([0.7, 60.7, 180.7])('輪郭線は南北の海岸線だけで、帯の全部が塗られ、クリックで選べる（中心経度 %s 度）', (centerLon) => {
    const features = buildCommittedFeatures(root, T, null, DEFAULT_DISPLAY_CONTROL);
    const camera: Camera = { centerLon, centerLat: 0.013, zoom: 0.19 };
    const { plain, draw } = rendererPair(VIEWPORT);
    draw(camera, buildFeaturePrimitives(features, {
      camera, viewport: VIEWPORT, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod: false,
    }).filter((p) => p.kind === 'shape'));
    const inland: string[] = [];
    const wrong: string[] = [];
    plain.cells.forEach((cell, i) => {
      const at = screenToWorld({ x: (i % VIEWPORT.widthCss) + 0.5, y: Math.floor(i / VIEWPORT.widthCss) + 0.5 }, camera, VIEWPORT);
      if (cell.includes('|stroke:') && at.lat > -8 && at.lat < 28) inland.push(`${at.lon.toFixed(1)},${at.lat.toFixed(1)}`);
      const land = at.lat > -20 && at.lat < 40;
      const hit = drawnAreaAt({ root, time: T, displayControl: DEFAULT_DISPLAY_CONTROL, wrap: { camera, viewport: VIEWPORT } }, at);
      if (cell.includes('|fill:') !== land || (hit === 'N') !== land) wrong.push(`${at.lon.toFixed(1)},${at.lat.toFixed(1)}`);
    });
    expect(inland).toEqual([]);
    expect(wrong).toEqual([]);
  });

  it('この地物へ移動する範囲は、経度は 1 周、緯度は帯の幅になる', () => {
    expect(featureBoundsAt(root, T, F('N'))).toEqual({ minLon: -180, maxLon: 180, minLat: -20, maxLat: 40 });
  });
});

describe('世界の全部の面', () => {
  const LAKE = box('w', 170, 20, -170, 40);
  /** 赤道より北と南。合わせると世界の全部になる。 */
  const [UPPER, LOWER]: readonly Points[] = [[['e0', 0, 0]], [['f0', 0, 0]]];
  const TILES = [-180, -60, 60].map((west, i) => box(`t${String(i)}`, west, -90, west + 120, 90));
  const cases: Record<string, { readonly root: DomainRoot; readonly id: string; readonly sea?: boolean }> = {
    '輪郭が 1 本も無い国': { root: project([one(circling('A', [], 'north'))]), id: 'A' },
    '海が普通の穴だけの国': { root: project([one(circling('A', [], 'north', undefined, { points: LAKE }), LAKE)]), id: 'A', sea: true },
    '下位領域の和が世界の全部になる集約地物': {
      root: project([one(aggOf('N')), one(circling('A', UPPER!, 'north', 'N'), UPPER), one(circling('B', LOWER!, 'south', 'N'), LOWER)]),
      id: 'N',
    },
    '普通の下位領域の和が世界の全部になる集約地物': {
      root: project([one(aggOf('N')), ...TILES.map((points, i) => one(leafOf(`P${String(i)}`, points.map(([v]) => v), { parent: 'N' }), points))]),
      id: 'N',
    },
  };

  it.each(Object.entries(cases))('%s は、極も経度 180 度も含めて、海のほかの全部が塗られ、クリックで選べる', (_, { root, id, sea = false }) => {
    const features = buildCommittedFeatures(root, T, null, DEFAULT_DISPLAY_CONTROL);
    expect(features.filter((f) => f.kind === 'area').map((f) => f.id)).toEqual([id]);
    for (const centerLon of [0.7, 180.7, 500.7]) {
      const camera: Camera = { centerLon, centerLat: 0.013, zoom: 0.19 };
      const { plain, draw } = rendererPair(VIEWPORT);
      draw(camera, buildFeaturePrimitives(features, {
        camera, viewport: VIEWPORT, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod: false,
      }).filter((p) => p.kind === 'shape'));
      const wrong: string[] = [];
      for (let y = 0; y < VIEWPORT.heightCss; y += 1) {
        for (let x = 0; x < VIEWPORT.widthCss; x += 1) {
          const at = screenToWorld({ x: x + 0.5, y: y + 0.5 }, camera, VIEWPORT);
          const lon = (((at.lon % 360) + 360) % 360);
          const land = Math.abs(at.lat) <= 90 && !(sea && lon > 170 && lon < 190 && at.lat > 20 && at.lat < 40);
          const hit = drawnAreaAt({ root, time: T, displayControl: DEFAULT_DISPLAY_CONTROL, wrap: { camera, viewport: VIEWPORT } }, at);
          const cell = plain.cells[y * VIEWPORT.widthCss + x]!;
          if (cell.includes('|fill:') !== land || (hit === id) !== land) wrong.push(`${at.lon.toFixed(1)},${at.lat.toFixed(1)} ${String(hit)} 「${cell}」`);
        }
      }
      expect(wrong).toEqual([]);
    }
    const at = (lon: number, lat: number) => drawnAreaAt({ root, time: T, displayControl: DEFAULT_DISPLAY_CONTROL }, { lon, lat });
    expect([at(0, 90), at(77, 90), at(-180, 90), at(0, -90), at(180, 0), at(-180, 0), at(0, 0)]).toEqual(Array(7).fill(id));
    expect(featureBoundsAt(root, T, F(id))).toEqual({ minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 });
    expect(allFeaturesBoundsAt(root, T)).toEqual({ minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 });
  });

  it('地図の端に枠線を引かない。海の縁には引く', () => {
    const strokes = (name: string): string[] => {
      const { root } = cases[name]!;
      const camera: Camera = { centerLon: 180.7, centerLat: 0.013, zoom: 0.19 };
      const { plain, draw } = rendererPair(VIEWPORT);
      draw(camera, buildFeaturePrimitives(buildCommittedFeatures(root, T, null, DEFAULT_DISPLAY_CONTROL), {
        camera, viewport: VIEWPORT, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod: false,
      }).filter((p) => p.kind === 'shape'));
      return plain.cells.flatMap((cell, i) => {
        if (!cell.includes('|stroke:')) return [];
        const { lat } = screenToWorld({ x: (i % VIEWPORT.widthCss) + 0.5, y: Math.floor(i / VIEWPORT.widthCss) + 0.5 }, camera, VIEWPORT);
        return lat > 12 && lat < 48 ? ['海'] : [lat.toFixed(1)];
      });
    };
    expect(strokes('輪郭が 1 本も無い国')).toEqual([]);
    expect(strokes('下位領域の和が世界の全部になる集約地物')).toEqual([]);
    expect(strokes('普通の下位領域の和が世界の全部になる集約地物')).toEqual([]);
    expect(new Set(strokes('海が普通の穴だけの国'))).toEqual(new Set(['海']));
  });

  it('頂点の印と輪郭は、海の分だけを出す', () => {
    const plain = circling('A', [], 'north');
    expect(computeHandles(plain, createVertexStore([]))).toMatchObject({ vertices: [], edges: [] });
    expect(buildContextOutlinePrimitives(plain, createVertexStore([]))).toEqual([]);
    const sea = circling('A', [], 'north', undefined, { points: LAKE });
    expect(computeHandles(sea, createVertexStore(verts(LAKE))).vertices).toHaveLength(4);
    expect(buildContextOutlinePrimitives(sea, createVertexStore(verts(LAKE)))).toHaveLength(1);
  });
});

describe('一周の輪を持つ面を、確定した地図の入口から描く', () => {
  const camera: Camera = { centerLon: 0, centerLat: 0.013, zoom: 0.19 };

  // 集約地物 N にまとまった下位領域 A と、下位領域を選んだときに枠だけで描く N は、別の経路で形を求める。S
  // は極まで塗る面で、選んだときに敷く白い線が、塗りの輪郭（極の縁）へ回り込まないことを確かめる。
  it.each([
    [false, null, ['A', 'S']],
    [false, 'A', ['A', 'S']],
    [false, 'S', ['A', 'S']],
    [true, null, ['N', 'S']],
    [true, 'A', ['A', 'N', 'S']],
    [true, 'N', ['N', 'S']],
    [true, 'S', ['N', 'S']],
  ] as const)('海岸線の輪郭が描画まで届き、極と経度の端に線を引かない（集約地物 %s・選択 %s）', (aggregated, selected, circlingIds) => {
    const features = buildCommittedFeatures(world(aggregated), T, selected === null ? null : F(selected), DEFAULT_DISPLAY_CONTROL);
    expect(features.flatMap((f) => (f.kind === 'area' && f.world !== undefined ? [f.id] : [])).sort()).toEqual(circlingIds);
    /**
     * `scale` 倍の解像度の画像に描き、画素ごとに、輪郭の線があるか・選択中の面の輪郭の下に敷く白い線があるかを返す。
     */
    const drawn = (scale: number) => {
      const viewport: Viewport = { widthCss: VIEWPORT.widthCss * scale, heightCss: VIEWPORT.heightCss * scale, devicePixelRatio: 1 };
      const scaled: Camera = { ...camera, zoom: camera.zoom * scale };
      const shapes = buildFeaturePrimitives(features, {
        camera: scaled, viewport, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod: false,
      }).filter((p) => p.kind === 'shape');
      expect(shapes.filter((p) => p.world !== undefined)).toHaveLength(circlingIds.length);
      const { plain, draw } = rendererPair(viewport);
      draw(scaled, shapes);
      const halos = new Set(shapes.flatMap((p) => (p.strokeHalo === undefined ? [] : [`stroke:${p.strokeHalo.color}`])));
      const strokes = plain.cells.map((cell) => cell.split('|').filter((mark) => mark.startsWith('stroke:')));
      return {
        viewport,
        camera: scaled,
        outline: strokes.map((marks) => marks.some((mark) => !halos.has(mark))),
        halo: strokes.map((marks) => marks.some((mark) => halos.has(mark))),
      };
    };

    // 輪郭の線。線がある緯度: 穴 75、北の海岸 50〜60、普通の面 0〜20、南の海岸 -60。画素 1 つは約 5 度。
    const coarse = drawn(1);
    const stray: string[] = [];
    for (let y = 0; y < coarse.viewport.heightCss; y += 1) {
      for (let x = 0; x < coarse.viewport.widthCss; x += 1) {
        if (!coarse.outline[y * coarse.viewport.widthCss + x]!) continue;
        const { lat } = screenToWorld({ x: x + 0.5, y: y + 0.5 }, coarse.camera, coarse.viewport);
        if (![[75, 75], [50, 60], [0, 20], [-60, -60]].some(([lo, hi]) => lat > lo! - 8 && lat < hi! + 8)) stray.push(`${String(x)},${String(y)} ${lat.toFixed(1)}`);
      }
    }
    expect(stray).toEqual([]);

    // 白い線は輪郭と同じ経路に引く。幅が 5.5px あり、上の画像では海岸線から約 14 度まで広がるので、4 倍の解像度の
    // 画像で、輪郭の線から 3 画素以内にだけあることを確認する（同じ経路なら、画素の中心どうしで 2.75 + 0.71
    // 画素以内に収まる）。
    const fine = drawn(4);
    const { widthCss: w, heightCss: h } = fine.viewport;
    const apart: string[] = [];
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (!fine.halo[y * w + x]!) continue;
        let near = false;
        for (let ny = Math.max(0, y - 3); ny <= Math.min(h - 1, y + 3) && !near; ny += 1) {
          for (let nx = Math.max(0, x - 3); nx <= Math.min(w - 1, x + 3) && !near; nx += 1) near = fine.outline[ny * w + nx]!;
        }
        if (!near) apart.push(`${String(x)},${String(y)}`);
      }
    }
    expect(apart).toEqual([]);
    expect(fine.halo.includes(true)).toBe(selected !== null);
  });

  it('入力が同じなら、選択中の下位領域の形も毎回同じ参照を渡す（毎フレーム計算し直さない）', () => {
    const root = world(true);
    const worldsOf = () => buildCommittedFeatures(root, T, F('A'), DEFAULT_DISPLAY_CONTROL)
      .flatMap((f) => (f.kind === 'area' && f.world !== undefined ? [f.world] : []));
    const first = worldsOf();
    // 選択を変えて戻しても、集約地物の形は計算し直さない。
    buildCommittedFeatures(root, T, null, DEFAULT_DISPLAY_CONTROL);
    const second = worldsOf();
    expect(first).toHaveLength(3);
    first.forEach((w, i) => expect(second[i]).toBe(w));
  });
});

describe('一周の輪を持つ面の範囲', () => {
  const whole = { minLon: -180, maxLon: 180 };

  it('経度は 1 周、緯度は塗りの端（極か、一周の穴）までになる', () => {
    expect(featureBoundsAt(world(false), T, F('A'))).toEqual({ ...whole, minLat: 50, maxLat: 75 });
    expect(featureBoundsAt(world(false), T, F('S'))).toEqual({ ...whole, minLat: -90, maxLat: -60 });
    const cap = project([one(circling('A', CAP, 'north'), CAP)]);
    expect(featureBoundsAt(cap, T, F('A'))).toEqual({ ...whole, minLat: 50, maxLat: 90 });
  });

  it('集約地物と全体表示にも入る', () => {
    expect(featureBoundsAt(world(true), T, F('N'))).toEqual({ ...whole, minLat: 0, maxLat: 75 });
    expect(allFeaturesBoundsAt(world(false), T)).toEqual({ ...whole, minLat: -90, maxLat: 75 });
  });
});

describe('一周の輪の頂点の印と輪郭', () => {
  const handlesOf = (points: Points) =>
    computeHandles(circling('A', points, 'north'), createVertexStore(verts(points)));

  it('辺の印は、海岸線の上の真ん中に置く', () => {
    expect(handlesOf([['p', 30, 60]]).edges.map((e) => e.midpoint)).toEqual([{ lon: -150, lat: 60 }]);
    // 2 点の輪の片方の辺は半周以上ある。短いほうの真ん中（経度 0 度）には線が無い。
    expect(handlesOf([['p', -50, 60], ['q', 50, 70]]).edges.map((e) => e.midpoint)).toEqual([{ lon: 0, lat: 65 }, { lon: -180, lat: 65 }]);
    expect(handlesOf([['a0', 0, 60], ['a1', 120, 50], ['a2', -120, 55]]).edges.map((e) => e.midpoint))
      .toEqual([{ lon: 60, lat: 55 }, { lon: -180, lat: 52.5 }, { lon: -60, lat: 57.5 }]);
  });

  it('輪郭は海岸線に沿って 1 周し、始点へ戻る横の線を引かない', () => {
    const outline = (points: Points) =>
      buildContextOutlinePrimitives(circling('A', points, 'north'), createVertexStore(verts(points)))
        .map((p) => (p.kind === 'line' ? p.points : []));
    expect(outline([['p', 30, 60]])).toEqual([[{ lon: 30, lat: 60 }, { lon: 390, lat: 60 }]]);
    expect(outline(CAP)).toEqual([[{ lon: 0, lat: 60 }, { lon: 120, lat: 50 }, { lon: 240, lat: 55 }, { lon: 360, lat: 60 }]]);
  });

  it('一周しなくなった輪でも、輪郭と印を出す（ドラッグの途中）', () => {
    const broken = box('a', 0, 0, 10, 10);
    expect(handlesOf(broken).edges.map((e) => e.midpoint)).toEqual([{ lon: 5, lat: 0 }, { lon: 10, lat: 5 }, { lon: 5, lat: 10 }, { lon: 0, lat: 5 }]);
    expect(buildContextOutlinePrimitives(circling('A', broken, 'north'), createVertexStore(verts(broken)))).toHaveLength(1);
  });
});
