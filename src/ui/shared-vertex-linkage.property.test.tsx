// 共有頂点の性質テスト（ランダムな操作の列）。アプリが実際に通る入口だけを使う。
//
// - 頂点の移動・吸着: `applyEditProposal`（`FeatureSnapshot.sharePair` が吸着）と、編集の確定前の検査
//   （`ringHierarchyViolationsIntroduced`・`ringShapeViolationsIntroduced`。`consistency-binding.ts` の `editPorts`
//   と同じ並び）。検査か確定で断られた操作は記録しない。
// - 共有解除: `buildUnsharePlan` が作った形を、`runUnshare` と同じく 1 つずつ `applyEditProposal` で当てる。
//
// 操作のたびに、その年の記録の全部について次を確かめる。
// - ぶら下がりが無い: 地物が引く頂点は、同じ歴史の錨の頂点の表に体がある（開発ガイド §5.31）。
// - 座標が有限。
// - 1 本の輪・1 本の線が同じ頂点を 2 度引かない（FR-32 の参加制限）。
// - 同じ頂点は、どの歴史の錨でも同じ座標（共有頂点の連動。FR-30）。
// - 面情報と線情報は頂点を共有しない（FR-30）。
// - 保存して読むと元に戻る。
// 操作ごとの性質（断った操作は入力を変えない・その場への移動は何も変えない・動かして戻すと座標が戻る・
// 吸着で掴んだ頂点が吸着先に置き換わる・共有解除は持ち主にだけ同じ座標の新しい頂点を引かせる・
// 解除した頂点を動かしても元の頂点は動かない）も見る。

import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import { createEditProposal } from '../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import type { FeatureSnapshot } from '../domain/editing/edit-flow';
import { ShareLandingCollapseError } from '../domain/editing/share-landing-refusal';
import {
  createLeafFeature,
  createLineFeature,
  FEATURE_KIND,
  type Feature,
} from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { manifestToProject, parseManifest, PARSE_OUTCOME } from '../domain/persistence/index';
import { projectsEqual, serialize, type DomainProject } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type VertexStore } from '../domain/vertex';

import { buildUnsharePlan } from './live-unshare';
import { createIdGeneratorState } from '../domain/id-generator';
import { ringHierarchyViolationsIntroduced, ringShapeViolationsIntroduced } from './ring-hierarchy-gate';
import { project } from './fixtures-project';

const SEED = fcSeed(3004);
const NUM_RUNS = 150;
const calendar = getCalendar('gregorian');
const T = timePointYear(1000);
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

// ---------------------------------------------------------------------------
// 元の記録: 辺を共有する面 A・B、離れた面 C、頂点を 1 つ共有する線 L・M。地物ごとに歴史を 1 本持つ。
// ---------------------------------------------------------------------------

type Pt = readonly [string, number, number];

function history(feature: Feature, points: readonly Pt[]) {
  const vertices = points.map(([id, lon, lat]) => createVertex(asVertexId(id), createCoordinate(lon, lat)));
  return {
    featureId: feature.id,
    series: normalizeSeries(
      [createAnchorEntry(createAnchor(asAnchorId(`a-${feature.id}`), createAnchorSnapshot([feature], createVertexStore(vertices))), T)],
      calendar,
    ),
  };
}

function face(id: string, points: readonly Pt[]) {
  const ring = createTerritoryRing(asRingId(`r-${id}`), points.map(([v]) => asVertexId(v)));
  return history(createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 0), color, createShape([ring])), points);
}

function line(id: string, points: readonly Pt[]) {
  return history(createLineFeature(asFeatureId(id), createBasicAttributes(id, 0, 0), pointLineColorOf(color), points.map(([v]) => asVertexId(v))), points);
}

function baseProject(): DomainProject {
  return project([
    face('A', [['a0', 0, 0], ['s0', 10, 0], ['s1', 10, 10], ['a3', 0, 10]]),
    face('B', [['s0', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['s1', 10, 10]]),
    face('C', [['c0', 30, 0], ['c1', 40, 0], ['c2', 40, 10], ['c3', 30, 10]]),
    line('L', [['l0', 0, 30], ['m', 10, 30], ['l2', 20, 30]]),
    line('M', [['m', 10, 30], ['n1', 10, 40], ['n2', 10, 50]]),
  ]);
}

// ---------------------------------------------------------------------------
// その年の記録の読み出し
// ---------------------------------------------------------------------------

interface Placed {
  readonly feature: Feature;
  readonly store: VertexStore;
}

function placedAt(root: DomainProject): Placed[] {
  const out: Placed[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, T, calendar);
    if (r.kind !== 'present') continue;
    for (const feature of r.entry.anchor.snapshot.features) out.push({ feature, store: r.entry.anchor.snapshot.vertices });
  }
  return out;
}

/** 地物の輪・線ごとの頂点の並び。 */
function idLists(feature: Feature): readonly (readonly VertexId[])[] {
  if (feature.kind === FEATURE_KIND.Leaf) return feature.shape.rings.map((r) => r.vertexIds);
  if (feature.kind === FEATURE_KIND.Line) return [feature.vertexIds];
  return [];
}

function citedIds(feature: Feature): VertexId[] {
  return idLists(feature).flat();
}

function featureById(root: DomainProject, id: FeatureId): Feature {
  const found = placedAt(root).find((p) => p.feature.id === id);
  if (found === undefined) throw new Error(`no feature ${id}`);
  return found.feature;
}

/** 頂点 id → その年の座標（どの錨でも同じであることは checkInvariants が見る）。 */
function coordinates(root: DomainProject): Map<VertexId, WorldCoordinate> {
  const out = new Map<VertexId, WorldCoordinate>();
  for (const { feature, store } of placedAt(root)) {
    for (const id of citedIds(feature)) {
      const v = getVertex(store, id);
      if (v !== undefined) out.set(id, v.coordinate);
    }
  }
  return out;
}

/** 頂点 id → それを引く地物の id（重複あり。引く回数を数える）。 */
function citers(root: DomainProject): Map<VertexId, FeatureId[]> {
  const out = new Map<VertexId, FeatureId[]>();
  for (const { feature } of placedAt(root)) {
    for (const id of citedIds(feature)) {
      const list = out.get(id);
      if (list === undefined) out.set(id, [feature.id]);
      else list.push(feature.id);
    }
  }
  return out;
}

function checkInvariants(root: DomainProject, label: string): void {
  const seen = new Map<VertexId, WorldCoordinate>();
  const kindOf = new Map<VertexId, Feature['kind']>();
  for (const { feature, store } of placedAt(root)) {
    for (const ids of idLists(feature)) {
      expect(new Set(ids).size, `${label}: ${feature.id} の輪か線が同じ頂点を 2 度引く (${ids.join(',')})`).toBe(ids.length);
    }
    for (const id of citedIds(feature)) {
      const v = getVertex(store, id);
      expect(v, `${label}: ${feature.id} が引く ${id} に体が無い`).toBeDefined();
      if (v === undefined) continue;
      expect(Number.isFinite(v.coordinate.lon) && Number.isFinite(v.coordinate.lat), `${label}: ${id} の座標が有限でない`).toBe(true);
      const prior = seen.get(id);
      if (prior === undefined) seen.set(id, v.coordinate);
      else expect(v.coordinate, `${label}: ${id} の座標が錨ごとに食い違う`).toEqual(prior);
      const kind = kindOf.get(id);
      if (kind === undefined) kindOf.set(id, feature.kind);
      else expect(kind, `${label}: ${id} を面情報と線情報が共有する`).toBe(feature.kind);
    }
  }
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  expect(parsed.outcome, `${label}: 保存した形を読めない`).toBe(PARSE_OUTCOME.Ok);
  if (parsed.outcome === PARSE_OUTCOME.Ok) {
    expect(projectsEqual(manifestToProject(parsed.manifest), root), `${label}: 保存して読むと元に戻らない`).toBe(true);
  }
}

// ---------------------------------------------------------------------------
// 操作（アプリの入口）
// ---------------------------------------------------------------------------

const REFUSED = Symbol('refused');

/** 編集の確定（`editPorts` と同じ: 当てて、検査で断られれば記録しない）。 */
function commitEdit(root: DomainProject, featureId: FeatureId, snapshot: FeatureSnapshot): DomainProject | typeof REFUSED {
  let next: DomainProject;
  try {
    next = applyEditProposal(root, createEditProposal(featureId, T, snapshot), calendar);
  } catch (error) {
    // 吸着で輪や線がつぶれるときの断りだけを受ける。
    if (!(error instanceof ShareLandingCollapseError)) throw error;
    return REFUSED;
  }
  if (ringHierarchyViolationsIntroduced(root, next).length > 0) return REFUSED;
  if (ringShapeViolationsIntroduced(root, next).length > 0) return REFUSED;
  return next;
}

function moveVertex(root: DomainProject, featureId: FeatureId, id: VertexId, to: WorldCoordinate): DomainProject | typeof REFUSED {
  return commitEdit(root, featureId, { feature: featureById(root, featureId), vertices: [createVertex(id, to)] });
}

function snapVertex(
  root: DomainProject,
  featureId: FeatureId,
  dragged: VertexId,
  target: VertexId,
): DomainProject | typeof REFUSED {
  const to = coordinates(root).get(target);
  if (to === undefined) return REFUSED;
  return commitEdit(root, featureId, {
    feature: featureById(root, featureId),
    vertices: [createVertex(dragged, to)],
    sharePair: { dragged, target },
  });
}

let nowCounter = 0;
function unshare(root: DomainProject, vertexId: VertexId, owner: FeatureId): { root: DomainProject; created: readonly VertexId[] } | null {
  const reserved = new Set<string>();
  for (const h of root.histories) {
    for (const e of h.series.entries) for (const id of e.anchor.snapshot.vertices.byId.keys()) reserved.add(id);
  }
  const plan = buildUnsharePlan(
    {
      getRoot: () => root,
      getTime: () => T,
      idState: createIdGeneratorState(),
      now: () => (nowCounter += 1),
      reservedVertexIds: reserved,
    },
    { vertexIds: new Set([vertexId]), ownerFeatureId: owner },
  );
  if (plan === null) return null;
  let next = root;
  for (const { featureId, snapshot } of plan.snapshots) {
    next = applyEditProposal(next, createEditProposal(featureId, T, snapshot), calendar);
  }
  return { root: next, created: plan.createdVertexIds };
}

// ---------------------------------------------------------------------------
// 操作の生成と、操作ごとの性質
// ---------------------------------------------------------------------------

type Op =
  | { readonly kind: 'move'; readonly f: number; readonly v: number; readonly dx: number; readonly dy: number }
  | { readonly kind: 'moveBack'; readonly f: number; readonly v: number; readonly dx: number; readonly dy: number }
  | { readonly kind: 'noopMove'; readonly f: number; readonly v: number }
  | { readonly kind: 'snap'; readonly f: number; readonly v: number; readonly g: number; readonly w: number }
  | { readonly kind: 'unshare'; readonly v: number; readonly o: number; readonly dx: number; readonly dy: number };

const step = fc.integer({ min: -3, max: 3 });
const pick = fc.nat(40);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('move' as const), f: pick, v: pick, dx: step, dy: step }),
  fc.record({ kind: fc.constant('moveBack' as const), f: pick, v: pick, dx: step, dy: step }),
  fc.record({ kind: fc.constant('noopMove' as const), f: pick, v: pick }),
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('snap' as const), f: pick, v: pick, g: pick, w: pick }) },
  fc.record({ kind: fc.constant('unshare' as const), v: pick, o: pick, dx: step, dy: step }),
);

function nth<T>(list: readonly T[], i: number): T | undefined {
  return list.length === 0 ? undefined : list[i % list.length];
}

function shapeFeatures(root: DomainProject): Feature[] {
  return placedAt(root)
    .map((p) => p.feature)
    .filter((f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Line);
}

/** 1 つの操作を当て、操作ごとの性質を確かめて、次の記録を返す。 */
function applyOp(root: DomainProject, op: Op, label: string): DomainProject {
  const before = serialize(root);
  const features = shapeFeatures(root);

  if (op.kind === 'unshare') {
    const shared = [...citers(root)].filter(([, owners]) => owners.length >= 2);
    const entry = nth(shared, op.v);
    if (entry === undefined) return root;
    const [vid, owners] = entry;
    const owner = nth(owners, op.o)!;
    const res = unshare(root, vid, owner);
    expect(serialize(root), `${label}: 共有解除が入力を書き換えた`).toEqual(before);
    if (res === null) return root;
    const [created] = res.created;
    expect(res.created, `${label}: 共有解除は頂点を 1 つだけ作る`).toHaveLength(1);
    if (created === undefined) return res.root;
    const after = citers(res.root);
    // 持ち主だけが新しい頂点を参照し、ほかは元の頂点を参照したままになる。参照回数の合計は
    // 変わらない。
    expect(after.get(created), `${label}: 新しい頂点を持ち主だけが引く`).toEqual([owner]);
    expect((after.get(vid) ?? []).length + 1, `${label}: 共有解除で引く回数が変わった`).toBe(owners.length);
    expect(after.get(vid) ?? [], `${label}: 持ち主が元の頂点を引いたまま`).not.toContain(owner);
    const coords = coordinates(res.root);
    expect(coords.get(created), `${label}: 新しい頂点が元と同じ座標でない`).toEqual(coords.get(vid));
    checkInvariants(res.root, `${label} (共有解除)`);
    // 新しい頂点を動かしても、元の頂点は動かない。
    if (op.dx === 0 && op.dy === 0) return res.root;
    const from = coords.get(created)!;
    const moved = moveVertex(res.root, owner, created, createCoordinate(from.lon + op.dx, from.lat + op.dy));
    if (moved === REFUSED) return res.root;
    expect(coordinates(moved).get(vid), `${label}: 解除した頂点を動かすと元の頂点も動いた`).toEqual(coords.get(vid));
    return moved;
  }

  const feature = nth(features, op.f);
  if (feature === undefined) return root;
  const ids = [...new Set(citedIds(feature))];
  const vid = nth(ids, op.v);
  if (vid === undefined) return root;
  const coords = coordinates(root);
  const at = coords.get(vid)!;

  if (op.kind === 'noopMove') {
    const next = moveVertex(root, feature.id, vid, at);
    expect(serialize(root), `${label}: 確定が入力を書き換えた`).toEqual(before);
    if (next === REFUSED) return root;
    expect(coordinates(next), `${label}: その場への移動で座標が変わった`).toEqual(coords);
    expect(citers(next), `${label}: その場への移動で引く頂点が変わった`).toEqual(citers(root));
    return next;
  }

  if (op.kind === 'move' || op.kind === 'moveBack') {
    const to = createCoordinate(at.lon + op.dx, at.lat + op.dy);
    const next = moveVertex(root, feature.id, vid, to);
    expect(serialize(root), `${label}: 確定が入力を書き換えた`).toEqual(before);
    if (next === REFUSED) return root;
    // 共有頂点を動かすと、引いている地物の全部が付いて来る（体は 1 つ）。
    expect(coordinates(next).get(vid), `${label}: 動かした頂点の座標`).toEqual(to);
    if (op.kind === 'move') return next;
    checkInvariants(next, `${label} (動かした後)`);
    const back = moveVertex(next, feature.id, vid, at);
    if (back === REFUSED) return next;
    expect(coordinates(back), `${label}: 動かして戻すと座標が元に戻らない`).toEqual(coords);
    expect(citers(back), `${label}: 動かして戻すと引く頂点が元に戻らない`).toEqual(citers(root));
    return back;
  }

  // 吸着: 同じ種類（面情報どうし・線情報どうし）の別の頂点へ。
  const sameKind = features.filter((f) => f.kind === feature.kind);
  const targetFeature = nth(sameKind, op.g)!;
  const target = nth([...new Set(citedIds(targetFeature))], op.w);
  if (target === undefined || target === vid) return root;
  const next = snapVertex(root, feature.id, vid, target);
  expect(serialize(root), `${label}: 確定が入力を書き換えた`).toEqual(before);
  const sameContainer = idLists(feature).some((list) => list.includes(vid) && list.includes(target));
  if (sameContainer) {
    // FR-32: 同じ輪・同じ線の 2 頂点は共有にしない。
    expect(next, `${label}: 同じ輪か線の 2 頂点の吸着を通した`).toBe(REFUSED);
    return root;
  }
  if (next === REFUSED) return root;
  // つかんだ頂点を参照していた地物は、どれも吸着先を参照するようになり、つかんだ頂点はどの
  // 地物からも参照されなくなる。
  const beforeCiters = citers(root).get(vid) ?? [];
  const afterCiters = citers(next);
  expect(afterCiters.has(vid), `${label}: 吸着の後も掴んだ頂点が残る`).toBe(false);
  for (const fid of beforeCiters) {
    expect(afterCiters.get(target) ?? [], `${label}: ${fid} が吸着先を引かない`).toContain(fid);
  }
  return next;
}

describe('共有頂点の性質（今の作りの入口: 確定・検査・共有解除）', () => {
  it('元の記録が性質を満たす', () => {
    checkInvariants(baseProject(), 'base');
  });

  it('移動・吸着・共有解除のランダムな列で、操作のたびに性質が保たれる', () => {
    const done: Record<Op['kind'], number> = { move: 0, moveBack: 0, noopMove: 0, snap: 0, unshare: 0 };
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 12 }), (ops) => {
        let root = baseProject();
        ops.forEach((op, i) => {
          const label = `#${String(i)} ${JSON.stringify(op)}`;
          const next = applyOp(root, op, label);
          if (next !== root) done[op.kind] += 1;
          root = next;
          checkInvariants(root, label);
        });
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
    // どの操作も、断られてばかりではない。下限は種を +0〜+20 でずらして測った
    // 最小回数の半分（最小が20回未満の操作は0にする）。
    const atLeast: Record<Op['kind'], number> = {
      move: 69, moveBack: 60, noopMove: 61, snap: 28, unshare: 61,
    };
    for (const kind of Object.keys(atLeast) as Op['kind'][]) {
      expect(done[kind], kind).toBeGreaterThanOrEqual(atLeast[kind]);
    }
  });
});

