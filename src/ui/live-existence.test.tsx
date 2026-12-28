// UI — live-existence resolver regression tests.
//
// REGRESSION (bughunt: the live store was created with NO ExistenceResolver, so a
// time change never deselected a feature/vertex that ceased to exist — the U22
// re-validation funnel was a silent no-op in the shipped app, FR-64/66/70). These
// tests pin BOTH halves of the fix:
//   1. createLiveExistenceResolver answers existence from the LIVE committed root
//      via the SAME featuresAt/verticesAt live-lookup the renderer/hit-test use.
//   2. A session store wired with that resolver (as App.tsx now does) drops the
//      active feature + vertex selection when setCurrentTime moves to a time the
//      feature no longer exists at, and keeps it while the feature is present.

import { describe, expect, it } from 'vitest';

import { createLiveExistenceResolver } from './live-existence';
import type { DomainRoot } from './consistency-context';
import { TOOL_ID } from './shell/tools';
import { EDIT_MODE } from './state/session';
import { createSessionStore, TIME_CHANGE_SOURCE, type SessionStore } from './state/store';
import type { StoreApi } from 'zustand/vanilla';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { getCalendar } from '../domain/time/calendar';
import { createEditProposal } from '../domain/consistency/index';
import { timePointYear } from '../domain/time/time-point';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createLeafFeature, type LeafFeature } from '../domain/feature';
import { createShape, createTerritoryRing } from '../domain/ring';
import { createVertex, type Vertex } from '../domain/vertex';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { AddSnapshot } from '../domain/add/index';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

function emptyProject(): DomainRoot {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** A 2×2 square leaf at the given lon/lat offset. */
function squareLeaf(
  idRaw: string,
  vPrefix: string,
  ox: number,
  oy: number,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
  ];
  const vertices = corners.map((c, i) =>
    createVertex(asVertexId(`${vPrefix}-${i}`), { lon: c[0]! + ox, lat: c[1]! + oy }),
  );
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(idRaw),
    createBasicAttributes(idRaw, 0, 0),
    color,
    createShape([ring]),
  );
  return { feature, vertices };
}

function snapshotOf(feature: LeafFeature, vertices: Vertex[]): AddSnapshot {
  return { feature, vertices, sharedCandidateIds: new Map() };
}

/** Commit one leaf at the given time and return the new root. */
function withLeaf(
  root: DomainRoot,
  leaf: { feature: LeafFeature; vertices: Vertex[] },
  year: number,
): DomainRoot {
  return applyAddProposal(
    root,
    createEditProposal(leaf.feature.id, timePointYear(year), snapshotOf(leaf.feature, leaf.vertices)),
  );
}

describe('createLiveExistenceResolver', () => {
  it('answers feature/vertex existence from the live committed root', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withLeaf(emptyProject(), a, 1000);
    const resolver = createLiveExistenceResolver(() => root);
    const vid = a.vertices[0]!.id;

    // Present at and after the anchor time.
    expect(resolver.featureExistsAt(a.feature.id, timePointYear(1000))).toBe(true);
    expect(resolver.vertexExistsAt(a.feature.id, vid, timePointYear(1000))).toBe(true);

    // Absent BEFORE the anchor exists (bounded existence, lower edge).
    expect(resolver.featureExistsAt(a.feature.id, timePointYear(500))).toBe(false);
    expect(resolver.vertexExistsAt(a.feature.id, vid, timePointYear(500))).toBe(false);

    // An id that was never committed is never present.
    expect(resolver.featureExistsAt(asFeatureId('ghost'), timePointYear(1000))).toBe(false);
  });

  it('B26: featureExistsInAnyYear answers whether the feature exists in some year', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withLeaf(emptyProject(), a, 1000);
    const resolver = createLiveExistenceResolver(() => root);
    expect(resolver.featureExistsInAnyYear?.(a.feature.id)).toBe(true);
    expect(resolver.featureExistsInAnyYear?.(asFeatureId('nowhere'))).toBe(false);
  });

  it('reads the root LIVE through the thunk (never a stale capture)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    let root = emptyProject();
    const resolver = createLiveExistenceResolver(() => root);

    expect(resolver.featureExistsAt(a.feature.id, timePointYear(1000))).toBe(false);
    root = withLeaf(root, a, 1000); // swap the live root after the resolver was built
    expect(resolver.featureExistsAt(a.feature.id, timePointYear(1000))).toBe(true);
  });
});

describe('session store wired with the live existence resolver (App.tsx wiring)', () => {
  it('B26: keeps the active feature when a time change moves past its existence', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withLeaf(emptyProject(), a, 1000);

    // Hold the store behind a ref so the resolver thunk can read it AFTER creation
    // (the same chicken/egg the App.tsx liveRootRef resolves).
    const ref: { store: StoreApi<SessionStore<DomainRoot>> | null } = { store: null };
    const store = createSessionStore<DomainRoot>({
      initialDomain: root,
      existence: createLiveExistenceResolver(() => ref.store!.getState().domain),
      initial: {
        activeFeature: a.feature.id,
        currentTime: timePointYear(1000),
      },
    });
    ref.store = store;

    // Selected while present.
    expect(store.getState().activeFeature).toBe(a.feature.id);

    // B26（2026-11-03 の所有者の裁定）: 存在する前の年へ動かしても選択は保つ（旧版は外していた）。
    store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().activeFeature).toBe(a.feature.id);

    // 存在する年へ戻れば、選び直さずにそのまま選んだ状態で続く。
    store.getState().setCurrentTime(timePointYear(2000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().activeFeature).toBe(a.feature.id);
    store.getState().setCurrentTime(timePointYear(3000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().activeFeature).toBe(a.feature.id);
  });

  it('drops the vertex selection when its vertices cease to exist at the new time', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withLeaf(emptyProject(), a, 1000);

    const ref: { store: StoreApi<SessionStore<DomainRoot>> | null } = { store: null };
    const store = createSessionStore<DomainRoot>({
      initialDomain: root,
      existence: createLiveExistenceResolver(() => ref.store!.getState().domain),
      initial: {
        currentTime: timePointYear(1000),
        mode: EDIT_MODE.Edit,
        activeTool: TOOL_ID.EditVertex,
      },
    });
    ref.store = store;
    store.getState().replaceVertexSelection(a.feature.id, [a.vertices[0]!.id, a.vertices[1]!.id]);
    expect(store.getState().selection.vertexIds.size).toBe(2);

    store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().selection.vertexIds.size).toBe(0);
    expect(store.getState().selection.vertexOwner).toBeNull();
  });

  it('動かした年をまたいで年を替えても、書き置きの対応で同じ角の頂点の選択を保つ', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    let root = withLeaf(emptyProject(), a, 0);
    // 1000 年に角 va-0 を新しい番号 va-0-moved で動かす（頂点不変化）。
    const movedId = asVertexId('va-0-moved');
    root = applyEditProposal(
      root,
      createEditProposal(a.feature.id, timePointYear(1000), {
        feature: a.feature,
        vertices: [createVertex(movedId, { lon: 0, lat: 10 })],
        movedVertexRenames: new Map([[a.vertices[0]!.id, movedId]]),
      }),
      getCalendar('gregorian'),
    );

    const ref: { store: StoreApi<SessionStore<DomainRoot>> | null } = { store: null };
    const store = createSessionStore<DomainRoot>({
      initialDomain: root,
      existence: createLiveExistenceResolver(() => ref.store!.getState().domain),
      initial: {
        currentTime: timePointYear(1000),
        mode: EDIT_MODE.Edit,
        activeTool: TOOL_ID.EditVertex,
      },
    });
    ref.store = store;
    store.getState().replaceVertexSelection(a.feature.id, [movedId, a.vertices[1]!.id]);
    expect(store.getState().selection.vertexIds).toEqual(new Set([movedId, a.vertices[1]!.id]));

    // 動かした年より古い年では、書き置きの対応で旧番号で選んだままになる。
    store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().selection.vertexOwner).toBe(a.feature.id);
    expect(store.getState().selection.vertexIds).toEqual(
      new Set([a.vertices[0]!.id, a.vertices[1]!.id]),
    );

    // 戻れば新しい番号で選んだままになる。
    store.getState().setCurrentTime(timePointYear(1000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().selection.vertexIds).toEqual(new Set([movedId, a.vertices[1]!.id]));
  });
});

describe('年の移動で頂点の選択が別の頂点へ移らない（削除＋追加で輪の並びが変わる形）', () => {
  // 1000 年: 四角 va-0(a)・va-1(b)・va-2(c)・va-3(d)。
  // 2000 年: b を削除し、辺 c-d に va-m(m) を足す → 輪は a・c・m・d。
  function rootWithRingChangedAt2000(): { root: DomainRoot; featureId: ReturnType<typeof asFeatureId> } {
    const a = squareLeaf('f-a', 'va', 0, 0);
    let root = withLeaf(emptyProject(), a, 1000);
    const mId = asVertexId('va-m');
    const ring = createTerritoryRing(asRingId('r-f-a'), [
      a.vertices[0]!.id,
      a.vertices[2]!.id,
      mId,
      a.vertices[3]!.id,
    ]);
    const feature2000 = createLeafFeature(
      a.feature.id,
      createBasicAttributes('f-a', 0, 0),
      color,
      createShape([ring]),
    );
    root = applyEditProposal(
      root,
      createEditProposal(a.feature.id, timePointYear(2000), {
        feature: feature2000,
        vertices: [createVertex(mId, { lon: 1, lat: 2 })],
      }),
      getCalendar('gregorian'),
    );
    return { root, featureId: a.feature.id };
  }

  function storeAt1000(root: DomainRoot) {
    const ref: { store: StoreApi<SessionStore<DomainRoot>> | null } = { store: null };
    const store = createSessionStore<DomainRoot>({
      initialDomain: root,
      existence: createLiveExistenceResolver(() => ref.store!.getState().domain),
      initial: {
        currentTime: timePointYear(1000),
        mode: EDIT_MODE.Edit,
        activeTool: TOOL_ID.EditVertex,
      },
    });
    ref.store = store;
    return store;
  }

  it('2000 年にもある c を選んだまま年を替えると、選択は m へ移らず c のまま', () => {
    const { root, featureId } = rootWithRingChangedAt2000();
    const store = storeAt1000(root);
    store.getState().replaceVertexSelection(featureId, [asVertexId('va-2')]);
    store.getState().setCurrentTime(timePointYear(2000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().selection.vertexOwner).toBe(featureId);
    expect(store.getState().selection.vertexIds).toEqual(new Set([asVertexId('va-2')]));
  });

  it('2000 年に無い b を選んだまま年を替えると、輪の同じ位置の c へ移らず選択が外れる', () => {
    const { root, featureId } = rootWithRingChangedAt2000();
    const store = storeAt1000(root);
    store.getState().replaceVertexSelection(featureId, [asVertexId('va-1')]);
    store.getState().setCurrentTime(timePointYear(2000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().selection.vertexIds.size).toBe(0);
    expect(store.getState().selection.vertexOwner).toBeNull();
  });
});

describe('吸着の書き置きをたどるとき、その地物に当てはまらない書き置きまでたどらない', () => {
  // 面 A: (0,0)(10,0)(10,10)(5,15)(0,10)、面 C: (12,14)(24,10)(20,16)。
  // 2500 年に C の角 (12,14) を A の角 (10,10) へ吸着し、次に 2000 年に A の
  // 角 (5,15) を C の角 (12,14) へ吸着する。A は 2000 年から (12,14) を引き、
  // (10,10) は A の別の角のままである。
  function leafOf(
    idRaw: string,
    corners: readonly (readonly [string, number, number])[],
  ): { feature: LeafFeature; vertices: Vertex[] } {
    const vertices = corners.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));
    const ring = createTerritoryRing(
      asRingId(`r-${idRaw}`),
      vertices.map((v) => v.id),
    );
    const feature = createLeafFeature(
      asFeatureId(idRaw),
      createBasicAttributes(idRaw, 0, 0),
      color,
      createShape([ring]),
    );
    return { feature, vertices };
  }

  function rootWithCrossSnaps(): { root: DomainRoot; featureAId: ReturnType<typeof asFeatureId> } {
    const a = leafOf('f-a', [
      ['va-0', 0, 0],
      ['va-1', 10, 0],
      ['va-2', 10, 10],
      ['va-3', 5, 15],
      ['va-4', 0, 10],
    ]);
    const c = leafOf('f-c', [
      ['vc-0', 12, 14],
      ['vc-1', 24, 10],
      ['vc-2', 20, 16],
    ]);
    let root = withLeaf(emptyProject(), a, 1000);
    root = withLeaf(root, c, 1000);
    const snap = (
      owner: { feature: LeafFeature },
      year: number,
      dragged: string,
      lon: number,
      lat: number,
      target: string,
    ): DomainRoot =>
      applyEditProposal(
        root,
        createEditProposal(owner.feature.id, timePointYear(year), {
          feature: owner.feature,
          vertices: [createVertex(asVertexId(dragged), { lon, lat })],
          sharePair: { dragged: asVertexId(dragged), target: asVertexId(target) },
        }),
        getCalendar('gregorian'),
      );
    root = snap(c, 2500, 'vc-0', 12, 14, 'va-2');
    root = snap(a, 2000, 'va-3', 5, 15, 'vc-0');
    return { root, featureAId: a.feature.id };
  }

  function storeAt(root: DomainRoot, year: number) {
    const ref: { store: StoreApi<SessionStore<DomainRoot>> | null } = { store: null };
    const store = createSessionStore<DomainRoot>({
      initialDomain: root,
      existence: createLiveExistenceResolver(() => ref.store!.getState().domain),
      initial: {
        currentTime: timePointYear(year),
        mode: EDIT_MODE.Edit,
        activeTool: TOOL_ID.EditVertex,
      },
    });
    ref.store = store;
    return store;
  }

  it('1000 年で A の (5,15) を選んで 3000 年へ進むと、選択は A の別の角 (10,10) へ移らず (12,14) になる', () => {
    const { root, featureAId } = rootWithCrossSnaps();
    const store = storeAt(root, 1000);
    store.getState().replaceVertexSelection(featureAId, [asVertexId('va-3')]);
    store.getState().setCurrentTime(timePointYear(3000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().selection.vertexOwner).toBe(featureAId);
    expect(store.getState().selection.vertexIds).toEqual(new Set([asVertexId('vc-0')]));
  });

  it('複数の角を選択して年を往復しても、もともと別の角だった選択が一つに潰れない', () => {
    const { root, featureAId } = rootWithCrossSnaps();
    const store = storeAt(root, 1000);
    store.getState().replaceVertexSelection(featureAId, [asVertexId('va-2'), asVertexId('va-3')]);
    for (const year of [3000, 1000, 3000, 1000]) {
      store.getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump);
      expect(store.getState().selection.vertexOwner).toBe(featureAId);
      expect(store.getState().selection.vertexIds).toEqual(new Set([
        asVertexId('va-2'), asVertexId(year === 3000 ? 'vc-0' : 'va-3'),
      ]));
    }
  });

  it('吸着した年をまたいで古い年へ戻っても、吸着前の番号で選択を保つ', () => {
    const { root, featureAId } = rootWithCrossSnaps();
    const store = storeAt(root, 3000);
    store.getState().replaceVertexSelection(featureAId, [asVertexId('vc-0')]);
    store.getState().setCurrentTime(timePointYear(1000), TIME_CHANGE_SOURCE.NumericJump);
    expect(store.getState().selection.vertexOwner).toBe(featureAId);
    expect(store.getState().selection.vertexIds).toEqual(new Set([asVertexId('va-3')]));
  });
});
