// B1085: 国が解散している間にふつうの面として別の国へ移した直轄領を、国ごと動かす。
// 実際の所属変更・地物移動の提案とバインディング、通知、取り消し・やり直し・保存を通す。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../domain/attributes';
import { parentCreate, parentNone } from '../domain/affiliation/decision';
import { featuresWithDestination } from '../domain/affiliation/candidates';
import { gainingParentId } from '../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { resolveAt } from '../domain/anchor-series';
import { PROCESS_STATUS, REJECTION_KIND, createEditProposal, type ProcessResult } from '../domain/consistency';
import { createCoordinate } from '../domain/coordinate';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { applyEditProposal, editStayOf, reportVertexCarryForward } from '../domain/editing/apply-proposal';
import { beginDrag, EDIT_TOOL, updateDrag } from '../domain/editing/drag-session';
import { ringSelfIntersects } from '../domain/geometry/predicates';
import { isAreaFeature, isDirectDomainLeaf, referencedVertexIds } from '../domain/feature';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal as toSplitEditProposal } from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import { projectsEqual, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { defaultDirectDomainName } from '../domain/promotion/direct-domain';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { compare } from '../domain/time/normalized';
import { timePointYearMonth, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import { createVertex, getVertex } from '../domain/vertex';
import { checkVertexCoordinateInvariant } from '../domain/vertex-coordinate-invariant';
import { buildTmap } from '../shell/io/tmap';
import { loadTmapBytes } from '../shell/io/load';
import { createLiveAffiliationBinding, createLiveKnifeBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { F, Y, aggOf, calendar, hist, issues, leafOf, project, reopen, verts } from './fixtures-vanish-shape';
import { existingFeaturesAt, featuresAt, verticesAt } from './live-lookup';
import { aggregateMoveAt } from './map/aggregate-move';
import { buildEditSnapshot } from './map/edit-session-snapshot';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { createReparentBootstrap } from './tool-bootstraps';
import { applyToEnd } from '../test-support/apply-to-end';
import { splitOnScreen } from '../test-support/screen-proposals';
import { editRejectionMessage } from './ring-hierarchy-gate';
import { RING_BREAK_PHRASE_TEXT } from './strings';
import { formatTimePoint } from './timeline/time-display';

const NEW_COUNTRY = 'まとめた国';
const DAY = timePointYearMonthDay(1900, 2, 28);
const MONTH = timePointYearMonth(2050, 3);

function box(id: string, x: number, y: number, w: number, h: number, parent?: string, directDomain = false) {
  const corners = [`${id}0`, `${id}1`, `${id}2`, `${id}3`];
  const vertexBodies = verts([
    [corners[0]!, x, y], [corners[1]!, x + w, y], [corners[2]!, x + w, y + h], [corners[3]!, x, y + h],
  ]);
  const feature = leafOf(id, corners, {
    ...(parent === undefined ? {} : { parent }),
    ...(directDomain ? { directDomain: true } : {}),
  });
  return {
    feature: directDomain
      ? { ...feature, attributes: { ...feature.attributes, name: defaultDirectDomainName(`${parent!}の名`) } }
      : feature,
    vertices: vertexBodies,
  };
}

function country(id: string, end: number, returned: TimePoint | null): FeatureHistory {
  const before = hist(id, [{ year: 1000, end, features: [aggOf(id)], vertices: [] }]);
  if (returned === null) return before;
  const later = hist(id, [{ year: returned.year, features: [aggOf(id)], vertices: [] }]).series.entries[0]!;
  return { ...before, series: { entries: [...before.series.entries, { ...later, start: returned }] } };
}

type Material = {
  readonly label: string;
  readonly p: TimePoint | null;
  readonly q?: TimePoint;
  readonly withY: boolean;
  readonly twice?: boolean;
  readonly fresh: boolean;
  readonly sharing?: 'ordinary' | 'return';
  readonly hazard?: 'overlap' | 'self-cross';
};
function material(m: Material): DomainRoot {
  const d = box('D', 4, 1, 8, 6, 'P', true);
  const h = box('H', -40, -12, 7, 6, 'P');
  const yy = m.sharing !== 'ordinary' ? box('Y', 26, -12, 6, 5)
    : m.hazard === 'self-cross'
      ? { feature: leafOf('Y', ['D1', 'Y1', 'Y-notch', 'Y2', 'D2']),
          vertices: verts([['D1', 12, 1], ['Y1', 22, 1], ['Y-notch', 15, 3], ['Y2', 22, 7], ['D2', 12, 7]]) }
      : { feature: leafOf('Y', ['D1', 'Y1', 'Y2', 'D2']),
          vertices: verts([['D1', 12, 1], ['Y1', 22, 1], ['Y2', 22, 7], ['D2', 12, 7]]) };
  const histories = [
    country('P', 1700, m.p),
    hist('H', [{ year: 1000, features: [h.feature], vertices: h.vertices }]),
    hist('D', [{ year: 1000, features: [d.feature], vertices: d.vertices }]),
  ];
  if (m.withY) histories.push(hist('Y', [
    { year: 900, end: 1950, features: [yy.feature], vertices: yy.vertices },
    { year: 1950, features: [{ ...yy.feature, attributes: { ...yy.feature.attributes, name: 'Y 新しい名' } }], vertices: yy.vertices },
  ]));
  if (m.q !== undefined) {
    const e = m.sharing !== 'return' ? box('E', -9, 20, 6, 5, 'Q', true) : (() => {
      const feature = leafOf('E', ['D1', 'E1', 'E2', 'D2'], { parent: 'Q', directDomain: true });
      return { feature: { ...feature, attributes: { ...feature.attributes, name: defaultDirectDomainName('Qの名') } },
        vertices: verts([['D1', 12, 1], ['E1', 19, 1], ['E2', 19, 7], ['D2', 12, 7]]) };
    })();
    const g = box('G', -30, 20, 7, 6, 'Q');
    histories.push(country('Q', 1650, m.q),
      hist('G', [{ year: 1000, features: [g.feature], vertices: g.vertices }]),
      hist('E', [{ year: 1000, features: [e.feature], vertices: e.vertices }]));
  }
  if (m.hazard === 'overlap') {
    const z = box('Z', 21, 8, 2, 2);
    histories.push(hist('Z', [{ year: 1000, features: [z.feature], vertices: z.vertices }]));
  }
  return project(histories);
}

function at(r: DomainRoot, id: string, t: TimePoint) {
  return existingFeaturesAt(r, t).find((f) => f.id === F(id));
}
function parentAt(r: DomainRoot, id: string, t: TimePoint) {
  const f = at(r, id, t);
  if (f === undefined || !isAreaFeature(f)) throw new Error('面情報がない');
  return f.parentId;
}
function corners(r: DomainRoot, id: string, t: TimePoint): readonly (readonly [number, number])[] {
  const f = at(r, id, t);
  if (f?.kind !== 'leaf') throw new Error(`${id} が面情報として存在しない`);
  const store = verticesAt(r, t);
  return f.shape.rings.flatMap((ring) => ring.vertexIds.map((v) => {
    const { lon, lat } = getVertex(store, v)!.coordinate;
    return [lon, lat] as const;
  })).sort(([ax, ay], [bx, by]) => ax - bx || ay - by);
}
function shifted(r: DomainRoot, id: string, t: TimePoint, distance: number) {
  return corners(r, id, t).map(([x, y]) => [x + distance, y + 2 * distance]);
}
function entryAt(r: DomainRoot, id: string, t: TimePoint) {
  const h = r.histories.find((history) => history.featureId === F(id))!;
  const entry = resolveAt(h.series, t, calendar);
  if (entry.kind !== 'present') throw new Error(`${id} の記録がない`);
  return entry.entry;
}

function checkCommitted(before: DomainRoot, result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定せず: ${JSON.stringify(result).slice(0, 300)}`);
  const undone = result.command.undo(result.state).state;
  expect(projectsEqual(undone, before)).toBe(true);
  expect(projectsEqual(result.command.redo(undone).state, result.state)).toBe(true);
  expect(issues(result.state)).toEqual([]);
  return result.state;
}

function reparent(root: DomainRoot, targets: readonly string[]): DomainRoot {
  const decision = parentCreate({ name: NEW_COUNTRY }, parentNone);
  let next = 1000;
  const tool = createReparentBootstrap(() => root, () => Y(1750), (prefix) => `${prefix}${++next}`, () => ({}));
  const result = buildAffiliationProposalForTargets(
    featuresWithDestination(tool.resolveFeatures(), tool.resolveRecordedFeatures(), gainingParentId(decision)),
    targets.map(F),
    decision,
    {
      idState: createIdGeneratorState(0, 100),
      now: () => 1,
      vertexStore: verticesAt(root, Y(1750)),
      reservedIds: collectRawIds(root),
    },
  );
  if (result.status !== 'proposal') throw new Error('所属変更の提案を作れない');
  return checkCommitted(root, createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`parent-v-${++next}`),
    nextRingId: () => asRingId(`parent-r-${++next}`),
  }).startProcess(toAffiliationEditProposal(result.proposal, Y(1750))));
}

function prepareMove(root: DomainRoot, t: TimePoint, fresh: boolean, delta = { lon: 1, lat: 2 }, fixed = 0) {
  const target = featuresAt(root, t).find((f) => f.attributes.name === NEW_COUNTRY)!;
  const move = aggregateMoveAt(root, t, target.id)!;
  expect(move.plan.fixedVertexIds).toHaveLength(fixed);
  const store = verticesAt(root, t);
  let next = 0;
  const renames = new Map<VertexId, VertexId>();
  const body = [...move.plan.movingVertexIds].map((id) => {
    const { lon, lat } = getVertex(store, id)!.coordinate;
    const newId = fresh ? asVertexId(`move-${t.year}-${++next}`) : id;
    if (fresh) renames.set(id, newId);
    return createVertex(newId, createCoordinate(lon + delta.lon, lat + delta.lat));
  });
  const proposal = createEditProposal(target.id, t, {
    feature: target,
    vertices: body,
    ...(fresh ? { movedVertexRenames: renames } : {}),
  });
  const report = reportVertexCarryForward(root, proposal, calendar);
  const binding = createLiveShapeEditBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`shape-${t.year}-${++next}`),
    nextRingId: () => asRingId(`shape-ring-${t.year}-${++next}`),
  }, UI_COMMAND_LABEL.FeatureMove);
  return { binding, proposal, report };
}

function moveCountry(root: DomainRoot, t: TimePoint, fresh: boolean) {
  const { binding, proposal, report } = prepareMove(root, t, fresh);
  const state = checkCommitted(root, binding.startProcess(proposal));
  if (fresh) expect(checkVertexCoordinateInvariant(state.histories).divergences).toEqual([]);
  return { state, report };
}

function checkZip(r: DomainRoot): DomainRoot {
  const manifest = serialize(r);
  const loaded = loadTmapBytes('b1085.gimoza', buildTmap({ manifest, baseMapImage: new Uint8Array() }));
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) throw new Error('保存したファイルが開けない');
  expect(loaded.manifest).toEqual(manifest);
  const restored = reopen(r);
  expect(projectsEqual(restored, r)).toBe(true);
  expect(issues(restored)).toEqual([]);
  return restored;
}

const materials: readonly Material[] = [
  { label: '戻る D と続く普通の面', p: Y(1900), withY: true, fresh: true },
  { label: '同じ番号で動かす互換の経路', p: Y(1900), withY: true, fresh: false },
  { label: '日・月で別々に戻る D と E、続く普通の面', p: DAY, q: MONTH, withY: true, fresh: true },
  { label: '戻る時点が違う D と E、普通の面なし', p: DAY, q: MONTH, withY: false, fresh: true },
  { label: '動く地物が D だけ', p: Y(1900), withY: false, fresh: true },
  { label: '同じ時点で戻る D と E だけ', p: DAY, q: DAY, withY: false, fresh: true },
  { label: '国が戻らない対照', p: null, withY: true, fresh: true },
  { label: '保存・開き直しを挟んで 2 回動かす', p: DAY, q: MONTH, withY: true, twice: true, fresh: true },
];

describe('B1085: 国ごと動かした解散中の直轄領の記録を、戻る時点で止める（共有角なし）', () => {
  it.each(materials)('$label', (m) => {
    const start = material(m);
    expect(issues(start)).toEqual([]);
    const moved = ['D', ...(m.q === undefined ? [] : ['E']), ...(m.withY ? ['Y'] : [])];
    const before = reparent(start, moved);
    const countryId = featuresAt(before, Y(1750)).find((f) => f.attributes.name === NEW_COUNTRY)!.id;
    for (const id of moved) {
      expect(parentAt(before, id, Y(1750))).toBe(countryId);
      expect(isDirectDomainLeaf(at(before, id, Y(1750))!)).toBe(false);
    }

    const first = moveCountry(before, Y(1750), m.fresh);
    const second = m.twice ? moveCountry(checkZip(first.state), Y(1800), m.fresh) : first;
    const r = second.state;
    const ends = new Map<string, TimePoint | null>([['D', m.p], ['E', m.q ?? null], ['Y', null]]);
    const times = [
      Y(1749), Y(1750), Y(1800), Y(1899), Y(1900), timePointYearMonthDay(1900, 2, 27), DAY,
      Y(1950), timePointYearMonthDay(2050, 2, 28), MONTH, Y(3000),
    ];
    for (const id of moved) {
      const end = ends.get(id) ?? null;
      for (const t of times) {
        const afterMove = compare(t, Y(1750), calendar) >= 0;
        const stopped = end !== null && compare(t, end, calendar) >= 0;
        const distance = !afterMove || stopped ? 0 : m.twice && compare(t, Y(1800), calendar) >= 0 ? 2 : 1;
        expect(corners(r, id, t), `${id} ${JSON.stringify(t)}`).toEqual(shifted(before, id, t, distance));
        if (stopped) {
          const original = id === 'D' ? 'P' : 'Q';
          expect(parentAt(r, id, t)).toBe(F(original));
          expect(isDirectDomainLeaf(at(r, id, t)!)).toBe(true);
          expect(entryAt(r, id, t), `${id} 戻った後の錨`).toEqual(entryAt(before, id, t));
        }
      }
    }
    const expectedReport = { anchorCount: m.withY ? 1 : 0, firstStart: m.withY ? Y(1950) : null };
    expect(first.report).toEqual(expectedReport);
    expect(second.report).toEqual(expectedReport);
    if (m.withY) {
      expect(at(r, 'Y', Y(1950))?.attributes.name).toBe('Y 新しい名');
      expect(parentAt(r, 'Y', Y(3000))).toBe(countryId);
    }
    for (const id of ['H', ...(m.q === undefined ? [] : ['G'])]) {
      expect(r.histories.find((h) => h.featureId === F(id))).toEqual(before.histories.find((h) => h.featureId === F(id)));
    }
    if (m.fresh) checkZip(r);
  });
});

// 2026-12-30 の裁定（国を動かす場合、国の外にいる隣と共有する角は元の位置）。
describe('B1085: 戻る直轄領との共有辺は元の位置へ、国の側だけの角は動いた位置へ', () => {
  const cases: readonly Material[] = [
    { label: 'D と続く普通の Y', p: DAY, withY: true, fresh: true, sharing: 'ordinary' },
    { label: 'D と異なる月に戻る E', p: DAY, q: MONTH, withY: false, fresh: true, sharing: 'return' },
    { label: 'D と同じ日に戻る E', p: DAY, q: DAY, withY: false, fresh: true, sharing: 'return' },
    { label: 'D と Y を再び動かす', p: DAY, withY: true, twice: true, fresh: true, sharing: 'ordinary' },
  ];
  it.each(cases)('$label', (m) => {
    const initial = material(m);
    expect(issues(initial)).toEqual([]);
    const companion = m.sharing === 'ordinary' ? 'Y' : 'E';
    const before = reparent(initial, ['D', companion]);
    const first = moveCountry(before, Y(1750), true);
    const second = m.twice ? moveCountry(checkZip(first.state), Y(1800), true) : first;
    const r = second.state;
    const distance = m.twice ? 2 : 1;
    const companionX = m.withY ? 22 : 19;
    expect(corners(r, 'D', Y(1800))).toEqual(shifted(before, 'D', Y(1800), distance));
    expect(corners(r, companion, Y(1800))).toEqual(shifted(before, companion, Y(1800), distance));
    for (const t of [DAY, Y(1950), MONTH, Y(3000)]) {
      expect(entryAt(r, 'D', t)).toEqual(entryAt(before, 'D', t));
      expect(corners(r, 'D', t)).toEqual(corners(before, 'D', t));
      const returned = m.q !== undefined && compare(t, m.q, calendar) >= 0;
      if (returned) {
        expect(entryAt(r, companion, t)).toEqual(entryAt(before, companion, t));
        expect(corners(r, companion, t)).toEqual(corners(before, companion, t));
      } else {
        expect(corners(r, companion, t)).toEqual([
          [12, 1], [12, 7], [companionX + distance, 1 + 2 * distance], [companionX + distance, 7 + 2 * distance],
        ]);
      }
      const neighbour = at(r, companion, t);
      if (neighbour?.kind !== 'leaf') throw new Error('隣の面が無い');
      expect(neighbour.shape.rings[0]!.vertexIds).toContain(asVertexId('D1'));
      expect(neighbour.shape.rings[0]!.vertexIds).toContain(asVertexId('D2'));
    }
    const expectedReport = { anchorCount: m.withY ? 1 : 0, firstStart: m.withY ? Y(1950) : null };
    expect(first.report).toEqual(expectedReport);
    // 1 回目に共有辺を戻すためにできた Y の 1900 年の錨にも、2 回目に動かした Y 私有角は引き継ぐ。
    if (m.twice) {
      expect(entryAt(first.state, companion, DAY).start).toEqual(DAY);
      for (const t of [DAY, Y(1950)]) {
        const entry = entryAt(r, companion, t);
        expect(entry.start).toEqual(t);
        const own = entry.anchor.snapshot.features.find(f => f.id === F(companion));
        if (own?.kind !== 'leaf') throw new Error('面の歴史の錨がない');
        const ids = own.shape.rings[0]!.vertexIds;
        const store = entry.anchor.snapshot.vertices;
        expect(ids).toContain(asVertexId('D1'));
        expect(ids).toContain(asVertexId('D2'));
        const coordinate = (id: VertexId) => {
          const { lon, lat } = getVertex(store, id)!.coordinate;
          return [lon, lat];
        };
        expect(coordinate(asVertexId('D1'))).toEqual([12, 1]);
        expect(coordinate(asVertexId('D2'))).toEqual([12, 7]);
        expect(ids.filter(id => id !== asVertexId('D1') && id !== asVertexId('D2')).map(coordinate).sort((a,b) => a[1]! - b[1]!))
          .toEqual([[24, 5], [24, 11]]);
        expect(entryAt(r, 'D', t)).toEqual(entryAt(before, 'D', t));
      }
    }
    expect(second.report).toEqual(m.twice ? { anchorCount: 2, firstStart: DAY } : expectedReport);
    checkZip(r);
  });

  it('戻る年にだけ新しい重なりが生じたら、確定せずその年の競合解決を求める', () => {
    const initial = material({ label: 'overlap', p: DAY, withY: true, fresh: true, sharing: 'ordinary', hazard: 'overlap' });
    expect(issues(initial)).toEqual([]);
    const before = reparent(initial, ['D', 'Y']);
    const original = serialize(before);
    // Y の元の面 (12,1)-(22,7)、平行移動後 (22,11)-(32,17) のどちらにも Z (21,8)-(23,10) はない。
    // 1900-02-28 に共有する左辺が戻ると、Y は斜めに伸び、Z を覆う。確定の既存の重なり検査に委ねる。
    const { binding, proposal } = prepareMove(before, Y(1750), true, { lon: 10, lat: 10 });
    const result = binding.startProcess(proposal);
    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (result.status !== PROCESS_STATUS.ConflictsPending) throw new Error('重なりの板が出ない');
    expect(result.conflicts).toHaveLength(1);
    const conflict = result.conflicts[0]!;
    expect([conflict.a.featureId, conflict.b.featureId].sort()).toEqual([F('Y'), F('Z')]);
    expect(conflict.time).toMatchObject({ kind: 'range', from: DAY });
    expect(entryAt(result.trialState, 'D', DAY)).toEqual(entryAt(before, 'D', DAY));
    expect(serialize(before)).toEqual(original);
    const resolved = applyToEnd(binding, proposal)([{
      conflictId: conflict.id, priorityFeatureId: F('Z'), adjustFeatureId: F('Y'),
    }]);
    const r = checkCommitted(before, resolved);
    expect(entryAt(r, 'D', DAY)).toEqual(entryAt(before, 'D', DAY));
    expect(entryAt(r, 'Z', DAY)).toEqual(entryAt(before, 'Z', DAY));
    checkZip(r);
  });

  it('戻る年にだけ輪郭が自己交差したら、既存の形の検査で断る', () => {
    const initial = material({ label: 'self-cross', p: DAY, withY: true, fresh: true, sharing: 'ordinary', hazard: 'self-cross' });
    expect(issues(initial)).toEqual([]);
    const before = reparent(initial, ['D', 'Y']);
    const original = serialize(before);
    // Y の私有角 (22,1),(15,3),(22,7) を真北へ 8 度動かす。D が戻るまでは五角形全体が移動する。
    // 左の共有辺だけ戻ると、(22,9)-(15,11) と (22,15)-(12,7) が交差する。D とは面積で重ならない。
    const { binding, proposal } = prepareMove(before, Y(1750), true, { lon: 0, lat: 8 });
    const trial = applyEditProposal(before, proposal, calendar);
    const crosses = (time: TimePoint) => {
      const f = at(trial, 'Y', time);
      if (f?.kind !== 'leaf') throw new Error('Y の形がない');
      const store = verticesAt(trial, time);
      return ringSelfIntersects(f.shape.rings[0]!.vertexIds.map(v => getVertex(store, v)!.coordinate));
    };
    expect(crosses(Y(1750))).toBe(false);
    expect(crosses(timePointYearMonthDay(1900, 2, 27))).toBe(false);
    expect(crosses(DAY)).toBe(true);
    const result = binding.startProcess(proposal);
    expect(result).toMatchObject({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation });
    if (result.status !== PROCESS_STATUS.Rejected) throw new Error('自己交差を断らない');
    expect(editRejectionMessage(result)).toContain(RING_BREAK_PHRASE_TEXT.selfCross);
    expect(editRejectionMessage(result)).toContain(formatTimePoint(DAY));
    expect(serialize(before)).toEqual(original);
  });
});

it('B1085 の直しは単体の面の移動には及ばない: 共有角は隣でも一緒に動く', () => {
  const d = leafOf('D', ['D0', 'D1', 'D2', 'D3']);
  const y = leafOf('Y', ['D1', 'Y1', 'Y2', 'D2']);
  const before = project([
    hist('D', [{ year: 1000, features: [d], vertices: verts([['D0', 4, 1], ['D1', 12, 1], ['D2', 12, 7], ['D3', 4, 7]]) }]),
    hist('Y', [{ year: 1000, features: [y], vertices: verts([['D1', 12, 1], ['Y1', 22, 1], ['Y2', 22, 7], ['D2', 12, 7]]) }]),
  ]);
  const time = Y(1900);
  const renames = new Map(referencedVertexIds(y).map((v) => [v, asVertexId(`single-move-${v}`)]));
  const session = updateDrag(beginDrag({ tool: EDIT_TOOL.FeatureMove, featureId: y.id, movedVertexRenames: renames },
    createCoordinate(17, 4)), { preview: createCoordinate(18, 6) });
  const proposal = createEditProposal(y.id, time, buildEditSnapshot({ getRoot: () => before, getTime: () => time }, session));
  let next = 0;
  const binding = createLiveShapeEditBinding({
    getRoot: () => before,
    nextVertexId: () => asVertexId(`single-v-${++next}`),
    nextRingId: () => asRingId(`single-r-${++next}`),
  }, UI_COMMAND_LABEL.FeatureMove);
  const after = checkCommitted(before, binding.startProcess(proposal));
  expect(corners(after, 'D', time)).toEqual([[4, 1], [4, 7], [13, 3], [13, 9]]);
  expect(corners(after, 'Y', time)).toEqual([[13, 3], [13, 9], [23, 3], [23, 9]]);
  expect(corners(after, 'D', Y(1899))).toEqual(corners(before, 'D', Y(1899)));
  expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
});

// 戻った後に初めて引用する、動かす国の角の番号も戻る時点で止める。
function laterSharedMaterial(kind: 'split' | 'return' | 'later'): DomainRoot {
  const d = box('D', 4, 0, 8, 4, 'P', true);
  const h = box('H', -40, -12, 7, 6, 'P');
  const y = kind === 'split'
    ? { feature: leafOf('Y', ['D1', 'Y1', 'Y2', 'D2']), vertices: verts([['D1', 12, 0], ['Y1', 22, 0], ['Y2', 22, 4], ['D2', 12, 4]]) }
    : box('Y', 16, 0, 8, 4);
  const laterD = { ...d.feature, shape: leafOf('D', ['D0', 'Y0', 'Y3', 'D3']).shape };
  return project([
    country('P', 1700, Y(1900)),
    hist('H', [{ year: 1000, features: [h.feature], vertices: h.vertices }]),
    hist('D', [
      { year: 1000, features: [d.feature], vertices: d.vertices },
      ...(kind === 'split' ? [] : [{
        year: kind === 'return' ? 1900 : 2100,
        features: [laterD], vertices: verts([['D0', 4, 0], ['Y0', 16, 0], ['Y3', 16, 4], ['D3', 4, 4]]),
      }]),
    ]),
    hist('Y', [{ year: 1000, features: [y.feature], vertices: y.vertices }]),
  ]);
}

function splitSource(root: DomainRoot): { state: DomainRoot; piece: string } {
  const t = Y(1750);
  const target = at(root, 'D', t);
  if (target?.kind !== 'leaf') throw new Error('分割元がない');
  const store = verticesAt(root, t);
  const result = executeSplit(target, store, createOpenKnifeLine([createCoordinate(8, -1), createCoordinate(8, 5)]));
  if (result === undefined) throw new Error('分割できない');
  const left = result.pieces.findIndex((p) => p.area.flat(2).some((v) => v.lon < 8));
  expect(left).toBeGreaterThanOrEqual(0);
  let next = 0;
  const ids = {
    nextFeatureId: () => asFeatureId('A'),
    nextVertexId: () => asVertexId(`split-v-${++next}`),
    nextRingId: () => asRingId(`split-r-${++next}`),
  };
  const proposal = splitOnScreen(root, t, {
    target, store: store.byId, result,
    choice: createInheritanceChoiceAt(left),
    nonInherited: { attributes: createBasicAttributes('分割片', 0, 1), color: target.color },
    ids,
  });
  const state = checkCommitted(root, createLiveKnifeBinding({ getRoot: () => root, ...ids }).startProcess(toSplitEditProposal(proposal, t)));
  expect(corners(state, 'A', t)).toEqual([[8, 0], [8, 4], [12, 0], [12, 4]]);
  expect(corners(state, 'D', t)).toEqual([[4, 0], [4, 4], [8, 0], [8, 4]]);
  return { state, piece: 'A' };
}

describe('B1085: 戻った年の番号と、それより新しい錨が持つ共有角を保つ', () => {
  it.each([false, true])('実分割した片と隣を国へ移す（新番号=%s）', (fresh) => {
    const initial = laterSharedMaterial('split');
    expect(issues(initial)).toEqual([]);
    const divided = splitSource(initial);
    const before = reparent(divided.state, ['D', divided.piece, 'Y']);
    const { state } = moveCountry(before, Y(1750), fresh);
    for (const t of [Y(1900), Y(2000)]) {
      expect(entryAt(state, 'D', t)).toEqual(entryAt(before, 'D', t));
      expect(corners(state, 'D', t)).toEqual(corners(before, 'D', t));
      expect(corners(state, 'Y', t)).toEqual([[12, 0], [12, 4], [23, 2], [23, 6]]);
    }
    checkZip(state);
  });

  it.each([false, true])('戻る年から初めて隣の番号を引用する（新番号=%s）', (fresh) => {
    const initial = laterSharedMaterial('return');
    expect(issues(initial)).toEqual([]);
    const before = reparent(initial, ['D', 'Y']);
    const { state } = moveCountry(before, Y(1750), fresh);
    for (const t of [Y(1900), Y(2000)]) {
      expect(entryAt(state, 'D', t)).toEqual(entryAt(before, 'D', t));
      expect(corners(state, 'D', t)).toEqual(corners(before, 'D', t));
      expect(corners(state, 'Y', t)).toEqual([[16, 0], [16, 4], [25, 2], [25, 6]]);
    }
    checkZip(state);
  });

  it('分割元を移動の対象に含めず、戻る年の番号で見分けられる片だけを動かす', () => {
    const divided = splitSource(laterSharedMaterial('split'));
    const before = reparent(divided.state, [divided.piece, 'Y']);
    const { binding, proposal } = prepareMove(before, Y(1750), true, { lon: 1, lat: 2 }, 2);
    const state = checkCommitted(before, binding.startProcess(proposal));
    expect(corners(state, divided.piece, Y(1750))).toEqual([[8, 0], [8, 4], [13, 2], [13, 6]]);
    expect(entryAt(state, 'D', Y(1900))).toEqual(entryAt(before, 'D', Y(1900)));
    expect(corners(state, 'Y', Y(1900))).toEqual([[12, 0], [12, 4], [23, 2], [23, 6]]);
    checkZip(state);
  });

  it('戻る年より新しい錨で初めて共有する角を、保存後に再び動かしても保つ', () => {
    const initial = laterSharedMaterial('later');
    expect(issues(initial)).toEqual([]);
    const before = reparent(initial, ['D', 'Y']);
    const first = moveCountry(before, Y(1750), true).state;
    const state = moveCountry(checkZip(first), Y(1800), true).state;
    for (const t of [Y(1900), Y(2000), Y(2100), Y(2200)]) {
      expect(entryAt(state, 'D', t)).toEqual(entryAt(before, 'D', t));
      expect(corners(state, 'D', t)).toEqual(corners(before, 'D', t));
      expect(corners(state, 'Y', t)).toEqual(compare(t, Y(2100), calendar) < 0
        ? shifted(before, 'Y', t, 2) : [[16, 0], [16, 4], [26, 4], [26, 8]]);
    }
    checkZip(state);
  });
});

it('B1085: 戻る錨の頂点番号から、間の移動による付け替えを逆にたどる', () => {
  const initial = laterSharedMaterial('return');
  const t = Y(1800);
  const y = at(initial, 'Y', t);
  if (y?.kind !== 'leaf') throw new Error('隣の面情報がない');
  const oldId = asVertexId('Y0');
  const newId = asVertexId('Y0-renamed');
  const proposal = createEditProposal(y.id, t, {
    feature: y, vertices: [createVertex(newId, createCoordinate(16.5, 0))],
    movedVertexRenames: new Map([[oldId, newId]]),
  });
  let n=0;
  const renamed = checkCommitted(initial, createLiveShapeEditBinding({
    getRoot: () => initial,
    nextVertexId: () => asVertexId(`pre-move-${++n}`),
    nextRingId: () => asRingId(`pre-ring-${++n}`),
  }, UI_COMMAND_LABEL.FeatureMove).startProcess(proposal));
  const dd = at(renamed, 'D', Y(1900));
  if (dd?.kind !== 'leaf') throw new Error('直轄領がない');
  expect(referencedVertexIds(dd)).toContain(newId);
  const before = reparent(renamed, ['D', 'Y']);
  const { proposal: move, binding } = prepareMove(before, Y(1750), true);
  const stay = editStayOf(before, move, calendar);
  expect(stay?.stopsByVertex?.get(oldId)).toEqual(Y(1900));
  expect(stay?.stopsByVertex?.get(asVertexId('Y3'))).toEqual(Y(1900));
  expect(stay?.stopsByVertex?.get(asVertexId('Y1'))).toBeUndefined();
  const state = checkCommitted(before, binding.startProcess(move));
  expect(entryAt(state, 'D', Y(1900))).toEqual(entryAt(before, 'D', Y(1900)));
  checkZip(state);
});

it('B1085: 片の止まりが直轄領自身の戻る年より早い角は、その早い年で止める', () => {
  const d = box('D', 4, 0, 8, 4, 'P', true);
  const h = box('H', -40, -12, 7, 6, 'P');
  const g = box('G', -40, 20, 7, 6, 'Q');
  const e = leafOf('E', ['D1', 'E1', 'E2', 'D2'], { parent: 'Q', directDomain: true });
  const ev = verts([['D1', 12, 0], ['E1', 20, 0], ['E2', 20, 4], ['D2', 12, 4]]);
  const evf = { ...e, attributes: { ...e.attributes, name: defaultDirectDomainName('Qの名') } };
  const w = leafOf('W', ['w0', 'D0', 'D3', 'w3']);
  const y = box('Y', 26, 10, 6, 4);
  const initial = project([
    country('P', 1700, Y(2100)), country('Q', 1700, Y(1900)),
    hist('H', [{ year: 1000, features: [h.feature], vertices: h.vertices }]),
    hist('G', [{ year: 1000, features: [g.feature], vertices: g.vertices }]),
    hist('D', [{ year: 1000, end: 1800, features: [d.feature], vertices: d.vertices }, { year: 2100, features: [d.feature], vertices: d.vertices }]),
    hist('E', [{ year: 1000, end: 1700, features: [evf], vertices: ev }, { year: 1900, features: [evf], vertices: ev }]),
    hist('W', [{ year: 1900, features: [w], vertices: verts([['w0', -4, 0], ['D0', 4, 0], ['D3', 4, 4], ['w3', -4, 4]]) }]),
    hist('Y', [{ year: 1000, features: [y.feature], vertices: y.vertices }]),
  ]);
  expect(issues(initial)).toEqual([]);
  const before = reparent(initial, ['D', 'Y']);
  const { proposal, binding } = prepareMove(before, Y(1750), true);
  expect(editStayOf(before, proposal, calendar)?.stopsByVertex?.get(asVertexId('D0'))).toEqual(Y(1900));
  const state = checkCommitted(before, binding.startProcess(proposal));
  for (const t of [Y(1900), Y(2099)]) {
    expect(entryAt(state, 'W', t)).toEqual(entryAt(before, 'W', t));
    expect(entryAt(state, 'E', t)).toEqual(entryAt(before, 'E', t));
  }
  expect(entryAt(state, 'D', Y(2100))).toEqual(entryAt(before, 'D', Y(2100)));
  expect(corners(state, 'Y', Y(2100))).toEqual(shifted(before, 'Y', Y(2100), 1));
  checkZip(state);
});

// 共有を始めた年に初めて角を戻し、それより古い年の離れた面は動いたままにする。
it.each([false, true])('B1085: 後年の限られた期間にだけ角を共有する（新番号=%s）', (fresh) => {
  const d = box('D', 4, 0, 4, 4, 'P', true);
  const h = box('H', -40, -12, 7, 6, 'P');
  const y = box('Y', 12, 0, 4, 4);
  const expanded = { ...d.feature, shape: leafOf('D', ['D0', 'Y0', 'Y3', 'D3']).shape };
  const initial = project([
    country('P', 1700, Y(1900)),
    hist('H', [{ year: 1000, features: [h.feature], vertices: h.vertices }]),
    hist('D', [
      { year: 1000, features: [d.feature], vertices: d.vertices },
      { year: 2000, features: [expanded], vertices: verts([['D0', 4, 0], ['Y0', 12, 0], ['Y3', 12, 4], ['D3', 4, 4]]) },
      { year: 2050, features: [d.feature], vertices: d.vertices },
    ]),
    hist('Y', [{ year: 1000, features: [y.feature], vertices: y.vertices }]),
  ]);
  expect(issues(initial)).toEqual([]);
  const before = reparent(initial, ['D', 'Y']);
  const { state } = moveCountry(before, Y(1750), fresh);
  for (const t of [Y(1900), Y(1999), Y(2000), Y(2049), Y(2050), Y(2100)]) {
    expect(entryAt(state, 'D', t)).toEqual(entryAt(before, 'D', t));
    expect(corners(state, 'Y', t)).toEqual(compare(t, Y(2000), calendar) < 0
      ? shifted(before, 'Y', t, 1) : [[12, 0], [12, 4], [17, 2], [17, 6]]);
  }
  checkZip(state);
});

it.each([false, true])('B1085: 戻る年に引用しない旧共有角はその年に戻さない（再共有=%s）', (reshares) => {
  const d = box('D', 4, 0, 4, 4, 'P', true);
  const h = box('H', -40, -12, 7, 6, 'P');
  const y = leafOf('Y', ['D1', 'Y1', 'Y2', 'D2']);
  const narrowed = { ...d.feature, shape: leafOf('D', ['D0', 'DR1', 'DR2', 'D3']).shape };
  const narrowVertices = verts([['D0', 4, 0], ['DR1', 6, 0], ['DR2', 6, 4], ['D3', 4, 4]]);
  const initial = project([
    country('P', 1700, Y(1900)),
    hist('H', [{ year: 1000, features: [h.feature], vertices: h.vertices }]),
    hist('D', [
      { year: 1000, features: [d.feature], vertices: d.vertices },
      { year: 1900, features: [narrowed], vertices: narrowVertices },
      ...(reshares ? [
        { year: 2000, features: [d.feature], vertices: d.vertices },
        { year: 2050, features: [narrowed], vertices: narrowVertices },
      ] : []),
    ]),
    hist('Y', [{ year: 1000, features: [y], vertices: verts([['D1', 8, 0], ['Y1', 16, 0], ['Y2', 16, 4], ['D2', 8, 4]]) }]),
  ]);
  expect(issues(initial)).toEqual([]);
  const before = reparent(initial, ['D', 'Y']);
  const { state } = moveCountry(before, Y(1750), true);
  for (const t of [Y(1900), Y(1999), Y(2000), Y(2049), Y(2050), Y(2100)]) {
    expect(entryAt(state, 'D', t)).toEqual(entryAt(before, 'D', t));
    expect(corners(state, 'Y', t)).toEqual(reshares && compare(t, Y(2000), calendar) >= 0
      ? [[8, 0], [8, 4], [17, 2], [17, 6]] : shifted(before, 'Y', t, 1));
  }
  checkZip(state);
});
