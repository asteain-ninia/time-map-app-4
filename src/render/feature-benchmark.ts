// 約 5,000 件の合成した地物で、描画にかかる時間を測る。画面の外を省くか・頂点を間引くか、の
// 4 通りを比べる。60FPS が出ることを確かめるものではない。
//
// 地物は種の値だけで決まるので、同じ条件で測り直せる。時計を読むのは `measureFrame` だけ。

import { Canvas2DMapRenderer } from './canvas2d-renderer';
import type { Camera, Viewport } from './camera';
import { FakeCanvasSurface } from './fake-canvas';
import {
  type BuildOptions,
  type EvaluatedArea,
  type EvaluatedFeature,
  type FeatureStyle,
  DEFAULT_LABEL_THRESHOLDS,
  DEFAULT_SCREEN_SIZES,
  buildFeaturePrimitives,
} from './feature-layer';

/** 種の値だけで決まる乱数（線形合同法）。 */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    // 係数は Numerical Recipes のもの。
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

const DEMO_STYLE: FeatureStyle = {
  fill: '#3366cc',
  stroke: '#1a3366',
  selectedColor: '#00e5ff',
};

/** (lon, lat) を中心とする、穴のある小さな正方形の面情報 1 件を返す。 */
function squareAreaWithHole(id: string, lon: number, lat: number, r: number): EvaluatedArea {
  const outer = [
    { lon: lon - r, lat: lat - r },
    { lon: lon + r, lat: lat - r },
    { lon: lon + r, lat: lat + r },
    { lon: lon - r, lat: lat + r },
  ];
  const hr = r / 3;
  const hole = [
    { lon: lon - hr, lat: lat - hr },
    { lon: lon + hr, lat: lat - hr },
    { lon: lon + hr, lat: lat + hr },
    { lon: lon - hr, lat: lat + hr },
  ];
  return {
    kind: 'area',
    id,
    shape: [[outer, hole]],
    style: DEMO_STYLE,
    label: id,
    selected: false,
  };
}

/** 点・線・面が混ざった `count` 件の地物を、世界全体に作る。面には穴のあるものも入れる。 */
export function generateSyntheticFeatures(count = 5000, seed = 1): EvaluatedFeature[] {
  const rng = makeRng(seed);
  const out: EvaluatedFeature[] = [];
  for (let i = 0; i < count; i += 1) {
    const lon = rng() * 360 - 180;
    const lat = rng() * 180 - 90;
    const bucket = i % 3;
    if (bucket === 0) {
      out.push({
        kind: 'point',
        id: `p${i}`,
        at: { lon, lat },
        style: DEMO_STYLE,
        label: `p${i}`,
        selected: false,
      });
    } else if (bucket === 1) {
      const dx = rng() * 4 + 1;
      out.push({
        kind: 'line',
        id: `l${i}`,
        points: [
          { lon, lat },
          { lon: lon + dx, lat: lat + dx },
          { lon: lon + dx * 2, lat },
        ],
        style: DEMO_STYLE,
        label: `l${i}`,
        selected: false,
      });
    } else {
      out.push(squareAreaWithHole(`a${i}`, lon, lat, rng() * 2 + 0.5));
    }
  }
  return out;
}

/** 1 フレーム分の計測結果である。描画要素数と所要時間（ms）を持つ。 */
export interface FrameMeasurement {
  /** 構築処理が出力した描画要素の数である。コストの代理指標として使う。 */
  readonly primitiveCount: number;
  /** 1 フレームの組み立てと描画の時間の平均（ms）。 */
  readonly avgMs: number;
  /** 表示領域によるクリッピングが有効かどうかである。 */
  readonly clip: boolean;
  /** LOD が有効かどうかである。 */
  readonly lod: boolean;
}

/** 1 フレームの組み立てと描画の時間を、`iterations` 回測って平均する。 */
export function measureFrame(
  features: readonly EvaluatedFeature[],
  camera: Camera,
  viewport: Viewport,
  flags: { clip: boolean; lod: boolean },
  iterations = 5,
): FrameMeasurement {
  const surface = new FakeCanvasSurface();
  const renderer = new Canvas2DMapRenderer(surface, { camera, viewport });
  const opts: BuildOptions = {
    camera,
    viewport,
    sizes: DEFAULT_SCREEN_SIZES,
    thresholds: DEFAULT_LABEL_THRESHOLDS,
    clip: flags.clip,
    lod: flags.lod,
  };

  // 決定的な描画要素数を得るため、先に 1 回構築する。
  const primitives = buildFeaturePrimitives(features, opts);

  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    const prims = buildFeaturePrimitives(features, opts);
    renderer.drawBatch({ primitives: prims });
  }
  const elapsed = performance.now() - start;

  return {
    primitiveCount: primitives.length,
    avgMs: elapsed / Math.max(1, iterations),
    clip: flags.clip,
    lod: flags.lod,
  };
}

/** 比較計測用の、クリッピングと LOD の 4 通りの組み合わせである。 */
export interface BenchmarkReport {
  readonly featureCount: number;
  readonly clipOnLodOn: FrameMeasurement;
  readonly clipOnLodOff: FrameMeasurement;
  readonly clipOffLodOn: FrameMeasurement;
  readonly clipOffLodOff: FrameMeasurement;
}

/** 画面の外を省くか・頂点を間引くか、の 4 通りを測る。 */
export function runBenchmark(
  features: readonly EvaluatedFeature[],
  camera: Camera,
  viewport: Viewport,
  iterations = 5,
): BenchmarkReport {
  return {
    featureCount: features.length,
    clipOnLodOn: measureFrame(features, camera, viewport, { clip: true, lod: true }, iterations),
    clipOnLodOff: measureFrame(features, camera, viewport, { clip: true, lod: false }, iterations),
    clipOffLodOn: measureFrame(features, camera, viewport, { clip: false, lod: true }, iterations),
    clipOffLodOff: measureFrame(
      features,
      camera,
      viewport,
      { clip: false, lod: false },
      iterations,
    ),
  };
}
