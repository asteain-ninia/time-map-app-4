// U19 の性能計測用ハーネスである（NFR 5.1 / 5.2 / 5.8、受け入れ基準 5）。
//
// 合成データを使って地物の描画経路を計測する。NFR 5.2 の規模である約 5,000 件の地物を生成し、
// クリッピングの ON/OFF と LOD の ON/OFF を組み合わせた 4 パターンで、描画バッチの生成時間と
// Canvas2D 描画処理の実行時間を測る。目的は CI 上で実測 60FPS を保証することではない（実行環境に
// 依存するため）。再現可能な計測手段を提供し、最適化によってコストが変わることを示すことにある
// （受け入れ基準 5: クリッピング/LOD の有無で描画コストが変わることを計測で示す）。
// jsdom や GPU のない素の Node 環境で動かせるよう、描画先は呼び出しを記録する `FakeCanvasSurface`
// にする。
//
// `generateSyntheticFeatures` は時計や `Math.random` を使わず、シード値が同じなら結果も
// 同じになるため、計測を再現できる（NFR 5.8）。時計を読むのは `measureFrame` だけである。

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

/**
 * 合成データを再現可能にするための小さな決定的線形合同法（LCG）である。`Math.random` は使わない。
 */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    // Numerical Recipes の LCG パラメーター。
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

/**
 * `seed` から決定的に、世界全体へ分布する `count` 件の合成地物（点情報・線情報・面情報の混在）を
 * 生成する。NFR 5.2 の既定の規模は 5,000 件である。穴や飛び地の経路も計測に含めるため、
 * 面情報には穴を持たせるなど形状を意図的に分散させる（受け入れ基準 5）。
 */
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
  /** 構築処理が出力した描画要素の数である。コストの代理指標として使う（受け入れ基準 5）。 */
  readonly primitiveCount: number;
  /** `iterations` フレーム分の構築と描画にかかった実時間の平均である。単位は ms とする。 */
  readonly avgMs: number;
  /** 表示領域によるクリッピングが有効かどうかである。 */
  readonly clip: boolean;
  /** LOD が有効かどうかである。 */
  readonly lod: boolean;
}

/**
 * 指定された地物と設定で 1 フレーム分の構築と描画のコストを計測し、`iterations` 回で平均する。
 * 記録用の偽の描画先を使うため、画面なし環境で実行できる。毎回同じになる描画要素数と平均所要時間
 * （ms）を返す。
 */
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

/** 比較計測用の、クリッピングと LOD の 4 通りの組み合わせである（受け入れ基準 5）。 */
export interface BenchmarkReport {
  readonly featureCount: number;
  readonly clipOnLodOn: FrameMeasurement;
  readonly clipOnLodOff: FrameMeasurement;
  readonly clipOffLodOn: FrameMeasurement;
  readonly clipOffLodOff: FrameMeasurement;
}

/**
 * 指定したカメラと表示領域で、`features` に対してクリッピングと LOD の全 4 通りを実行する。
 * 呼び出し側（テストまたは CLI）は結果を確認し、地図の一部だけを表示したときにクリッピングで描画
 * 要素数が減ることと、縮小表示したときに LOD で 1 フレーム当たりのコストが減ることを確かめる
 * （受け入れ基準 5）。
 */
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
