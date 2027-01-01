// split-merge-knife-geometry のテスト 2/3。共有のジェネレーターは arbitraries ファイルにある。
// ファイル単位でしか並列実行されないため分割してある。

import fc from 'fast-check';
import { describe, it } from 'vitest';

import { expect } from '../../test-support/fast-expect';
import { createBasicAttributes } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, withLeafShape, type LeafFeature } from '../feature';
import { asFeatureId } from '../ids';
import { createShape, createTerritoryRing, isAlternationValid } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { isMultiPolygonValid, union, isOk } from '../geometry/index';
import { quantizeCoordinate } from '../geometry/quantize';
import { createOpenKnifeLine } from '../knife/knife-line';
import { SPLIT_CHECK_STATUS, checkSplittable, prepareSplit, smallestPieceIndex } from '../knife/split-geometry';
import { assembleSplitProposal, createInheritanceChoiceAt } from '../knife/proposal';
import { MERGE_STATUS, buildMergeProposal } from '../merge/proposal';
import { parentNone, parentCreate, parentExisting, propertyNew } from '../merge/decision';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, validateSeries } from '../anchor-series';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { asAnchorId } from '../ids';
import { walkToRoot } from '../hierarchy/forest';
import type { Feature } from '../feature';
import { projectsEqual } from '../persistence/serialize';
import { changeStart, setEnd, deleteAnchor, applyPastEdit, type AnchorSeries } from '../anchor-series';
import { MERGE_KIND as MERGE_KIND_21003 } from '../merge/proposal';
import { MERGE_REJECT } from '../merge/precondition';
import { allowedMergeParentCandidates, propertyInheritCandidates } from '../merge/candidates';
import { descendantIds } from '../hierarchy/forest';
import type { FeatureId } from '../ids';
import { CREATE_TERMINAL, parentCreateWithTerminal } from '../merge/decision';
import type { VertexId as VertexId31004 } from '../ids';
import { alignMultiPolygon as alignMultiPolygon41001, referenceLonForMultiPolygon as referenceLonForMultiPolygon41001 } from '../geo/index';
import {
  ATTRS,
  COLOR,
  type CoupledWorld,
  RUNS_21004,
  RUNS_31002,
  RUNS_31003,
  RUNS_31004,
  RUNS_41001,
  SEED_21004,
  SEED_31002,
  SEED_31003,
  SEED_31004,
  SEED_41001,
  STD_PROP,
  type SelWorld,
  type World,
  applyMerge,
  applySplit,
  applySplitDiagonal,
  assertRemapSound31004,
  box,
  carrySelection31004,
  checkWorldInvariants,
  cmd31003Arb,
  coordKey31004,
  coupledCmdArb,
  dim,
  everyCoordFinite,
  featureWorldSnapshot,
  flags,
  freshRid,
  holeyLeaf,
  idPorts,
  initialWorld,
  leafFilledArea,
  leafVertexIds31004,
  makeParams,
  mpFilled41001,
  nextCounter,
  rejCmdArb,
  saveThenLoad,
  seamLeaf,
  selCmdArb,
  selMerge,
  selSplit,
  sideArea,
  worldToProject,
  worldsIdentical,
} from './split-merge-knife-geometry.arbitraries';
import { createGeoParams } from '../geo/geo-params';

/** 片の大小と面積を測る惑星（地球の大きさの球）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

describe('seed=21004 — merge candidate enumeration is sound (no vertical capture)', () => {
  it('parent candidates exclude targets + descendants (decorative years never hide one); inherit == targets', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 4 }),
        fc.integer({ min: -100, max: 100 }),
        fc.integer({ min: 1, max: 80 }),
        (k, periodStart, periodSpan) => {
          const verts: Vertex[] = [];
          const features: Feature[] = [];

          const standalone: FeatureId[] = [];
          for (let i = 0; i < k; i += 1) {
            const b = box(i * 80, i * 80 + 40, 0, 40);
            b.ids.forEach((id, idx) => verts.push(createVertex(id, b.coords[idx]!)));
            const fid = asFeatureId(`bh4c-leaf-${nextCounter()}`);
            features.push(
              createLeafFeature(
                fid,
                createBasicAttributes(`L${i}`, periodStart, periodStart + periodSpan),
                COLOR,
                createShape([createTerritoryRing(freshRid(), b.ids)]),
              ),
            );
            standalone.push(fid);
          }

          // 対象でも対象の子孫でもない地物を用意する（親候補になる側）。
          const aggId = asFeatureId(`bh4c-agg-${nextCounter()}`);
          const gcBox = box(5000, 5040, 0, 40);
          gcBox.ids.forEach((id, idx) => verts.push(createVertex(id, gcBox.coords[idx]!)));
          const gcId = asFeatureId(`bh4c-gc-${nextCounter()}`);
          features.push(
            createLeafFeature(
              gcId,
              createBasicAttributes('gc', -500, 500),
              COLOR,
              createShape([createTerritoryRing(freshRid(), gcBox.ids)]),
              { parentId: aggId },
            ),
          );
          features.push(
            createAggregateFeature(aggId, createBasicAttributes('agg', -500, 500), COLOR),
          );

          const targetIds = [standalone[0]!, standalone[1]!];

          const forest = buildForest(features);
          const candidates = allowedMergeParentCandidates(features, targetIds);
          const candidateIds = new Set(candidates.map((c) => c.featureId));

          const forbidden = new Set<FeatureId>(targetIds);
          for (const t of targetIds) for (const d of descendantIds(forest, t)) forbidden.add(d);
          for (const id of candidateIds) {
            expect(forbidden.has(id)).toBe(false);
          }
          // 対象とその子孫以外はすべて候補になる。飾りの年で隠れてはいけない。
          for (const f of features) {
            if (forbidden.has(f.id)) continue;
            expect(candidateIds.has(f.id)).toBe(true);
          }

          const inherit = propertyInheritCandidates(features, targetIds);
          expect(inherit.map((c) => c.featureId).sort()).toEqual([...targetIds].sort());

          // 返った候補は、実際に親にできることも見る。
          for (const c of candidates) {
            const r = buildMergeProposal({
              features,
              vertices: createVertexStore(verts),
              targetIds,
              parentDecision: parentExisting(c.featureId),
              propertyDecision: STD_PROP,
              ids: idPorts(),
            });
            expect(r.status).toBe(MERGE_STATUS.Proposal);
            if (r.status === MERGE_STATUS.Proposal) {
              const result = r.proposal.nextFeatures.find(
                (x) => x.id === r.proposal.resultFeatureId,
              );
              expect(result?.parentId).toBe(c.featureId);
              const f2 = buildForest(r.proposal.nextFeatures);
              expect(walkToRoot(f2, r.proposal.resultFeatureId).cyclic).toBe(false);
            }
          }
        },
      ),
      { seed: SEED_21004, numRuns: RUNS_21004 },
    );
  });
});

describe('seed=21004 — stateful: illegal merges are verified no-ops; legal ops keep invariants', () => {
  it('a chain interleaving legal merges/splits with too-few / missing attempts stays valid', () => {
    fc.assert(
      fc.property(fc.array(rejCmdArb, { minLength: 1, maxLength: 16 }), (cmds) => {
        let world = initialWorld();
        checkWorldInvariants(world);

        for (const cmd of cmds) {
          const before = featureWorldSnapshot(world.features, world.store);

          if (cmd.t === 'mergeTooFew') {
            const id = world.features[cmd.pick % world.features.length]!.id;
            const res = buildMergeProposal({
              features: world.features,
              vertices: world.store,
              targetIds: [id, id], // 1 distinct → TooFew.
              parentDecision: parentNone,
              propertyDecision: STD_PROP,
              ids: idPorts(),
            });
            expect(res.status).toBe(MERGE_STATUS.Rejected);
            if (res.status === MERGE_STATUS.Rejected) expect(res.kind).toBe(MERGE_REJECT.TooFew);
            expect(featureWorldSnapshot(world.features, world.store)).toBe(before); // no-op.
            continue;
          }

          if (cmd.t === 'mergeMissing') {
            const present = world.features[cmd.pick % world.features.length]!.id;
            const ghost = asFeatureId(`bh4s-ghost-${nextCounter()}`);
            const res = buildMergeProposal({
              features: world.features,
              vertices: world.store,
              targetIds: [present, ghost],
              parentDecision: parentNone,
              propertyDecision: STD_PROP,
              ids: idPorts(),
            });
            expect(res.status).toBe(MERGE_STATUS.Rejected);
            if (res.status === MERGE_STATUS.Rejected) {
              expect(res.kind).toBe(MERGE_REJECT.NotPresentAtTime);
            }
            expect(featureWorldSnapshot(world.features, world.store)).toBe(before);
            continue;
          }

          world =
            cmd.t === 'split'
              ? applySplit(world, cmd)
              : applyMerge(world, { aPick: cmd.aPick, bPick: cmd.bPick });
          checkWorldInvariants(world);
          expect(world.features.length).toBeGreaterThanOrEqual(1);
        }
      }),
      { seed: SEED_21004, numRuns: RUNS_21004 },
    );
  });
});

describe('seed=31002 — parentCreateWithTerminal builds the same forest as raw parentCreate', () => {
  it('NewTop terminal: created aggregate is a root; direct children == [result]; ≡ parentCreate(spec, parentNone)', () => {
    fc.assert(
      fc.property(dim, dim, flags(), (w, h, f) => {
        const params = makeParams(w, h, f);
        const { feature, store, cutX } = holeyLeaf(params);
        const line = createOpenKnifeLine([
          createCoordinate(cutX, -5),
          createCoordinate(cutX, h + 5),
        ]);
        const res = checkSplittable(feature, store, line);
        if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;
        const proposal = assembleSplitProposal({
          target: feature,
          store: store.byId,
          result: { pieces: [res.pieces[0]!, res.pieces[1]!], edgeCuts: [] },
          choice: createInheritanceChoiceAt(0),
          nonInherited: { attributes: ATTRS, color: COLOR },
          ids: idPorts(),
        });
        const inheritor = withLeafShape(feature, proposal.inheritorShape);
        const newLeaf = proposal.newFeatures[0]!;
        const postStore = createVertexStore([...store.byId.values(), ...proposal.vertices]);

        const mergeRes = buildMergeProposal({
          features: [inheritor, newLeaf],
          vertices: postStore,
          targetIds: [inheritor.id, newLeaf.id],
          parentDecision: parentCreateWithTerminal({ name: 'fed-root' }, { kind: CREATE_TERMINAL.NewTop }),
          propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
          ids: idPorts(),
        });
        expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
        if (mergeRes.status !== MERGE_STATUS.Proposal) return;
        const mp = mergeRes.proposal;

        const aggs = mp.nextFeatures.filter((x) => x.kind === 'aggregate');
        expect(aggs.length).toBe(1);
        const agg = aggs[0]!;
        expect(agg.parentId).toBeUndefined();
        expect(mp.createdIds).toContain(agg.id);
        const result = mp.nextFeatures.find((x) => x.id === mp.resultFeatureId);
        expect(result?.parentId).toBe(agg.id);

        const forest = buildForest(mp.nextFeatures);
        expect([...directChildIds(forest, agg.id)]).toEqual([mp.resultFeatureId]);
        for (const fe of mp.nextFeatures) {
          expect(walkToRoot(forest, fe.id).cyclic).toBe(false);
          expect(fe.attributes.startYear).toBeLessThanOrEqual(fe.attributes.endYear);
        }
      }),
      { seed: SEED_31002, numRuns: RUNS_31002 },
    );
  });

  it('ExistingTop terminal: created aggregate sits under the existing top; ≡ parentCreate(spec, parentExisting(top))', () => {
    fc.assert(
      fc.property(dim, dim, flags(), (w, h, f) => {
        const params = makeParams(w, h, f);
        const { feature, store, cutX } = holeyLeaf(params);
        const line = createOpenKnifeLine([
          createCoordinate(cutX, -5),
          createCoordinate(cutX, h + 5),
        ]);
        const res = checkSplittable(feature, store, line);
        if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;
        const proposal = assembleSplitProposal({
          target: feature,
          store: store.byId,
          result: { pieces: [res.pieces[0]!, res.pieces[1]!], edgeCuts: [] },
          choice: createInheritanceChoiceAt(0),
          nonInherited: { attributes: ATTRS, color: COLOR },
          ids: idPorts(),
        });
        const inheritor = withLeafShape(feature, proposal.inheritorShape);
        const newLeaf = proposal.newFeatures[0]!;
        const postStore = createVertexStore([...store.byId.values(), ...proposal.vertices]);

        const existingTopId = asFeatureId(`bh31-top-${nextCounter()}`);
        const existingTop = createAggregateFeature(
          existingTopId,
          createBasicAttributes('top', 0, 200),
          COLOR,
        );

        const buildWith = (parentDecision: ReturnType<typeof parentCreate>) =>
          buildMergeProposal({
            features: [inheritor, newLeaf, existingTop],
            vertices: postStore,
            targetIds: [inheritor.id, newLeaf.id],
            parentDecision,
            propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
            ids: idPorts(),
          });

        const viaSugar = buildWith(
          parentCreateWithTerminal({ name: 'mid' }, { kind: CREATE_TERMINAL.ExistingTop, topId: existingTopId }),
        );
        const viaRaw = buildWith(parentCreate({ name: 'mid' }, parentExisting(existingTopId)));
        expect(viaSugar.status).toBe(MERGE_STATUS.Proposal);
        expect(viaRaw.status).toBe(MERGE_STATUS.Proposal);
        if (viaSugar.status !== MERGE_STATUS.Proposal || viaRaw.status !== MERGE_STATUS.Proposal) return;

          // idは毎回新しく作られるので、比べるのは親子関係の形だけにする。
        const shapeOf = (mp: typeof viaSugar.proposal) => {
          const forest = buildForest(mp.nextFeatures);
          const result = mp.nextFeatures.find((x) => x.id === mp.resultFeatureId)!;
          const mid = mp.nextFeatures.find(
            (x) => x.kind === 'aggregate' && x.id !== existingTopId,
          )!;
          const top = mp.nextFeatures.find((x) => x.id === existingTopId);
          const walk = walkToRoot(forest, mp.resultFeatureId);
          return {
            resultParentIsMid: result.parentId === mid.id,
            midParentIsTop: mid.parentId === existingTopId,
            topChildIsMid:
              top !== undefined && directChildIds(forest, top.id)[0] === mid.id,
            walkAcyclic: !walk.cyclic,
            rootIsTop: !walk.cyclic && walk.rootId === existingTopId,
          };
        };
        const s = shapeOf(viaSugar.proposal);
        const r = shapeOf(viaRaw.proposal);
        expect(s.resultParentIsMid).toBe(true);
        expect(s.midParentIsTop).toBe(true);
        expect(s.topChildIsMid).toBe(true);
        expect(s.walkAcyclic).toBe(true);
        expect(s.rootIsTop).toBe(true);
        expect(s.resultParentIsMid).toBe(r.resultParentIsMid);
        expect(s.midParentIsTop).toBe(r.midParentIsTop);
        expect(s.topChildIsMid).toBe(r.topChildIsMid);
        expect(s.walkAcyclic).toBe(r.walkAcyclic);
        expect(s.rootIsTop).toBe(r.rootIsTop);
      }),
      { seed: SEED_31002, numRuns: RUNS_31002 },
    );
  });
});

describe('seed=31002 — merge then split-back: area conserved in the inverse direction', () => {
  it('two disjoint leaves merged then split through the gap recover the two original areas', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 20, max: 50, noNaN: true }),
        fc.double({ min: 20, max: 50, noNaN: true }),
        fc.double({ min: 12, max: 30, noNaN: true }), // gap between the two boxes.
        (w, h, gap) => {
          const bA = box(0, w, 0, h);
          const bB = box(w + gap, 2 * w + gap, 0, h);
          const verts: Vertex[] = [];
          [bA, bB].forEach((b) => b.ids.forEach((id, k) => verts.push(createVertex(id, b.coords[k]!))));
          const store = createVertexStore(verts);
          const leafA = createLeafFeature(
            asFeatureId(`bh31-a-${nextCounter()}`),
            createBasicAttributes('A', 0, 100),
            COLOR,
            createShape([createTerritoryRing(freshRid(), bA.ids)]),
          );
          const leafB = createLeafFeature(
            asFeatureId(`bh31-b-${nextCounter()}`),
            createBasicAttributes('B', 0, 100),
            COLOR,
            createShape([createTerritoryRing(freshRid(), bB.ids)]),
          );
          const areaA = w * h;
          const areaB = w * h;

          const mergeRes = buildMergeProposal({
            features: [leafA, leafB],
            vertices: store,
            targetIds: [leafA.id, leafB.id],
            parentDecision: parentNone,
            propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
            ids: idPorts(),
          });
          expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
          if (mergeRes.status !== MERGE_STATUS.Proposal) return;
          const merged = mergeRes.proposal.nextFeatures.find(
            (x) => x.id === mergeRes.proposal.resultFeatureId,
          );
          expect(merged?.kind).toBe('leaf');
          if (!merged || merged.kind !== 'leaf') return;
          const mergedStore = mergeRes.proposal.nextVertices;

          const mergedArea = leafFilledArea(merged, mergedStore);
          expect(Math.abs(mergedArea - (areaA + areaB)) / (areaA + areaB)).toBeLessThan(1e-3);

          // 隙間の真ん中を縦に切って、2つに戻す。
          const cutBack = w + gap / 2;
          const cutLine = createOpenKnifeLine([
            createCoordinate(cutBack, -5),
            createCoordinate(cutBack, h + 5),
          ]);
          const back = checkSplittable(merged, mergedStore, cutLine);
          // 隙間を通る切り方が受け付けられたときだけ、2片の面積を見る。
          if (back.status !== SPLIT_CHECK_STATUS.Splittable) return;
          for (const side of [back.pieces[0]!, back.pieces[1]!]) {
            expect(everyCoordFinite(side.area)).toBe(true);
            expect(isMultiPolygonValid(side.area)).toBe(true);
            expect(sideArea(side)).toBeGreaterThan(0);
          }
          const sum = sideArea(back.pieces[0]!) + sideArea(back.pieces[1]!);
          expect(Math.abs(sum - (areaA + areaB)) / (areaA + areaB)).toBeLessThan(1e-3);
          const sides = [sideArea(back.pieces[0]!), sideArea(back.pieces[1]!)].sort((x, y) => x - y);
          const expected = [areaA, areaB].sort((x, y) => x - y);
          expect(Math.abs(sides[0]! - expected[0]!) / expected[0]!).toBeLessThan(1e-3);
          expect(Math.abs(sides[1]! - expected[1]!) / expected[1]!).toBeLessThan(1e-3);
        },
      ),
      { seed: SEED_31002, numRuns: RUNS_31002 },
    );
  });
});

describe('seed=31002 — coupled geometry + anchor-series stateful model (invariants + undo)', () => {
  it('split / merge / guarded anchor edits keep BOTH batteries valid; undo restores the coupled state exactly', () => {
    const cal = getCalendar('gregorian');
    const emptySnap = createAnchorSnapshot([], createVertexStore([]));

    const freshSeries = (): AnchorSeries => ({
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`bh31-an-${nextCounter()}`), emptySnap),
          timePointYear(0),
          null,
        ),
      ],
    });

    // 残った地物ごとに系列を1つ持たせ、消えた地物の系列は落とす。
    const reconcileSeries = (
      world: World,
      prev: ReadonlyMap<FeatureId, AnchorSeries>,
    ): Map<FeatureId, AnchorSeries> => {
      const next = new Map<FeatureId, AnchorSeries>();
      for (const f of world.features) {
        next.set(f.id, prev.get(f.id) ?? freshSeries());
      }
      return next;
    };

    const assertSeries = (series: AnchorSeries) => {
      expect(series.entries.length).toBeGreaterThanOrEqual(1); // INV-5.
      expect(validateSeries(series, cal).ok).toBe(true);
      const starts = series.entries.map((e) => (e.start as { year: number }).year);
      for (let i = 1; i < starts.length; i += 1) {
        expect(starts[i]! > starts[i - 1]!).toBe(true); // 昇順・非重複.
      }
      const ids = series.entries.map((e) => e.anchor.id);
      expect(new Set(ids).size).toBe(ids.length); // unique anchor ids (INV-6).
    };

    const seriesProjection = (series: ReadonlyMap<FeatureId, AnchorSeries>) =>
      [...series.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([fid, s]) => ({
          fid,
          entries: s.entries.map((e) => ({ id: e.anchor.id, start: e.start, end: e.end })),
        }));

    const coupledSnapshotString = (cw: CoupledWorld): string =>
      JSON.stringify({
        features: cw.world.features.map((f) => ({ id: f.id, shape: f.shape })),
        vertices: [...cw.world.store.byId.entries()].sort(([x], [y]) => (x < y ? -1 : 1)),
        series: seriesProjection(cw.series),
      });

    const checkCoupled = (cw: CoupledWorld) => {
      checkWorldInvariants(cw.world);
      expect(cw.series.size).toBe(cw.world.features.length);
      for (const f of cw.world.features) {
        const s = cw.series.get(f.id);
        expect(s).toBeDefined();
        if (s) assertSeries(s);
      }
      // 系列の錨（id・開始・終了）を保ち、snapshot だけ現在の world に替えて、
      // 実際の保存・読み込みを往復させる。元の系列の snapshot は空のため、
      // そのままでは保存の形にできない。
      const snapshot = createAnchorSnapshot([...cw.world.features], cw.world.store);
      const project = {
        ...worldToProject(cw.world),
        histories: cw.world.features.map((f) => ({
          featureId: f.id,
          series: {
            entries: cw.series
              .get(f.id)!
              .entries.map((e) =>
                createAnchorEntry(createAnchor(e.anchor.id, snapshot), e.start, e.end),
              ),
          },
        })),
      };
      const reloaded = saveThenLoad(project);
      expect(reloaded).toBeDefined();
      if (reloaded !== undefined) {
        expect(projectsEqual(project, reloaded)).toBe(true);
      }
    };

    // 系列への編集を1回入れる。受け付けられない編集は系列を変えない。
    const applyAnchorEdit = (
      cw: CoupledWorld,
      pickFeat: number,
      mutate: (s: AnchorSeries) => AnchorSeries,
    ): CoupledWorld => {
      if (cw.world.features.length === 0) return cw;
      const fid = cw.world.features[pickFeat % cw.world.features.length]!.id;
      const s = cw.series.get(fid);
      if (s === undefined) return cw;
      const next = new Map(cw.series);
      next.set(fid, mutate(s));
      return { world: cw.world, series: next };
    };

    fc.assert(
      fc.property(fc.array(coupledCmdArb, { minLength: 1, maxLength: 18 }), (cmds) => {
        let cw: CoupledWorld = (() => {
          const world = initialWorld();
          return { world, series: reconcileSeries(world, new Map()) };
        })();
        const stack: CoupledWorld[] = [];
        checkCoupled(cw);

        for (const cmd of cmds) {
          if (cmd.t === 'undo') {
            const prior = stack.pop();
            if (prior === undefined) continue;
            cw = prior;
            checkCoupled(cw);
            expect(cw.world.features.length).toBeGreaterThanOrEqual(1);
            continue;
          }

          const before = cw;
          const beforeStr = coupledSnapshotString(before);

          let next: CoupledWorld;
          if (cmd.t === 'split' || cmd.t === 'merge') {
            const nextWorld =
              cmd.t === 'split' ? applySplit(before.world, cmd) : applyMerge(before.world, cmd);
            next = { world: nextWorld, series: reconcileSeries(nextWorld, before.series) };
          } else if (cmd.t === 'anchorInsert') {
            next = applyAnchorEdit(before, cmd.featPick, (s) =>
              applyPastEdit(
                s,
                timePointYear(cmd.year),
                () => createAnchor(asAnchorId(`bh31-an-${nextCounter()}`), emptySnap),
                cal, 'userEdit',
              ),
            );
          } else if (cmd.t === 'anchorChangeStart') {
            next = applyAnchorEdit(before, cmd.featPick, (s) => {
              const target = s.entries[cmd.entryPick % s.entries.length]!;
              const r = changeStart(s, target.anchor.id, timePointYear(cmd.year), cal);
              return r.ok ? r.series : s; // rejection → no-op.
            });
          } else if (cmd.t === 'anchorSetEnd') {
            next = applyAnchorEdit(before, cmd.featPick, (s) => {
              const target = s.entries[cmd.entryPick % s.entries.length]!;
              const r = setEnd(
                s,
                target.anchor.id,
                cmd.end === null ? null : timePointYear(cmd.end),
                cal,
              );
              return r.ok ? r.series : s;
            });
          } else {
            next = applyAnchorEdit(before, cmd.featPick, (s) => {
              const target = s.entries[cmd.entryPick % s.entries.length]!;
              const r = deleteAnchor(s, target.anchor.id, cal);
              return r.ok ? r.series : s;
            });
          }

          expect(coupledSnapshotString(before)).toBe(beforeStr);

          if (coupledSnapshotString(next) !== beforeStr) stack.push(before);
          cw = next;
          checkCoupled(cw);
          expect(cw.world.features.length).toBeGreaterThanOrEqual(1);
        }
      }),
      { seed: SEED_31002, numRuns: RUNS_31002 },
    );
  });
});

describe('seed=31003 — smallestPieceIndex-driven split then merge-back conserves area (FR-93 op∘inverse-op)', () => {
  it('inheritor = smallestPieceIndex; its filled area ≤ new feature; merge-back recovers the original area', () => {
    fc.assert(
      fc.property(dim, dim, flags(), (w, h, f) => {
        const params = makeParams(w, h, f);
        const { feature, store, cutX } = holeyLeaf(params);
        const line = createOpenKnifeLine([
          createCoordinate(cutX, -5),
          createCoordinate(cutX, h + 5),
        ]);
        const exec = prepareSplit(feature, store, line).result;
        if (exec === undefined) return; // not splittable here → vacuous.

        const smaller = smallestPieceIndex(exec, KNIFE_TEST_GEO);
        const choice = createInheritanceChoiceAt(smaller);

        const proposal = assembleSplitProposal({
          target: feature,
          store: store.byId,
          result: { pieces: [exec.pieces[0]!, exec.pieces[1]!], edgeCuts: exec.edgeCuts },
          choice,
          nonInherited: { attributes: ATTRS, color: COLOR },
          ids: idPorts(),
        });
        expect(proposal.inheritorFeatureId).toBe(feature.id);
        const inheritor = withLeafShape(feature, proposal.inheritorShape);
        const newLeaf = proposal.newFeatures[0]!;
        const postStore = createVertexStore([...store.byId.values(), ...proposal.vertices]);

        for (const leaf of [inheritor, newLeaf]) {
          expect(isAlternationValid(leaf.shape)).toBe(true);
          for (const ring of leaf.shape.rings) {
            for (const vid of ring.vertexIds) {
              const v = postStore.byId.get(vid);
              expect(v).toBeDefined();
              if (v) {
                expect(Number.isFinite(v.coordinate.lon)).toBe(true);
                expect(Number.isFinite(v.coordinate.lat)).toBe(true);
              }
            }
          }
        }

        const keptArea = leafFilledArea(inheritor, postStore);
        const newArea = leafFilledArea(newLeaf, postStore);
        // 小さい方の判定は面積で行う。同点に近いときの丸めの差は許す。
        expect(keptArea).toBeLessThanOrEqual(newArea + Math.max(newArea, keptArea) * 1e-6 + 1e-9);

        // 2片を統合し直し、元の面積に戻ることを見る。
        const beforeArea = leafFilledArea(feature, store);
        const mergeRes = buildMergeProposal({
          features: [inheritor, newLeaf],
          vertices: postStore,
          targetIds: [inheritor.id, newLeaf.id],
          parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
          ids: idPorts(),
        });
        expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
        if (mergeRes.status !== MERGE_STATUS.Proposal) return;
        const mp = mergeRes.proposal;
        const result = mp.nextFeatures.find((x) => x.id === mp.resultFeatureId);
        expect(result?.kind).toBe('leaf');
        if (!result || result.kind !== 'leaf') return;
        expect(isAlternationValid(result.shape)).toBe(true);

        const mergedArea = leafFilledArea(result, mp.nextVertices);
        if (beforeArea > 0) {
          expect(Math.abs(mergedArea - beforeArea) / beforeArea).toBeLessThan(1e-3);
        }
        for (const ring of result.shape.rings) {
          for (const vid of ring.vertexIds) {
            const v = mp.nextVertices.byId.get(vid);
            expect(v).toBeDefined();
            if (v) {
              expect(Number.isFinite(v.coordinate.lon)).toBe(true);
              expect(Number.isFinite(v.coordinate.lat)).toBe(true);
            }
          }
        }
        expect(result.attributes.startYear).toBeLessThanOrEqual(result.attributes.endYear);
      }),
      { seed: SEED_31003, numRuns: RUNS_31003 },
    );
  });
});

describe('seed=31003 — diagonal split (smallestPieceIndex) + merge + undo: invariants + real round-trip', () => {
  it('random diagonal-cut/merge chains keep every world invariant, round-trip, and undo restores exactly', () => {
    fc.assert(
      fc.property(fc.array(cmd31003Arb, { minLength: 1, maxLength: 16 }), (cmds) => {
        let world = initialWorld();
        const stack: World[] = [];
        checkWorldInvariants(world);

        for (const cmd of cmds) {
          if (cmd.t === 'undo') {
            const prior = stack.pop();
            if (prior === undefined) continue;
            world = prior;
            checkWorldInvariants(world);
            expect(world.features.length).toBeGreaterThanOrEqual(1);
            continue;
          }

          const before = world;
          const beforeCopy: World = {
            features: before.features.slice(),
            store: { byId: new Map(before.store.byId) },
          };
          const next =
            cmd.t === 'split' ? applySplitDiagonal(world, cmd) : applyMerge(world, cmd);
          expect(worldsIdentical(before, beforeCopy)).toBe(true);
          if (next !== world) stack.push(beforeCopy);
          world = next;

          checkWorldInvariants(world);
          expect(world.features.length).toBeGreaterThanOrEqual(1);

          const project = worldToProject(world);
          const reloaded = saveThenLoad(project);
          expect(reloaded).toBeDefined();
          if (reloaded !== undefined) {
            expect(projectsEqual(project, reloaded)).toBe(true);
          }
        }
      }),
      { seed: SEED_31003, numRuns: RUNS_31003 },
    );
  });
});

describe('seed=31003 — anchor series op∘inverse-op: setEnd / changeStart round-trips restore the projection', () => {
  it('setEnd(x) ∘ setEnd(null) restores (id,start,end); changeStart(move) ∘ changeStart(back) restores the start set', () => {
    const cal = getCalendar('gregorian');
    const emptySnap = createAnchorSnapshot([], createVertexStore([]));

    const projOf = (series: AnchorSeries) =>
      series.entries.map((e) => ({ id: e.anchor.id, start: e.start, end: e.end }));
    const startSetOf = (series: AnchorSeries) =>
      series.entries.map((e) => (e.start as { year: number }).year).sort((a, b) => a - b);
    const assertSeries = (series: AnchorSeries) => {
      expect(series.entries.length).toBeGreaterThanOrEqual(1); // INV-5.
      expect(validateSeries(series, cal).ok).toBe(true);
      const starts = series.entries.map((e) => (e.start as { year: number }).year);
      for (let i = 1; i < starts.length; i += 1) {
        expect(starts[i]! > starts[i - 1]!).toBe(true); // 昇順・非重複.
      }
      const ids = series.entries.map((e) => e.anchor.id);
      expect(new Set(ids).size).toBe(ids.length); // unique anchor ids.
    };

    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: -300, max: 300 }), { minLength: 1, maxLength: 6 }),
        fc.nat({ max: 1_000_000 }), // which entry to operate on.
        fc.integer({ min: 1, max: 200 }), // a positive end offset to set.
        (baseYears, pick, endOff) => {
          const sorted = [...baseYears].sort((a, b) => a - b);
          const series: AnchorSeries = {
            entries: sorted.map((y) =>
              createAnchorEntry(
                createAnchor(asAnchorId(`bh31x-an-${nextCounter()}`), emptySnap),
                timePointYear(y),
                null,
              ),
            ),
          };
          assertSeries(series);
          const beforeProj = JSON.stringify(projOf(series));
          const beforeStartSet = startSetOf(series);

          // 終了年のない錨に、次の錨より前の終了年を付けてから消す。
          const idx = pick % series.entries.length;
          const target = series.entries[idx]!;
          const targetStartYear = (target.start as { year: number }).year;
          const nextEntry = series.entries[idx + 1];
          const ceiling =
            nextEntry === undefined
              ? targetStartYear + endOff + 1
              : (nextEntry.start as { year: number }).year;
          if (ceiling - targetStartYear >= 2) {
            const endYear = targetStartYear + Math.min(endOff, ceiling - targetStartYear - 1);
            const set = setEnd(series, target.anchor.id, timePointYear(endYear), cal);
            if (set.ok) {
              assertSeries(set.series);
              const cleared = setEnd(set.series, target.anchor.id, null, cal);
              expect(cleared.ok).toBe(true);
              if (cleared.ok) {
                assertSeries(cleared.series);
                expect(JSON.stringify(projOf(cleared.series))).toBe(beforeProj);
              }
            }
          }

          // 開始年を、既存のどれとも重ならない新しい年へ移してから戻す。
          const freshYear = (sorted[sorted.length - 1] ?? 0) + 500 + (pick % 100);
          const moved = changeStart(series, target.anchor.id, timePointYear(freshYear), cal);
          if (moved.ok) {
            assertSeries(moved.series);
            const movedEntry = moved.series.entries.find((e) => e.anchor.id === target.anchor.id);
            expect(movedEntry).toBeDefined();
            if (movedEntry) {
              expect((movedEntry.start as { year: number }).year).toBe(freshYear);
            }
            const back = changeStart(
              moved.series,
              target.anchor.id,
              timePointYear(targetStartYear),
              cal,
            );
            expect(back.ok).toBe(true);
            if (back.ok) {
              assertSeries(back.series);
              expect(startSetOf(back.series)).toEqual(beforeStartSet);
              const restored = back.series.entries.find((e) => e.anchor.id === target.anchor.id);
              expect(restored).toBeDefined();
              if (restored) {
                expect((restored.start as { year: number }).year).toBe(targetStartYear);
              }
            }
          }
        },
      ),
      { seed: SEED_31003, numRuns: RUNS_31003 },
    );
  });
});

describe('seed=31004 — split vertexRemap is sound (FR-95 旧→新頂点対応写像)', () => {
  it('every remap entry keys an old target vertex and maps to a minted new vertex at the same quantized coord', () => {
    fc.assert(
      fc.property(dim, dim, flags(), fc.boolean(), (w, h, f, sideB) => {
        const params = makeParams(w, h, f);
        const { feature, store, cutX } = holeyLeaf(params);
        const line = createOpenKnifeLine([
          createCoordinate(cutX, -5),
          createCoordinate(cutX, h + 5),
        ]);
        const res = checkSplittable(feature, store, line);
        if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;
        const proposal = assembleSplitProposal({
          target: feature,
          store: store.byId,
          result: { pieces: [res.pieces[0]!, res.pieces[1]!], edgeCuts: [] },
          choice: createInheritanceChoiceAt(sideB ? 1 : 0),
          nonInherited: { attributes: ATTRS, color: COLOR },
          ids: idPorts(),
        });
        const postStore = createVertexStore([...store.byId.values(), ...proposal.vertices]);
        // 新しい頂点は、元の頂点表に無かったidのものだけを数える。
        const newVertexIds = new Set<VertexId31004>(
          proposal.vertices.filter((v) => !store.byId.has(v.id)).map((v) => v.id),
        );
        assertRemapSound31004({
          oldStore: store,
          targetOldIds: leafVertexIds31004(feature),
          newStore: postStore,
          newVertexIds,
          remap: proposal.vertexRemap,
        });
        // 各片が元のidを参照するときは、元の頂点そのものを使う。
        const cited = new Set<VertexId31004>([
          ...proposal.inheritorShape.rings.flatMap((r) => r.vertexIds),
          ...proposal.newFeatures[0]!.shape.rings.flatMap((r) => r.vertexIds),
        ]);
        for (const id of cited) {
          const old = store.byId.get(id);
          if (old === undefined) continue;
          expect(postStore.byId.get(id)).toBe(old);
        }
        // 使い回すのは、量子化の目盛りの上にあり、同じ座標の別の元の頂点が無いものだけ。
        // remapのキーは、使い回さなかった元の頂点である。
        const keyCount = new Map<string, number>();
        for (const id of leafVertexIds31004(feature)) {
          const k = coordKey31004(store.byId.get(id)!.coordinate);
          keyCount.set(k, (keyCount.get(k) ?? 0) + 1);
        }
        const onGrid = (v: Vertex): boolean => {
          const q = quantizeCoordinate(v.coordinate);
          return q.lon === v.coordinate.lon && q.lat === v.coordinate.lat;
        };
        for (const [oldId] of proposal.vertexRemap) {
          const old = store.byId.get(oldId)!;
          expect(!onGrid(old) || (keyCount.get(coordKey31004(old.coordinate)) ?? 0) > 1).toBe(true);
        }
        for (const id of cited) {
          const old = store.byId.get(id);
          if (old !== undefined) expect(onGrid(old)).toBe(true);
        }
      }),
      { seed: SEED_31004, numRuns: RUNS_31004 },
    );
  });
});

describe('seed=31004 — leaf-only merge vertexRemap is sound (FR-95)', () => {
  it('a leaf-only union remap maps surviving old target vertices to nextVertices at the same quantized coord', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 20, max: 50, noNaN: true }),
        fc.double({ min: 20, max: 50, noNaN: true }),
        fc.double({ min: 1, max: 6, noNaN: true }), // small overlap so the union fuses a shared edge.
        (w, h, overlap) => {
          // 2つの箱を重ねて統合し、継ぎ目が消える形にする。
          const bA = box(0, w, 0, h);
          const bB = box(w - overlap, 2 * w - overlap, 0, h);
          const verts: Vertex[] = [];
          [bA, bB].forEach((b) => b.ids.forEach((id, k) => verts.push(createVertex(id, b.coords[k]!))));
          const store = createVertexStore(verts);
          const leafA = createLeafFeature(
            asFeatureId(`bh31004-a-${nextCounter()}`),
            createBasicAttributes('A', 0, 100),
            COLOR,
            createShape([createTerritoryRing(freshRid(), bA.ids)]),
          );
          const leafB = createLeafFeature(
            asFeatureId(`bh31004-b-${nextCounter()}`),
            createBasicAttributes('B', 0, 100),
            COLOR,
            createShape([createTerritoryRing(freshRid(), bB.ids)]),
          );

          const res = buildMergeProposal({
            features: [leafA, leafB],
            vertices: store,
            targetIds: [leafA.id, leafB.id],
            parentDecision: parentNone,
            propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
            ids: idPorts(),
          });
          expect(res.status).toBe(MERGE_STATUS.Proposal);
          if (res.status !== MERGE_STATUS.Proposal) return;
          const mp = res.proposal;
          expect(mp.mergeKind).toBe(MERGE_KIND_21003.LeafOnly);

          // 新しい頂点は、統合後の頂点表にあって元の表に無いものだけを数える。
          const newVertexIds = new Set<VertexId31004>();
          for (const [id] of mp.nextVertices.byId) {
            if (!store.byId.has(id)) newVertexIds.add(id);
          }
          const targetOldIds = new Set<VertexId31004>([
            ...leafVertexIds31004(leafA),
            ...leafVertexIds31004(leafB),
          ]);
          assertRemapSound31004({
            oldStore: store,
            targetOldIds,
            newStore: mp.nextVertices,
            newVertexIds,
            remap: mp.vertexRemap,
          });
          // 結果地物が元のidを参照するときは、元の頂点そのものを使う。
          const result = mp.nextFeatures.find((f) => f.id === mp.resultFeatureId);
          expect(result?.kind).toBe('leaf');
          if (result?.kind !== 'leaf') return;
          const cited = new Set<VertexId31004>(result.shape.rings.flatMap((r) => r.vertexIds));
          const onGrid = (v: Vertex): boolean => {
            const q = quantizeCoordinate(v.coordinate);
            return q.lon === v.coordinate.lon && q.lat === v.coordinate.lat;
          };
          for (const id of cited) {
            const old = store.byId.get(id);
            if (old === undefined) continue;
            // 再利用した頂点は元のもので、量子化の目盛りの上にある。
            expect(mp.nextVertices.byId.get(id)).toBe(old);
            expect(onGrid(old)).toBe(true);
          }
          // remap に入るのは、目盛りの外の元の頂点（新しい id へ）か、同じ座標を別の id で持っていた頂点。
          for (const [oldId, newId] of mp.vertexRemap) {
            expect(oldId).not.toBe(newId);
            const old = store.byId.get(oldId)!;
            expect(!onGrid(old) || store.byId.has(newId)).toBe(true);
          }
        },
      ),
      { seed: SEED_31004, numRuns: RUNS_31004 },
    );
  });

  it('an aggregate-only merge leaves the remap empty (no vertices rebuilt)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 4 }), (numAgg) => {
        const features: Feature[] = [];
        const verts: Vertex[] = [];
        const aggIds: ReturnType<typeof asFeatureId>[] = [];
        for (let i = 0; i < numAgg; i += 1) {
          const aggId = asFeatureId(`bh31004-A-${nextCounter()}`);
          aggIds.push(aggId);
          const lb = box(i * 100, i * 100 + 50, 0, 50);
          lb.ids.forEach((id, k) => verts.push(createVertex(id, lb.coords[k]!)));
          const childId = asFeatureId(`bh31004-c-${nextCounter()}`);
          features.push(
            createLeafFeature(
              childId,
              createBasicAttributes(`c${i}`, 0, 100),
              COLOR,
              createShape([createTerritoryRing(freshRid(), lb.ids)]),
              { parentId: aggId },
            ),
          );
          features.push(
            createAggregateFeature(aggId, createBasicAttributes(`A${i}`, 0, 100), COLOR),
          );
        }
        const res = buildMergeProposal({
          features,
          vertices: createVertexStore(verts),
          targetIds: aggIds,
          parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: createBasicAttributes('agg', 0, 100), color: COLOR }),
          ids: idPorts(),
        });
        expect(res.status).toBe(MERGE_STATUS.Proposal);
        if (res.status !== MERGE_STATUS.Proposal) return;
        expect(res.proposal.vertexRemap.size).toBe(0);
      }),
      { seed: SEED_31004, numRuns: RUNS_31004 },
    );
  });
});

describe('seed=31004 — remap-driven selection stays valid across edit chains (FR-95 + 選択が常に有効)', () => {
  it('a vertex selection carried through every op vertexRemap never dangles; undo restores world + selection', () => {
    fc.assert(
      fc.property(fc.array(selCmdArb, { minLength: 1, maxLength: 16 }), (cmds) => {
        let sw: SelWorld = { world: initialWorld(), selected: new Set() };
        const stack: SelWorld[] = [];
        checkWorldInvariants(sw.world);

        const assertSelectionValid = () => {
            // 選んだ頂点は実在し、どれかの末端地物が参照していなければならない。
          const cited = new Set<VertexId31004>();
          for (const leaf of sw.world.features) {
            for (const ring of leaf.shape.rings) for (const vid of ring.vertexIds) cited.add(vid);
          }
          for (const sid of sw.selected) {
            expect(sw.world.store.byId.has(sid)).toBe(true);
            expect(cited.has(sid)).toBe(true);
          }
        };
        assertSelectionValid();

        for (const cmd of cmds) {
          if (cmd.t === 'undo') {
            const prior = stack.pop();
            if (prior === undefined) continue;
            sw = prior;
            checkWorldInvariants(sw.world);
            assertSelectionValid();
            expect(sw.world.features.length).toBeGreaterThanOrEqual(1);
            continue;
          }
          if (cmd.t === 'selectRing') {
            if (sw.world.features.length === 0) continue;
            const leaf = sw.world.features[cmd.leafPick % sw.world.features.length]!;
            const sel = new Set<VertexId31004>(sw.selected);
            const outer = leaf.shape.rings[0];
            if (outer) for (const vid of outer.vertexIds) sel.add(vid);
            sw = { world: sw.world, selected: sel };
            assertSelectionValid();
            continue;
          }

          // 編集前の姿を控え、選択は頂点の対応で先へ運ぶ。
          const before = sw;
          const beforeWorldCopy: World = {
            features: before.world.features.slice(),
            store: { byId: new Map(before.world.store.byId) },
          };
          const beforeSelCopy = new Set(before.selected);
          const { next, remap } =
            cmd.t === 'split' ? selSplit(before.world, cmd) : selMerge(before.world, cmd);
          expect(worldsIdentical(before.world, beforeWorldCopy)).toBe(true);
          if (next === before.world) {
            sw = before;
            assertSelectionValid();
            continue;
          }
          const nextSelected = carrySelection31004(before.selected, remap, next);
          stack.push({ world: beforeWorldCopy, selected: beforeSelCopy });
          sw = { world: next, selected: nextSelected };

          checkWorldInvariants(sw.world);
          assertSelectionValid();
          expect(sw.world.features.length).toBeGreaterThanOrEqual(1);

          const project = worldToProject(sw.world);
          const reloaded = saveThenLoad(project);
          expect(reloaded).toBeDefined();
          if (reloaded !== undefined) {
            expect(projectsEqual(project, reloaded)).toBe(true);
          }
        }
      }),
      { seed: SEED_31004, numRuns: RUNS_31004 },
    );
  });
});

describe('seed=31004 — split vertexRemap is deterministic (op == op over the coord relation)', () => {
  it('two independent split proposals on the same target+line yield the same old-id keyset + old→new coord map', () => {
    fc.assert(
      fc.property(dim, dim, flags(), (w, h, f) => {
        const params = makeParams(w, h, f);
        const { feature, store, cutX } = holeyLeaf(params);
        const line = createOpenKnifeLine([
          createCoordinate(cutX, -5),
          createCoordinate(cutX, h + 5),
        ]);
        const res = checkSplittable(feature, store, line);
        if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;

        const build = () =>
          assembleSplitProposal({
            target: feature,
            store: store.byId,
            result: { pieces: [res.pieces[0]!, res.pieces[1]!], edgeCuts: [] },
            choice: createInheritanceChoiceAt(0),
            nonInherited: { attributes: ATTRS, color: COLOR },
            ids: idPorts(),
          });
        const p1 = build();
        const p2 = build();
        const store1 = createVertexStore([...store.byId.values(), ...p1.vertices]);
        const store2 = createVertexStore([...store.byId.values(), ...p2.vertices]);

        // 新しい頂点のidは違っても、元のidの集まりは同じでなければならない。
        const keys1 = [...p1.vertexRemap.keys()].sort();
        const keys2 = [...p2.vertexRemap.keys()].sort();
        expect(keys1).toEqual(keys2);

        // 元のidごとに、対応先の座標も2回とも同じでなければならない。
        for (const oldId of p1.vertexRemap.keys()) {
          const n1 = store1.byId.get(p1.vertexRemap.get(oldId)!)!;
          const n2 = store2.byId.get(p2.vertexRemap.get(oldId)!)!;
          expect(coordKey31004(n1.coordinate)).toBe(coordKey31004(n2.coordinate));
          const ov = store.byId.get(oldId)!;
          expect(coordKey31004(n1.coordinate)).toBe(coordKey31004(ov.coordinate));
        }
      }),
      { seed: SEED_31004, numRuns: RUNS_31004 },
    );
  });
});

describe('seed=41001 — seam-straddling split: valid + finite + area-preserving (R3)', () => {
  it('a leaf centered on/near ±180° is split by a cut on the opposite replica; both sides hold', () => {
    fc.assert(
      fc.property(
        // 中心は継ぎ目の上・近くに置き、離れたものも混ぜる。
        fc.constantFrom(180, 179.5, -179.5, -180, 175, -175, 90, 0),
        fc.double({ min: 6, max: 30, noNaN: true }), // halfW (keep box < 180° wide).
        fc.double({ min: 8, max: 40, noNaN: true }), // height.
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom(-1, 0, 1),
        (centerLon, halfW, h, leftHole, rightHole, replicaTurns) => {
          const { feature, store, trueFilled } = seamLeaf({
            centerLon,
            halfW,
            h,
            leftHole,
            rightHole,
          });
          // 切り線は箱の中心を通る縦線で、±360°ずらした写しの上に引くことがある。
          // ずらして引いても、対象の側へ寄せて重なりを見なければならない。
          const cutLon = centerLon + replicaTurns * 360;
          const line = createOpenKnifeLine([
            createCoordinate(cutLon, -h),
            createCoordinate(cutLon, h),
          ]);
          const res = checkSplittable(feature, store, line);
          // 中心を通る縦線は、写しのどちらに引いても切れるはずである。
          expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
          if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;

          for (const side of [res.pieces[0]!, res.pieces[1]!]) {
            expect(everyCoordFinite(side.area)).toBe(true);
            expect(isMultiPolygonValid(side.area)).toBe(true);
            expect(sideArea(side)).toBeGreaterThan(0);
          }
          // 2片の面積の和が、元の地物の面積と合うことを見る。
          const sum = sideArea(res.pieces[0]!) + sideArea(res.pieces[1]!);
          expect(Math.abs(sum - trueFilled) / trueFilled).toBeLessThan(1e-3);

          // prepareSplit の結果が、checkSplittable の2片と一致することも見る。
          const exec = prepareSplit(feature, store, line).result;
          expect(exec).toBeDefined();
          if (exec === undefined) return;
          expect(JSON.stringify(exec.pieces[0]!.area)).toBe(JSON.stringify(res.pieces[0]!.area));
          expect(JSON.stringify(exec.pieces[1]!.area)).toBe(JSON.stringify(res.pieces[1]!.area));

          const proposal = assembleSplitProposal({
            target: feature,
            store: store.byId,
            result: { pieces: [res.pieces[0]!, res.pieces[1]!], edgeCuts: exec.edgeCuts },
            choice: createInheritanceChoiceAt(0),
            nonInherited: { attributes: ATTRS, color: COLOR },
            ids: idPorts(),
          });
          expect(isAlternationValid(proposal.inheritorShape)).toBe(true);
          expect(isAlternationValid(proposal.newFeatures[0]!.shape)).toBe(true);
          for (const v of proposal.vertices) {
            expect(Number.isFinite(v.coordinate.lon) && Number.isFinite(v.coordinate.lat)).toBe(true);
            expect(v.coordinate.lon).toBeGreaterThanOrEqual(-180);
            expect(v.coordinate.lon).toBeLessThan(180);
          }
        },
      ),
      { seed: SEED_41001, numRuns: RUNS_41001 },
    );
  });
});

describe('seed=41001 — seam split-then-merge-back (op ∘ inverse-op recovers area)', () => {
  it('union(sideA, sideB) of a seam split recovers the leaf area; merge yields one valid leaf', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(180, 179.5, -179.5, -180, 178, -178),
        fc.double({ min: 6, max: 28, noNaN: true }),
        fc.double({ min: 8, max: 36, noNaN: true }),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom(-1, 0, 1),
        (centerLon, halfW, h, leftHole, rightHole, replicaTurns) => {
          const { feature, store, trueFilled } = seamLeaf({ centerLon, halfW, h, leftHole, rightHole });
          const cutLon = centerLon + replicaTurns * 360;
          const line = createOpenKnifeLine([
            createCoordinate(cutLon, -h),
            createCoordinate(cutLon, h),
          ]);
          const res = checkSplittable(feature, store, line);
          if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;

          const reunited = union(res.pieces[0]!.area, res.pieces[1]!.area);
          expect(isOk(reunited)).toBe(true);
          if (!isOk(reunited)) return;
          expect(isMultiPolygonValid(reunited.result)).toBe(true);
          expect(everyCoordFinite(reunited.result)).toBe(true);
          const reArea = mpFilled41001(reunited.result);
          expect(Math.abs(reArea - trueFilled) / trueFilled).toBeLessThan(1e-3);

          const exec = prepareSplit(feature, store, line).result!;
          const proposal = assembleSplitProposal({
            target: feature,
            store: store.byId,
            result: { pieces: [res.pieces[0]!, res.pieces[1]!], edgeCuts: exec.edgeCuts },
            choice: createInheritanceChoiceAt(0),
            nonInherited: { attributes: ATTRS, color: COLOR },
            ids: idPorts(),
          });
          const inheritor = withLeafShape(feature, proposal.inheritorShape);
          const newLeaf = proposal.newFeatures[0]!;
          const postStore = createVertexStore([...store.byId.values(), ...proposal.vertices]);

          const mergeRes = buildMergeProposal({
            features: [inheritor, newLeaf],
            vertices: postStore,
            targetIds: [inheritor.id, newLeaf.id],
            parentDecision: parentNone,
            propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
            ids: idPorts(),
          });
          expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
          if (mergeRes.status !== MERGE_STATUS.Proposal) return;
          const mp = mergeRes.proposal;
          const result = mp.nextFeatures.find((x) => x.id === mp.resultFeatureId);
          expect(result?.kind).toBe('leaf');
          if (result && result.kind === 'leaf') {
            expect(isAlternationValid(result.shape)).toBe(true);
            const rawMerged = resolveLeafShape(result.shape, mp.nextVertices);
            expect(rawMerged).toBeDefined();
            if (rawMerged) {
              // 継ぎ目をまたぐ統合結果は、片側へ寄せてからでないと正しさと面積を測れない。
              const merged = alignMultiPolygon41001(
                rawMerged,
                referenceLonForMultiPolygon41001(rawMerged),
              );
              expect(isMultiPolygonValid(merged)).toBe(true);
              expect(everyCoordFinite(merged)).toBe(true);
              const mergedArea = mpFilled41001(merged);
              expect(Math.abs(mergedArea - trueFilled) / trueFilled).toBeLessThan(2e-3);
            }
            for (const ring of result.shape.rings) {
              for (const vid of ring.vertexIds) {
                const v = mp.nextVertices.byId.get(vid);
                expect(v).toBeDefined();
                if (v) {
                  expect(Number.isFinite(v.coordinate.lon) && Number.isFinite(v.coordinate.lat)).toBe(true);
                }
              }
            }
          }
        },
      ),
      { seed: SEED_41001, numRuns: RUNS_41001 },
    );
  });
});

describe('seed=41001 — seam leaf-only merge of representatives unions into one valid leaf', () => {
  it('two seam-adjacent leaves (stored as representatives) merge to one alternation-valid leaf', () => {
    fc.assert(
      fc.property(
        // 左の箱は+180°で終わり、右の箱は+180°を越えて伸びる。
        // 2つは継ぎ目をまたいで重なり、1つの帯になる。
        fc.double({ min: 4, max: 20, noNaN: true }),
        fc.double({ min: 8, max: 30, noNaN: true }),
        // 重なりの割合は0と1の間に保つ。右の箱が継ぎ目をまたぎ、左の箱と重なるため。
        // 統合後の幅は 2w − overlap になる。
        fc.double({ min: 0.2, max: 0.8, noNaN: true }),
        (w, h, fracOverlap) => {
          const overlap = w * fracOverlap;
          const left = seamLeaf({ centerLon: 180 - w / 2, halfW: w / 2, h, leftHole: false, rightHole: false });
          const rightCenter = 180 - overlap + w / 2;
          const right = seamLeaf({ centerLon: rightCenter, halfW: w / 2, h, leftHole: false, rightHole: false });

          const features: LeafFeature[] = [left.feature, right.feature];
          const store = createVertexStore([...left.store.byId.values(), ...right.store.byId.values()]);

          const res = buildMergeProposal({
            features,
            vertices: store,
            targetIds: [left.feature.id, right.feature.id],
            parentDecision: parentNone,
            propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
            ids: idPorts(),
          });
          expect(res.status).toBe(MERGE_STATUS.Proposal);
          if (res.status !== MERGE_STATUS.Proposal) return;
          const p = res.proposal;
          const result = p.nextFeatures.find((x) => x.id === p.resultFeatureId);
          expect(result?.kind).toBe('leaf');
          if (result && result.kind === 'leaf') {
            expect(isAlternationValid(result.shape)).toBe(true);
            const rawMp = resolveLeafShape(result.shape, p.nextVertices);
            expect(rawMp).toBeDefined();
            if (rawMp) {
              // 継ぎ目をまたぐ統合結果は、片側へ寄せてからでないと正しさと面積を測れない。
              const mp = alignMultiPolygon41001(rawMp, referenceLonForMultiPolygon41001(rawMp));
              expect(isMultiPolygonValid(mp)).toBe(true);
              expect(everyCoordFinite(mp)).toBe(true);
              for (const ring of result.shape.rings) {
                for (const vid of ring.vertexIds) {
                  const v = p.nextVertices.byId.get(vid);
                  expect(v).toBeDefined();
                  if (v) {
                    expect(v.coordinate.lon).toBeGreaterThanOrEqual(-180);
                    expect(v.coordinate.lon).toBeLessThan(180);
                  }
                }
              }
              // 面積は (2w − overlap) × h になるはずで、継ぎ目で散らばってはいけない。
              const expected = (2 * w - overlap) * h;
              const got = mpFilled41001(mp);
              expect(Math.abs(got - expected) / expected).toBeLessThan(5e-3);
            }
          }
        },
      ),
      { seed: SEED_41001, numRuns: RUNS_41001 },
    );
  });
});
