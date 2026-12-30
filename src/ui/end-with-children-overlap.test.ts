// B1076: 下位領域ごと終わる国の下の地物を、重なりの解決で削っても、国が終わった後の年に現れないこと。国が戻る年と、
// 利用者が書いた歴史の錨の年からは、今までどおり存在すること。

import { describe, expect, it } from 'vitest';

import { parentExisting } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { setEndWithChildren } from '../domain/anchor-series';
import { createEditProposal, PROCESS_STATUS, type EditProposal, type ProcessResult } from '../domain/consistency/index';
import { fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { withLeafShape, type LeafFeature } from '../domain/feature';
import { createIdGeneratorState } from '../domain/id-generator';
import { asRingId, asVertexId } from '../domain/ids';
import { propertyInherit } from '../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../domain/merge/index';
import { checkConsistency } from '../domain/persistence/index';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { applyToEnd, type ApplyingBinding } from '../test-support/apply-to-end';
import { settle } from '../test-support/mixed-operations';
import { mergeOnScreen } from '../test-support/screen-proposals';
import {
  createLiveAddBinding, createLiveAffiliationBinding, createLiveMergeBinding, createLiveShapeEditBinding,
} from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { buildRepairRows } from './file-ops/repair-flow';
import { subtractRepairPeriods } from './file-ops/repair-overlap-subtract';
import { existsIn, issues } from './fixtures-vanish-shape';
import { existingFeaturesAt, verticesAt } from './live-lookup';
import { agg, calendar, direct, project, rec, tile, Y, type Drawn, type Histories } from './merge/fixtures-commit-merge';
import { ANCHOR_INTERVAL_OP } from './property/contracts';
import { UI_COMMAND_LABEL } from './shell/command-result';

type History = Histories[number];
const world = (...histories: readonly History[]): DomainRoot => project(histories) as DomainRoot;
/** 終わりの年 `year` に、下位領域ごと終わる印を付けた国の記録。 */
const ending = (year: number, nation: History): History => ({ ...nation, series: setEndWithChildren(nation.series, Y(year), true, calendar) });
/** 経度 `x` から幅 `width` の面。 */
const band = (id: string, x: number, width: number): Drawn => leafTile(id, x, 0, width, 10);

function access(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextFeatureId: () => fid(`new-${String((n += 1))}`),
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  };
}
/** 確定を始め、重なりを聞かれたら `keep` の面を残す。 */
function commit<S>(
  binding: ApplyingBinding<EditProposal<S>> & { readonly startProcess: (proposal: EditProposal<S>) => ProcessResult<DomainRoot> },
  proposal: EditProposal<S>, keep: readonly string[],
): DomainRoot {
  const done = settle(binding.startProcess(proposal), applyToEnd(binding, proposal), keep.map(fid), true);
  expect(done?.asked?.length).toBeGreaterThan(0);
  return done!.preview!;
}
function add(root: DomainRoot, year: number, drawn: Drawn, keep: readonly string[]): DomainRoot {
  const feature = drawn.feature as LeafFeature;
  return commit(createLiveAddBinding(access(root)),
    createEditProposal(feature.id, Y(year), { feature, vertices: drawn.vertices, sharedCandidateIds: new Map() }), keep);
}
/** 面を `drawn` の形へ動かす。 */
function reshape(root: DomainRoot, year: number, drawn: Drawn, keep: readonly string[]): DomainRoot {
  const feature = existingFeaturesAt(root, Y(year)).find((f) => f.id === drawn.feature.id) as LeafFeature;
  return commit(createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.Edit),
    createEditProposal(feature.id, Y(year), buildSnapshot({ feature, vertices: drawn.vertices })), keep);
}
function changeStart(root: DomainRoot, id: string, to: number, keep: readonly string[]): DomainRoot {
  const binding = createLiveIntervalBinding(access(root));
  const anchorId = root.histories.find((h) => h.featureId === fid(id))!.series.entries[0]!.anchor.id;
  const started = binding.start({ featureId: fid(id), anchorId, op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(to) });
  if (!started.ok) throw new Error('断られた');
  const done = settle(started.result, applyToEnd(binding, started.proposal), keep.map(fid), true);
  expect(done?.asked?.length).toBeGreaterThan(0);
  return done!.preview!;
}
function moveUnder(root: DomainRoot, year: number, id: string, parent: string, keep: readonly string[]): DomainRoot {
  const built = buildAffiliationProposalForTargets(existingFeaturesAt(root, Y(year)), [fid(id)], parentExisting(fid(parent)), {
    idState: createIdGeneratorState(0, 0), now: () => 1, reservedIds: collectRawIds(root), vertexStore: verticesAt(root, Y(year)),
  });
  if (built.status !== 'proposal') throw new Error('断られた');
  return commit(createLiveAffiliationBinding(access(root)), toAffiliationEditProposal(built.proposal, Y(year)), keep);
}
function merge(root: DomainRoot, year: number, ids: readonly string[], parent: string, keep: readonly string[]): DomainRoot {
  const mint = { ...access(root), nextFeatureId: () => fid('R') };
  const built = mergeOnScreen(root, Y(year), {
    features: existingFeaturesAt(root, Y(year)), vertices: verticesAt(root, Y(year)), targetIds: ids.map(fid),
    parentDecision: parentExisting(fid(parent)), propertyDecision: propertyInherit(fid(ids[0]!)), ids: mint,
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error('断られた');
  return commit(createLiveMergeBinding(mint), toMergeEditProposal(built.proposal, Y(year)), keep);
}

/** 2000 年に下位領域ごと終わる国 P（`returns` があれば、その年に戻る）と、削られない州 C。 */
const nation = (returns?: number): readonly History[] => [
  ending(2000, rec('P', [1000, 2000, agg('P')], ...(returns === undefined ? [] : [[returns, undefined, agg('P')] as const]))),
  rec('C', [1000, undefined, tile('C', 5, 'P')]),
];
/** P の州 X。経度 0〜10 度。 */
const X = rec('X', [1000, undefined, tile('X', 0, 'P')]);
/** 1500 年に下位領域ごと終わる国 K。 */
const K = ending(1500, rec('K', [1000, 1500, agg('K')]));
/** X と重ならない所にある、1600 年から 2100 年までの面 O。 */
const AWAY = rec('O', [1600, 2100, band('O', 100, 10)]);

/** O が X を全部覆うか、西の半分だけ覆うか。X は、全部覆われる年だけ存在しなくなる。 */
const COVERS = [['全部', 10, '1000-1600'], ['一部', 5, '1000-2000']] as const;

describe.each(COVERS)('1600〜2100 年の面を残して州を削っても、2000 年に終わった国の州は現れない: %s重なる', (_label, width, period) => {
  const O = rec('O', [1600, 2100, band('O', 0, width)]);

  it.each<[string, string, () => DomainRoot]>([
    ['所属変更', 'X', () => moveUnder(world(...nation(), K, O, rec('X', [1000, undefined, tile('X', 0, 'K')])), 1200, 'X', 'P', ['O'])],
    ['面の移動', 'X', () => reshape(world(...nation(), X, AWAY), 1600, band('O', 0, width), ['O'])],
    ['存続期間の変更', 'X', () => changeStart(world(...nation(), X, rec('O', [2050, 2100, band('O', 0, width)])), 'O', 1600, ['O'])],
    ['州の追加', 'X', () => add(world(...nation(), O), 1000, tile('X', 0, 'P'), ['O'])],
  ])('%s', (_name, id, run) => {
    const after = run();
    expect(existsIn(after, id)).toEqual([period]);
    expect(existsIn(after, 'P')).toEqual(['1000-2000']);
    expect(issues(after)).toEqual([]);
  });

  it('下位領域がその州だけの国も、一緒に終わったまま', () => {
    const after = reshape(world(
      ...nation(), rec('N', [1000, undefined, agg('N', 'P')]), rec('X', [1000, undefined, tile('X', 0, 'N')]), AWAY,
    ), 1600, band('O', 0, width), ['O']);
    expect([existsIn(after, 'X'), existsIn(after, 'N')]).toEqual([[period], [period]]);
    expect(issues(after)).toEqual([]);
  });

  it('動かした面の記録を、より新しい年から元に戻す操作でも同じ', () => {
    // D は、1500 年に解散して 2100 年に戻る国の直轄領。1600 年に動かしても、2100 年からは元の形に戻る。
    const domain = (x: number): Drawn => {
      const { feature, vertices } = leafTile('D', x, 0, width, 10);
      return { feature: withLeafShape(direct('D', 0, 'M').feature as LeafFeature, feature.shape), vertices };
    };
    const after = reshape(world(
      ...nation(), X, rec('M', [1000, 1500, agg('M')], [2100, undefined, agg('M')]),
      rec('E', [1000, 1500, tile('E', 8, 'M')], [2100, undefined, tile('E', 8, 'M')]), rec('D', [1000, undefined, domain(100)]),
    ), 1600, domain(0), ['D']);
    expect(existsIn(after, 'X')).toEqual([period]);
    expect(issues(after)).toEqual([]);
  });

  it.each([
    // 2050〜2100 年は、戻った国の州としてまた重なる。
    [2050, width === 10 ? '2100' : '2050'],
    [2200, '2200'],
  ])('国が %i 年に戻れば、州も戻る', (returns, from) => {
    const after = reshape(world(...nation(returns), X, AWAY), 1600, band('O', 0, width), ['O']);
    expect(existsIn(after, 'X')).toEqual([period, from]);
    expect(issues(after)).toEqual([]);
  });

  it('国が終わった後の年に利用者が書いた歴史の錨は、そのまま残る', () => {
    const own = rec('X', [1000, undefined, tile('X', 0, 'P')], [2150, undefined, tile('X', 0)]);
    const after = reshape(world(...nation(), own, AWAY), 1600, band('O', 0, width), ['O']);
    expect(existsIn(after, 'X')).toEqual([period, '2150']);
    const last = after.histories.find((h) => h.featureId === fid('X'))!.series.entries.at(-1)!;
    expect(last).toEqual(own.series.entries[1]);
    expect(issues(after)).toEqual([]);
  });
});

it.each([['全部', 20, '1200-1600'], ['一部', 5, '1200-2000']] as const)('合体した地物も、終わった国の下に現れない: %s重なる', (_label, width, period) => {
  // 相手の形が 2050 年に変わると、付いて動く頂点の分の歴史の錨もできる。
  for (const O of [
    rec('O', [1600, 2100, band('O', 0, width)]), rec('O', [1600, 2050, band('O', 0, width)], [2050, undefined, band('O', 0, width - 2)]),
  ]) {
    const after = merge(world(...nation(), K, rec('X', [1000, undefined, tile('X', 0, 'K')]), rec('B', [1000, undefined, tile('B', 1, 'K')]), O),
      1200, ['X', 'B'], 'P', ['O']);
    expect(existsIn(after, 'R')).toEqual([period]);
    expect(issues(after)).toEqual([]);
  }
});

it('2 つの面で全部覆われるときも、終わった国の下に現れず、残した面に余分な頂点が入らない', () => {
  const [west, east] = [leafTile('O', 0, -3, 5, 20), leafTile('Q', 5, -2, 7, 18)];
  const after = add(world(...nation(), rec('O', [1600, 2100, west]), rec('Q', [1600, 2100, east])), 1000, tile('X', 0, 'P'), ['O', 'Q']);
  expect(existsIn(after, 'X')).toEqual(['1000-1600']);
  const [entry] = after.histories.find((h) => h.featureId === fid('Q'))!.series.entries;
  expect(entry!.anchor.snapshot.features).toEqual([east.feature]);
  expect(issues(after)).toEqual([]);
});

it.each([[undefined, ['1100-2000']], [2100, ['1100-2000', '2100']]] as const)(
  '国が終わった後の年に頂点を動かす隣に接して州を追加しても、その年から現れない（国が戻る年: %s）', (returns, periods) => {
    const root = world(...nation(returns), rec('O', [1000, undefined, band('O', 10, 10)], [2050, undefined, band('O', 12, 10)]));
    const { feature, vertices } = tile('X', 0, 'P');
    const result = createLiveAddBinding(access(root)).startProcess(
      createEditProposal(feature.id, Y(1100), { feature: feature as LeafFeature, vertices, sharedCandidateIds: new Map() }));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(existsIn(result.state, 'X')).toEqual(periods);
    expect(issues(result.state)).toEqual([]);
  });

it.each([[undefined, ['1000-2000']], [2100, ['1000-2000', '2100']]] as const)(
  '開くときの修復で重なりを差し引いても、終わった国の州は現れない（国が戻る年: %s）', (returns, periods) => {
    const root = world(...nation(returns), X, rec('O', [1600, 2100, band('O', 0, 5)]));
    const rows = buildRepairRows(checkConsistency(root, calendar), { project: root, calendar });
    const result = subtractRepairPeriods(root, [{ inconsistency: rows[0]!.inconsistency, choice: { adjust: fid('X') } }], calendar);
    if (result.kind !== 'ok') throw new Error(result.reason);
    const after = result.project as DomainRoot;
    expect(existsIn(after, 'X')).toEqual(periods);
    expect(issues(after)).toEqual([]);
  });
