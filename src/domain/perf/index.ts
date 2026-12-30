// 性能の測定の公開窓口。

export {
  PERF_THRESHOLDS,
  PERF_SCALE,
} from './thresholds';

export {
  fpsFromFrameTimes,
  PERF_METRIC,
  type PerfRecord,
  judgeFps,
  judgeResponse,
  judgeMemory,
  type PerfReport,
  buildReport,
} from './metrics';

export {
  type PerfSampler,
  collectResponses,
  collectMemory,
} from './adapter';

export { generateSyntheticProject } from './synthetic';
