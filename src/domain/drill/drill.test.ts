
import { immediateSteps } from '../../test-support/immediate-steps';
import { describe, expect, it, vi } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, withLeafShape, FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { RING_KIND, createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore } from '../vertex';
import { timePointYear } from '../time/time-point';
import {
  CONFLICT_KIND,
  PROCESS_STATUS,
  createEditProposal,
  type Conflict,
  type ConsistencyPorts,
  type EditProposal,
} from '../consistency/types';
import { startProcess } from '../consistency/orchestrator';
import type { Command } from '../command/command';
import type { FeatureSnapshot } from '../editing/edit-flow';
import { applyEditProposal } from '../editing/apply-proposal';
import { applyAddProposal } from '../editing/apply-add-proposal';
import { applyDrillProposal } from '../editing/apply-carve-proposal';
import { getCalendar } from '../time/calendar';
import { checkConsistency, INCONSISTENCY } from '../persistence/consistency';
import type { DomainProject } from '../persistence/serialize';
import {
  DRILL_STATUS,
  drillRegion,
  type DrillInput,
  type DrillResult,
} from './drill';
import { assembleDrillProposal, toEditProposal, type DrillEditProposal } from './proposal';
import { aggregate, centralRegion, fid, freshIdPorts, squareLeaf, unitSquare } from './fixtures';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const NEW_PROPS = {
  attributes: createBasicAttributes('新地物', 1500, 1600),
  color: createColorInfo(true, '#abc', '#0f0', '#000'),
} as const;

function baseInput(target: Feature, store: DrillInput['store']): DrillInput {
  return {
    target,
    store,
    region: centralRegion(),
    editBaseTime: timePointYear(1500),
    newProperties: NEW_PROPS,
    ids: freshIdPorts(),
  };
}

describe('drillRegion — 新地物生成 + 穴形成 (受け入れ1)', () => {
  it('原末端は同一性を保ち、新地物は別IDの末端地物として生成される', () => {
    const { feature, store } = unitSquare();
    const res = drillRegion(baseInput(feature, store));
    expect(res.status).toBe(DRILL_STATUS.Drilled);
    if (res.status !== DRILL_STATUS.Drilled) return;

    expect(res.proposal.originalFeatureId).toBe(feature.id);
    expect(res.proposal.newFeature.id).not.toBe(feature.id);
    expect(res.proposal.newFeature.kind).toBe(FEATURE_KIND.Leaf);
  });

  it('穴付き原末端は territory + hole を持つ (穴形成)', () => {
    const { feature, store } = unitSquare();
    const res = drillRegion(baseInput(feature, store));
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');
    const kinds = res.proposal.holedShape.rings.map((r) => r.kind);
    expect(kinds).toContain(RING_KIND.Territory);
    expect(kinds).toContain(RING_KIND.Hole);
  });

  it('新地物の形状は territory リングのみ (穴なしの独立面)', () => {
    const { feature, store } = unitSquare();
    const res = drillRegion(baseInput(feature, store));
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');
    const kinds = res.proposal.newFeature.shape.rings.map((r) => r.kind);
    expect(kinds).toEqual([RING_KIND.Territory]);
  });
});

describe('上位領域の初期継承 (受け入れ2 / FR-45 / FR-39)', () => {
  it('原末端が親 A を持つと新地物の親も A になる', () => {
    const parentA = fid('agg-A');
    const { feature, store } = unitSquare('sq', { parentId: parentA });
    const res = drillRegion(baseInput(feature, store));
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');
    expect(res.proposal.newFeature.parentId).toBe(parentA);
  });

  it('原末端が最上位なら新地物も最上位 (親なし; 教訓5.18)', () => {
    const { feature, store } = unitSquare(); // no parent.
    const res = drillRegion(baseInput(feature, store));
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');
    // 最上位フラグ真⇔親なし: the parentId key is absent on the new feature.
    expect('parentId' in res.proposal.newFeature).toBe(false);
  });
});

describe('対概念分離: 穴あけは必ず地物数を 1 増やす (受け入れ3 / FR-23)', () => {
  it('成功結果は常に新地物 id を持つ (形状編集のみの経路を持たない)', () => {
    const { feature, store } = unitSquare();
    const res: DrillResult = drillRegion(baseInput(feature, store));
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');
    expect(res.proposal.originalFeatureId).toBe(feature.id);
    expect(res.proposal.newFeature.id).not.toBe(feature.id);
  });
});

describe('集約地物の拒否 (受け入れ7)', () => {
  it('集約地物を対象に渡すと拒否し、日本語メッセージを持つ', () => {
    const { store } = unitSquare();
    const res = drillRegion(baseInput(aggregate(), store));
    expect(res.status).toBe(DRILL_STATUS.Rejected);
    if (res.status !== DRILL_STATUS.Rejected) return;
    expect(res.message).toMatch(/集約地物/);
    expect(res.reason).toBeTruthy();
  });
});

// 穴あけの提案は元の地物と新しい地物を1つのスナップショットにまとめ、1つのコマンドになる。
// スパイで、検証の呼び出しと makeCommand が1回だけであることを確かめる。

interface FakeState {
  readonly features: ReadonlyMap<FeatureId, Feature>;
}

function makeSpyPorts(conflicts: readonly Conflict[] = []): {
  ports: ConsistencyPorts<FakeState, DrillEditProposal>;
  spies: {
    applyProposal: ReturnType<typeof vi.fn>;
    checkTime: ReturnType<typeof vi.fn>;
    detectSpatial: ReturnType<typeof vi.fn>;
    makeCommand: ReturnType<typeof vi.fn>;
  };
} {
  const applyProposal = vi.fn(
    (current: FakeState, proposal: EditProposal<DrillEditProposal>): FakeState => {
      const next = new Map(current.features);
      const original = next.get(proposal.snapshot.originalFeatureId);
      if (original !== undefined && original.kind === FEATURE_KIND.Leaf) {
        next.set(original.id, { ...(original as LeafFeature), shape: proposal.snapshot.holedShape });
      }
      next.set(proposal.snapshot.newFeature.id, proposal.snapshot.newFeature);
      return { features: next };
    },
  );
  const checkTime = vi.fn(() => ({ ok: true as const }));
  const detectSpatial = vi.fn(() => conflicts);
  const makeCommand = vi.fn(
    (_baseline: FakeState, finalState: FakeState): Command<FakeState> =>
      ({
        label: 'drill',
        execute: () => ({ state: finalState, result: { touchedFeatureIds: [] } }),
        undo: () => ({ state: _baseline, result: { touchedFeatureIds: [] } }),
        redo: () => ({ state: finalState, result: { touchedFeatureIds: [] } }),
      }) as unknown as Command<FakeState>,
  );

  return {
    ports: {
      applyProposal,
      checkTime,
      checkConstraints: () => [],
      detectSpatial,
      applyResolutionSteps: immediateSteps((s) => { return s; }),
      makeCommand,
    },
    spies: { applyProposal, checkTime, detectSpatial, makeCommand },
  };
}

describe('U13 整合性維持プロセスのトリガーと単一アンドゥ単位 (受け入れ4 / FR-94)', () => {
  it('穴あけ確定で固定順序の検証が呼ばれ、1 つのコマンドに束ねられる', () => {
    const { feature, store } = unitSquare();
    const drill = drillRegion(baseInput(feature, store));
    if (drill.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');

    const current: FakeState = { features: new Map([[feature.id, feature as Feature]]) };
    const proposal = toEditProposal(drill.proposal, drill.anchorTime);
    const { ports, spies } = makeSpyPorts();

    const result = startProcess(current, proposal, ports);

    expect(spies.applyProposal).toHaveBeenCalledTimes(1);
    expect(spies.checkTime).toHaveBeenCalledTimes(1);
    expect(spies.detectSpatial).toHaveBeenCalledTimes(1);
    expect(spies.makeCommand).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;

    expect(result.state.features.size).toBe(2);
    expect(result.state.features.has(drill.proposal.newFeature.id)).toBe(true);
    const remained = result.state.features.get(feature.id);
    expect(remained?.kind).toBe(FEATURE_KIND.Leaf);
    expect(remained?.kind === FEATURE_KIND.Leaf
      ? (remained as LeafFeature).shape.rings.map((r) => r.kind)
      : []).toContain(RING_KIND.Hole);
  });

  it('競合がある場合は確定せず、確定のコマンドを作らない', () => {
    const { feature, store } = unitSquare();
    const drill = drillRegion(baseInput(feature, store));
    if (drill.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');

    const current: FakeState = { features: new Map([[feature.id, feature as Feature]]) };
    const proposal = toEditProposal(drill.proposal, drill.anchorTime);
    const conflict: Conflict = {
      id: 'drill-conflict',
      kind: CONFLICT_KIND.TerminalOverlap,
      time: { kind: 'point', at: drill.anchorTime },
      a: { featureId: feature.id, displayName: '元の地物' },
      b: { featureId: drill.proposal.newFeature.id, displayName: '新しい地物' },
      overlap: [[[]]],
    };
    const { ports, spies } = makeSpyPorts([conflict]);

    const result = startProcess(current, proposal, ports);

    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (result.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(result.conflicts).toEqual([conflict]);
    expect(spies.detectSpatial).toHaveBeenCalledTimes(1);
    expect(spies.makeCommand).not.toHaveBeenCalled();
  });

  it('アンドゥで穴あけ前状態へ完全復元し、リドゥで新地物IDを再採番せず復元する (受け入れ4後半 / 教訓5.20)', () => {
    const { feature, store } = unitSquare();
    const drill = drillRegion(baseInput(feature, store));
    if (drill.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');

    const baseline: FakeState = { features: new Map([[feature.id, feature as Feature]]) };
    const proposal = toEditProposal(drill.proposal, drill.anchorTime);
    const { ports } = makeSpyPorts();

    const result = startProcess(baseline, proposal, ports);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;

    const command = result.command;

    expect(result.state.features.size).toBe(2);
    const drilledOriginal = result.state.features.get(feature.id);
    expect(drilledOriginal?.kind === FEATURE_KIND.Leaf
      ? (drilledOriginal as LeafFeature).shape.rings.map((r) => r.kind)
      : []).toContain(RING_KIND.Hole);

    const undone = command.undo(result.state);
    expect(undone.state.features.size).toBe(1);
    expect(undone.state.features.has(drill.proposal.newFeature.id)).toBe(false);
    const restored = undone.state.features.get(feature.id);
    expect(restored).toBeDefined();
    expect(restored?.kind).toBe(FEATURE_KIND.Leaf);
    if (restored?.kind === FEATURE_KIND.Leaf) {
      const restoredKinds = (restored as LeafFeature).shape.rings.map((r) => r.kind);
      expect(restoredKinds).toEqual([RING_KIND.Territory]);
      expect(restoredKinds).not.toContain(RING_KIND.Hole);
    }
    expect(restored).toBe(feature as Feature);

    const redone = command.redo(undone.state);
    expect(redone.state.features.size).toBe(2);
    expect(redone.state.features.has(drill.proposal.newFeature.id)).toBe(true);
    const replayed = redone.state.features.get(drill.proposal.newFeature.id);
    expect(replayed?.id).toBe(drill.proposal.newFeature.id);
    // redo は記録された plain data を再生するだけ — execute 時と同一の新地物オブジェクト.
    expect(replayed).toBe(result.state.features.get(drill.proposal.newFeature.id));
  });
});

describe('編集基準時刻の受け渡し (FR-57)', () => {
  it('結果の anchorTime は入力の編集基準時刻に一致する', () => {
    const { feature, store } = unitSquare();
    const input = { ...baseInput(feature, store), editBaseTime: timePointYear(1789) };
    const res = drillRegion(input);
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');
    expect(res.anchorTime).toEqual(timePointYear(1789));
    const proposal = toEditProposal(res.proposal, res.anchorTime);
    expect(proposal.anchorTime).toEqual(timePointYear(1789));
    expect(proposal.featureId).toBe(feature.id);
  });
});

describe('assembleDrillProposal — 直接組み立て (頂点束ね・教訓5.20)', () => {
  it('両側の頂点を 1 つの表から束ね（穴の縁は両方が同じ ID）、ID再採番せず初回IDを保持する', () => {
    const { feature } = unitSquare();
    const ids = freshIdPorts();
    const geo = {
      holedOriginal: [[[
        { lon: 0, lat: 0 }, { lon: 10, lat: 0 }, { lon: 10, lat: 10 }, { lon: 0, lat: 10 },
      ], [
        { lon: 3, lat: 3 }, { lon: 7, lat: 3 }, { lon: 7, lat: 7 }, { lon: 3, lat: 7 },
      ]]],
      newRegion: [[[
        { lon: 3, lat: 3 }, { lon: 7, lat: 3 }, { lon: 7, lat: 7 }, { lon: 3, lat: 7 },
      ]]],
      edgeCuts: [],
    };
    const { store } = unitSquare();
    const proposal = assembleDrillProposal({ target: feature, store, geometry: geo, newProperties: NEW_PROPS, ids })!;
    // 両側の頂点を束ねる: 外周の4つ（元の頂点）と、穴の縁の4つ。
    // 穴の縁の頂点は、元の地物の穴リングと新しくできた地物の領土リングが同じ ID で参照する。
    expect(proposal.vertices).toHaveLength(8);
    const holeRing = proposal.holedShape.rings.find((r) => r.kind === RING_KIND.Hole);
    expect([...(holeRing?.vertexIds ?? [])].sort()).toEqual([...proposal.newFeature.shape.rings[0]!.vertexIds].sort());
    // 新しい地物の id は注入した採番口から作る。
    expect(proposal.newFeature.id).toMatch(/^drill-f-/);
    expect(proposal.originalFeatureId).toBe(feature.id);
  });
});

// 目盛りの外にある元の頂点がちょうど境界にあっても、穴の縁を 2 つの地物が同じ頂点で参照しているかの
// 確認で食い違いと判定して拒否してはいけない。
describe('目盛りの境にある元の頂点を持つ面にも穴あけできる', () => {
  it('外周に、目盛りのちょうど境の頂点（経度 2.83333335）を持つ面で、別の辺に接する穴をあけられる', () => {
    const { feature, store } = squareLeaf('sq', [
      createCoordinate(0, 0),
      createCoordinate(2.83333335, 0),
      createCoordinate(5.6666667, 0),
      createCoordinate(5.6666667, 10),
      createCoordinate(0, 10),
    ]);
    const res = drillRegion({
      ...baseInput(feature, store),
      region: [createCoordinate(0, 7.5), createCoordinate(0, 3), createCoordinate(2.83333335, 5)],
    });
    expect(res.status).toBe(DRILL_STATUS.Drilled);
    if (res.status !== DRILL_STATUS.Drilled) return;
    const holedIds = new Set(res.proposal.holedShape.rings.flatMap((r) => r.vertexIds));
    expect(res.proposal.newFeature.shape.rings.flatMap((r) => r.vertexIds).every((id) => holedIds.has(id))).toBe(true);
    // 元の外周の頂点は、目盛りの境にあるものも id を保つ（隣の面との共有が切れない）。
    for (const id of feature.shape.rings[0]!.vertexIds) expect(holedIds.has(id), String(id)).toBe(true);
  });
});

// 穴あけは元の地物の外周を変えないので、外周頂点は隣接地物と共有しうる。
// buildShapeFromArea が全座標へ新しい id を採番すると共有が壊れ、後続の連動移動で境界が裂ける。
// 未変更の外周頂点は再採番せず、元の id を再利用する。
describe('穴あけ後も原末端の外周頂点IDを保持する (data整合 / 波7同クラス)', () => {
  it('holed original の外周リングは元の頂点IDを再利用し、穴リングのみ新規採番する', () => {
    const { feature, store } = unitSquare('sq');
    const res = drillRegion(baseInput(feature, store));
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');

    const originalOuterIds = feature.shape.rings
      .flatMap((r) => r.vertexIds)
      .map((v) => v as string);
    const holedRings = res.proposal.holedShape.rings;
    const territory = holedRings.find((r) => r.kind === RING_KIND.Territory)!;
    const hole = holedRings.find((r) => r.kind === RING_KIND.Hole)!;
    const holedTerritoryIds = territory.vertexIds.map((v) => v as string);
    const holeIds = hole.vertexIds.map((v) => v as string);

    for (const oid of originalOuterIds) {
      expect(holedTerritoryIds).toContain(oid);
    }
    // 穴リングは元外周には無い真に新規な座標なので新規採番のまま.
    for (const hid of holeIds) {
      expect(originalOuterIds).not.toContain(hid);
    }
    // 束ねた頂点集合で、再利用した外周頂点の体も解決できる。
    const bundledIds = new Set(res.proposal.vertices.map((v) => v.id as string));
    for (const oid of originalOuterIds) expect(bundledIds.has(oid)).toBe(true);
  });

  it('新地物の内部頂点は従来どおり新規採番（原ID衝突なし）', () => {
    const { feature, store } = unitSquare('sq');
    const res = drillRegion(baseInput(feature, store));
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');
    const originalOuterIds = feature.shape.rings.flatMap((r) => r.vertexIds).map((v) => v as string);
    const newIds = res.proposal.newFeature.shape.rings.flatMap((r) => r.vertexIds).map((v) => v as string);
    for (const nid of newIds) expect(originalOuterIds).not.toContain(nid);
  });
});

describe('隣接地物と外周頂点を共有する末端の穴あけ (data整合 / FR-95 と同型)', () => {
  const cal = getCalendar('gregorian');

  function emptyProject(): DomainProject {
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

  it('穴あけ後、隣接は生存する共有頂点を指し・偽 divergence を出さない', () => {
    const { feature: target, store: targetStore } = unitSquare('sq');
    const nbrColor = createColorInfo(true, '#111', '#222', '#333');
    const nbrRing = createTerritoryRing(asRingId('r-nbr'), [
      asVertexId('sq-v1'), // (10,0) 共有
      asVertexId('nbr-a'), // (20,0)
      asVertexId('nbr-b'), // (20,10)
      asVertexId('sq-v2'), // (10,10) 共有
    ]);
    const neighbour = createLeafFeature(
      asFeatureId('nbr'),
      createBasicAttributes('隣', 0, 0),
      nbrColor,
      createShape([nbrRing]),
    );
    const nbrStore = createVertexStore([
      createVertex(asVertexId('sq-v1'), createCoordinate(10, 0)),
      createVertex(asVertexId('sq-v2'), createCoordinate(10, 10)),
      createVertex(asVertexId('nbr-a'), createCoordinate(20, 0)),
      createVertex(asVertexId('nbr-b'), createCoordinate(20, 10)),
    ]);

    let root = applyAddProposal(emptyProject(), {
      featureId: target.id,
      anchorTime: timePointYear(1500),
      snapshot: { feature: target, vertices: [...targetStore.byId.values()], sharedCandidateIds: new Map() },
    });
    root = applyAddProposal(root, {
      featureId: neighbour.id,
      anchorTime: timePointYear(1500),
      snapshot: { feature: neighbour, vertices: [...nbrStore.byId.values()], sharedCandidateIds: new Map() },
    });

    const res = drillRegion({
      target,
      store: targetStore,
      region: centralRegion(),
      editBaseTime: timePointYear(1500),
      newProperties: NEW_PROPS,
      ids: freshIdPorts(),
    });
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');

    const next = applyDrillProposal(root, toEditProposal(res.proposal, timePointYear(1500)), cal);

    const drilledHist = next.histories.find((h) => h.featureId === target.id)!;
    const dSnap = drilledHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;
    const dFeat = dSnap.features.find((f) => f.id === target.id)!;
    const drilledIds = dFeat.kind === 'leaf'
      ? dFeat.shape.rings.flatMap((r) => r.vertexIds).map((v) => v as string)
      : [];

    expect(drilledIds).toContain('sq-v1');
    expect(drilledIds).toContain('sq-v2');

    const nbrHist = next.histories.find((h) => h.featureId === neighbour.id)!;
    const nSnap = nbrHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;
    const nFeat = nSnap.features.find((f) => f.id === neighbour.id)!;
    const nbrIds = nFeat.kind === 'leaf'
      ? nFeat.shape.rings.flatMap((r) => r.vertexIds).map((v) => v as string)
      : [];
    const sharedAfter = drilledIds.filter((id) => nbrIds.includes(id));
    expect(sharedAfter).toContain('sq-v1');
    expect(sharedAfter).toContain('sq-v2');
    // 共有頂点 body は drilled original のスナップショットで解決できる（dangling でない）.
    expect(dSnap.vertices.byId.has(asVertexId('sq-v1'))).toBe(true);
    expect(dSnap.vertices.byId.has(asVertexId('sq-v2'))).toBe(true);

    const report = checkConsistency(next, cal);
    const divergence = report.inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    );
    expect(divergence).toBeUndefined();
    const missing = report.inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.MissingVertexReference,
    );
    expect(missing).toBeUndefined();
  });
});

// 新しい地物の歴史の錨に参照しない頂点のコピーを含めると、後で元の地物がその頂点を動かしたときに
// 座標が食い違う。新しい地物の歴史の錨の頂点表は、自分が参照する ID だけに剪定する（merge の
// pruneVertexStore と対称）。
describe('穴あけ新地物アンカーの頂点剪定（偽 VertexCoordinateDivergence 防止 / 第10波）', () => {
  const cal = getCalendar('gregorian');

  function emptyProject(): DomainProject {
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

  function drilledProject() {
    const { feature: target, store: targetStore } = unitSquare('sq');
    let root = applyAddProposal(emptyProject(), {
      featureId: target.id,
      anchorTime: timePointYear(1500),
      snapshot: {
        feature: target,
        vertices: [...targetStore.byId.values()],
        sharedCandidateIds: new Map(),
      },
    });
    const res = drillRegion({
      target,
      store: targetStore,
      region: centralRegion(),
      editBaseTime: timePointYear(1500),
      newProperties: NEW_PROPS,
      ids: freshIdPorts(),
    });
    if (res.status !== DRILL_STATUS.Drilled) throw new Error('expected drilled');
    root = applyDrillProposal(root, toEditProposal(res.proposal, timePointYear(1500)), cal);
    return { root, res, target };
  }

  it('新地物履歴アンカーの store は新地物が cite する id のみ（原外周/穴頂点の孤児なし）', () => {
    const { root, res, target } = drilledProject();
    const nf = res.proposal.newFeature;
    const nfHist = root.histories.find((h) => h.featureId === nf.id)!;
    const nfSnap = nfHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;

    const citedIds = nf.shape.rings.flatMap((r) => r.vertexIds);
    const citedStrings = citedIds.map((v) => v as string);
    const storeStrings = [...nfSnap.vertices.byId.keys()].map((v) => v as string);

    // merge の createdIds 経路と対称に、孤児コピーは0。
    expect([...storeStrings].sort()).toEqual([...citedStrings].sort());
    for (const outerId of target.shape.rings.flatMap((r) => r.vertexIds)) {
      expect(nfSnap.vertices.byId.has(outerId)).toBe(false);
    }
    for (const cid of citedIds) {
      expect(nfSnap.vertices.byId.has(cid)).toBe(true);
    }
  });

  it('穴あけ後に原末端の外周頂点を移動しても偽 VertexCoordinateDivergence が出ない', () => {
    const { root, target } = drilledProject();

    const origHist = root.histories.find((h) => h.featureId === target.id)!;
    const oSnap = origHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;
    const oFeat = oSnap.features.find((f) => f.id === target.id)!;
    if (oFeat.kind !== 'leaf') throw new Error('expected leaf');
    const movedId = asVertexId('sq-v0'); // 原外周の左下角（穴あけで不変・共有 body）.
    const oldBody = oSnap.vertices.byId.get(movedId)!;
    expect(oldBody).toBeDefined();

    // 外周頂点 sq-v0 を、同じ id のまま新しい体で移動する。
    const movedBody = createVertex(movedId, createCoordinate(-5, -5));
    const movedFeature = withLeafShape(oFeat, oFeat.shape); // 形状（id 列）は不変、body だけ移動.
    const snapshot: FeatureSnapshot = { feature: movedFeature, vertices: [movedBody] };
    const next = applyEditProposal(
      root,
      createEditProposal(target.id, timePointYear(1500), snapshot),
      cal,
    );

    const nHist = next.histories.find((h) => h.featureId === target.id)!;
    const nSnap = nHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;
    expect(nSnap.vertices.byId.get(movedId)!.coordinate.lon).toBeCloseTo(-5);
    expect(nSnap.vertices.byId.get(movedId)!.coordinate.lat).toBeCloseTo(-5);

    const report = checkConsistency(next, cal);
    const divergence = report.inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    );
    expect(divergence).toBeUndefined();
  });

  // 穴の縁の頂点は両方の地物が参照するため、両方の歴史の錨に同じ形で残る。参照しない頂点のコピーを
  // 含めると、後でその頂点を動かしたときに座標が食い違う。
  it('穴の縁の頂点は両方の地物が同じ id で引き、どちらの錨の store も自分が cite する id だけを持つ', () => {
    const { root, res, target } = drilledProject();
    const nf = res.proposal.newFeature;

    // 中に収まる穴なので、新しい地物が参照する頂点はすべて元の地物も参照する。
    const holedCited = new Set(
      res.proposal.holedShape.rings.flatMap((r) => r.vertexIds.map((v) => v as string)),
    );
    const nfCited = nf.shape.rings.flatMap((r) => r.vertexIds.map((v) => v as string));
    expect(nfCited.length).toBeGreaterThan(0);
    expect(nfCited.filter((id) => !holedCited.has(id))).toEqual([]);
    // 編集案の頂点は、同じ座標に 2 つ無い（穴の縁を片ごとに採番しない）。
    const keys = res.proposal.vertices.map((v) => `${String(v.coordinate.lon)},${String(v.coordinate.lat)}`);
    expect(new Set(keys).size).toBe(keys.length);
    // 中に収まる穴では、隣へ渡す材料（対応表・辺の途中の頂点）は空。
    expect(res.proposal.vertexRemap.size).toBe(0);
    expect(res.proposal.sharedEdgeCuts).toEqual([]);

    const origHist = root.histories.find((h) => h.featureId === target.id)!;
    const oSnap = origHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;
    const oFeat = oSnap.features.find((f) => f.id === target.id)!;
    const citedIds = oFeat.kind === 'leaf'
      ? oFeat.shape.rings.flatMap((r) => r.vertexIds)
      : [];
    const citedStrings = citedIds.map((v) => v as string);
    const storeStrings = [...oSnap.vertices.byId.keys()].map((v) => v as string);

    expect([...storeStrings].sort()).toEqual([...citedStrings].sort());
    for (const cid of citedIds) {
      expect(oSnap.vertices.byId.has(cid)).toBe(true);
    }
    const nfHist = root.histories.find((h) => h.featureId === nf.id)!;
    const nfSnap = nfHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;
    for (const id of nfCited) {
      expect(nfSnap.vertices.byId.get(asVertexId(id))).toEqual(oSnap.vertices.byId.get(asVertexId(id)));
    }
  });

  it('穴あけ後に新しくできた地物の頂点を移動すると、元の地物の穴の頂点も同じ座標へ動く（食い違わない）', () => {
    const { root, res, target } = drilledProject();
    const nf = res.proposal.newFeature;

    const nfHist = root.histories.find((h) => h.featureId === nf.id)!;
    const nSnap = nfHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;
    const nFeat = nSnap.features.find((f) => f.id === nf.id)!;
    if (nFeat.kind !== 'leaf') throw new Error('expected leaf');
    const movedId = nFeat.shape.rings[0]!.vertexIds[0]!; // 穴の縁の頂点（元の地物の穴リングと共有）.
    expect(nSnap.vertices.byId.has(movedId)).toBe(true);

    // 穴の縁の頂点を、同じ id のまま新しい体で移動する。
    const movedBody = createVertex(movedId, createCoordinate(4.2, 4.2));
    const movedFeature = withLeafShape(nFeat, nFeat.shape); // 形状（id 列）不変、body だけ移動.
    const snapshot: FeatureSnapshot = { feature: movedFeature, vertices: [movedBody] };
    const next = applyEditProposal(
      root,
      createEditProposal(nf.id, timePointYear(1500), snapshot),
      cal,
    );

    const mHist = next.histories.find((h) => h.featureId === nf.id)!;
    const mSnap = mHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;
    expect(mSnap.vertices.byId.get(movedId)!.coordinate.lon).toBeCloseTo(4.2);
    expect(mSnap.vertices.byId.get(movedId)!.coordinate.lat).toBeCloseTo(4.2);

    // 元の地物の穴も同じ頂点を参照するので、同じ座標へ動き、隙間も重なりもできない。
    const oHist = next.histories.find((h) => h.featureId === target.id)!;
    const oSnap = oHist.series.entries.find((e) => e.start.year === 1500)!.anchor.snapshot;
    expect(oSnap.vertices.byId.get(movedId)!.coordinate.lon).toBeCloseTo(4.2);
    expect(oSnap.vertices.byId.get(movedId)!.coordinate.lat).toBeCloseTo(4.2);

    const report = checkConsistency(next, cal);
    const divergence = report.inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    );
    expect(divergence).toBeUndefined();
  });
});
