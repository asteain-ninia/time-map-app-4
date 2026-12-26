// 重なりの解決で削った残りが、座標を目盛りへ丸めた分の細い片だけなら、削る側の面をその年に残さない。
// 残すと、画面では見えない幅の地物が一覧と記録にだけ残る。
//
//   npx vitest run src/ui/consistency-resolution.rounding-sliver.test.tsx

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { PoleSide } from '../domain/ring';
import { applyToEnd } from '../test-support/apply-to-end';

import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { Y, hist, issues, project } from './fixtures-vanish-shape';
import { face, type LonLat } from './fixtures-world-circling';
import { featureByIdAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP } from './property/contracts';

const CUT_WEST: LonLat = [33.8604801, 41.1282423];
/** 切り口の角。斜めの辺の上の点を目盛りへ丸めたもので、辺から 1 目盛り足らず外れている。 */
const CUT_EAST: LonLat = [69.4424627, 33.182751];
const TOP: LonLat = [48, 61];

/**
 * A は 1000 年にはもとの形で、1450 年に北側の三角を S として切り離した。A の 1450 年の歴史の錨を削除すると、
 * もとの形が 1450 年にも効いて S と重なる。A を残す側に選んで解決した記録を返す。
 */
function restoreKeepingA(rest: readonly LonLat[], side: PoleSide | undefined, eastCorner: LonLat): DomainRoot {
  const before = face('A', { at: [[124, 21], [21, 44], ...rest], ...(side === undefined ? {} : { side }) });
  const after = face('A', { at: [[124, 21], eastCorner, TOP, CUT_WEST, [21, 44], ...rest], ...(side === undefined ? {} : { side }) });
  const piece = face('S', { at: [CUT_WEST, eastCorner, TOP] });
  const root = project([
    hist('A', [
      { year: 1000, features: [before.feature], vertices: before.vertices },
      { year: 1450, features: [after.feature], vertices: after.vertices },
    ]),
    hist('S', [{ year: 1450, features: [piece.feature], vertices: piece.vertices }]),
  ]);
  let n = 0;
  const binding = createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`n-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`n-r-${String((n += 1))}`),
  });
  const started = binding.start({
    featureId: asFeatureId('A'), anchorId: root.histories[0]!.series.entries[1]!.anchor.id, op: ANCHOR_INTERVAL_OP.Delete,
  });
  if (!started.ok) throw new Error(JSON.stringify(started));
  let result: ProcessResult<DomainRoot> = started.result;
  expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
  if (result.status === PROCESS_STATUS.ConflictsPending) {
    result = applyToEnd(binding, started.proposal)(result.conflicts.map(({ id }) => (
      { conflictId: id, priorityFeatureId: asFeatureId('A'), adjustFeatureId: asFeatureId('S') })));
  }
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
  return result.state;
}

describe('削った残りが丸めの細い片だけになる重なりの解決', () => {
  it.each([
    ['普通の面', [[21, 80], [124, 80]] as const, undefined],
    ['世界を一周する土地', [[-66, 41], [-162, 34]] as const, 'north' as const],
  ])('%s を残すと、切り離した面はその年から居なくなる', (_name, rest, side) => {
    const root = restoreKeepingA(rest, side, CUT_EAST);
    expect(featureByIdAt(root, Y(1450), asFeatureId('S'))).toBeUndefined();
    expect(featureByIdAt(root, Y(1450), asFeatureId('A'))).toBeDefined();
    expect(issues(root)).toEqual([]);
  });

  it.each([
    ['普通の面', [[21, 80], [124, 80]] as const, undefined],
    ['世界を一周する土地', [[-66, 41], [-162, 34]] as const, 'north' as const],
  ])('%s を残しても、丸めより幅のある残りは消さない', (_name, rest, side) => {
    // 角を辺の 0.001 度外へ出す。残りは細いが、丸めでできる幅ではない。
    const root = restoreKeepingA(rest, side, [CUT_EAST[0], CUT_EAST[1] - 0.001]);
    expect(featureByIdAt(root, Y(1450), asFeatureId('S'))).toBeDefined();
  });
});
