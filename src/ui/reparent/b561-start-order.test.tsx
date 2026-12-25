// 第93キュー B561: 実際の所属変更・開始年変更の確定順を入れ替えて、地図の土地を比較する。
import { describe, expect, it } from 'vitest';
import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { asAnchorId } from '../../domain/ids';
import { featuresWithDestination } from '../../domain/affiliation/candidates';
import { parentExisting } from '../../domain/affiliation/decision';
import { gainingParentId } from '../../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { PROCESS_STATUS, createEditProposal } from '../../domain/consistency/index';
import { fid, history, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { FEATURE_KIND, isDirectDomainLeaf, withAttributes } from '../../domain/feature';
import { withName } from '../../domain/attributes';
import { createIdGeneratorState } from '../../domain/id-generator';
import { checkConsistency, manifestToProject, projectsEqual, serialize, type DomainProject } from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { getVertex } from '../../domain/vertex';
import { createLiveAffiliationBinding, createLiveEditBinding } from '../consistency-binding';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import { buildEmptyProject } from '../file-ops/save-context';
import { featuresAt, recordedFeaturesAt, verticesAt } from '../live-lookup';
import { buildChangeStartIntent } from '../property/index';

const calendar = getCalendar('gregorian');
const y = timePointYear;
const c = leafTile('C', 30, 0, 10, 10);
const d = leafTile('D', 50, 0, 10, 10);
const outsider = leafTile('E', -10, 0, 10, 10);
const base = (): DomainProject => ({ ...buildEmptyProject(), histories: [
  history('C', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
  history('D', [{ year: 1000, features: [d.feature], vertices: d.vertices }]),
  history('E', [{ year: 800, features: [outsider.feature], vertices: outsider.vertices },
    { year: 950, features: [{ ...outsider.feature, attributes: { ...outsider.feature.attributes, name: '別の地物' } }], vertices: outsider.vertices }]),
] });

function reparent(root: DomainProject): DomainProject {
  const at = y(1000);
  const decision = parentExisting(fid('D'));
  const built = buildAffiliationProposalForTargets(
    featuresWithDestination(featuresAt(root, at), recordedFeaturesAt(root, at), gainingParentId(decision)),
    [fid('C')], decision, {
      idState: createIdGeneratorState(0, 100), now: () => 1, vertexStore: verticesAt(root, at), reservedIds: collectRawIds(root),
    },
  );
  if (built.status !== 'proposal') throw new Error(built.message);
  const res = createLiveAffiliationBinding({ getRoot: () => root }).startProcess(toAffiliationEditProposal(built.proposal, at));
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`所属変更: ${res.status}`);
  return res.state;
}

function moveStart(root: DomainProject, id: string, newStart: number): DomainProject {
  const own = root.histories.find((h) => h.featureId === fid(id))!;
  const intent = buildChangeStartIntent(own.featureId, own.series.entries[0]!.anchor.id, y(newStart));
  const started = createLiveIntervalBinding({ getRoot: () => root }).start(intent);
  if (!started.ok || started.result.status !== PROCESS_STATUS.Committed) {
    throw new Error(`開始変更 ${id}→${newStart}: ${started.ok ? started.result.status : 'refused'}`);
  }
  const { command, state } = started.result;
  const undone = command.undo(state).state;
  expect(projectsEqual(undone, root)).toBe(true);
  expect(projectsEqual(command.execute(undone).state, state)).toBe(true);
  return state;
}

function view(root: DomainProject, year: number) {
  const at = y(year);
  const fs = featuresAt(root, at);
  const dc = fs.find((f) => f.parentId === fid('D') && isDirectDomainLeaf(f));
  const vs = verticesAt(root, at);
  const footprint = (feature: typeof dc) => feature?.kind === FEATURE_KIND.Leaf
    ? feature.shape.rings.flatMap((r) => r.vertexIds.map((id) => getVertex(vs, id)!.coordinate))
      .sort((a, b) => a.lon - b.lon || a.lat - b.lat)
    : null;
  return {
    d: fs.find((f) => f.id === fid('D'))?.kind ?? null,
    cParent: fs.find((f) => f.id === fid('C'))?.parentId ?? null,
    direct: dc === undefined ? [] : footprint(dc),
    land: fs.filter((f) => f.id === fid('D') || f.parentId === fid('D')).map((f) => footprint(f)).filter((f) => f !== null).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  };
}
const quiet = (root: DomainProject) => {
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  expect(checkBeforeSave(root, calendar)).toEqual([]);
};

describe('第93 B561: 開始年を古い年へ動かす順序で土地が消えない', () => {
  it.each([['C', 'D'], ['D', 'C']] as const)('%s→%s の順でも直轄領と元の土地がある', (first, second) => {
    const root = reparent(base());
    quiet(root);
    const expected = view(root, 1000);
    expect(expected.direct).toHaveLength(4);
    const next = moveStart(moveStart(root, first, 900), second, 900);
    for (const year of [900, 950, 999, 1000, 1500]) {
      const actual = view(next, year);
      expect(actual.d, `D ${year}`).toBe(FEATURE_KIND.Aggregate);
      expect(actual.cParent, `C ${year}`).toBe(fid('D'));
      expect(actual.direct, `直轄領 ${year}`).toEqual(expected.direct);
    }
    expect(view(next, 899)).toEqual(view(root, 899));
    expect(next.histories.find((h) => h.featureId === fid('E'))).toBe(root.histories.find((h) => h.featureId === fid('E')));
    quiet(next);
    const reopened = manifestToProject(serialize(next));
    quiet(reopened);
    expect(view(reopened, 950)).toEqual(view(next, 950));
  });
});

it('B561: 州が950年から居る形でも、900〜949年の一枚の面と950年以後の直轄領を同じ土地にする', () => {
  const root = reparent(base());
  const cFirst = moveStart(moveStart(root, 'C', 950), 'D', 900);
  const dFirst = moveStart(moveStart(root, 'D', 900), 'C', 950);
  for (const year of [899, 900, 949, 950, 999, 1000, 1500]) {
    expect(view(cFirst, year), `地図 ${year}`).toEqual(view(dFirst, year));
  }
  expect(view(cFirst, 900).d).toBe(FEATURE_KIND.Leaf);
  expect(view(cFirst, 950).direct).toEqual(view(root, 1000).direct);
  quiet(cFirst);
  quiet(dFirst);
});

it('B561: 元の開始年には直轄領が無い（後から始まる）なら、新しい年に作らない', () => {
  const root = reparent(base());
  const direct = featuresAt(root, y(1000)).find((f) => isDirectDomainLeaf(f))!;
  const late = moveStart(root, String(direct.id), 1100);
  const next = moveStart(moveStart(late, 'C', 900), 'D', 900);
  for (const year of [900, 999, 1000, 1099]) expect(view(next, year).direct).toEqual([]);
  expect(view(next, 1100).direct).toEqual(view(late, 1100).direct);
  expect(next.histories.find((h) => h.featureId === direct.id)).toBe(late.histories.find((h) => h.featureId === direct.id));
  quiet(next);
});

it('B561: 直轄領の後の改名した錨は同一の記録を保持し、先頭の錨の番号を保つ', () => {
  const root = reparent(base());
  const direct = featuresAt(root, y(1000)).find((f) => isDirectDomainLeaf(f))!;
  const res = createLiveEditBinding({ getRoot: () => root }).startProcess(createEditProposal(direct.id, y(1200), {
    feature: withAttributes(direct, withName(direct.attributes, '後の直轄領')), vertices: [],
  }));
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(res.status);
  const before = res.state.histories.find((h) => h.featureId === direct.id)!;
  expect(before.series.entries.map((e) => e.start.year)).toEqual([1000, 1200]);
  const next = moveStart(moveStart(res.state, 'C', 900), 'D', 900);
  const after = next.histories.find((h) => h.featureId === direct.id)!;
  expect(after.series.entries.map((e) => e.start.year)).toEqual([900, 1200]);
  expect(after.series.entries[0]!.anchor).toBe(before.series.entries[0]!.anchor);
  expect(after.series.entries[1]).toBe(before.series.entries[1]);
  expect(featuresAt(next, y(1200)).find((f) => f.id === direct.id)?.attributes.name).toBe('後の直轄領');
  quiet(next);
});

it('B561: 新しく直轄領の形が効く年に別の地物があれば通常の重なり確認に止まる', () => {
  const x = leafTile('X', 55, 0, 10, 10);
  const raw = base();
  const root = reparent({ ...raw, histories: [
    ...raw.histories, history('X', [{ year: 900, end: 1000, features: [x.feature], vertices: x.vertices }]),
  ] });
  const before = moveStart(root, 'C', 900);
  const direct = featuresAt(before, y(1000)).find(isDirectDomainLeaf)!;
  const own = before.histories.find((h) => h.featureId === fid('D'))!;
  const begun = createLiveIntervalBinding({ getRoot: () => before }).start(
    buildChangeStartIntent(own.featureId, own.series.entries[0]!.anchor.id, y(900)),
  );
  expect(begun.ok).toBe(true);
  if (!begun.ok) throw new Error('開始変更の準備を拒否');
  expect(begun.result.status).toBe(PROCESS_STATUS.ConflictsPending);
  if (begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(begun.result.status);
  expect(begun.result.conflicts.some(({ a, b, time }) =>
    [a.featureId, b.featureId].includes(fid('X')) && [a.featureId, b.featureId].includes(direct.id)
    && time.kind === 'range' && time.spans.some((span) => span.from.year === 900 && span.until?.year === 1000))).toBe(true);
  expect(view(before, 950).direct).toEqual([]);
  expect(begun.result.trialState.histories.find((h) => h.featureId === fid('X'))).toBe(before.histories.find((h) => h.featureId === fid('X')));
});

it.each([[820, 930], [900, 980], [980, 900], [830, 830]] as const)(
  'B561: 開始年がC=%i、D=%iのときも順番で全区間の土地が変わらない', (cStart, dStart) => {
    const root = reparent(base());
    const cFirst = moveStart(moveStart(root, 'C', cStart), 'D', dStart);
    const dFirst = moveStart(moveStart(root, 'D', dStart), 'C', cStart);
    for (const year of Array.from(new Set([cStart - 1, cStart, cStart + 1, dStart - 1, dStart, dStart + 1, 999, 1000, 1200]))) {
      expect(view(cFirst, year), `地図 ${year}`).toEqual(view(dFirst, year));
    }
    quiet(cFirst); quiet(dFirst);
  },
);

it('B561: 州の存続に穴があるときは、直轄領の写しを州がいる区間にだけ足す', () => {
  const root = reparent(base());
  const originalDirect = featuresAt(root, y(1000)).find(isDirectDomainLeaf)!;
  const old = root.histories.find((h) => h.featureId === fid('C'))!;
  const record = old.series.entries[0]!;
  const gapped: DomainProject = { ...root, histories: root.histories.map((h) => h !== old ? h : {
    featureId: old.featureId, series: { entries: [
      createAnchorEntry(createAnchor(asAnchorId('older-C'), record.anchor.snapshot), y(900), y(950)),
      createAnchorEntry(record.anchor, y(980)),
    ] },
  }) };
  quiet(gapped);
  const next = moveStart(gapped, 'D', 900);
  for (const year of [900, 949, 980, 999, 1000]) expect(view(next, year).direct).toEqual(view(root, 1000).direct);
  for (const year of [950, 979]) {
    const actual = view(next, year);
    expect(actual.d).toBe(FEATURE_KIND.Leaf);
    expect(actual.direct).toEqual([]);
    expect(actual.land.flat()).toHaveLength(8);
  }
  const before = root.histories.find((h) => h.featureId === originalDirect.id)!;
  const after = next.histories.find((h) => h.featureId === originalDirect.id)!;
  expect(after.series.entries.map((e) => [e.start.year, e.end?.year])).toEqual([[900, 950], [980, undefined]]);
  expect(after.series.entries[1]!.anchor).toBe(before.series.entries[0]!.anchor);
  expect(next.histories.find((h) => h.featureId === fid('C'))).toBe(gapped.histories.find((h) => h.featureId === fid('C')));
  quiet(next);
});

it('B561: 上位領域がまだ居ない年に既にある直轄領の記録は、複製せず同じ系列を使う', () => {
  const root = reparent(base());
  const direct = featuresAt(root, y(1000)).find(isDirectDomainLeaf)!;
  const old = root.histories.find((h) => h.featureId === direct.id)!;
  const prior = { ...root, histories: root.histories.map((h) => h !== old ? h : {
    featureId: old.featureId,
    series: { entries: [createAnchorEntry(old.series.entries[0]!.anchor, y(900))] },
  }) };
  quiet(prior);
  const next = moveStart(moveStart(prior, 'C', 900), 'D', 900);
  expect(view(next, 950).direct).toEqual(view(root, 1000).direct);
  expect(next.histories.find((h) => h.featureId === direct.id)).toBe(prior.histories.find((h) => h.featureId === direct.id));
  quiet(next);
});
