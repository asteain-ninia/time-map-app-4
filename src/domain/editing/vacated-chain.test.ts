// B496: 所属変更・合体（結合）で下位領域を失って消える上位領域の、そのまた上位領域にも、下位領域の無い歴史の錨だけを
// 残さない。片付けは `parent-settle.ts` の `dropVacatedAggregates` 1 本。

import { describe, expect, it } from 'vitest';

import type { EmptiedParentPlan } from '../affiliation/emptied-parents';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../affiliation/decision';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import { existenceIndexOf, existenceIntervals, existingSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { createIdGeneratorState } from '../id-generator';
import { asRingId, asVertexId } from '../ids';
import { MERGE_LATER_ANCHORS, propertyInherit } from '../merge/decision';
import { buildMergeProposal, MERGE_STATUS, toMergeEditProposal } from '../merge/proposal';
import { neverExistingRecords } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../persistence/index';
import { collectRawIds } from '../promotion/materialize-over-time';
import { timePointYear } from '../time/time-point';
import { applyAffiliationProposal, toAffiliationEditProposal } from './apply-affiliation-proposal';
import { applyMergeProposal } from './apply-merge-proposal';
import { dropVacatedAggregates } from './parent-settle';

const Y = timePointYear;
const t = (parent?: string) => leafTile('t', 0, 0, 8, 8, parent);
const s = (parent?: string) => leafTile('s', 8, 0, 8, 8, parent, [t()]);
const project = (histories: readonly FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
});
const leaf = (id: string, specs: readonly { year: number; end?: number; tile: ReturnType<typeof leafTile> }[]): FeatureHistory =>
  history(id, specs.map(({ year, end, tile }) => ({ year, ...(end === undefined ? {} : { end }), features: [tile.feature], vertices: tile.vertices })));
const agg = (id: string, specs: readonly { year: number; end?: number; f: Feature }[]): FeatureHistory =>
  history(id, specs.map(({ year, end, f }) => ({ year, ...(end === undefined ? {} : { end }), features: [f], vertices: [] })));

/** 画面の道と同じ引き方（その年に存在する地物だけ。空で存在しない上位領域は載らない）。 */
function sliceAt(root: DomainProject, year: number) {
  const slice = existingSliceAt(root.histories, Y(year), CAL);
  return { features: slice.features, store: sliceVertexStore(slice) };
}

function reparent(root: DomainProject, year: number, targets: readonly string[], decision: ParentDecision): DomainProject {
  const { features, store } = sliceAt(root, year);
  const built = buildAffiliationProposalForTargets(features, targets.map(fid), decision, {
    idState: createIdGeneratorState(0, 1000),
    now: () => 1,
    vertexStore: store,
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error('所属変更の提案が断られた');
  return applyAffiliationProposal(root, toAffiliationEditProposal(built.proposal, Y(year)), CAL);
}

function merge(root: DomainProject, year: number, targets: readonly [string, string]): DomainProject {
  const { features, store } = sliceAt(root, year);
  let n = 0;
  const built = buildMergeProposal({
    features,
    vertices: store,
    targetIds: targets.map(fid),
    parentDecision: parentNone,
    propertyDecision: propertyInherit(fid(targets[0])),
    laterAnchors: MERGE_LATER_ANCHORS.EndAtMerge,
    ids: {
      nextFeatureId: () => fid(`m-f${String((n += 1))}`),
      nextVertexId: () => asVertexId(`m-v${String((n += 1))}`),
      nextRingId: () => asRingId(`m-r${String((n += 1))}`),
    },
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error('結合の提案が断られた');
  return applyMergeProposal(root, toMergeEditProposal(built.proposal, Y(year)), CAL);
}

const owns = (root: DomainProject, id: string): boolean => root.histories.some((h) => h.featureId === fid(id));
function expectClean(root: DomainProject): void {
  expect(neverExistingRecords(root.histories, CAL)).toEqual([]);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
}

describe('B496 消える上位領域の、そのまた上位領域', () => {
  // 連合 U は 2000 年から記録があるが、国 P がその下に入るのは 2500 年。P の下位領域は t だけ。
  const union = (extra: readonly FeatureHistory[] = [], late: readonly string[] = ['P']): DomainProject =>
    project([
      agg('U', [{ year: 2000, f: aggregate('U', []) }, { year: 2500, f: aggregate('U', late) }]),
      agg('P', [{ year: 2000, f: aggregate('P', ['t']) }, { year: 2500, f: aggregate('P', ['t'], 'U') }]),
      leaf('t', [{ year: 2000, tile: t('P') }]),
      leaf('s', [{ year: 1000, tile: s() }]),
      ...extra,
    ]);

  it.each([
    ['新しい上位領域へ', parentCreate({ name: 'N' }, parentNone)],
    ['ほかの上位領域へ', parentExisting(fid('s'))],
    ['最上位へ', parentNone],
  ])('所属変更（%s）: 確定の年より後の年に初めて存在する連合も、国と一緒に消える', (_name, decision) => {
    const root = union();
    expectClean(root);
    const after = reparent(root, 2000, ['t'], decision);
    expect(owns(after, 'P')).toBe(false);
    expect(owns(after, 'U')).toBe(false);
    expectClean(after);
  });

  it('対照: 連合に別の下位領域が居る年があれば、連合を残す', () => {
    const far = leafTile('x', 40, 0, 8, 8, 'U');
    const root = union([leaf('x', [{ year: 2500, tile: far }])], ['P', 'x']);
    expectClean(root);
    const after = reparent(root, 2000, ['t'], parentNone);
    expect(owns(after, 'P')).toBe(false);
    expect(existenceIntervals(existenceIndexOf(after.histories, CAL), fid('U'))).toEqual([{ start: Y(2500), end: null }]);
    expectClean(after);
  });

  it('対照: 前からどの年にも存在しない記録は、所属変更の片付けで消さない', () => {
    const shell = agg('E', [{ year: 0, end: 100, f: aggregate('E', []) }]);
    const after = reparent(union([shell]), 2000, ['t'], parentNone);
    expect(after.histories).toContain(shell);
  });

  // 国 N は 1500 年から記録があるが、t が入るのは 2200 年。N は 2000 年から連合 V の下。
  it.each([1, 2])('合体（結合）: 国と一緒に、その %s 段上の連合まで消える', (levels) => {
    const root = project([
      agg('N', [
        { year: 1500, f: aggregate('N', []) },
        { year: 2000, f: aggregate('N', [], 'V') },
        { year: 2200, f: aggregate('N', ['t'], 'V') },
      ]),
      agg('V', [{ year: 2000, f: levels === 1 ? aggregate('V', ['N']) : aggregate('V', ['N'], 'W') }]),
      ...(levels === 1 ? [] : [agg('W', [{ year: 2000, f: aggregate('W', ['V']) }])]),
      leaf('t', [{ year: 1000, end: 2200, tile: t() }, { year: 2200, tile: t('N') }]),
      leaf('s', [{ year: 1000, tile: s() }]),
    ]);
    expectClean(root);
    const after = merge(root, 2000, ['t', 's']);
    for (const id of ['N', 'V', 'W']) expect(owns(after, id)).toBe(false);
    expectClean(after);
  });

  it.each([
    ['対照: 記録の持ち主が 1 つなら、空の記録を落とす', false],
    ['同じ id の歴史が 2 つあるなら、どちらも落とさない', true],
  ])('%s（重複は修復の仕事）', (_name, duplicated) => {
    const twin = leaf('P', [{ year: 0, tile: leafTile('P', 40, 0, 8, 8) }]);
    const extra = duplicated ? [twin] : [];
    const before = [agg('P', [{ year: 2000, f: aggregate('P', ['t']) }]), leaf('t', [{ year: 2000, tile: t('P') }]), ...extra];
    const after = [agg('P', [{ year: 2000, f: aggregate('P', []) }]), leaf('t', [{ year: 2000, tile: t() }]), ...extra];
    const plans: readonly EmptiedParentPlan[] = [{ featureId: fid('P'), lost: [{ start: Y(2000), end: null }], emptiedAtStart: true, returns: [] }];
    const kept = dropVacatedAggregates(before, after, plans, CAL).filter((h) => h.featureId === fid('P'));
    expect(kept).toHaveLength(duplicated ? 2 : 0);
  });
});
