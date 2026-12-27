// 問 2 の段 Q2-12b（州が居なくなった前の側の年の土地を、国へ返す
// §7.3）: 存続期間の編集で、下位領域が上位領域の下に居た年のうち、その下位領域の新しい最初の年より前の年（前の側）で
// 居なくなったら、その年の土地を上位領域の直轄領へ返す。下位領域が直轄領だけになる年は、上位領域を 1 枚の面に戻す。
// 原則 3（最初からそう描いたのと同じ結果）。後ろの側（終わりを早める）は今までどおり穴を残す。
//
// 画面と同じ道（存続期間の編集の束ね `createLiveIntervalBinding`）で確定し、押す前の空打ちが確定と同じ記録を返すこと、
// 確定の後・保存の前の確認・開き直しのどれも何も言わないことを見る。見本も画面と同じ道で作る。
//
//   npx vitest run src/ui/consistency-binding.q2-12b-return-land.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, type AnchorEntry } from '../domain/anchor-series';
import { lostDirectDomainInputs } from '../domain/affiliation/direct-domain-inputs';
import { splitSeriesAt } from '../domain/affiliation/series-intervals';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo, withName } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { FEATURE_KIND, createLeafFeature, isDirectDomainLeaf, withLeafShape, type Feature } from '../domain/feature';
import { alignMultiPolygon, storedCoordinate } from '../domain/geo/index';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type AnchorId, type FeatureId } from '../domain/ids';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { checkConsistency, checkHierarchyOverTime, detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, projectsEqual, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { absorbRepeatedAnchors } from '../domain/affiliation/absorb-repeated-anchors';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';
import {
  createLiveAddBinding,
  createLiveAffiliationBinding,
  createLiveEditBinding,
  createLiveShapeEditBinding,
} from './consistency-binding';
import { withOwnVertex } from '../test-support/own-vertex';
import { createLiveIntervalBinding, previewAnchorIntervalForRoot } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { featuresAt, leafAtPoint, verticesAt } from './live-lookup';
import { buildChangeStartIntent, buildDeleteAnchorIntent, buildEndHereIntent, buildSetEndIntent, type AnchorIntervalEditIntent } from './property/index';
import { ANCHOR_INTERVAL_OP } from './property/contracts';
import { UI_COMMAND_LABEL } from './shell/command-result';

const calendar = getCalendar('gregorian');
const Y = timePointYear;
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

function hist(id: string, year: number, features: readonly Feature[], vertices: readonly Vertex[]): FeatureHistory {
  return { featureId: fid(id), series: { entries: [createAnchorEntry(anchorOf(`anc-${id}-${String(year)}`, features, vertices), Y(year), null)] } };
}

function shell(histories: readonly FeatureHistory[]): DomainRoot {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

/** 0 年から最上位の面情報 `ids`（一辺 10 の四角を横に並べ、隣と共有頂点でつなぐ）。 */
function tiles(ids: readonly string[]): DomainRoot {
  const made: { feature: Feature; vertices: Vertex[] }[] = [];
  const histories: FeatureHistory[] = [];
  ids.forEach((id, i) => {
    const t = leafTile(id, i * 10, 0, 10, 10, undefined, made);
    made.push(t);
    histories.push(hist(id, 0, [t.feature], t.vertices));
  });
  return shell(histories);
}

/** 1000 年からの 40×40 の面 P（`withWest` なら、西に辺を共有する Q も置く）。 */
function country(withWest = false): DomainRoot {
  if (!withWest) {
    const p = leafTile('P', 0, 0, 40, 40);
    return shell([hist('P', 1000, [p.feature], p.vertices)]);
  }
  const q = leafTile('Q', -40, 0, 40, 40);
  const p = leafTile('P', 0, 0, 40, 40, undefined, [q]);
  return shell([hist('Q', 1000, [q.feature], q.vertices), hist('P', 1000, [p.feature], p.vertices)]);
}

function access(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`q-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`q-r-${String((n += 1))}`),
  };
}

function reparent(root: DomainRoot, target: string, to: string | ParentDecision, year: number): DomainRoot {
  const t = Y(year);
  const decision = typeof to === 'string' ? parentExisting(fid(to)) : to;
  const built = buildAffiliationProposalForTargets(featuresAt(root, t), [fid(target)], decision, {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: verticesAt(root, t),
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(built)}`);
  const moved = createLiveAffiliationBinding(access(root)).startProcess(toAffiliationEditProposal(built.proposal, t));
  if (moved.status !== PROCESS_STATUS.Committed) throw new Error(`所属変更が確定しなかった: ${JSON.stringify(moved)}`);
  return moved.state;
}

/** 画面で描いた多角形を、`year` 年に `parent` の下へ足す（追加の束ね。板が出たら失敗）。その年の頂点の所に置いた角は吸着する。 */
function addSnapped(root: DomainRoot, id: string, corners: readonly (readonly [number, number])[], year: number, parent: string): DomainRoot {
  const existing = [...verticesAt(root, Y(year)).byId.values()];
  return addPoly(root, id, corners, year, parent, (lon, lat) => existing.find((v) => v.coordinate.lon === lon && v.coordinate.lat === lat));
}

/** 画面で描いた多角形を、`year` 年に `parent` の下へ足す（追加の束ね。板が出たら失敗）。 */
function addPoly(root: DomainRoot, id: string, corners: readonly (readonly [number, number])[], year: number, parent: string,
  snap: (lon: number, lat: number) => Vertex | undefined = () => undefined): DomainRoot {
  const vertices = corners.map(([lon, lat], i) => snap(lon, lat) ?? createVertex(asVertexId(`${id}-v${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, year, year),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id))]),
    { parentId: fid(parent) },
  );
  const result = createLiveAddBinding(access(root)).startProcess(
    createEditProposal(feature.id, Y(year), { feature, vertices, sharedCandidateIds: new Map<never, never>() }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`追加が確定しなかった: ${result.status}`);
  return result.state;
}

function square(west: number, south: number, size: number): [number, number][] {
  return [
    [west, south],
    [west + size, south],
    [west + size, south + size],
    [west, south + size],
  ];
}

/** 存続期間の編集を画面と同じ道で確定する。押す前の空打ちは確定と同じ記録を返す。 */
function commitInterval(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const started = createLiveIntervalBinding(access(root)).start(intent);
  if (!started.ok) throw new Error(`組み立てが断った: ${JSON.stringify(started.reason)}`);
  if (started.result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${started.result.status}`);
  const preview = previewAnchorIntervalForRoot(root, intent);
  expect(preview.ok && projectsEqual(preview.finalState, started.result.state)).toBe(true);
  return started.result.state;
}

function startAt(root: DomainRoot, id: string, year: number, to: number): DomainRoot {
  return commitInterval(root, buildChangeStartIntent(fid(id), anchorIdOf(root, id, year), Y(to)));
}

function anchorIdOf(root: DomainRoot, id: string | FeatureId, year: number): AnchorId {
  const entry = root.histories.find((h) => h.featureId === fid(String(id)))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${String(id)} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

/** 地物 `id` の歴史の錨の始まりの年（古い順）。 */
function anchorYears(root: DomainRoot, id: string | FeatureId): number[] {
  return (root.histories.find((h) => h.featureId === fid(String(id)))?.series.entries ?? []).map((e) => e.start.year);
}

function reopened(root: DomainRoot): DomainRoot {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

/** 読み込みの検査・年をまたぐ検査・保存の前の確認・開き直した後の検査が言うこと（全部空のはず）。 */
function complaints(root: DomainRoot): unknown[] {
  const again = reopened(root);
  return [
    ...checkConsistency(root, calendar).inconsistencies.map((i) => ['load', i.detail ?? i.kind, i.featureIds.map(String), i.atTime?.year]),
    ...checkHierarchyOverTime(root.histories, calendar).map((i) => ['over-time', i.detail ?? i.kind, i.featureIds.map(String)]),
    ...checkBeforeSave(root, calendar).map((p) => ['pre-save', p.kind, String(p.featureId), p.atTime?.year]),
    ...checkConsistency(again, calendar).inconsistencies.map((i) => ['reopen', i.detail ?? i.kind, i.featureIds.map(String)]),
  ];
}

/** `year` 年の画面（存在する地物の断面）での `id` の種類・下位領域・直轄領。 */
function lookAt(root: DomainRoot, id: string, year: number): { kind: string | undefined; directDomains: string[]; children: string[] } {
  const features = featuresAt(root, Y(year));
  const self = features.find((f) => f.id === fid(id));
  return {
    kind: self?.kind,
    directDomains: features.filter((f) => f.parentId === fid(id) && isDirectDomainLeaf(f)).map((f) => String(f.id)),
    children: features
      .filter((f) => f.parentId === fid(id) && !isDirectDomainLeaf(f))
      .map((f) => String(f.id))
      .sort(),
  };
}

/** すぐ前と同じ中身の歴史の錨を全部まとめた記録（年ごとの中身だけを比べる）。 */
function withoutRepeats(root: DomainRoot): DomainRoot {
  return {
    ...root,
    histories: root.histories.map((h) => ({ featureId: h.featureId, series: absorbRepeatedAnchors(h.series, h.featureId, calendar, undefined) })),
  };
}

/** 記録の中身（画面に出ない歴史の錨の id と輪の id を除く）: 地物ごとの、歴史の錨の年・終わり・地物・頂点の座標。 */
function contentOf(root: DomainRoot): unknown[] {
  return root.histories.map((h) => [
    String(h.featureId),
    ...h.series.entries.map((e) => ({
      years: [e.start.year, e.end?.year],
      features: e.anchor.snapshot.features.map((f) =>
        f.kind === FEATURE_KIND.Leaf
          ? { ...f, shape: f.shape.rings.map((r) => [r.kind, r.vertexIds, f.shape.rings.findIndex((o) => o.id === r.parentRingId)]) }
          : f,
      ),
      vertices: [...e.anchor.snapshot.vertices.byId.values()].map((v) => [String(v.id), v.coordinate]).sort(([a], [b]) => (a! < b! ? -1 : 1)),
    })),
  ]);
}

/** `year` 年の画面の、末端地物 `id` の面積（度²）。 */
function areaAt(root: DomainRoot, id: string | FeatureId, year: number): number {
  const f = featuresAt(root, Y(year)).find((x) => x.id === fid(String(id)));
  if (f?.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(year)} 年の ${String(id)} が 1 枚の面でない`);
  const land = resolveLeafShape(f.shape, verticesAt(root, Y(year)));
  if (land === undefined) throw new Error('形が解けない');
  return netLonLatArea(land);
}

function directDomainOf(root: DomainRoot, parent: string, year: number): FeatureId {
  const found = featuresAt(root, Y(year)).find((f) => f.parentId === fid(parent) && isDirectDomainLeaf(f));
  if (found === undefined) throw new Error(`${String(year)} 年に ${parent} の直轄領が居ない`);
  return found.id;
}

/** `year` 年に、地物 `id` の頂点 `vertexId` を `to` へ動かす（形を変える編集の束ね）。 */
function moveVertex(root: DomainRoot, id: FeatureId, vertexId: string, to: { lon: number; lat: number }, year: number): DomainRoot {
  const at = Y(year);
  const target = featuresAt(root, at).find((f) => f.id === id);
  if (target === undefined) throw new Error(`${String(year)} 年に ${String(id)} が居ない`);
  const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.Edit).startProcess(
    createEditProposal(id, at, { feature: target, vertices: [createVertex(asVertexId(vertexId), to)] }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`形の編集が確定しなかった: ${result.status}`);
  return result.state;
}

describe('問 2 の段 Q2-12b: 州が居なくなった前の側の年の土地を、国へ返す', () => {
  it('往復（Q2-12a の例）: 州の開始年を前へ動かしてから元へ戻すと、国・州・直轄領の記録の中身が全部の年で元と同じ', () => {
    const drawn = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    const forward = startAt(drawn, 'C', 1200, 1100);
    expect(lookAt(forward, 'P', 1150).kind).toBe(FEATURE_KIND.Aggregate);
    const back = startAt(forward, 'C', 1100, 1200);
    // 1 手目が国に作った 1100 年の歴史の錨は、1000 年と同じ 1 枚の面に戻るので消える。
    expect(anchorYears(back, 'P')).toEqual([1000, 1200]);
    expect(contentOf(back)).toEqual(contentOf(drawn));
    expect(complaints(back)).toEqual([]);
  });

  it('描いた州の開始年を後ろへ動かすと、その間の国は描いたときの 1 枚の面', () => {
    const drawn = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    const dd = directDomainOf(drawn, 'P', 1200);
    const after = startAt(drawn, 'C', 1200, 1300);
    expect(lookAt(after, 'P', 1250).kind).toBe(FEATURE_KIND.Leaf);
    expect(areaAt(after, 'P', 1250)).toBe(1600);
    expect(String(leafAtPoint(after, Y(1250), { lon: 15, lat: 15 }))).toBe('P');
    // 国は 1000 年の 1 枚の面のまま 1300 年まで続き、直轄領は 1300 年から（最初から 1300 年に描いたのと同じ形）。編集の前から
    // ある 1200 年の歴史の錨は、1000 年と同じ中身になったので消える（所有者の答え 2026-12-13。仮決定 64）。
    expect(anchorYears(after, 'P')).toEqual([1000, 1300]);
    expect(anchorYears(after, dd)).toEqual([1300]);
    expect(lookAt(after, 'P', 1350)).toEqual({ kind: FEATURE_KIND.Aggregate, directDomains: [String(dd)], children: ['C'] });
    expect(complaints(after)).toEqual([]);
  });

  it('国の縁に接する州で、西の隣と辺を共有していても、国は描いたときの 1 枚の面に戻り、隣との共有頂点を保つ', () => {
    const drawn = addPoly(country(true), 'C', square(0, 10, 10), 1200, 'P');
    const after = startAt(drawn, 'C', 1200, 1300);
    // C を描いた 1200 年に、C の角が隣 Q にも入っている（B198）。開始年を後ろへ動かしても Q の角は残り、国はそれを共有する。
    expect(anchorYears(withoutRepeats(after), 'P')).toEqual([1000, 1200, 1300]);
    expect(areaAt(after, 'P', 1250)).toBe(1600);
    const p = featuresAt(after, Y(1250)).find((f) => f.id === fid('P'));
    const ids = p?.kind === FEATURE_KIND.Leaf ? p.shape.rings.flatMap((r) => r.vertexIds.map(String)) : [];
    expect(ids).toEqual(expect.arrayContaining(['v-Q-1', 'v-Q-2']));
    expect(anchorYears(after, 'Q')).toEqual([1000, 1200]);
    expect(complaints(after)).toEqual([]);
  });

  it('ほかの州が残る年は、国は集約地物のまま直轄領が広がる', () => {
    let root = addPoly(country(), 'C', square(5, 5, 10), 1200, 'P');
    root = addPoly(root, 'D', square(25, 25, 10), 1200, 'P');
    const dd = directDomainOf(root, 'P', 1200);
    const after = startAt(root, 'C', 1200, 1300);
    expect(lookAt(after, 'P', 1250)).toEqual({ kind: FEATURE_KIND.Aggregate, directDomains: [String(dd)], children: ['D'] });
    expect(areaAt(after, dd, 1250)).toBe(1500);
    expect(String(leafAtPoint(after, Y(1250), { lon: 10, lat: 10 }))).toBe(String(dd));
    expect(areaAt(after, dd, 1350)).toBe(1400);
    expect(complaints(after)).toEqual([]);
  });

  it.each(['start', 'end'] as const)('B380: 元の 1 枚の面を持たない国では、州の土地を足さずに編集できる（%s）', (op) => {
    const rest = leafTile('D', 0, 0, 10, 10, 'P');
    if (rest.feature.kind !== FEATURE_KIND.Leaf) throw new Error('直轄領の面がない');
    const d = createLeafFeature(rest.feature.id, rest.feature.attributes, rest.feature.color, rest.feature.shape, {
      parentId: fid('P'), directDomain: true,
    });
    const c = leafTile('C', 10, 0, 10, 10, 'P', [rest]);
    const k = leafTile('K', 30, 0, 10, 10, 'P');
    // 読み込める記録: P は初めから集約地物。C が居なくなる年にも、別の州 K と直轄領 D が残る。
    const before = reopened(shell([
      hist('P', 1200, [aggregate('P')], []),
      hist('D', 1200, [d], rest.vertices),
      hist('C', 1200, [c.feature], c.vertices),
      hist('K', 1200, [k.feature], k.vertices),
    ]));
    expect(complaints(before)).toEqual([]);
    const anchorId = anchorIdOf(before, 'C', 1200);
    const intent: AnchorIntervalEditIntent = op === 'start'
      ? buildChangeStartIntent(fid('C'), anchorId, Y(1300))
      : { op: ANCHOR_INTERVAL_OP.EndHere, featureId: fid('C'), anchorId, at: Y(1300) };
    const begun = createLiveIntervalBinding(access(before)).start(intent);
    if (!begun.ok || begun.result.status !== PROCESS_STATUS.Committed) throw new Error('確定しなかった');
    const { command, state } = begun.result;
    const preview = previewAnchorIntervalForRoot(before, intent);
    expect(preview.ok && projectsEqual(preview.finalState, state)).toBe(true);
    const undone = command.undo(state).state;
    expect(undone).toBe(before);
    expect(command.redo(undone).state).toBe(state);

    const after = reopened(state);
    const gapAt = op === 'start' ? 1250 : 1350;
    const liveAt = op === 'start' ? 1350 : 1250;
    expect(complaints(after)).toEqual([]);
    expect(lookAt(after, 'P', gapAt)).toEqual({ kind: FEATURE_KIND.Aggregate, directDomains: ['D'], children: ['K'] });
    expect(leafAtPoint(after, Y(gapAt), { lon: 15, lat: 5 })).toBeNull();
    expect(leafAtPoint(after, Y(liveAt), { lon: 15, lat: 5 })).toBe(fid('C'));
    expect(after.histories.find((h) => h.featureId === fid('D'))).toEqual(before.histories.find((h) => h.featureId === fid('D')));
  });

  it('終わりを早める向き（後ろの側）では、今までどおり国の中に州の形の穴が残る', () => {
    const drawn = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    const dd = directDomainOf(drawn, 'P', 1200);
    const intent: AnchorIntervalEditIntent = {
      featureId: fid('C'),
      anchorId: anchorIdOf(drawn, 'C', 1200),
      op: ANCHOR_INTERVAL_OP.SetEnd,
      newEnd: Y(1300),
    };
    const after = commitInterval(drawn, intent);
    expect(lookAt(after, 'P', 1350)).toEqual({ kind: FEATURE_KIND.Aggregate, directDomains: [String(dd)], children: [] });
    expect(leafAtPoint(after, Y(1350), { lon: 15, lat: 15 })).toBeNull();
    expect(areaAt(after, dd, 1350)).toBe(1500);
  });

  it('州が国の外へはみ出していた所（B193）は、州と一緒に無くなり、国へは国の中にあった所だけが返る', () => {
    const drawn = addPoly(country(), 'C', [[30, 10], [50, 10], [50, 20], [30, 20]], 1200, 'P');
    const after = startAt(drawn, 'C', 1200, 1300);
    expect(lookAt(after, 'P', 1250).kind).toBe(FEATURE_KIND.Leaf);
    expect(areaAt(after, 'P', 1250)).toBe(1600);
    expect(leafAtPoint(after, Y(1250), { lon: 45, lat: 15 })).toBeNull();
    expect(anchorYears(withoutRepeats(after), 'P')).toEqual([1000, 1300]);
    expect(complaints(after)).toEqual([]);
  });

  it('国の外に描いて国の下に入れた州の開始年を後ろへ動かしても、国の形の外の土地は国に入らない', () => {
    const drawn = addPoly(country(), 'C', square(50, 10, 10), 1200, 'P');
    const after = startAt(drawn, 'C', 1200, 1300);
    expect(lookAt(after, 'P', 1250).kind).toBe(FEATURE_KIND.Leaf);
    expect(areaAt(after, 'P', 1250)).toBe(1600);
    expect(leafAtPoint(after, Y(1250), { lon: 55, lat: 15 })).toBeNull();
    expect(complaints(after)).toEqual([]);
  });

  it('所属変更フローで外から入れた州の往復: 所属変更の年を前へ動かしてから戻すと、記録の中身が全部の年で元と同じ', () => {
    const moved = reparent(tiles(['A', 'B', 'C']), 'A', 'B', 1500);
    const forward = startAt(moved, 'A', 1500, 1000);
    expect(lookAt(forward, 'B', 1200).kind).toBe(FEATURE_KIND.Aggregate);
    const back = startAt(forward, 'A', 1000, 1500);
    expect(contentOf(back)).toEqual(contentOf(moved));
    // 所属変更の年を後ろへ動かしても、国 B の土地に州 A の土地は入らない（A は最上位のまま居る）。
    const later = startAt(moved, 'A', 1500, 1700);
    expect(lookAt(later, 'B', 1600).kind).toBe(FEATURE_KIND.Leaf);
    expect(areaAt(later, 'B', 1600)).toBe(100);
    expect(String(leafAtPoint(later, Y(1600), { lon: 5, lat: 5 }))).toBe('A');
    expect(anchorYears(withoutRepeats(later), 'B')).toEqual([0, 1700]);
    expect(complaints(later)).toEqual([]);
  });

  it('その間に直轄領の形を直していたら、直した年からの形を国の歴史の錨として写す', () => {
    let root = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    const dd = directDomainOf(root, 'P', 1200);
    root = moveVertex(root, dd, 'v-P-2', { lon: 45, lat: 45 }, 1250);
    const after = startAt(root, 'C', 1200, 1300);
    expect(anchorYears(withoutRepeats(after), 'P')).toEqual([1000, 1250, 1300]);
    expect(areaAt(after, 'P', 1220)).toBe(1600);
    expect(areaAt(after, 'P', 1270)).toBe(1600 + 200);
    expect(String(leafAtPoint(after, Y(1270), { lon: 15, lat: 15 }))).toBe('P');
    expect(anchorYears(after, dd)).toEqual([1300]);
    expect(complaints(after)).toEqual([]);
  });

  it('国が区間の始まりに居ず、直轄領が区間の途中で形を変えていても、直轄領の記録の境で割って写す', () => {
    // 記録を手で組む（でたらめな操作の列で出た形を縮めたもの）: 国 P は 1000〜1100 年の 1 枚の面と、1150 年からの集約地物。
    // 州 C の記録は 1100 年から P を指す。直轄領は 1150 年の形と、1250 年に北東の角を動かした形。
    const p = leafTile('P', 0, 0, 40, 40);
    const c = leafTile('C', 10, 10, 10, 10, 'P');
    const holeIds = [...c.vertices].reverse().map((v) => v.id);
    const ddShape = (corner: Vertex) =>
      createShape([
        createTerritoryRing(asRingId('r-dd'), [p.vertices[0]!.id, p.vertices[1]!.id, corner.id, p.vertices[3]!.id]),
        createHoleRing(asRingId('r-dd-h'), holeIds, asRingId('r-dd')),
      ]);
    const ddAt = (corner: Vertex): Feature =>
      createLeafFeature(fid('dd'), createBasicAttributes('P 直轄領', 0, 1), COLOR, ddShape(corner), { parentId: fid('P'), directDomain: true });
    const moved = createVertex(p.vertices[2]!.id, { lon: 45, lat: 45 });
    const root = shell([
      {
        featureId: fid('P'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-P-1000', [p.feature], p.vertices), Y(1000), Y(1100)),
            createAnchorEntry(anchorOf('anc-P-1150', [aggregate('P')], []), Y(1150), null),
          ],
        },
      },
      { featureId: fid('C'), series: { entries: [createAnchorEntry(anchorOf('anc-C-1100', [c.feature], c.vertices), Y(1100), null)] } },
      {
        featureId: fid('dd'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-dd-1150', [ddAt(p.vertices[2]!)], [...p.vertices, ...c.vertices]), Y(1150), null),
            createAnchorEntry(anchorOf('anc-dd-1250', [ddAt(moved)], [p.vertices[0]!, p.vertices[1]!, moved, p.vertices[3]!, ...c.vertices]), Y(1250), null),
          ],
        },
      },
    ]);
    const after = startAt(root, 'C', 1100, 1300);
    expect(lookAt(after, 'P', 1200).kind).toBe(FEATURE_KIND.Leaf);
    expect(areaAt(after, 'P', 1200)).toBe(1600);
    expect(areaAt(after, 'P', 1270)).toBe(1800);
    expect(anchorYears(after, 'dd')).toEqual([1300]);
  });

  it('州が国の角を覆い、その間に直轄領の別の角を辺に沿って動かしていても、国の角は隣と共有する頂点に戻る', () => {
    const drawn = addPoly(country(true), 'C', square(0, 30, 10), 1200, 'P');
    const dd = directDomainOf(drawn, 'P', 1200);
    // 1250 年に直轄領の南東の角を東へ動かす（元の位置は新しい辺の上に乗る）。
    const root = moveVertex(drawn, dd, 'v-P-1', { lon: 45, lat: 0 }, 1250);
    const after = startAt(root, 'C', 1200, 1300);
    expect(anchorYears(withoutRepeats(after), 'P')).toEqual([1000, 1200, 1250, 1300]);
    expect(areaAt(after, 'P', 1270)).toBe(1700);
    const p = featuresAt(after, Y(1270)).find((f) => f.id === fid('P'));
    const ids = p?.kind === FEATURE_KIND.Leaf ? p.shape.rings.flatMap((r) => r.vertexIds.map(String)) : [];
    expect(ids).toEqual(expect.arrayContaining(['v-Q-1', 'v-Q-2', 'v-P-1']));
    expect(new Set(ids).size).toBe(ids.length);
    expect(complaints(after)).toEqual([]);
  });

  it('描いた州の開始年を後ろへ動かしてから戻すと、国も直轄領も、全部の年で描いたときと同じ中身に戻る', () => {
    const drawn = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    const dd = directDomainOf(drawn, 'P', 1200);
    const later = startAt(drawn, 'C', 1200, 1300);
    const back = startAt(later, 'C', 1300, 1200);
    // 1 手目が作った 1300 年の歴史の錨も、1200 年と同じ中身になるので残らない。
    expect(anchorYears(back, 'P')).toEqual([1000, 1200]);
    expect(anchorYears(back, dd)).toEqual([1200]);
    expect(lookAt(back, 'P', 1250)).toEqual({ kind: FEATURE_KIND.Aggregate, directDomains: [String(dd)], children: ['C'] });
    expect(complaints(back)).toEqual([]);
  });

  it('所属変更の年を前へ動かすと（Q2-12a の作り替え）、国と直轄領の中身は最初からその年に移したのと同じで、前からある 1500 年の歴史の錨は消える', () => {
    const moved = reparent(tiles(['A', 'B', 'C']), 'A', 'B', 1500);
    const dd = directDomainOf(moved, 'B', 1500);
    const forward = startAt(moved, 'A', 1500, 1000);
    expect(anchorYears(forward, 'B')).toEqual([0, 1000]);
    expect(anchorYears(forward, dd)).toEqual([1000]);
    expect(complaints(forward)).toEqual([]);
  });

  it('動かす州が郡を持ち、その間に郡の形が変わっていても、空いた土地（州の直轄領）を年ごとに国へ返し、郡とは重ならない', () => {
    let root = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    root = addPoly(root, 'k', square(12, 12, 4), 1200, 'C');
    // 1250 年に郡 k の北東の角を州 C の中で外へ動かす（州の直轄領も一緒に縮む）。
    root = moveVertex(root, fid('k'), 'k-v2', { lon: 18, lat: 18 }, 1250);
    const after = startAt(root, 'C', 1200, 1300);
    // その間、郡 k は最上位として残り（仮決定 19）、国 P は k の所を除いた 1 枚の面。
    expect(lookAt(after, 'P', 1220).kind).toBe(FEATURE_KIND.Leaf);
    expect(areaAt(after, 'P', 1220)).toBe(1600 - 16);
    expect(areaAt(after, 'P', 1270)).toBe(1600 - 24);
    expect(String(leafAtPoint(after, Y(1270), { lon: 17, lat: 17 }))).toBe('k');
    expect(String(leafAtPoint(after, Y(1270), { lon: 19, lat: 11 }))).toBe('P');
    expect(complaints(after)).toEqual([]);
  });

  it('同じ中身の歴史の錨が続く国で、その 1 本目の削除は、記録が変わらないので「消しても変わらない」で断る', () => {
    const moved = reparent(tiles(['A', 'B', 'C']), 'A', 'B', 1500);
    // B の 1500 年の集約地物の歴史の錨を 1700 年で割った、同じ中身の 2 本を持つ記録（前の操作が残した形）。
    const root: DomainRoot = {
      ...moved,
      histories: moved.histories.map((h) => (h.featureId === fid('B') ? { featureId: h.featureId, series: splitSeriesAt(h.series, h.featureId, Y(1700), calendar) } : h)),
    };
    expect(anchorYears(root, 'B')).toEqual([0, 1500, 1700]);
    const started = createLiveIntervalBinding(access(root)).start(buildDeleteAnchorIntent(fid('B'), anchorIdOf(root, 'B', 1500)));
    expect(started.ok ? 'committed' : started.reason.code).toBe('deleteChangesNothing');
  });

  it('ほかの州が残る国で、州の開始年を後ろへ動かしてから戻すと、重なりを聞かずに記録の中身が全部の年で元に戻る（直轄領から州の所を引く）', () => {
    let drawn = addPoly(country(), 'C', square(5, 5, 10), 1200, 'P');
    drawn = addPoly(drawn, 'D', square(25, 25, 10), 1200, 'P');
    const later = startAt(drawn, 'C', 1200, 1300);
    const back = startAt(later, 'C', 1300, 1200);
    expect(projectsEqual(withoutRepeats(back), drawn)).toBe(true);
  });

  it('州の開始年を、国が集約地物の年へ前へ動かすと、その年の直轄領から州の所を引く（面の中に描いたときと同じ。重なりを聞かない）', () => {
    let root = addPoly(country(), 'D', square(25, 25, 10), 1100, 'P');
    root = addPoly(root, 'C', square(5, 5, 10), 1200, 'P');
    const dd = directDomainOf(root, 'P', 1150);
    const after = startAt(root, 'C', 1200, 1150);
    expect(lookAt(after, 'P', 1170)).toEqual({ kind: FEATURE_KIND.Aggregate, directDomains: [String(dd)], children: ['C', 'D'] });
    expect(areaAt(after, dd, 1170)).toBe(1400);
    expect(areaAt(after, dd, 1120)).toBe(1500);
    expect(String(leafAtPoint(after, Y(1170), { lon: 10, lat: 10 }))).toBe('C');
    // 最初から 1150 年に C を描いたのと同じ中身（直轄領は 1100 年と 1150 年。前からある 1200 年の歴史の錨は消える）。
    expect(anchorYears(after, dd)).toEqual([1100, 1150]);
    expect(complaints(after)).toEqual([]);
  });

  it('居なくなった州の土地のうち、その年に残るほかの州が占める所（州どうしが重なっていた記録）は国へ返さない', () => {
    // 記録を手で組む: 1000 年に面 P、1200 年から P は州 X・Y と直轄領を束ねる。X と Y は [15,20]² で重なっている。
    const p = leafTile('P', 0, 0, 40, 40);
    const x = leafTile('X', 10, 10, 10, 10, 'P');
    const yt = leafTile('Y', 15, 15, 10, 10, 'P');
    const h1 = createVertex(asVertexId('h1'), { lon: 20, lat: 15 });
    const h2 = createVertex(asVertexId('h2'), { lon: 15, lat: 20 });
    const [x0, x1, , x3] = x.vertices;
    const [, y1, y2, y3] = yt.vertices;
    const hole = [x0!, x3!, h2, y3!, y2!, y1!, h1, x1!];
    const dd = createLeafFeature(
      fid('dd'),
      createBasicAttributes('P 直轄領', 0, 1),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('r-dd'), p.vertices.map((v) => v.id)),
        createHoleRing(asRingId('r-dd-h'), hole.map((v) => v.id), asRingId('r-dd')),
      ]),
      { parentId: fid('P'), directDomain: true },
    );
    const root = shell([
      {
        featureId: fid('P'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-P-1000', [p.feature], p.vertices), Y(1000), null),
            createAnchorEntry(anchorOf('anc-P-1200', [aggregate('P')], []), Y(1200), null),
          ],
        },
      },
      hist('X', 1200, [x.feature], x.vertices),
      hist('Y', 1200, [yt.feature], yt.vertices),
      { featureId: fid('dd'), series: { entries: [createAnchorEntry(anchorOf('anc-dd-1200', [dd], [...p.vertices, ...hole]), Y(1200), null)] } },
    ]);
    const after = startAt(root, 'X', 1200, 1300);
    expect(areaAt(after, 'dd', 1250)).toBe(1500);
    expect(String(leafAtPoint(after, Y(1250), { lon: 17, lat: 17 }))).toBe('Y');
    expect(String(leafAtPoint(after, Y(1250), { lon: 12, lat: 12 }))).toBe('dd');
    // 重なっていた州の内角も、返った土地の境ではその州の頂点を使う。
    expect(vertexIdsAt(after, 'dd', 1250)).toContain('v-Y-0');
  });
});

/** 境を共有頂点で持っていない面の組（座標が同じで id が違う頂点・T 字）。 */
function seams(root: DomainRoot): unknown[] {
  return detectUnsharedSeamInconsistencies(root.histories, calendar).map((i) => [i.detail, i.featureIds.map(String), i.atTime?.year]);
}

/** `year` 年の、末端地物 `id` が引く頂点の id。 */
function vertexIdsAt(root: DomainRoot, id: string | FeatureId, year: number): string[] {
  const f = featuresAt(root, Y(year)).find((x) => x.id === fid(String(id)));
  return f?.kind === FEATURE_KIND.Leaf ? f.shape.rings.flatMap((r) => r.vertexIds.map(String)) : [];
}

/** `year` 年から、地物 `id` の辺 `from`–`to` の `at` に頂点 `vertexId` を足す（隣の同じ辺にも入る）。 */
function addVertexOnEdge(
  root: DomainRoot,
  id: FeatureId,
  [from, to]: readonly [string, string],
  at: { lon: number; lat: number },
  year: number,
  vertexId: string,
): DomainRoot {
  const target = featuresAt(root, Y(year)).find((f) => f.id === id);
  if (target?.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(year)} 年の ${String(id)} が 1 枚の面でない`);
  const ring = target.shape.rings[0]!;
  const ends = new Set([from, to]);
  const i = ring.vertexIds.findIndex((v, k) => ends.has(String(v)) && ends.has(String(ring.vertexIds[(k + 1) % ring.vertexIds.length])));
  if (i < 0) throw new Error('足す辺が無い');
  const start = ring.vertexIds[i]!;
  const end = ring.vertexIds[(i + 1) % ring.vertexIds.length]!;
  const added = createVertex(asVertexId(vertexId), at);
  const ids = [...ring.vertexIds.slice(0, i + 1), added.id, ...ring.vertexIds.slice(i + 1)];
  const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.VertexAdd).startProcess(
    createEditProposal(id, Y(year), {
      feature: withLeafShape(target, createShape([createTerritoryRing(ring.id, ids), ...target.shape.rings.slice(1)])),
      vertices: [added],
      edgeInsert: { startVertexId: start, endVertexId: end, vertexId: added.id },
    }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`頂点の追加が確定しなかった: ${result.status}`);
  return result.state;
}

/** 経度を 180 度だけ東へずらす（-180 以上 180 未満へ折り返す）。 */
function acrossDateLine(corners: readonly (readonly [number, number])[]): [number, number][] {
  return corners.map(([lon, lat]) => [lon >= 0 ? lon - 180 : lon + 180, lat]);
}

describe('国を 1 枚の面に戻す年の形を、その年の隣の頂点に合わせる（審査の止める指摘）', () => {
  it('州の居た年に隣との境へ足した頂点は、州の開始年を後ろへ動かしても往復しても、国の側にも残る', () => {
    const drawn = addPoly(country(true), 'C', square(10, 10, 10), 1200, 'P');
    const root = addVertexOnEdge(drawn, directDomainOf(drawn, 'P', 1300), ['v-Q-1', 'v-Q-2'], { lon: 0, lat: 20 }, 1300, 'border');
    expect(vertexIdsAt(root, 'Q', 1350)).toContain('border');
    const later = startAt(root, 'C', 1200, 1400);
    expect(lookAt(later, 'P', 1350).kind).toBe(FEATURE_KIND.Leaf);
    expect(vertexIdsAt(later, 'Q', 1350)).toContain('border');
    expect(vertexIdsAt(later, 'P', 1350)).toContain('border');
    expect(vertexIdsAt(later, 'P', 1250)).not.toContain('border');
    expect(areaAt(later, 'P', 1350)).toBe(1600);
    expect(seams(later)).toEqual([]);
    expect(complaints(later)).toEqual([]);
    const back = startAt(later, 'C', 1400, 1200);
    expect(vertexIdsAt(back, directDomainOf(back, 'P', 1350), 1350)).toContain('border');
    expect(seams(back)).toEqual([]);
  });

  it.each([0.37, 0.5, 0.123, 0.81])('斜めの境の、目盛りに丸めた位置（辺の %d の所）に足した頂点でも、国と隣の重なりを聞かずに残る', (t) => {
    const slanted = moveVertex(country(true), fid('Q'), 'v-Q-2', storedCoordinate({ lon: 3.3, lat: 39.1 }), 1000);
    const drawn = addPoly(slanted, 'C', square(15, 10, 10), 1200, 'P');
    const at = storedCoordinate({ lon: 3.3 * t, lat: 39.1 * t });
    const root = addVertexOnEdge(drawn, directDomainOf(drawn, 'P', 1300), ['v-Q-1', 'v-Q-2'], at, 1300, 'border');
    const later = startAt(root, 'C', 1200, 1400);
    expect(vertexIdsAt(later, 'P', 1350)).toContain('border');
    expect(seams(later)).toEqual([]);
    expect(complaints(later)).toEqual([]);
  });

  it('居なくなる州と隣の境に足した頂点も、国の側に残る', () => {
    const shared = leafTile('Q', -40, 0, 40, 40).vertices;
    const west = createVertex(shared[1]!.id, shared[1]!.coordinate);
    const north = createVertex(shared[2]!.id, shared[2]!.coordinate);
    const base = country(true);
    const corners = [west, createVertex(asVertexId('C-a'), { lon: 20, lat: 0 }), createVertex(asVertexId('C-b'), { lon: 20, lat: 40 }), north];
    const feature = createLeafFeature(
      fid('C'),
      createBasicAttributes('C', 1200, 1200),
      COLOR,
      createShape([createTerritoryRing(asRingId('C-r'), corners.map((v) => v.id))]),
      { parentId: fid('P') },
    );
    const added = createLiveAddBinding(access(base)).startProcess(
      createEditProposal(feature.id, Y(1200), {
        feature,
        vertices: corners,
        sharedCandidateIds: new Map([
          [west.id, fid('Q')],
          [north.id, fid('Q')],
        ]),
      }),
    );
    if (added.status !== PROCESS_STATUS.Committed) throw new Error(added.status);
    const root = addVertexOnEdge(added.state, fid('C'), ['v-Q-1', 'v-Q-2'], { lon: 0, lat: 20 }, 1300, 'border');
    expect(vertexIdsAt(root, 'Q', 1350)).toContain('border');
    // 頂点を足した年に州の歴史の錨ができるので、1200 年の錨を消してから、1300 年の錨の開始年を動かす。
    const from1300 = commitInterval(root, buildDeleteAnchorIntent(fid('C'), anchorIdOf(root, 'C', 1200)));
    const later = startAt(from1300, 'C', 1300, 1400);
    expect(vertexIdsAt(later, 'P', 1350)).toContain('border');
    expect(vertexIdsAt(later, 'P', 1350)).not.toContain('C-a');
    expect(seams(later)).toEqual([]);
  });

  it.each([
    ['角と同じ位置', square(0, 0, 10), 1400],
    ['南へはみ出す', [[0, -5], [10, -5], [10, 10], [0, 10]], 1290],
    ['斜めに角を覆う', [[0, 5], [0, -5], [12, -5], [12, 12]], 1290],
  ] as const)('州が国の角を覆い（%s）、その間に隣の角だけが動いていても、編集を断らない', (_name, corners, to) => {
    // はみ出す州は隣の角を境の途中で共有するので（原則 9）、1300 年に角が動くと州にも歴史の錨ができる。開始年は、ほかの
    // 歴史の錨をまたげない（所有者の決定 2026-12-24）。
    const placed = addPoly(country(true), 'C', corners, 1200, 'P');
    // 角とちょうど同じ位置に描いた州は隣の角を共有するので、共有を解除した形にして、州に歴史の錨ができないようにする。
    const drawn = to > 1300 ? withOwnVertex(placed, 'C', 'v-Q-1', 'C-v0') : placed;
    const root = moveVertex(drawn, fid('Q'), 'v-Q-1', { lon: -2, lat: 1 }, 1300);
    if (to < 1300) expect(() => startAt(root, 'C', 1200, 1400)).toThrow('startCrossesAnchor');
    const later = startAt(root, 'C', 1200, to);
    expect(vertexIdsAt(later, 'P', 1250)).toContain('v-Q-1');
    expect(areaAt(later, 'P', 1250)).toBe(1600);
    if (to > 1300) expect(vertexIdsAt(later, 'P', 1350)).not.toContain('v-Q-1');
    expect(complaints(later)).toEqual([]);
  });

  it('ほかの州が残る国でも、隣の角だけが動いた年の手前までの編集を断らない', () => {
    let root = addPoly(country(true), 'C', [[0, -5], [10, -5], [10, 10], [0, 10]], 1200, 'P');
    root = addPoly(root, 'D', square(25, 25, 5), 1200, 'P');
    root = moveVertex(root, fid('Q'), 'v-Q-1', { lon: -2, lat: 1 }, 1300);
    const dd = directDomainOf(root, 'P', 1200);
    expect(() => startAt(root, 'C', 1200, 1400)).toThrow('startCrossesAnchor');
    const later = startAt(root, 'C', 1200, 1290);
    expect(areaAt(later, dd, 1250)).toBe(1575);
    expect(complaints(later)).toEqual([]);
  });

  it('別の州が終わって空いた小さな土地は、丸め誤差と読まずに空いたまま残す', () => {
    const withC = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    const withD = addPoly(withC, 'D', square(25, 25, 0.002), 1200, 'P');
    const root = commitInterval(withD, { featureId: fid('D'), anchorId: anchorIdOf(withD, 'D', 1200), op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: Y(1230) });
    const inside = { lon: 25.001, lat: 25.001 };
    expect(leafAtPoint(root, Y(1250), inside)).toBeNull();
    const later = startAt(root, 'C', 1200, 1300);
    expect(leafAtPoint(later, Y(1250), inside)).toBeNull();
    expect(String(leafAtPoint(later, Y(1250), { lon: 15, lat: 15 }))).toBe('P');
    expect(complaints(later)).toEqual([]);
  });

  it('小さな州の開始年を国が集約地物の年へ前へ動かしても、その所を直轄領から引く', () => {
    let root = addPoly(country(), 'D', square(25, 25, 10), 1100, 'P');
    root = addPoly(root, 'C', square(5, 5, 0.002), 1200, 'P');
    const after = startAt(root, 'C', 1200, 1150);
    expect(String(leafAtPoint(after, Y(1170), { lon: 5.001, lat: 5.001 }))).toBe('C');
    expect(vertexIdsAt(after, directDomainOf(after, 'P', 1170), 1170)).toEqual(expect.arrayContaining(['C-v0', 'C-v2']));
    expect(complaints(after)).toEqual([]);
  });

  it('州の開始年を前へ動かした年の直轄領に、後の年に足した境の頂点を持ち込まず、その年の境の頂点を落とさない', () => {
    let root = addPoly(country(true), 'D', square(25, 25, 10), 1100, 'P');
    root = addPoly(root, 'C', square(5, 5, 10), 1300, 'P');
    root = addVertexOnEdge(root, directDomainOf(root, 'P', 1300), ['v-Q-1', 'v-Q-2'], { lon: 0, lat: 20 }, 1300, 'border');
    const after = startAt(root, 'C', 1300, 1200);
    const dd = directDomainOf(after, 'P', 1200);
    expect(vertexIdsAt(after, dd, 1250)).not.toContain('border');
    expect(vertexIdsAt(after, dd, 1350)).toContain('border');
    expect(areaAt(after, dd, 1250)).toBe(1400);
    expect(seams(after)).toEqual([]);
  });

  it('居なくなる州の辺の途中に、残る州だけが引く頂点が乗っていたら（共有していない記録）、広がった直轄領がその頂点を引く', () => {
    let root = addPoly(country(), 'D', [[15, 7], [25, 7], [25, 12], [15, 12], [15, 9]], 1100, 'P');
    root = addPoly(root, 'C', square(5, 5, 10), 1200, 'P');
    const middle = asVertexId('D-v4');
    root = {
      ...root,
      histories: root.histories.map((h) =>
        h.featureId !== fid('C')
          ? h
          : {
              featureId: h.featureId,
              series: {
                entries: h.series.entries.map((e) => ({
                  ...e,
                  anchor: createAnchor(
                    e.anchor.id,
                    createAnchorSnapshot(
                      e.anchor.snapshot.features.map((f) =>
                        f.kind === FEATURE_KIND.Leaf
                          ? withLeafShape(f, createShape(f.shape.rings.map((r) => ({ ...r, vertexIds: r.vertexIds.filter((v) => v !== middle) }))))
                          : f,
                      ),
                      e.anchor.snapshot.vertices,
                    ),
                  ),
                })),
              },
            },
      ),
    };
    const later = startAt(root, 'C', 1200, 1300);
    expect(vertexIdsAt(later, directDomainOf(later, 'P', 1250), 1250)).toContain('D-v4');
    expect(complaints(later)).toEqual([]);
  });

  it('経度 180 度をまたぐ、へこみのある州の土地も全部返す', () => {
    const p = shell([]);
    const vertices = acrossDateLine([[-20, 0], [20, 0], [20, 40], [-20, 40]]).map(([lon, lat], i) => createVertex(asVertexId(`P-v${String(i)}`), { lon, lat }));
    const feature = createLeafFeature(
      fid('P'),
      createBasicAttributes('P', 1000, 1000),
      COLOR,
      createShape([createTerritoryRing(asRingId('P-r'), vertices.map((v) => v.id))]),
    );
    const world: DomainRoot = { ...p, histories: [hist('P', 1000, [feature], vertices)] };
    let root = addPoly(world, 'C', acrossDateLine([[-6, 5], [5, 6], [3, 10], [-5, 11], [0, 8]]), 1200, 'P');
    root = addPoly(root, 'D', acrossDateLine([[-16, 24], [-5, 24], [-5, 34], [-16, 34]]), 1200, 'P');
    const later = startAt(root, 'C', 1200, 1300);
    const dd = featuresAt(later, Y(1250)).find((f) => f.id === directDomainOf(later, 'P', 1250));
    if (dd?.kind !== FEATURE_KIND.Leaf) throw new Error('直轄領が 1 枚の面でない');
    const land = resolveLeafShape(dd.shape, verticesAt(later, Y(1250)));
    expect(netLonLatArea(alignMultiPolygon(land ?? []))).toBeCloseTo(1600 - 110, 6);
    expect(complaints(later)).toEqual([]);
  });
});

describe('すぐ前と中身が同じになった歴史の錨を消す（所有者の答え 2026-12-13。仮決定 64）', () => {
  /** ［この年に歴史の錨を作成］（中身を変えない素性の保存）。 */
  function createAnchorHere(root: DomainRoot, id: string, year: number): DomainRoot {
    const feature = featuresAt(root, Y(year)).find((f) => f.id === fid(id));
    if (feature === undefined) throw new Error(`${String(year)} 年に ${id} が居ない`);
    const made = createLiveEditBinding(access(root), UI_COMMAND_LABEL.CreateAnchor).startProcess(
      createEditProposal(feature.id, Y(year), { feature, vertices: [] }),
    );
    if (made.status !== PROCESS_STATUS.Committed) throw new Error(`錨を作れなかった: ${made.status}`);
    return made.state;
  }

  /** 地物 `id` の歴史の錨（id・始まりの年・明示した終わりの年）。 */
  function anchorsOf(root: DomainRoot, id: string | FeatureId): unknown[] {
    return (root.histories.find((h) => h.featureId === fid(String(id)))?.series.entries ?? []).map((e) => [String(e.anchor.id), e.start.year, e.end?.year]);
  }

  function withTwoProvinces(): DomainRoot {
    const withD = addPoly(country(), 'D', square(25, 25, 10), 1100, 'P');
    return addPoly(withD, 'C', square(5, 5, 10), 1200, 'P');
  }

  it('州が国の全域を覆い直轄領が無いとき、開始年を後ろへ動かしても国は消えず 1 枚の面に戻る（B380）', () => {
    const drawn = addPoly(country(), 'C', square(0, 0, 40), 1200, 'P');
    expect(lookAt(drawn, 'P', 1250).directDomains).toEqual([]);
    const after = startAt(drawn, 'C', 1200, 1300);
    // 1250 年は、最初から州を 1300 年に描いたのと同じく、国が 1 枚の面で居る。
    expect(lookAt(after, 'P', 1250).kind).toBe(FEATURE_KIND.Leaf);
    expect(areaAt(after, 'P', 1250)).toBe(1600);
    expect(leafAtPoint(after, Y(1250), { lon: 20, lat: 20 })).toBe('P');
    expect(complaints(after)).toEqual([]);
    // 戻すと元の記録（州が全域を覆う集約地物）に戻る。
    const back = startAt(after, 'C', 1300, 1200);
    expect(lookAt(back, 'P', 1250).children).toEqual(['C']);
    expect(complaints(back)).toEqual([]);
  });

  it('利用者が国に作った歴史の錨も、州の開始年を後ろへ動かして中身が同じになれば消える', () => {
    const root = createAnchorHere(addPoly(country(), 'C', square(10, 10, 10), 1200, 'P'), 'P', 1250);
    const after = startAt(root, 'C', 1200, 1300);
    expect(anchorYears(root, 'P')).toEqual([1000, 1200, 1250]);
    expect(anchorYears(after, 'P')).toEqual([1000, 1300]);
    expect(complaints(after)).toEqual([]);
  });

  it('次の錨の始まりと同じ年の明示の終わりは存続期間の端でないので、中身が同じになった錨と一緒に消える', () => {
    const made = createAnchorHere(addPoly(country(), 'C', square(10, 10, 10), 1200, 'P'), 'P', 1250);
    // 画面からは書けない（期間が変わらないので断る。B571）が、ほかの操作とファイルの記録には残りうる。
    const root: DomainRoot = {
      ...made,
      histories: made.histories.map((h) => h.featureId !== fid('P') ? h : {
        ...h,
        series: { entries: h.series.entries.map((e) => e.anchor.id === anchorIdOf(made, 'P', 1200) ? { ...e, end: Y(1250) } : e) },
      }),
    };
    expect(anchorsOf(root, 'P')).toContainEqual([String(anchorIdOf(root, 'P', 1200)), 1200, 1250]);
    const after = startAt(root, 'C', 1200, 1300);
    expect(anchorYears(after, 'P')).toEqual([1000, 1300]);
    expect(complaints(after)).toEqual([]);
  });

  it('利用者が国に作った歴史の錨に州を描いた後も、州の開始年を前へ動かしても後ろへ動かしても、同じ中身の錨は残らない', () => {
    const root = addPoly(createAnchorHere(country(), 'P', 1200), 'C', square(10, 10, 10), 1200, 'P');
    for (const to of [1100, 1300]) {
      const after = startAt(root, 'C', 1200, to);
      expect(anchorYears(after, 'P')).toEqual([1000, to]);
      expect(complaints(after)).toEqual([]);
    }
  });

  it('編集の影響を受けていない年の、前から同じ中身だった歴史の錨は残る', () => {
    // 1050 年は州を描く前、1400 年は動かした州がどちらの記録でも居る年。どちらも中身が変わらない。
    const root = createAnchorHere(createAnchorHere(addPoly(country(), 'C', square(10, 10, 10), 1200, 'P'), 'P', 1050), 'P', 1400);
    const after = startAt(root, 'C', 1200, 1300);
    expect(anchorYears(after, 'P')).toEqual([1000, 1050, 1300, 1400]);
  });

  it('終わりのある国でも、州の開始年を後ろへ動かすと同じ中身の錨は残らず、国の終わりの年は変わらない', () => {
    const whole = country();
    const ended = commitInterval(whole, { featureId: fid('P'), anchorId: anchorIdOf(whole, 'P', 1000), op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: Y(1400) });
    const after = startAt(addPoly(ended, 'C', square(10, 10, 10), 1200, 'P'), 'C', 1200, 1300);
    expect(anchorsOf(after, 'P').map((a) => (a as unknown[]).slice(1))).toEqual([[1000, 1300], [1300, 1400]]);
  });

  it('終わりのある国で州の開始年を後ろへ動かして戻すと、同じ中身の歴史の錨は残らず、国の終わりの年は変わらない（B370 の残り）', () => {
    const whole = country();
    const ended = commitInterval(whole, { featureId: fid('P'), anchorId: anchorIdOf(whole, 'P', 1000), op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: Y(1400) });
    const moved = startAt(addPoly(ended, 'C', square(10, 10, 10), 1200, 'P'), 'C', 1200, 1300);
    const back = startAt(moved, 'C', 1300, 1200);
    expect(anchorsOf(back, 'P').map((a) => (a as unknown[]).slice(1))).toEqual([[1000, 1200], [1200, 1400]]);
    expect(complaints(back)).toEqual([]);
  });

  it('州の終わりを付けても外しても、国に歴史の錨は増えない', () => {
    const root = withTwoProvinces();
    const setEnd = (r: DomainRoot, newEnd: ReturnType<typeof Y> | null): DomainRoot =>
      commitInterval(r, { featureId: fid('C'), anchorId: anchorIdOf(r, 'C', 1200), op: ANCHOR_INTERVAL_OP.SetEnd, newEnd });
    const ended = setEnd(root, Y(1300));
    expect(anchorYears(ended, 'P')).toEqual([1000, 1100]);
    expect(anchorYears(setEnd(ended, null), 'P')).toEqual([1000, 1100]);
  });

  it('編集した地物自身も、間の歴史の錨を削除して隣どうしが同じ中身になれば、後ろの錨は消える。途切れの後の錨は残る', () => {
    const plain = country().histories[0]!;
    const p = leafTile('P', 0, 0, 40, 40);
    const renamed = { ...p.feature, attributes: createBasicAttributes('新 P', 0, 1) };
    const entry = (year: number, feature: Feature, end: number | null = null) =>
      createAnchorEntry(anchorOf(`p-${String(year)}`, [feature], p.vertices), Y(year), end === null ? null : Y(end));
    const withEntries = (...entries: AnchorEntry[]): DomainRoot => shell([{ featureId: plain.featureId, series: { entries } }]);
    const remove = (r: DomainRoot): DomainRoot => commitInterval(r, buildDeleteAnchorIntent(fid('P'), anchorIdOf(r, 'P', 1200)));
    expect(anchorYears(remove(withEntries(entry(1000, p.feature), entry(1200, renamed), entry(1300, p.feature))), 'P')).toEqual([1000]);
    expect(anchorYears(remove(withEntries(entry(1000, p.feature, 1100), entry(1200, renamed), entry(1300, p.feature))), 'P')).toEqual([1000, 1300]);
  });

  describe('前の年に同じ所属変更を重ねたとき（B370）', () => {
    /** 地物 `id` の記録の中身（歴史の錨の id と輪の id を除く）。 */
    const contentOfOne = (root: DomainRoot, id: string | FeatureId): unknown =>
      contentOf({ ...root, histories: root.histories.filter((h) => h.featureId === fid(String(id))) });

    it('移した地物も行き先も直轄領も、最初からその年に移した記録と同じになる', () => {
      const start = tiles(['A', 'B', 'C']);
      const twice = reparent(reparent(start, 'A', 'B', 1500), 'A', 'B', 1000);
      const once = reparent(start, 'A', 'B', 1000);
      const dd = directDomainOf(twice, 'B', 1000);
      expect(anchorYears(twice, 'B')).toEqual([0, 1000]);
      expect(anchorYears(twice, dd)).toEqual([1000]);
      expect(directDomainOf(once, 'B', 1000)).toBe(dd);
      expect(anchorYears(twice, 'A')).toEqual([0, 1000]);
      expect(contentOfOne(twice, 'A')).toEqual(contentOfOne(once, 'A'));
      expect(contentOfOne(twice, 'B')).toEqual(contentOfOne(once, 'B'));
      expect(contentOfOne(twice, dd)).toEqual(contentOfOne(once, dd));
      expect(complaints(twice)).toEqual([]);
    });

    it('国ごと移しても同じで、国とその直轄領・州の歴史の錨は増減しない', () => {
      const start = addPoly(country(true), 'C', square(10, 10, 10), 1100, 'P');
      const own = directDomainOf(start, 'P', 1100);
      const later = reparent(start, 'P', 'Q', 1500);
      const twice = reparent(later, 'P', 'Q', 1300);
      const dd = directDomainOf(twice, 'Q', 1300);
      expect(anchorYears(twice, 'Q')).toEqual([1000, 1300]);
      expect(anchorYears(twice, dd)).toEqual([1300]);
      expect(lookAt(twice, 'Q', 1600)).toEqual({ kind: FEATURE_KIND.Aggregate, directDomains: [String(dd)], children: ['P'] });
      for (const id of ['C', own]) expect(anchorsOf(twice, id)).toEqual(anchorsOf(start, id));
      expect(complaints(twice)).toEqual([]);
    });

    it('移していない地物と、行き先の影響を受けていない年の、前から同じ中身だった歴史の錨は残る', () => {
      const start = createAnchorHere(createAnchorHere(tiles(['A', 'B', 'C']), 'B', 500), 'C', 1200);
      const twice = reparent(reparent(start, 'A', 'B', 1500), 'A', 'B', 1000);
      expect(anchorYears(twice, 'B')).toEqual([0, 500, 1000]);
      expect(anchorsOf(twice, 'C')).toEqual(anchorsOf(start, 'C'));
    });
  });

  it('編集が割った片はまとめ、編集の前から同じ中身だった錨は残す（前の錨の終わりは、割る前の終わりに戻る）', () => {
    const root = createAnchorHere(country(), 'P', 1200);
    const before = root.histories[0]!.series;
    expect(absorbRepeatedAnchors(before, fid('P'), calendar, before)).toBe(before);
    const split = splitSeriesAt(before, fid('P'), Y(1300), calendar);
    expect(split.entries).toHaveLength(3);
    expect(absorbRepeatedAnchors(split, fid('P'), calendar, before)).toEqual(before);
  });
});

describe('州で全域が埋まり直轄領が無い国で、ほかの州が残る年へ土地を返す（B380）', () => {
  /** 1200 年に、国の西半分に州 C、東半分に州 D を描いた国。 */
  const halves = (): DomainRoot =>
    addSnapped(addSnapped(country(true), 'D', [[20, 0], [40, 0], [40, 40], [20, 40]], 1200, 'P'), 'C', [[0, 0], [20, 0], [20, 40], [0, 40]], 1200, 'P');

  it('返した土地は新しい P 直轄領になり、最初から後の年に州を描いたのと同じになる。戻すと元の記録に戻る', () => {
    const drawn = halves();
    expect(lookAt(drawn, 'P', 1250)).toEqual({ kind: FEATURE_KIND.Aggregate, directDomains: [], children: ['C', 'D'] });
    const after = startAt(drawn, 'C', 1200, 1300);
    const dd = directDomainOf(after, 'P', 1250);
    expect(lookAt(after, 'P', 1250)).toEqual({ kind: FEATURE_KIND.Aggregate, directDomains: [String(dd)], children: ['D'] });
    expect(areaAt(after, dd, 1250)).toBe(800);
    expect(String(leafAtPoint(after, Y(1250), { lon: 10, lat: 20 }))).toBe(String(dd));
    expect(lookAt(after, 'P', 1350).directDomains).toEqual([]);
    const made = featuresAt(after, Y(1250)).find((f) => f.id === dd)!;
    const p = featuresAt(after, Y(1250)).find((f) => f.id === fid('P'))!;
    expect(made.attributes.name).toBe(`${p.attributes.name} 直轄領`);
    expect(made.color).toEqual(p.color);
    // 西の隣 Q・残る州 D と境の頂点を共有する。
    const ids = made.kind === FEATURE_KIND.Leaf ? made.shape.rings.flatMap((r) => r.vertexIds.map(String)) : [];
    expect(ids).toEqual(expect.arrayContaining(['v-Q-1', 'v-Q-2']));
    const d = featuresAt(after, Y(1250)).find((f) => f.id === fid('D'))!;
    const dIds = d.kind === FEATURE_KIND.Leaf ? d.shape.rings.flatMap((r) => r.vertexIds.map(String)) : [];
    expect(ids.filter((id) => dIds.includes(id))).toHaveLength(2);
    expect(complaints(after)).toEqual([]);

    const fromStart = addSnapped(
      addSnapped(country(true), 'D', [[20, 0], [40, 0], [40, 40], [20, 40]], 1200, 'P'), 'C', [[0, 0], [20, 0], [20, 40], [0, 40]], 1300, 'P',
    );
    for (const year of [1150, 1250, 1350]) {
      const kinds = (root: DomainRoot): unknown[] =>
        featuresAt(root, Y(year)).filter((f) => f.kind === FEATURE_KIND.Leaf).map((f) => [f.attributes.name, areaAt(root, f.id, year)]).sort();
      expect(kinds(after)).toEqual(kinds(fromStart));
    }

    const back = startAt(after, 'C', 1300, 1200);
    expect(contentOf(withoutRepeats(back))).toEqual(contentOf(withoutRepeats(drawn)));
    expect(complaints(back)).toEqual([]);
  });

  it('州の開始年を前へ動かして直轄領が消えた年も、戻すと直轄領が元の広さに戻る', () => {
    const drawn = addSnapped(addSnapped(country(), 'D', [[20, 0], [40, 0], [40, 40], [20, 40]], 1100, 'P'), 'C', [[0, 0], [20, 0], [20, 40], [0, 40]], 1200, 'P');
    const back = startAt(startAt(drawn, 'C', 1200, 1100), 'C', 1100, 1200);
    expect(areaAt(back, directDomainOf(back, 'P', 1150), 1150)).toBe(800);
    expect(lookAt(back, 'P', 1250).directDomains).toEqual([]);
    expect(complaints(back)).toEqual([]);
  });

  it('直轄領がほかの年にあれば、その直轄領の記録を足す（直轄領は 1 つ）', () => {
    // 1100 年に D を描いて直轄領ができ、1200 年に C が残りを埋める。C を 1300 年からにする。
    const drawn = addSnapped(addSnapped(country(), 'D', [[20, 0], [40, 0], [40, 40], [20, 40]], 1100, 'P'), 'C', [[0, 0], [20, 0], [20, 40], [0, 40]], 1200, 'P');
    const dd = directDomainOf(drawn, 'P', 1150);
    const after = startAt(drawn, 'C', 1200, 1300);
    expect(directDomainOf(after, 'P', 1250)).toBe(dd);
    expect(areaAt(after, dd, 1250)).toBe(800);
    expect(anchorYears(after, dd)).toEqual([1100]);
    expect(lookAt(after, 'P', 1350).directDomains).toEqual([]);
    expect(complaints(after)).toEqual([]);
  });

  it('州が国の外へはみ出していた所と、残る州が占める所は返さない', () => {
    let root = addSnapped(country(), 'D', [[20, 0], [40, 0], [40, 40], [20, 40]], 1200, 'P');
    root = addSnapped(root, 'C', [[-10, 0], [20, 0], [20, 40], [-10, 40]], 1200, 'P');
    expect(lookAt(root, 'P', 1250).directDomains).toEqual([]);
    const after = startAt(root, 'C', 1200, 1300);
    expect(areaAt(after, directDomainOf(after, 'P', 1250), 1250)).toBe(800);
    expect(leafAtPoint(after, Y(1250), { lon: -5, lat: 20 })).toBeNull();
    expect(complaints(after)).toEqual([]);
  });

  it('別の州が終わって空いた土地は返さない', () => {
    let root = addSnapped(country(), 'D', [[20, 0], [40, 0], [40, 40], [20, 40]], 1100, 'P');
    root = addSnapped(root, 'E', [[0, 0], [20, 0], [20, 20], [0, 20]], 1100, 'P');
    root = addSnapped(root, 'C', [[0, 20], [20, 20], [20, 40], [0, 40]], 1100, 'P');
    root = commitInterval(root, { op: ANCHOR_INTERVAL_OP.EndHere, featureId: fid('E'), anchorId: anchorIdOf(root, 'E', 1100), at: Y(1200) });
    const after = startAt(root, 'C', 1100, 1300);
    expect(areaAt(after, directDomainOf(after, 'P', 1250), 1250)).toBe(400);
    expect(leafAtPoint(after, Y(1250), { lon: 10, lat: 10 })).toBeNull();
    expect(complaints(after)).toEqual([]);
  });
});

describe('州で全域が埋まり直轄領が無い国で、ほかの州が残らない年へ土地を返す（B380）', () => {
  const WEST: [number, number][] = [[0, 0], [20, 0], [20, 40], [0, 40]];
  const EAST: [number, number][] = [[20, 0], [40, 0], [40, 40], [20, 40]];
  /** 1100 年に、国の西半分に州 C、東半分に州 D を描いた国。西の隣に国 Q が居る。 */
  const halves = (): DomainRoot => addSnapped(addSnapped(country(true), 'C', WEST, 1100, 'P'), 'D', EAST, 1100, 'P');
  const endAt = (root: DomainRoot, id: string, from: number, at: number): DomainRoot =>
    commitInterval(root, { op: ANCHOR_INTERVAL_OP.EndHere, featureId: fid(id), anchorId: anchorIdOf(root, id, from), at: Y(at) });

  /** C の開始年を 1300 年へ動かす。1200〜1300 年の国は西半分だけの 1 枚の面になり、取り消し・元の年へ戻す編集で戻る。 */
  function expectOnlyWestReturned(root: DomainRoot): DomainRoot {
    const intent = buildChangeStartIntent(fid('C'), anchorIdOf(root, 'C', 1100), Y(1300));
    const started = createLiveIntervalBinding(access(root)).start(intent);
    if (!started.ok || started.result.status !== PROCESS_STATUS.Committed) throw new Error('確認なしで確定しなかった');
    const { command, state } = started.result;
    expect(command.undo(state).state).toBe(root);
    const after = startAt(root, 'C', 1100, 1300);
    expect(lookAt(after, 'P', 1250)).toEqual({ kind: FEATURE_KIND.Leaf, directDomains: [], children: [] });
    expect(areaAt(after, 'P', 1250)).toBe(800);
    expect(String(leafAtPoint(after, Y(1250), { lon: 10, lat: 20 }))).toBe('P');
    // D が残る年は、国は集約地物のまま、西半分が直轄領になる。
    expect(areaAt(after, directDomainOf(after, 'P', 1150), 1150)).toBe(800);
    // 西の隣 Q と境の頂点を共有する。
    const p = featuresAt(after, Y(1250)).find((f) => f.id === fid('P'));
    const ids = p?.kind === FEATURE_KIND.Leaf ? p.shape.rings.flatMap((r) => r.vertexIds.map(String)) : [];
    expect(ids).toEqual(expect.arrayContaining(['v-Q-1', 'v-Q-2']));
    expect(complaints(after)).toEqual([]);
    const back = startAt(after, 'C', 1300, 1100);
    expect(contentOf(withoutRepeats(back))).toEqual(contentOf(withoutRepeats(root)));
    expect(complaints(back)).toEqual([]);
    return after;
  }

  it('先に終わったほかの州の土地は国へ返さず、空いたまま残す', () => {
    const after = expectOnlyWestReturned(endAt(halves(), 'D', 1100, 1200));
    expect(leafAtPoint(after, Y(1250), { lon: 30, lat: 20 })).toBeNull();
  });

  it('ほかの国へ移った州の土地は取らず、重なりの解決を出さない', () => {
    // Q は 1 枚の面なので、1200 年に D を移すと D のほかに Q の直轄領ができる。
    const after = expectOnlyWestReturned(reparent(halves(), 'D', 'Q', 1200));
    expect(String(leafAtPoint(after, Y(1250), { lon: 30, lat: 20 }))).toBe('D');
    expect(lookAt(after, 'Q', 1250).children).toEqual(['D']);
  });

  it('州が終わった後の土地に描いた別の国の土地は取らず、重なりの解決を出さない', () => {
    const ended = endAt(halves(), 'D', 1100, 1200);
    const n = leafTile('N', 20, 0, 20, 40);
    const result = createLiveAddBinding(access(ended)).startProcess(
      createEditProposal(fid('N'), Y(1200), { feature: n.feature, vertices: n.vertices, sharedCandidateIds: new Map<never, never>() }),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`追加が確定しなかった: ${result.status}`);
    const after = expectOnlyWestReturned(result.state);
    expect(String(leafAtPoint(after, Y(1250), { lon: 30, lat: 20 }))).toBe('N');
  });

  it('居なくなった州の土地が国の元の土地に無ければ、国へは何も返さない', () => {
    // 国の全域を D が占め、国の外の C も国に属する。D は 1200 年に終わる。
    let root = addSnapped(country(), 'D', square(0, 0, 40), 1100, 'P');
    root = addSnapped(root, 'C', [[40, 0], [60, 0], [60, 40], [40, 40]], 1100, 'P');
    root = endAt(root, 'D', 1100, 1200);
    const after = startAt(root, 'C', 1100, 1300);
    expect(featuresAt(after, Y(1250)).map((f) => String(f.id))).toEqual([]);
    expect(lookAt(after, 'P', 1350).children).toEqual(['C']);
    expect(complaints(after)).toEqual([]);
    expect(contentOf(withoutRepeats(startAt(after, 'C', 1300, 1100)))).toEqual(contentOf(withoutRepeats(root)));
  });
});
describe('編集の前に国が存在しなかった年へは、土地を返さない（B380）', () => {
  it('国の途切れている年に残る州の開始年を後ろへ動かしても、その年に国も直轄領も現れない。戻すと元の記録に戻る', () => {
    let root = addSnapped(country(), 'C', [[0, 0], [20, 0], [20, 40], [0, 40]], 1100, 'P');
    root = commitInterval(root, { op: ANCHOR_INTERVAL_OP.EndHere, featureId: fid('P'), anchorId: anchorIdOf(root, 'P', 1000), at: Y(1050) });
    root = startAt(root, 'P', 1100, 1300);
    const screen = (r: DomainRoot, year: number): string[] => featuresAt(r, Y(year)).map((f) => `${String(f.id)} ${f.kind}`).sort();
    // 国は 1050〜1300 年に存在しない。州だけが最上位の面として居る。
    expect(screen(root, 1150)).toEqual(['C leaf']);
    expect(screen(root, 1250)).toEqual(['C leaf']);
    const after = startAt(root, 'C', 1100, 1200);
    expect(screen(after, 1150)).toEqual([]);
    expect(screen(after, 1250)).toEqual(['C leaf']);
    for (const year of [1025, 1075, 1350]) expect(screen(after, year)).toEqual(screen(root, year));
    expect(complaints(after)).toEqual([]);
    expect(contentOf(withoutRepeats(startAt(after, 'C', 1200, 1100)))).toEqual(contentOf(withoutRepeats(root)));
  });
});
describe('国が居ない年に州の開始年を動かした後、国をその年へ戻す（B380）', () => {
  const west = [[0, 0], [20, 0], [20, 40], [0, 40]] as const;
  /** 国 P（40×40）の、`year` 年からの西半分の州 C。 */
  const withC = (year: number): DomainRoot => addSnapped(country(), 'C', west, year, 'P');
  const endP = (r: DomainRoot, year: number, at: number): DomainRoot =>
    commitInterval(r, { op: ANCHOR_INTERVAL_OP.EndHere, featureId: fid('P'), anchorId: anchorIdOf(r, 'P', year), at: Y(at) });
  const setEndP = (r: DomainRoot, year: number, at: number | null): DomainRoot =>
    commitInterval(r, buildSetEndIntent(fid('P'), anchorIdOf(r, 'P', year), at === null ? null : Y(at)));
  /** `year` 年の画面の、地物ごとの種類・所属・面積。 */
  const screen = (r: DomainRoot, year: number): string[] =>
    featuresAt(r, Y(year)).map((f) => [String(f.id), String(f.parentId ?? '-'), f.kind === FEATURE_KIND.Leaf ? areaAt(r, f.id, year).toFixed(3) : f.kind].join(' ')).sort();
  const WHOLE = 'P - 1600.000';

  it('国の開始年を戻すと、州の居ない年は全域の 1 枚の面になる（2 回に分けて戻しても同じ）', () => {
    const away = startAt(startAt(withC(1000), 'P', 1000, 1650), 'C', 1000, 1500);
    for (const back of [startAt(away, 'P', 1650, 1000), startAt(startAt(away, 'P', 1650, 1200), 'P', 1200, 1000)]) {
      for (const year of [1000, 1250, 1499]) expect(screen(back, year)).toEqual([WHOLE]);
      expect(screen(back, 1500)).toEqual(screen(withC(1000), 1500));
      expect(complaints(back)).toEqual([]);
    }
  });
  it('連合の下の国でも同じ', () => {
    const root = reparent(withC(1000), 'P', parentCreate({ name: 'U' }, parentNone), 1000);
    const back = startAt(startAt(startAt(root, 'P', 1000, 1650), 'C', 1000, 1500), 'P', 1650, 1000);
    expect(areaAt(back, 'P', 1250)).toBeCloseTo(1600, 6);
    expect(lookAt(back, 'P', 1250).directDomains).toEqual([]);
    expect(complaints(back)).toEqual([]);
  });
  it('州を先に元の年へ戻してから国を戻すと、元の記録に戻る', () => {
    const root = withC(1000);
    const away = startAt(startAt(root, 'P', 1000, 1650), 'C', 1000, 1500);
    expect(contentOf(startAt(startAt(away, 'C', 1500, 1000), 'P', 1650, 1000))).toEqual(contentOf(root));
  });
  it('途切れている年の州を動かした後に、国の終了年を消す・延ばす・後の開始年を戻すと、途切れさせなかったのと同じになる', () => {
    const root = withC(1100);
    const away = startAt(startAt(endP(root, 1000, 1050), 'P', 1100, 1300), 'C', 1100, 1200);
    const straight = startAt(root, 'C', 1100, 1200);
    for (const back of [setEndP(away, 1000, null), setEndP(away, 1000, 1300), startAt(away, 'P', 1300, 1050)]) {
      for (const year of [1000, 1075, 1150, 1250, 1400]) expect(screen(back, year)).toEqual(screen(straight, year));
      expect(complaints(back)).toEqual([]);
    }
  });
  it('州が終わった後の年の空いた所は、国の開始年を動かして戻しても残る', () => {
    const root = withC(1000);
    const ended = commitInterval(root, { op: ANCHOR_INTERVAL_OP.EndHere, featureId: fid('C'), anchorId: anchorIdOf(root, 'C', 1000), at: Y(1200) });
    expect(contentOf(startAt(startAt(ended, 'P', 1000, 1650), 'P', 1650, 1000))).toEqual(contentOf(ended));
  });
  it('国の古い歴史の錨を削除してから州を動かし、国の開始年を戻しても、全域の 1 枚の面になる', () => {
    const root = withC(1000);
    const split = { ...root, histories: root.histories.map((h) => (h.featureId === fid('P') ? { ...h, series: splitSeriesAt(h.series, h.featureId, Y(1650), calendar) } : h)) };
    const later = commitInterval(split, buildDeleteAnchorIntent(fid('P'), anchorIdOf(split, 'P', 1000)));
    const back = startAt(startAt(later, 'C', 1000, 1500), 'P', 1650, 1000);
    for (const year of [1000, 1499]) expect(screen(back, year)).toEqual([WHOLE]);
    expect(complaints(back)).toEqual([]);
  });
});
describe('書き換えた地物の一覧', () => {
  /** 存続期間の編集のコマンドを、確定・取り消し・やり直しの順に当て、それぞれの結果が言う一覧を返す。 */
  function reportedBy(root: DomainRoot, intent: AnchorIntervalEditIntent) {
    const started = createLiveIntervalBinding(access(root)).start(intent);
    if (!started.ok || started.result.status !== PROCESS_STATUS.Committed) throw new Error('確定しなかった');
    const { command, state } = started.result;
    const done = command.execute(root);
    const undone = command.undo(done.state);
    const redone = command.redo(undone.state);
    expect([projectsEqual(done.state, state), projectsEqual(undone.state, root), projectsEqual(redone.state, state)]).toEqual([true, true, true]);
    const names = (ids: ReadonlySet<unknown>) => [...ids].map(String).sort();
    return [done, undone, redone].map(({ result }) => ({
      touched: names(result.touched),
      created: names(result.created),
      deleted: names(result.deleted),
    }));
  }

  it('土地を返した国と直轄領も、確定・取り消し・やり直しの 3 回とも入る', () => {
    const drawn = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    const dd = String(directDomainOf(drawn, 'P', 1200));
    const said = { touched: ['C', 'P', dd].sort(), created: [], deleted: [] };
    expect(reportedBy(drawn, buildChangeStartIntent(fid('C'), anchorIdOf(drawn, 'C', 1200), Y(1300)))).toEqual([said, said, said]);
  });

  it('作り替えた国と、延びた直轄領も入る', () => {
    const drawn = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    const dd = String(directDomainOf(drawn, 'P', 1200));
    const said = { touched: ['C', 'P', dd].sort(), created: [], deleted: [] };
    expect(reportedBy(drawn, buildChangeStartIntent(fid('C'), anchorIdOf(drawn, 'C', 1200), Y(1100)))).toEqual([said, said, said]);
  });

  it('作り替えで生まれる直轄領は、生まれた地物（取り消しでは消えた地物）として言う', () => {
    // 国 P は 1100 年に北東の角が縮み、1200 年にその全域を州 C が覆う（直轄領は無い）。C を 1050 年へ延ばすと、縮む前の年にだけ直轄領ができる。
    const shrunk = moveVertex(country(), fid('P'), 'v-P-2', { lon: 30, lat: 30 }, 1100);
    // C の北東の角は、国の角と共有すると、縮む前の年に国と一緒に広がる。共有を解除した形で見る。
    const root = withOwnVertex(addPoly(shrunk, 'C', [[0, 0], [40, 0], [30, 30], [0, 40]], 1200, 'P'), 'C', 'v-P-2', 'C-v2');
    expect(lookAt(root, 'P', 1250).directDomains).toEqual([]);
    const intent = buildChangeStartIntent(fid('C'), anchorIdOf(root, 'C', 1200), Y(1050));
    const dd = String(directDomainOf(commitInterval(root, intent), 'P', 1070));
    const touched = ['C', 'P', dd].sort();
    const said = { touched, created: [dd], deleted: [] };
    expect(reportedBy(root, intent)).toEqual([said, { touched, created: [], deleted: [dd] }, said]);
  });

  it('B380: 州が直轄領の全域を覆う年へ開始を延ばすと、直轄領そのものが消えたことを言う', () => {
    const drawn = addPoly(addPoly(country(), 'D', [[20,0],[40,0],[40,40],[20,40]], 1100, 'P'),
      'C', [[0,0],[20,0],[20,40],[0,40]], 1200, 'P');
    const dd = String(directDomainOf(drawn, 'P', 1150));
    expect(lookAt(drawn, 'P', 1250).directDomains).toEqual([]);
    expect(complaints(drawn)).toEqual([]);
    const intent = buildChangeStartIntent(fid('C'), anchorIdOf(drawn, 'C', 1200), Y(1100));
    const after = commitInterval(drawn, intent);
    expect(lookAt(after, 'P', 1150).directDomains).toEqual([]);
    expect(after.histories.some(h => h.featureId === fid(dd))).toBe(false);
    expect(complaints(after)).toEqual([]);
    const touched = ['C', dd].sort();
    const said = { touched, created: [], deleted: [dd] };
    expect(reportedBy(drawn, intent)).toEqual([said, { touched, created: [dd], deleted: [] }, said]);
  });

  it('新しい直轄領を、生まれた地物（取り消しでは消えた地物）として言う', () => {
    const drawn = addPoly(
      addPoly(country(), 'D', [[20, 0], [40, 0], [40, 40], [20, 40]], 1200, 'P'), 'C', [[0, 0], [20, 0], [20, 40], [0, 40]], 1200, 'P',
    );
    const intent = buildChangeStartIntent(fid('C'), anchorIdOf(drawn, 'C', 1200), Y(1300));
    const dd = String(directDomainOf(commitInterval(drawn, intent), 'P', 1250));
    const touched = ['C', dd].sort();
    const said = { touched, created: [dd], deleted: [] };
    expect(reportedBy(drawn, intent)).toEqual([said, { touched, created: [], deleted: [dd] }, said]);
  });

  it('土地の変わらない編集では、編集した地物だけを言う', () => {
    const drawn = addPoly(country(), 'C', square(10, 10, 10), 1200, 'P');
    const intent: AnchorIntervalEditIntent = { featureId: fid('C'), anchorId: anchorIdOf(drawn, 'C', 1200), op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: Y(1300) };
    expect(reportedBy(drawn, intent).map((r) => r.touched)).toEqual([['C'], ['C'], ['C']]);
  });
});

describe('B380 返った土地の新しい角の共有', () => {
  function alignedAreaAt(root: DomainRoot, id: string, at: number): number {
    const f = featuresAt(root, Y(at)).find(x => x.id === fid(id));
    if (f?.kind !== FEATURE_KIND.Leaf) throw Error('面がない');
    const resolved = resolveLeafShape(f.shape, verticesAt(root, Y(at)));
    if (resolved === undefined) throw Error('形が解けない');
    return netLonLatArea(alignMultiPolygon(resolved));
  }
  const shift = (root: DomainRoot, lon: number): DomainRoot => ({
    ...root,
    histories: root.histories.map(h => ({ ...h, series: { entries: h.series.entries.map(e => ({
      ...e, anchor: createAnchor(e.anchor.id, createAnchorSnapshot(e.anchor.snapshot.features,
        createVertexStore([...e.anchor.snapshot.vertices.byId.values()].map(v =>
          createVertex(v.id, storedCoordinate({ lon: v.coordinate.lon + lon, lat: v.coordinate.lat })))))),
    })) } })),
  });
  it.each([[0, false], [0, true], [150, false]] as const)('国の元の東境に戻った角を隣の同じ辺にも入れる（経度移動=%s、前からの別の T 字=%s）', (lonShift, oldT) => {
    const p = leafTile('P', 0, 0, 40, 40);
    const q = leafTile('Q', 40, 0, 40, 40, undefined, [p]);
    const c = leafTile('C', 30, 10, 20, 10, 'P');
    const d = leafTile('D', 25, 24, 8, 8, 'P');
    const west = leafTile('dd', 0, 0, 20, 40, 'P', [p]);
    if (west.feature.kind !== FEATURE_KIND.Leaf) throw Error('面がない');
    const hole = leafTile('hole', 5, 5, 5, 5);
    const outer = west.feature.shape.rings[0]!;
    const dd = { ...west.feature, directDomain: true as const, shape: createShape([
      outer, createHoleRing(asRingId('r-dd-hole'), hole.vertices.map(v => v.id), outer.id),
    ]) };
    const w = leafTile('W', -40, 0, 40, 40, undefined, [p]);
    if (w.feature.kind !== FEATURE_KIND.Leaf) throw Error('面がない');
    const oldMiddle = createVertex(asVertexId('W-old-middle'), { lon: 0, lat: 15 });
    const wRing = w.feature.shape.rings[0]!;
    const wFeature = withLeafShape(w.feature, createShape([{ ...wRing,
      vertexIds: [wRing.vertexIds[0]!, wRing.vertexIds[1]!, oldMiddle.id, ...wRing.vertexIds.slice(2)],
    }]));
    const root = shell([
      { featureId: fid('P'), series: { entries: [
        createAnchorEntry(anchorOf('anc-P-1000', [p.feature], p.vertices), Y(1000), null),
        createAnchorEntry(anchorOf('anc-P-1200', [aggregate('P')], []), Y(1200), null),
      ] } },
      hist('Q', 1000, [q.feature], q.vertices),
      hist('C', 1200, [c.feature], c.vertices),
      hist('D', 1200, [d.feature], d.vertices),
      hist('dd', 1200, [dd], [...west.vertices, ...hole.vertices]),
      ...(oldT ? [hist('W', 1000, [wFeature], [...w.vertices, oldMiddle])] : []),
    ]);
    const later = startAt(shift(root, lonShift), 'C', 1200, 1300);
    const ids = vertexIdsAt(later, 'dd', 1250);
    const bodies = verticesAt(later, Y(1250));
    for (const lat of [10, 20]) {
      const corner = ids.find(id => {
        const v = bodies.byId.get(asVertexId(id));
        return v?.coordinate.lon === storedCoordinate({ lon: 40 + lonShift, lat }).lon && v.coordinate.lat === lat;
      });
      expect(corner, `返った土地の角 40,${lat}`).toBeDefined();
      expect(vertexIdsAt(later, 'Q', 1250)).toContain(corner);
      expect(collectRawIds(root).has(corner!)).toBe(false);
    }
    expect(alignedAreaAt(later, 'dd', 1250)).toBe(875);
    expect(alignedAreaAt(later, 'Q', 1250)).toBe(1600);
    expect(anchorYears(later, 'Q')).toEqual([1000]);
    expect(vertexIdsAt(later, 'dd', 1250)).not.toContain('W-old-middle');
    if (oldT) expect(vertexIdsAt(later, 'W', 1250)).toContain('W-old-middle');
    expect(projectsEqual(later, reopened(later))).toBe(true);
  });
  it.each([0, 170])('開始年を前へ動かして直轄領を引く交点を、延びた州の辺にも入れる（経度移動=%s）', (lonShift) => {
    const west = leafTile('dd', 0, 0, 20, 40, 'P');
    const laterWest = leafTile('dd-later', 0, 0, 5, 40, 'P');
    const c = leafTile('C', 10, 10, 20, 10, 'P');
    const d = leafTile('D', 25, 24, 8, 8, 'P');
    if (west.feature.kind !== FEATURE_KIND.Leaf || laterWest.feature.kind !== FEATURE_KIND.Leaf) throw Error('面がない');
    const dd = { ...west.feature, directDomain: true as const };
    const laterDD = { ...dd, shape: laterWest.feature.shape };
    const root = shell([
      { featureId: fid('P'), series: { entries: [
        createAnchorEntry(anchorOf('anc-P-1200', [aggregate('P')], []), Y(1200), null),
        createAnchorEntry(anchorOf('anc-P-1300', [aggregate('P')], []), Y(1300), null),
      ] } },
      hist('D', 1200, [d.feature], d.vertices),
      hist('C', 1300, [c.feature], c.vertices),
      { featureId: fid('dd'), series: { entries: [
        createAnchorEntry(anchorOf('anc-dd-1200', [dd], west.vertices), Y(1200), null),
        createAnchorEntry(anchorOf('anc-dd-1300', [laterDD], laterWest.vertices), Y(1300), null),
      ] } },
    ]);
    const source = shift(root, lonShift);
    expect(complaints(source)).toEqual([]);
    const earlier = startAt(source, 'C', 1300, 1200);
    expect(alignedAreaAt(earlier, 'dd', 1250)).toBe(700);
    expect(alignedAreaAt(earlier, 'dd', 1350)).toBe(200);
    const ids = vertexIdsAt(earlier, 'dd', 1250);
    const bodies = verticesAt(earlier, Y(1250));
    for (const lat of [10, 20]) {
      const corner = ids.find(id => {
        const v = bodies.byId.get(asVertexId(id));
        return v?.coordinate.lon === storedCoordinate({ lon: 20 + lonShift, lat }).lon && v.coordinate.lat === lat;
      });
      expect(corner).toBeDefined();
      expect(vertexIdsAt(earlier, 'C', 1250)).toContain(corner);
    }
    expect(seams(earlier)).toEqual([]);
    expect(complaints(earlier)).toEqual([]);
  });

});

// 所属を移した歴史の錨を削除すると、移した地物は一度も行き先の下に居なかったことになる。行き先は、移す前の 1 枚の面に戻る
// （原則 3「途中の操作の痕跡を地図に残さない」。B259）。
describe('B259: 所属を移した歴史の錨を削除すると、行き先は 1 枚の面に戻る', () => {
  const removed = (root: DomainRoot, id: string, year: number): DomainRoot =>
    commitInterval(root, buildDeleteAnchorIntent(fid(id), anchorIdOf(root, id, year)));

  it('面を移した年の歴史の錨を削除すると、移す前と同じ記録に戻る', () => {
    const start = tiles(['C', 'P', 'Q']);
    const moved = reparent(start, 'C', 'P', 40);
    expect(lookAt(moved, 'P', 40)).toMatchObject({ kind: 'aggregate', children: ['C'] });
    const back = removed(moved, 'C', 40);
    expect(contentOf(back)).toEqual(contentOf(start));
    expect(complaints(back)).toEqual([]);
  });

  it('州を持つ国を移しても同じ', () => {
    const start = reparent(tiles(['C', 'N', 'P', 'Q']), 'C', 'N', 10);
    const back = removed(reparent(start, 'N', 'P', 40), 'N', 40);
    expect(contentOf(back)).toEqual(contentOf(start));
    expect(complaints(back)).toEqual([]);
  });

  it('行き先の下に新しい上位領域を作成して移しても同じ', () => {
    const start = tiles(['C', 'P', 'Q']);
    const moved = reparent(start, 'C', parentCreate({ name: '新しい国' }, parentExisting(fid('P'))), 40);
    expect(lookAt(moved, 'P', 40).kind).toBe('aggregate');
    const back = removed(moved, 'C', 40);
    expect(contentOf(back)).toEqual(contentOf(start));
    expect(complaints(back)).toEqual([]);
  });

  it('前に別の国の下に居た州でも同じ。元の国の記録は変わらない', () => {
    const start = reparent(tiles(['C', 'N', 'P', 'Q']), 'C', 'N', 10);
    const back = removed(reparent(start, 'C', 'P', 40), 'C', 40);
    expect(contentOf(back)).toEqual(contentOf(start));
  });

  it('行き先にほかの州が残る年は、国のまま残る', () => {
    const start = reparent(tiles(['C', 'P', 'Q']), 'Q', 'P', 60);
    const back = removed(reparent(start, 'C', 'P', 40), 'C', 40);
    expect(contentOf(back)).toEqual(contentOf(start));
    expect([40, 60].map((year) => lookAt(back, 'P', year).kind)).toEqual(['leaf', 'aggregate']);
  });

  it('その間に直轄領の形を直していたら、直した年からの形を行き先の歴史の錨として残す', () => {
    const moved = reparent(tiles(['C', 'P']), 'C', 'P', 40);
    const dd = directDomainOf(moved, 'P', 60);
    const corner = [...verticesAt(moved, Y(60)).byId.values()].find((v) => v.coordinate.lon === 20 && v.coordinate.lat === 10)!;
    const reshaped = moveVertex(moved, dd, String(corner.id), { lon: 25, lat: 10 }, 60);
    const back = removed(reshaped, 'C', 40);
    expect(anchorYears(back, 'P')).toEqual([0, 60]);
    expect([50, 60].map((year) => areaAt(back, 'P', year))).toEqual([100, 125]);
    expect(lookAt(back, 'P', 60)).toEqual({ kind: 'leaf', directDomains: [], children: [] });
    expect(complaints(back)).toEqual([]);
  });

  it('州を束ねるために作成した国を移した後、州をその国に入れた歴史の錨を削除すると、国は無くなり、行き先も 1 枚の面に戻る', () => {
    const start = tiles(['C', 'P', 'Q']);
    const grouped = reparent(start, 'C', parentCreate({ name: '新しい国' }, parentNone), 10);
    const n = featuresAt(grouped, Y(10)).find((f) => f.attributes.name === '新しい国')!.id;
    const back = removed(reparent(grouped, String(n), 'P', 40), 'C', 10);
    expect(contentOf(back)).toEqual(contentOf(start));
    expect(complaints(back)).toEqual([]);
  });

  // 元の国の土地が外へ移った年に国を 1 枚の面へ戻すと、その土地と重なる。
  it.each([['最上位', parentNone], ['別の国の下', 'Q']] as const)('直轄領がより新しい年に%sへ移っているなら、その年からの行き先は存在しないまま', (_, to) => {
    const start = tiles(['C', 'N', 'Q']);
    const joined = reparent(start, 'N', 'C', 40);
    const moved = reparent(joined, String(directDomainOf(joined, 'C', 60)), to, 60);
    const back = removed(moved, 'N', 40);
    expect([50, 60].map((year) => lookAt(back, 'C', year).kind)).toEqual(['leaf', undefined]);
    expect(complaints(back)).toEqual([]);
  });

  it.each([40, 60])('国の中の国を移した年ちょうどで終了しても、直轄領が %i 年に移っていれば、行き先を 1 枚の面にしない', (year) => {
    const nested = reparent(reparent(tiles(['P', 'N', 'C']), 'P', 'N', 30), 'N', 'C', 40);
    const moved = reparent(nested, String(directDomainOf(nested, 'C', year)), 'N', year);
    const ended = commitInterval(moved, buildEndHereIntent(fid('N'), anchorIdOf(moved, 'N', 40), Y(40)));
    expect(lookAt(ended, 'C', 60).kind).toBeUndefined();
    expect(complaints(ended)).toEqual([]);
  });

  it('その間の直轄領に付けた名前が無くなることは、確認の材料に入る', () => {
    const moved = reparent(tiles(['C', 'P']), 'C', 'P', 40);
    const dd = directDomainOf(moved, 'P', 40);
    const named = {
      ...moved,
      histories: moved.histories.map((h) => (h.featureId !== dd ? h : {
        featureId: dd,
        series: { entries: h.series.entries.map((e) => createAnchorEntry(
          createAnchor(e.anchor.id, createAnchorSnapshot(
            e.anchor.snapshot.features.map((f) => (f.kind === FEATURE_KIND.Leaf
              ? { ...f, directDomainNamedByUser: true as const, attributes: withName(f.attributes, '旧領') }
              : f)),
            e.anchor.snapshot.vertices,
          )), e.start, e.end)) },
      })),
    };
    const back = removed(named, 'C', 40);
    expect(lostDirectDomainInputs(named.histories, back.histories, calendar).map((l) => [l.directDomain.attributes.name, l.inputs])).toEqual([['旧領', ['name']]]);
  });

  it('移した州がより新しい年に終了しているなら、行き先は直轄領だけを持つ国のまま', () => {
    const joined = reparent(tiles(['C', 'P']), 'C', 'P', 40);
    const moved = commitInterval(joined, buildSetEndIntent(fid('C'), anchorIdOf(joined, 'C', 40), Y(90)));
    expect(lookAt(moved, 'P', 90)).toMatchObject({ kind: 'aggregate', children: [] });
    const back = removed(moved, 'C', 40);
    expect(anchorYears(back, 'P')).toEqual(anchorYears(moved, 'P'));
  });

  // 州がさらに別の国へ移った後の国をどう残すかは決まっていない（`docs/現状.md` の B259）。
  it('移した州がより新しい年に別の国へ移っているなら、行き先は直轄領だけを持つ国のまま', () => {
    const moved = reparent(reparent(tiles(['C', 'P', 'Q']), 'C', 'P', 40), 'C', 'Q', 90);
    const back = removed(moved, 'C', 40);
    expect([40, 90].map((year) => lookAt(back, 'P', year))).toEqual([40, 90].map((year) => ({ ...lookAt(moved, 'P', year), children: [] })));
    expect(complaints(back)).toEqual([]);
  });
});
