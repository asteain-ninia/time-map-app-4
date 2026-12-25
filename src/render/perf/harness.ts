// U42 の自作性能計測ハーネスの入口（技術方針 2.14、受け入れ基準 2）。
//
// 3 つの層をつなぐ。合成地物（NFR 5.2 規模、描画ベンチマークの決定的な生成器による）、
// `PerfSampler`（実計測またはモック）、純粋な集計と判定（src/domain/perf/metrics）を組み合わせる。
// FPS（ズームとパン）、操作応答（確定までの遅延）、レンダラメモリを機械可読な {@link PerfRecord}
// として出力し、1 か所で定義したしきい値に対して判定する。このハーネスは記録だけを行う。
// レンダラの強化は対象外である（WebGL退避路は範囲外、仕様 §やらないこと）。
//
// 教訓 5.6 の適用: 合否は計測結果レコード（結果状態）で判定し、経路フラグにしない。
// 決定性（NFR 5.8）: 決定的なサンプラーとシード値を使えばレコードを再現できる。
// 実時間の FPS とメモリは実行環境によって変動する。そのため判定にはパーセンタイルを使う
// （技術方針 R5）。また、CI ではレコードを厳密な合否条件ではなく回帰指標として扱う（受け入れ基準 2:
// 記録できることが受け入れ要件）。

import type { Camera, Viewport } from '../camera';
import { measureFrame } from '../feature-benchmark';
import {
  type PerfSampler,
  type PerfRecord,
  type PerfReport,
  PERF_SCALE,
  buildReport,
  judgeFps,
  judgeResponse,
  judgeMemory,
  collectResponses,
  collectMemory,
  generateSyntheticProject,
} from '../../domain/perf/index';

import { createRealSampler } from './real-sampler';
import {
  evaluateProjectForMeasurement,
  defaultMeasurementTime,
  syntheticCalendar,
} from './project-features';

/** {@link runPerfHarness} のオプション。既定値は NFR 5.2 規模と実計測サンプラーである。 */
export interface HarnessOptions {
  readonly objectCount: number;
  readonly seed: number;
  readonly camera: Camera;
  readonly viewport: Viewport;
  /** FPS 計測（ズームとパンの区間）で採取するフレーム数。 */
  readonly fpsFrames: number;
  /** 応答計測で操作の確定を繰り返す回数（技術方針 R5）。 */
  readonly responseReps: number;
  /** メモリ読み取りの採取回数。 */
  readonly memoryReads: number;
  /**
   * 外部から渡せるサンプラー。テストでは決定的な偽のサンプラーを渡し、既定値は実計測
   * サンプラーである。
   */
  readonly sampler: PerfSampler;
}

const WORLD_VIEW: Camera = { centerLon: 0, centerLat: 0, zoom: 2 };
const DEFAULT_VIEWPORT: Viewport = { widthCss: 1280, heightCss: 720, devicePixelRatio: 1 };

export function defaultHarnessOptions(): HarnessOptions {
  return {
    objectCount: PERF_SCALE.objectCount,
    seed: 1,
    camera: WORLD_VIEW,
    viewport: DEFAULT_VIEWPORT,
    fpsFrames: 60,
    responseReps: 20,
    memoryReads: 10,
    sampler: createRealSampler(),
  };
}

/**
 * ハーネス全体を実行し、各指標（FPS、応答、メモリ）につき 1 レコードを含む機械可読な
 * {@link PerfReport} を返す。
 *
 * 計測対象は、ドメインの合成プロジェクトである（`generateSyntheticProject`、
 * NFR 5.2 規模は 5,000 オブジェクト × 平均 10 個の歴史の錨）。
 * これをある歴上点で実際の歴史の錨の解決経路に通し、ドメインから描画への変換アダプタ
 * （`evaluateProjectForMeasurement`）で描画用の地物へ変換する。
 * これが統合の接続点であり、NFR 規模における歴史の錨の次元を迂回せずに実際にたどる
 * （受け入れ基準 2）。
 *
 * FPS のフレーム処理では、それらの地物の構築と描画を実際に実行する。
 * そのためフレーム時間には、歴史の錨を持つプロジェクトの実際の描画コストが反映される。
 * 応答処理も同じ処理を 1 回の確定操作として実行する。メモリは地物を実体化した後に読み取る。
 * 3 つの指標はすべて 1 か所で定義したしきい値で判定する。
 * 各レコードには定数ではなく、実測した規模（解決済み地物数と実際の歴史の錨の平均数）を記録する
 * （受け入れ基準 2: 規模が実測と一致する機械可読レコード）。
 */
export function runPerfHarness(options: Partial<HarnessOptions> = {}): PerfReport {
  const o: HarnessOptions = { ...defaultHarnessOptions(), ...options };

  // 指定された規模で歴史の錨を持つドメインのプロジェクトを生成し、実際の解決経路を通して実際に
  // 描画する地物へ変換する。すべての地物の歴史の錨の列をここでたどる（resolveAt）ことで、
  // 歴史の錨の次元を実際に検証する。
  const project = generateSyntheticProject({ objectCount: o.objectCount, seed: o.seed });
  const scene = evaluateProjectForMeasurement(
    project,
    defaultMeasurementTime(),
    syntheticCalendar(),
  );
  const features = scene.features;

  // 各レコードに記録する規模は、定数の `PERF_SCALE` ではなく、いま計測したデータから計算する。
  // 解決済みの地物数と、プロジェクトにおける 1 地物あたりの実際の歴史の錨の平均数を使う。
  // これにより CI や回帰監視の利用側は、実際に実行した規模を読み取れる。
  const scale: PerfRecord['scale'] = scene.scale;

  // FPS: ズームとパンの区間で、各フレームが合成データの描画バッチ全体を構築および描画する際の
  // フレーム時間を採取する。これがコストの代理指標になる。
  // 本番経路と同じく clip と lod は有効にする。
  const frameTimes = o.sampler.sampleFrameTimes(() => {
    measureFrame(features, o.camera, o.viewport, { clip: true, lod: true }, 1);
  }, o.fpsFrames);

  // 操作応答（技術方針 R5: 操作確定の応答）: 1 回の確定操作として全体の構築と描画にかかる時間を
  // 繰り返し計測し、代表的なパーセンタイル値を取る。
  const responses = collectResponses(
    o.sampler,
    () => {
      measureFrame(features, o.camera, o.viewport, { clip: true, lod: true }, 1);
    },
    o.responseReps,
  );

  const memory = collectMemory(o.sampler, o.memoryReads);

  return buildReport([
    judgeFps(frameTimes, 'zoom/pan FPS (anchored synthetic project)', scale),
    judgeResponse(responses, '操作確定応答 (build+draw commit)', scale),
    judgeMemory(memory, 'レンダラ memory (anchored synthetic load)', scale),
  ]);
}
