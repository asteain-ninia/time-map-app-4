// 上位領域（国）が終わった年からの直轄領は、印と所属の無い、ふつうの最上位の地物として扱う。記録は直轄領のまま残るので、
// 国が後の年に戻れば、その年から直轄領に戻る（`domain/hierarchy/existence.ts` の決まり 3 の (c)）。
//
// 1. 国が終わっている年に直轄領を選んで直す確定を、画面と同じ束ねで通す。国が後の年に戻るなら、直した中身は戻る年の手前
//    までで、国の居る年の姿はどの地物も変わらない（所有者の原則 2026-12-24「触っていない歴史の錨に影響を与えない」）。
// 2. 国の側の編集（削除・合体・所属変更・歴史の錨の削除）で、国が終わった後の年に居た土地が黙って消えない。
// 3. 存在しない年の直轄領の記録が、歴史の錨や存続期間の編集で、ふつうの面や別の国の直轄領として現れない。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { dissolvedStayIn } from '../domain/affiliation/dissolved-direct-domain';
import { planEnding } from '../domain/affiliation/interval-edit';
import { featurePresence } from '../domain/affiliation/series-intervals';
import { settleVacatedAggregates } from '../domain/affiliation/vacated-aggregates';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { CARRY_DESTINATION, planParentCarry } from '../domain/affiliation/parent-carry';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createBasicAttributes, createColorInfo, withName } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type EditProposal, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { deleteFeatureFromHistories } from '../domain/deletion/bundle';
import { DRILL_STATUS } from '../domain/drill/drill';
import { toEditProposal as toDrillEditProposal } from '../domain/drill/proposal';
import { carveEndOf } from '../domain/editing/apply-carve-proposal';
import { applyEditProposal, reportVertexCarryForward } from '../domain/editing/apply-proposal';
import { featuresWithDestination } from '../domain/affiliation/candidates';
import { gainingParentId } from '../domain/affiliation/preview';
import { aggregateMoveAt, resolvedVertexCarryForward } from './map/aggregate-move';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { isDirectDomainLeaf, withAttributes, withLeafShape, type Feature, type LeafFeature, withColor } from '../domain/feature';
import { createGeoParams } from '../domain/geo/geo-params';
import { EMPTY_MULTI_POLYGON, isOk, union, type GeoMultiPolygon } from '../domain/geometry';
import { existenceIndexOf, existingSliceAt } from '../domain/hierarchy/existence';
import { laterShapesOf, shapeOwnerAt } from '../domain/hierarchy/sole-direct-domain';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal as toSplitEditProposal } from '../domain/knife/proposal';
import { executeSplit, largestPieceIndex } from '../domain/knife/split-geometry';
import { propertyInherit } from '../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../domain/merge/proposal';
import { projectsEqual } from '../domain/persistence/serialize';
import { defaultDirectDomainName } from '../domain/promotion/direct-domain';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { addRing, RING_ADD_MODE } from '../domain/ring-edit';
import { createVertex, createVertexStore, getVertex } from '../domain/vertex';
import { applyToEnd } from '../test-support/apply-to-end';
import { createBulkKindLabelCommandForRoot } from './bulk-kind-label-command';
import {
  createLiveAddBinding,
  createLiveAffiliationBinding,
  createLiveDrillBinding,
  createLiveEditBinding,
  createLiveKnifeBinding,
  createLiveMergeBinding,
  createLiveShapeEditBinding,
  type LiveConsistencyBinding,
} from './consistency-binding';
import { participantFillColor } from './conflict/participant-color';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { F, VanishApp, Y, aggOf, calendar, hist, issues, leafOf, preSave, project, reopen, verts } from './fixtures-vanish-shape';
import { existingFeaturesAt, featuresAt, recordedFeaturesAt, verticesAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP, type AnchorIntervalEditIntent } from './property/contracts';
import { ANCHOR_EDIT_STRINGS } from './property/anchor-edit-strings';
import { ringEditNotInNewerText } from './ring-edit/newer-anchors';
import { createOwnerSelectionCorrespondence } from './selection-boundaries';
import { createMergeBootstrap, createReparentBootstrap } from './tool-bootstraps';
import { buildVertexDeletePlan, reappearsAfterSliceDelete } from './vertex-delete';
import { vertexDivergencesIntroduced } from './vertex-divergence-gate';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { APP_STRINGS } from './shell/strings';
import { formatTimePoint } from './timeline/time-display';
import { drillOnScreen, mergeOnScreen, splitOnScreen } from '../test-support/screen-proposals';

// 国 P の下に、左の州 H と右の直轄領 D（境は q–p）。D の右隣に最上位の面 W（境は d1–d2）。
const V = verts([
  ['h0', 0, 0], ['q', 10, 0], ['p', 10, 10], ['h3', 0, 10],
  ['d1', 20, 0], ['d2', 20, 10], ['w1', 30, 0], ['w2', 30, 10],
]);
const RINGS = { H: ['h0', 'q', 'p', 'h3'], D: ['q', 'd1', 'd2', 'p'], W: ['d1', 'w1', 'w2', 'd2'] } as const;
const held = (ids: readonly string[]) => V.filter((v) => ids.includes(String(v.id)));
const state = (id: 'H' | 'D' | 'W', opts: { readonly parent?: string; readonly directDomain?: boolean } = {}) => ({
  features: [leafOf(id, RINGS[id], opts)],
  vertices: held(RINGS[id]),
});
const domainOf = (parent: string) => {
  const { features, vertices } = state('D', { parent, directDomain: true });
  return { features: features.map((f) => withAttributes(f, withName(f.attributes, defaultDirectDomainName(`${parent}の名`)))), vertices };
};
const country = (id = 'P') => ({ features: [aggOf(id)], vertices: [] });

/** P は 1000〜1700 年。`returns` なら 1900 年に戻る。 */
const world = (returns: boolean): DomainRoot =>
  project([
    hist('P', [{ year: 1000, end: 1700, ...country() }, ...(returns ? [{ year: 1900, ...country() }] : [])]),
    hist('H', [{ year: 0, ...state('H', { parent: 'P' }) }]),
    hist('D', [{ year: 1000, ...domainOf('P') }]),
    hist('W', [{ year: 0, ...state('W') }]),
  ]);

const at = (root: DomainRoot, id: string, year: number): Feature | undefined => featuresAt(root, Y(year)).find((f) => f.id === F(id));
/** 直轄領として居る / 最上位の地物として居る / どこかの下に居る / 居ない。 */
function roleOf(root: DomainRoot, id: string, year: number): string {
  const f = at(root, id, year);
  if (f === undefined) return '居ない';
  return isDirectDomainLeaf(f) ? `${String(f.parentId)}の直轄領` : f.parentId === undefined ? '最上位' : `${String(f.parentId)}の下`;
}
/** その年の地図の姿の全部（所属・名前・境の座標と、自動でない色）。 */
function picture(root: DomainRoot, year: number): string[] {
  const store = verticesAt(root, Y(year));
  return featuresAt(root, Y(year)).map((f) => {
    const rings = f.kind === 'leaf' ? f.shape.rings.map((r) => r.vertexIds.map((id) => [id, getVertex(store, id)?.coordinate])) : [];
    return JSON.stringify([f.color.autoColorEnabled ? { ...f, color: null } : f, rings]);
  }).sort();
}
/**
 * {@link picture} と同じ。ただし頂点の番号は、位置と、同じ位置にある何番目の頂点かで表す。分割と穴あけは、形を
 * 変えずに頂点の番号を変え、より古い年の記録にも反映する。隣の辺の上にできた切り口の頂点は、隣のより古い年の記録にも
 * 入る（形は変わらない）ので、まっすぐな辺の途中の頂点は除く。どの地物どうしが頂点を共有するかは、そのまま比べる。
 */
function pictureByPlace(root: DomainRoot, year: number): string[] {
  const store = verticesAt(root, Y(year));
  const names = new Map<string, string>();
  const held = new Map<string, number>();
  for (const f of [...featuresAt(root, Y(year))].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    for (const id of f.kind === 'leaf' ? f.shape.rings.flatMap((ring) => ring.vertexIds) : []) {
      if (names.has(id)) continue;
      const place = JSON.stringify(getVertex(store, id)?.coordinate);
      held.set(place, (held.get(place) ?? 0) + 1);
      names.set(id, `${place}の${String(held.get(place))}番目`);
    }
  }
  /** 地物ごとの、まっすぐな辺の途中にある頂点。 */
  const onEdge = new Map(featuresAt(root, Y(year)).map((f) => [String(f.id), new Set<unknown>(f.kind !== 'leaf' ? [] : f.shape.rings.flatMap((ring) => {
    const at1 = (i: number) => getVertex(store, ring.vertexIds.at(i % ring.vertexIds.length)!)!.coordinate;
    return ring.vertexIds.filter((_v, i) => {
      const [a, b, c] = [at1(i - 1), at1(i), at1(i + 1)];
      return (b.lon - a.lon) * (c.lat - b.lat) === (b.lat - a.lat) * (c.lon - b.lon);
    });
  }))]));
  return picture(root, year).map((text) => {
    const parsed = JSON.parse(text) as [{ id: string }, unknown];
    const skip = onEdge.get(parsed[0].id)!;
    return JSON.stringify(parsed, (_key, value: unknown) => {
      if (Array.isArray(value)) return value.filter((x: unknown) => !skip.has(Array.isArray(x) ? x[0] : x));
      return typeof value === 'string' ? (names.get(value) ?? value) : value;
    });
  }).sort();
}
/** 点 (14.5, 5.2)（直轄領の土地の中）を持つ末端地物。 */
function holders(root: DomainRoot, year: number): string[] {
  const store = verticesAt(root, Y(year));
  return featuresAt(root, Y(year)).flatMap((f) => {
    if (f.kind !== 'leaf') return [];
    const crossings = f.shape.rings.reduce((n, ring) => {
      const p = ring.vertexIds.map((id) => getVertex(store, id)!.coordinate);
      return n + p.filter((a, i) => {
        const b = p[(i + 1) % p.length]!;
        return a.lat > 5.2 !== b.lat > 5.2 && 14.5 < a.lon + ((5.2 - a.lat) / (b.lat - a.lat)) * (b.lon - a.lon);
      }).length;
    }, 0);
    return crossings % 2 === 1 ? [String(f.id)] : [];
  });
}
const quiet = (root: DomainRoot): void => {
  expect(issues(root)).toEqual([]);
  expect(preSave(root)).toEqual([]);
  expect(issues(reopen(root))).toEqual([]);
};

let n = 0;
const ids = {
  nextFeatureId: () => asFeatureId(`nf${String((n += 1))}`),
  nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
  nextRingId: () => asRingId(`nr${String((n += 1))}`),
};
const accessOf = (root: DomainRoot) => ({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
/** 確定した記録。取り消しで元へ戻ることも見る。 */
function committed(before: DomainRoot, result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result).slice(0, 300)}`);
  expect(projectsEqual(result.command.undo(result.state).state, before)).toBe(true);
  return result.state;
}
const leafAt = (root: DomainRoot, id: string, year: number): LeafFeature => {
  const f = at(root, id, year);
  if (f?.kind !== 'leaf') throw new Error(`${id} が居ない`);
  return f;
};

function edit(root: DomainRoot, id: string, year: number, change: (f: LeafFeature) => Feature, moved: Parameters<typeof verts>[0] = []): DomainRoot {
  const proposal = createEditProposal(F(id), Y(year), { feature: change(leafAt(root, id, year)), vertices: verts(moved) });
  return committed(root, createLiveEditBinding(accessOf(root)).startProcess(proposal));
}
const mint = (prefix: string): string => `${prefix}${String((n += 1))}`;
/** 所属変更の道具が提案に渡す地物。 */
function reparentFeatures(root: DomainRoot, year: number, decision: ParentDecision): readonly Feature[] {
  const tool = createReparentBootstrap(() => root, () => Y(year), mint, () => ({}));
  return featuresWithDestination(tool.resolveFeatures(), tool.resolveRecordedFeatures(), gainingParentId(decision));
}
function reparent(root: DomainRoot, year: number, targets: readonly string[], decision: ParentDecision): DomainRoot {
  const r = buildAffiliationProposalForTargets(reparentFeatures(root, year, decision), targets.map(F), decision, {
    idState: createIdGeneratorState(0, 100 * (n += 1)),
    now: () => 1,
    vertexStore: verticesAt(root, Y(year)),
    reservedIds: collectRawIds(root),
  });
  if (r.status !== 'proposal') throw new Error('所属変更の提案が断られた');
  return committed(root, createLiveAffiliationBinding(accessOf(root)).startProcess(toAffiliationEditProposal(r.proposal, Y(year))));
}
function merge(root: DomainRoot, year: number, targets: readonly string[], parent: ParentDecision = parentNone): DomainRoot {
  const m = mergeOnScreen(root, Y(year), {
    features: createMergeBootstrap(() => root, () => Y(year), mint, () => ({})).resolveFeatures(),
    vertices: verticesAt(root, Y(year)),
    targetIds: targets.map(F),
    parentDecision: parent,
    propertyDecision: propertyInherit(F(targets[0]!)),
    ids,
  });
  if (m.status !== MERGE_STATUS.Proposal) throw new Error(`合体の提案が断られた: ${JSON.stringify(m)}`);
  return committed(root, createLiveMergeBinding(accessOf(root)).startProcess(toMergeEditProposal(m.proposal, Y(year))));
}
/** 分割・穴あけの確定。後の年の歴史の錨に残る分ける前の形（地物 `id`）と新しい片が重なったら、`keeps` の側を残す。 */
function committedKeeping<S>(root: DomainRoot, binding: LiveConsistencyBinding<S>, proposal: EditProposal<S>, id: string, keeps: 'piece' | 'original'): DomainRoot {
  // 直轄領だけの国の元の形は、年によって国か直轄領の記録にある。
  const originals = [F(id), shapeOwnerAt(root.histories, F(id), proposal.anchorTime, calendar)];
  const asked = binding.startProcess(proposal);
  if (asked.status !== PROCESS_STATUS.ConflictsPending) return committed(root, asked);
  return committed(root, applyToEnd(binding, proposal)(asked.conflicts.map((c) => {
    const [original, piece] = originals.includes(c.a.featureId) ? [c.a.featureId, c.b.featureId] : [c.b.featureId, c.a.featureId];
    const [priorityFeatureId, adjustFeatureId] = keeps === 'piece' ? [piece, original] : [original, piece];
    return { conflictId: c.id, priorityFeatureId, adjustFeatureId };
  })));
}
function split(root: DomainRoot, id: string, year: number, lon = 13, keeps: 'piece' | 'original' = 'piece'): DomainRoot {
  const target = leafAt(root, id, year);
  const store = verticesAt(root, Y(year));
  const result = executeSplit(target, store, createOpenKnifeLine([createCoordinate(lon, -1), createCoordinate(lon, 11)]))!;
  const proposal = splitOnScreen(root, Y(year), {
    target,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(largestPieceIndex(result, createGeoParams(40075, 0))),
    nonInherited: { attributes: createBasicAttributes('片', 0, 1), color: target.color },
    ids,
  });
  const edit = toSplitEditProposal(proposal, Y(year));
  const binding = createLiveKnifeBinding(accessOf(root));
  return committedKeeping(root, binding, edit, id, keeps);
}
type Points = readonly (readonly [number, number])[];
function drill(root: DomainRoot, id: string, year: number, region: Points = [[14, 4], [16, 4], [16, 6], [14, 6]], name = '穴の地物', keeps: 'piece' | 'original' = 'piece'): DomainRoot {
  const target = leafAt(root, id, year);
  const drilled = drillOnScreen(root, {
    target,
    store: verticesAt(root, Y(year)),
    region: region.map(([lon, lat]) => createCoordinate(lon, lat)),
    editBaseTime: Y(year),
    newProperties: { attributes: createBasicAttributes(name, 0, 1), color: target.color },
    ids,
  });
  if (drilled.status !== DRILL_STATUS.Drilled) throw new Error(drilled.status);
  return committedKeeping(root, createLiveDrillBinding(accessOf(root)), toDrillEditProposal(drilled.proposal, Y(year)), id, keeps);
}
/** 直轄領の土地の中に面 X を描き、聞かれた重なりは `yields` の側を削る。 */
function draw(root: DomainRoot, year: number, yields: 'X' | 'D' | 'P', covers = false): DomainRoot {
  const proposal = createEditProposal(F('X'), Y(year), {
    feature: leafOf('X', ['x0', 'x1', 'x2', 'x3']),
    vertices: covers
      ? verts([['x0', 9, -1], ['x1', 21, -1], ['x2', 21, 15], ['x3', 9, 15]])
      : verts([['x0', 13, 3], ['x1', 17, 3], ['x2', 17, 15], ['x3', 13, 15]]),
    sharedCandidateIds: new Map(),
  });
  const binding = createLiveAddBinding(accessOf(root));
  const asked = binding.startProcess(proposal);
  if (asked.status !== PROCESS_STATUS.ConflictsPending) throw new Error(asked.status);
  return committed(root, applyToEnd(binding, proposal)(asked.conflicts.map((c) => {
    const other = c.a.featureId === F('X') ? c.b.featureId : c.a.featureId;
    const loser = yields === 'X' ? F('X') : other;
    return { conflictId: c.id, priorityFeatureId: loser === other ? F('X') : other, adjustFeatureId: loser };
  })));
}
function interval(root: DomainRoot, id: string, startYear: number, op: Partial<AnchorIntervalEditIntent> & { readonly op: AnchorIntervalEditIntent['op'] }): DomainRoot {
  const entry = root.histories.find((h) => h.featureId === F(id))!.series.entries.find((e) => e.start.year === startYear)!;
  const begun = createLiveIntervalBinding(accessOf(root)).start({ featureId: F(id), anchorId: entry.anchor.id, ...op } as AnchorIntervalEditIntent);
  if (!begun.ok) throw new Error(`断られた: ${JSON.stringify(begun.reason)}`);
  return committed(root, begun.result);
}
const setEnd = (root: DomainRoot, id: string, startYear: number, end: number | null): DomainRoot =>
  interval(root, id, startYear, { op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: end === null ? null : Y(end) });
const endHere = (root: DomainRoot, id: string, startYear: number, year: number): DomainRoot =>
  interval(root, id, startYear, { op: ANCHOR_INTERVAL_OP.EndHere, at: Y(year) });
const deleteAnchor = (root: DomainRoot, id: string, year: number): DomainRoot => interval(root, id, year, { op: ANCHOR_INTERVAL_OP.Delete });
function deleteFeature(root: DomainRoot, id: string): DomainRoot {
  const r = deleteFeatureFromHistories(root.histories, F(id), calendar);
  if (r === null) throw new Error('削除できなかった');
  return { ...root, histories: r.histories };
}

const rename = (f: LeafFeature): Feature => withAttributes(f, withName(f.attributes, '旧領'));
const vanish = (root: DomainRoot): DomainRoot => {
  const app = new VanishApp(root);
  expect(app.deleteLastOuter('D', 1800)).toBe('committed');
  return app.root;
};

describe('国が終わっている年に、最上位の地物として残った直轄領を選んで直す', () => {
  // 最後の列: 一緒に選んだ地物や描いた地物は国の戻る年より先へも続くので、国の戻る年からは直轄領の姿だけを比べる。
  const OPS: ReadonlyArray<readonly [name: string, op: (root: DomainRoot) => DomainRoot, after: (root: DomainRoot) => void, others: 'fixed' | 'chosen']> = [
    ['名前を変える', (r) => edit(r, 'D', 1800, rename), (r) => expect(at(r, 'D', 1850)?.attributes.name).toBe('旧領'), 'fixed'],
    [
      '色を変える',
      (r) => edit(r, 'D', 1800, (f) => ({ ...f, color: createColorInfo(false, '#aa0000', '#bb0000', '#cc0000') })),
      (r) => expect(at(r, 'D', 1850)?.color.autoColorEnabled).toBe(false),
      'fixed',
    ],
    [
      '隣と共有する頂点を動かす',
      (r) => edit(r, 'D', 1800, (f) => f, [['d2', 22, 12], ['p', 11, 11]]),
      (r) => expect(['p', 'd2'].map((id) => getVertex(verticesAt(r, Y(1850)), asVertexId(id))?.coordinate.lon)).toEqual([11, 22]),
      'fixed',
    ],
    [
      '種別をまとめて変える',
      (r) => createBulkKindLabelCommandForRoot(r, [F('D')], '辺境', Y(1800))!.command.execute(r).state,
      (r) => expect(at(r, 'D', 1850)?.kindLabel).toBe('辺境'),
      'fixed',
    ],
    [
      '角の頂点を削除する',
      (r) => {
        const app = new VanishApp(r);
        expect(app.deleteVertices('D', 1800, ['d2']).status).toBe('committed');
        return app.root;
      },
      (r) => expect(leafAt(r, 'D', 1850).shape.rings[0]!.vertexIds.map(String)).toEqual(['q', 'd1', 'p']),
      'fixed',
    ],
    [
      '辺に頂点を足して動かす',
      (r) => {
        const target = leafAt(r, 'D', 1800);
        const [a, b, ...rest] = target.shape.rings[0]!.vertexIds;
        const added = createVertex(asVertexId('mid'), { lon: 15, lat: -2 });
        const shape = createShape([createTerritoryRing(target.shape.rings[0]!.id, [a!, added.id, b!, ...rest])]);
        return committed(r, createLiveEditBinding(accessOf(r)).startProcess(createEditProposal(F('D'), Y(1800), {
          feature: withLeafShape(target, shape),
          vertices: [added],
          edgeInsert: { startVertexId: a!, endVertexId: b!, vertexId: added.id },
        })));
      },
      (r) => expect(leafAt(r, 'D', 1850).shape.rings[0]!.vertexIds).toHaveLength(5),
      'fixed',
    ],
    ['別の上位領域の下へ移す', (r) => reparent(r, 1800, ['D'], parentExisting(F('W'))), (r) => expect(roleOf(r, 'D', 1850)).toBe('Wの下'), 'fixed'],
    [
      '新しい上位領域の下へ、元の下位領域と一緒に移す',
      (r) => reparent(r, 1800, ['D', 'H'], parentCreate({ name: '後継' }, parentNone)),
      (r) => expect(roleOf(r, 'D', 1850)).toBe(roleOf(r, 'H', 1850)),
      'chosen',
    ],
    ['分割する', (r) => split(r, 'D', 1800), (r) => expect(featuresAt(r, Y(1850))).toHaveLength(4), 'fixed'],
    ['穴をあける', (r) => drill(r, 'D', 1800), (r) => expect(holders(r, 1850)).not.toEqual(['D']), 'fixed'],
    ['隣の面と合体する', (r) => merge(r, 1800, ['D', 'W']), (r) => expect(featuresAt(r, Y(1850))).toHaveLength(2), 'chosen'],
    ['元の下位領域と合体する', (r) => merge(r, 1800, ['H', 'D']), (r) => expect(featuresAt(r, Y(1850))).toHaveLength(2), 'chosen'],
    ['重なる面を描いて直轄領だった側を削る', (r) => draw(r, 1800, 'D'), (r) => expect(holders(r, 1850)).toEqual(['X']), 'chosen'],
  ];

  it.each(OPS)('%s: 国が 1900 年に戻るなら、直した中身は 1800〜1900 年だけ。ほかの年はどの地物も変わらない', (_name, op, after, others) => {
    const before = world(true);
    expect([1200, 1700, 1850, 1900].map((year) => roleOf(before, 'D', year))).toEqual(['Pの直轄領', '最上位', '最上位', 'Pの直轄領']);
    const done = op(before);
    after(done);
    expect(holders(done, 1850)).toHaveLength(1);
    quiet(done);
    for (const year of [500, 1200, 1699, 1700, 1799]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    for (const year of [1900, 1950, 3000]) {
      expect(existingSliceAt(done.histories, Y(year), calendar).features.find(f => f.id === F('D')), String(year))
        .toMatchObject({ parentId: F('P'), directDomain: true });
      if (others === 'fixed') expect(picture(done, year), String(year)).toEqual(picture(before, year));
      else expect(holders(done, year), String(year)).toHaveLength(1);
    }
  });

  it.each(OPS)('%s: 国が戻らないなら、直した中身がそのまま続き、記録もふつうの地物になる', (name, op, after) => {
    const before = world(false);
    const done = op(before);
    after(done);
    quiet(done);
    expect(holders(done, 3000)).toEqual(holders(done, 1850));
    for (const year of [500, 1200, 1699, 1700, 1799]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    if (name.startsWith('重なる面を描いて')) return;
    const own = done.histories.find((h) => h.featureId === F('D'))!.series.entries.filter((e) => e.start.year >= 1800);
    expect(own.flatMap((e) => e.anchor.snapshot.features).filter(isDirectDomainLeaf)).toEqual([]);
  });

  // 終了年の欄と［○年で終了する］は同じ記録になる（要件定義書 原則 12。B644）。
  const lastYears = [1200, 1699, 1700, 1799, 1800, 1849, 1850, 1899, 1900, 1950, 3000];
  const roles = (r: DomainRoot): string[] => lastYears.map((year) => roleOf(r, 'D', year));
  it.each([
    ['国が 1900 年に戻る', () => world(true)],
    ['国が戻らない', () => world(false)],
    ['直轄領に、国が戻った後の 1950 年の終了年がある', () => setEnd(world(true), 'D', 1000, 1950)],
    ['直轄領に、国が戻る前の 1880 年の終了年がある', () => endHere(world(false), 'D', 1000, 1880)],
  ] as const)('終了年の欄に、国が終わっている年を入力しても、［○年で終了する］と同じ記録になる: %s', (_name, make) => {
    for (const year of [1700, 1850]) {
      const before = make();
      const written = setEnd(before, 'D', 1000, year);
      expect(projectsEqual(written, endHere(before, 'D', 1000, year)), String(year)).toBe(true);
      quiet(written);
    }
  });

  it('終了年の欄に 1850 年を入力すると、国の戻る 1900 年からの直轄領は残り、終了年を解除すると元の姿に戻る', () => {
    const before = world(true);
    const written = setEnd(before, 'D', 1000, 1850);
    expect(roles(written)).toEqual([
      'Pの直轄領', 'Pの直轄領', '最上位', '最上位', '最上位', '最上位', '居ない', '居ない', 'Pの直轄領', 'Pの直轄領', 'Pの直轄領',
    ]);
    const cleared = setEnd(written, 'D', 1000, null);
    for (const year of lastYears) expect(picture(cleared, year), String(year)).toEqual(picture(before, year));
    // 書いた終了年を書き直しても、残した直轄領は変わらない。
    expect(roles(setEnd(written, 'D', 1000, 1800))).toEqual(roles(setEnd(before, 'D', 1000, 1800)));
    expect(roles(setEnd(setEnd(before, 'D', 1000, 1800), 'D', 1000, 1850))).toEqual(roles(written));
  });

  it('終了年の欄に、国の居る年を入力したときは、［○年で終了する］と同じく、国が戻った年からも居ない', () => {
    const before = world(true);
    const written = setEnd(before, 'D', 1000, 1500);
    expect(projectsEqual(written, endHere(before, 'D', 1000, 1500))).toBe(true);
    expect([1499, 1500, 1800, 1900, 3000].map((year) => roleOf(written, 'D', year))).toEqual(['Pの直轄領', '居ない', '居ない', '居ない', '居ない']);
  });

  it.each([
    ['無期限', null, [2100, 1950, 1900]],
    ['2100 年', 2100, [2100, 1950, 1900, 2200]],
  ] as const)('終了年の欄に 1850 年を入力した後で、国の戻る年より新しい年を入力し直せる: 直轄領の終わりが%s', (_name, end, years) => {
    const before = end === null ? world(true) : setEnd(world(true), 'D', 1000, end);
    for (const make of [(r: DomainRoot) => r, reopen]) {
      const written = make(setEnd(before, 'D', 1000, 1850));
      for (const year of years) {
        const done = setEnd(written, 'D', 1000, year);
        const straight = year === end ? before : setEnd(before, 'D', 1000, year);
        for (const y of [...lastYears, 2099, 2100, 2199, 2200]) expect(picture(done, y), `${String(year)}: ${String(y)}`).toEqual(picture(straight, y));
        quiet(done);
      }
    }
  });

  // 直してから国の戻る年を替えるのと、国の戻る年を替えてから直すのを比べる（B647）。
  const moveReturn = (r: DomainRoot, year: number): DomainRoot => interval(r, 'P', 1900, { op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(year) });
  const LOOKS = OPS.filter(([name]) => ['名前を変える', '色を変える', '種別をまとめて変える'].includes(name));
  const looks = (r: DomainRoot): string[][] => [1200, 1699, 1700, 1799, 1800, 1899, 1900, 1949, 1950, 3000].map((year) => picture(r, year));
  it.each(LOOKS)('%s: 国の戻る年を後から無くす・新しくしても、先にそうしておいたのと同じ', (_name, op) => {
    for (const change of [(r: DomainRoot) => deleteAnchor(r, 'P', 1900), (r: DomainRoot) => moveReturn(r, 1950)]) {
      const done = change(op(world(true)));
      expect(looks(done)).toEqual(looks(op(change(world(true)))));
      quiet(done);
    }
  });

  // 形を直した確定は隣の記録も戻る年で元へ戻すので、直轄領の名前だけを続けることもしない。
  it.each([
    ['形（角を動かす）', (r: DomainRoot) => edit(r, 'D', 1800, rename, [['d2', 21, 11]]), '最上位'],
    ['所属（1 枚の面 W の下へ移す）', (r: DomainRoot) => reparent(edit(r, 'D', 1800, rename), 1800, ['D'], parentExisting(F('W'))), 'Wの下'],
  ] as const)('直轄領の名前と%sを直してあると、国の戻る年を後から無くす・新しくしても、名前も続けない', (_name, op, role) => {
    const before = world(true);
    const edited = op(before);
    for (const change of [(r: DomainRoot) => deleteAnchor(r, 'P', 1900), (r: DomainRoot) => moveReturn(r, 1950)]) {
      const done = change(edited);
      expect([at(done, 'D', 1899)?.attributes.name, roleOf(done, 'D', 1899)]).toEqual(['旧領', role]);
      // 1900 年からは、直していない直轄領で同じ編集をしたときと同じ。
      for (const year of [1900, 1949, 1950, 3000]) expect(picture(done, year), String(year)).toEqual(picture(change(before), year));
      quiet(done);
    }
  });

  it.each([[1700, false], [1850, false], [1850, true]] as const)('%s 年で終わらせた直轄領（名前の変更: %s）は、国の戻る年を後から無くす・新しくしても、先にそうしておいたのと同じ', (year, named) => {
    const op = (r: DomainRoot): DomainRoot => {
      const base = named ? edit(r, 'D', 1800, rename) : r;
      return endHere(base, 'D', named ? 1800 : 1000, year);
    };
    for (const change of [(r: DomainRoot) => deleteAnchor(r, 'P', 1900), (r: DomainRoot) => moveReturn(r, 1950)]) {
      const done = change(op(world(true)));
      expect(looks(done)).toEqual(looks(op(change(world(true)))));
      quiet(done);
    }
  });

  const RENAME_LATER = (year: number) => (r: DomainRoot): DomainRoot => edit(r, 'D', year, rename);
  it.each([
    ['国の戻った後に名前を変える', RENAME_LATER(1950)],
    ['国の戻った後に角を動かす', (r: DomainRoot) => edit(r, 'D', 1950, (f) => f, [['d2', 22, 12]])],
    ['国の戻る年ちょうどに名前を変える', RENAME_LATER(1900)],
  ] as const)('%s: 直轄領を終わらせてから国の戻る年を無くす・新しくしても、利用者が書いた記録は残る', (_name, later) => {
    const end = (r: DomainRoot): DomainRoot => setEnd(r, 'D', 1000, 1850);
    for (const change of [(r: DomainRoot) => deleteAnchor(r, 'P', 1900), (r: DomainRoot) => moveReturn(r, 1970)]) {
      const straight = end(change(later(world(true))));
      for (const done of [change(end(later(world(true)))), change(later(end(world(true))))]) {
        for (const y of [1849, 1850, 1899, 1900, 1949, 1950, 1969, 1970, 3000]) expect(picture(done, y), String(y)).toEqual(picture(straight, y));
        expect(roleOf(done, 'D', 1950)).toBe('最上位');
        quiet(done);
      }
    }
  });

  it('名前を変えた年より古い記録を終わらせても、国の戻る年を新しくすると、変えた名前が新しい戻る年まで続く', () => {
    const op = (r: DomainRoot): DomainRoot => setEnd(r, 'D', 1000, 1700);
    const named = edit(world(true), 'D', 1750, rename);
    const done = moveReturn(op(named), 1950);
    expect(looks(done)).toEqual(looks(op(moveReturn(named, 1950))));
    expect(at(done, 'D', 1949)?.attributes.name).toBe('旧領');
    quiet(done);
  });

  it('解散の年に変えた名前は、その記録を終わらせてから国の戻る年を無くしても、国の戻った後に角を動かした記録へ届く', () => {
    const base = edit(edit(world(true), 'D', 1750, rename), 'D', 1950, (f) => f, [['d2', 22, 12]]);
    const op = (r: DomainRoot): DomainRoot => setEnd(r, 'D', 1750, 1800);
    const done = deleteAnchor(op(base), 'P', 1900);
    expect(looks(done)).toEqual(looks(op(deleteAnchor(base, 'P', 1900))));
    expect(at(done, 'D', 1950)?.attributes.name).toBe('旧領');
    quiet(done);
  });

  it.each([2000, 2100])('国が 2 回戻るとき、終了年を 1850 年から %s 年へ入力し直しても、2 回目に戻る年からの直轄領は残る', (year) => {
    const { histories } = world(true);
    const before = project([...histories.filter((h) => h.featureId !== F('P')), hist('P', [
      { year: 1000, end: 1700, ...country() }, { year: 1900, end: 2000, ...country() }, { year: 2200, ...country() },
    ])]);
    const straight = setEnd(before, 'D', 1000, year);
    const done = setEnd(setEnd(before, 'D', 1000, 1850), 'D', 1000, year);
    for (const y of [1850, 1900, 1999, 2000, 2099, 2100, 2199, 2200, 3000]) expect(picture(done, y), String(y)).toEqual(picture(straight, y));
    expect(roleOf(done, 'D', 2200)).toBe('Pの直轄領');
    quiet(done);
  });

  /** P は 1000〜1300・1570〜1830・2100〜2330 年と、2600 年から。 */
  const fourTimes = (): DomainRoot => project([...world(true).histories.filter((h) => h.featureId !== F('P')), hist('P', [
    { year: 1000, end: 1300, ...country() }, { year: 1570, end: 1830, ...country() }, { year: 2100, end: 2330, ...country() }, { year: 2600, ...country() },
  ])]);
  const eras = [1000, 1299, 1300, 1450, 1570, 1750, 1829, 1830, 1960, 2099, 2100, 2329, 2330, 2400, 2599, 2600, 3000];
  it.each([
    [1750, 1960], [1450, 1750, 1960], [1450, 1570, 1960], [1450, 1750, 2400, 1960], [1960, 1450, 1750], [2400, 1960, 1450], [1750, 1450],
    [1450, 1750, null], [2400, 1960, 1450, null],
  ] as const)('国が何回も戻るとき、終了年を %s・%s・%s・%s の順に入力し直しても、初めから最後の年を入力したのと同じ', (...input) => {
    const before = fourTimes();
    const years = input.filter((year) => year !== undefined);
    const last = years.at(-1)!;
    const straight = last === null ? before : setEnd(before, 'D', 1000, last);
    const done = years.reduce((r, year) => setEnd(r, 'D', 1000, year), before);
    for (const y of eras) expect(picture(done, y), String(y)).toEqual(picture(straight, y));
    quiet(done);
  });

  /** 直轄領が居る期間（`eras` と、その間の年で見る）。 */
  const livesIn = (r: DomainRoot): number[] => eras.filter((y) => at(r, 'D', y) !== undefined);
  it.each([
    ['1960 年で終了する', null, (r: DomainRoot) => endHere(r, 'D', 1570, 1960), 1960, 2099],
    ['終了年の欄に 1960 年を入力する', null, (r: DomainRoot) => setEnd(r, 'D', 1570, 1960), 1960, 2099],
    ['2400 年で終了する', null, (r: DomainRoot) => endHere(r, 'D', 1570, 2400), 2400, 2599],
    ['1960 年で終了する', 1400, (r: DomainRoot) => endHere(r, 'D', 1570, 1960), 1960, 2099],
  ] as const)('続きの記録で%sと、最初の記録の終了年を %s へ変えても、続きの記録の終了年と、その先は残る', (_name, input, op, from, to) => {
    const done = setEnd(op(setEnd(fourTimes(), 'D', 1000, 1450)), 'D', 1000, input);
    expect(livesIn(done)).toEqual(eras.filter((y) => !(y >= from && y <= to) && !(input !== null && y >= input && y < 1570)));
    quiet(done);
  });

  it.each([[1570, 1600, 2100], [2100, 2200, 2200]])('国の戻る年を %s 年から %s 年へ動かした後でも、続きの記録に入力した終了年は残る', (from, to, back) => {
    const ended = endHere(setEnd(fourTimes(), 'D', 1000, 1450), 'D', 1570, 1960);
    const moved = interval(ended, 'P', from, { op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(to) });
    const done = setEnd(moved, 'D', 1000, null);
    expect(livesIn(done)).toEqual(eras.filter((y) => y < 1960 || y >= back));
    quiet(done);
  });

  it('最初の記録を国の居る年で終わらせると、続きの記録に入力した終了年より先にも直轄領は残らない', () => {
    const ended = setEnd(setEnd(fourTimes(), 'D', 1000, 1960), 'D', 2100, 2400);
    expect(livesIn(setEnd(ended, 'D', 1000, 1750))).toEqual(eras.filter((y) => y < 1750));
  });

  it('終了年を入力し直しても、国の戻る年から名前を変えた記録と、その記録に入力した終了年は変わらない', () => {
    const renamed = edit(setEnd(fourTimes(), 'D', 1000, 1450), 'D', 1570, rename);
    const done = setEnd(setEnd(renamed, 'D', 1000, 1400), 'D', 1000, 1350);
    for (const y of eras.filter((x) => x >= 1570)) expect(picture(done, y), String(y)).toEqual(picture(renamed, y));
    const ended = setEnd(setEnd(fourTimes(), 'D', 1000, 1450), 'D', 1570, 1750);
    const again = setEnd(ended, 'D', 1000, 1400);
    for (const y of eras.filter((x) => x >= 1450)) expect(picture(again, y), String(y)).toEqual(picture(ended, y));
    quiet(again);
  });

  it('国の戻る年を後から無くすとき、直轄領の新しい年に別の名前を付けてあれば、名前はその年の手前で止まる。色は続く', () => {
    const named = edit(world(true), 'D', 1950, (f) => withAttributes(f, withName(f.attributes, '別の名')));
    const painted = edit(named, 'D', 1800, (f) => withColor(rename(f), createColorInfo(false, '#aa0000', '#bb0000', '#cc0000')));
    const done = deleteAnchor(painted, 'P', 1900);
    expect([1799, 1800, 1900, 1949, 1950, 3000].map((year) => at(done, 'D', year)?.attributes.name)).toEqual(['Pの名 直轄領', '旧領', '旧領', '旧領', '別の名', '別の名']);
    expect([1799, 1800, 1900, 1950, 3000].map((year) => at(done, 'D', year)?.color.autoColorEnabled)).toEqual([true, false, false, false, false]);
    quiet(done);
  });

  it.each(OPS.filter((op) => op[3] === 'fixed' && !LOOKS.includes(op)))('%s: 国の戻る年を後から無くしても、直した形・所属は戻るはずだった年の手前までで、隙間も重なりもできない', (_name, op) => {
    const before = op(world(true));
    const done = deleteAnchor(before, 'P', 1900);
    expect(picture(done, 1899)).toEqual(picture(before, 1899));
    expect(holders(done, 1900)).toEqual(['D']);
    quiet(done);
  });

  it.each([
    ['この年で終了する', (r: DomainRoot) => endHere(r, 'D', 1000, 1800)],
    ['最後の外周を削除する', vanish],
  ] as const)('%s: 国が戻る年の直轄領は残る。戻らないなら終わったまま', (_name, op) => {
    const before = world(true);
    const done = op(before);
    expect([1200, 1799, 1800, 1899, 1900, 3000].map((year) => roleOf(done, 'D', year))).toEqual([
      'Pの直轄領', '最上位', '居ない', '居ない', 'Pの直轄領', 'Pの直轄領',
    ]);
    for (const year of [1200, 1799, 1900, 3000]) expect(picture(done, year)).toEqual(picture(before, year));
    quiet(done);
    const forGood = op(world(false));
    expect([1200, 1799, 1800, 3000].map((year) => roleOf(forGood, 'D', year))).toEqual(['Pの直轄領', '最上位', '居ない', '居ない']);
    quiet(forGood);
  });

  it('隣の面の頂点を動かす・隣と重なりを解くだけなら、記録は直轄領のままで、国が戻る年からも直轄領', () => {
    const done = edit(world(true), 'W', 1800, (f) => f, [['d2', 22, 12]]);
    expect([1850, 1900].map((year) => roleOf(done, 'D', year))).toEqual(['最上位', 'Pの直轄領']);
    expect(getVertex(verticesAt(done, Y(1850)), asVertexId('d2'))?.coordinate.lon).toBe(22);
    quiet(done);
  });
});

describe('直した中身が止まる年は、直轄領の記録の途切れた先・別の国の直轄領になる年の手前', () => {
  const TOUCHES: ReadonlyArray<readonly [string, (r: DomainRoot) => DomainRoot]> = [
    ['名前を変える', (r) => edit(r, 'D', 1800, rename)],
    ['頂点を動かす', (r) => edit(r, 'D', 1800, (f) => f, [['d2', 22, 12]])],
    ['別の上位領域の下へ移す', (r) => reparent(r, 1800, ['D'], parentExisting(F('W')))],
    ['分割する', (r) => split(r, 'D', 1800)],
    ['隣の面と合体する', (r) => merge(r, 1800, ['D', 'W'])],
    ['この年で終了する', (r) => endHere(r, 'D', 1000, 1800)],
  ];
  const others = [
    hist('H', [{ year: 0, ...state('H', { parent: 'P' }) }]),
    hist('W', [{ year: 0, ...state('W') }]),
  ];

  it.each(TOUCHES)('%s: 国が終わっている間に直轄領が 1850 年に終わって 1880 年に戻るなら、1880 年からの記録は直轄領のまま変わらない', (_name, op) => {
    const before = project([
      hist('P', [{ year: 1000, end: 1700, ...country() }, { year: 1900, ...country() }]),
      hist('D', [{ year: 1000, end: 1850, ...domainOf('P') }, { year: 1880, ...domainOf('P') }]),
      ...others,
    ]);
    expect([1800, 1860, 1890, 1900].map((year) => roleOf(before, 'D', year))).toEqual(['最上位', '居ない', '最上位', 'Pの直轄領']);
    const done = op(before);
    const recordAt = (r: DomainRoot) => r.histories.find((h) => h.featureId === F('D'))!.series.entries.find((e) => e.start.year === 1880)?.anchor.snapshot.features;
    expect(recordAt(done)).toEqual(recordAt(before));
    for (const year of [1700, 1799, 1880, 1890, 1900, 3000]) {
      const pictureOf = year < 1800 ? pictureByPlace : picture;
      const own = (r: DomainRoot) => pictureOf(r, year).filter((text) => text.includes('"id":"D"'));
      expect(own(done), String(year)).toEqual(own(before));
    }
    quiet(done);
  });

  /** 画面と同じく、動かした頂点 `from` に新しい番号 `to` を振って動かす。 */
  const drag = (r: DomainRoot, id: string, year: number, from: string, to: string): DomainRoot =>
    committed(r, createLiveEditBinding(accessOf(r)).startProcess(createEditProposal(F(id), Y(year), {
      feature: withLeafShape(leafAt(r, id, year), createShape([createTerritoryRing(
        leafAt(r, id, year).shape.rings[0]!.id,
        leafAt(r, id, year).shape.rings[0]!.vertexIds.map((v) => (String(v) === from ? asVertexId(to) : v)),
      )])),
      vertices: verts([[to, 21 + year / 1000, 12]]),
      movedVertexRenames: new Map([[asVertexId(from), asVertexId(to)]]),
    })));

  it.each([
    ['ほかに動かしていない', (r: DomainRoot) => r],
    ['1850 年に番号を替えて動かしてある', (r: DomainRoot) => drag(r, 'W', 1850, 'd2', 'Y')],
    ['1850 年に同じ番号で動かしてある', (r: DomainRoot) => edit(r, 'W', 1850, (f) => f, [['d2', 21, 12]])],
    ['1900 年に番号を替えて動かしてある', (r: DomainRoot) => drag(r, 'W', 1900, 'd2', 'Z')],
    ['1950 年に番号を替えて動かしてある', (r: DomainRoot) => drag(r, 'W', 1950, 'd2', 'Z')],
  ] as const)('1800 年に直轄領の頂点を動かしても、頂点の番号の付け替えの記録は、どの年も実際の番号を指す（%s）', (_name, prepare) => {
    const done = drag(prepare(world(true)), 'D', 1800, 'd2', 'N');
    for (const year of [1700, 1800, 1850, 1900, 1950, 3000]) {
      const name = (done.snapMarks ?? []).filter((m) => m.at.year <= year).reduce((v, m) => (v === String(m.from) ? String(m.to) : v), 'd2');
      for (const id of ['D', 'W']) expect(leafAt(done, id, year).shape.rings[0]!.vertexIds.map(String), `${id} ${String(year)}`).toContain(name);
    }
  });

  /** D は P（1000〜1700 年）の直轄領で、1900 年から国 Q の直轄領。`back` なら P も 2100 年に戻る（D は Q のまま）。 */
  const handedOver = (back: boolean) => project([
    hist('P', [{ year: 1000, end: 1700, ...country() }, ...(back ? [{ year: 2100, ...country() }] : [])]),
    hist('Q', [{ year: 1900, ...country('Q') }]),
    hist('D', [{ year: 1000, ...domainOf('P') }, { year: 1900, ...domainOf('Q') }]),
    others[0]!,
    hist('W', [{ year: 0, ...state('W', { parent: 'Q' }) }]),
  ]);

  it.each(TOUCHES.filter(([name]) => name !== '隣の面と合体する'))('%s: 1900 年から別の国の直轄領になるなら、その年の手前で止まる', (_name, op) => {
    const before = handedOver(false);
    const done = op(before);
    for (const year of [1700, 1799]) expect(pictureByPlace(done, year), String(year)).toEqual(pictureByPlace(before, year));
    for (const year of [1900, 3000]) expect(JSON.stringify(at(done, 'D', year)), String(year)).toBe(JSON.stringify(at(before, 'D', year)));
    expect(picture(done, 1950)).toEqual(picture(before, 1950));
    quiet(done);
  });

  it.each([false, true])('国を終わらせる前の確認は、別の国の直轄領になる年を「直轄領に戻る年」と言わない（国が戻る: %s）', (back) => {
    const live = handedOver(back);
    expect(planEnding(live.histories, F('P'), Y(1500), calendar)?.releasedDirectDomains).toEqual([{ featureId: F('D'), returnsAt: null }]);
  });
});

describe('国の側の編集で、国が終わった後の年に居た土地は黙って消えない', () => {
  it('国を全部の年から削除する: 直轄領は、どの年にもふつうの最上位の地物として残る', () => {
    const done = deleteFeature(world(true), 'P');
    expect([1200, 1700, 1850, 1900].map((year) => roleOf(done, 'D', year))).toEqual(Array(4).fill('最上位'));
    quiet(done);
  });

  it('国の最初の続きの歴史の錨を削除する: 国が戻るまでの年の土地は、最上位の地物として残る', () => {
    const done = deleteAnchor(world(true), 'P', 1000);
    expect([1700, 1850, 1900].map((year) => roleOf(done, 'D', year))).toEqual(['最上位', '最上位', 'Pの直轄領']);
    quiet(done);
  });

  it.each([
    ['国を隣の面と合体する', (r: DomainRoot) => merge(r, 1200, ['P', 'W'])],
    ['国を別の上位領域の下へ移す', (r: DomainRoot) => reparent(r, 1200, ['P'], parentExisting(F('W')))],
    ['直轄領だけを最上位へ移す', (r: DomainRoot) => reparent(r, 1200, ['D'], parentNone)],
  ] as const)('%s: どの年にも、直轄領の土地を持つ地物がちょうど 1 つ居る', (_name, op) => {
    for (const returns of [true, false]) {
      const done = op(world(returns));
      for (const year of [1100, 1200, 1699, 1700, 1850, 1900, 3000]) expect(holders(done, year), String(year)).toHaveLength(1);
      quiet(done);
    }
  });

  it('終わった国の土地を継いだ後継の国と、終わった国へ後から入れた州の直轄領が重ならない', () => {
    // P は 1000〜1500 年の 1 枚の面（土地は D の輪）で、1500 年から同じ土地に W2 が居る。H を 1200 年に P の下へ移す。
    const start = project([
      hist('P', [{ year: 1000, end: 1500, features: [leafOf('P', RINGS.D)], vertices: held(RINGS.D) }]),
      hist('H', [{ year: 0, end: 1500, ...state('H') }]),
      hist('W2', [{ year: 1500, features: [leafOf('W2', RINGS.D)], vertices: held(RINGS.D) }]),
    ]);
    expect(issues(start)).toEqual([]);
    const done = reparent(start, 1200, ['H'], parentExisting(F('P')));
    expect(holders(done, 1300)).toHaveLength(1);
    expect(holders(done, 1600)).toEqual(['W2']);
    quiet(done);
  });

  it('国の終わりを延ばす・外すと、国と同じ年に終わっていた直轄領も一緒に続く。違う年に終わらせた直轄領は続かない', () => {
    const withEnd = (end: number) => project([
      hist('P', [{ year: 1000, end: 1700, ...country() }]),
      hist('H', [{ year: 0, ...state('H', { parent: 'P' }) }]),
      hist('D', [{ year: 1000, end, ...domainOf('P') }]),
    ]);
    const years = [1500, 1650, 1750, 1950];
    expect(years.map((year) => roleOf(setEnd(withEnd(1700), 'P', 1000, 1900), 'D', year))).toEqual(['Pの直轄領', 'Pの直轄領', 'Pの直轄領', '居ない']);
    expect(years.map((year) => roleOf(setEnd(withEnd(1700), 'P', 1000, null), 'D', year))).toEqual(Array(4).fill('Pの直轄領'));
    expect(years.map((year) => roleOf(setEnd(withEnd(1600), 'P', 1000, null), 'D', year))).toEqual(['Pの直轄領', '居ない', '居ない', '居ない']);
  });
});

describe('存在しない年の直轄領の記録は、直轄領の歴史の錨や存続期間の編集で現れない', () => {
  it('直轄領を国より新しい年に終わらせてから終わりを延ばす・外しても、国が終わった年から途切れずに居る', () => {
    const start = endHere(project([
      hist('P', [{ year: 1000, ...country() }]),
      hist('H', [{ year: 0, ...state('H', { parent: 'P' }) }]),
      hist('D', [{ year: 1000, ...domainOf('P') }]),
    ]), 'D', 1000, 2500);
    const ended = endHere(start, 'P', 1000, 2000);
    for (const end of [3000, null]) {
      const done = setEnd(ended, 'D', 1000, end);
      expect([1500, 1999].map((year) => roleOf(done, 'D', year))).toEqual(['Pの直轄領', 'Pの直轄領']);
      for (const year of [2000, 2250, 2499, 2500, 2999]) expect(roleOf(done, 'D', year), String(year)).toBe('最上位');
      expect(roleOf(done, 'D', 3000)).toBe(end === null ? '最上位' : '居ない');
      quiet(done);
    }
  });

  /** 0 年からの 1 枚の面（ほかと重ならない所）。上位領域がその年に 1 枚の面なら、直轄領の記録は存在しない。 */
  const plain = (id: string, lon: number) => {
    const ring = [0, 1, 2, 3].map((i) => `${id}${String(i)}`);
    return {
      features: [leafOf(id, ring)],
      vertices: verts([[ring[0]!, lon, 50], [ring[1]!, lon + 5, 50], [ring[2]!, lon + 5, 55], [ring[3]!, lon, 55]]),
    };
  };
  const seat = (id: string, parent: string, lon: number) => {
    const made = plain(id, lon);
    return { features: [{ ...made.features[0]!, parentId: F(parent) }], vertices: made.vertices };
  };

  /**
   * P は 100〜200 年だけ集約地物。D は 100〜200 年が P の直轄領、200〜300 年が P を指す記録、300〜400 年が国 Q の直轄領。
   * `gap` は 200 年からの P: 終わっている（解散）か、1 枚の面か。
   */
  const twoCountries = (gap: 'ended' | 'leaf') => project([
    hist('P', [{ year: 100, end: 200, ...country() }, ...(gap === 'leaf' ? [{ year: 200, ...plain('P', 50) }] : [])]),
    hist('Q', [{ year: 300, end: 400, ...country('Q') }]),
    hist('A', [{ year: 100, end: 200, ...seat('A', 'P', 60) }]),
    hist('B', [{ year: 300, end: 400, ...seat('B', 'Q', 70) }]),
    hist('D', [{ year: 100, ...domainOf('P') }, { year: 200, ...domainOf('P') }, { year: 300, end: 400, ...domainOf('Q') }]),
  ]);

  it('最初の歴史の錨を消してから国を削除しても、存在しなかった年は現れず、最上位で居た年は残る', () => {
    const roles = (r: DomainRoot) => [150, 250, 350].map((year) => roleOf(r, 'D', year));
    expect(roles(twoCountries('ended'))).toEqual(['Pの直轄領', '最上位', 'Qの直轄領']);
    expect(roles(deleteFeature(deleteAnchor(twoCountries('ended'), 'D', 100), 'P'))).toEqual(['居ない', '最上位', 'Qの直轄領']);
    expect(roles(twoCountries('leaf'))).toEqual(['Pの直轄領', '居ない', 'Qの直轄領']);
    const done = deleteFeature(deleteAnchor(twoCountries('leaf'), 'D', 100), 'P');
    expect(roles(done)).toEqual(['居ない', '居ない', 'Qの直轄領']);
    expect(issues(done)).toEqual([]);
  });

  /** P は 100〜200 年と 300〜400 年、Q は 200〜300 年に集約地物。D の 200 年の記録は P、300 年の記録は Q を指す。 */
  const crossing = (gap: 'ended' | 'leaf') => project([
    hist('P', [
      { year: 100, end: 200, ...country() },
      ...(gap === 'leaf' ? [{ year: 200, ...plain('P', 50) }] : []),
      { year: 300, end: 400, ...country() },
    ]),
    hist('Q', [{ year: 200, end: 300, ...country('Q') }, ...(gap === 'leaf' ? [{ year: 300, ...plain('Q', 80) }] : [])]),
    hist('A', [{ year: 100, ...seat('A', 'P', 60) }]),
    hist('B', [{ year: 200, end: 300, ...seat('B', 'Q', 70) }]),
    hist('D', [{ year: 100, ...domainOf('P') }, { year: 200, ...domainOf('P') }, { year: 300, end: 400, ...domainOf('Q') }]),
  ]);

  it('別々の国を指す記録が続くとき、後の歴史の錨を消す・動かしても、前の国の直轄領がその年へ広がって現れない', () => {
    const roles = (r: DomainRoot) => [150, 250, 320, 370].map((year) => roleOf(r, 'D', year));
    const move = (r: DomainRoot) => interval(r, 'D', 300, { op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(350) });
    expect(roles(crossing('leaf'))).toEqual(['Pの直轄領', '居ない', '居ない', '居ない']);
    expect(roles(deleteAnchor(crossing('leaf'), 'D', 300))).toEqual(['Pの直轄領', '居ない', '居ない', '居ない']);
    expect(roles(move(crossing('leaf')))).toEqual(['Pの直轄領', '居ない', '居ない', '居ない']);
    // どちらの国も終わっている年なら、記録はどの年も見えている。消した・動かした歴史の錨の前の記録が、見たとおりに続く。
    expect(roles(crossing('ended'))).toEqual(['Pの直轄領', '最上位', '最上位', '最上位']);
    expect(roles(move(crossing('ended')))).toEqual(['Pの直轄領', '最上位', 'Pの直轄領', '最上位']);
  });

  it.each(['ended', 'leaf', 'not-yet'] as const)('国が戻らない（%s）とき、直轄領の記録の開始年を前へ動かしても、動かした分だけが面として割れて現れない', (gap) => {
    // D の記録は 1500 年と 1800 年から。P は 1600 年まで集約地物（not-yet は 5000 年から）。
    const root = project([
      hist('P', gap === 'not-yet'
        ? [{ year: 5000, ...country() }]
        : [{ year: 1000, end: 1600, ...country() }, ...(gap === 'leaf' ? [{ year: 1600, ...plain('P', 50) }] : [])]),
      hist('A', [{ year: 1000, ...seat('A', 'P', 60) }]),
      hist('D', [{ year: 1500, end: 1650, ...domainOf('P') }, { year: 1800, ...domainOf('P') }]),
    ]);
    const years = [1550, 1620, 1700, 1760, 1850, 4000];
    const was = years.map((year) => roleOf(root, 'D', year));
    const begun = createLiveIntervalBinding(accessOf(root)).start({
      featureId: F('D'),
      anchorId: root.histories.find((h) => h.featureId === F('D'))!.series.entries[1]!.anchor.id,
      op: ANCHOR_INTERVAL_OP.ChangeStart,
      newStart: Y(1750),
    });
    const now = !begun.ok || begun.result.status !== PROCESS_STATUS.Committed ? was : years.map((year) => roleOf(begun.result.status === PROCESS_STATUS.Committed ? begun.result.state : root, 'D', year));
    if (gap === 'ended') expect(now).toEqual(['Pの直轄領', '最上位', '居ない', '最上位', '最上位', '最上位']);
    // 1750 年から先は、全部が居るか、全部が居ないか。
    else expect(new Set(now.slice(3)).size).toBe(1);
  });

  it('まだ始まっていない国の直轄領の歴史の錨の開始年を、存在しない年の中へ動かすと、その年からだけ現れ、触っていない古い歴史の錨は現れない', () => {
    const root = project([
      hist('P', [{ year: 1000, end: 2000, ...country() }]),
      hist('A', [{ year: 1000, ...seat('A', 'P', 60) }]),
      hist('D', [{ year: 500, ...domainOf('P') }, { year: 1000, end: 2000, ...domainOf('P') }]),
    ]);
    const years = [550, 799, 800, 999, 1000, 1999];
    expect(years.map((year) => roleOf(root, 'D', year))).toEqual(['居ない', '居ない', '居ない', '居ない', 'Pの直轄領', 'Pの直轄領']);
    const done = interval(root, 'D', 1000, { op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(800) });
    expect(years.map((year) => roleOf(done, 'D', year))).toEqual(['居ない', '居ない', '最上位', '最上位', 'Pの直轄領', 'Pの直轄領']);
    const first = (r: DomainRoot) => r.histories.find((h) => h.featureId === F('D'))!.series.entries[0]!.anchor.snapshot.features;
    expect(first(done)).toEqual(first(root));
    expect(issues(done)).toEqual([]);
  });

  it('1 枚の面に戻った国の年に直轄領を描いた面で削っても、国がまた直轄領を持つ年の重なりは同じ解決で消える', () => {
    const root = project([
      hist('P', [{ year: 1000, end: 2000, ...country() }, { year: 2000, end: 2500, ...plain('P', 50) }, { year: 2500, ...country() }]),
      hist('A', [{ year: 1000, end: 2000, ...seat('A', 'P', 60) }, { year: 2500, ...seat('A', 'P', 60) }]),
      hist('D', [{ year: 1000, ...domainOf('P') }]),
    ]);
    expect([1500, 2200, 2600].map((year) => roleOf(root, 'D', year))).toEqual(['Pの直轄領', '居ない', 'Pの直轄領']);
    const drawn = draw(root, 1500, 'D');
    expect([1600, 2600].map((year) => holders(drawn, year))).toEqual([['X'], ['X']]);
    expect(issues(drawn)).toEqual(issues(root));
  });

  it('国の記録の種類だけが集約地物から 1 枚の面へ変わっても、国が終わった後に居た土地は最上位の地物として残る', () => {
    const before = [
      hist('P', [{ year: 1000, end: 2000, ...country() }]),
      hist('D', [{ year: 1000, ...domainOf('P') }]),
    ];
    const after = [hist('P', [{ year: 1000, end: 2000, ...plain('P', 50) }]), before[1]!];
    const settled = { ...project([]), histories: settleVacatedAggregates(before, after, calendar) };
    expect(roleOf(settled, 'D', 2500)).toBe('最上位');
  });

  it('重なりの解決で直轄領を削るとき、存在しない年の別の国を指す記録までは削らない', () => {
    // D は 100 年から P の直轄領、200 年から Q を指す記録。P は 200 年に終わり、Q は 300 年から。200〜300 年の D は居ない。
    const root = project([
      hist('P', [{ year: 100, end: 200, ...country() }]),
      hist('Q', [{ year: 300, ...country('Q') }]),
      hist('A', [{ year: 100, ...seat('A', 'P', 60) }]),
      hist('B', [{ year: 300, ...seat('B', 'Q', 70) }]),
      hist('D', [{ year: 100, ...domainOf('P') }, { year: 200, ...domainOf('Q') }]),
    ]);
    expect([150, 250, 350].map((year) => roleOf(root, 'D', year))).toEqual(['Pの直轄領', '居ない', 'Qの直轄領']);
    const drawn = draw(root, 150, 'D');
    expect([150, 350].map((year) => holders(drawn, year))).toEqual([['X'], ['X']]);
    const recordAt = (r: DomainRoot) => r.histories.find((h) => h.featureId === F('D'))!.series.entries.find((e) => e.start.year === 200)!.anchor.snapshot;
    expect(recordAt(drawn).features).toEqual(recordAt(root).features);
  });

  it('後の記録が別の国を指すとき、直轄領の削除や終わりが、その記録まで削らない', () => {
    // D は 100 年から P の直轄領、300 年から Q を指す記録。P は 200 年で終わり、Q は 300 年から。
    const root = project([
      hist('P', [{ year: 100, end: 200, ...country() }]),
      hist('Q', [{ year: 300, ...country('Q') }]),
      hist('A', [{ year: 100, ...seat('A', 'P', 60) }]),
      hist('B', [{ year: 300, ...seat('B', 'Q', 70) }]),
      hist('D', [{ year: 100, ...domainOf('P') }, { year: 300, ...domainOf('Q') }]),
    ]);
    const drawn = draw(root, 250, 'D');
    expect(roleOf(drawn, 'D', 150)).toBe('Pの直轄領');
    const ended = endHere(root, 'D', 100, 250);
    expect([150, 220, 270, 350].map((year) => roleOf(ended, 'D', year))).toEqual(['Pの直轄領', '最上位', '居ない', 'Qの直轄領']);
    const edited = edit(root, 'D', 250, rename);
    expect([220, 270, 350].map((year) => at(edited, 'D', year)?.attributes.name)).toEqual(['Pの名 直轄領', '旧領', 'Qの名 直轄領']);
    expect(roleOf(edited, 'D', 350)).toBe('Qの直轄領');
  });
});

describe('最上位の地物として残った直轄領を 2 回以上直しても、1 回目と同じ年で止まる', () => {
  const moveCorner = (r: DomainRoot, year: number): DomainRoot => edit(r, 'D', year, (f) => f, [['d2', 22, 12]]);
  const nameAt = (r: DomainRoot, year: number): string => `${String(at(r, 'D', year)?.attributes.name)}/${roleOf(r, 'D', year)}`;

  it('名前を変えてから「この年で終了する」: 国が戻る年からの直轄領は残る', () => {
    const before = world(true);
    const done = endHere(edit(before, 'D', 1800, rename), 'D', 1800, 1850);
    expect([1849, 1850, 1900, 3000].map((year) => roleOf(done, 'D', year))).toEqual(['最上位', '居ない', 'Pの直轄領', 'Pの直轄領']);
    for (const year of [1900, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it.each([
    ['名前を変えてから同じ年に頂点を動かす', (r: DomainRoot) => moveCorner(edit(r, 'D', 1800, rename), 1800)],
    ['頂点を動かしてから同じ年に名前を変える', (r: DomainRoot) => edit(moveCorner(r, 1800), 'D', 1800, rename)],
    ['名前を変えてから後の年に頂点を動かす', (r: DomainRoot) => moveCorner(edit(r, 'D', 1800, rename), 1850)],
    ['頂点を動かしてから前の年に名前を変える', (r: DomainRoot) => edit(moveCorner(r, 1850), 'D', 1750, rename)],
    ['名前を変えてから分割する', (r: DomainRoot) => split(edit(r, 'D', 1800, rename), 'D', 1850)],
    ['頂点を動かしてから同じ年に分割する', (r: DomainRoot) => split(moveCorner(r, 1800), 'D', 1800)],
    ['名前を変えてから穴をあける', (r: DomainRoot) => drill(edit(r, 'D', 1800, rename), 'D', 1850)],
    ['名前を変えてから別の上位領域の下へ移す', (r: DomainRoot) => reparent(edit(r, 'D', 1800, rename), 1850, ['D'], parentExisting(F('W')))],
  ] as const)('%s: 国が戻る年からは、どの地物も変わらない', (_name, ops) => {
    const before = world(true);
    const done = ops(before);
    expect(nameAt(done, 1950)).toBe('Pの名 直轄領/Pの直轄領');
    for (const year of [1900, 1950, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it('名前を変えてから隣の面と合体する: 国が戻る年からの直轄領は残る', () => {
    const done = merge(edit(world(true), 'D', 1800, rename), 1850, ['D', 'W']);
    expect([1900, 3000].map((year) => roleOf(done, 'D', year))).toEqual(['Pの直轄領', 'Pの直轄領']);
    for (const year of [1900, 3000]) expect(holders(done, year), String(year)).toEqual(['D']);
    quiet(done);
  });

  /** 直轄領の土地の中に、その下位領域として面 X を描く。 */
  const drawInside = (r: DomainRoot, year: number): DomainRoot =>
    committed(r, createLiveAddBinding(accessOf(r)).startProcess(createEditProposal(F('X'), Y(year), {
      feature: leafOf('X', ['x0', 'x1', 'x2', 'x3'], { parent: 'D' }),
      vertices: verts([['x0', 13, 3], ['x1', 17, 3], ['x2', 17, 7], ['x3', 13, 7]]),
      sharedCandidateIds: new Map(),
    })));

  it('直した後の直轄領の中に下位領域を描く: 国が戻る年からは、1 回目に描いたときと同じく国の下位領域になる', () => {
    const first = drawInside(world(true), 1850);
    const second = drawInside(edit(world(true), 'D', 1800, rename), 1850);
    for (const done of [first, second]) {
      expect([1850, 1900, 3000].map((year) => [roleOf(done, 'D', year), roleOf(done, 'X', year), holders(done, year)])).toEqual([
        ['最上位', 'Dの下', ['X']], ['Pの直轄領', 'Pの下', ['X']], ['Pの直轄領', 'Pの下', ['X']],
      ]);
      quiet(done);
    }
  });

  it('途切れた後に戻る直轄領: 終わらせた年より古い年を後から直しても、戻る年からの記録は変わらない', () => {
    const before = world(true);
    const ended = endHere(edit(before, 'D', 1800, rename), 'D', 1800, 1850);
    const done = moveCorner(ended, 1820);
    expect([1820, 1860, 1900].map((year) => roleOf(done, 'D', year))).toEqual(['最上位', '居ない', 'Pの直轄領']);
    for (const year of [1900, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it('別の国の直轄領になる年の手前で、2 回目も止まる', () => {
    const before = project([
      hist('P', [{ year: 1000, end: 1700, ...country() }]),
      hist('Q', [{ year: 1900, ...country('Q') }]),
      hist('D', [{ year: 1000, ...domainOf('P') }, { year: 1900, ...domainOf('Q') }]),
      hist('H', [{ year: 0, ...state('H', { parent: 'P' }) }]),
      hist('W', [{ year: 0, ...state('W', { parent: 'Q' }) }]),
    ]);
    const done = moveCorner(edit(before, 'D', 1800, rename), 1850);
    for (const year of [1900, 1950, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it('保存の前の予告も、2 回目に同じ年を言う', () => {
    const before = world(true);
    const once = edit(before, 'D', 1800, rename);
    const stops = (r: DomainRoot, year: number) => dissolvedStayIn(existenceIndexOf(r.histories, calendar), F('D'), Y(year))?.stopsAt?.year;
    expect([1750, 1800, 1850].map((year) => stops(once, year))).toEqual([1750, 1800, 1850].map((year) => stops(before, year)));
    expect(stops(once, 1850)).toBe(1900);
    expect([1650, 1950].map((year) => stops(once, year))).toEqual([undefined, undefined]);
  });

  it.each([
    // D は 0 年からふつうの最上位の地物で、1900 年から国 Q の直轄領の記録。D が直轄領として指す国は、どの年にも解散していない。
    ['指す国がどの年にも解散していない', () => project([
      hist('Q', [{ year: 1900, ...country('Q') }]),
      hist('H', [{ year: 0, ...state('H', { parent: 'Q' }) }]),
      hist('D', [{ year: 0, ...state('D') }, { year: 1900, ...domainOf('Q') }]),
      hist('W', [{ year: 0, ...state('W') }]),
    ])],
    // D は 0 年からふつうの最上位の地物で、1900 年から国 P の直轄領の記録。P は 1700〜1900 年に解散しているが、D の印の無い記録は
    // 解散より前から続いている（解散の年に直してできた記録ではない）。
    ['指す国は編集の年に解散しているが、印の無い記録は解散の前から続いている', () => project([
      hist('P', [{ year: 1000, end: 1700, ...country() }, { year: 1900, ...country() }]),
      hist('H', [{ year: 0, ...state('H', { parent: 'P' }) }]),
      hist('D', [{ year: 0, ...state('D') }, { year: 1900, ...domainOf('P') }]),
      hist('W', [{ year: 0, ...state('W') }]),
    ])],
  ] as const)('解散の年に直したのではない地物（ふつうの地物の後の年に直轄領の記録がある。%s）は、今までどおり後の年へ続く', (_name, make) => {
    const before = make();
    quiet(before);
    expect(dissolvedStayIn(existenceIndexOf(before.histories, calendar), F('D'), Y(1800))).toBeUndefined();
    const moved = moveCorner(before, 1800);
    expect(getVertex(verticesAt(moved, Y(1950)), asVertexId('d2'))?.coordinate).toEqual({ lon: 22, lat: 12 });
    // 1800 年で終わらせると、1900 年の歴史の錨から再び存在する。
    expect([1850, 1950].map((year) => roleOf(endHere(before, 'D', 0, 1800), 'D', year))).toEqual(['居ない', roleOf(before, 'D', 1950)]);
    expect(roleOf(merge(before, 1800, ['D', 'W']), 'D', 1950)).toBe('居ない');
  });

  it('国の居る年に外へ移した直轄領（印の無い記録が、解散より前の年から続く）には、止まる年を答えない', () => {
    // D は P の直轄領（1000〜1500 年）、ふつうの最上位の地物（1500〜1900 年）、Q の直轄領（1900 年〜）。P は 1700 年に終わる。
    const root = project([
      hist('P', [{ year: 1000, ...country() }, { year: 1500, end: 1700, ...country() }]),
      hist('Q', [{ year: 1900, ...country('Q') }]),
      hist('H', [{ year: 0, ...state('H', { parent: 'P' }) }]),
      hist('D', [{ year: 1000, ...domainOf('P') }, { year: 1500, ...state('D') }, { year: 1900, ...domainOf('Q') }]),
      hist('W', [{ year: 0, ...state('W', { parent: 'Q' }) }]),
    ]);
    quiet(root);
    expect([1200, 1600, 1800, 1950].map((year) => roleOf(root, 'D', year))).toEqual(['Pの直轄領', '最上位', '最上位', 'Qの直轄領']);
    expect([1600, 1800].map((year) => dissolvedStayIn(existenceIndexOf(root.histories, calendar), F('D'), Y(year)))).toEqual([undefined, undefined]);
  });

  it('直轄領の開始年を国が終わっている年の中へ動かし、その年に直した後でも、2 回目は同じ年で止まる', () => {
    const before = interval(world(true), 'D', 1000, { op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(1750) });
    const done = moveCorner(edit(before, 'D', 1750, rename), 1800);
    expect(getVertex(verticesAt(done, Y(1850)), asVertexId('d2'))?.coordinate).toEqual({ lon: 22, lat: 12 });
    for (const year of [1900, 1950, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });
});

describe('最上位の地物として残った直轄領を、所属変更・合体（結合）の行き先にする', () => {
  /** 地物 `id` の、`year` に効いている記録そのもの（読む側の解釈を通さない）。 */
  const recordOf = (r: DomainRoot, id: string, year: number): Feature | undefined => {
    const entries = r.histories.find((h) => h.featureId === F(id))?.series.entries ?? [];
    return [...entries].reverse().find((e) => e.start.year <= year && (e.end === null || year < e.end.year))?.anchor.snapshot.features.find((f) => f.id === F(id));
  };
  const INTO: ReadonlyArray<readonly [string, (r: DomainRoot, year: number) => DomainRoot]> = [
    ['隣の面をその下へ移す', (r, year) => reparent(r, year, ['W'], parentExisting(F('D')))],
    ['隣の面を、その下に新しく作る上位領域へ移す', (r, year) => reparent(r, year, ['W'], parentCreate({ name: '後継' }, parentExisting(F('D'))))],
  ];

  it.each(INTO)('%s: 国が 1900 年に戻るなら、1900 年からはどの地物も確定の前のまま。行き先の記録に国への所属は残らない', (_name, op) => {
    const before = world(true);
    const done = op(before, 1800);
    expect([roleOf(done, 'D', 1850), at(done, 'D', 1850)?.kind]).toEqual(['最上位', 'aggregate']);
    expect(roleOf(done, 'W', 1850)).not.toBe('最上位');
    expect([recordOf(done, 'D', 1850)?.parentId, recordOf(done, 'D', 1850)?.kind]).toEqual([undefined, 'aggregate']);
    expect(JSON.stringify(recordOf(done, 'D', 1950))).toBe(JSON.stringify(recordOf(before, 'D', 1950)));
    for (const year of [500, 1200, 1699, 1700, 1799, 1900, 1950, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it.each(INTO)('%s: 国が戻らないなら、行き先はずっとふつうの上位領域で、記録に国への所属は残らない', (_name, op) => {
    const done = op(world(false), 1800);
    for (const year of [1800, 3000]) {
      expect([recordOf(done, 'D', year)?.parentId, recordOf(done, 'D', year)?.kind], String(year)).toEqual([undefined, 'aggregate']);
      expect(roleOf(done, 'W', year), String(year)).not.toBe('最上位');
    }
    quiet(done);
  });

  it.each(INTO)('%s: 直した後の直轄領を行き先にしても、同じ年で止まる', (_name, op) => {
    const before = edit(world(true), 'D', 1800, rename);
    const done = op(before, 1850);
    expect(roleOf(done, 'W', 1850)).not.toBe('最上位');
    for (const year of [1799, 1800, 1849, 1900, 1950, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it('移す地物が国の戻る年より後に持つ歴史の錨は、書き換えない', () => {
    const before = edit(world(true), 'W', 1950, (f) => withAttributes(f, withName(f.attributes, '東')));
    const done = reparent(before, 1800, ['W'], parentExisting(F('D')));
    expect([1850, 1899, 1900, 1950, 3000].map((year) => roleOf(done, 'W', year))).toEqual(['Dの下', 'Dの下', '最上位', '最上位', '最上位']);
    const laterAnchors = (r: DomainRoot) => r.histories.find((h) => h.featureId === F('W'))!.series.entries.filter((e) => e.start.year >= 1950);
    expect(laterAnchors(done)).toEqual(laterAnchors(before));
    for (const year of [1900, 1950, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it('所属変更の予告は、国の戻る年で止まると言う', () => {
    const plans = (r: DomainRoot, year: number) =>
      planParentCarry(r.histories, [F('W')], { kind: CARRY_DESTINATION.Existing, parentId: F('D') }, Y(year), calendar);
    expect(plans(world(true), 1800).map((p) => p.stopsAt?.year)).toEqual([1900]);
    expect(plans(edit(world(true), 'D', 1800, rename), 1850).map((p) => p.stopsAt?.year)).toEqual([1900]);
    expect(plans(world(false), 1800).map((p) => p.stopsAt)).toEqual([null]);
  });

  /** W の右隣に最上位の面 V を足した世界。 */
  const withV = (r: DomainRoot): DomainRoot => project([
    ...r.histories,
    hist('V', [{ year: 0, features: [leafOf('V', ['w1', 'v1', 'v2', 'w2'])], vertices: verts([['w1', 30, 0], ['v1', 40, 0], ['v2', 40, 10], ['w2', 30, 10]]) }]),
  ]);
  const resultOf = (r: DomainRoot, year: number): string =>
    String(featuresAt(r, Y(year)).find((f) => f.kind === 'leaf' && !['H', 'D', 'W', 'V'].includes(String(f.id)) && !isDirectDomainLeaf(f))?.id);

  it('隣の 2 つの面を合体（結合）して、結果地物をその下に置く: 国が戻る年からは、結果地物は最上位で続き、国と直轄領の記録は変わらない', () => {
    const before = withV(world(true));
    const done = merge(before, 1800, ['W', 'V'], parentExisting(F('D')));
    const result = resultOf(done, 1850);
    expect([roleOf(done, 'D', 1850), at(done, 'D', 1850)?.kind, roleOf(done, result, 1850)]).toEqual(['最上位', 'aggregate', 'Dの下']);
    expect([recordOf(done, 'D', 1850)?.parentId, recordOf(done, 'D', 1850)?.kind]).toEqual([undefined, 'aggregate']);
    for (const year of [1900, 1950, 3000]) {
      expect(roleOf(done, result, year), String(year)).toBe('最上位');
      for (const id of ['P', 'H', 'D']) expect(JSON.stringify(at(done, id, year)), `${id} ${String(year)}`).toBe(JSON.stringify(at(before, id, year)));
      expect(featuresAt(done, Y(year)).map((f) => String(f.id)).sort(), String(year)).toEqual(['D', 'H', 'P', result].sort());
    }
    for (const year of [500, 1200, 1699, 1700, 1799]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it('国が戻らない世界で合体（結合）の結果地物をその下に置く: 行き先の記録に国への所属は残らない', () => {
    const done = merge(withV(world(false)), 1800, ['W', 'V'], parentExisting(F('D')));
    expect([recordOf(done, 'D', 3000)?.parentId, recordOf(done, 'D', 3000)?.kind]).toEqual([undefined, 'aggregate']);
    expect(roleOf(done, resultOf(done, 3000), 3000)).toBe('Dの下');
    quiet(done);
  });
});

describe('最上位の地物として残った直轄領を広げて隣と重ね、重なりの解決で隣を削る', () => {
  /** 直轄領 D の上の辺の北に、最上位の面 Z を足した世界。 */
  const withZ = (r: DomainRoot): DomainRoot => project([
    ...r.histories,
    hist('Z', [{ year: 0, features: [leafOf('Z', ['z0', 'z1', 'z2', 'z3'])], vertices: verts([['z0', 12, 11], ['z1', 18, 11], ['z2', 18, 15], ['z3', 12, 15]]) }]),
  ]);
  /** D の上の辺に頂点を足して Z の中まで伸ばし、聞かれた重なりは D を残して Z を削る。 */
  const spikeInto = (r: DomainRoot, year: number, bindingOf: (access: ReturnType<typeof accessOf>) => ReturnType<typeof createLiveEditBinding>): DomainRoot => {
    const target = leafAt(r, 'D', year);
    const ring = target.shape.rings[0]!;
    const [a, b] = [asVertexId('d2'), asVertexId('p')];
    const added = createVertex(asVertexId(`spike${String(year)}`), { lon: 15, lat: 13 });
    const proposal = createEditProposal(F('D'), Y(year), {
      feature: withLeafShape(target, createShape([createTerritoryRing(ring.id, ring.vertexIds.flatMap((v) => (v === a ? [v, added.id] : [v])))])),
      vertices: [added],
      edgeInsert: { startVertexId: a, endVertexId: b, vertexId: added.id },
    });
    const binding = bindingOf(accessOf(r));
    const asked = binding.startProcess(proposal);
    if (asked.status !== PROCESS_STATUS.ConflictsPending) throw new Error(asked.status);
    return committed(r, applyToEnd(binding, proposal)(asked.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: F('D'), adjustFeatureId: F('Z') }))));
  };
  const cornersOf = (r: DomainRoot, id: string, year: number): string[] => {
    const store = verticesAt(r, Y(year));
    return leafAt(r, id, year).shape.rings[0]!.vertexIds.map((v) => {
      const c = getVertex(store, v)!.coordinate;
      return `${String(c.lon)},${String(c.lat)}`;
    });
  };

  it.each([
    ['編集の束ね', (access: ReturnType<typeof accessOf>) => createLiveEditBinding(access)],
    ['形を変える編集の束ね', (access: ReturnType<typeof accessOf>) => createLiveShapeEditBinding(access, UI_COMMAND_LABEL.VertexAdd)],
  ] as const)('%s: 国が戻る年からは、削った隣の面も確定の前の形のまま', (_name, bindingOf) => {
    const before = withZ(world(true));
    const done = spikeInto(before, 1800, bindingOf);
    expect(cornersOf(done, 'Z', 1850)).not.toEqual(cornersOf(before, 'Z', 1850));
    expect(cornersOf(done, 'D', 1850)).toContain('15,13');
    for (const year of [500, 1200, 1699, 1700, 1799, 1900, 1950, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it('直した後の直轄領を広げても、同じ年で削りが止まる', () => {
    const before = edit(withZ(world(true)), 'D', 1800, rename);
    const done = spikeInto(before, 1850, createLiveEditBinding);
    expect(cornersOf(done, 'Z', 1850)).not.toEqual(cornersOf(before, 'Z', 1850));
    for (const year of [1799, 1800, 1849, 1900, 1950, 3000]) expect(picture(done, year), String(year)).toEqual(picture(before, year));
    quiet(done);
  });

  it('国が戻らないなら、削った隣の面はずっと削った形のまま', () => {
    const done = spikeInto(withZ(world(false)), 1800, createLiveEditBinding);
    expect(cornersOf(done, 'Z', 3000)).toEqual(cornersOf(done, 'Z', 1850));
    expect(cornersOf(done, 'D', 3000)).toContain('15,13');
    quiet(done);
  });
});

describe('最上位の地物として残った直轄領の角を、離れた面の角へ吸着する（B646）', () => {
  // D の右の角 d2（東経 20 度）を、離れた面 Z の角 z（東経 22 度）へ吸着する。K は角 d1・d2 を使う面。
  const bare = project([
    ...world(true).histories.filter((h) => h.featureId !== F('W')),
    hist('Z', [{ year: 0, features: [leafOf('Z', ['z', 'z1', 'z2', 'z3'])], vertices: verts([['z', 22, 10], ['z1', 25, 10], ['z2', 25, 14], ['z3', 22, 14]]) }]),
    hist('Y', [{ year: 0, features: [leafOf('Y', ['y', 'y1', 'y2'])], vertices: verts([['y', 19, 12], ['y1', 19, 14], ['y2', 16, 14]]) }]),
  ]);
  const snap = (id: string, year: number, dragged: string, target: string) => (r: DomainRoot): DomainRoot =>
    committed(r, createLiveEditBinding(accessOf(r)).startProcess(createEditProposal(F(id), Y(year), {
      feature: leafAt(r, id, year),
      vertices: [createVertex(asVertexId(dragged), getVertex(verticesAt(r, Y(year)), asVertexId(target))!.coordinate)],
      sharePair: { dragged: asVertexId(dragged), target: asVertexId(target) },
    })));
  const add = (id: string, year: number, corners: readonly string[], own: Parameters<typeof verts>[0]) => (r: DomainRoot): DomainRoot =>
    committed(r, createLiveAddBinding(accessOf(r)).startProcess(createEditProposal(F(id), Y(year), {
      feature: leafOf(id, corners),
      vertices: [...verts(own), ...[...verticesAt(r, Y(year)).byId.values()].filter((v) => corners.includes(String(v.id)))],
      sharedCandidateIds: new Map(),
    })));
  const addK = add('K', 1750, ['d1', 'k1', 'k2', 'd2'], [['k1', 24, 0], ['k2', 24, 8]]);
  const YEARS = [1700, 1750, 1799, 1800, 1850, 1899, 1900, 1950, 3000];
  const pictures = (r: DomainRoot) => YEARS.map((year) => picture(r, year));
  const cornersOf = (r: DomainRoot, id: string, year: number) => leafAt(r, id, year).shape.rings[0]!.vertexIds.map(String);

  it('B1046: 国が戻ると、吸着先の面に追加した飛び地の角だけが直轄領と一緒に戻る', () => {
    const land = (r: DomainRoot) => {
      const target = leafAt(r, 'Z', 1500);
      const island = createTerritoryRing(asRingId('island'), ['d2', 'k1', 'k2'].map(asVertexId));
      const binding = createLiveShapeEditBinding(accessOf(r), UI_COMMAND_LABEL.RingAdd, true);
      return committed(r, binding.startProcess(createEditProposal(F('Z'), Y(1500), {
        feature: withLeafShape(target, createShape([...target.shape.rings, island])),
        vertices: verts([['k1', 24, 5], ['k2', 26, 8]]),
        reusedVertices: held(['d2']),
      })));
    };
    const attach = snap('D', 1800, 'd2', 'z');
    const first = attach(land(bare));
    const last = land(reopen(attach(bare)));
    const corners = (r: DomainRoot, year: number) => leafAt(r, 'Z', year).shape.rings.map((ring) => ring.vertexIds[0]);
    expect(corners(first, 1900)).toEqual(['z', 'd2']);
    expect(corners(last, 1799)).toEqual(['z', 'd2']);
    expect(corners(last, 1800)).toEqual(['z', 'z']);
    expect(corners(last, 1900)).toEqual(['z', 'd2']);
    const records = (r: DomainRoot) => r.histories.find((h) => h.featureId === F('Z'))!.series.entries;
    expect(records(last)).toEqual(records(first));
    expect(last.snapMarks).toEqual(first.snapMarks);
    expect(pictures(last)).toEqual(pictures(first));
    quiet(last);
  });

  it.each([
    ['吸着だけ', [snap('D', 1800, 'd2', 'z')]],
    ['吸着した後、同じ角を 1850 年に動かす', [snap('D', 1800, 'd2', 'z'), (r: DomainRoot) => edit(r, 'D', 1850, (f) => f, [['z', 21, 10]])]],
    ['1800 年に吸着した後、1760 年に別の面の角 y へ吸着する', [snap('D', 1800, 'd2', 'z'), snap('D', 1760, 'd2', 'y')]],
    ['1800 年に吸着した後、1850 年に別の面の角 y へ吸着し直す', [snap('D', 1800, 'd2', 'z'), snap('D', 1850, 'z', 'y')]],
    ['1770 年に直轄領の角を動かしてから、1800 年に吸着する', [(r: DomainRoot) => edit(r, 'D', 1770, (f) => f, [['d2', 20, 9]]), snap('D', 1800, 'd2', 'z')]],
  ] as const)('%s: 角を共有する面を 1750 年に後から足しても先に足しても、国が戻る年から角は元へ戻る', (_name, steps) => {
    const run = (r: DomainRoot, list: readonly ((root: DomainRoot) => DomainRoot)[]) => list.reduce((root, step) => step(root), r);
    const first = run(bare, [addK, ...steps]);
    const last = run(bare, [...steps, addK]);
    expect(cornersOf(last, 'K', 1800)).toContain('z');
    expect(cornersOf(last, 'K', 1900)).toContain('d2');
    expect(pictures(last)).toEqual(pictures(first));
    quiet(last);
    expect(pictures(addK(reopen(run(bare, steps))))).toEqual(pictures(first));
  });

  // 分割は、片の角の番号を作り直して書き置きも書き換える。番号は順番で変わるので、地物ごとの座標だけを比べる。
  const outlines = (r: DomainRoot) => YEARS.map((year) => {
    const store = verticesAt(r, Y(year));
    return featuresAt(r, Y(year)).map((f) => JSON.stringify([
      f.attributes.name,
      f.kind === 'leaf' ? f.shape.rings.map((ring) => ring.vertexIds.map((v) => getVertex(store, v)!.coordinate).map((c) => `${String(c.lon)},${String(c.lat)}`).sort()) : [],
    ])).sort();
  });
  const cutD = (year: number) => (r: DomainRoot) => split(r, 'D', year, 17);
  /** 面 K を 1750 年に足す。分割は角の番号を替えるので、共有する角を場所で引く。 */
  const addAtCorners = (r: DomainRoot): DomainRoot => {
    const idAt = (lon: number, lat: number) => {
      const store = verticesAt(r, Y(1750));
      return featuresAt(r, Y(1750)).flatMap((f) => (f.kind === 'leaf' ? f.shape.rings.flatMap((ring) => ring.vertexIds) : []))
        .find((v) => getVertex(store, v)!.coordinate.lon === lon && getVertex(store, v)!.coordinate.lat === lat)!;
    };
    return add('K', 1750, [String(idAt(20, 0)), 'k1', 'k2', String(idAt(20, 10))], [['k1', 24, 0], ['k2', 24, 8]])(r);
  };
  /** その年に東経 20 度・北緯 10 度の角を持つ、分割でできた片の角を、z へ吸着する（分割で番号が替わるので、場所で引く）。 */
  const snapPiece = (year: number) => (r: DomainRoot): DomainRoot => {
    const store = verticesAt(r, Y(year));
    const piece = featuresAt(r, Y(year)).find((f) => f.attributes.name === '片');
    if (piece?.kind !== 'leaf') throw new Error('片が居ない');
    const corner = piece.shape.rings[0]!.vertexIds.find((v) => getVertex(store, v)!.coordinate.lon === 20 && getVertex(store, v)!.coordinate.lat === 10)!;
    return snap(String(piece.id), year, String(corner), 'z')(r);
  };
  it.each([
    ['吸着した後、1750 年に分割する', [snap('D', 1800, 'd2', 'z'), cutD(1750)]],
    ['吸着した後、1820 年に分割する', [snap('D', 1800, 'd2', 'z'), cutD(1820)]],
    ['1750 年に分割した後で吸着する', [cutD(1750), snapPiece(1800)]],
    ['国の居る 1200 年に分割した後で吸着する', [cutD(1200), snapPiece(1800)]],
  ] as const)('%s: 角を共有する面を後から足しても先に足しても、どの年も同じ形', (_name, steps) => {
    const run = (r: DomainRoot, list: readonly ((root: DomainRoot) => DomainRoot)[]) => list.reduce((root, step) => step(root), r);
    const first = run(bare, [addAtCorners, ...steps]);
    const last = run(bare, [...steps, addAtCorners]);
    expect(outlines(last)).toEqual(outlines(first));
    quiet(last);
  });

  it.each([
    ['国の終わった後に残った直轄領', () => bare],
    ['ふつうの面', () => project(bare.histories.filter((h) => h.featureId !== F('P')).map((h) =>
      h.featureId === F('D') ? hist('D', [{ year: 1000, ...state('D') }]) : h.featureId === F('H') ? hist('H', [{ year: 0, ...state('H') }]) : h))],
  ] as const)('%s: 1800 年に吸着した後、1200 年に分割すると、1750 年からの面をいつ足しても片の角が吸着に付いて行く（B995）', (_name, make) => {
    const steps = [snap('D', 1800, 'd2', 'z'), cutD(1200)] as const;
    const run = (r: DomainRoot, list: readonly ((root: DomainRoot) => DomainRoot)[]) => list.reduce((root, step) => step(root), r);
    const [first, last] = [run(make(), [addAtCorners, ...steps]), run(make(), [...steps, addAtCorners])];
    const cornersAt = (r: DomainRoot, name: string) => {
      const f = featuresAt(r, Y(1850)).find((x) => x.attributes.name === name);
      if (f?.kind !== 'leaf') throw new Error(`${name} が居ない`);
      return f.shape.rings.flatMap((ring) => ring.vertexIds).map((v) => getVertex(verticesAt(r, Y(1850)), v)!.coordinate).map((c) => `${String(c.lon)},${String(c.lat)}`);
    };
    for (const r of [first, last]) {
      expect(cornersAt(r, 'Kの名')).toContain('22,10');
      expect(cornersAt(r, '片')).toContain('22,10');
      const piece = featuresAt(r, Y(1850)).find((f) => f.attributes.name === '片')!;
      expect(cornersOf(r, String(piece.id), 1850)).toContain('z');
      expect(leafAt(r, 'D', 1850).shape.rings).toHaveLength(1);
      quiet(r);
    }
    expect(outlines(last)).toEqual(outlines(first));
  });

  it.each([
    ['国の戻った後の年に改名した面が吸着先の角を引く', []],
    ['隣の年にも別の面が同じ角へ吸着してある', [snap('Y', 1770, 'y', 'd2')]],
  ] as const)('前からある吸着の後の年に直轄領を分割しても、吸着した角の面を後から足した場合と先に足した場合で同じ: %s', (_name, more) => {
    const steps = [
      snap('Z', 1750, 'z', 'd2'),
      (r: DomainRoot) => edit(r, 'Z', 1950, rename),
      (r: DomainRoot) => edit(r, 'D', 1200, (f) => f, [['d2', 21, 10]]),
      ...more,
      (r: DomainRoot) => split(r, 'D', 1800, 17),
    ];
    const addK3 = add('K3', 1740, ['z', 'k1', 'k2'], [['k1', 24, 5], ['k2', 22, 5]]);
    const run = (r: DomainRoot, list: readonly ((root: DomainRoot) => DomainRoot)[]) => list.reduce((root, step) => step(root), r);
    const [first, last] = [run(bare, [addK3, ...steps]), run(bare, [...steps, addK3])];
    expect(outlines(last)).toEqual(outlines(first));
    for (const r of [first, last]) {
      // 吸着を戻す記録はどの確定でも追加されない。既存の吸着を戻すと、離れた角の番号（z・y）へ戻る記録が残る。
      expect((r.snapMarks ?? []).filter((m) => m.undoesSnap)).toEqual([]);
      for (const year of YEARS.filter((y) => y >= 1750)) {
        const at1 = featuresAt(r, Y(year)).flatMap((f) => (f.kind === 'leaf' ? f.shape.rings.flatMap((ring) => ring.vertexIds) : []))
          .filter((v) => { const c = getVertex(verticesAt(r, Y(year)), v)!.coordinate; return c.lon === 21 && c.lat === 10; });
        expect(new Set(at1).size, `${String(year)} 年の (21,10) の頂点の番号`).toBe(1);
      }
      quiet(r);
    }
  });

  it.each([
    ['直轄領', true],
    ['ふつうの面', false],
  ])('%s: 吸着と描く順によらず、角が同じ位置にある年は頂点が 1 つ（B974）', (_label, direct) => {
    const one = (id: 'D' | 'H', year: number) => hist(id, [{ year, ...state(id) }]);
    const start = direct ? bare : project(bare.histories.filter((h) => h.featureId !== F('P'))
      .map((h) => (h.featureId === F('D') ? one('D', 1000) : h.featureId === F('H') ? one('H', 0) : h)));
    const verticesIn = (r: DomainRoot, year: number) => new Set(featuresAt(r, Y(year))
      .flatMap((f) => (f.kind === 'leaf' ? f.shape.rings.flatMap((ring) => ring.vertexIds) : [])));
    const on = (r: DomainRoot, year: number, lon: number, lat: number) => [...verticesIn(r, year)].filter((v) => {
      const c = getVertex(verticesAt(r, Y(year)), v)!.coordinate;
      return c.lon === lon && c.lat === lat;
    }).map(String);
    const steps = (lon: number | null) => [
      snap('D', 1800, 'd2', 'y'),
      (r: DomainRoot) => edit(r, 'D', 1810, rename),
      (r: DomainRoot) => edit(r, 'Y', 1830, (f) => f, [['y', 18, 11]]),
      ...(lon === null ? [] : [(r: DomainRoot) => split(r, 'D', 1860, lon)]),
    ];
    const unsnapped = add('K', 1740, ['k0', 'k1', 'k2', 'k3'], [['k0', 20, 0], ['k1', 24, 0], ['k2', 24, 8], ['k3', 20, 10]]);
    const snapped = (r: DomainRoot) =>
      add('K', 1740, [on(r, 1740, 20, 0)[0]!, 'k1', 'k2', on(r, 1740, 20, 10)[0]!], [['k1', 24, 0], ['k2', 24, 8]])(r);
    const run = (list: readonly ((r: DomainRoot) => DomainRoot)[]) => list.reduce((r, step) => step(r), start);
    // 吸着が効いている間（1800 年から、直轄領は国が戻る 1900 年の手前まで）は、D の角はここに無い。
    const apart = direct ? [1740, 1750, 1780, 1900, 3000] : [1740, 1750, 1780];
    // 分割の有無と切る場所によらない。
    for (const lon of [null, 14, 17]) {
      const last = run([...steps(lon), unsnapped]);
      for (const year of apart) expect(on(last, year, 20, 10), `${String(lon)} ${String(year)}`).toEqual(['d2']);
      expect(on(last, 1800, 20, 10)).toEqual(['k3']);
      expect(issues(last)).toEqual([]);
      for (const list of [[unsnapped, ...steps(lon)], [snapped, ...steps(lon)], [...steps(lon), snapped]]) {
        const r = run(list);
        for (const year of apart) expect(on(r, year, 20, 10), `${String(lon)} ${String(year)}`).toEqual(['d2']);
        expect(issues(r)).toEqual([]);
      }
    }
  });

  it('吸着先の角をもともと使う面と、吸着した後の角へつないだ面は、国が戻る年からも吸着先の角のまま', () => {
    const snapped = snap('D', 1800, 'd2', 'z')(bare);
    const done = add('L', 1850, ['z', 'l1', 'l2'], [['l1', 21, 14], ['l2', 21, 11]])(snapped);
    for (const year of [1850, 1900, 3000]) {
      expect(cornersOf(done, 'Z', year), String(year)).toContain('z');
      expect(cornersOf(done, 'L', year), String(year)).toContain('z');
    }
  });

  it('角を選んで国が戻る年をまたいでも、選んだ地物の同じ角が選ばれる', () => {
    const done = addK(snap('D', 1800, 'd2', 'z')(bare));
    for (const [id, later] of [['D', 'd2'], ['K', 'd2'], ['Z', 'z']] as const) {
      const corners = createOwnerSelectionCorrespondence(done, F(id));
      // 番号が変わらない角は、対応を引かずにそのまま選ばれる。
      if (id !== 'Z') {
        expect(corners.resolve(asVertexId('z'), Y(1850), Y(1950)), id).toBe(later);
        expect(corners.resolve(asVertexId(later), Y(1950), Y(1850)), id).toBe('z');
      }
      expect(cornersOf(done, id, 1950), id).toContain(later);
    }
  });

  // 分割でできた片は、直轄領が分割前の形で戻る 1900 年には存在しない。片の角の動きが、直轄領の 1900 年からの記録へ
  // 及ばないこと。片は直轄領と同じ番号の角を参照するので、番号をたどって波及する移動は、止めなければ影響してしまう。
  const withW = project([...world(true).histories, bare.histories.find((h) => h.featureId === F('Z'))!]);
  const cut = (year: number, keeps: 'piece' | 'original') => (r: DomainRoot) => split(r, 'D', year, 17, keeps);
  const bore = (year: number, keeps: 'piece' | 'original') => (r: DomainRoot) => drill(r, 'D', year, [[17, 5], [21, 5], [21, 11], [17, 11]], '片', keeps);
  /**
   * 頂点の移動の提案。画面は、動いた先を新しい番号で渡す（`movedVertexRenames`）。予約の無い移動は、同じ番号のまま
   * 動かす。
   */
  type Numbering = '新しい番号' | '同じ番号';
  const movedBy = (feature: Feature, moved: readonly (readonly [VertexId, number, number])[], numbering: Numbering) => {
    const renames = new Map(numbering === '同じ番号' ? [] : moved.map(([id]) => [id, ids.nextVertexId()] as const));
    return {
      feature,
      vertices: moved.map(([id, lon, lat]) => createVertex(renames.get(id) ?? id, createCoordinate(lon, lat))),
      ...(renames.size === 0 ? {} : { movedVertexRenames: renames }),
    };
  };
  const KEEPS = ['piece', 'original'] as const;
  const NUMBERINGS = ['新しい番号', '同じ番号'] as const;
  const snapD = snap('D', 1800, 'd2', 'z');
  /** `year` に地物 `id` の `from` にある角を `to` へ動かし、重なりは面 Z・K を削って確定する。片は名前で引く。 */
  const drag = (id: 'D' | 'W' | '片', year: number, to: readonly [number, number], from: readonly [number, number] = [20, 10]) =>
    (r: DomainRoot, numbering: Numbering): DomainRoot => {
      const store = verticesAt(r, Y(year));
      const target = featuresAt(r, Y(year)).find((f): f is LeafFeature => f.kind === 'leaf' && (id === '片' ? f.attributes.name === id : f.id === F(id)));
      const corner = target?.shape.rings[0]!.vertexIds.find((v) => {
        const { lon, lat } = getVertex(store, v)!.coordinate;
        return lon === from[0] && lat === from[1];
      });
      if (target === undefined || corner === undefined) throw new Error(`${id} の角が無い`);
      const proposal = createEditProposal(target.id, Y(year), movedBy(target, [[corner, ...to]], numbering));
      const binding = createLiveShapeEditBinding(accessOf(r), UI_COMMAND_LABEL.VertexMove);
      let result = binding.startProcess(proposal);
      const apply = applyToEnd(binding, proposal);
      for (let i = 0; i < 5 && result.status === PROCESS_STATUS.ConflictsPending; i += 1) {
        result = apply(result.conflicts.map((c) => {
          const yields = c.a.featureId === F('Z') || c.a.featureId === F('K') ? c.a.featureId : c.b.featureId;
          return { conflictId: c.id, priorityFeatureId: yields === c.a.featureId ? c.b.featureId : c.a.featureId, adjustFeatureId: yields };
        }));
      }
      return committed(r, result);
    };
  const ordinary = project([
    hist('D', [{ year: 1000, ...state('D') }]),
    bare.histories.find((h) => h.featureId === F('Z'))!,
  ]);
  for (const [label, carve] of [
    ['分割', cutD(1200)],
    ['穴あけ', (r: DomainRoot) => drill(r, 'D', 1200, [[17, 8], [20, 10], [17, 10]], '片')],
  ] as const) {
    it.each(['吸着', '移動して同年に吸着', '吸着して同年に移動'])(`${label}と面の追加の順を替えても、片は吸着先の角を共有する（%s、B995）`, (order) => {
      const run = (r: DomainRoot) => {
        const before = order === '移動して同年に吸着' ? drag('D', 1800, [21, 10])(r, '新しい番号') : r;
        const corner = cornersOf(before, 'D', 1800)[2]!;
        const snapped = snap('D', 1800, corner, 'z')(before);
        const moved = order === '吸着して同年に移動' ? drag('D', 1800, [21, 10], [22, 10])(snapped, '新しい番号') : snapped;
        return carve(moved);
      };
      const first = run(addAtCorners(ordinary));
      const last = addAtCorners(run(ordinary));
      expect(outlines(first)).toEqual(outlines(last));
      if (order === '吸着') {
        const divided = carve(ordinary);
        const snapLater = snapPiece(1800)(addAtCorners(divided));
        const addLater = addAtCorners(snapPiece(1800)(divided));
        for (const r of [snapLater, addLater]) {
          expect(outlines(r)).toEqual(outlines(first));
          quiet(r);
        }
      }
      for (const r of [first, last]) {
        const piece = featuresAt(r, Y(1800)).find((f) => f.attributes.name === '片')!;
        const target = cornersOf(r, 'Z', 1800)[0]!;
        for (const id of ['K', String(piece.id)]) expect(cornersOf(r, id, 1800)).toContain(target);
        quiet(r);
      }
    });

    it(`${label}と隣の角を別の年に二度動かす操作の順を替え、開き直しても片の角は隣と一緒に動く（B1003）`, () => {
      const root = project([
        hist('D', [{ year: 1000, end: 1500, ...state('D') }]),
        hist('W', [{ year: 1000, ...state('W') }]),
      ]);
      const move = (r: DomainRoot) => drag('W', 1800, [21, 10])(r, '新しい番号');
      const again = (r: DomainRoot) => drag('W', 1850, [19, 11], [21, 10])(r, '新しい番号');
      const first = again(reopen(move(carve(root))));
      const between = again(carve(reopen(move(root))));
      const last = carve(reopen(again(move(root))));
      for (const r of [first, between, last]) {
        expect(outlines(r)).toEqual(outlines(first));
        const piece = featuresAt(r, Y(1800)).find((f) => f.attributes.name === '片')!;
        for (const year of [1750, 1800, 1850]) {
          const ids = cornersOf(r, 'W', year);
          expect(cornersOf(r, String(piece.id), year)).toContain(ids[3]);
        }
        quiet(r);
      }
    });

    it.each([
      [1500, 21, 10], [1500, 19, 11], [undefined, 21, 10], [undefined, 21, 11],
    ] as const)(`${label}と隣の角の移動の順を替えても片は同じ角を共有する（終了年 %s、移動先 %i, %i、B1003）`, (end, lon, lat) => {
      const root = project([
        hist('D', [{ year: 1000, ...(end === undefined ? {} : { end }), ...state('D') }]),
        hist('W', [{ year: 1000, ...state('W') }]),
      ]);
      const move = (r: DomainRoot) => drag('W', 1800, [lon, lat])(r, '新しい番号');
      const moved = move(root);
      const last = carve(moved);
      const first = move(carve(root));
      // 斜めに動かした元の面が続く場合、重なりを引いた残りは元の面の記録に従う（FR-44・45）。
      if (end !== undefined || lat === 10) expect(outlines(last)).toEqual(outlines(first));
      for (const r of [first, last]) {
        const piece = featuresAt(r, Y(1800)).find((f) => f.attributes.name === '片')!;
        const store = verticesAt(r, Y(1800));
        const corner = leafAt(r, 'W', 1800).shape.rings[0]!.vertexIds.find((id) => {
          const point = getVertex(store, id)!.coordinate;
          return point.lon === lon && point.lat === lat;
        });
        expect(corner).toBeDefined();
        expect(cornersOf(r, String(piece.id), 1800)).toContain(corner);
        quiet(r);
      }
      // 同じ場所の頂点の付け替えはあっても、隣の錨とその座標は変わらない。
      const neighbour = (r: DomainRoot) => r.histories.find((h) => h.featureId === F('W'))!.series.entries.map(
        ({ start, end, anchor }) => [start, end, anchor.id, [...anchor.snapshot.vertices.byId.values()].map((v) => v.coordinate).sort((a, b) => a.lon - b.lon || a.lat - b.lat)],
      );
      expect(neighbour(last)).toEqual(neighbour(moved));
    });
  }

  /** その年の地物の土地（穴なしの面だけ）。 */
  const landOf = (r: DomainRoot, year: number, pick: (f: LeafFeature) => boolean): GeoMultiPolygon[] => {
    const store = verticesAt(r, Y(year));
    return featuresAt(r, Y(year)).filter((f): f is LeafFeature => f.kind === 'leaf' && pick(f))
      .map((f) => [f.shape.rings.map((ring) => ring.vertexIds.map((v) => getVertex(store, v)!.coordinate))]);
  };
  const joinedLand = (lands: readonly GeoMultiPolygon[]): GeoMultiPolygon => lands.reduce((a, b) => {
    const r = union(a, b);
    if (!isOk(r)) throw new Error('土地を合わせられない');
    return r.result;
  }, EMPTY_MULTI_POLYGON);
  const areaOf = (land: GeoMultiPolygon): number => land.flatMap((polygon) => polygon.map((ring, i) => {
    const sum = ring.reduce((n, a, k) => { const b = ring[(k + 1) % ring.length]!; return n + a.lon * b.lat - b.lon * a.lat; }, 0);
    return (i === 0 ? 1 : -1) * Math.abs(sum) / 2;
  })).reduce((a, b) => a + b, 0);
  const isTrimmed = (f: LeafFeature) => f.id === F('Z') || f.id === F('K');
  // 国が存在する 1500 年に、直轄領か片の角を面 Z の中へ動かし、Z・K を削る。角の移動は国が再び存在する年からも続く。
  // 1900 年に吸着前の頂点へ戻るのは吸着した角だけで、Z・K がもともと参照する吸着先の角はそのまま残して削り直す。
  type Step = (r: DomainRoot, numbering: Numbering) => DomainRoot;
  const addKz = add('K', 1400, ['z', 'k1', 'k2'], [['k1', 24, 5], ['k2', 22, 5]]);
  const intoZ = drag('D', 1500, [23, 11]);
  const pieceIntoZ = drag('片', 1500, [23, 11]);
  it.each(([
    ['吸着 → 移動', [snapD, intoZ]],
    ['吸着先の角を引く面を足す → 吸着 → 移動', [addKz, snapD, intoZ]],
    ['吸着 → 吸着先の角を引く面を足す → 移動', [snapD, addKz, intoZ]],
    ['移動 → 吸着 → 面 Z の中へ移動', [drag('D', 1500, [21, 9]), snapD, drag('D', 1500, [23, 11], [21, 9])]],
    ['面 Z の別の角へ吸着 → 移動', [snap('D', 1800, 'd2', 'z1'), intoZ]],
    ['吸着 → 分割（片を残す）→ 片の角を移動', [snapD, cut(1500, 'piece'), pieceIntoZ]],
    ['吸着 → 分割（元の地物を残す）→ 片の角を移動', [snapD, cut(1500, 'original'), pieceIntoZ]],
    ['吸着 → 面を足す → 1200 年に分割 → 片の角を移動', [snapD, addKz, cut(1200, 'piece'), pieceIntoZ]],
    ['分割 → 片の角を吸着 → 片の角を移動', [cut(1500, 'piece'), snapPiece(1800), pieceIntoZ]],
    ['吸着 → 国の終わった 1700 年に移動', [snapD, drag('D', 1700, [23, 11])]],
    ['吸着 → 国の終わった 1700 年に、先へ続く隣の面 W の角を移動', [snap('D', 1850, 'd2', 'z'), drag('W', 1700, [23, 11])], withW],
    ['吸着 → 国の居る 1500 年に、先へ続く隣の面 W の角を移動', [snap('D', 1850, 'd2', 'z'), drag('W', 1500, [23, 11])], withW],
    ['W の居る世界で、吸着 → 国の居る 1500 年に移動', [snap('D', 1850, 'd2', 'z'), intoZ], withW],
    ['吸着 → 分割 → 先へ続く隣の面 W の角を移動', [snap('D', 1850, 'd2', 'z'), cut(1500, 'piece'), drag('W', 1700, [23, 11])], withW],
  ] as readonly (readonly [string, readonly Step[], DomainRoot?])[]).flatMap(([name, steps, start]) => NUMBERINGS.map((numbering) => [name, numbering, steps, start] as const)),
  )('%s（動いた先は%s）: 削った面との間に、隙間も重なりもできない', (_name, numbering, steps, start = bare) => {
    let r = start;
    for (const step of steps) r = step(r, numbering);
    const added = start === bare ? addKz(start) : start;
    for (const year of [1500, 1700, 1800, 1899, 1900, 3000]) {
      const label = `${String(year)} 年`;
      const all = landOf(r, year, () => true);
      const together = joinedLand(all);
      expect(all.reduce((sum, land) => sum + areaOf(land), 0), `${label}の重なり`).toBeCloseTo(areaOf(together), 4);
      // 削る前の Z・K の土地は、全部、残った Z・K か直轄領・片が持つ。
      const whole = landOf(at(r, 'K', year) === undefined ? start : added, year, isTrimmed);
      expect(areaOf(joinedLand([together, ...whole])), `${label}の隙間`).toBeCloseTo(areaOf(together), 4);
    }
    expect(landOf(r, 1700, isTrimmed)).not.toEqual(landOf(added, 1700, isTrimmed));
    quiet(r);
  });
  // 吸着先の角 z は、より新しい年まで続く隣の面 W の上の辺の途中（21, 30）にある。吸着確定後の後処理で、国が再び
  // 存在する年からの W の辺にも z を入れると、次に W の角を動かしたときに W の輪郭が自己交差する。
  const zOnEdge = project([
    bare.histories.find((h) => h.featureId === F('P'))!,
    hist('H', [{ year: 0, features: [leafOf('H', ['h0', 'q', 'p', 'h3'], { parent: 'P' })], vertices: verts([['h0', -45, 0], ['q', -15, 0], ['p', -15, 30], ['h3', -45, 30]]) }]),
    hist('D', [{ year: 1000, features: [leafOf('D', ['q', 'd1', 'd2', 'p'], { parent: 'P', directDomain: true })], vertices: verts([['q', -15, 0], ['d1', 15, 0], ['d2', 15, 30], ['p', -15, 30]]) }]),
    hist('W', [{ year: 0, features: [leafOf('W', ['d1', 'w1', 'w2', 'd2'])], vertices: verts([['d1', 15, 0], ['w1', 45, 0], ['w2', 45, 30], ['d2', 15, 30]]) }]),
    hist('Z', [{ year: 0, features: [leafOf('Z', ['z', 'z1', 'z2', 'z3'])], vertices: verts([['z', 21, 30], ['z1', 39, 30], ['z2', 39, 54], ['z3', 21, 54]]) }]),
  ]);
  it('吸着先の角が隣の面 W の辺の途中にあっても、吸着の確定で、国が戻る 1900 年からの記録は番号も変わらない', () => {
    const r = snapD(zOnEdge);
    for (const id of ['D', 'W', 'Z']) for (const year of [1900, 3000]) expect(cornersOf(r, id, year), `${id} ${String(year)}`).toEqual(cornersOf(zOnEdge, id, year));
    quiet(r);
  });
  it.each([1500, 1700].flatMap((year) => NUMBERINGS.map((numbering) => [year, numbering] as const)))(
    '吸着先の角が隣の面 W の辺の途中にあるとき、%s 年に W の角を動かす（動いた先は%s）: 国が戻る年からも、直轄領と W の角は一緒に動く',
    (year, numbering) => {
      const start = snapD(zOnEdge);
      const proposal = createEditProposal(F('W'), Y(year), movedBy(at(start, 'W', year)!, [[asVertexId('d2'), 30, 42]], numbering));
      const corner = String(proposal.snapshot.vertices[0]!.id);
      const binding = createLiveShapeEditBinding(accessOf(start), UI_COMMAND_LABEL.VertexMove);
      const apply = applyToEnd(binding, proposal);
      let result = binding.startProcess(proposal);
      for (let i = 0; i < 5 && result.status === PROCESS_STATUS.ConflictsPending; i += 1) {
        result = apply(result.conflicts.map((c) => {
          const pair = [c.a.featureId, c.b.featureId];
          // 直轄領と W は同じ角を一緒に動かすので、重ならない。
          expect(pair).toContain(F('Z'));
          return { conflictId: c.id, priorityFeatureId: pair.find((id) => id !== F('Z'))!, adjustFeatureId: F('Z') };
        }));
      }
      const r = committed(start, result);
      for (const later of [year, 1900, 3000]) {
        const label = `${String(later)} 年`;
        for (const id of ['D', 'W']) expect(cornersOf(r, id, later), `${label}の ${id}`).toContain(corner);
        expect(cornersOf(r, 'W', later), label).not.toContain('z');
        const all = landOf(r, later, () => true);
        const together = joinedLand(all);
        expect(all.reduce((sum, land) => sum + areaOf(land), 0), `${label}の重なり`).toBeCloseTo(areaOf(together), 4);
        const whole = landOf(start, later, isTrimmed);
        expect(areaOf(joinedLand([together, ...whole])), `${label}の隙間`).toBeCloseTo(areaOf(together), 4);
      }
      quiet(r);
    },
  );
  const move = (year: number) => drag('片', year, [21, 9]);
  it.each((KEEPS.flatMap((keeps): readonly (readonly [string, readonly Step[], DomainRoot?])[] => [
    [`吸着 → 分割（重なりは ${keeps} を残す）→ 移動`, [snapD, cut(1750, keeps), move(1750)]],
    [`分割（重なりは ${keeps} を残す）→ 移動（吸着なし）`, [cut(1750, keeps), move(1750)]],
    [`分割（重なりは ${keeps} を残す）→ 移動 → 片の角を吸着`, [cut(1750, keeps), move(1760), snapPiece(1755)]],
    [`分割（重なりは ${keeps} を残す）→ 片の角を吸着 → 移動`, [cut(1750, keeps), snapPiece(1800), move(1750)]],
    [`吸着 → 角に重なる穴あけ（重なりは ${keeps} を残す）→ 移動`, [snapD, bore(1750, keeps), move(1750)]],
    [`角に重なる穴あけ（重なりは ${keeps} を残す）→ 移動（吸着なし）`, [bore(1750, keeps), move(1750)]],
    [`吸着 → 国の居る 1200 年に分割（重なりは ${keeps} を残す）→ 1700 年に吸着先の面 Z の中へ移動`, [snapD, cut(1200, keeps), drag('片', 1700, [23, 11])]],
    [`吸着 → 1750 年に分割（重なりは ${keeps} を残す）→ 吸着先の面 Z の中へ移動`, [snapD, cut(1750, keeps), drag('片', 1750, [23, 11])]],
    [`隣の面 W が角を共有する: 分割（重なりは ${keeps} を残す）→ 移動`, [cut(1750, keeps), move(1750)], withW],
    [`隣の面 W が角を共有する: 国の終わる年に分割（重なりは ${keeps} を残す）→ 移動`, [cut(1700, keeps), move(1700)], withW],
  ]).concat([['吸着 → 直轄領の角を 1750 年に吸着先の面 Z の中へ移動', [snapD, drag('D', 1750, [23, 11])]]]))
    .flatMap(([name, steps, start]) => NUMBERINGS.map((numbering) => [name, numbering, steps, start] as const)),
  )('%s（動いた先は%s）: 国が戻る 1900 年からの記録は、どの地物も変わらない', (_name, numbering, steps, start = bare) => {
    let r = start;
    for (const step of steps) r = step(r, numbering);
    for (const year of [1900, 1950, 3000]) expect(pictureByPlace(r, year), String(year)).toEqual(pictureByPlace(start, year));
    quiet(r);
  });

  it.each(NUMBERINGS.flatMap((numbering) => [
    { numbering, withY: false, twice: false },
    { numbering, withY: true, twice: false },
    { numbering, withY: true, twice: true },
  ]))(
    'B1004・B1086 片を国ごと動かしても、1900 年からの直轄領と隣の角を保つ（$numbering、Y も動かす $withY、再移動 $twice）',
    ({ numbering, withY, twice }) => {
      const [x, y] = twice ? [22, 8] : [21, 9];
      const beside = add('N', 1750, ['n0', 'n1', 'n2', 'n3'], [
        ['n0', x, y - 1], ['n1', x + 1, y - 1], ['n2', x + 1, y + 0.5], ['n3', x, y + 0.5],
      ])(bare);
      const split1 = cut(1750, 'piece')(edit(beside, 'Y', 1950, rename));
      const piece = featuresAt(split1, Y(1750)).find((f) => f.attributes.name === '片')!;
      const targets = withY ? [String(piece.id), 'Y'] : [String(piece.id)];
      const under = reparent(split1, 1750, targets, parentCreate({ name: '新しい国' }, parentNone));
      const moveCountry = (root: DomainRoot, year: number): DomainRoot => {
        const country1 = featuresAt(root, Y(year)).find((f) => f.attributes.name === '新しい国')!;
        const store = verticesAt(root, Y(year));
        const corners = [...aggregateMoveAt(root, Y(year), country1.id)!.plan.movingVertexIds].map((v) => {
          const { lon, lat } = getVertex(store, v)!.coordinate;
          return [v, lon + 1, lat - 1] as const;
        });
        const proposal = createEditProposal(country1.id, Y(year), movedBy(country1, corners, numbering));
        const binding = createLiveShapeEditBinding(accessOf(root), UI_COMMAND_LABEL.FeatureMove);
        const result = committedKeeping(root, binding, proposal, String(piece.id), 'original');
        expect(reportVertexCarryForward(root, proposal, calendar)).toEqual({
          anchorCount: withY ? 1 : 0, firstStart: withY ? Y(1950) : null,
        });
        return result;
      };
      const first = moveCountry(under, 1750);
      const r = twice ? moveCountry(reopen(first), 1800) : first;
      const coordinates = (root: DomainRoot, id: string, year: number) => {
        const vertices = verticesAt(root, Y(year));
        return leafAt(root, id, year).shape.rings[0]!.vertexIds.map((v) => getVertex(vertices, v)!.coordinate);
      };
      expect(coordinates(r, 'N', 1899)).toContainEqual(createCoordinate(x, y));
      expect(coordinates(r, String(piece.id), 1899)).toContainEqual(createCoordinate(x, y));
      for (const year of [1750, 1899, 1900, 1950, 3000]) {
        const distance = !withY ? 0 : twice && year >= 1800 ? 2 : 1;
        expect(coordinates(r, 'Y', year)).toContainEqual(createCoordinate(19 + distance, 12 - distance));
        if (year < 1900) continue;
        expect(coordinates(r, 'D', year)).toEqual(coordinates(under, 'D', year));
        expect(coordinates(r, 'N', year)).toEqual(coordinates(under, 'N', year));
        if (!withY) expect(pictureByPlace(r, year)).toEqual(pictureByPlace(under, year));
      }
      quiet(r);
    },
  );
});

describe('最上位の地物として残った直轄領への編集を、でたらめな順番で重ねる', () => {
  type Access = ReturnType<typeof accessOf>;
  type Step = (root: DomainRoot, year: number) => DomainRoot | null;
  let fresh = 0;
  const nextName = (prefix: string): string => `${prefix}${String((fresh += 1))}`;

  /**
   * 確定まで進める。重なりの競合解決を求められたら、直轄領だった側を残して相手を削る。確定しなければ null を返す。
   * 取り消しで元に戻ることも確認する。
   */
  function settle<S>(root: DomainRoot, binding: { startProcess: (p: ReturnType<typeof createEditProposal<S>>) => ProcessResult<DomainRoot> }, proposal: ReturnType<typeof createEditProposal<S>>): DomainRoot | null {
    let result = binding.startProcess(proposal);
    if (result.status === PROCESS_STATUS.ConflictsPending) {
      result = applyToEnd(binding as never, proposal as never)(result.conflicts.map((c) => {
        const other = c.a.featureId === F('D') ? c.b.featureId : c.a.featureId;
        return { conflictId: c.id, priorityFeatureId: F('D'), adjustFeatureId: other };
      }));
    }
    if (result.status !== PROCESS_STATUS.Committed) return null;
    expect(projectsEqual(result.command.undo(result.state).state, root)).toBe(true);
    return result.state;
  }
  const ownLeaf = (root: DomainRoot, year: number): LeafFeature | undefined => {
    const f = at(root, 'D', year);
    return f?.kind === 'leaf' ? f : undefined;
  };
  // 形状を変更する操作は、画面と同様に形状編集用のバインディングで確定する（より新しい年に増える
  // 重なりまで検出するバインディング）。
  const shapeBindingOf = (access: Access) => createLiveShapeEditBinding(access, UI_COMMAND_LABEL.VertexMove);
  const attribute = (change: (f: LeafFeature) => Feature): Step => (root, year) => {
    const target = ownLeaf(root, year);
    if (target === undefined) return null;
    return settle(root, createLiveEditBinding(accessOf(root)), createEditProposal(F('D'), Y(year), { feature: change(target), vertices: [] }));
  };
  const moveVertex = (id: string, lon: number, lat: number): Step => (root, year) => {
    const target = ownLeaf(root, year);
    if (target === undefined || !target.shape.rings[0]!.vertexIds.includes(asVertexId(id))) return null;
    return settle(root, shapeBindingOf(accessOf(root)), createEditProposal(F('D'), Y(year), { feature: target, vertices: verts([[id, lon, lat]]) }));
  };
  /** 上の辺（d2–p）に頂点を足して、北の面 Z の中まで伸ばす。 */
  const spike: Step = (root, year) => {
    const target = ownLeaf(root, year);
    const ring = target?.shape.rings[0];
    const [a, b] = [asVertexId('d2'), asVertexId('p')];
    const i = ring?.vertexIds.indexOf(a) ?? -1;
    if (target === undefined || ring === undefined || i < 0 || ring.vertexIds[(i + 1) % ring.vertexIds.length] !== b) return null;
    const added = createVertex(asVertexId(nextName('spike')), { lon: 15, lat: 13 });
    return settle(root, shapeBindingOf(accessOf(root)), createEditProposal(F('D'), Y(year), {
      feature: withLeafShape(target, createShape([createTerritoryRing(ring.id, ring.vertexIds.flatMap((v) => (v === a ? [v, added.id] : [v])))])),
      vertices: [added],
      edgeInsert: { startVertexId: a, endVertexId: b, vertexId: added.id },
    }));
  };
  const cut = (lon: number): Step => (root, year) => {
    const target = ownLeaf(root, year);
    if (target === undefined) return null;
    const store = verticesAt(root, Y(year));
    const result = executeSplit(target, store, createOpenKnifeLine([createCoordinate(lon, -5), createCoordinate(lon, 20)]));
    if (result === null || result === undefined) return null;
    const proposal = splitOnScreen(root, Y(year), {
      target,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(largestPieceIndex(result, createGeoParams(40075, 0))),
      nonInherited: { attributes: createBasicAttributes(nextName('片'), 0, 1), color: target.color },
      ids,
    });
    return settle(root, createLiveKnifeBinding(accessOf(root)), toSplitEditProposal(proposal, Y(year)));
  };
  const hole: Step = (root, year) => {
    const target = ownLeaf(root, year);
    if (target === undefined) return null;
    const drilled = drillOnScreen(root, {
      target,
      store: verticesAt(root, Y(year)),
      region: [[14, 4], [16, 4], [16, 6], [14, 6]].map(([lon, lat]) => createCoordinate(lon!, lat!)),
      editBaseTime: Y(year),
      newProperties: { attributes: createBasicAttributes(nextName('穴'), 0, 1), color: target.color },
      ids,
    });
    if (drilled.status !== DRILL_STATUS.Drilled) return null;
    return settle(root, createLiveDrillBinding(accessOf(root)), toDrillEditProposal(drilled.proposal, Y(year)));
  };
  const under = (parent: ParentDecision, targets: readonly string[]): Step => (root, year) => {
    if (targets.some((id) => at(root, id, year) === undefined)) return null;
    const r = buildAffiliationProposalForTargets(featuresAt(root, Y(year)), targets.map(F), parent, {
      idState: createIdGeneratorState(0, 100 * (n += 1)),
      now: () => 1,
      vertexStore: verticesAt(root, Y(year)),
      reservedIds: collectRawIds(root),
    });
    if (r.status !== 'proposal') return null;
    return settle(root, createLiveAffiliationBinding(accessOf(root)), toAffiliationEditProposal(r.proposal, Y(year)));
  };
  const endAt: Step = (root, year) => {
    const entry = root.histories.find((h) => h.featureId === F('D'))?.series.entries.filter((e) => e.start.year <= year).at(-1);
    if (entry === undefined || at(root, 'D', year) === undefined) return null;
    const begun = createLiveIntervalBinding(accessOf(root)).start({ featureId: F('D'), anchorId: entry.anchor.id, op: ANCHOR_INTERVAL_OP.EndHere, at: Y(year) });
    if (!begun.ok || begun.result.status !== PROCESS_STATUS.Committed) return null;
    expect(projectsEqual(begun.result.command.undo(begun.result.state).state, root)).toBe(true);
    return begun.result.state;
  };
  const kind: Step = (root, year) => {
    if (at(root, 'D', year) === undefined) return null;
    const made = createBulkKindLabelCommandForRoot(root, [F('D')], nextName('種別'), Y(year));
    if (made === null) return null;
    const done = made.command.execute(root).state;
    expect(projectsEqual(made.command.undo(done).state, root)).toBe(true);
    return done;
  };
  const mergeWith = (other: string): Step => (root, year) => {
    if (ownLeaf(root, year) === undefined || at(root, other, year)?.kind !== 'leaf') return null;
    const m = mergeOnScreen(root, Y(year), {
      features: featuresAt(root, Y(year)),
      vertices: verticesAt(root, Y(year)),
      targetIds: [F('D'), F(other)],
      parentDecision: parentNone,
      propertyDecision: propertyInherit(F('D')),
      ids,
    });
    if (m.status !== MERGE_STATUS.Proposal) return null;
    return settle(root, createLiveMergeBinding(accessOf(root)), toMergeEditProposal(m.proposal, Y(year)));
  };
  const drawInside: Step = (root, year) => {
    if (ownLeaf(root, year) === undefined) return null;
    const [x, corner] = [nextName('X'), nextName('x')];
    const proposal = createEditProposal(F(x), Y(year), {
      feature: leafOf(x, [0, 1, 2, 3].map((i) => `${corner}-${String(i)}`), { parent: 'D' }),
      vertices: verts([[`${corner}-0`, 17, 7], [`${corner}-1`, 19, 7], [`${corner}-2`, 19, 9], [`${corner}-3`, 17, 9]]),
      sharedCandidateIds: new Map(),
    });
    return settle(root, createLiveAddBinding(accessOf(root)), proposal);
  };

  /** 名前が `prefix` で始まる地物の、東経 20 度・北緯 10 度の角を、`to` の頂点へ吸着する。`to` が座標なら、そこへ動かす。 */
  const dragCorner = (prefix: string, to: string | readonly [number, number]): Step => (root, year) => {
    const store = verticesAt(root, Y(year));
    for (const target of featuresAt(root, Y(year))) {
      if (target.kind !== 'leaf' || !(prefix === 'D' ? target.id === F('D') : target.attributes.name.startsWith(prefix))) continue;
      const id = target.shape.rings[0]!.vertexIds.find((v) => getVertex(store, v)?.coordinate.lon === 20 && getVertex(store, v)?.coordinate.lat === 10);
      if (id === undefined) continue;
      const coordinate = typeof to === 'string' ? getVertex(store, asVertexId(to))?.coordinate : createCoordinate(...to);
      if (coordinate === undefined) return null;
      const renamed = asVertexId(nextName('moved'));
      return settle(root, shapeBindingOf(accessOf(root)), createEditProposal(target.id, Y(year), {
        feature: target,
        ...(typeof to === 'string'
          ? { vertices: [createVertex(id, coordinate)], sharePair: { dragged: id, target: asVertexId(to) } }
          : { vertices: [createVertex(renamed, coordinate)], movedVertexRenames: new Map([[id, renamed]]) }),
      }));
    }
    return null;
  };

  /**
   * 直轄領だけ、または直轄領が再び存在する年に終わる片だけを編集する操作。止まる年以降は、どの地物の記録も
   * 変わらない。
   */
  const OWN: ReadonlyArray<readonly [string, Step]> = [
    ['名前', attribute((f) => withAttributes(f, withName(f.attributes, nextName('旧領'))))],
    ['色', attribute((f) => ({ ...f, color: createColorInfo(false, '#aa0000', '#bb0000', '#cc0000') }))],
    ['隣との境の角を外へ動かす', moveVertex('d2', 22, 12)],
    ['隣との境の角を内へ動かす', moveVertex('d2', 19, 9)],
    ['元の下位領域との境の角を動かす', moveVertex('p', 11, 11)],
    ['隣へ伸ばして削る', spike],
    ['分割', cut(13)],
    ['隣との境の側を切り離す分割', cut(17)],
    ['穴あけ', hole],
    ['種別', kind],
    ['所属変更', under(parentExisting(F('W')), ['D'])],
    ['この年で終了する', endAt],
    ['離れた面の角へ吸着', dragCorner('D', 'z1')],
    ['分割でできた片の角を動かす', (root, year) => {
      const split = cut(17)(root, year);
      return split && dragCorner('片', [21, 11])(split, year);
    }],
  ];
  /**
   * 一緒に選んだ地物や新しい地物が、止まる年より新しい年にも続く操作。止まる年以降は、直轄領が直轄領として
   * 存在することだけを確認する。
   */
  const WIDER: ReadonlyArray<readonly [string, Step]> = [
    ['隣の面と合体', mergeWith('W')],
    ['元の下位領域と一緒に新しい上位領域へ', under(parentCreate({ name: '後継' }, parentNone), ['D', 'H'])],
    ['中に下位領域を描く', drawInside],
  ];
  const northZ = hist('Z', [{ year: 0, features: [leafOf('Z', ['z0', 'z1', 'z2', 'z3'])], vertices: verts([['z0', 12, 11], ['z1', 18, 11], ['z2', 18, 15], ['z3', 12, 15]]) }]);
  /** 材料: 国が 1900 年に戻る世界と、直轄領が 1850 年に終わって 1880 年に戻る世界。`years` は編集する年、`stop` は止まる年。 */
  const MATERIALS = [
    { name: '国が 1900 年に戻る', make: () => project([...world(true).histories, northZ]), years: [1700, 1750, 1800, 1850], stop: 1900 },
    {
      name: '直轄領が 1850 年に終わって 1880 年に戻る',
      make: () => project([
        hist('P', [{ year: 1000, end: 1700, ...country() }, { year: 1900, ...country() }]),
        hist('H', [{ year: 0, ...state('H', { parent: 'P' }) }]),
        hist('D', [{ year: 1000, end: 1850, ...domainOf('P') }, { year: 1880, ...domainOf('P') }]),
        hist('W', [{ year: 0, ...state('W') }]),
        northZ,
      ]),
      years: [1700, 1750, 1800, 1840],
      stop: 1880,
    },
  ] as const;
  it('B1002: 国の復帰年からの記録を二度目の分割でもそのまま保つ', () => {
    const before = MATERIALS[0].make();
    const split = cut(17)(before, 1850);
    expect(split).not.toBeNull();
    const snapped = dragCorner('D', 'z1')(split!, 1700);
    expect(snapped).not.toBeNull();
    const again = cut(13)(snapped!, 1700);
    expect(again).not.toBeNull();
    expect(picture(again!, 1700)).not.toEqual(picture(snapped!, 1700));
    const returnedEntries = (root: DomainRoot) => root.histories
      .find((h) => h.featureId === F('D'))!.series.entries
      .filter((entry) => entry.start.year >= 1900);
    expect(returnedEntries(snapped!)).not.toHaveLength(0);
    expect(returnedEntries(again!)).toEqual(returnedEntries(snapped!));
    for (const year of [1900, 1950, 3000]) {
      expect(picture(again!, year), String(year)).toEqual(picture(snapped!, year));
    }
    quiet(again!);
  });

  const stepArb = (pool: ReadonlyArray<readonly [string, Step]>, years: readonly number[]) =>
    fc.record({ op: fc.nat({ max: pool.length - 1 }), year: fc.constantFrom(...years) });

  it.each(MATERIALS)('$name: 直轄領だけを直す操作を 2〜4 回重ねても、止まる年から先はどの地物も操作の前と同じ', ({ make, years, stop }) => {
    const before = make();
    const tail = [stop, stop + 10, 1900, 1950, 3000];
    const seen = new Set<string>();
    let twice = 0;
    fc.assert(
      fc.property(fc.array(stepArb(OWN, years), { minLength: 2, maxLength: 4 }), (steps) => {
        let root = before;
        let done = 0;
        for (const { op, year } of steps) {
          const [name, step] = OWN[op]!;
          const next = step(root, year);
          if (next === null) continue;
          root = next;
          done += 1;
          seen.add(name);
          const label = steps.map((s) => `${OWN[s.op]![0]}@${String(s.year)}`).join(' → ');
          for (const y of tail) expect(picture(root, y), `${label} / ${String(y)}`).toEqual(picture(before, y));
          for (const y of [500, 1200, 1699]) expect(pictureByPlace(root, y), `${label} / ${String(y)}`).toEqual(pictureByPlace(before, y));
        }
        if (done >= 2) twice += 1;
        quiet(root);
      }),
      { numRuns: 150, seed: 20261225 },
    );
    expect([...seen].sort()).toEqual(OWN.map(([name]) => name).sort());
    expect(twice).toBeGreaterThan(100);
  });

  it('先へ続く操作を最後に重ねても、国が戻る年からは直轄領として居て、土地は 1 つの地物だけが持つ', () => {
    const { make, years } = MATERIALS[0];
    const before = make();
    const seen = new Set<string>();
    fc.assert(
      fc.property(fc.array(stepArb(OWN, years), { minLength: 1, maxLength: 3 }), stepArb(WIDER, years), (steps, last) => {
        let root = before;
        for (const { op, year } of steps) root = OWN[op]![1](root, year) ?? root;
        const [name, step] = WIDER[last.op]!;
        const next = step(root, last.year);
        if (next === null) return;
        seen.add(name);
        const label = `${steps.map((s) => `${OWN[s.op]![0]}@${String(s.year)}`).join(' → ')} → ${name}@${String(last.year)}`;
        for (const y of [1900, 1950, 3000]) {
          expect(existingSliceAt(next.histories, Y(y), calendar).features.find(f => f.id === F('D')), `${label} / ${String(y)}`)
            .toMatchObject({ parentId: F('P'), directDomain: true });
          expect(holders(next, y), `${label} / ${String(y)}`).toHaveLength(1);
        }
        for (const y of [500, 1200, 1699]) expect(pictureByPlace(next, y), `${label} / ${String(y)}`).toEqual(pictureByPlace(before, y));
        quiet(next);
      }),
      { numRuns: 90, seed: 20261225 },
    );
    expect([...seen].sort()).toEqual(WIDER.map(([name]) => name).sort());
  });
});

describe('B252・B259　直轄領だけになった国', () => {
  const make = (): DomainRoot => project([
    hist('P', [{ year: 1000, ...country() }]),
    hist('H', [{ year: 1000, ...state('H', { parent: 'P' }) }]),
    hist('D', [{ year: 1000, ...domainOf('P') }]),
    hist('W', [{ year: 0, ...state('W') }]),
  ]);
  const ended = (root: DomainRoot) => setEnd(root, 'H', 1000, 1200);
  const left = (root: DomainRoot) => reparent(root, 1200, ['H'], parentNone);
  /** 州の終わった国が、1500 年に改名した 1 枚の面の記録へ戻る。 */
  const backToLeaf = (): DomainRoot => {
    const parts = project([
      hist('P', [{ year: 1000, features: [leafOf('P', RINGS.D)], vertices: held(RINGS.D) }]),
      hist('H', [{ year: 1000, end: 1500, ...state('H') }]),
      hist('W', [{ year: 0, ...state('W') }]),
    ]);
    const named = edit(parts, 'P', 1500, f => withAttributes(f, withName(f.attributes, '別の名')));
    return reopen(setEnd(reparent(named, 1100, ['H'], parentExisting(F('P'))), 'H', 1100, 1200));
  };
  const remaining = (root: DomainRoot, year: number): void => {
    expect(at(root, 'P', year)).toMatchObject({
      kind: 'leaf', attributes: aggOf('P').attributes, shape: leafAt(make(), 'D', 1000).shape,
    });
    expect(at(root, 'D', year)).toBeUndefined();
    quiet(root);
  };

  it.each([
    ['終了', ended],
    ['所属変更', left],
    ['削除', (r: DomainRoot) => deleteFeature(r, 'H')],
    ['結合', (r: DomainRoot) => merge(r, 1200, ['H', 'W'])],
  ] as const)('%sで州が無くなると国に直轄領の形だけが残る', (_, change) => {
    remaining(reopen(change(make())), 1200);
  });

  it.each([
    ['終了年を解除', ended, (r: DomainRoot) => setEnd(r, 'H', 1000, null)],
    ['所属変更の錨を削除', left, (r: DomainRoot) => deleteAnchor(r, 'H', 1200)],
  ] as const)('%sすると直轄領の名前も戻る', (_, change, undo) => {
    const before = edit(make(), 'D', 1100, rename);
    const after = reopen(change(before));
    remaining(after, 1200);
    const restored = undo(after);
    expect(featuresAt(restored, Y(1200))).toEqual(featuresAt(before, Y(1200)));
    expect(at(restored, 'D', 1200)?.attributes.name).toBe('旧領');
    quiet(restored);
  });

  it('別の州が入る年の錨は変えない', () => {
    const joined = reparent(make(), 1400, ['W'], parentExisting(F('P')));
    const after = ended(joined);
    remaining(after, 1200);
    expect(featuresAt(after, Y(1400))).toEqual(featuresAt(joined, Y(1400)).filter(f => f.id !== F('H')));
    expect(after.histories.filter(h => h.featureId !== F('H'))).toEqual(joined.histories.filter(h => h.featureId !== F('H')));
  });

  it('州を戻しても独自の名前の直轄領は 1 つ', () => {
    const named = edit(make(), 'D', 1100, rename);
    const back = reparent(left(named), 1400, ['H'], parentExisting(F('P')));
    expect(featuresAt(back, Y(1400))).toEqual(featuresAt(named, Y(1400)));
    quiet(back);
  });

  it('国を移しても土地と所属を保つ', () => {
    const moved = reparent(ended(make()), 1300, ['P'], parentExisting(F('W')));
    expect(leafAt(moved, 'P', 1300).parentId).toBe(F('W'));
    quiet(moved);
  });

  it('隣と結合すると、国の土地は結果の直轄領、隣は結果の下位領域になる', () => {
    const merged = merge(ended(make()), 1300, ['P', 'W']);
    expect(holders(merged, 1300)).toEqual(['D']);
    expect(at(merged, 'W', 1300)?.parentId).toBe(at(merged, 'D', 1300)?.parentId);
    expect(at(merged, 'P', 1300)).toBeUndefined();
    onlyDomain(merged, 1300);
    quiet(merged);
  });

  /** 結合でできた国の記録は集約地物で、その下の直轄領は 1 つだけ。 */
  const onlyDomain = (root: DomainRoot, year: number): string => {
    const made = recordedFeaturesAt(root, Y(year)).filter(f => String(f.id).startsWith('nf'));
    const result = made.find(f => f.kind === 'aggregate');
    expect(result).toBeDefined();
    expect(recordedFeaturesAt(root, Y(year)).filter(f => isDirectDomainLeaf(f) && f.parentId === result!.id)).toHaveLength(1);
    return String(result!.id);
  };

  it('直轄領だけの国どうしを結合しても、結果の直轄領は 1 つ', () => {
    const both = project([
      ...make().histories.filter(h => h.featureId !== F('W')),
      hist('Q', [{ year: 1000, ...country('Q') }]),
      hist('W', [{ year: 1000, ...state('W', { parent: 'Q', directDomain: true }) }]),
    ]);
    const before = ended(both);
    expect(['P', 'Q'].map(id => at(before, id, 1300)?.kind)).toEqual(['leaf', 'leaf']);
    const merged = merge(before, 1300, ['P', 'Q']);
    expect(holders(merged, 1300)).toEqual([onlyDomain(merged, 1300)]);
    quiet(merged);
  });

  it('上位領域を隣と結合しても、国は集約地物の記録のまま結果の下へ移る', () => {
    const parts = make().histories.map(h => h.featureId === F('P')
      ? hist('P', [{ year: 1000, features: [aggOf('P', 'A')], vertices: [] }]) : h);
    const before = ended(project([hist('A', [{ year: 1000, ...country('A') }]), ...parts]));
    const merged = merge(before, 1300, ['A', 'W']);
    const recorded = (id: string) => recordedFeaturesAt(merged, Y(1300)).find(f => f.id === F(id));
    expect(recorded('P')).toMatchObject({ kind: 'aggregate', parentId: expect.stringMatching(/^nf/) as string });
    expect(recorded('D')).toMatchObject({ directDomain: true, parentId: F('P') });
    expect(leafAt(merged, 'P', 1300).shape).toEqual(leafAt(before, 'P', 1300).shape);
    quiet(merged);
    quiet(setEnd(merged, 'H', 1000, null));
  });

  it.each([[['P']], [['P', 'W']]] as const)('その年に存在しない集約地物の下へ %j を移す', (targets) => {
    const before = project([...ended(make()).histories, hist('A', [{ year: 1000, ...country('A') }])]);
    expect(at(before, 'A', 1300)).toBeUndefined();
    const moved = reparent(before, 1300, targets, parentExisting(F('A')));
    expect(at(moved, 'A', 1300)?.kind).toBe('aggregate');
    expect(targets.map(id => at(moved, id, 1300)?.parentId)).toEqual(targets.map(() => F('A')));
    quiet(moved);
  });

  it('行き先にした国の直轄領の名前は、もとの記録のまま変わらない', () => {
    const before = ended(edit(make(), 'D', 1100, rename));
    const moved = reparent(before, 1300, ['W'], parentExisting(F('P')));
    expect(at(moved, 'D', 1300)?.attributes.name).toBe('旧領');
    quiet(moved);
  });

  it('隣と共有する頂点を動かすと、より新しい年の隣の記録も変わることを数える', () => {
    const before = edit(ended(make()), 'W', 1500, f => withAttributes(f, withName(f.attributes, '隣')));
    const proposal = createEditProposal(F('P'), Y(1300), { feature: leafAt(before, 'P', 1300), vertices: verts([['d1', 21, 0]]) });
    const after = committed(before, createLiveEditBinding(accessOf(before)).startProcess(proposal));
    expect(getVertex(verticesAt(after, Y(1500)), asVertexId('d1'))?.coordinate.lon).toBe(21);
    expect(resolvedVertexCarryForward(before, after, proposal)).toEqual({ from: Y(1300), to: Y(1500), anchorCount: 1 });
  });

  it('外周を消すと直轄領の次の錨で戻ることを、確認で言う', () => {
    const before = ended(edit(make(), 'D', 1500, rename));
    const app = new VanishApp(before);
    expect(reappearsAfterSliceDelete(before, F('P'), Y(1300), calendar)).toEqual(Y(1500));
    expect(app.deleteLastOuter('P', 1300)).toBe('committed');
    expect([1300, 1499, 1500].map(year => at(app.root, 'P', year) !== undefined)).toEqual([false, false, true]);
    expect(reappearsAfterSliceDelete(ended(make()), F('P'), Y(1300), calendar)).toBeNull();
  });

  it('一直線上の頂点の削除は、形が変わらないと言う', () => {
    const [q, d1, d2, p] = RINGS.D;
    const before = ended(project(make().histories.map(h => h.featureId !== F('D') ? h : hist('D', [{
      year: 1000,
      features: [{ ...leafOf('D', [q, 'mid', d1, d2, p], { parent: 'P', directDomain: true }) }],
      vertices: [...held(RINGS.D), ...verts([['mid', 15, 0]])],
    }]))));
    const planOf = (id: string) => buildVertexDeletePlan({ getRoot: () => before, getTime: () => Y(1300) },
      { ownerFeatureId: F('P'), vertexIds: new Set([asVertexId(id)]) });
    expect(planOf('mid')).toMatchObject({ kind: 'survive', shapeKept: true });
    expect(planOf('d1')).toMatchObject({ kind: 'survive', shapeKept: false });
  });

  it('隣の面の角になっている一直線上の頂点は、削除を断る', () => {
    // 国の下の辺の途中 mid で、下の 2 つの面 S・T が接する。
    const ring = ['q', 'mid', 'd1', 'd2', 'p'];
    const mid = verts([['mid', 15, 0]]);
    const below = verts([['s0', 10, -5], ['s1', 15, -5], ['t1', 20, -5]]);
    const face = (id: string, corners: readonly string[]) => hist(id, [{
      year: 1000, features: [leafOf(id, corners)], vertices: [...held(corners), ...mid, ...below.filter(v => corners.includes(String(v.id)))],
    }]);
    const before = ended(project([
      ...make().histories.filter(h => h.featureId !== F('D')),
      hist('D', [{ year: 1000, features: [leafOf('D', ring, { parent: 'P', directDomain: true })], vertices: [...held(ring), ...mid] }]),
      face('S', ['s0', 's1', 'mid', 'q']),
      face('T', ['s1', 't1', 'd1', 'mid']),
    ]));
    expect(buildVertexDeletePlan({ getRoot: () => before, getTime: () => Y(1300) },
      { ownerFeatureId: F('P'), vertexIds: new Set([asVertexId('mid')]) })?.kind).toBe('refused');
  });

  it('国を改名してから州を戻すと直轄領の名前も残る', () => {
    const named = edit(make(), 'D', 1100, rename);
    const changed = edit(ended(named), 'P', 1300, f => withAttributes(f, withName(f.attributes, '新しい国')));
    const back = setEnd(changed, 'H', 1000, null);
    expect(at(back, 'P', 1400)?.attributes.name).toBe('新しい国');
    expect(at(back, 'D', 1400)?.attributes.name).toBe('旧領');
    quiet(back);
  });

  it.each([
    ['分割', (r: DomainRoot) => split(r, 'P', 1300)],
    ['穴あけ', (r: DomainRoot) => drill(r, 'P', 1300)],
  ] as const)('%sが、より新しい国の錨に及ばない', (_, change) => {
    const named = edit(ended(make()), 'P', 1500, f => withAttributes(f, withName(f.attributes, '別の名')));
    const before = reparent(named, 1500, ['W'], parentExisting(F('P')));
    const after = change(before);
    expect(picture(after, 1300)).not.toEqual(picture(before, 1300));
    expect(picture(after, 1500)).toEqual(picture(before, 1500));
    quiet(after);
  });

  it.each([
    ['分割', (r: DomainRoot) => split(r, 'P', 1300)],
    ['穴あけ', (r: DomainRoot) => drill(r, 'P', 1300)],
  ] as const)('直轄領の錨がまたぐ年に国だけが歴史の錨を持つときも、%sはその錨に及ばない', (_, change) => {
    const parts = make().histories.map(h => h.featureId !== F('P') ? h
      : hist('P', [{ year: 1000, end: 1500, ...country() }, { year: 1500, ...country() }]));
    const before = ended(project(parts));
    expect(before.histories.find(h => h.featureId === F('D'))!.series.entries).toHaveLength(1);
    const after = change(before);
    expect(leafAt(after, 'P', 1300)).not.toBe(leafAt(before, 'P', 1300));
    expect(picture(after, 1300)).not.toEqual(picture(before, 1300));
    expect(picture(after, 1500)).toEqual(picture(before, 1500));
    quiet(after);
  });

  it.each([
    ['分割', (r: DomainRoot) => split(r, 'P', 1300)],
    ['穴あけ', (r: DomainRoot) => drill(r, 'P', 1300)],
  ] as const)('同じ土地の 1 枚の面へ戻る年があれば、%sはその年に及ばない', (_, change) => {
    const before = backToLeaf();
    expect(recordedFeaturesAt(before, Y(1300)).find(f => f.id === F('P'))?.kind).toBe('aggregate');
    expect(recordedFeaturesAt(before, Y(1500)).find(f => f.id === F('P'))?.kind).toBe('leaf');
    const after = change(before);
    expect(picture(after, 1300)).not.toEqual(picture(before, 1300));
    for (const root of [after, reopen(after)]) expect(picture(root, 1500)).toEqual(picture(before, 1500));
    quiet(after);
  });

  it('国の中に新しい州を描くと同じ直轄領が戻る', () => {
    const before = ended(edit(make(), 'D', 1100, rename));
    const proposal = createEditProposal(F('X'), Y(1300), {
      feature: leafOf('X', ['x0', 'x1', 'x2', 'x3'], { parent: 'P' }),
      vertices: verts([['x0', 13, 3], ['x1', 17, 3], ['x2', 17, 7], ['x3', 13, 7]]),
      sharedCandidateIds: new Map(),
    });
    const after = committed(before, createLiveAddBinding(accessOf(before)).startProcess(proposal));
    expect(at(after, 'D', 1300)?.attributes.name).toBe('旧領');
    expect(leafAt(after, 'D', 1300).shape.rings).toHaveLength(2);
    quiet(after);
  });

  it.each([['分割', split], ['穴あけ', drill]] as const)('直轄領に後の年の改名がある国を%sし、州の終了を取り消す', (_, carve) => {
    const named = edit(make(), 'D', 1500, rename);
    const before = ended(named);
    const changed = carve(before, 'P', 1300);
    const later = (r: DomainRoot) => r.histories.find(h => h.featureId === F('D'))?.series.entries.find(e => e.start.year === 1500);
    expect(later(changed)).toEqual(later(before));
    const carved = reopen(changed);
    expect(picture(carved, 1500)).toEqual(picture(before, 1500));
    const restored = setEnd(carved, 'H', 1000, null);
    expect(leafAt(restored, 'D', 1300).shape).toEqual(leafAt(carved, 'P', 1300).shape);
    // 終了年を取り消すと州との共有頂点に改めて番号が付く。場所と共有関係を比べる。
    expect(pictureByPlace(restored, 1500)).toEqual(pictureByPlace(reopen(named), 1500));
    expect(at(restored, 'D', 1500)?.attributes.name).toBe('旧領');
    quiet(restored);
  });

  it.each([['分割', split], ['穴あけ', drill]] as const)('国を%sしても、新しい面は国の下位領域にならない', (_, carve) => {
    const before = ended(make());
    const after = carve(before, 'P', 1300);
    expect(leafAt(after, 'P', 1300).shape).not.toEqual(leafAt(before, 'P', 1300).shape);
    expect(featuresAt(after, Y(1300)).map(f => f.parentId)).toEqual([undefined, undefined, undefined]);
    quiet(after);
  });

  it('国の頂点を動かせる。より古い年の州と直轄領は変わらない', () => {
    const before = ended(make());
    const after = edit(before, 'P', 1300, f => f, [['q', 9, 0]]);
    expect(picture(after, 1300)).not.toEqual(picture(before, 1300));
    expect(picture(after, 1100)).toEqual(picture(before, 1100));
    quiet(after);
  });

  it('辺に頂点を追加してから削除できる', () => {
    const before = ended(make());
    const target = leafAt(before, 'P', 1300);
    const [a, b, ...rest] = target.shape.rings[0]!.vertexIds;
    const added = createVertex(asVertexId('mid'), { lon: 15, lat: -2 });
    const shape = createShape([createTerritoryRing(target.shape.rings[0]!.id, [a!, added.id, b!, ...rest])]);
    const inserted = committed(before, createLiveEditBinding(accessOf(before)).startProcess(createEditProposal(F('P'), Y(1300), {
      feature: withLeafShape(target, shape),
      vertices: [added],
      edgeInsert: { startVertexId: a!, endVertexId: b!, vertexId: added.id },
    })));
    const app = new VanishApp(reopen(inserted));
    expect(app.deleteVertices('P', 1400, ['mid']).status).toBe('committed');
    expect(leafAt(app.root, 'P', 1300).shape).toEqual(shape);
    expect(leafAt(app.root, 'P', 1400).shape).toEqual(target.shape);
    quiet(app.root);
  });

  it('最後の輪郭を消すと国も消え、取り消すと同じ形で戻る', () => {
    const app = new VanishApp(ended(make()));
    expect(app.deleteLastOuter('P', 1300)).toBe('committed');
    expect(at(app.root, 'P', 1300)).toBeUndefined();
    expect(at(app.root, 'D', 1300)).toBeUndefined();
    quiet(app.root);
    app.undo();
    remaining(app.root, 1300);
  });

  it('重なる面を描き、国の側を削ってから州を戻す', () => {
    const before = ended(edit(make(), 'D', 1100, rename));
    const drawn = draw(before, 1300, 'P');
    expect(holders(drawn, 1300)).toEqual(['X']);
    const restored = setEnd(reopen(drawn), 'H', 1000, null);
    expect(leafAt(restored, 'D', 1300).attributes.name).toBe('旧領');
    expect(leafAt(restored, 'D', 1300).shape).toEqual(leafAt(drawn, 'P', 1300).shape);
    quiet(restored);
  });

  it('国を全部覆う面を残すと国も直轄領も残らない', () => {
    const before = ended(make());
    const drawn = draw(before, 1300, 'P', true);
    expect(at(drawn, 'P', 1300)).toBeUndefined();
    expect(at(drawn, 'D', 1300)).toBeUndefined();
    expect(pictureByPlace(drawn, 1100)).toEqual(pictureByPlace(before, 1100));
    quiet(drawn);
  });

  /** 頂点の番号を替えずに、国の形の角を直す確定。 */
  const corners = [
    ['角の削除', (r: DomainRoot, id: string) => cornerEdit(r, id, f => ringOf(f, ['q', 'd1', 'd2']), [])],
    ['角の追加', (r: DomainRoot, id: string) => cornerEdit(r, id, f => ringOf(f, ['q', 'mid', 'd1', 'd2', 'p']), [['mid', 15, -2]])],
    ['角の移動', (r: DomainRoot, id: string) => cornerEdit(r, id, f => f, [['q', 9, -1]])],
  ] as const;
  const ringOf = (f: LeafFeature, vertexIds: readonly string[]): LeafFeature =>
    withLeafShape(f, createShape([createTerritoryRing(f.shape.rings[0]!.id, vertexIds.map(asVertexId))]));
  const cornerEdit = (root: DomainRoot, id: string, change: (f: LeafFeature) => LeafFeature, moved: Parameters<typeof verts>[0]) => {
    const was = existingFeaturesAt(root, Y(1300)).find(f => isDirectDomainLeaf(f) && f.parentId === F('P')) as LeafFeature;
    const target = id === 'D' ? was : leafAt(root, id, 1300);
    const feature = change(target);
    const ids = feature.shape.rings[0]!.vertexIds;
    const inserted = ids.indexOf(asVertexId('mid'));
    const gone = was.shape.rings[0]!.vertexIds.filter(v => !ids.includes(v));
    return createEditProposal(F(id), Y(1300), {
      feature, vertices: verts(moved),
      ...(gone.length === 0 ? {} : { vertexDelete: { vertexIds: gone } }),
      ...(inserted < 0 ? {} : { edgeInsert: { startVertexId: ids[inserted - 1]!, endVertexId: ids[inserted + 1]!, vertexId: ids[inserted]! } }),
    });
  };
  const newer = [
    ['直轄領だけの改名', () => ended(edit(make(), 'D', 1500, rename))],
    ['国だけの改名', () => edit(ended(make()), 'P', 1500, f => withAttributes(f, withName(f.attributes, '別の名')))],
    ['国の改名と州の加入', () => reparent(edit(ended(make()), 'P', 1500, f => withAttributes(f, withName(f.attributes, '別の名'))), 1500, ['W'], parentExisting(F('P')))],
  ] as const;

  it.each(newer.flatMap(([record, before]) => corners.map(([name, change]) => [name, record, before, change] as const)))(
    '%sは、%sの歴史の錨にも、直轄領の記録を直したときと同じに引き継ぐ', (_name, _record, build, change) => {
      const before = reopen(build());
      const after = committed(before, createLiveEditBinding(accessOf(before)).startProcess(change(before, 'P')));
      const direct = applyEditProposal(before, change(before, 'D'), calendar);
      const shapeAt = (root: DomainRoot, year: number) => {
        const domain = existingFeaturesAt(root, Y(year)).find(f => f.id === F('D')) as LeafFeature;
        return domain.shape.rings[0]!.vertexIds.map(id => [id, getVertex(verticesAt(root, Y(year)), id)?.coordinate]);
      };
      for (const root of [after, reopen(after)]) {
        expect(shapeAt(root, 1100)).toEqual(shapeAt(before, 1100));
        expect(shapeAt(root, 1300)).not.toEqual(shapeAt(before, 1300));
        for (const year of [1300, 1499, 1500, 1800]) expect(shapeAt(root, year)).toEqual(shapeAt(direct, year));
        expect(shapeAt(root, 1500)).toEqual(shapeAt(root, 1300));
      }
      quiet(after);
    });

  it.each(corners)('%sは、国が 1 枚の面へ戻る年の記録にも引き継ぐ', (_name, change) => {
    const before = backToLeaf();
    const after = committed(before, createLiveEditBinding(accessOf(before)).startProcess(change(before, 'P')));
    for (const root of [after, reopen(after)]) {
      const pointsAt = (year: number) => leafAt(root, 'P', year).shape.rings[0]!.vertexIds.map(id => getVertex(verticesAt(root, Y(year)), id)?.coordinate);
      expect(pointsAt(1300)).not.toEqual(leafAt(before, 'P', 1300).shape.rings[0]!.vertexIds.map(id => getVertex(verticesAt(before, Y(1300)), id)?.coordinate));
      expect(pointsAt(1500)).toEqual(pointsAt(1300));
    }
    quiet(after);
  });

  it('州が終わる年をまたぐ重なりは 1 件で、削った面にその年の錨を作らない', () => {
    const before = setEnd(make(), 'H', 1000, 1450);
    const room = project(before.histories.filter(h => h.featureId !== F('W')));
    const proposal = createEditProposal(F('X'), Y(1300), {
      feature: leafOf('X', ['x0', 'x1', 'x2', 'x3']),
      vertices: verts([['x0', 13, -3], ['x1', 25, -3], ['x2', 25, 15], ['x3', 13, 15]]),
      sharedCandidateIds: new Map(),
    });
    const binding = createLiveAddBinding(accessOf(room));
    const asked = binding.startProcess(proposal);
    if (asked.status !== PROCESS_STATUS.ConflictsPending) throw new Error(asked.status);
    expect(asked.conflicts).toHaveLength(1);
    const drawn = committedKeeping(room, binding, proposal, 'X', 'piece');
    const starts = (root: DomainRoot, id: string) => root.histories.find(h => h.featureId === F(id))!.series.entries.map(e => e.start.year);
    expect(starts(drawn, 'X')).toEqual([1300]);
    quiet(drawn);
    const opened = reopen(drawn);
    const drilled = drill(opened, 'X', 1400, [[21, 2], [23, 2], [23, 4], [21, 4]]);
    const made = drilled.histories.find(h => !opened.histories.some(o => o.featureId === h.featureId))!;
    expect(made.series.entries.at(-1)!.end).toBeNull();
    expect(at(drilled, String(made.featureId), 1500)).toBeDefined();
    quiet(drilled);
  });

  it('共有頂点の食い違いは、画面に出ない直轄領でなく国の名前で断る', () => {
    const before = ended(make());
    const after = { ...before, histories: before.histories.map(h => h.featureId !== F('D') ? h : { ...h, series: { entries: h.series.entries.map(e => ({
      ...e, anchor: createAnchor(e.anchor.id, createAnchorSnapshot(e.anchor.snapshot.features,
        createVertexStore([...e.anchor.snapshot.vertices.byId.values()].map(v => v.id === asVertexId('d1') ? createVertex(v.id, createCoordinate(21, 0)) : v)))),
    })) } }) };
    const [found] = vertexDivergencesIntroduced(before, after, Y(1300), F('P'));
    expect(found).toMatchObject({ featureName: 'Pの名', partName: null, otherName: 'Wの名' });
  });

  it('頂点の移動を、直轄領だけの改名の錨へ引き継ぐことを数える', () => {
    const before = ended(edit(make(), 'D', 1500, rename));
    const proposal = createEditProposal(F('P'), Y(1300), { feature: leafAt(before, 'P', 1300), vertices: verts([['q', 9, 0]]) });
    const after = committed(before, createLiveEditBinding(accessOf(before)).startProcess(proposal));
    expect(resolvedVertexCarryForward(before, after, proposal)).toEqual({ from: Y(1300), to: Y(1500), anchorCount: 1 });
  });

  it('州の無い国の重なりは、国の名前と色で見せる。州が後の年に戻っても 1 件のまま解ける', () => {
    const own = createColorInfo(false, '#abcdef', '#bcdefa', '#cdefab');
    const before = reparent(ended(edit(make(), 'D', 1000, f => ({ ...f, color: own }))), 1500, ['W'], parentExisting(F('P')));
    const proposal = createEditProposal(F('X'), Y(1300), {
      feature: leafOf('X', ['x0', 'x1', 'x2', 'x3']),
      vertices: verts([['x0', 13, 3], ['x1', 17, 3], ['x2', 17, 15], ['x3', 13, 15]]),
      sharedCandidateIds: new Map(),
    });
    const binding = createLiveAddBinding(accessOf(before));
    const asked = binding.startProcess(proposal);
    if (asked.status !== PROCESS_STATUS.ConflictsPending) throw new Error(asked.status);
    expect(asked.conflicts).toHaveLength(1);
    const conflict = asked.conflicts[0]!;
    const side = conflict.a.featureId === F('X') ? conflict.b : conflict.a;
    const shown = leafAt(asked.trialState, 'P', 1300);
    expect(side.displayName).toBe(shown.attributes.name);
    expect(shown.color.fillColor).not.toBe(own.fillColor);
    expect(participantFillColor(conflict, side.featureId, asked.trialState)).toBe(shown.color.fillColor);
    const drawn = draw(before, 1300, 'P');
    expect([1300, 1500, 1800].map(year => holders(drawn, year))).toEqual([['X'], ['X'], ['X']]);
    quiet(drawn);
  });

  it('もとから外周をはみ出している直轄領の穴は、離れた角の編集を止めない', () => {
    const domain = domainOf('P');
    const hole = verts([['k0', 18, 4], ['k1', 22, 4], ['k2', 22, 6], ['k3', 18, 6]]);
    const before = ended(project(make().histories.map(h => h.featureId !== F('D') ? h : hist('D', [{
      year: 1000,
      features: domain.features.map(f => withLeafShape(f, createShape([
        ...f.shape.rings, createHoleRing(asRingId('k'), hole.map(v => v.id), f.shape.rings[0]!.id)]))),
      vertices: [...domain.vertices, ...hole],
    }]))));
    const after = edit(before, 'P', 1300, f => f, [['q', 9, 0]]);
    expect(getVertex(verticesAt(after, Y(1300)), asVertexId('q'))?.coordinate.lon).toBe(9);
  });

  it.each([...newer.filter(([record]) => record !== '国の改名と州の加入'), ['国が 1 枚の面へ戻る年', backToLeaf] as const])('%sの歴史の錨に飛び地が入らないことを知らせる', (_record, build) => {
    const before = build();
    const target = leafAt(before, 'P', 1300);
    const drawn = addRing(target, RING_ADD_MODE.Enclave, [[40, 0], [45, 0], [45, 5]].map(([lon, lat]) => createCoordinate(lon!, lat!)), verticesAt(before, Y(1300)), ids);
    if (drawn.status !== 'ok') throw new Error(drawn.status);
    const after = committed(before, createLiveShapeEditBinding(accessOf(before), UI_COMMAND_LABEL.RingAdd).startProcess(
      createEditProposal(F('P'), Y(1300), { feature: drawn.feature, vertices: [...drawn.vertices] })));
    expect(leafAt(after, 'P', 1300).shape.rings).toHaveLength(2);
    expect(leafAt(after, 'P', 1500).shape.rings).toHaveLength(1);
    expect(ringEditNotInNewerText(before, after, F('P'), Y(1300))).toBe(
      APP_STRINGS.ringEditNotInNewer(formatTimePoint(Y(1300)), formatTimePoint(Y(1500)), 1, ANCHOR_EDIT_STRINGS.openButton));
  });
});

describe('分割・穴あけでできる地物の終わりの予告（B254）', () => {
  /** 確定でできた地物の終わり。 */
  const endOf = (before: DomainRoot, after: DomainRoot): number | null => {
    const known = new Set(before.histories.map((h) => h.featureId));
    const made = after.histories.find((h) => !known.has(h.featureId))!;
    return featurePresence([made], made.featureId, calendar)[0]!.end?.year ?? null;
  };
  const domainAgain = (year: number) => ({ year, ...domainOf('P') });
  const withDomain = (returns: boolean, ...extra: Parameters<typeof hist>[1][number][]): DomainRoot =>
    ({ ...world(returns), histories: world(returns).histories.map((h) => (h.featureId === F('D') ? hist('D', [domainAgain(1000), ...extra]) : h)) });
  /** 州 H が 1200 年に終わり、直轄領 D だけが残る国 P。 */
  const onlyDomain = (...extra: Parameters<typeof hist>[1][number][]): DomainRoot => setEnd(project([
    hist('P', [{ year: 1000, ...country() }]),
    hist('H', [{ year: 1000, ...state('H', { parent: 'P' }) }]),
    hist('D', [domainAgain(1000), ...extra]),
  ]), 'H', 1000, 1200);
  /** 1500 年に国が 1 枚の面へ戻る（`east` はその年の東の端の経度）。`between` は、それより古い年に直轄領が持つ別の記録。 */
  const backToLeaf = (east: number, ...between: Parameters<typeof hist>[1][number][]): DomainRoot => {
    const ring = east === 20 ? RINGS.D : ['q', 'e1', 'e2', 'p'];
    return project([
      hist('P', [{ year: 1000, end: 1500, ...country() }, { year: 1500, features: [leafOf('P', ring)], vertices: [...held(ring), ...(east === 20 ? [] : verts([['e1', east, 0], ['e2', east, 10]]))] }]),
      hist('D', [{ ...domainAgain(1000), end: between[0]?.year ?? 1500 }, ...between.map(b => ({ ...b, end: 1500 }))]),
    ]);
  };
  /** 国と直轄領が 1300 年にともに終わり、1500 年に国自身の錨で同じ土地へ戻る。 */
  const gapBeforeReturn = project([
    hist('P', [{ year: 1000, end: 1300, ...country() }, { year: 1500, features: [leafOf('P', RINGS.D)], vertices: held(RINGS.D) }]),
    hist('D', [{ ...domainAgain(1000), end: 1300 }]),
  ]);
  /** 解散後も直轄領の土地が続く。1400 年に直轄領が終わり、同じ土地に国自身の錨が立つ。 */
  const landContinues = project([
    hist('P', [{ year: 1000, end: 1300, ...country() }, { year: 1400, features: [leafOf('P', RINGS.D)], vertices: held(RINGS.D) }]),
    hist('D', [{ ...domainAgain(1000), end: 1400 }]),
  ]);
  const smaller = (year: number) => ({
    year, features: domainOf('P').features.map(f => withLeafShape(f, leafOf('D', ['q', 's1', 's2', 'p']).shape)),
    vertices: [...held(['q', 'p']), ...verts([['s1', 19, 0], ['s2', 19, 10]])],
  });
  const aggregateOf = (id: string) => ({ features: [aggOf(id)], vertices: [] });
  /** W の西の端を `west`、東の端を `east` にした記録。端が元の位置なら元の頂点を使う。 */
  const narrowed = (west: number, east: number) => {
    const ring = [
      ...(west === 20 ? [['d1', 20, 0]] : [['x1', west, 0]]), ...(east === 30 ? [['w1', 30, 0], ['w2', 30, 10]] : [['y1', east, 0], ['y2', east, 10]]),
      ...(west === 20 ? [['d2', 20, 10]] : [['x2', west, 10]]),
    ] as [string, number, number][];
    return { features: [leafOf('W', ring.map(([v]) => v))], vertices: verts(ring) };
  };
  const changing = (west: number, east: number): DomainRoot =>
    project([hist('W', [{ year: 1000, ...state('W') }, { year: 1200, ...narrowed(west, east) }, { year: 1400, ...state('W') }])]);

  it.each<readonly [string, DomainRoot, string, number, number | null, boolean]>([
    ['国が戻る年より新しい年に同じ形の錨がある', withDomain(true, domainAgain(2000)), 'D', 1750, 1900, false],
    ['国が戻り、ほかに錨が無い', world(true), 'D', 1750, 1900, false],
    ['国が戻る年より古い年に同じ形の錨がある', withDomain(true, domainAgain(1800)), 'D', 1750, 1800, false],
    ['国が戻らず、同じ形の錨がある', withDomain(false, domainAgain(1800)), 'D', 1750, 1800, false],
    ['国が戻らず、ほかに錨が無い', world(false), 'D', 1750, null, false],
    ['途中が集約地物', project([hist('W', [{ year: 1000, ...state('W') }, { year: 1300, ...aggregateOf('W') }, { year: 1500, ...state('W') }])]), 'W', 1100, 1500, true],
    ['途中の錨が空', project([hist('W', [{ year: 1000, ...state('W') }, { year: 1200, features: [], vertices: [] }, { year: 1400, ...state('W') }])]), 'W', 1100, 1200, false],
    ['途中で終わっていて、空の錨は無い', project([hist('W', [{ year: 1000, end: 1200, ...state('W') }, { year: 1400, ...state('W') }])]), 'W', 1100, 1200, false],
    ['途中で東の側だけに縮む', changing(27, 30), 'W', 1100, 1400, true],
    ['直轄領だけの国で、より新しい年に直轄領の同じ形の錨がある', onlyDomain(domainAgain(1500)), 'P', 1300, 1500, false],
    ['直轄領だけの国で、ほかに錨が無い', onlyDomain(), 'P', 1300, null, false],
    ['直轄領だけの国で、より新しい年に国の錨がある', edit(onlyDomain(), 'P', 1500, f => withAttributes(f, withName(f.attributes, '別の名'))), 'P', 1300, 1500, false],
    ['直轄領だけの国が、同じ土地の 1 枚の面へ戻る', backToLeaf(20), 'P', 1300, 1500, false],
    ['直轄領だけの国が、別の土地の記録を挟んで同じ土地の 1 枚の面へ戻る', backToLeaf(20, smaller(1400)), 'P', 1300, 1500, true],
    ['直轄領だけの国が、別の土地の 1 枚の面へ戻る', backToLeaf(18), 'P', 1300, null, false],
    ['直轄領だけの国も土地も一度終わり、同じ土地へ戻る', gapBeforeReturn, 'P', 1100, 1300, false],
    ['直轄領だけの国は解散しても土地が続き、同じ土地へ戻る', landContinues, 'P', 1100, 1400, true],
  ])('%s: 予告は確定の結果と一致する', (_name, root, id, year, end, mayEndEarlier) => {
    expect(carveEndOf(root, F(id), Y(year), calendar)).toEqual(end === null ? null : { end: Y(end), mayEndEarlier });
    const lon = id === 'W' ? 23 : 13;
    const region = id !== 'W' ? undefined : ([[24, 4], [26, 4], [26, 6], [24, 6]] as const);
    for (const after of [split(root, id, year, lon), drill(root, id, year, region)]) expect(endOf(root, after)).toBe(end);
  });

  it('直轄領だけの国の形の記録では、解散の境は最初だけ、のちの直轄領自身の終了は錨に数えない', () => {
    // 入力に修復を要する矛盾がなく、存在する土地がない年と解散中も土地が続く年を区別できる。
    quiet(gapBeforeReturn);
    quiet(landContinues);
    expect([1100, 1300, 1500].map(year => [roleOf(gapBeforeReturn, 'P', year), roleOf(gapBeforeReturn, 'D', year)])).toEqual([
      ['最上位', '居ない'], ['居ない', '居ない'], ['最上位', '居ない'],
    ]);
    expect([1100, 1300, 1400].map(year => [roleOf(landContinues, 'P', year), roleOf(landContinues, 'D', year)])).toEqual([
      ['最上位', '居ない'], ['居ない', '最上位'], ['最上位', '居ない'],
    ]);

    // D は 1400 年から隣の国 Q の直轄領となり、1700 年に終わる。元の国 P の土地と重ならず、その年に P の錨はない。
    const laterEnd = project([
      ...landContinues.histories.filter(h => h.featureId !== F('D')),
      hist('D', [
        { ...domainAgain(1000), end: 1400 },
        { year: 1400, end: 1700, features: [leafOf('D', RINGS.W, { parent: 'Q', directDomain: true })], vertices: held(RINGS.W) },
      ]),
      hist('Q', [{ year: 1400, ...country('Q') }]),
      hist('H', [{ year: 1400, ...state('H', { parent: 'Q' }) }]),
    ]);
    quiet(laterEnd);
    expect([1400, 1700].map(year => [roleOf(laterEnd, 'P', year), roleOf(laterEnd, 'D', year), roleOf(laterEnd, 'Q', year)])).toEqual([
      ['最上位', 'Qの直轄領', '最上位'], ['最上位', '居ない', '最上位'],
    ]);
    expect(laterShapesOf(laterEnd.histories, F('P'), Y(1100), calendar).map(s => [s.start.year, s.leaf.id, s.anchored])).toEqual([
      [1300, F('D'), false], [1400, F('P'), true],
    ]);
  });

  it('終わる年までの間に元の地物の別の記録があれば、重なりの解決しだいで早く終わりうると分かる', () => {
    const root = changing(20, 29);
    expect(carveEndOf(root, F('W'), Y(1100), calendar)).toEqual({ end: Y(1400), mayEndEarlier: true });
    const region = [[24, 4], [26, 4], [26, 6], [24, 6]] as const;
    const ends = (keeps: 'piece' | 'original') =>
      [split(root, 'W', 1100, 23, keeps), drill(root, 'W', 1100, region, '穴の地物', keeps)].map((after) => endOf(root, after));
    expect(ends('piece')).toEqual([1400, 1400]);
    expect(ends('original')).toEqual([1200, 1200]);
  });

  it('国が戻る年までに元の地物が存在しない期間があれば、重なりの解決しだいで早く終わりうると分かる', () => {
    const base = world(true);
    const other = { features: [leafOf('D', ['q', 'e1', 'e2', 'p'], { parent: 'P', directDomain: true })], vertices: verts([['q', 10, 0], ['e1', 18, 0], ['e2', 18, 10], ['p', 10, 10]]) };
    const root: DomainRoot = { ...base, histories: [
      ...base.histories.map((h) => (h.featureId === F('D') ? hist('D', [{ ...domainAgain(1000), end: 1800 }, { year: 1900, ...other }]) : h)),
      hist('X', [{ year: 1800, end: 1900, features: [leafOf('X', RINGS.D)], vertices: held(RINGS.D) }]),
    ] };
    expect(issues(root)).toEqual([]);
    expect(carveEndOf(root, F('D'), Y(1750), calendar)).toEqual({ end: Y(1900), mayEndEarlier: true });
  });
});
