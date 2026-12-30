// 確定の束ねへ渡す口と、確定の結果の受け取り方。束ねそのものは読み込まない。

import {
  PROCESS_STATUS,
  type ConflictsPendingResult,
  type ProcessResult,
} from '../domain/consistency/index';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/serialize';

/**
 * 決まった書類と、呼ぶたびに 1 から数える番号を渡す口。同じ書類へ確定を重ねるときは、新しい番号が前の確定と
 * ぶつからないように `prefix` を変える。
 */
export function accessOf(root: DomainProject, prefix = 'new') {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`${prefix}-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`${prefix}-r-${String((n += 1))}`),
  };
}

/** 合体の結果に付ける番号の口。結果の地物は `RES1` から始まる。 */
export function mergeIdPorts(): ShapeToolIdPorts {
  let n = 0;
  return {
    nextFeatureId: () => asFeatureId(`RES${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
}

/** 確定した書類。確定していなければ投げる。 */
export function committed(result: ProcessResult<DomainProject>): DomainProject {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${JSON.stringify(result).slice(0, 800)}`);
  return result.state;
}

/** 重なりの解決を待つ結果。待っていなければ投げる。 */
export function paused(result: ProcessResult<DomainProject>): ConflictsPendingResult<DomainProject> {
  if (result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`重なりの確認が出ない: ${result.status}`);
  return result;
}
