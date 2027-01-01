// Hierarchy / parent / aggregate / affiliation.
//
// Varied decorative existence periods (attributes.startYear / endYear) only prove
// that they never gate anything (B135: the feature set IS the time slice,
// decorative years are never read).
//
// PERMANENT ASSET: the assertions encode the SPEC and must never be weakened to
// paint a broken behaviour green. A counter-example is a finding, not a reason
// to relax a check.
//
// 検査の本体は hierarchy-parent-aggregate-affiliation.property.test.ts と hierarchy-parent-aggregate-affiliation-N.property.test.ts に割ってある。
// vitest はファイル単位でしか並列に分配しないので、1 本に詰めると全件の待ち時間がその 1 本で決まる。
// ここには各ファイルが共有する生成器・補助だけを置く。

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { expect } from '../../test-support/fast-expect';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { union, isOk } from '../geometry/boolean-ops';
import { type GeoMultiPolygon } from '../geometry/types';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { derivedDepth, derivedDepths, DEPTH_UNDEFINED } from '../hierarchy/depth';
import { resolveFeatureArea } from '../hierarchy/resolve-shape';
import { areasEqualWithinTolerance } from '../hierarchy/fixtures-area-equality';
import { HIERARCHY_VIOLATION, validateHierarchy } from '../hierarchy/validate';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';
import { buildAffiliationProposalForTargets, type AffiliationProposal, type ProposalResult } from '../affiliation/proposal';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../affiliation/decision';
import { EMPTY_COMMAND_RESULT, createStateSwapCommand, type Command } from '../command/index';
import { AFFILIATION_REJECT, isLegalNewParent } from '../affiliation/candidates';
import { createIdGeneratorState } from '../id-generator';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { applyPastEdit, changeStart, createAnchorEntry, deleteAnchor, normalizeSeries, resolveAt, setEnd, validateSeries, type AnchorSeries } from '../anchor-series';
import { standingInSlice } from '../hierarchy/existence';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

/**
 * 所属変更の提案を確定した後の、その年に存在する地物（1 つの年だけの世界における確定後の状態）。提案の次の状態には、
 * 下位領域を全て失った集約地物の記録が残る（その年に存在しないことは読み取り側が判定する。問 2）。1 つの年だけの
 * 世界では、その集約地物はどの年にも存在しないため、確定処理で記録ごと削除される。
 */
export function committedFeatures(proposal: AffiliationProposal): readonly Feature[] {
  return standingInSlice(proposal.nextFeatures);
}

/** 提案後の状態に記録は残るが、その年に存在しない集約地物（下位領域を全て失ったものと、その上位領域）。 */
export function vacatedIds(proposal: AffiliationProposal): readonly FeatureId[] {
  const standing = new Set(committedFeatures(proposal).map((f) => f.id));
  return proposal.nextFeatures.flatMap((f) => (standing.has(f.id) ? [] : [f.id]));
}

/** 変わって残る地物のうち、確定の後もその年に存在するもの。 */
export function survivedIds(proposal: AffiliationProposal): readonly FeatureId[] {
  const standing = new Set(committedFeatures(proposal).map((f) => f.id));
  return proposal.survivedTouchedIds.filter((id) => standing.has(id));
}

export const SEED = fcSeed(25001);
// §5..§8用。seed 25001の走行をなぞらないよう分けた。
export const SEED2 = fcSeed(25002);
// §9..§12用。§1..§8と重ならない3つ目のseed。
export const SEED3 = fcSeed(25003);
export const COLOR = createColorInfo(true, '#0a141e', '#283c50', '#5a6e82');
export const CAL = getCalendar('gregorian');

export interface RootSpec {
  readonly childCount: number;
  /** existence period of the whole sub-tree (closed [start,end]). */
  readonly start: number;
  readonly end: number;
}

export interface ModelState {
  features: Feature[];
  vertices: Vertex[];
}

export function emptyState(): ModelState {
  return { features: [], vertices: [] };
}

export function store(s: ModelState): VertexStore {
  return createVertexStore(s.vertices);
}

export function buildForestFromSpecs(specs: readonly RootSpec[]): ModelState {
  const s = emptyState();
  let n = 0;
  specs.forEach((spec, rootIdx) => {
    const baseY = rootIdx * 1000; // disjoint spatial bands.
    n += 1;
    const aggId = asFeatureId(`f-agg-${n}`);
    for (let c = 0; c < spec.childCount; c += 1) {
      n += 1;
      const suffix = `leaf-${n}`;
      const x = c * 10;
      const corners = [
        createCoordinate(x, baseY),
        createCoordinate(x + 10, baseY),
        createCoordinate(x + 10, baseY + 10),
        createCoordinate(x, baseY + 10),
      ];
      const verts = corners.map((cc, i) =>
        createVertex(asVertexId(`v-${suffix}-${i}`), cc),
      );
      s.vertices.push(...verts);
      const ring = createTerritoryRing(
        asRingId(`r-${suffix}`),
        verts.map((v) => v.id),
      );
      const fid = asFeatureId(`f-${suffix}`);
      s.features.push(
        createLeafFeature(
          fid,
          createBasicAttributes(suffix, spec.start, spec.end),
          COLOR,
          createShape([ring]),
          { parentId: aggId },
        ),
      );
    }
    s.features.push(
      createAggregateFeature(
        aggId,
        createBasicAttributes(`agg-${n}`, spec.start, spec.end),
        COLOR,
      ),
    );
  });
  return s;
}

export const rootSpecArb: fc.Arbitrary<RootSpec> = fc
  .record({
    childCount: fc.integer({ min: 1, max: 4 }),
    start: fc.integer({ min: -50, max: 50 }),
    span: fc.integer({ min: 1, max: 60 }),
  })
  .map(({ childCount, start, span }) => ({ childCount, start, end: start + span }));

export function validForestArb(): fc.Arbitrary<ModelState> {
  return fc
    .array(rootSpecArb, { minLength: 1, maxLength: 4 })
    .map((specs) => buildForestFromSpecs(specs));
}

export function allCoordsFinite(mp: GeoMultiPolygon): boolean {
  for (const poly of mp) {
    for (const ring of poly) {
      for (const c of ring) {
        if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) return false;
      }
    }
  }
  return true;
}

export function unionAll(areas: readonly GeoMultiPolygon[]): GeoMultiPolygon | undefined {
  let acc: GeoMultiPolygon = [];
  for (const a of areas) {
    const m = union(acc, a);
    if (!isOk(m)) return undefined;
    acc = m.result;
  }
  return acc;
}

export function assertFeatureSetInvariants(
  features: readonly Feature[],
  vstore: VertexStore,
): void {
  const forest = buildForest(features);

  const v = validateHierarchy(features, { vertexStore: vstore });
  const badKinds = [
    HIERARCHY_VIOLATION.Cycle,
    HIERARCHY_VIOLATION.DanglingParent,
    HIERARCHY_VIOLATION.DuplicateId,
    HIERARCHY_VIOLATION.AggregateShapeMismatch,
    HIERARCHY_VIOLATION.ShapeUnresolved,
  ];
  for (const kind of badKinds) {
    const hits = v.violations.filter((x) => x.kind === kind);
    expect(hits, `unexpected ${kind}: ${JSON.stringify(hits)}`).toHaveLength(0);
  }

  const depths = derivedDepths(forest);
  for (const f of features) {
    const d = derivedDepth(forest, f.id);
    expect(d, `DEPTH_UNDEFINED for ${f.id}`).not.toBe(DEPTH_UNDEFINED);
    expect(depths.get(f.id)).toBe(d);
    if (f.parentId === undefined) {
      expect(d).toBe(0);
    } else {
      expect(forest.byId.has(f.parentId), `dangling parent on ${f.id}`).toBe(true);
      expect(d).toBe(derivedDepth(forest, f.parentId) + 1);
    }

    const res = resolveFeatureArea(forest, vstore, f.id);
    expect(res.status, `resolve failed for ${f.id}`).toBe('ok');
    if (res.status !== 'ok') continue;
    expect(allCoordsFinite(res.area), `non-finite coord in ${f.id}`).toBe(true);

    const childIds = directChildIds(forest, f.id);
    if (childIds.length > 0) {
      const childAreas: GeoMultiPolygon[] = [];
      let ok = true;
      for (const cid of childIds) {
        const cres = resolveFeatureArea(forest, vstore, cid);
        if (cres.status !== 'ok') {
          ok = false;
          break;
        }
        childAreas.push(cres.area);
      }
      expect(ok, `child resolve failed under ${f.id}`).toBe(true);
      const u = unionAll(childAreas);
      expect(u, `union failed under ${f.id}`).toBeDefined();
      if (u !== undefined) {
        expect(
          areasEqualWithinTolerance(res.area, u),
          `派生集約≠子の和 on ${f.id}`,
        ).toBe(true);
      }
      // aggregate that HAS children must be a structural aggregate (FR-35).
      expect(f.kind, `feature ${f.id} has children but is not aggregate`).toBe('aggregate');
    }
  }
}

export function featuresEqual(a: readonly Feature[], b: readonly Feature[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const fa = a[i]!;
    const fb = b[i]!;
    if (fa.kind !== fb.kind) return false;
    if (fa.id !== fb.id) return false;
    if (fa.parentId !== fb.parentId) return false;
    if (fa.attributes.startYear !== fb.attributes.startYear) return false;
    if (fa.attributes.endYear !== fb.attributes.endYear) return false;
    if (fa.kind === 'leaf' && fb.kind === 'leaf') {
      if (fa.shape.rings.length !== fb.shape.rings.length) return false;
    }
  }
  return true;
}

export type AffCmd =
  | { readonly t: 'existing'; readonly targetWhich: number; readonly parentWhich: number }
  | { readonly t: 'none'; readonly targetWhich: number }
  | { readonly t: 'createNewTop'; readonly targetWhich: number }
  | { readonly t: 'createUnderExisting'; readonly targetWhich: number; readonly topWhich: number }
  | { readonly t: 'createDeep'; readonly targetWhich: number }
  | { readonly t: 'federate'; readonly aWhich: number; readonly bWhich: number; readonly cWhich: number };

export const affCmdArb: fc.Arbitrary<AffCmd> = fc.oneof(
  fc.record({ t: fc.constant<'existing'>('existing'), targetWhich: fc.nat(), parentWhich: fc.nat() }),
  fc.record({ t: fc.constant<'none'>('none'), targetWhich: fc.nat() }),
  fc.record({ t: fc.constant<'createNewTop'>('createNewTop'), targetWhich: fc.nat() }),
  fc.record({
    t: fc.constant<'createUnderExisting'>('createUnderExisting'),
    targetWhich: fc.nat(),
    topWhich: fc.nat(),
  }),
  fc.record({ t: fc.constant<'createDeep'>('createDeep'), targetWhich: fc.nat() }),
  fc.record({
    t: fc.constant<'federate'>('federate'),
    aWhich: fc.nat(),
    bWhich: fc.nat(),
    cWhich: fc.nat(),
  }),
);

export interface AffState {
  features: readonly Feature[];
  store: VertexStore;
  idCounter: number;
}

/**
 * FR-37: a committed affiliation may mint NEW vertices for an auto-generated 直轄領 末端地物
 * (when a 形状持ち末端 gains children). Merge them into the running store so the committed
 * state (including the direct domain) resolves; a plain reparent carries none (identity).
 */
export function storeWithProposalVertices(
  base: VertexStore,
  proposal: AffiliationProposal,
): VertexStore {
  if (proposal.newVertices.length === 0) return base;
  return createVertexStore([...base.byId.values(), ...proposal.newVertices]);
}

export function makeNow(start: number): () => number {
  let t = start;
  return () => {
    t += 1;
    return t;
  };
}

export function pick<T>(arr: readonly T[], n: number): T | undefined {
  if (arr.length === 0) return undefined;
  return arr[n % arr.length];
}

/**
 * 所属変更の確定処理を、アプリの確定（`ui/consistency-command.ts` の `makeCommand`）と同じ「状態を丸ごと入れ
 * 替える 1 手」のコマンド（`createStateSwapCommand`）で包む。確定・やり直しでは編集案の結果にし、取り消しでは
 * 確定前の地物の集合へ戻す。このテストでは結果の通知を使わないので、結果は空にする。
 */
export function affiliationSwapCommand(
  baseline: readonly Feature[],
  proposal: AffiliationProposal,
): Command<readonly Feature[]> {
  return createStateSwapCommand('affiliation', baseline, committedFeatures(proposal), EMPTY_COMMAND_RESULT);
}

/** Build + apply ONE real affiliation command. undefined = rejected / N/A, a legitimate outcome. */
export function applyAffCmd(
  st: AffState,
  cmd: AffCmd,
): { next: AffState; proposal: AffiliationProposal; baseline: readonly Feature[] } | undefined {
  const features = st.features;
  const idState = createIdGeneratorState(0, st.idCounter);
  const now = makeNow(st.idCounter * 100 + 1);
  const opts = { idState, now, vertexStore: st.store };
  const allIds = features.map((f) => f.id);

  let result: ProposalResult;
  switch (cmd.t) {
    case 'existing': {
      const target = pick(allIds, cmd.targetWhich);
      const parent = pick(allIds, cmd.parentWhich);
      if (target === undefined || parent === undefined) return undefined;
      result = buildAffiliationProposalForTargets(features, [target], parentExisting(parent), opts);
      break;
    }
    case 'none': {
      const target = pick(allIds, cmd.targetWhich);
      if (target === undefined) return undefined;
      result = buildAffiliationProposalForTargets(features, [target], parentNone, opts);
      break;
    }
    case 'createNewTop': {
      const target = pick(allIds, cmd.targetWhich);
      if (target === undefined) return undefined;
      result = buildAffiliationProposalForTargets(
        features,
        [target],
        parentCreate({ name: 'new-top' }, parentNone),
        opts,
      );
      break;
    }
    case 'createUnderExisting': {
      const target = pick(allIds, cmd.targetWhich);
      const top = pick(allIds, cmd.topWhich);
      if (target === undefined || top === undefined) return undefined;
      result = buildAffiliationProposalForTargets(
        features,
        [target],
        parentCreate({ name: 'mid' }, parentExisting(top)),
        opts,
      );
      break;
    }
    case 'createDeep': {
      // 2-level intermediate stack at once (FR-47 後付け挿入).
      const target = pick(allIds, cmd.targetWhich);
      if (target === undefined) return undefined;
      const decision: ParentDecision = parentCreate(
        { name: 'mid-low' },
        parentCreate({ name: 'mid-high' }, parentNone),
      );
      result = buildAffiliationProposalForTargets(features, [target], decision, opts);
      break;
    }
    case 'federate': {
      const a = pick(allIds, cmd.aWhich);
      const b = pick(allIds, cmd.bWhich);
      const c = pick(allIds, cmd.cWhich);
      const targets = [...new Set([a, b, c].filter((x): x is FeatureId => x !== undefined))];
      if (targets.length < 2) return undefined;
      result = buildAffiliationProposalForTargets(
        features,
        targets,
        parentCreate({ name: 'federation' }, parentNone),
        opts,
      );
      break;
    }
  }

  if (result.status !== 'proposal') return undefined;
  const proposal = result.proposal;
  const next: AffState = {
    features: committedFeatures(proposal),
    store: storeWithProposalVertices(st.store, proposal),
    idCounter: proposal.idState.counter + 1,
  };
  return { next, proposal, baseline: features };
}

export function snapshotEntry(features: readonly Feature[], vstore: VertexStore, idx: number) {
  const snap = createAnchorSnapshot(features, vstore);
  const anchor = createAnchor(asAnchorId(`a-${idx}`), snap);
  return createAnchorEntry(anchor, timePointYear(idx * 10), null);
}

export function assertAscendingUnique(series: AnchorSeries): void {
  const res = validateSeries(series, CAL);
  expect(res.ok, `series invalid: ${JSON.stringify(res)}`).toBe(true);
  // Defensive: explicit ascending + unique-id checks (do not trust ok alone).
  const ids = new Set<string>();
  let prevStartYear: number | undefined;
  for (const e of series.entries) {
    expect(ids.has(e.anchor.id), `dup anchor id ${e.anchor.id}`).toBe(false);
    ids.add(e.anchor.id);
    const y = e.start.year;
    if (prevStartYear !== undefined) {
      expect(y, 'starts not strictly ascending').toBeGreaterThan(prevStartYear);
    }
    prevStartYear = y;
  }
}

export interface HetRootSpec {
  readonly childPeriods: readonly { readonly start: number; readonly end: number }[];
}

export function buildHetForest(specs: readonly HetRootSpec[]): ModelState {
  const s = emptyState();
  let n = 0;
  specs.forEach((spec, rootIdx) => {
    const baseY = rootIdx * 1000;
    n += 1;
    const aggId = asFeatureId(`h-agg-${n}`);
    let envStart = Number.POSITIVE_INFINITY;
    let envEnd = Number.NEGATIVE_INFINITY;
    spec.childPeriods.forEach((p, c) => {
      n += 1;
      const suffix = `h-leaf-${n}`;
      const x = c * 10;
      const corners = [
        createCoordinate(x, baseY),
        createCoordinate(x + 10, baseY),
        createCoordinate(x + 10, baseY + 10),
        createCoordinate(x, baseY + 10),
      ];
      const verts = corners.map((cc, i) => createVertex(asVertexId(`hv-${suffix}-${i}`), cc));
      s.vertices.push(...verts);
      const ring = createTerritoryRing(
        asRingId(`hr-${suffix}`),
        verts.map((v) => v.id),
      );
      const fid = asFeatureId(`hf-${suffix}`);
      envStart = Math.min(envStart, p.start);
      envEnd = Math.max(envEnd, p.end);
      s.features.push(
        createLeafFeature(
          fid,
          createBasicAttributes(suffix, p.start, p.end),
          COLOR,
          createShape([ring]),
          { parentId: aggId },
        ),
      );
    });
    s.features.push(
      createAggregateFeature(
        aggId,
        createBasicAttributes(`h-agg-${n}`, envStart, envEnd),
        COLOR,
      ),
    );
  });
  return s;
}

export const hetChildPeriodArb: fc.Arbitrary<{ start: number; end: number }> = fc
  .record({ start: fc.integer({ min: -80, max: 80 }), span: fc.integer({ min: 1, max: 40 }) })
  .map(({ start, span }) => ({ start, end: start + span }));

export const hetRootSpecArb: fc.Arbitrary<HetRootSpec> = fc
  .array(hetChildPeriodArb, { minLength: 1, maxLength: 4 })
  .map((childPeriods) => ({ childPeriods }));

export function hetForestArb(): fc.Arbitrary<ModelState> {
  return fc
    .array(hetRootSpecArb, { minLength: 1, maxLength: 4 })
    .map((specs) => buildHetForest(specs));
}

export type AffCmd2 =
  | AffCmd
  | { readonly t: 'createDeepUnderExisting'; readonly targetWhich: number; readonly topWhich: number }
  | {
      readonly t: 'federate4';
      readonly aWhich: number;
      readonly bWhich: number;
      readonly cWhich: number;
      readonly dWhich: number;
    };

export const affCmd2Arb: fc.Arbitrary<AffCmd2> = fc.oneof(
  affCmdArb,
  fc.record({
    t: fc.constant<'createDeepUnderExisting'>('createDeepUnderExisting'),
    targetWhich: fc.nat(),
    topWhich: fc.nat(),
  }),
  fc.record({
    t: fc.constant<'federate4'>('federate4'),
    aWhich: fc.nat(),
    bWhich: fc.nat(),
    cWhich: fc.nat(),
    dWhich: fc.nat(),
  }),
);

export function applyAffCmd2(
  st: AffState,
  cmd: AffCmd2,
): { next: AffState; proposal: AffiliationProposal; baseline: readonly Feature[] } | undefined {
  if (cmd.t === 'createDeepUnderExisting') {
    const features = st.features;
    const allIds = features.map((f) => f.id);
    const target = pick(allIds, cmd.targetWhich);
    const top = pick(allIds, cmd.topWhich);
    if (target === undefined || top === undefined) return undefined;
    const idState = createIdGeneratorState(0, st.idCounter);
    const decision: ParentDecision = parentCreate(
      { name: 'deep-low' },
      parentCreate({ name: 'deep-high' }, parentExisting(top)),
    );
    const result = buildAffiliationProposalForTargets(features, [target], decision, {
      idState,
      now: makeNow(st.idCounter * 100 + 1),
      vertexStore: st.store,
    });
    if (result.status !== 'proposal') return undefined;
    const proposal = result.proposal;
    return {
      next: {
        features: committedFeatures(proposal),
        store: storeWithProposalVertices(st.store, proposal),
        idCounter: proposal.idState.counter + 1,
      },
      proposal,
      baseline: features,
    };
  }
  if (cmd.t === 'federate4') {
    const features = st.features;
    const allIds = features.map((f) => f.id);
    const targets = [
      ...new Set(
        [cmd.aWhich, cmd.bWhich, cmd.cWhich, cmd.dWhich]
          .map((w) => pick(allIds, w))
          .filter((x): x is FeatureId => x !== undefined),
      ),
    ];
    if (targets.length < 2) return undefined;
    const idState = createIdGeneratorState(0, st.idCounter);
    const result = buildAffiliationProposalForTargets(
      features,
      targets,
      parentCreate({ name: 'federation4' }, parentNone),
      { idState, now: makeNow(st.idCounter * 100 + 1), vertexStore: st.store },
    );
    if (result.status !== 'proposal') return undefined;
    const proposal = result.proposal;
    return {
      next: {
        features: committedFeatures(proposal),
        store: storeWithProposalVertices(st.store, proposal),
        idCounter: proposal.idState.counter + 1,
      },
      proposal,
      baseline: features,
    };
  }
  return applyAffCmd(st, cmd);
}

export type SeriesOp =
  | { readonly t: 'append' }
  | { readonly t: 'changeStart'; readonly which: number; readonly year: number }
  | { readonly t: 'setEnd'; readonly which: number; readonly year: number | null }
  | { readonly t: 'delete'; readonly which: number };

export const seriesOpArb: fc.Arbitrary<SeriesOp> = fc.oneof(
  fc.record({ t: fc.constant<'append'>('append') }),
  fc.record({ t: fc.constant<'changeStart'>('changeStart'), which: fc.nat(), year: fc.integer({ min: -500, max: 500 }) }),
  fc.record({
    t: fc.constant<'setEnd'>('setEnd'),
    which: fc.nat(),
    year: fc.option(fc.integer({ min: -500, max: 500 }), { nil: null }),
  }),
  fc.record({ t: fc.constant<'delete'>('delete'), which: fc.nat() }),
);

// §9. PICKER ⇔ CONFIRM single-source (教訓 5.26). A listed candidate may still
// fail post-commit hierarchy validation (a separate concern); only a
// candidate-predicate rejection is a disagreement.

export const CANDIDATE_REJECTS = new Set<string>([
  AFFILIATION_REJECT.SameFeature,
  AFFILIATION_REJECT.Cycle,
  // Point/line parents never occur in these models; ParentKind is listed for
  // set-faithfulness to the predicate.
  AFFILIATION_REJECT.ParentKind,
]);

// §13..§17用。§1..§12と重ならないseed（SEED4）。

export const SEED4 = fcSeed(25004);

export interface DeepRootSpec {
  readonly subAggCount: number;
  readonly leafCount: number;
  readonly start: number;
  readonly end: number;
}

export function buildDeepForest(specs: readonly DeepRootSpec[]): ModelState {
  const s = emptyState();
  let n = 0;
  specs.forEach((spec, rootIdx) => {
    const baseY = rootIdx * 1000;
    n += 1;
    const grandId = asFeatureId(`d-grand-${n}`);
    for (let sa = 0; sa < spec.subAggCount; sa += 1) {
      n += 1;
      const subId = asFeatureId(`d-sub-${n}`);
      // each sub-aggregate occupies its own x-band so sub-aggregate footprints
      // are disjoint (gapless within, disjoint between) — keeps 派生集約=子の和
      // unambiguous at the grandparent.
      const subBaseX = sa * 1000;
      for (let c = 0; c < spec.leafCount; c += 1) {
        n += 1;
        const suffix = `d-leaf-${n}`;
        const x = subBaseX + c * 10;
        const corners = [
          createCoordinate(x, baseY),
          createCoordinate(x + 10, baseY),
          createCoordinate(x + 10, baseY + 10),
          createCoordinate(x, baseY + 10),
        ];
        const verts = corners.map((cc, i) => createVertex(asVertexId(`dv-${suffix}-${i}`), cc));
        s.vertices.push(...verts);
        const ring = createTerritoryRing(
          asRingId(`dr-${suffix}`),
          verts.map((v) => v.id),
        );
        const fid = asFeatureId(`df-${suffix}`);
        s.features.push(
          createLeafFeature(
            fid,
            createBasicAttributes(suffix, spec.start, spec.end),
            COLOR,
            createShape([ring]),
            { parentId: subId },
          ),
        );
      }
      s.features.push(
        createAggregateFeature(
          subId,
          createBasicAttributes(`d-sub-${n}`, spec.start, spec.end),
          COLOR,
          { parentId: grandId },
        ),
      );
    }
    s.features.push(
      createAggregateFeature(
        grandId,
        createBasicAttributes(`d-grand-${n}`, spec.start, spec.end),
        COLOR,
      ),
    );
  });
  return s;
}

export const deepRootSpecArb: fc.Arbitrary<DeepRootSpec> = fc
  .record({
    subAggCount: fc.integer({ min: 1, max: 3 }),
    leafCount: fc.integer({ min: 1, max: 3 }),
    start: fc.integer({ min: -40, max: 40 }),
    span: fc.integer({ min: 1, max: 50 }),
  })
  .map(({ subAggCount, leafCount, start, span }) => ({
    subAggCount,
    leafCount,
    start,
    end: start + span,
  }));

export function deepForestArb(): fc.Arbitrary<ModelState> {
  return fc
    .array(deepRootSpecArb, { minLength: 1, maxLength: 3 })
    .map((specs) => buildDeepForest(specs));
}

export function descendantLeaves(features: readonly Feature[], id: FeatureId): Set<FeatureId> {
  const forest = buildForest(features);
  const out = new Set<FeatureId>();
  const walk = (cur: FeatureId): void => {
    const kids = directChildIds(forest, cur);
    if (kids.length === 0) {
      out.add(cur);
      return;
    }
    for (const k of kids) walk(k);
  };
  walk(id);
  return out;
}

/** All transitive descendant ids (leaves AND intermediates) of `id`. */
export function descendantIds(features: readonly Feature[], id: FeatureId): Set<FeatureId> {
  const forest = buildForest(features);
  const out = new Set<FeatureId>();
  const walk = (cur: FeatureId): void => {
    for (const k of directChildIds(forest, cur)) {
      out.add(k);
      walk(k);
    }
  };
  walk(id);
  return out;
}

// §14: a whole command SEQUENCE rewinds to the baseline. This catches an undo
// that is individually correct but not composable (baseline captured by
// reference and mutated, id-state leakage across ops).

export interface StackFrame {
  readonly command: Command<readonly Feature[]>;
  readonly preState: readonly Feature[];
  readonly postState: readonly Feature[];
}

// §18: fast-check STATEFUL model (fc.commands + fc.modelRun), seed 35002
// outside the prior seed ranges. Its own length/shrinking strategy walks
// orderings the hand-rolled folds never reach and shrinks counter-examples
// to a minimal failing command list.

export const SEED5 = fcSeed(35002);

export interface MixedRootSpec {
  readonly deep: boolean; // true => grand→sub→leaves; false => agg→leaves.
  readonly subCount: number; // sub-aggregates (deep) — ignored when flat.
  readonly leafCount: number;
  readonly start: number;
  readonly end: number;
}

export function buildMixedForest(specs: readonly MixedRootSpec[]): ModelState {
  const s = emptyState();
  let n = 0;
  const pushLeaf = (
    parentId: FeatureId,
    baseY: number,
    baseX: number,
    c: number,
    start: number,
    end: number,
  ): FeatureId => {
    n += 1;
    const suffix = `m-leaf-${n}`;
    const x = baseX + c * 10;
    const corners = [
      createCoordinate(x, baseY),
      createCoordinate(x + 10, baseY),
      createCoordinate(x + 10, baseY + 10),
      createCoordinate(x, baseY + 10),
    ];
    const verts = corners.map((cc, i) => createVertex(asVertexId(`mv-${suffix}-${i}`), cc));
    s.vertices.push(...verts);
    const ring = createTerritoryRing(asRingId(`mr-${suffix}`), verts.map((v) => v.id));
    const fid = asFeatureId(`mf-${suffix}`);
    s.features.push(
      createLeafFeature(
        fid,
        createBasicAttributes(suffix, start, end),
        COLOR,
        createShape([ring]),
        { parentId },
      ),
    );
    return fid;
  };

  specs.forEach((spec, rootIdx) => {
    const baseY = rootIdx * 1000;
    n += 1;
    const rootId = asFeatureId(`m-root-${n}`);
    if (!spec.deep) {
      for (let c = 0; c < spec.leafCount; c += 1) {
        pushLeaf(rootId, baseY, 0, c, spec.start, spec.end);
      }
      s.features.push(
        createAggregateFeature(
          rootId,
          createBasicAttributes(`m-root-${n}`, spec.start, spec.end),
          COLOR,
        ),
      );
      return;
    }
    for (let sa = 0; sa < spec.subCount; sa += 1) {
      n += 1;
      const subId = asFeatureId(`m-sub-${n}`);
      for (let c = 0; c < spec.leafCount; c += 1) {
        pushLeaf(subId, baseY, sa * 1000, c, spec.start, spec.end);
      }
      s.features.push(
        createAggregateFeature(
          subId,
          createBasicAttributes(`m-sub-${n}`, spec.start, spec.end),
          COLOR,
          { parentId: rootId },
        ),
      );
    }
    s.features.push(
      createAggregateFeature(
        rootId,
        createBasicAttributes(`m-root-${n}`, spec.start, spec.end),
        COLOR,
      ),
    );
  });
  return s;
}

export const mixedRootSpecArb: fc.Arbitrary<MixedRootSpec> = fc
  .record({
    deep: fc.boolean(),
    subCount: fc.integer({ min: 1, max: 3 }),
    leafCount: fc.integer({ min: 1, max: 3 }),
    start: fc.integer({ min: -60, max: 60 }),
    span: fc.integer({ min: 1, max: 45 }),
  })
  .map(({ deep, subCount, leafCount, start, span }) => ({
    deep,
    subCount,
    leafCount,
    start,
    end: start + span,
  }));

export function mixedForestArb(): fc.Arbitrary<ModelState> {
  return fc
    .array(mixedRootSpecArb, { minLength: 1, maxLength: 4 })
    .map((specs) => buildMixedForest(specs));
}

/** 操作の列に模型は要らない（確かめは `StatefulSut` の側がする）。 */
export type NoModel = Record<string, never>;

export class StatefulSut {
  state: AffState;
  series: AnchorSeries;
  private snapIdx = 1;
  /** committed commands count — used to throttle the (expensive) save∘load. */
  committed = 0;

  constructor(initial: ModelState) {
    this.state = {
      features: [...initial.features],
      store: store(initial),
      idCounter: 50000,
    };
    this.series = normalizeSeries([snapshotEntry(this.state.features, this.state.store, 0)], CAL);
  }

  commitAndCheck(
    applied: { next: AffState; proposal: AffiliationProposal; baseline: readonly Feature[] } | undefined,
  ): void {
    if (applied === undefined) return;

    assertFeatureSetInvariants(applied.next.features, applied.next.store);

    const present = new Set(applied.next.features.map((f) => f.id));
    for (const id of survivedIds(applied.proposal)) {
      expect(present.has(id), `survivedTouched ${id} missing`).toBe(true);
    }
    for (const id of applied.proposal.createdIds) {
      expect(present.has(id), `created ${id} missing`).toBe(true);
    }
    for (const id of vacatedIds(applied.proposal)) {
      expect(present.has(id), `deleted ${id} still present`).toBe(false);
    }
    const baselineIds = new Set(applied.baseline.map((f) => f.id));
    const del = new Set(vacatedIds(applied.proposal));
    for (const id of applied.proposal.createdIds) {
      expect(baselineIds.has(id), `created ${id} collides with existing`).toBe(false);
      expect(del.has(id), `created ${id} also in deletedIds`).toBe(false);
    }

    const command = affiliationSwapCommand(applied.baseline, applied.proposal);
    const exec = command.execute(applied.baseline);
    expect(
      featuresEqual(exec.state, committedFeatures(applied.proposal)),
      'execute != committedFeatures(proposal)',
    ).toBe(true);
    const undone = command.undo(exec.state);
    expect(featuresEqual(undone.state, applied.baseline), 'undo∘op != identity').toBe(true);
    const redone = command.redo(undone.state);
    expect(featuresEqual(redone.state, committedFeatures(applied.proposal)), 'op∘undo∘redo != op').toBe(
      true,
    );
    // redo must not re-mint ids (教訓 5.20).
    const reCreated = redone.state
      .filter((f) => !baselineIds.has(f.id))
      .map((f) => f.id)
      .sort();
    const origCreated = [...applied.proposal.createdIds].sort();
    expect(reCreated).toEqual(origCreated);

    this.state = applied.next;
    this.committed += 1;

    const entries = [...this.series.entries, snapshotEntry(this.state.features, this.state.store, this.snapIdx)];
    this.snapIdx += 1;
    this.series = normalizeSeries(entries, CAL);
    assertAscendingUnique(this.series);
    expect(this.series.entries.length, 'series became empty (INV-5)').toBeGreaterThan(0);

    // (5) save∘load=恒等 every 3rd commit (full check is O(features); throttle).
    if (this.committed % 3 === 0) {
      const parsed = JSON.parse(JSON.stringify(this.state.features)) as Feature[];
      expect(featuresEqual(parsed, this.state.features), 'save∘load != identity').toBe(true);
      const f0 = buildForest(this.state.features);
      const f1 = buildForest(parsed);
      for (const f of this.state.features) {
        const a = resolveFeatureArea(f0, this.state.store, f.id);
        const b = resolveFeatureArea(f1, this.state.store, f.id);
        expect(a.status).toBe(b.status);
        if (a.status === 'ok' && b.status === 'ok') {
          expect(areasEqualWithinTolerance(a.area, b.area), 'save∘load area drift').toBe(true);
        }
      }
    }
  }
}

// §18 stateful Commands: each `check` is permissive — the real pipeline
// decides legality at run time, so a rejected run leaves state unchanged.

export type SCmd = fc.Command<NoModel, StatefulSut>;

export class ExistingCmd implements SCmd {
  constructor(
    readonly targetWhich: number,
    readonly parentWhich: number,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut): void {
    const applied = applyAffCmd(s.state, {
      t: 'existing',
      targetWhich: this.targetWhich,
      parentWhich: this.parentWhich,
    });
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `existing(t=${this.targetWhich},p=${this.parentWhich})`;
  }
}

export class NoneCmd implements SCmd {
  constructor(readonly targetWhich: number) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut): void {
    const applied = applyAffCmd(s.state, { t: 'none', targetWhich: this.targetWhich });
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `none(t=${this.targetWhich})`;
  }
}

export class CreateUnderCmd implements SCmd {
  constructor(
    readonly targetWhich: number,
    readonly topWhich: number,
    readonly deep: boolean,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut): void {
    const applied = applyAffCmd2(s.state, {
      t: this.deep ? 'createDeepUnderExisting' : 'createUnderExisting',
      targetWhich: this.targetWhich,
      topWhich: this.topWhich,
    });
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `${this.deep ? 'createDeepUnder' : 'createUnder'}(t=${this.targetWhich},top=${this.topWhich})`;
  }
}

export class CreateTopCmd implements SCmd {
  constructor(
    readonly targetWhich: number,
    readonly deep: boolean,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut): void {
    const applied = applyAffCmd(s.state, {
      t: this.deep ? 'createDeep' : 'createNewTop',
      targetWhich: this.targetWhich,
    });
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `${this.deep ? 'createDeep' : 'createTop'}(t=${this.targetWhich})`;
  }
}

export class FederateCmd implements SCmd {
  constructor(
    readonly a: number,
    readonly b: number,
    readonly c: number,
    readonly d: number,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut): void {
    const applied = applyAffCmd2(s.state, {
      t: 'federate4',
      aWhich: this.a,
      bWhich: this.b,
      cWhich: this.c,
      dWhich: this.d,
    });
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `federate4(${this.a},${this.b},${this.c},${this.d})`;
  }
}

/**
 * op∘逆op as a stateful command, against the LIVE mid-sequence state — a
 * stronger setting than §3/§7, which only round-trip the pristine forest.
 */
export class ReaffiliateRoundTripCmd implements SCmd {
  constructor(
    readonly leafWhich: number,
    readonly aggWhich: number,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut): void {
    const features = s.state.features;
    const forest = buildForest(features);
    const leaves = features.filter((f) => directChildIds(forest, f.id).length === 0);
    const aggs = features.filter((f) => f.kind === 'aggregate');
    if (leaves.length === 0 || aggs.length === 0) return;
    const leaf = leaves[this.leafWhich % leaves.length]!;
    const originalParent = leaf.parentId;
    if (originalParent === undefined) return;
    const compatible = aggs.filter(
      (a) =>
        a.id !== originalParent &&
        a.id !== leaf.id &&
        a.attributes.startYear <= leaf.attributes.endYear &&
        leaf.attributes.startYear <= a.attributes.endYear,
    );
    if (compatible.length === 0) return;
    const otherAgg = compatible[this.aggWhich % compatible.length]!;

    const moved = applyAffCmd(s.state, {
      t: 'existing',
      targetWhich: features.indexOf(leaf),
      parentWhich: features.indexOf(otherAgg),
    });
    if (moved === undefined) return;
    const movedLeaf = moved.next.features.find((f) => f.id === leaf.id);
    expect(movedLeaf?.parentId, 'op did not move leaf').toBe(otherAgg.id);
    s.commitAndCheck(moved);

    const back = applyAffCmd(s.state, {
      t: 'existing',
      targetWhich: s.state.features.findIndex((f) => f.id === leaf.id),
      parentWhich: s.state.features.findIndex((f) => f.id === originalParent),
    });
    if (back === undefined) {
      // Could not move back (e.g. original parent auto-disappeared when it lost
      // its last child). That is a legitimate FR-35 outcome, not a violation of
      // op∘逆op: the precondition (original parent still exists) no longer holds.
      const origStillThere = s.state.features.some((f) => f.id === originalParent);
      // If the original parent survived, moving back MUST have been possible.
      expect(
        origStillThere,
        'op∘逆op: back-move rejected though original parent still exists',
      ).toBe(false);
      return;
    }
    const restored = back.next.features.find((f) => f.id === leaf.id);
    expect(restored?.parentId, 'op∘逆op did not restore parentId').toBe(originalParent);
    s.commitAndCheck(back);
  }
  toString(): string {
    return `roundTrip(leaf=${this.leafWhich},agg=${this.aggWhich})`;
  }
}

export const statefulCommandsArb: fc.Arbitrary<Iterable<SCmd>> = fc.commands(
  [
    fc.tuple(fc.nat(), fc.nat()).map(([t, p]) => new ExistingCmd(t, p)),
    fc.nat().map((t) => new NoneCmd(t)),
    fc.tuple(fc.nat(), fc.nat(), fc.boolean()).map(([t, top, d]) => new CreateUnderCmd(t, top, d)),
    fc.tuple(fc.nat(), fc.boolean()).map(([t, d]) => new CreateTopCmd(t, d)),
    fc
      .tuple(fc.nat(), fc.nat(), fc.nat(), fc.nat())
      .map(([a, b, c, d]) => new FederateCmd(a, b, c, d)),
    fc.tuple(fc.nat(), fc.nat()).map(([l, a]) => new ReaffiliateRoundTripCmd(l, a)),
  ],
  { maxCommands: 16 },
);

// §19: seed 35003, disjoint from §18 and prior ranges. (A) picker⇔commit,
// (B) cycle attempt and (C) de-nest run on the LIVE mid-sequence state, not
// the pristine forest (§9/§12/§16): a drift appearing only after
// auto-disappear / subtree moves would slip past §18. (D) full journal
// rewind at teardown, through the stateful generator's orderings.

export const SEED6 = fcSeed(35003);

// §19 model: flat OR deep roots, periods from a wider, partly-disjoint
// spread than mixedForestArb, so re-parent attempts straddle more cases.

export const wideRootSpecArb: fc.Arbitrary<MixedRootSpec> = fc
  .record({
    deep: fc.boolean(),
    subCount: fc.integer({ min: 1, max: 3 }),
    leafCount: fc.integer({ min: 1, max: 3 }),
    start: fc.integer({ min: -200, max: 200 }),
    span: fc.integer({ min: 1, max: 30 }),
  })
  .map(({ deep, subCount, leafCount, start, span }) => ({
    deep,
    subCount,
    leafCount,
    start,
    end: start + span,
  }));

export function wideForestArb(): fc.Arbitrary<ModelState> {
  return fc
    .array(wideRootSpecArb, { minLength: 1, maxLength: 4 })
    .map((specs) => buildMixedForest(specs));
}

export interface JournalFrame {
  readonly command: Command<readonly Feature[]>;
  readonly preState: readonly Feature[];
  readonly postState: readonly Feature[];
}

export class StatefulSut6 {
  state: AffState;
  series: AnchorSeries;
  private snapIdx = 1;
  committed = 0;
  readonly original: readonly Feature[];
  readonly journal: JournalFrame[] = [];
  /** a deterministic counter to vary the live picker probe target per commit. */
  private probeTick = 0;

  constructor(initial: ModelState) {
    this.original = [...initial.features];
    this.state = {
      features: [...initial.features],
      store: store(initial),
      idCounter: 60000,
    };
    this.series = normalizeSeries([snapshotEntry(this.state.features, this.state.store, 0)], CAL);
  }

  commitAndCheck(
    applied:
      | { next: AffState; proposal: AffiliationProposal; baseline: readonly Feature[] }
      | undefined,
  ): void {
    if (applied === undefined) return;

    assertFeatureSetInvariants(applied.next.features, applied.next.store);

    const present = new Set(applied.next.features.map((f) => f.id));
    for (const id of survivedIds(applied.proposal)) {
      expect(present.has(id), `survivedTouched ${id} missing`).toBe(true);
    }
    for (const id of applied.proposal.createdIds) {
      expect(present.has(id), `created ${id} missing`).toBe(true);
    }
    for (const id of vacatedIds(applied.proposal)) {
      expect(present.has(id), `deleted ${id} still present`).toBe(false);
    }
    const baselineIds = new Set(applied.baseline.map((f) => f.id));
    const del = new Set(vacatedIds(applied.proposal));
    for (const id of applied.proposal.createdIds) {
      expect(baselineIds.has(id), `created ${id} collides with existing`).toBe(false);
      expect(del.has(id), `created ${id} also in deletedIds`).toBe(false);
    }

    const command = affiliationSwapCommand(applied.baseline, applied.proposal);
    const exec = command.execute(applied.baseline);
    expect(
      featuresEqual(exec.state, committedFeatures(applied.proposal)),
      'execute != committedFeatures(proposal)',
    ).toBe(true);
    const undone = command.undo(exec.state);
    expect(featuresEqual(undone.state, applied.baseline), 'undo∘op != identity').toBe(true);
    const redone = command.redo(undone.state);
    expect(featuresEqual(redone.state, committedFeatures(applied.proposal)), 'op∘undo∘redo != op').toBe(
      true,
    );

    this.journal.push({
      command,
      preState: applied.baseline,
      postState: exec.state,
    });

    this.state = applied.next;
    this.committed += 1;

    const entries = [
      ...this.series.entries,
      snapshotEntry(this.state.features, this.state.store, this.snapIdx),
    ];
    this.snapIdx += 1;
    this.series = normalizeSeries(entries, CAL);
    assertAscendingUnique(this.series);
    expect(this.series.entries.length, 'series became empty (INV-5)').toBeGreaterThan(0);

    if (this.committed % 3 === 0) {
      const parsed = JSON.parse(JSON.stringify(this.state.features)) as Feature[];
      expect(featuresEqual(parsed, this.state.features), 'save∘load != identity').toBe(true);
    }

    this.probePickerCommitAgreement();
  }

  private probePickerCommitAgreement(): void {
    const features = this.state.features;
    const forest = buildForest(features);
    if (features.length === 0) return;
    this.probeTick += 1;
    const target = features[this.probeTick % features.length]!.id;

    for (const f of features) {
      const cand = f.id;
      const verdict = isLegalNewParent(forest, target, cand);

      const idState = createIdGeneratorState(0, this.state.idCounter);
      const result = buildAffiliationProposalForTargets(features, [target], parentExisting(cand), {
        idState,
        now: makeNow(1),
        vertexStore: this.state.store,
      });

      if (verdict.ok) {
        if (result.status !== 'proposal') {
          expect(
            CANDIDATE_REJECTS.has(result.kind),
            `LIVE listed candidate ${cand} rejected by candidate predicate: ${result.kind}`,
          ).toBe(false);
        }
      } else {
        expect(
          result.status,
          `LIVE hidden candidate ${cand} committed (back-door)`,
        ).not.toBe('proposal');
      }
    }
  }

  rewindAll(): void {
    if (this.journal.length === 0) {
      expect(featuresEqual(this.state.features, this.original), 'no-op run drifted').toBe(true);
      return;
    }
    let cur: readonly Feature[] = this.journal[this.journal.length - 1]!.postState;
    for (let i = this.journal.length - 1; i >= 0; i -= 1) {
      const frame = this.journal[i]!;
      expect(featuresEqual(cur, frame.postState), `pre-undo drift at frame ${i}`).toBe(true);
      const undone = frame.command.undo(cur);
      expect(featuresEqual(undone.state, frame.preState), `undo at frame ${i} != preState`).toBe(
        true,
      );
      cur = undone.state;
    }
    expect(featuresEqual(cur, this.original), 'full rewind != original baseline').toBe(true);
    expect(cur.length).toBe(this.original.length);

    const finalPost = this.journal[this.journal.length - 1]!.postState;
    let fwd: readonly Feature[] = cur;
    for (const frame of this.journal) {
      fwd = frame.command.redo(fwd).state;
    }
    expect(featuresEqual(fwd, finalPost), 'full redo != final committed set').toBe(true);
  }
}

export type SCmd6 = fc.Command<NoModel, StatefulSut6>;

export class ExistingCmd6 implements SCmd6 {
  constructor(
    readonly targetWhich: number,
    readonly parentWhich: number,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut6): void {
    const applied = applyAffCmd(s.state, {
      t: 'existing',
      targetWhich: this.targetWhich,
      parentWhich: this.parentWhich,
    });
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `existing(t=${this.targetWhich},p=${this.parentWhich})`;
  }
}

export class NoneCmd6 implements SCmd6 {
  constructor(readonly targetWhich: number) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut6): void {
    const applied = applyAffCmd(s.state, { t: 'none', targetWhich: this.targetWhich });
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `none(t=${this.targetWhich})`;
  }
}

export class CreateUnderCmd6 implements SCmd6 {
  constructor(
    readonly targetWhich: number,
    readonly topWhich: number,
    readonly deep: boolean,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut6): void {
    const applied = applyAffCmd2(s.state, {
      t: this.deep ? 'createDeepUnderExisting' : 'createUnderExisting',
      targetWhich: this.targetWhich,
      topWhich: this.topWhich,
    });
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `${this.deep ? 'createDeepUnder' : 'createUnder'}(t=${this.targetWhich},top=${this.topWhich})`;
  }
}

export class FederateCmd6 implements SCmd6 {
  constructor(
    readonly a: number,
    readonly b: number,
    readonly c: number,
    readonly d: number,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut6): void {
    const applied = applyAffCmd2(s.state, {
      t: 'federate4',
      aWhich: this.a,
      bWhich: this.b,
      cWhich: this.c,
      dWhich: this.d,
    });
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `federate4(${this.a},${this.b},${this.c},${this.d})`;
  }
}

/**
 * Contract (C): de-nest an intermediate aggregate to `none`, LIVE
 * mid-sequence. 移すのは集約地物そのもの（FR-48）なので、直接の下位領域も
 * その下の末端も集約地物の下に残る。
 */
export class DenestSubtreeCmd6 implements SCmd6 {
  constructor(readonly subWhich: number) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut6): void {
    const features = s.state.features;
    const forest = buildForest(features);
    const subAggs = features.filter(
      (f) =>
        f.parentId !== undefined &&
        f.kind === 'aggregate' &&
        directChildIds(forest, f.id).length > 0,
    );
    if (subAggs.length === 0) return;
    const sub = subAggs[this.subWhich % subAggs.length]!;
    const directChildrenBefore = [...directChildIds(forest, sub.id)];
    const descLeavesBefore = descendantLeaves(features, sub.id);

    const applied = applyAffCmd(s.state, {
      t: 'none',
      targetWhich: features.indexOf(sub),
    });
    if (applied === undefined) return;
    s.commitAndCheck(applied);

    const next = applied.next.features;
    const moved = next.find((f) => f.id === sub.id);
    expect(moved, `de-nest: ${sub.id} vanished`).toBeDefined();
    expect(moved?.parentId, `de-nest: ${sub.id} not top-level`).toBe(undefined);
    expect([...directChildIds(buildForest(next), sub.id)].sort(), `de-nest: children of ${sub.id} changed`).toEqual(
      [...directChildrenBefore].sort(),
    );
    expect(descendantLeaves(next, sub.id), `de-nest: leaves under ${sub.id} changed`).toEqual(descLeavesBefore);
  }
  toString(): string {
    return `denest(sub=${this.subWhich})`;
  }
}

/**
 * Contract (B): re-parent X under its own descendant, LIVE mid-sequence.
 * It must never commit, and the rejection must be a machine-readable
 * candidate-predicate / hierarchy reason, never silent acceptance.
 */
export class CycleAttemptCmd6 implements SCmd6 {
  constructor(
    readonly xWhich: number,
    readonly dWhich: number,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut6): void {
    const features = s.state.features;
    const withDesc = features.filter((f) => descendantIds(features, f.id).size > 0);
    if (withDesc.length === 0) return;
    const x = withDesc[this.xWhich % withDesc.length]!;
    const descs = [...descendantIds(features, x.id)];
    if (descs.length === 0) return;
    const d = descs[this.dWhich % descs.length]!;

    const idState = createIdGeneratorState(0, s.state.idCounter);
    const result = buildAffiliationProposalForTargets(features, [x.id], parentExisting(d), {
      idState,
      now: makeNow(1),
      vertexStore: s.state.store,
    });

    expect(
      result.status,
      `LIVE cycle commit: re-parented ${x.id} under its descendant ${d}`,
    ).not.toBe('proposal');
    if (result.status === 'rejected') {
      expect(result.kind, 'unexpected rejection kind for LIVE cycle attempt').toBe(AFFILIATION_REJECT.Cycle);
    }
  }
  toString(): string {
    return `cycleAttempt(x=${this.xWhich},d=${this.dWhich})`;
  }
}

export const statefulCommands6Arb: fc.Arbitrary<Iterable<SCmd6>> = fc.commands(
  [
    fc.tuple(fc.nat(), fc.nat()).map(([t, p]) => new ExistingCmd6(t, p)),
    fc.nat().map((t) => new NoneCmd6(t)),
    fc.tuple(fc.nat(), fc.nat(), fc.boolean()).map(([t, top, d]) => new CreateUnderCmd6(t, top, d)),
    fc
      .tuple(fc.nat(), fc.nat(), fc.nat(), fc.nat())
      .map(([a, b, c, d]) => new FederateCmd6(a, b, c, d)),
    fc.nat().map((w) => new DenestSubtreeCmd6(w)),
    fc.tuple(fc.nat(), fc.nat()).map(([x, d]) => new CycleAttemptCmd6(x, d)),
  ],
  { maxCommands: 18 },
);

// §20: seed 35004, disjoint from §18/§19 and prior ranges. A LIVE undo/redo
// stack interleaved with commits and guarded series edits — neither §18
// (one op at a time) nor §19 (teardown rewind) does a PARTIAL undo, then a
// NEW commit, then a redo. A new commit must TRUNCATE the redo stack: a
// stale redo entry replayed onto a divergent state would corrupt the
// forest or resurrect a pruned id (教訓 5.11/5.20/5.23).

export const SEED7 = fcSeed(35004);

// §20 model: periods from a narrow, heavily-overlapping band (-10..10,
// span 20..50) so most re-parent attempts land — dense legality stresses
// the undo/redo stack with deeper partial-undo-then-new-commit chains.
// Disjoint from mixedForestArb and wideForestArb.

export const denseRootSpecArb: fc.Arbitrary<MixedRootSpec> = fc
  .record({
    deep: fc.boolean(),
    subCount: fc.integer({ min: 1, max: 3 }),
    leafCount: fc.integer({ min: 1, max: 3 }),
    start: fc.integer({ min: -10, max: 10 }),
    span: fc.integer({ min: 20, max: 50 }),
  })
  .map(({ deep, subCount, leafCount, start, span }) => ({
    deep,
    subCount,
    leafCount,
    start,
    end: start + span,
  }));

export function denseForestArb(): fc.Arbitrary<ModelState> {
  return fc
    .array(denseRootSpecArb, { minLength: 1, maxLength: 4 })
    .map((specs) => buildMixedForest(specs));
}

// §20 SUT: idCounter is the single source of fresh ids and only advances
// on a real commit (undo/redo never re-mint, 教訓 5.20).

export interface UndoFrame7 {
  readonly command: Command<readonly Feature[]>;
  readonly preState: readonly Feature[];
  readonly postState: readonly Feature[];
  readonly createdIds: readonly FeatureId[];
  readonly idCounterAfter: number;
}

export class StatefulSut7 {
  state: AffState;
  series: AnchorSeries;
  private snapIdx = 1;
  committed = 0;
  readonly original: readonly Feature[];
  readonly undoStack: UndoFrame7[] = [];
  readonly redoStack: UndoFrame7[] = [];

  constructor(initial: ModelState) {
    this.original = [...initial.features];
    this.state = {
      features: [...initial.features],
      store: store(initial),
      idCounter: 70000,
    };
    this.series = normalizeSeries(
      [snapshotEntry(this.state.features, this.state.store, 0)],
      CAL,
    );
  }

  private checkState(features: readonly Feature[], vstore: VertexStore): void {
    assertFeatureSetInvariants(features, vstore);
    assertAscendingUnique(this.series);
    expect(this.series.entries.length, 'series empty (INV-5)').toBeGreaterThan(0);
  }

  commitAndCheck(
    applied:
      | { next: AffState; proposal: AffiliationProposal; baseline: readonly Feature[] }
      | undefined,
  ): void {
    if (applied === undefined) return;

    assertFeatureSetInvariants(applied.next.features, applied.next.store);

    const present = new Set(applied.next.features.map((f) => f.id));
    for (const id of survivedIds(applied.proposal)) {
      expect(present.has(id), `survivedTouched ${id} missing`).toBe(true);
    }
    for (const id of applied.proposal.createdIds) {
      expect(present.has(id), `created ${id} missing`).toBe(true);
    }
    for (const id of vacatedIds(applied.proposal)) {
      expect(present.has(id), `deleted ${id} still present`).toBe(false);
    }
    const baselineIds = new Set(applied.baseline.map((f) => f.id));
    const del = new Set(vacatedIds(applied.proposal));
    for (const id of applied.proposal.createdIds) {
      expect(baselineIds.has(id), `created ${id} collides with existing`).toBe(false);
      expect(del.has(id), `created ${id} also in deletedIds`).toBe(false);
    }

    const command = affiliationSwapCommand(applied.baseline, applied.proposal);
    const exec = command.execute(applied.baseline);
    expect(
      featuresEqual(exec.state, committedFeatures(applied.proposal)),
      'execute != committedFeatures(proposal)',
    ).toBe(true);
    const undone = command.undo(exec.state);
    expect(featuresEqual(undone.state, applied.baseline), 'undo∘op != identity').toBe(true);
    const redone = command.redo(undone.state);
    expect(
      featuresEqual(redone.state, committedFeatures(applied.proposal)),
      'op∘undo∘redo != op',
    ).toBe(true);
    const reCreated = redone.state
      .filter((f) => !baselineIds.has(f.id))
      .map((f) => f.id)
      .sort();
    expect(reCreated).toEqual([...applied.proposal.createdIds].sort());

    this.undoStack.push({
      command,
      preState: applied.baseline,
      postState: exec.state,
      createdIds: applied.proposal.createdIds,
      idCounterAfter: applied.next.idCounter,
    });
    this.redoStack.length = 0;

    this.state = applied.next;
    this.committed += 1;

    this.series = normalizeSeries(
      [...this.series.entries, snapshotEntry(this.state.features, this.state.store, this.snapIdx)],
      CAL,
    );
    this.snapIdx += 1;
    this.checkState(this.state.features, this.state.store);

    if (this.committed % 3 === 0) {
      const parsed = JSON.parse(JSON.stringify(this.state.features)) as Feature[];
      expect(featuresEqual(parsed, this.state.features), 'save∘load != identity').toBe(true);
      const f0 = buildForest(this.state.features);
      const f1 = buildForest(parsed);
      for (const f of this.state.features) {
        const a = resolveFeatureArea(f0, this.state.store, f.id);
        const b = resolveFeatureArea(f1, this.state.store, f.id);
        expect(a.status).toBe(b.status);
        if (a.status === 'ok' && b.status === 'ok') {
          expect(areasEqualWithinTolerance(a.area, b.area), 'save∘load area drift').toBe(true);
        }
      }
    }
  }

  doUndo(): void {
    const frame = this.undoStack.pop();
    if (frame === undefined) return;
    // The LIVE state must currently equal this frame's postState (it is the top
    // of the timeline). If not, an earlier commit corrupted the stack ordering.
    expect(
      featuresEqual(this.state.features, frame.postState),
      'undo: live state != top-frame postState',
    ).toBe(true);
    const undone = frame.command.undo(this.state.features);
    expect(
      featuresEqual(undone.state, frame.preState),
      'undo: result != frame.preState',
    ).toBe(true);
    // Restore the live state AND the idCounter to the pre-commit value (undo must
    // not leave id-state ahead, else a later commit could collide, 教訓 5.20).
    const prevIdCounter =
      this.undoStack.length === 0
        ? 70000
        : this.undoStack[this.undoStack.length - 1]!.idCounterAfter;
    this.state = { features: undone.state, store: this.state.store, idCounter: prevIdCounter };
    this.redoStack.push(frame);
    this.checkState(this.state.features, this.state.store);
  }

  doRedo(): void {
    const frame = this.redoStack.pop();
    if (frame === undefined) return;
    expect(
      featuresEqual(this.state.features, frame.preState),
      'redo: live state != frame.preState',
    ).toBe(true);
    const redone = frame.command.redo(this.state.features);
    expect(
      featuresEqual(redone.state, frame.postState),
      'redo: result != frame.postState',
    ).toBe(true);
    const preIds = new Set(frame.preState.map((f) => f.id));
    const reCreated = redone.state
      .filter((f) => !preIds.has(f.id))
      .map((f) => f.id)
      .sort();
    expect(reCreated, 'redo re-minted / dropped created ids').toEqual(
      [...frame.createdIds].sort(),
    );
    this.state = {
      features: redone.state,
      store: this.state.store,
      idCounter: frame.idCounterAfter,
    };
    this.undoStack.push(frame);
    this.checkState(this.state.features, this.state.store);
  }

  editSeries(op: SeriesOp): void {
    switch (op.t) {
      case 'append': {
        this.series = normalizeSeries(
          [...this.series.entries, snapshotEntry(this.state.features, this.state.store, this.snapIdx)],
          CAL,
        );
        this.snapIdx += 1;
        break;
      }
      case 'changeStart': {
        const target = pick(this.series.entries, op.which);
        if (target !== undefined) {
          const r = changeStart(this.series, target.anchor.id, timePointYear(op.year), CAL);
          if (r.ok) this.series = r.series;
        }
        break;
      }
      case 'setEnd': {
        const target = pick(this.series.entries, op.which);
        if (target !== undefined) {
          const end = op.year === null ? null : timePointYear(op.year);
          const r = setEnd(this.series, target.anchor.id, end, CAL);
          if (r.ok) this.series = r.series;
        }
        break;
      }
      case 'delete': {
        const target = pick(this.series.entries, op.which);
        if (target !== undefined) {
          const r = deleteAnchor(this.series, target.anchor.id, CAL);
          if (r.ok) this.series = r.series;
        }
        break;
      }
    }
    expect(this.series.entries.length, 'series empty after edit (INV-5)').toBeGreaterThan(0);
    assertAscendingUnique(this.series);
  }

  verifyTimeline(): void {
    let cur: readonly Feature[] = this.original;
    for (const frame of this.undoStack) {
      expect(
        featuresEqual(cur, frame.preState),
        'timeline: frame.preState != replayed state',
      ).toBe(true);
      cur = frame.command.redo(cur).state;
      expect(featuresEqual(cur, frame.postState), 'timeline: redo != frame.postState').toBe(true);
    }
    expect(
      featuresEqual(cur, this.state.features),
      'timeline replay != live committed state',
    ).toBe(true);
  }
}

export type SCmd7 = fc.Command<NoModel, StatefulSut7>;

export class AffiliationStep7 implements SCmd7 {
  constructor(
    readonly cmd: AffCmd2,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut7): void {
    const applied = applyAffCmd2(s.state, this.cmd);
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `aff(${JSON.stringify(this.cmd)})`;
  }
}

export class UndoStep7 implements SCmd7 {
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut7): void {
    s.doUndo();
  }
  toString(): string {
    return 'undo';
  }
}

export class RedoStep7 implements SCmd7 {
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut7): void {
    s.doRedo();
  }
  toString(): string {
    return 'redo';
  }
}

export class SeriesEditStep7 implements SCmd7 {
  constructor(readonly op: SeriesOp) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut7): void {
    s.editSeries(this.op);
  }
  toString(): string {
    return `series(${this.op.t})`;
  }
}

export const statefulCommands7Arb: fc.Arbitrary<Iterable<SCmd7>> = fc.commands(
  [
    affCmd2Arb.map((c) => new AffiliationStep7(c)),
    // bias toward undo/redo so partial-undo-then-new-commit chains form often.
    fc.constant(new UndoStep7()),
    fc.constant(new UndoStep7()),
    fc.constant(new RedoStep7()),
    fc.constant(new RedoStep7()),
    seriesOpArb.map((op) => new SeriesEditStep7(op)),
  ],
  { maxCommands: 22 },
);

// §21: seed 45001, disjoint from §18/§19/§20 and prior ranges. resolveAt
// and applyPastEdit run on the LIVE, continuously-mutated riding series
// (§10 only on a pristine series), and createNewTop∘none on the same leaf
// runs as one stateful command (§11 closes federate∘de-federate, not this).

export const SEED8 = fcSeed(45001);

// §21 model: periods from a medium band (-120..120, span 5..35), between
// denseForestArb's near-total overlap and wideForestArb's sparse disjoint,
// so picker⇔commit and period coherence are both exercised heavily.

export const mediumRootSpecArb: fc.Arbitrary<MixedRootSpec> = fc
  .record({
    deep: fc.boolean(),
    subCount: fc.integer({ min: 1, max: 3 }),
    leafCount: fc.integer({ min: 1, max: 3 }),
    start: fc.integer({ min: -120, max: 120 }),
    span: fc.integer({ min: 5, max: 35 }),
  })
  .map(({ deep, subCount, leafCount, start, span }) => ({
    deep,
    subCount,
    leafCount,
    start,
    end: start + span,
  }));

export function mediumForestArb(): fc.Arbitrary<ModelState> {
  return fc
    .array(mediumRootSpecArb, { minLength: 1, maxLength: 4 })
    .map((specs) => buildMixedForest(specs));
}

// §21 SUT: snapStartYear advances strictly, so every snapshot anchor has a
// unique start and the applyPastEdit insert target is always genuinely new.

export interface Journal8 {
  readonly command: Command<readonly Feature[]>;
  readonly preState: readonly Feature[];
  readonly postState: readonly Feature[];
}

export class StatefulSut8 {
  state: AffState;
  series: AnchorSeries;
  private snapIdx = 1;
  private nextStartYear = 1000;
  committed = 0;
  readonly original: readonly Feature[];
  readonly journal: Journal8[] = [];
  private pastEditTick = 0;

  constructor(initial: ModelState) {
    this.original = [...initial.features];
    this.state = {
      features: [...initial.features],
      store: store(initial),
      idCounter: 80000,
    };
    this.series = normalizeSeries(
      [this.freshSnapshotEntry()],
      CAL,
    );
    assertAscendingUnique(this.series);
  }

  private freshSnapshotEntry() {
    const snap = createAnchorSnapshot(this.state.features, this.state.store);
    const anchor = createAnchor(asAnchorId(`s8-${this.snapIdx}`), snap);
    const entry = createAnchorEntry(anchor, timePointYear(this.nextStartYear), null);
    this.snapIdx += 1;
    this.nextStartYear += 10;
    return entry;
  }

  private checkState(): void {
    assertFeatureSetInvariants(this.state.features, this.state.store);
    assertAscendingUnique(this.series);
    expect(this.series.entries.length, 'series empty (INV-5)').toBeGreaterThan(0);
  }

  private checkResolveCoherence(): void {
    for (const e of this.series.entries) {
      const r = resolveAt(this.series, e.start, CAL);
      expect(r.kind, `resolveAt absent at own start ${e.start.year}`).toBe('present');
      if (r.kind === 'present') {
        expect(r.entry.anchor.id, 'resolveAt returned wrong entry').toBe(e.anchor.id);
      }
    }
    const firstStart = this.series.entries[0]!.start.year;
    const before = resolveAt(this.series, timePointYear(firstStart - 1), CAL);
    expect(before.kind, 'resolveAt before first start not absent').toBe('absent');
  }

  commitAndCheck(
    applied:
      | { next: AffState; proposal: AffiliationProposal; baseline: readonly Feature[] }
      | undefined,
  ): void {
    if (applied === undefined) return;

    assertFeatureSetInvariants(applied.next.features, applied.next.store);

    const present = new Set(applied.next.features.map((f) => f.id));
    for (const id of survivedIds(applied.proposal)) {
      expect(present.has(id), `survivedTouched ${id} missing`).toBe(true);
    }
    for (const id of applied.proposal.createdIds) {
      expect(present.has(id), `created ${id} missing`).toBe(true);
    }
    for (const id of vacatedIds(applied.proposal)) {
      expect(present.has(id), `deleted ${id} still present`).toBe(false);
    }
    const baselineIds = new Set(applied.baseline.map((f) => f.id));
    const del = new Set(vacatedIds(applied.proposal));
    for (const id of applied.proposal.createdIds) {
      expect(baselineIds.has(id), `created ${id} collides with existing`).toBe(false);
      expect(del.has(id), `created ${id} also in deletedIds`).toBe(false);
    }

    const command = affiliationSwapCommand(applied.baseline, applied.proposal);
    const exec = command.execute(applied.baseline);
    expect(
      featuresEqual(exec.state, committedFeatures(applied.proposal)),
      'execute != committedFeatures(proposal)',
    ).toBe(true);
    const undone = command.undo(exec.state);
    expect(featuresEqual(undone.state, applied.baseline), 'undo∘op != identity').toBe(true);
    const redone = command.redo(undone.state);
    expect(
      featuresEqual(redone.state, committedFeatures(applied.proposal)),
      'op∘undo∘redo != op',
    ).toBe(true);
    const reCreated = redone.state
      .filter((f) => !baselineIds.has(f.id))
      .map((f) => f.id)
      .sort();
    expect(reCreated).toEqual([...applied.proposal.createdIds].sort());

    this.journal.push({
      command,
      preState: applied.baseline,
      postState: exec.state,
    });

    this.state = applied.next;
    this.committed += 1;

    this.series = normalizeSeries([...this.series.entries, this.freshSnapshotEntry()], CAL);
    this.checkState();
    this.checkResolveCoherence();

    if (this.committed % 3 === 0) {
      const parsed = JSON.parse(JSON.stringify(this.state.features)) as Feature[];
      expect(featuresEqual(parsed, this.state.features), 'save∘load != identity').toBe(true);
      const f0 = buildForest(this.state.features);
      const f1 = buildForest(parsed);
      for (const f of this.state.features) {
        const a = resolveFeatureArea(f0, this.state.store, f.id);
        const b = resolveFeatureArea(f1, this.state.store, f.id);
        expect(a.status).toBe(b.status);
        if (a.status === 'ok' && b.status === 'ok') {
          expect(areasEqualWithinTolerance(a.area, b.area), 'save∘load area drift').toBe(true);
        }
      }
    }
  }

  pastEdit(insert: boolean, which: number): void {
    if (insert) {
      const lastStart = this.series.entries[this.series.entries.length - 1]!.start.year;
      this.pastEditTick += 1;
      const newStart = timePointYear(lastStart + 50 + this.pastEditTick);
      const newId = asAnchorId(`s8-past-${this.pastEditTick}`);
      const snap = createAnchorSnapshot(this.state.features, this.state.store);
      const before = this.series.entries.length;
      const after = applyPastEdit(this.series, newStart, () => createAnchor(newId, snap), CAL, 'userEdit');
      expect(after.entries.length, 'applyPastEdit insert did not add one').toBe(before + 1);
      this.series = after;
      assertAscendingUnique(this.series);
      const resolved = resolveAt(this.series, newStart, CAL);
      expect(resolved.kind, 'inserted anchor absent at its start').toBe('present');
      if (resolved.kind === 'present') {
        expect(resolved.entry.anchor.id, 'inserted anchor not effective').toBe(newId);
      }
      return;
    }
    const target = pick(this.series.entries, which);
    if (target === undefined) return;
    const snap = createAnchorSnapshot(this.state.features, this.state.store);
    const makeRepl = () => createAnchor(target.anchor.id, snap);
    const before = this.series.entries.length;
    const replaced = applyPastEdit(this.series, target.start, makeRepl, CAL, 'userEdit');
    expect(replaced.entries.length, 'applyPastEdit replace changed count').toBe(before);
    const replaced2 = applyPastEdit(replaced, target.start, makeRepl, CAL, 'userEdit');
    expect(replaced2.entries.length, 'applyPastEdit replace not idempotent').toBe(before);
    this.series = replaced2;
    assertAscendingUnique(this.series);
    this.checkResolveCoherence();
  }

  verifyTimeline(): void {
    let cur: readonly Feature[] = this.original;
    for (const frame of this.journal) {
      expect(featuresEqual(cur, frame.preState), 'timeline preState drift').toBe(true);
      cur = frame.command.redo(cur).state;
      expect(featuresEqual(cur, frame.postState), 'timeline redo != postState').toBe(true);
    }
    expect(featuresEqual(cur, this.state.features), 'timeline replay != live state').toBe(true);
    let back: readonly Feature[] = this.state.features;
    for (let i = this.journal.length - 1; i >= 0; i -= 1) {
      back = this.journal[i]!.command.undo(back).state;
    }
    expect(featuresEqual(back, this.original), 'full rewind != original').toBe(true);
    expect(back.length).toBe(this.original.length);
  }
}

export type SCmd8 = fc.Command<NoModel, StatefulSut8>;

export class AffStep8 implements SCmd8 {
  constructor(readonly cmd: AffCmd2) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut8): void {
    const applied = applyAffCmd2(s.state, this.cmd);
    s.commitAndCheck(applied);
  }
  toString(): string {
    return `aff(${JSON.stringify(this.cmd)})`;
  }
}

export class CreateThenIsolate8 implements SCmd8 {
  constructor(readonly leafWhich: number) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut8): void {
    const features = s.state.features;
    const forest = buildForest(features);
    const leaves = features.filter((f) => directChildIds(forest, f.id).length === 0);
    if (leaves.length === 0) return;
    const leaf = leaves[this.leafWhich % leaves.length]!;
    const leafIdx = features.indexOf(leaf);

    const created = applyAffCmd2(s.state, { t: 'createNewTop', targetWhich: leafIdx });
    if (created === undefined) return;
    s.commitAndCheck(created);

    const newTops = created.proposal.createdIds;
    expect(newTops.length, 'createNewTop minted no top').toBeGreaterThan(0);
    const newTop = newTops[newTops.length - 1]!;
    const movedLeaf = s.state.features.find((f) => f.id === leaf.id);
    expect(movedLeaf, 'leaf vanished after createNewTop').toBeDefined();
    expect(movedLeaf?.parentId, 'leaf not under created top').toBe(newTop);

    const leafIdx2 = s.state.features.findIndex((f) => f.id === leaf.id);
    const isolated = applyAffCmd2(s.state, { t: 'none', targetWhich: leafIdx2 });
    if (isolated === undefined) {
      // Could only fail if the leaf vanished — it did not. Treat a non-commit as a
      // finding-worthy surprise: a top-level isolate of a surviving leaf must work.
      expect(
        s.state.features.some((f) => f.id === leaf.id),
        'isolate(none) rejected though leaf survives',
      ).toBe(false);
      return;
    }
    s.commitAndCheck(isolated);

    const restored = s.state.features.find((f) => f.id === leaf.id);
    expect(restored, 'leaf vanished after isolate').toBeDefined();
    expect(restored?.parentId, 'createNewTop∘isolate did not restore top-level').toBe(undefined);
    const topStill = s.state.features.some((f) => f.id === newTop);
    expect(topStill, 'created top lingered as empty aggregate after isolate').toBe(false);
  }
  toString(): string {
    return `createThenIsolate(leaf=${this.leafWhich})`;
  }
}

export class PastEditStep8 implements SCmd8 {
  constructor(
    readonly insert: boolean,
    readonly which: number,
  ) {}
  check(): boolean {
    return true;
  }
  run(_m: NoModel, s: StatefulSut8): void {
    s.pastEdit(this.insert, this.which);
  }
  toString(): string {
    return `pastEdit(${this.insert ? 'insert' : 'replace'},${this.which})`;
  }
}

export const statefulCommands8Arb: fc.Arbitrary<Iterable<SCmd8>> = fc.commands(
  [
    affCmd2Arb.map((c) => new AffStep8(c)),
    fc.nat().map((l) => new CreateThenIsolate8(l)),
    fc.tuple(fc.boolean(), fc.nat()).map(([ins, w]) => new PastEditStep8(ins, w)),
  ],
  { maxCommands: 20 },
);
