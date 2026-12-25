// B557: ほかの国の合体や所属変更で、無関係な国に歴史の錨を作らない。下位領域の出入りがある国にも作らない。
import { describe, expect, it } from 'vitest';

import { parentExisting } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createIdGeneratorState } from '../../domain/id-generator';
import { collectRawIds, effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { aggregate, fid, leafTile } from '../../domain/deletion/fixtures';
import { withAttributes, withParentId } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoice, INHERITANCE_SIDE, toEditProposal } from '../../domain/knife/proposal';
import { executeSplit } from '../../domain/knife/split-geometry';
import { createVertexReuseCheck } from '../../domain/vertex-reuse';
import { createLiveAddBinding, createLiveKnifeBinding } from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';
import { createBasicAttributes } from '../../domain/attributes';
import type { DomainProject } from '../../domain/persistence/index';

import { calendar, hist, merge, project, recordAt, reparent, problems, timeOf, tryMerge } from './fixtures-merge-result-series';
import { childIdsIn } from '../../domain/hierarchy/fixtures-existence';
import { recordedSliceAt } from '../../domain/hierarchy/existence';

const drawn = (id: string, name: string) => ({
  feature: withAttributes(aggregate(id), createBasicAttributes(name, 0, 1)),
  vertices: [],
});

function fixture(): DomainProject {
  const w = leafTile('W', -20, 0, 10, 10);
  const x = leafTile('X', -10, 0, 10, 10, 'Q', [w]);
  const y = leafTile('Y', 0, 0, 10, 10, 'Q', [x]);
  const u = leafTile('U', 30, 0, 10, 10);
  const v = leafTile('V', 40, 0, 10, 10, undefined, [u]);
  return project([
    hist('W', [[100, w]]),
    hist('X', [[100, x]]),
    hist('Y', [[100, y]]),
    hist('Q', [[100, drawn('Q', 'Q')], [350, drawn('Q', 'Q改名')]]),
    hist('U', [[100, u]]),
    hist('V', [[100, v]]),
  ]);
}

function historyOf(root: DomainProject, id: string) {
  return root.histories.find((h) => h.featureId === fid(id))!;
}

function childrenAt(root: DomainProject, id: string, year: number) {
  if (recordAt(root, id, year)?.feature.kind !== 'aggregate') return undefined;
  return childIdsIn(recordedSliceAt(root.histories, timeOf(year), calendar).features, fid(id)).map(String).sort();
}

describe('B557: 国の記録は、下位領域の出入りで変わらない', () => {
  it('300年にWをQへ移し、350年のQの改名を保ち、400年のUとVの合体でQの錨を増やさない', () => {
    const initial = fixture();
    expect(problems(initial)).toEqual([]);
    const before = reparent(initial, 300, ['W'], 'Q');
    expect(problems(before)).toEqual([]);
    expect(childrenAt(before, 'Q', 350)).toEqual(['W', 'X', 'Y']);
    expect(recordAt(before, 'Q', 350)?.feature.attributes.name).toBe('Q改名');
    const after = merge(before, 400, ['U', 'V']);
    expect(problems(after)).toEqual([]);
    expect(recordAt(after, 'U', 400)).toBeUndefined();
    expect(recordAt(after, 'V', 400)).toBeUndefined();
    expect(recordAt(after, 'RES1', 400)?.feature.kind).toBe('leaf');
    expect(historyOf(after, 'Q')).toEqual(historyOf(before, 'Q'));
    expect(childrenAt(after, 'Q', 400)).toEqual(['W', 'X', 'Y']);
  });
  it.each([false, true])('集約を含む合体（混在=%s）でも無関係なQを変更しない', (mixed) => {
    const before = reparent(fixture(), 300, ['W'], 'Q');
    const u = leafTile('U', 30, 0, 10, 10, 'K');
    const v = leafTile('V', 40, 0, 10, 10, mixed ? undefined : 'L', [u]);
    const grouped = project([
      ...before.histories.filter((h) => h.featureId !== fid('U') && h.featureId !== fid('V')),
      hist('U', [[100, u]]),
      hist('V', [[100, v]]),
      hist('K', [[100, drawn('K', 'K')]]),
      ...(mixed ? [] : [hist('L', [[100, drawn('L', 'L')]])]),
    ]);
    expect(problems(grouped)).toEqual([]);
    const after = merge(grouped, 400, ['K', mixed ? 'V' : 'L']);
    expect(problems(after)).toEqual([]);
    expect(childrenAt(after, 'RES1', 400)).toEqual(['U', 'V']);
    expect(recordAt(after, 'K', 400)).toBeUndefined();
    if (!mixed) expect(recordAt(after, 'L', 400)).toBeUndefined();
    expect(recordAt(after, 'U', 400)?.feature.parentId).toBe(fid('RES1'));
    expect(recordAt(after, 'V', 400)?.feature.parentId).toBe(fid('RES1'));
    expect(historyOf(after, 'Q')).toEqual(historyOf(grouped, 'Q'));
  });

  it('Q自身の子を合体しても、Qの記録は変わらず、下位領域だけが入れ替わる', () => {
    const before = reparent(fixture(), 300, ['W'], 'Q');
    const result = tryMerge(before, 400, ['X', 'Y'], 'RES', parentExisting(fid('Q')));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error('確定しなかった');
    const after = result.state;
    expect(problems(after)).toEqual([]);
    expect(childrenAt(after, 'Q', 350)).toEqual(['W', 'X', 'Y']);
    expect(childrenAt(after, 'Q', 400)).toEqual(['RES1', 'W']);
    expect(historyOf(after, 'Q')).toEqual(historyOf(before, 'Q'));
    expect(historyOf(after, 'Q').series.entries.map((e) => e.start.year)).toEqual([100, 350]);
    expect(recordAt(after, 'RES1', 400)?.feature.parentId).toBe(fid('Q'));
  });

  it('別の国への所属変更でもQの記録は変わらず、行き先の記録も変わらない', () => {
    const before = reparent(fixture(), 300, ['W'], 'Q');
    const u = leafTile('U', 30, 0, 10, 10);
    const v = leafTile('V', 40, 0, 10, 10, undefined, [u]);
    const grouped = project([
      ...before.histories.filter((h) => h.featureId !== fid('U') && h.featureId !== fid('V')),
      hist('U', [[100, { ...u, feature: withParentId(u.feature, fid('K')) }]]),
      hist('V', [[100, v]]),
      hist('K', [[100, drawn('K', 'K')]]),
    ]);
    expect(problems(grouped)).toEqual([]);
    const { features, store } = effectiveStateAt(grouped, timeOf(400), calendar);
    const built = buildAffiliationProposalForTargets(features, [fid('V')], parentExisting(fid('K')), {
      idState: createIdGeneratorState(), now: () => 0, reservedIds: collectRawIds(grouped), vertexStore: store,
    });
    expect(built.status).toBe('proposal');
    if (built.status !== 'proposal') throw new Error('所属変更が断られた');
    const after = reparent(grouped, 400, ['V'], 'K');
    expect(problems(after)).toEqual([]);
    expect(childrenAt(after, 'K', 400)).toEqual(['U', 'V']);
    expect(recordAt(after, 'V', 400)?.feature.parentId).toBe(fid('K'));
    expect(historyOf(after, 'Q')).toEqual(historyOf(grouped, 'Q'));
    expect(historyOf(after, 'K')).toEqual(historyOf(grouped, 'K'));
    expect([...built.proposal.survivedTouchedIds]).toEqual(['V']);
    expect(built.proposal.nextFeatures.find((f) => f.id === fid('Q'))).toBe(features.find((f) => f.id === fid('Q')));
  });

  it('無関係な末端の分割は従来どおり二つの面を作り、Qの記録を変更しない', () => {
    const before = reparent(fixture(), 300, ['W'], 'Q');
    const at = timeOf(400);
    const target = featuresAt(before, at).find((f) => f.id === fid('U'));
    if (target?.kind !== 'leaf') throw new Error('分割対象がない');
    const store = verticesAt(before, at);
    const line = createOpenKnifeLine([createCoordinate(35, -1), createCoordinate(35, 11)]);
    const divided = executeSplit(target, store, line);
    if (divided === undefined) throw new Error('分割できない');
    let n = 0;
    const ids = {
      getRoot: () => before,
      nextFeatureId: () => asFeatureId(`split-f-${String(++n)}`),
      nextRingId: () => asRingId(`split-r-${String(++n)}`),
      nextVertexId: () => asVertexId(`split-v-${String(++n)}`),
    };
    const split = assembleSplitProposal({
      target, store: store.byId, result: divided,
      choice: createInheritanceChoice(INHERITANCE_SIDE.A),
      nonInherited: { attributes: createBasicAttributes('new', 400, 400), color: target.color },
      ids, reusable: createVertexReuseCheck(before.histories, at, calendar, before.snapMarks),
    });
    const result = createLiveKnifeBinding(ids).startProcess(toEditProposal(split, at));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error('分割を確定できない');
    const after = result.state;
    expect(problems(after)).toEqual([]);
    expect(split.newFeatures).toHaveLength(1);
    expect(recordAt(after, 'U', 400)?.feature.kind).toBe('leaf');
    expect(recordAt(after, String(split.newFeatures[0]!.id), 400)?.feature.kind).toBe('leaf');
    expect(historyOf(after, 'Q')).toEqual(historyOf(before, 'Q'));
  });

  it('無関係な地物の追加は従来どおり確定し、Qの記録を変更しない', () => {
    const before = reparent(fixture(), 300, ['W'], 'Q');
    const tile = leafTile('N', 60, 0, 10, 10);
    let n = 0;
    const ids = {
      getRoot: () => before,
      nextFeatureId: () => asFeatureId(`add-f-${String(++n)}`),
      nextRingId: () => asRingId(`add-r-${String(++n)}`),
      nextVertexId: () => asVertexId(`add-v-${String(++n)}`),
    };
    const result = createLiveAddBinding(ids).startProcess(createEditProposal(fid('N'), timeOf(400), {
      ...tile, sharedCandidateIds: new Map(),
    }));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error('追加を確定できない');
    const after = result.state;
    expect(problems(after)).toEqual([]);
    expect(recordAt(after, 'N', 399)).toBeUndefined();
    expect(recordAt(after, 'N', 400)?.feature).toEqual(tile.feature);
    expect(historyOf(after, 'Q')).toEqual(historyOf(before, 'Q'));
  });

});
