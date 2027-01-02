// 性能の計測の入口。合成したプロジェクトを描き、FPS・操作の応答・メモリを測って、決めたしきい値と
// 比べる。
//
// 時間とメモリは動かす環境で変わるので、CI では合否でなく、前との比較に使う。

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

/** {@link runPerfHarness} の設定。 */
export interface HarnessOptions {
  readonly objectCount: number;
  readonly seed: number;
  readonly camera: Camera;
  readonly viewport: Viewport;
  /** FPS 計測（ズームとパンの区間）で採取するフレーム数。 */
  readonly fpsFrames: number;
  /** 応答計測で操作の確定を繰り返す回数。 */
  readonly responseReps: number;
  /** メモリ読み取りの採取回数。 */
  readonly memoryReads: number;
  /** 時間とメモリを測る関数。単体テストでは、決まった値を返すものを渡す。 */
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
 * 計測を全部行い、FPS・応答・メモリの結果を返す。
 *
 * 合成したプロジェクトは地物 5,000 件、1 件に平均 10 個の歴史の錨がある。アプリと同じ方法で、
 * ある年の状態を求めてから描く。
 */
export function runPerfHarness(options: Partial<HarnessOptions> = {}): PerfReport {
  const o: HarnessOptions = { ...defaultHarnessOptions(), ...options };

  // 歴史の錨のあるプロジェクトを作り、ある年の状態にして描画用の入力に変換する。
  const project = generateSyntheticProject({ objectCount: o.objectCount, seed: o.seed });
  const scene = evaluateProjectForMeasurement(
    project,
    defaultMeasurementTime(),
    syntheticCalendar(),
  );
  const features = scene.features;

  // 記録する規模は、決めた値でなく、いま測ったデータから数える。
  const scale: PerfRecord['scale'] = scene.scale;

  // FPS。全部の地物の組み立てと描画を、フレームごとに測る。
  const frameTimes = o.sampler.sampleFrameTimes(() => {
    measureFrame(features, o.camera, o.viewport, { clip: true, lod: true }, 1);
  }, o.fpsFrames);

  // 操作の応答。1 回の確定で、全体を組み立てて描く時間を繰り返し測る。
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
