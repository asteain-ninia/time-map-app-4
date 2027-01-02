// split-merge-knife-geometry の検査 1/3。全体の説明と共有の生成器は split-merge-knife-geometry.arbitraries.ts。
// ファイル単位でしか並列に分配されないため分けている（開発ガイド §1.12）。

import fc from 'fast-check';
import { describe, it } from 'vitest';

import { expect } from '../../test-support/fast-expect';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, withLeafShape, type LeafFeature } from '../feature';
import { asFeatureId } from '../ids';
import { createShape, createTerritoryRing, isAlternationValid } from '../ring';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { isMultiPolygonValid, type GeoMultiPolygon, union, isOk } from '../geometry/index';
import { createClosedKnifeLine, createOpenKnifeLine } from '../knife/knife-line';
import { SPLIT_CHECK_STATUS, checkSplittable, prepareSplit, smallestPieceIndex } from '../knife/split-geometry';
import { assembleSplitProposal, createInheritanceChoiceAt } from '../knife/proposal';
import { MERGE_STATUS, buildMergeProposal } from '../merge/proposal';
import { parentNone, parentCreate, parentExisting, propertyNew, propertyInherit } from '../merge/decision';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, validateSeries } from '../anchor-series';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { asAnchorId } from '../ids';
import { walkToRoot } from '../hierarchy/forest';
import type { Feature } from '../feature';
import { serialize, manifestToProject, projectsEqual } from '../persistence/serialize';
import { parseManifest, isParsed } from '../persistence/boundary';
import { createClosedKnifeLine as createClosedKnifeLine21002 } from '../knife/knife-line';
import { changeStart, setEnd, deleteAnchor, applyPastEdit, type AnchorSeries } from '../anchor-series';
import { MERGE_KIND as MERGE_KIND_21003 } from '../merge/proposal';
import { withParentId as withParentId21003 } from '../feature';
import { MERGE_REJECT, validateMergePreconditions, isVerticallyRelated } from '../merge/precondition';
import {
  ATTRS,
  COLOR,
  RUNS,
  RUNS_1004,
  RUNS_21001,
  RUNS_21002,
  RUNS_21003,
  RUNS_21004,
  SEED,
  SEED_1004,
  SEED_21001,
  SEED_21002,
  SEED_21003,
  SEED_21004,
  STATEFUL_RUNS,
  STATEFUL_SEED,
  STD_PROP,
  type World,
  anchorCmdArb,
  applyCmd,
  applyForestCmd,
  applyMerge,
  applyMergeInherit,
  applySplit,
  applySplitOriented,
  box,
  checkForestWorldInvariants,
  checkWorldInvariants,
  cmd1004Arb,
  cmd21001Arb,
  cmdArb,
  dim,
  everyCoordFinite,
  featureWorldSnapshot,
  filledArea,
  flags,
  flatLeafWorld,
  forestCmdArb,
  freshRid,
  holeyLeaf,
  idPorts,
  initialForestWorld,
  initialWorld,
  leafFilledArea,
  makeParams,
  mpFilledArea,
  nextCounter,
  saveThenLoad,
  sideArea,
  worldToProject,
  worldToProject21003,
  worldsIdentical,
} from './split-merge-knife-geometry.arbitraries';
import { createGeoParams } from '../geo/geo-params';
import { multiPolygonAreaKm2 } from '../geo/geodesy';
import { childIdsIn } from '../hierarchy/fixtures-existence';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

describe('split geometry invariants (fast-check, seed=1001)', () => {
  it('open vertical cut: both sides are valid, finite, alternation-correct, area-preserving', () => {
    fc.assert(
      fc.property(dim, dim, flags(), (w, h, f) => {
        const params = makeParams(w, h, f);
        const { feature, store, cutX } = holeyLeaf(params);
        const line = createOpenKnifeLine([
          createCoordinate(cutX, -5),
          createCoordinate(cutX, h + 5),
        ]);
        const res = checkSplittable(feature, store, line);
        expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
        if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;

        for (const side of [res.pieces[0]!, res.pieces[1]!]) {
          expect(everyCoordFinite(side.area)).toBe(true);
          expect(isMultiPolygonValid(side.area)).toBe(true);
          expect(sideArea(side)).toBeGreaterThan(0);
        }

        const sum = sideArea(res.pieces[0]!) + sideArea(res.pieces[1]!);
        const whole = filledArea(params);
        expect(Math.abs(sum - whole) / whole).toBeLessThan(1e-3);

        // Rebuilt shapes alternate (FR-24) on both sides.
        const proposal = assembleSplitProposal({
          target: feature,
          store: store.byId,
          result: { pieces: [res.pieces[0]!, res.pieces[1]!], edgeCuts: [] },
          choice: createInheritanceChoiceAt(0),
          nonInherited: { attributes: ATTRS, color: COLOR },
          ids: idPorts(),
        });
        expect(isAlternationValid(proposal.inheritorShape)).toBe(true);
        expect(isAlternationValid(proposal.newFeatures[0]!.shape)).toBe(true);
        for (const v of proposal.vertices) {
          expect(Number.isFinite(v.coordinate.lon) && Number.isFinite(v.coordinate.lat)).toBe(true);
        }
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it('random diagonal open cut: whenever splittable, both sides stay valid + finite + area-preserving', () => {
    fc.assert(
      fc.property(
        dim,
        dim,
        flags(),
        fc.double({ min: 0.1, max: 0.9, noNaN: true }),
        fc.double({ min: 0.1, max: 0.9, noNaN: true }),
        (w, h, f, t0, t1) => {
          const params = makeParams(w, h, f);
          const { feature, store } = holeyLeaf(params);
          // t0/t1 は外周を横切る位置を変える。
          const line = createOpenKnifeLine([
            createCoordinate(-5, h * t0),
            createCoordinate(w * 0.5, h * 0.5),
            createCoordinate(w + 5, h * t1),
          ]);
          const res = checkSplittable(feature, store, line);
          if (res.status !== SPLIT_CHECK_STATUS.Splittable) return; // non-pierce is fine.
          for (const side of [res.pieces[0]!, res.pieces[1]!]) {
            expect(everyCoordFinite(side.area)).toBe(true);
            expect(isMultiPolygonValid(side.area)).toBe(true);
            expect(sideArea(side)).toBeGreaterThan(0);
          }
          const sum = sideArea(res.pieces[0]!) + sideArea(res.pieces[1]!);
          const whole = filledArea(params);
          expect(Math.abs(sum - whole) / whole).toBeLessThan(1e-3);
        },
      ),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it('closed cut inside the left half: valid finite area-preserving split', () => {
    fc.assert(
      fc.property(dim, dim, fc.boolean(), (w, h, rightHole) => {
        const params = makeParams(w, h, { leftHole: false, enclave: false, rightHole });
        const { feature, store } = holeyLeaf(params);
        const closed = createClosedKnifeLine([
          createCoordinate(w * 0.1, h * 0.1),
          createCoordinate(w * 0.4, h * 0.1),
          createCoordinate(w * 0.4, h * 0.4),
          createCoordinate(w * 0.1, h * 0.4),
        ]);
        const res = checkSplittable(feature, store, closed);
        expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
        if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;
        for (const side of [res.pieces[0]!, res.pieces[1]!]) {
          expect(everyCoordFinite(side.area)).toBe(true);
          expect(isMultiPolygonValid(side.area)).toBe(true);
          expect(sideArea(side)).toBeGreaterThan(0);
        }
        const sum = sideArea(res.pieces[0]!) + sideArea(res.pieces[1]!);
        const whole = filledArea(params);
        expect(Math.abs(sum - whole) / whole).toBeLessThan(1e-3);
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });
});

describe('metamorphic: split determinism + smallestPieceIndex', () => {
  it('prepareSplit reproduces checkSplittable sides exactly; smallestPieceIndex is consistent', () => {
    fc.assert(
      fc.property(dim, dim, flags(), (w, h, f) => {
        const params = makeParams(w, h, f);
        const { feature, store, cutX } = holeyLeaf(params);
        const line = createOpenKnifeLine([
          createCoordinate(cutX, -5),
          createCoordinate(cutX, h + 5),
        ]);
        const check = checkSplittable(feature, store, line);
        const exec = prepareSplit(feature, store, line).result;
        if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
          expect(exec).toBeUndefined();
          return;
        }
        expect(exec).toBeDefined();
        if (exec === undefined) return;
        expect(JSON.stringify(exec.pieces[0]!.area)).toBe(JSON.stringify(check.pieces[0]!.area));
        expect(JSON.stringify(exec.pieces[1]!.area)).toBe(JSON.stringify(check.pieces[1]!.area));
        expect(multiPolygonAreaKm2(exec.pieces[0]!.area, KNIFE_TEST_GEO)).toBe(multiPolygonAreaKm2(check.pieces[0]!.area, KNIFE_TEST_GEO));
        expect(multiPolygonAreaKm2(exec.pieces[1]!.area, KNIFE_TEST_GEO)).toBe(multiPolygonAreaKm2(check.pieces[1]!.area, KNIFE_TEST_GEO));
        // smallestPieceIndex names the side whose km2 is <= the other (同面積の幅 B312 以内は先の片)。
        const smaller = smallestPieceIndex(exec, KNIFE_TEST_GEO);
        const aK = multiPolygonAreaKm2(exec.pieces[0]!.area, KNIFE_TEST_GEO);
        const bK = multiPolygonAreaKm2(exec.pieces[1]!.area, KNIFE_TEST_GEO);
        const tolerance = 1e-12 * (Math.abs(aK) + Math.abs(bK));
        if (smaller === 0) expect(aK).toBeLessThanOrEqual(bK + tolerance);
        else expect(bK).toBeLessThanOrEqual(aK);
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });
});

describe('metamorphic: split then merge-back (op . inverse-op == identity area)', () => {
  it('union of the two split sides equals the original filled area, and merge yields one valid leaf', () => {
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

        // Build the proposal: inheritor keeps the feature id (side A), side B is new.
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

        const merged = union(res.pieces[0]!.area, res.pieces[1]!.area);
        expect(isOk(merged)).toBe(true);
        if (!isOk(merged)) return;
        expect(isMultiPolygonValid(merged.result)).toBe(true);
        expect(everyCoordFinite(merged.result)).toBe(true);
        let mergedArea = 0;
        for (const poly of merged.result) {
          poly.forEach((ring, i) => {
            let s = 0;
            const m = ring.length;
            for (let k = 0; k < m; k += 1) {
              const a = ring[k]!;
              const b = ring[(k + 1) % m]!;
              s += a.lon * b.lat - b.lon * a.lat;
            }
            const ar = Math.abs(s) / 2;
            mergedArea += i === 0 ? ar : -ar;
          });
        }
        const whole = filledArea(params);
        expect(Math.abs(mergedArea - whole) / whole).toBeLessThan(1e-3);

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
        expect(mp.nextFeatures.find((x) => x.id === inheritor.id)).toBeUndefined();
        expect(mp.nextFeatures.find((x) => x.id === newLeaf.id)).toBeUndefined();
        if (result && result.kind === 'leaf') {
          expect(isAlternationValid(result.shape)).toBe(true);
          for (const ring of result.shape.rings) {
            for (const vid of ring.vertexIds) {
              const v = mp.nextVertices.byId.get(vid);
              expect(v).toBeDefined();
              if (v) expect(Number.isFinite(v.coordinate.lon) && Number.isFinite(v.coordinate.lat)).toBe(true);
            }
          }
        }
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });
});

describe('merge hierarchy / forest validity (fast-check, seed=1001)', () => {
  it('aggregate merge: the result aggregate has the expected direct children (派生集約 = 子の和)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 5 }), (numAgg) => {
        const features = [];
        const verts: Vertex[] = [];
        const aggIds = [];
        for (let i = 0; i < numAgg; i += 1) {
          const aggId = asFeatureId(`bh-A-${nextCounter()}`);
          aggIds.push(aggId);
          const lb = box(i * 100, i * 100 + 50, 0, 50);
          lb.ids.forEach((id, k) => verts.push(createVertex(id, lb.coords[k]!)));
          const childId = asFeatureId(`bh-c-${nextCounter()}`);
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
        const vertices = createVertexStore(verts);
        const r = buildMergeProposal({
          features,
          vertices,
          targetIds: aggIds,
          parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: createBasicAttributes('agg', 0, 100), color: COLOR }),
          ids: idPorts(),
        });
        expect(r.status).toBe(MERGE_STATUS.Proposal);
        if (r.status !== MERGE_STATUS.Proposal) return;
        const p = r.proposal;
        const forest = buildForest(p.nextFeatures);
        for (const fe of p.nextFeatures) expect(walkToRoot(forest, fe.id).cyclic).toBe(false);
        const ids = p.nextFeatures.map((x) => x.id);
        expect(new Set(ids).size).toBe(ids.length);
        const result = p.nextFeatures.find((x) => x.id === p.resultFeatureId);
        expect(result).toBeDefined();
        if (result) expect(result.attributes.startYear).toBeLessThanOrEqual(result.attributes.endYear);
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });
});

describe('save -> load identity (geometry round-trip, seed=1001)', () => {
  it('a split side multi-polygon JSON-round-trips structurally (恒等)', () => {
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
        for (const side of [res.pieces[0]!, res.pieces[1]!]) {
          const saved = JSON.stringify(side.area);
          const loaded = JSON.parse(saved) as GeoMultiPolygon;
          expect(JSON.stringify(loaded)).toBe(saved);
          expect(isMultiPolygonValid(loaded)).toBe(true);
          expect(everyCoordFinite(loaded)).toBe(true);
        }
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });
});

describe('stateful model-based edit sequences (fast-check, seed=1002)', () => {
  it('random split/merge command chains keep every world invariant after each op', () => {
    fc.assert(
      fc.property(fc.array(cmdArb, { minLength: 1, maxLength: 14 }), (cmds) => {
        let world = initialWorld();
        checkWorldInvariants(world);
        for (const cmd of cmds) {
          world = applyCmd(world, cmd);
          checkWorldInvariants(world);
          // Liveness: a chain never empties the world (splits add, merges keep ≥1).
          expect(world.features.length).toBeGreaterThanOrEqual(1);
        }
      }),
      { seed: STATEFUL_SEED, numRuns: STATEFUL_RUNS },
    );
  });
});

describe('seed=1004 — undo identity + selection validity (fast-check)', () => {
  it('undo ∘ op == identity (stack pop restores the exact prior world); selection stays valid', () => {
    fc.assert(
      fc.property(fc.array(cmd1004Arb, { minLength: 1, maxLength: 16 }), (cmds) => {
        let world = initialWorld();
        // History stack of prior worlds for undo. The seed world is the floor.
        const stack: World[] = [];
        // selected は常に実在する地物を指す（選択が常に有効）。
        let selected = world.features[0]!.id;
        checkWorldInvariants(world);

        const ensureSelectionValid = () => {
          // 選んでいた地物が消えたら、生き残った地物へ指し直す。
          if (!world.features.some((f) => f.id === selected)) {
            selected = world.features[0]!.id;
          }
          expect(world.features.some((f) => f.id === selected)).toBe(true);
        };

        for (const cmd of cmds) {
          if (cmd.t === 'undo') {
            const prior = stack.pop();
            if (prior === undefined) continue;
            world = prior;
            ensureSelectionValid();
            checkWorldInvariants(world);
            continue;
          }
          if (cmd.t === 'reselect') {
            selected = world.features[cmd.pick % world.features.length]!.id;
            continue;
          }
          const before = world;
          const beforeCopy: World = {
            features: before.features.slice(),
            store: { byId: new Map(before.store.byId) },
          };
          const next = cmd.t === 'split' ? applySplit(world, cmd) : applyMerge(world, cmd);
          // 操作が前の world を変更すると undo 用のコピーが壊れるため、変更されていないことを
          // 確認する。
          expect(worldsIdentical(before, beforeCopy)).toBe(true);
          if (next !== world) stack.push(beforeCopy);
          world = next;
          ensureSelectionValid();
          checkWorldInvariants(world);
          expect(world.features.length).toBeGreaterThanOrEqual(1);
        }
      }),
      { seed: SEED_1004, numRuns: RUNS_1004 },
    );
  });
});

describe('seed=1004 — save ∘ load == identity via real U14 persistence path', () => {
  it('a world produced by random split/merge round-trips through serialize→parse→deserialize', () => {
    fc.assert(
      fc.property(fc.array(cmdArb, { minLength: 1, maxLength: 12 }), (cmds) => {
        let world = initialWorld();
        for (const cmd of cmds) world = applyCmd(world, cmd);
        checkWorldInvariants(world);

        const project = worldToProject(world);
        const reloaded = saveThenLoad(project);
        expect(reloaded).toBeDefined();
        if (reloaded === undefined) return;
        // 形・頂点座標・アンカー項目まで構造として等しいこと。
        expect(projectsEqual(project, reloaded)).toBe(true);
      }),
      { seed: SEED_1004, numRuns: RUNS_1004 },
    );
  });
});

describe('seed=1004 — forest validity (aggregate direct children per parentId, acyclic)', () => {
  it('aggregate-merge of a random subset keeps the forest a valid森 (派生集約 = 子の和)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 6 }),
        fc.array(fc.boolean(), { minLength: 2, maxLength: 6 }),
        (numAgg, pickMask) => {
          const features: Feature[] = [];
          const verts: Vertex[] = [];
          const aggIds: ReturnType<typeof asFeatureId>[] = [];
          for (let i = 0; i < numAgg; i += 1) {
            const aggId = asFeatureId(`bh4-A-${nextCounter()}`);
            aggIds.push(aggId);
            const lb = box(i * 100, i * 100 + 50, 0, 50);
            lb.ids.forEach((id, k) => verts.push(createVertex(id, lb.coords[k]!)));
            const childId = asFeatureId(`bh4-c-${nextCounter()}`);
            features.push(
              createLeafFeature(
                childId,
                createBasicAttributes(`c${i}`, i, 100 + i),
                COLOR,
                createShape([createTerritoryRing(freshRid(), lb.ids)]),
                { parentId: aggId },
              ),
            );
            features.push(
              createAggregateFeature(aggId, createBasicAttributes(`A${i}`, i, 100 + i), COLOR),
            );
          }
          // Pick the aggregates whose mask bit is set (≥2 to make a merge meaningful).
          const picked = aggIds.filter((_, i) => pickMask[i] ?? false);
          if (picked.length < 2) return; // need ≥2 to merge.

          const vertices = createVertexStore(verts);
          const r = buildMergeProposal({
            features,
            vertices,
            targetIds: picked,
            parentDecision: parentNone,
            propertyDecision: propertyNew({ attributes: createBasicAttributes('agg', 0, 200), color: COLOR }),
            ids: idPorts(),
          });
          expect(r.status).toBe(MERGE_STATUS.Proposal);
          if (r.status !== MERGE_STATUS.Proposal) return;
          const p = r.proposal;
          const forest = buildForest(p.nextFeatures);

          const ids = p.nextFeatures.map((x) => x.id);
          expect(new Set(ids).size).toBe(ids.length);

          for (const fe of p.nextFeatures) {
            const walk = walkToRoot(forest, fe.id);
            expect(walk.cyclic).toBe(false);
            expect(fe.attributes.startYear).toBeLessThanOrEqual(fe.attributes.endYear);
          }
        },
      ),
      { seed: SEED_1004, numRuns: RUNS_1004 },
    );
  });
});

describe('seed=1004 — anchor series ascending / non-duplicate after normalize', () => {
  it('normalizeSeries produces strictly-ascending, non-duplicate starts for any entry set', () => {
    const cal = getCalendar('gregorian');
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: -500, max: 500 }), { minLength: 1, maxLength: 12 }),
        (years) => {
          // A snapshot is irrelevant to ordering; reuse a trivial empty world store.
          const snap = createAnchorSnapshot([], createVertexStore([]));
          const entries = years.map((y) =>
            createAnchorEntry(createAnchor(asAnchorId(`bh4-an-${nextCounter()}`), snap), timePointYear(y), null),
          );
          const series = normalizeSeries(entries, cal);
          // INV-1〜3・5・6 は validateSeries が正本（INV-4 は途切れを許すもので検査は無い）。
          expect(validateSeries(series, cal).ok).toBe(true);
          const starts = series.entries.map((e) => (e.start as { year: number }).year);
          for (let i = 1; i < starts.length; i += 1) {
            expect(starts[i]! > starts[i - 1]!).toBe(true);
          }
        },
      ),
      { seed: SEED_1004, numRuns: RUNS_1004 },
    );
  });
});

describe('seed=21001 — inheritance side B split (new code path)', () => {
  it('side-B vertical cut: inheritor keeps id, both shapes alternate, area preserved, JSON round-trips', () => {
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
          choice: createInheritanceChoiceAt(1),
          nonInherited: { attributes: ATTRS, color: COLOR },
          ids: idPorts(),
        });
        // Inheritor STILL keeps the original feature id (only the kept side flips).
        expect(proposal.inheritorFeatureId).toBe(feature.id);
        expect(isAlternationValid(proposal.inheritorShape)).toBe(true);
        expect(isAlternationValid(proposal.newFeatures[0]!.shape)).toBe(true);
        for (const v of proposal.vertices) {
          expect(Number.isFinite(v.coordinate.lon) && Number.isFinite(v.coordinate.lat)).toBe(true);
        }

        // 継承側が sideB、新側が sideA であることを面積で見る。
        const postStore = createVertexStore([...store.byId.values(), ...proposal.vertices]);
        const inheritor = withLeafShape(feature, proposal.inheritorShape);
        const keptArea = leafFilledArea(inheritor, postStore);
        const newArea = leafFilledArea(proposal.newFeatures[0]!, postStore);
        expect(Math.abs(keptArea - sideArea(res.pieces[1]!)) / Math.max(sideArea(res.pieces[1]!), 1e-6)).toBeLessThan(1e-3);
        expect(Math.abs(newArea - sideArea(res.pieces[0]!)) / Math.max(sideArea(res.pieces[0]!), 1e-6)).toBeLessThan(1e-3);

        const snap = JSON.stringify({ a: inheritor.shape, b: proposal.newFeatures[0]!.shape });
        expect(JSON.stringify(JSON.parse(snap))).toBe(snap);
      }),
      { seed: SEED_21001, numRuns: RUNS_21001 },
    );
  });
});

describe('seed=21001 — merge propertyInherit carries the source feature properties', () => {
  it('result leaf attributes + color equal the chosen inherit source verbatim', () => {
    fc.assert(
      fc.property(
        dim,
        dim,
        flags(),
        fc.boolean(),
        (w, h, f, inheritFromB) => {
          const params = makeParams(w, h, f);
          const { feature, store, cutX } = holeyLeaf(params);
          const line = createOpenKnifeLine([
            createCoordinate(cutX, -5),
            createCoordinate(cutX, h + 5),
          ]);
          const res = checkSplittable(feature, store, line);
          if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;

          // 2 産物の素性を変え、継承元が分かるようにする。
          const otherAttrs = createBasicAttributes('other', 10, 90);
          const otherColor = createColorInfo(true, '#111111', '#222222', '#333333');
          const proposal = assembleSplitProposal({
            target: feature,
            store: store.byId,
            result: { pieces: [res.pieces[0]!, res.pieces[1]!], edgeCuts: [] },
            choice: createInheritanceChoiceAt(0),
            nonInherited: { attributes: otherAttrs, color: otherColor },
            ids: idPorts(),
          });
          const inheritor = withLeafShape(feature, proposal.inheritorShape);
          const newLeaf = proposal.newFeatures[0]!;
          const postStore = createVertexStore([...store.byId.values(), ...proposal.vertices]);

          const sourceId = inheritFromB ? newLeaf.id : inheritor.id;
          const mergeRes = buildMergeProposal({
            features: [inheritor, newLeaf],
            vertices: postStore,
            targetIds: [inheritor.id, newLeaf.id],
            parentDecision: parentNone,
            propertyDecision: propertyInherit(sourceId),
            ids: idPorts(),
          });
          expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
          if (mergeRes.status !== MERGE_STATUS.Proposal) return;
          const mp = mergeRes.proposal;
          const result = mp.nextFeatures.find((x) => x.id === mp.resultFeatureId);
          expect(result?.kind).toBe('leaf');
          if (!result) return;

          const expected = inheritFromB
            ? { attrs: otherAttrs, color: otherColor }
            : { attrs: ATTRS, color: COLOR };
          expect(result.attributes.name).toBe(expected.attrs.name);
          expect(result.attributes.startYear).toBe(expected.attrs.startYear);
          expect(result.attributes.endYear).toBe(expected.attrs.endYear);
          expect(result.color).toEqual(expected.color);
          expect(result.attributes.startYear).toBeLessThanOrEqual(result.attributes.endYear);
        },
      ),
      { seed: SEED_21001, numRuns: RUNS_21001 },
    );
  });
});

describe('seed=21001 — merge parentCreate / parentExisting build a valid forest', () => {
  it('parentCreate merge yields a NEW aggregate that owns the result leaf', () => {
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
          parentDecision: parentCreate({ name: 'created-parent' }, parentNone),
          propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
          ids: idPorts(),
        });
        expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
        if (mergeRes.status !== MERGE_STATUS.Proposal) return;
        const mp = mergeRes.proposal;

        const aggregates = mp.nextFeatures.filter((x) => x.kind === 'aggregate');
        expect(aggregates.length).toBe(1);
        const agg = aggregates[0]!;
        expect(mp.createdIds).toContain(agg.id);

        const result = mp.nextFeatures.find((x) => x.id === mp.resultFeatureId);
        expect(result?.parentId).toBe(agg.id);

        const ids = mp.nextFeatures.map((x) => x.id);
        expect(new Set(ids).size).toBe(ids.length);

        // 循環が無く、開始年が終了年以下であること。
        const forest = buildForest(mp.nextFeatures);
        for (const fe of mp.nextFeatures) {
          expect(walkToRoot(forest, fe.id).cyclic).toBe(false);
          expect(fe.attributes.startYear).toBeLessThanOrEqual(fe.attributes.endYear);
        }
      }),
      { seed: SEED_21001, numRuns: RUNS_21001 },
    );
  });

  it('parentExisting merge attaches the result leaf under an existing aggregate', () => {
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

        const existingAggId = asFeatureId(`bh21-existing-${nextCounter()}`);
        const existingAgg = createAggregateFeature(
          existingAggId,
          createBasicAttributes('existing', 0, 100),
          COLOR,
        );

        const mergeRes = buildMergeProposal({
          features: [inheritor, newLeaf, existingAgg],
          vertices: postStore,
          targetIds: [inheritor.id, newLeaf.id],
          parentDecision: parentExisting(existingAggId),
          propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
          ids: idPorts(),
        });
        expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
        if (mergeRes.status !== MERGE_STATUS.Proposal) return;
        const mp = mergeRes.proposal;
        const result = mp.nextFeatures.find((x) => x.id === mp.resultFeatureId);
        expect(result?.parentId).toBe(existingAggId);

        const forest = buildForest(mp.nextFeatures);
        const walk = walkToRoot(forest, mp.resultFeatureId);
        expect(walk.cyclic).toBe(false);
        expect(forest.byId.get(existingAggId)).toBeDefined();
        expect([...directChildIds(forest, existingAggId)]).toContain(mp.resultFeatureId);
      }),
      { seed: SEED_21001, numRuns: RUNS_21001 },
    );
  });

  // LeafOnly 結合で親を指定しても、集約の直接の子が結果の葉になり（派生集約 = 子の和）、U14 の保存
  // →読込（serialize → parse → deserialize → projectsEqual）で親が子なしに戻らないこと。
  // parentCreate / parentExisting の両方で確認する。
  it('regression: LeafOnly merge under a parent keeps direct children synced + persistence round-trips the non-empty parent', () => {
    const buildSplitProducts = () => {
      const params = makeParams(20, 20, { leftHole: false, enclave: false, rightHole: false });
      const { feature, store, cutX } = holeyLeaf(params);
      const line = createOpenKnifeLine([
        createCoordinate(cutX, -5),
        createCoordinate(cutX, 20 + 5),
      ]);
      const res = checkSplittable(feature, store, line);
      expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
      if (res.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error('not splittable');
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
      return { inheritor, newLeaf, postStore };
    };

    // 親が結果の葉を直接の子に持ち、集約も含む全体が保存経路を往復すること。
    const assertSynced = (
      mp: { nextFeatures: readonly Feature[]; nextVertices: VertexStore },
      parentId: Feature['id'],
      resultFeatureId: Feature['id'],
    ) => {
      const forest = buildForest(mp.nextFeatures);
      expect([...directChildIds(forest, parentId)]).toEqual([resultFeatureId]);

      const project = worldToProject21003(mp.nextFeatures, mp.nextVertices);
      const reloaded = saveThenLoad(project);
      expect(reloaded).toBeDefined();
      expect(projectsEqual(project, reloaded!)).toBe(true);
      const reloadedFeatures = reloaded!.histories[0]!.series.entries[0]!.anchor.snapshot.features;
      expect(childIdsIn(reloadedFeatures, parentId)).toEqual([resultFeatureId]);
    };

    {
      const { inheritor, newLeaf, postStore } = buildSplitProducts();
      const mergeRes = buildMergeProposal({
        features: [inheritor, newLeaf],
        vertices: postStore,
        targetIds: [inheritor.id, newLeaf.id],
        parentDecision: parentCreate({ name: 'created-parent' }, parentNone),
        propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
        ids: idPorts(),
      });
      expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
      if (mergeRes.status !== MERGE_STATUS.Proposal) return;
      const mp = mergeRes.proposal;
      const agg = mp.nextFeatures.find((x) => x.kind === 'aggregate');
      expect(agg).toBeDefined();
      expect(childIdsIn(mp.nextFeatures, agg!.id)).toEqual([mp.resultFeatureId]);
      assertSynced(mp, agg!.id, mp.resultFeatureId);
    }

    {
      const { inheritor, newLeaf, postStore } = buildSplitProducts();
      const existingAggId = asFeatureId(`bh21-reg-existing-${nextCounter()}`);
      const existingAgg = createAggregateFeature(
        existingAggId,
        createBasicAttributes('existing', 0, 100),
        COLOR,
      );
      const mergeRes = buildMergeProposal({
        features: [inheritor, newLeaf, existingAgg],
        vertices: postStore,
        targetIds: [inheritor.id, newLeaf.id],
        parentDecision: parentExisting(existingAggId),
        propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
        ids: idPorts(),
      });
      expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
      if (mergeRes.status !== MERGE_STATUS.Proposal) return;
      const mp = mergeRes.proposal;
      const reAgg = mp.nextFeatures.find((x) => x.id === existingAggId);
      expect(reAgg?.kind).toBe('aggregate');
      expect(childIdsIn(mp.nextFeatures, existingAggId)).toEqual([mp.resultFeatureId]);
      expect(mp.survivedTouchedIds).not.toContain(existingAggId);
      assertSynced(mp, existingAggId, mp.resultFeatureId);
    }
  });
});

describe('seed=21001 — oriented split / inherit-merge chains: invariants + persistence + undo', () => {
  it('random side-choosing oriented split + inherit merge keep every invariant; per-op real round-trip; undo restores exactly', () => {
    fc.assert(
      fc.property(fc.array(cmd21001Arb, { minLength: 1, maxLength: 16 }), (cmds) => {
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
            cmd.t === 'split' ? applySplitOriented(world, cmd) : applyMergeInherit(world, cmd);
          expect(worldsIdentical(before, beforeCopy)).toBe(true);
          if (next !== world) stack.push(beforeCopy);
          world = next;

          checkWorldInvariants(world);
          expect(world.features.length).toBeGreaterThanOrEqual(1);

          // 各操作の後に実物の保存→読込を往復させる（最後だけではない）。
          const project = worldToProject(world);
          const reloaded = saveThenLoad(project);
          expect(reloaded).toBeDefined();
          if (reloaded !== undefined) {
            expect(projectsEqual(project, reloaded)).toBe(true);
          }
        }
      }),
      { seed: SEED_21001, numRuns: RUNS_21001 },
    );
  });
});

describe('seed=21002 — multi-leaf merge (3..5 targets) builds one valid 飛び地 terminal', () => {
  it('union of N disjoint leaves yields one alternation-valid leaf; areas sum; no dangling vertex', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 5 }),
        // w を小さくし、5 つの箱と隙間（最大 124°）が ±180° の継ぎ目から離れた範囲に
        // 収まるようにする。継ぎ目は専用のテストで確認する。ここでは複数片の和の蓄積を確認する。
        fc.double({ min: 8, max: 20, noNaN: true }),
        fc.double({ min: 8, max: 20, noNaN: true }),
        (n, w, h) => {
          const verts: Vertex[] = [];
          const leaves: LeafFeature[] = [];
          let sumArea = 0;
          for (let i = 0; i < n; i += 1) {
            const x0 = -60 + i * (w + 6); // gap guarantees disjointness; band-safe.
            const b = box(x0, x0 + w, 0, h);
            b.ids.forEach((id, k) => verts.push(createVertex(id, b.coords[k]!)));
            leaves.push(
              createLeafFeature(
                asFeatureId(`bh2-leaf-${nextCounter()}`),
                createBasicAttributes(`L${i}`, i, 100 + i),
                COLOR,
                createShape([createTerritoryRing(freshRid(), b.ids)]),
              ),
            );
            sumArea += w * h;
          }
          const store = createVertexStore(verts);

          const res = buildMergeProposal({
            features: leaves,
            vertices: store,
            targetIds: leaves.map((l) => l.id),
            parentDecision: parentNone,
            propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
            ids: idPorts(),
          });
          expect(res.status).toBe(MERGE_STATUS.Proposal);
          if (res.status !== MERGE_STATUS.Proposal) return;
          const mp = res.proposal;

          const result = mp.nextFeatures.find((x) => x.id === mp.resultFeatureId);
          expect(result?.kind).toBe('leaf');
          for (const l of leaves) {
            expect(mp.nextFeatures.find((x) => x.id === l.id)).toBeUndefined();
          }
          const ids = mp.nextFeatures.map((x) => x.id);
          expect(new Set(ids).size).toBe(ids.length);

          if (result && result.kind === 'leaf') {
            // (I1) alternation; (I5) every cited vertex exists + (I4) finite.
            expect(isAlternationValid(result.shape)).toBe(true);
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
            // (I2) resolves to a valid, finite multi-polygon with N pieces.
            const resolved = resolveLeafShape(result.shape, mp.nextVertices);
            expect(resolved).toBeDefined();
            if (resolved) {
              expect(isMultiPolygonValid(resolved)).toBe(true);
              expect(everyCoordFinite(resolved)).toBe(true);
              expect(Math.abs(mpFilledArea(resolved) - sumArea) / sumArea).toBeLessThan(1e-3);
              expect(resolved.length).toBe(n); // N disjoint pieces preserved (片落とし禁止).
            }
            expect(result.attributes.startYear).toBeLessThanOrEqual(result.attributes.endYear);
          }
        },
      ),
      { seed: SEED_21002, numRuns: RUNS_21002 },
    );
  });
});

describe('seed=21002 — aggregate-only merge flattens grandchildren (派生集約 = 子の和)', () => {
  it('merging aggregates each owning 2 leaves yields one aggregate owning all grandchildren', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 4 }),
        (numAgg) => {
          const features: Feature[] = [];
          const verts: Vertex[] = [];
          const aggIds: ReturnType<typeof asFeatureId>[] = [];
          const allChildIds: ReturnType<typeof asFeatureId>[] = [];
          for (let i = 0; i < numAgg; i += 1) {
            const aggId = asFeatureId(`bh2-A-${nextCounter()}`);
            aggIds.push(aggId);
            for (let c = 0; c < 2; c += 1) {
              const lb = box(i * 200 + c * 60, i * 200 + c * 60 + 40, 0, 40);
              lb.ids.forEach((id, k) => verts.push(createVertex(id, lb.coords[k]!)));
              const childId = asFeatureId(`bh2-c-${nextCounter()}`);
              allChildIds.push(childId);
              features.push(
                createLeafFeature(
                  childId,
                  createBasicAttributes(`c${i}-${c}`, 0, 100),
                  COLOR,
                  createShape([createTerritoryRing(freshRid(), lb.ids)]),
                  { parentId: aggId },
                ),
              );
            }
            features.push(
              createAggregateFeature(aggId, createBasicAttributes(`A${i}`, 0, 100), COLOR),
            );
          }
          const vertices = createVertexStore(verts);

          const r = buildMergeProposal({
            features,
            vertices,
            targetIds: aggIds,
            parentDecision: parentNone,
            propertyDecision: propertyNew({ attributes: createBasicAttributes('agg', 0, 100), color: COLOR }),
            ids: idPorts(),
          });
          expect(r.status).toBe(MERGE_STATUS.Proposal);
          if (r.status !== MERGE_STATUS.Proposal) return;
          const p = r.proposal;

          for (const aggId of aggIds) {
            expect(p.nextFeatures.find((x) => x.id === aggId)).toBeUndefined();
          }
          const resultAggs = p.nextFeatures.filter((x) => x.kind === 'aggregate');
          expect(resultAggs.length).toBe(1);
          const result = resultAggs[0]!;
          expect(result.id).toBe(p.resultFeatureId);

          for (const childId of allChildIds) {
            const child = p.nextFeatures.find((x) => x.id === childId);
            expect(child).toBeDefined();
            expect(child?.parentId).toBe(result.id);
          }

          const forest = buildForest(p.nextFeatures);
          expect([...directChildIds(forest, result.id)].sort()).toEqual([...allChildIds].sort());
          const ids = p.nextFeatures.map((x) => x.id);
          expect(new Set(ids).size).toBe(ids.length);
          for (const fe of p.nextFeatures) {
            expect(walkToRoot(forest, fe.id).cyclic).toBe(false);
            expect(fe.attributes.startYear).toBeLessThanOrEqual(fe.attributes.endYear);
          }
        },
      ),
      { seed: SEED_21002, numRuns: RUNS_21002 },
    );
  });
});

describe('seed=21002 — parentCreate above an existing top (realizeParent aboveId branch)', () => {
  it('result→createdAgg→existingTop is acyclic; created agg parent is the existing top; direct children synced', () => {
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

        const existingTopId = asFeatureId(`bh2-top-${nextCounter()}`);
        const existingTop = createAggregateFeature(
          existingTopId,
          createBasicAttributes('top', 0, 200),
          COLOR,
        );

        const mergeRes = buildMergeProposal({
          features: [inheritor, newLeaf, existingTop],
          vertices: postStore,
          targetIds: [inheritor.id, newLeaf.id],
          // above が既存の最上位で、realizeParent の aboveId の枝を通る。
          parentDecision: parentCreate({ name: 'mid-parent' }, parentExisting(existingTopId)),
          propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
          ids: idPorts(),
        });
        expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
        if (mergeRes.status !== MERGE_STATUS.Proposal) return;
        const mp = mergeRes.proposal;

        const createdAggs = mp.nextFeatures.filter(
          (x) => x.kind === 'aggregate' && x.id !== existingTopId,
        );
        expect(createdAggs.length).toBe(1);
        const mid = createdAggs[0]!;
        expect(mp.createdIds).toContain(mid.id);
        expect(mid.parentId).toBe(existingTopId);

        const result = mp.nextFeatures.find((x) => x.id === mp.resultFeatureId);
        expect(result?.parentId).toBe(mid.id);

        const forest = buildForest(mp.nextFeatures);
        const walk = walkToRoot(forest, mp.resultFeatureId);
        expect(walk.cyclic).toBe(false);
        if (!walk.cyclic) {
          expect(walk.chain).toContain(mid.id);
          expect(walk.rootId).toBe(existingTopId);
        }

        const ids = mp.nextFeatures.map((x) => x.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const fe of mp.nextFeatures) {
          expect(walkToRoot(forest, fe.id).cyclic).toBe(false);
          expect(fe.attributes.startYear).toBeLessThanOrEqual(fe.attributes.endYear);
        }
        expect(childIdsIn(mp.nextFeatures, mid.id)).toEqual([mp.resultFeatureId]);
        expect(childIdsIn(mp.nextFeatures, existingTopId)).toEqual([mid.id]);
      }),
      { seed: SEED_21002, numRuns: RUNS_21002 },
    );
  });
});

describe('seed=21002 — anchor series stateful (guarded edits): 昇順・非重複 after every op', () => {
  it('changeStart / setEnd / delete / insert keep the series valid, ascending, non-duplicate, round-tripping', () => {
    const cal = getCalendar('gregorian');
    const emptySnap = createAnchorSnapshot([], createVertexStore([]));

    const assertSeriesInvariants = (series: AnchorSeries) => {
      // INV-5 non-empty.
      expect(series.entries.length).toBeGreaterThanOrEqual(1);
      // validateSeries: the single source of the rule (INV-1..3, 5, 6; INV-4 permits gaps, unchecked).
      expect(validateSeries(series, cal).ok).toBe(true);
      const starts = series.entries.map((e) => (e.start as { year: number }).year);
      for (let i = 1; i < starts.length; i += 1) {
        expect(starts[i]! > starts[i - 1]!).toBe(true);
      }
      // Unique anchor ids (INV-6 — the routing key for by-id edits).
      const ids = series.entries.map((e) => e.anchor.id);
      expect(new Set(ids).size).toBe(ids.length);
      const proj = series.entries.map((e) => ({
        id: e.anchor.id,
        start: e.start,
        end: e.end,
      }));
      const saved = JSON.stringify(proj);
      expect(JSON.stringify(JSON.parse(saved))).toBe(saved);
    };

    fc.assert(
      fc.property(fc.array(anchorCmdArb, { minLength: 1, maxLength: 18 }), (cmds) => {
        let series: AnchorSeries = {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId(`bh2-an-${nextCounter()}`), emptySnap),
              timePointYear(0),
              null,
            ),
          ],
        };
        assertSeriesInvariants(series);

        for (const cmd of cmds) {
          if (cmd.t === 'insert') {
            series = applyPastEdit(
              series,
              timePointYear(cmd.year),
              () => createAnchor(asAnchorId(`bh2-an-${nextCounter()}`), emptySnap),
              cal, 'userEdit',
            );
            assertSeriesInvariants(series);
            continue;
          }
          if (cmd.t === 'delete') {
            const target = series.entries[cmd.pick % series.entries.length]!;
            const res = deleteAnchor(series, target.anchor.id, cal);
            // A rejection (last-anchor guard) must leave the series UNTOUCHED.
            if (res.ok) series = res.series;
            assertSeriesInvariants(series);
            continue;
          }
          if (cmd.t === 'changeStart') {
            const target = series.entries[cmd.pick % series.entries.length]!;
            const res = changeStart(series, target.anchor.id, timePointYear(cmd.year), cal);
            if (res.ok) series = res.series; // rejections are no-ops by contract.
            assertSeriesInvariants(series);
            continue;
          }
          const target = series.entries[cmd.pick % series.entries.length]!;
          const res = setEnd(
            series,
            target.anchor.id,
            cmd.end === null ? null : timePointYear(cmd.end),
            cal,
          );
          if (res.ok) series = res.series;
          assertSeriesInvariants(series);
        }
      }),
      { seed: SEED_21002, numRuns: RUNS_21002 },
    );
  });

  it('metamorphic: deleteAnchor ∘ applyPastEdit(new year) == identity on the start set', () => {
    const cal = getCalendar('gregorian');
    const emptySnap = createAnchorSnapshot([], createVertexStore([]));
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: -300, max: 300 }), { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 400, max: 900 }), // a year strictly beyond every base start.
        (baseYears, freshYear) => {
          const sorted = [...baseYears].sort((a, b) => a - b);
          const series: AnchorSeries = {
            entries: sorted.map((y) =>
              createAnchorEntry(
                createAnchor(asAnchorId(`bh2-mm-${nextCounter()}`), emptySnap),
                timePointYear(y),
                null,
              ),
            ),
          };
          const startsBefore = series.entries.map((e) => (e.start as { year: number }).year);

          let insertedId: ReturnType<typeof asAnchorId> | undefined;
          const after = applyPastEdit(
            series,
            timePointYear(freshYear),
            () => {
              const a = createAnchor(asAnchorId(`bh2-mm-${nextCounter()}`), emptySnap);
              insertedId = a.id;
              return a;
            },
            cal, 'userEdit',
          );
          expect(after.entries.some((e) => (e.start as { year: number }).year === freshYear)).toBe(true);

          expect(insertedId).toBeDefined();
          const undone = deleteAnchor(after, insertedId!, cal);
          expect(undone.ok).toBe(true);
          if (!undone.ok) return;
          const startsAfter = undone.series.entries.map((e) => (e.start as { year: number }).year);
          expect(startsAfter).toEqual(startsBefore);
        },
      ),
      { seed: SEED_21002, numRuns: RUNS_21002 },
    );
  });
});

describe('seed=21002 — closed cut enclosing a hole: both sides valid + finite + area-preserving', () => {
  it('a closed loop drawn around the left hole splits the donut into two valid faces', () => {
    fc.assert(
      fc.property(dim, dim, (w, h) => {
        const params = makeParams(w, h, { leftHole: true, enclave: false, rightHole: false });
        const { feature, store } = holeyLeaf(params);
        // 左の穴（x∈[0.15w,0.45w], y∈[0.2h,0.8h]）を囲む閉じた切り口。内側は穴のある環、
        // 外側は残りの領地で、どちらも妥当なこと。
        const closed = createClosedKnifeLine21002([
          createCoordinate(w * 0.1, h * 0.1),
          createCoordinate(w * 0.5, h * 0.1),
          createCoordinate(w * 0.5, h * 0.9),
          createCoordinate(w * 0.1, h * 0.9),
        ]);
        const res = checkSplittable(feature, store, closed);
        // 量子化で受け付けない場合もある。受け付けたら不変条件が成り立つこと。
        if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;

        for (const side of [res.pieces[0]!, res.pieces[1]!]) {
          expect(everyCoordFinite(side.area)).toBe(true);
          expect(isMultiPolygonValid(side.area)).toBe(true);
          expect(sideArea(side)).toBeGreaterThan(0);
        }
        const sum = sideArea(res.pieces[0]!) + sideArea(res.pieces[1]!);
        const whole = filledArea(params);
        expect(Math.abs(sum - whole) / whole).toBeLessThan(1e-3);

        const proposal = assembleSplitProposal({
          target: feature,
          store: store.byId,
          result: { pieces: [res.pieces[0]!, res.pieces[1]!], edgeCuts: [] },
          choice: createInheritanceChoiceAt(0),
          nonInherited: { attributes: ATTRS, color: COLOR },
          ids: idPorts(),
        });
        expect(isAlternationValid(proposal.inheritorShape)).toBe(true);
        expect(isAlternationValid(proposal.newFeatures[0]!.shape)).toBe(true);
        for (const v of proposal.vertices) {
          expect(Number.isFinite(v.coordinate.lon) && Number.isFinite(v.coordinate.lat)).toBe(true);
        }
        for (const side of [res.pieces[0]!, res.pieces[1]!]) {
          const saved = JSON.stringify(side.area);
          expect(JSON.stringify(JSON.parse(saved) as GeoMultiPolygon)).toBe(saved);
        }
      }),
      { seed: SEED_21002, numRuns: RUNS_21002 },
    );
  });
});

describe('seed=21003 — MIXED merge (leaf + aggregate) flattens + keeps the leaf as a child', () => {
  it('result aggregate owns the standalone leaf AND the aggregate grandchildren; source agg vanishes; 派生集約 = 子の和', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 3 }), // K = children under the one aggregate.
        (k) => {
          const features: Feature[] = [];
          const verts: Vertex[] = [];

          const aggId = asFeatureId(`bh3-A-${nextCounter()}`);
          const childIds: ReturnType<typeof asFeatureId>[] = [];
          for (let c = 0; c < k; c += 1) {
            const lb = box(c * 60, c * 60 + 40, 0, 40);
            lb.ids.forEach((id, i) => verts.push(createVertex(id, lb.coords[i]!)));
            const childId = asFeatureId(`bh3-c-${nextCounter()}`);
            childIds.push(childId);
            features.push(
              createLeafFeature(
                childId,
                createBasicAttributes(`c${c}`, 0, 100),
                COLOR,
                createShape([createTerritoryRing(freshRid(), lb.ids)]),
                { parentId: aggId },
              ),
            );
          }
          features.push(
            createAggregateFeature(aggId, createBasicAttributes('A', 0, 100), COLOR),
          );

          const sb = box(1000, 1040, 0, 40);
          sb.ids.forEach((id, i) => verts.push(createVertex(id, sb.coords[i]!)));
          const standaloneId = asFeatureId(`bh3-s-${nextCounter()}`);
          features.push(
            createLeafFeature(
              standaloneId,
              createBasicAttributes('standalone', 0, 100),
              COLOR,
              createShape([createTerritoryRing(freshRid(), sb.ids)]),
            ),
          );

          const vertices = createVertexStore(verts);
          const r = buildMergeProposal({
            features,
            vertices,
            targetIds: [aggId, standaloneId],
            parentDecision: parentNone,
            propertyDecision: propertyNew({ attributes: createBasicAttributes('mix', 0, 100), color: COLOR }),
            ids: idPorts(),
          });
          expect(r.status).toBe(MERGE_STATUS.Proposal);
          if (r.status !== MERGE_STATUS.Proposal) return;
          const p = r.proposal;
          expect(p.mergeKind).toBe(MERGE_KIND_21003.Mixed);

          expect(p.nextFeatures.find((x) => x.id === aggId)).toBeUndefined();
          expect(p.deletedIds).toContain(aggId);

          const resultAggs = p.nextFeatures.filter((x) => x.kind === 'aggregate');
          expect(resultAggs.length).toBe(1);
          const result = resultAggs[0]!;
          expect(result.id).toBe(p.resultFeatureId);

          const standaloneAfter = p.nextFeatures.find((x) => x.id === standaloneId);
          expect(standaloneAfter).toBeDefined();
          expect(standaloneAfter?.parentId).toBe(result.id);
          for (const childId of childIds) {
            const child = p.nextFeatures.find((x) => x.id === childId);
            expect(child).toBeDefined();
            expect(child?.parentId).toBe(result.id);
          }

          const forest = buildForest(p.nextFeatures);
          expect([...directChildIds(forest, result.id)].sort()).toEqual([...childIds, standaloneId].sort());

          const ids = p.nextFeatures.map((x) => x.id);
          expect(new Set(ids).size).toBe(ids.length);
          for (const fe of p.nextFeatures) {
            expect(walkToRoot(forest, fe.id).cyclic).toBe(false);
            expect(fe.attributes.startYear).toBeLessThanOrEqual(fe.attributes.endYear);
          }
        },
      ),
      { seed: SEED_21003, numRuns: RUNS_21003 },
    );
  });
});

// FR-93: smallestPieceIndex で継承先を選ぶ配線。

describe('seed=21003 — smallestPieceIndex-driven inheritance keeps the SMALLER side as inheritor', () => {
  it('choosing the piece index from smallestPieceIndex(exec, KNIFE_TEST_GEO) makes the inheritor area ≤ the new feature area', () => {
    fc.assert(
      fc.property(dim, dim, flags(), (w, h, f) => {
        const params = makeParams(w, h, f);
        const { feature, store, cutX } = holeyLeaf(params);
        const line = createOpenKnifeLine([
          createCoordinate(cutX, -5),
          createCoordinate(cutX, h + 5),
        ]);
        const exec = prepareSplit(feature, store, line).result;
        if (exec === undefined) return;

        // The FR-93 preview hint — the real value the UI seeds the choice with.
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
        const postStore = createVertexStore([...store.byId.values(), ...proposal.vertices]);
        const inheritor = withLeafShape(feature, proposal.inheritorShape);
        const newLeaf = proposal.newFeatures[0]!;

        // 継承側は小さい方の形で、その面積は新側以下（FR-93 小さい方を継承先に）。
        const inhArea = leafFilledArea(inheritor, postStore);
        const newArea = leafFilledArea(newLeaf, postStore);
        // Tolerance: areas are positive; allow quantization noise via a relative slack.
        const slack = Math.max(inhArea, newArea, 1) * 1e-3;
        expect(inhArea).toBeLessThanOrEqual(newArea + slack);

        if (smaller === 0) expect(multiPolygonAreaKm2(exec.pieces[0]!.area, KNIFE_TEST_GEO)).toBeLessThanOrEqual(multiPolygonAreaKm2(exec.pieces[1]!.area, KNIFE_TEST_GEO));
        else expect(multiPolygonAreaKm2(exec.pieces[1]!.area, KNIFE_TEST_GEO)).toBeLessThanOrEqual(multiPolygonAreaKm2(exec.pieces[0]!.area, KNIFE_TEST_GEO));

        expect(isAlternationValid(proposal.inheritorShape)).toBe(true);
        expect(isAlternationValid(proposal.newFeatures[0]!.shape)).toBe(true);
        for (const v of proposal.vertices) {
          expect(Number.isFinite(v.coordinate.lon) && Number.isFinite(v.coordinate.lat)).toBe(true);
        }
      }),
      { seed: SEED_21003, numRuns: RUNS_21003 },
    );
  });
});

describe('seed=21003 — zig-zag (W) open cut: >2 boundary transits stay valid + area-preserving', () => {
  it('a 4-transit W cut, when accepted, yields two valid finite alternation-correct area-preserving sides', () => {
    fc.assert(
      fc.property(
        // 穴なしの矩形にし、4 回の横切りをすべて外周で起こす。
        fc.double({ min: 30, max: 80, noNaN: true }),
        fc.double({ min: 30, max: 80, noNaN: true }),
        (w, h) => {
          const params = makeParams(w, h, { leftHole: false, enclave: false, rightHole: false });
          const { feature, store } = holeyLeaf(params);
          const yTop = h + 10;
          const yBot = -10;
          const line = createOpenKnifeLine([
            createCoordinate(w * 0.2, yTop),
            createCoordinate(w * 0.35, yBot),
            createCoordinate(w * 0.5, yTop),
            createCoordinate(w * 0.65, yBot),
            createCoordinate(w * 0.8, yTop),
          ]);
          const res = checkSplittable(feature, store, line);
          // ガード条件で受け付けない場合もある。受け付けたら不変条件が成り立つこと。
          if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;

          // HB3-5/19: 4 回横切る W は 2 辺でなく 3 片になり、合計面積が保たれる。
          const pieces = res.pieces;
          for (const side of pieces) {
            expect(everyCoordFinite(side.area)).toBe(true);
            expect(isMultiPolygonValid(side.area)).toBe(true);
            expect(sideArea(side)).toBeGreaterThan(0);
          }
          const sum = pieces.reduce((acc, side) => acc + sideArea(side), 0);
          const whole = filledArea(params);
          expect(Math.abs(sum - whole) / whole).toBeLessThan(1e-3);

          const proposal = assembleSplitProposal({
            target: feature,
            store: store.byId,
            result: { pieces, edgeCuts: [] },
            choice: createInheritanceChoiceAt(0),
            nonInherited: { attributes: ATTRS, color: COLOR },
            ids: idPorts(),
          });
          expect(isAlternationValid(proposal.inheritorShape)).toBe(true);
          for (const nf of proposal.newFeatures) {
            expect(isAlternationValid(nf.shape)).toBe(true);
          }
          for (const v of proposal.vertices) {
            expect(Number.isFinite(v.coordinate.lon) && Number.isFinite(v.coordinate.lat)).toBe(true);
          }
        },
      ),
      { seed: SEED_21003, numRuns: RUNS_21003 },
    );
  });
});

describe('seed=21003 — stateful forest world: split / mixed-merge / reparent keep the forest valid', () => {
  it('random forest edits keep acyclic + 派生集約 = 子の和 + valid leaf geometry + round-trip after each op', () => {
    fc.assert(
      fc.property(fc.array(forestCmdArb, { minLength: 1, maxLength: 14 }), (cmds) => {
        let world = initialForestWorld();
        checkForestWorldInvariants(world);
        for (const cmd of cmds) {
          world = applyForestCmd(world, cmd);
          checkForestWorldInvariants(world);
          expect(world.features.length).toBeGreaterThanOrEqual(1);
        }
      }),
      { seed: SEED_21003, numRuns: RUNS_21003 },
    );
  });
});

describe('seed=21003 — LeafOnly merge under an existing aggregate: direct children synced + persists non-empty', () => {
  it('the existing parent declares the result leaf and that direct children survives serialize → parse', () => {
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

        const existingAggId = asFeatureId(`bh3-exist-${nextCounter()}`);
        const existingAgg = createAggregateFeature(
          existingAggId,
          createBasicAttributes('existing', 0, 100),
          COLOR,
        );

        const mergeRes = buildMergeProposal({
          features: [inheritor, newLeaf, existingAgg],
          vertices: postStore,
          targetIds: [inheritor.id, newLeaf.id],
          parentDecision: parentExisting(existingAggId),
          propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
          ids: idPorts(),
        });
        expect(mergeRes.status).toBe(MERGE_STATUS.Proposal);
        if (mergeRes.status !== MERGE_STATUS.Proposal) return;
        const mp = mergeRes.proposal;

        const reAgg = mp.nextFeatures.find((x) => x.id === existingAggId);
        expect(reAgg?.kind).toBe('aggregate');
        expect(childIdsIn(mp.nextFeatures, existingAggId)).toEqual([mp.resultFeatureId]);
        expect(mp.survivedTouchedIds).not.toContain(existingAggId);

        // 結果全体で循環が無いこと。
        const forest = buildForest(mp.nextFeatures);
        for (const fe of mp.nextFeatures) {
          expect(walkToRoot(forest, fe.id).cyclic).toBe(false);
        }

        // U14 の保存→読込で、空でない親の直接の子が保たれること。
        const project = worldToProject21003(mp.nextFeatures, mp.nextVertices);
        const manifest = serialize(project);
        const reparsed = parseManifest(JSON.parse(JSON.stringify(manifest)));
        expect(isParsed(reparsed)).toBe(true);
        if (!isParsed(reparsed)) return;
        const reloaded = manifestToProject(reparsed.manifest);
        expect(projectsEqual(project, reloaded)).toBe(true);
      }),
      { seed: SEED_21003, numRuns: RUNS_21003 },
    );
  });
});

describe('seed=21004 — precondition rejections are pure no-ops with the right reason', () => {
  it('TooFew: 0 or 1 distinct targets is rejected and never mutates the world', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ start: fc.constant(0), end: fc.constant(100) }), { minLength: 2, maxLength: 5 }),
        fc.boolean(),
        (specs, zero) => {
          const { features, store } = flatLeafWorld(specs);
          const before = featureWorldSnapshot(features, store);
          const targetIds = zero ? [] : [features[0]!.id, features[0]!.id];
          const res = buildMergeProposal({
            features,
            vertices: store,
            targetIds,
            parentDecision: parentNone,
            propertyDecision: STD_PROP,
            ids: idPorts(),
          });
          expect(res.status).toBe(MERGE_STATUS.Rejected);
          if (res.status === MERGE_STATUS.Rejected) {
            expect(res.kind).toBe(MERGE_REJECT.TooFew);
          }
          expect(featureWorldSnapshot(features, store)).toBe(before);
          const verdict = validateMergePreconditions(features, targetIds);
          expect(verdict.ok).toBe(false);
          if (!verdict.ok) expect(verdict.reason).toBe(MERGE_REJECT.TooFew);
        },
      ),
      { seed: SEED_21004, numRuns: RUNS_21004 },
    );
  });

  it('NotPresentAtTime: a target id absent from the feature set (the time slice) is rejected as a no-op', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ start: fc.constant(0), end: fc.constant(100) }), { minLength: 1, maxLength: 4 }),
        (specs) => {
          const { features, store } = flatLeafWorld(specs);
          const before = featureWorldSnapshot(features, store);
          const ghost = asFeatureId(`bh4r-ghost-${nextCounter()}`); // never in `features`.
          const present = features[0]!.id;
          const res = buildMergeProposal({
            features,
            vertices: store,
            targetIds: [present, ghost],
            parentDecision: parentNone,
            propertyDecision: STD_PROP,
            ids: idPorts(),
          });
          expect(res.status).toBe(MERGE_STATUS.Rejected);
          if (res.status === MERGE_STATUS.Rejected) {
            expect(res.kind).toBe(MERGE_REJECT.NotPresentAtTime);
          }
          expect(featureWorldSnapshot(features, store)).toBe(before);
        },
      ),
      { seed: SEED_21004, numRuns: RUNS_21004 },
    );
  });

  it('decorative startYear/endYear never gate a merge: two leaves in the slice merge whatever their years (B135)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -200, max: 200 }),
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: -1000, max: 1000 }), // the year the slice was taken at (not passed; only shapes A)
        (bStart, span, atTime) => {
          const bEnd = bStart + span;
          // 両方とも切り口（地物の集合）の中にあるので存在する。B の飾りの期間は読まない
          // （B135: 3000 で割れた片は 3000/3000 でも、アンカーにより 3200 に存在する）。
          const { features, store } = flatLeafWorld([
            { start: atTime - 10, end: atTime + 10 },
            { start: bStart, end: bEnd },
          ]);
          const res = buildMergeProposal({
            features,
            vertices: store,
            targetIds: [features[0]!.id, features[1]!.id],
            parentDecision: parentNone,
            propertyDecision: STD_PROP,
            ids: idPorts(),
          });
          expect(res.status).toBe(MERGE_STATUS.Proposal);
        },
      ),
      { seed: SEED_21004, numRuns: RUNS_21004 },
    );
  });

  it('VerticalRelation: an ancestor + descendant pair is rejected as a no-op', () => {
    fc.assert(
      fc.property(dim, dim, (w, h) => {
        const b = box(0, w, 0, h);
        const verts = b.ids.map((id, k) => createVertex(id, b.coords[k]!));
        const store = createVertexStore(verts);
        const parentAggId = asFeatureId(`bh4r-par-${nextCounter()}`);
        const childId = asFeatureId(`bh4r-chi-${nextCounter()}`);
        const child = createLeafFeature(
          childId,
          createBasicAttributes('child', 0, 100),
          COLOR,
          createShape([createTerritoryRing(freshRid(), b.ids)]),
          { parentId: parentAggId },
        );
        const parentAgg = createAggregateFeature(
          parentAggId,
          createBasicAttributes('parent', 0, 100),
          COLOR,
        );
        const features: Feature[] = [child, parentAgg];
        const before = featureWorldSnapshot(features, store);

        const res = buildMergeProposal({
          features,
          vertices: store,
          targetIds: [parentAggId, childId],
          parentDecision: parentNone,
          propertyDecision: STD_PROP,
          ids: idPorts(),
        });
        expect(res.status).toBe(MERGE_STATUS.Rejected);
        if (res.status === MERGE_STATUS.Rejected) {
          expect(res.kind).toBe(MERGE_REJECT.VerticalRelation);
        }
        expect(featureWorldSnapshot(features, store)).toBe(before);

        const forest = buildForest(features);
        expect(isVerticallyRelated(forest, parentAggId, childId)).toBe(true);
        expect(isVerticallyRelated(forest, childId, parentAggId)).toBe(true);
      }),
      { seed: SEED_21004, numRuns: RUNS_21004 },
    );
  });
});

describe('seed=21004 — precondition is a hard guard (metamorphic: drop the relation)', () => {
  it('a vertical pair is Rejected; re-pointing the child to top-level flips the SAME targets to Proposal', () => {
    fc.assert(
      fc.property(dim, dim, (w, h) => {
        const b = box(0, w, 0, h);
        const verts = b.ids.map((id, k) => createVertex(id, b.coords[k]!));
        // 関係を外した後に有効に結合できるよう、離れた 2 つ目の箱を用意する。
        const b2 = box(w + 20, w + 20 + w, 0, h);
        const verts2 = b2.ids.map((id, k) => createVertex(id, b2.coords[k]!));
        const store = createVertexStore([...verts, ...verts2]);

        const parentAggId = asFeatureId(`bh4g-par-${nextCounter()}`);
        const childId = asFeatureId(`bh4g-chi-${nextCounter()}`);
        const otherLeafId = asFeatureId(`bh4g-oth-${nextCounter()}`);
        const child = createLeafFeature(
          childId,
          createBasicAttributes('child', 0, 100),
          COLOR,
          createShape([createTerritoryRing(freshRid(), b.ids)]),
          { parentId: parentAggId },
        );
        const otherLeaf = createLeafFeature(
          otherLeafId,
          createBasicAttributes('other', 0, 100),
          COLOR,
          createShape([createTerritoryRing(freshRid(), b2.ids)]),
          { parentId: parentAggId },
        );
        const parentAgg = createAggregateFeature(
          parentAggId,
          createBasicAttributes('parent', 0, 100),
          COLOR,
        );
        const features: Feature[] = [child, otherLeaf, parentAgg];

        // 親子は分類の前に番人で拒否される。
        const rejected = buildMergeProposal({
          features,
          vertices: store,
          targetIds: [parentAggId, childId],
          parentDecision: parentNone,
          propertyDecision: STD_PROP,
          ids: idPorts(),
        });
        expect(rejected.status).toBe(MERGE_STATUS.Rejected);
        if (rejected.status === MERGE_STATUS.Rejected) {
          expect(rejected.kind).toBe(MERGE_REJECT.VerticalRelation);
        }

        const childTop = withParentId21003(child, undefined) as LeafFeature;
        const featuresFixed: Feature[] = [childTop, otherLeaf, parentAgg];
        const accepted = buildMergeProposal({
          features: featuresFixed,
          vertices: store,
          targetIds: [childId, otherLeafId],
          parentDecision: parentNone,
          propertyDecision: STD_PROP,
          ids: idPorts(),
        });
        expect(accepted.status).toBe(MERGE_STATUS.Proposal);
        if (accepted.status === MERGE_STATUS.Proposal) {
          const result = accepted.proposal.nextFeatures.find(
            (x) => x.id === accepted.proposal.resultFeatureId,
          );
          expect(result?.kind).toBe('leaf');
          if (result && result.kind === 'leaf') {
            expect(isAlternationValid(result.shape)).toBe(true);
          }
        }
      }),
      { seed: SEED_21004, numRuns: RUNS_21004 },
    );
  });
});

// 飾りの年は参照しない（B135）ので、その境界の検査は置かない。
