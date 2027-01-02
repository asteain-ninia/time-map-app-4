// 世界を一周する輪郭（技術方針 §6.27）の頂点を、画面と同じ組み方（ドラッグの受け口・写し・確定の束ね）で動かす・足す・消す。
//
//   npx vitest run src/ui/map/world-circling-edit.test.ts

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { RELEASE_OUTCOME } from '../../domain/editing';
import { computeHandles } from '../../domain/editing/handles';
import { withLeafShape, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/index';
import { projectsEqual } from '../../domain/persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide, type Ring } from '../../domain/ring';
import { EMPTY_SELECTION, edgeHit, vertexHit } from '../../domain/selection';
import { getVertex } from '../../domain/vertex';
import { createLiveEditBinding, createVertexDeleteBinding } from '../consistency-binding';
import { hist, issues, leafOf, preSave, project, reopen, VanishApp, verts, Y } from '../fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { editRejectionMessage } from '../ring-hierarchy-gate';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { runEditDelete } from '../vertex-delete';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';
import { buildActiveFeatureHandlePrimitives, DEFAULT_EDIT_PREVIEW_STYLE } from './active-feature-handles';
import { resolveDisplayFor } from './display-resolution-cache';
import { edgeAddMidpoint } from './edge-click';
import { createEditSessionPort } from './edit-session-adapter';
import { buildEditSnapshot, buildMovingRings } from './edit-session-snapshot';
import { NO_MODIFIERS } from './ports';
import { createNeighboursQuery } from './slide-snap-neighbours';

type Points = readonly (readonly [string, number, number])[];
type XY = readonly [number, number];
const COMMITTED = PROCESS_STATUS.Committed;
const NOT_CIRCLING = '世界を一周する輪郭が、世界を一周しなくなる';

const circling = (id: string, points: Points, side: PoleSide = 'north', inner: readonly Ring[] = []): LeafFeature =>
  withLeafShape(leafOf(id, points.map(([v]) => v)),
    createShape([createTerritoryRing(asRingId(`r-${id}`), points.map(([v]) => asVertexId(v)), undefined, side), ...inner]));
const plain = (id: string, points: Points): LeafFeature => leafOf(id, points.map(([v]) => v));
const one = (feature: LeafFeature, points: Points, year = 1000): FeatureHistory =>
  hist(String(feature.id), [{ year, features: [feature], vertices: verts(points) }]);

/** 画面の代わり。根を 1 つ持ち、引く・辺から足す・辺の印を押す・消すを、画面と同じ組み方で行う。 */
class Screen {
  readonly app: VanishApp;
  private n = 0;
  /** 離す直前に描いていた、変わる輪郭の線の点。押した面が先頭。 */
  outlines: XY[][] = [];
  /** 引く・足すで最後に確定した 1 回の操作。 */
  private last: Extract<ProcessResult<DomainProject>, { status: 'committed' }>['command'] | undefined;
  constructor(root: DomainProject) {
    this.app = new VanishApp(root);
  }

  get root(): DomainProject {
    return this.app.root as DomainProject;
  }

  leaf(id: string, year = 1000): LeafFeature {
    return featureByIdAt(this.root, Y(year), asFeatureId(id)) as LeafFeature;
  }

  /** 輪の頂点の座標（輪の並びの順）。 */
  points(id: string, year = 1000, ring = 0): XY[] {
    const store = verticesAt(this.root, Y(year));
    return this.leaf(id, year).shape.rings[ring]!.vertexIds.map((v) => {
      const { lon, lat } = getVertex(store, v)!.coordinate;
      return [lon, lat];
    });
  }

  private release(hit: Parameters<ReturnType<typeof createEditSessionPort>['begin']>[0], from: XY, to: XY | undefined, year: number): string {
    const at = Y(year);
    const ctx = { getRoot: () => this.root, getTime: () => at };
    let released = 'nothing';
    const binding = createLiveEditBinding({ getRoot: () => this.root }, UI_COMMAND_LABEL.Edit);
    const port = createEditSessionPort<DomainProject>({
      screenToWorld: (p) => createCoordinate(p.x, p.y),
      worldToScreen: (c: WorldCoordinate) => ({ x: c.lon, y: c.lat }),
      neighboursAt: createNeighboursQuery({ ...ctx, snapWorldMargin: () => 0.5 }),
      snapDistancePx: () => 0.5,
      ringIdForVertex: (h) => this.leaf(String(h.featureId), year).shape.rings.find((r) => r.vertexIds.includes(h.vertexId))?.id,
      nextVertexId: () => asVertexId(`new-${String((this.n += 1))}`),
      vertexSelection: () => EMPTY_SELECTION,
      anchorTime: () => at,
      startProcessFor: () => (proposal, onFinished) => onFinished(binding.startProcess(proposal)),
      buildSnapshot: (session) => buildEditSnapshot(ctx, session),
      movingRings: (session) => buildMovingRings(ctx, session),
      edgeClickPoint: (session) => edgeAddMidpoint(resolveDisplayFor(this.root, at, DEFAULT_DISPLAY_CONTROL), session),
      onPreview: (session) => {
        if (session === null || to === undefined) return;
        this.outlines = buildActiveFeatureHandlePrimitives(this.root, at, session.target.featureId, DEFAULT_DISPLAY_CONTROL, session)
          .flatMap((p) => (p.kind === 'line' && p.stroke === DEFAULT_EDIT_PREVIEW_STYLE.stroke ? [p.points] : []))
          .map((points) => points.map(({ lon, lat }): XY => [((lon + 540) % 360) - 180, lat]));
      },
      onReleased: (outcome) => {
        if (outcome.kind === RELEASE_OUTCOME.Refused) released = `refused: ${outcome.reason}`;
        if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
        released = outcome.result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(outcome.result) : outcome.result.status;
        if (outcome.result.status !== COMMITTED) return;
        this.app.root = outcome.result.state;
        this.last = outcome.result.command;
      },
    });
    const xy = ([x, y]: XY) => ({ x, y });
    port.begin(hit, xy(from), NO_MODIFIERS);
    if (to !== undefined) port.update(xy(to));
    port.release(xy(to ?? from), to !== undefined);
    return released;
  }

  /** 最後の操作を 1 回だけ元に戻し、1 回だけやり直す。戻した姿とやり直した姿が、前と後の記録と同じになること。 */
  expectOneStep(before: DomainProject): void {
    const after = this.root;
    const undone = this.last!.undo(after).state;
    expect(projectsEqual(undone, before)).toBe(true);
    expect(projectsEqual(this.last!.redo(undone).state, after)).toBe(true);
  }

  /** 輪の `index` 番目の頂点を `to` まで引く。`to` の経度は画面の連続の経度。 */
  move(id: string, index: number, to: XY, year = 1000, ring = 0): string {
    const vertex = this.leaf(id, year).shape.rings[ring]!.vertexIds[index]!;
    return this.release(vertexHit(asFeatureId(id), vertex), this.points(id, year, ring)[index]!, to, year);
  }

  /** 輪の `index` 番目の辺の印から `by` だけ引いて足す。`by` が無ければ印を押すだけ。 */
  addOnEdge(id: string, index: number, by?: XY, year = 1000): string {
    const mark = computeHandles(this.leaf(id, year), verticesAt(this.root, Y(year))).edges[index]!;
    const from: XY = [mark.midpoint.lon, mark.midpoint.lat];
    return this.release(
      edgeHit(asFeatureId(id), mark.startVertexId, mark.endVertexId, mark.ringId), from,
      by === undefined ? undefined : [from[0] + by[0], from[1] + by[1]], year,
    );
  }

  remove(id: string, indexes: readonly number[], year = 1000, ring = 0): string {
    const ids = this.leaf(id, year).shape.rings[ring]!.vertexIds;
    return this.app.deleteVertices(id, year, indexes.map((i) => String(ids[i]!))).status;
  }

  /** 保存前の確認や開き直しで問題が報告されず、輪が一周として記録されたままであること。 */
  expectSound(id: string, side: PoleSide = 'north', year = 1000): void {
    expect(this.leaf(id, year).shape.rings[0]!.circlingSide).toBe(side);
    expect(issues(this.root)).toEqual([]);
    expect(preSave(this.root)).toEqual([]);
    expect(preSave(reopen(this.root))).toEqual([]);
  }
}

const POINT: Points = [['p0', 30, 60]];
const PAIR: Points = [['p0', 0, 60], ['p1', 120, 70]];
const CAP: Points = [['a0', 0, 60], ['a1', 120, 60], ['a2', -120, 60]];

describe('一周の輪郭の頂点の移動', () => {
  it.each([[100, 50], [-160, 40], [215, 70]] as const)('1 点の円は、どこへ引いても円のまま動く（%d, %d）', (lon, lat) => {
    const s = new Screen(project([one(circling('P', POINT), POINT)]));
    expect(s.move('P', 0, [lon, lat])).toBe(COMMITTED);
    expect(s.points('P')).toEqual([[lon > 180 ? lon - 360 : lon, lat]]);
    s.expectSound('P');
  });

  it('2 点の輪は、片方をもう一方の反対の経線を越えて動かせる', () => {
    const s = new Screen(project([one(circling('P', PAIR), PAIR)]));
    expect(s.move('P', 1, [200, 65])).toBe(COMMITTED);
    expect(s.points('P')).toEqual([[0, 60], [-160, 65]]);
    s.expectSound('P');
  });

  it('2 点の輪は、緯度の違うちょうど半周の先へも動かせ、同じ経度へは動かせない', () => {
    const s = new Screen(project([one(circling('P', PAIR), PAIR)]));
    expect(s.move('P', 1, [0, 65])).toContain(NOT_CIRCLING);
    expect(s.move('P', 1, [180, 65])).toBe(COMMITTED);
    s.expectSound('P');
  });

  it('3 点の輪は、隣との経度の差が 180 度以上になる移動だけを断る', () => {
    for (const [i, to] of [[0, [59, 40]], [1, [175, 75]], [2, [-61, 80]], [2, [-175, 30]]] as const) {
      const s = new Screen(project([one(circling('A', CAP), CAP)]));
      expect(s.move('A', i, to)).toBe(COMMITTED);
      s.expectSound('A');
    }
    const s = new Screen(project([one(circling('A', CAP), CAP)]));
    expect(s.move('A', 0, [-60, 60])).toBe('refused: long-drag');
    expect(s.move('A', 1, [181, 60])).toBe('refused: long-drag');
  });

  it('極にいちばん近い点が変わっても、土地の側は変わらない', () => {
    for (const side of ['north', 'south'] as const) {
      const s = new Screen(project([one(circling('A', CAP, side), CAP)]));
      expect(s.move('A', 0, [0, 80])).toBe(COMMITTED);
      expect(s.move('A', 1, [120, 85])).toBe(COMMITTED);
      expect(s.move('A', 0, [0, -80])).toBe(COMMITTED);
      s.expectSound('A', side);
    }
  });
});

describe('一周の輪郭の辺への追加', () => {
  it('1 点の円の印を東西へずらして引くと、2 点の輪になる', () => {
    for (const by of [[10, 5], [-10, -5], [40, 0]] as const) {
      const s = new Screen(project([one(circling('P', POINT), POINT)]));
      expect(s.addOnEdge('P', 0, by)).toBe(COMMITTED);
      expect(s.points('P')).toHaveLength(2);
      s.expectSound('P');
    }
  });

  it('1 点の円の印を押すと、反対側に点が増える', () => {
    const s = new Screen(project([one(circling('P', POINT), POINT)]));
    expect(s.addOnEdge('P', 0)).toBe(COMMITTED);
    expect(s.points('P')).toEqual([[30, 60], [-150, 60]]);
    s.expectSound('P');
  });

  it('2 点の輪の長いほうの辺に足すと、3 点の輪になる', () => {
    for (const by of [undefined, [5, 4]] as const) {
      const s = new Screen(project([one(circling('P', PAIR), PAIR)]));
      expect(s.addOnEdge('P', 1, by)).toBe(COMMITTED);
      expect(s.points('P')).toHaveLength(3);
      s.expectSound('P');
    }
  });

  it('1 点の円の印を真上か真下へ引くと、ちょうど半周の先に点が増える', () => {
    for (const lat of [5, -5]) {
      const s = new Screen(project([one(circling('P', POINT), POINT)]));
      expect(s.addOnEdge('P', 0, [0, lat])).toBe(COMMITTED);
      expect(s.points('P')).toEqual([[30, 60], [-150, 60 + lat]]);
      s.expectSound('P');
    }
  });

  it('1 点の円の印を続けて押すと、残ったちょうど半周の辺の真ん中にも点が入る', () => {
    for (const edge of [0, 1]) {
      const s = new Screen(project([one(circling('P', POINT), POINT)]));
      expect(s.addOnEdge('P', 0)).toBe(COMMITTED);
      const before = s.root;
      expect(s.addOnEdge('P', edge)).toBe(COMMITTED);
      expect(s.points('P')).toEqual([[30, 60], [120, 60], [-150, 60], [-60, 60]]);
      s.expectOneStep(before);
      s.expectSound('P');
    }
  });

  it('2 点の輪の短いほうの辺に足すと、残った長い辺の真ん中にも点が入る', () => {
    const s = new Screen(project([one(circling('P', PAIR), PAIR)]));
    const before = s.root;
    expect(s.addOnEdge('P', 0, [0, 5])).toBe(COMMITTED);
    expect(s.points('P')).toEqual([[0, 60], [60, 70], [120, 70], [-120, 65]]);
    s.expectOneStep(before);
    s.expectSound('P');
  });

  it('足した点が辺の端の外まで引かれても、海岸線は引いたとおりにつながる', () => {
    // 0 → 120 度の辺の真ん中（60 度）から -50 度まで引くと、足した点から 120 度までが 170 度、残りの辺が 240 度。
    const near = new Screen(project([one(circling('P', PAIR), PAIR)]));
    expect(near.addOnEdge('P', 0, [-110, 5])).toBe(COMMITTED);
    expect(near.points('P')).toEqual([[0, 60], [-50, 70], [120, 70], [-120, 65]]);
    // -70 度まで引くと、足した点から 120 度までも 190 度になり、そこにも点が入る。
    const far = new Screen(project([one(circling('P', PAIR), PAIR)]));
    expect(far.addOnEdge('P', 0, [-130, 5])).toBe(COMMITTED);
    expect(far.points('P')).toEqual([[0, 60], [-70, 70], [25, 70], [120, 70], [-120, 65]]);
  });

  it('3 点の輪に足した点を遠くへ引いて半周以上の辺ができるときも、その真ん中に点が入る', () => {
    const s = new Screen(project([one(circling('A', CAP), CAP)]));
    expect(s.addOnEdge('A', 0, [-140, -20])).toBe(COMMITTED);
    expect(s.points('A')).toEqual([[0, 60], [-80, 40], [20, 50], [120, 60], [-120, 60]]);
    s.expectSound('A');
  });

  it('3 点以上の輪は、輪を閉じる辺にも、日付変更線をまたぐ辺にも足せる', () => {
    for (const index of [0, 1, 2]) {
      const s = new Screen(project([one(circling('A', CAP), CAP)]));
      expect(s.addOnEdge('A', index, [3, 6])).toBe(COMMITTED);
      expect(s.points('A')).toHaveLength(4);
      s.expectSound('A');
    }
  });
});

describe('一周の輪郭の頂点の削除', () => {
  it('1 点になるまで消せて、土地の側は変わらない', () => {
    const points: Points = [['p0', 0, 60], ['p1', 120, 70], ['p2', -120, 65]];
    const s = new Screen(project([one(circling('P', points), points)]));
    expect(s.remove('P', [2])).toBe('committed');
    s.expectSound('P');
    expect(s.remove('P', [0])).toBe('committed');
    expect(s.points('P')).toEqual([[120, 70]]);
    s.expectSound('P');
  });

  it('消した後に、緯度の違うちょうど半周離れた 2 点が残ってもよい', () => {
    const points: Points = [['p0', 0, 60], ['p1', 90, 70], ['p2', 180, 65], ['p3', -90, 60]];
    const s = new Screen(project([one(circling('P', points), points)]));
    expect(s.remove('P', [1, 3])).toBe('committed');
    expect(s.points('P')).toEqual([[0, 60], [180, 65]]);
    s.expectSound('P');
  });

  it('最後の 1 点を消すと、普通の輪郭で 3 点を割るときと同じに、面ごと消える', () => {
    const s = new Screen(project([one(circling('P', POINT), POINT)]));
    const plan = s.app.deleteVertices('P', 1000, ['p0']);
    expect(plan).toEqual({ status: 'committed', plan: 'delete-feature' });
    s.app.undo();
    expect(s.points('P')).toEqual([[30, 60]]);
  });

  it('穴のある面の外周の最後の 1 点を消すと、面ごと消える', () => {
    const hole: Points = [['h0', 0, 80], ['h1', 10, 80], ['h2', 10, 85], ['h3', 0, 85]];
    const ring = createHoleRing(asRingId('h'), hole.map(([v]) => asVertexId(v)), asRingId('r-P'));
    const s = new Screen(project([one(circling('P', POINT, 'north', [ring]), [...POINT, ...hole])]));
    expect(s.app.deleteVertices('P', 1000, ['p0'])).toEqual({ status: 'committed', plan: 'delete-feature' });
  });

  it.each([
    ['ちょうど半周', 90, 180],
    ['半周を超える長さ', 100, -160],
  ] as const)('%sの間が残る削除は、理由を言って断る', (_, second, third) => {
    const four: Points = [['a0', 0, 60], ['a1', second, 60], ['a2', third, 60], ['a3', -90, 60]];
    const s = new Screen(project([one(circling('A', four), four)]));
    let message = '';
    runEditDelete(
      { activeFeature: asFeatureId('A'), vertexOwner: asFeatureId('A'), vertexIds: new Set([asVertexId('a1')]) },
      {
        getRoot: () => s.root,
        getTime: () => Y(1000),
        startProcess: (proposal, done) => {
          done(createVertexDeleteBinding({ getRoot: () => s.root }).startProcess(proposal));
        },
        recordCommit: () => undefined,
        openConflict: () => undefined,
        clearVertexSelection: () => undefined,
        deleteFeatureAllAnchors: () => undefined,
        onRejected: (rejected) => { message = editRejectionMessage(rejected); },
      },
    );
    expect(message).toBe(
      'この頂点を削除すると経度の差が 180 度以上の辺ができるため、削除できません（「Aの名」の1000年の形）。頂点は削除されていません。',
    );
    expect(s.points('A')).toHaveLength(4);
  });
});

/** 一周の面 A の海岸線に南で接する普通の面 B。閉じる辺（a2→a0）か、日付変更線をまたぐ辺（a1→a2）を共有する。 */
const SHARED = {
  closing: { edge: 2, b: [['a2', -120, 60], ['b1', -120, 40], ['b2', 0, 40], ['a0', 0, 60]] },
  seam: { edge: 1, b: [['a1', 120, 60], ['b1', 120, 40], ['b2', -120, 40], ['a2', -120, 60]] },
} as const satisfies Record<string, { edge: number; b: Points }>;

describe.each(['closing', 'seam'] as const)('隣の普通の面と共有する境（%s の辺）', (which) => {
  const { edge, b } = SHARED[which];
  const root = () => project([one(circling('A', CAP), CAP), one(plain('B', b), b)]);
  const shared = (s: Screen, year = 1000): unknown[] => {
    const ids = new Set(s.leaf('A', year).shape.rings[0]!.vertexIds);
    return s.leaf('B', year).shape.rings[0]!.vertexIds.filter((v) => ids.has(v));
  };

  it('共有する頂点を引くと、両方が同じ頂点で動く', () => {
    const s = new Screen(root());
    expect(s.move('A', 2, [-125, 65])).toBe(COMMITTED);
    expect(shared(s)).toHaveLength(2);
    expect(s.points('B')).toContainEqual([-125, 65]);
    s.expectSound('A');
  });

  it.each([undefined, [2, 5]] as const)('共有する辺に足すと、両方の輪に同じ頂点が入る（%s）', (by) => {
    for (const from of ['A', 'B']) {
      const s = new Screen(root());
      expect(s.addOnEdge(from, from === 'A' ? edge : 3, by)).toBe(COMMITTED);
      expect(shared(s)).toHaveLength(3);
      s.expectSound('A');
    }
  });

  it('共有する辺の途中の一直線上の頂点を消すと、両方から消える', () => {
    for (const from of ['A', 'B']) {
      const s = new Screen(root());
      expect(s.addOnEdge('A', edge)).toBe(COMMITTED);
      const at = s.leaf(from).shape.rings[0]!.vertexIds.findIndex((v) => String(v).startsWith('new'));
      expect(s.remove(from, [at])).toBe('committed');
      expect(shared(s)).toHaveLength(2);
      expect(s.points('A')).toHaveLength(3);
      expect(s.points('B')).toHaveLength(4);
      s.expectSound('A');
    }
  });
});

describe('2 点の輪と隣の面', () => {
  const pair: Points = [['p0', 0, 60], ['p1', 120, 60]];
  const b: Points = [['p0', 0, 60], ['b1', 0, 40], ['b2', 120, 40], ['p1', 120, 60]];
  const idsOf = (s: Screen, id: string, year = 1000) => s.leaf(id, year).shape.rings[0]!.vertexIds;

  it('短いほうの辺を共有する普通の面のどちらから足しても、長い辺の真ん中の点は一周の面だけに入る', () => {
    for (const order of [pair, [...pair].reverse()]) {
      for (const [from, edge] of [['B', 3], ['A', 0]] as const) {
        const s = new Screen(project([one(circling('A', order), order), one(plain('B', b), b)]));
        const before = s.root;
        expect(s.addOnEdge(from, edge)).toBe(COMMITTED);
        expect(s.points('A')).toHaveLength(4);
        expect(s.points('A')).toContainEqual([-120, 60]);
        expect(s.points('B')).toEqual([...b.map(([, x, y]) => [x, y]), [60, 60]]);
        expect(idsOf(s, 'A').filter((v) => idsOf(s, 'B').includes(v))).toHaveLength(3);
        s.expectOneStep(before);
        s.expectSound('A');
      }
    }
  });

  it('長いほうの辺に足した点は、短いほうの辺を共有する普通の面には入らない', () => {
    const s = new Screen(project([one(circling('A', pair), pair), one(plain('B', b), b)]));
    expect(s.addOnEdge('A', 1, [0, 5])).toBe(COMMITTED);
    expect(s.points('A')).toEqual([[0, 60], [120, 60], [-120, 65]]);
    expect(s.points('B')).toHaveLength(4);
    s.expectSound('A');
  });

  it('普通の面と共有する辺に足した点を遠くへ引いても、両方に同じ点が入る', () => {
    const s = new Screen(project([one(circling('A', pair), pair), one(plain('B', b), b)]));
    expect(s.addOnEdge('A', 0, [-125, 5])).toBe(COMMITTED);
    expect(s.points('A')).toEqual([[0, 60], [-65, 65], [27.5, 62.5], [120, 60], [-120, 60]]);
    expect(s.points('B').slice(3)).toEqual([[120, 60], [27.5, 62.5], [-65, 65]]);
  });

  const HALF: Points = [['p0', 0, 60], ['p1', 180, 70]];
  it.each([['短い辺と長い辺', PAIR], ['ちょうど半周の 2 本', HALF]] as const)(
    '同じ 2 点を共有する北と南の面は、並びが逆でも同じ点が入る（%s）', (_, points) => {
      for (const south of [points, [...points].reverse()]) {
        for (const from of ['N', 'S']) for (const edge of [0, 1]) for (const by of [undefined, [3, 4]] as const) {
          const s = new Screen(project([
            hist('N', [
              { year: 1000, end: 1500, features: [circling('N', points)], vertices: verts(points) },
              { year: 1500, features: [circling('N', points)], vertices: verts(points) },
            ]),
            one(circling('S', south, 'south'), south),
          ]));
          const before = s.root;
          expect(s.addOnEdge(from, edge, by)).toBe(COMMITTED);
          for (const year of [1000, 1500]) {
            expect([...idsOf(s, 'N', year)].sort()).toEqual([...idsOf(s, 'S', year)].sort());
            expect(s.points('N', year).length).toBeGreaterThanOrEqual(3);
            s.expectSound('N', 'north', year);
            s.expectSound('S', 'south', year);
          }
          s.expectOneStep(before);
        }
      }
    },
  );
});

describe('全部の点を共有する 2 つの面の、片方からの削除', () => {
  /** 北と南の一周の面、または、穴のある普通の面とその穴を埋める普通の面。 */
  const pairOf = (points: Points, around: boolean): Screen => {
    const reversed = [...points].reverse();
    if (around) return new Screen(project([one(circling('A', points), points), one(circling('B', reversed, 'south'), reversed)]));
    const box: Points = [['o0', -10, -10], ['o1', 30, -10], ['o2', 30, 30], ['o3', -10, 30]];
    const outer = withLeafShape(leafOf('A', box.map(([v]) => v)), createShape([
      createTerritoryRing(asRingId('r-A'), box.map(([v]) => asVertexId(v))),
      createHoleRing(asRingId('h'), points.map(([v]) => asVertexId(v)), asRingId('r-A')),
    ]));
    return new Screen(project([one(outer, [...box, ...points]), one(plain('B', reversed), reversed)]));
  };
  const cites = (s: Screen, id: string) => s.leaf(id).shape.rings.some((r) => r.vertexIds.includes(asVertexId('v')));

  it.each([
    ['一周の 4 点', true, [['a', 0, 60], ['v', 90, 60], ['c', 170, 60], ['d', -90, 60]]],
    ['一周の 3 点', true, [['a', 0, 60], ['v', 120, 60], ['c', -120, 60]]],
    ['一周の 2 点', true, [['a', 0, 60], ['v', 120, 60]]],
    ['普通の面', false, [['a', 0, 0], ['v', 5, 0], ['c', 10, 0], ['d', 10, 10]]],
  ] as [string, boolean, Points][])('一直線上の途中の点は、両方から消える（%s）', (_, around, points) => {
    for (const from of ['A', 'B']) {
      const s = pairOf(points, around);
      expect(s.app.deleteVertices(from, 1000, ['v']).status).toBe('committed');
      expect([cites(s, 'A'), cites(s, 'B')]).toEqual([false, false]);
      expect(preSave(s.root)).toEqual([]);
      s.app.undo();
      expect([cites(s, 'A'), cites(s, 'B')]).toEqual([true, true]);
    }
  });

  it.each([
    ['一周の 4 点', true, [['a', 0, 60], ['v', 90, 70], ['c', 170, 65], ['d', -90, 55]]],
    ['一周の 3 点', true, [['a', 0, 60], ['v', 120, 70], ['c', -120, 65]]],
    ['普通の面', false, [['a', 0, 0], ['v', 5, -4], ['c', 10, 0], ['d', 10, 10]]],
  ] as [string, boolean, Points][])('角の点は選んだ面だけから消え、相手と重なる形になるときは確定しない（%s）', (_, around, points) => {
    const smaller = pairOf(points, around);
    expect(smaller.app.deleteVertices('B', 1000, ['v']).status).toBe('committed');
    expect([cites(smaller, 'A'), cites(smaller, 'B')]).toEqual([true, false]);
    expect(preSave(smaller.root)).toEqual([]);
    const larger = pairOf(points, around);
    expect(larger.app.deleteVertices('A', 1000, ['v']).status).not.toBe('committed');
    expect([cites(larger, 'A'), cites(larger, 'B')]).toEqual([true, true]);
  });
});

describe('より新しい年の歴史の錨への引き継ぎ', () => {
  const two = (later: Points = CAP) => project([hist('A', [
    { year: 1000, end: 1500, features: [circling('A', CAP)], vertices: verts(CAP) },
    { year: 1500, features: [circling('A', later)], vertices: verts(later) },
  ])]);

  it('移動・追加・削除が、普通の輪郭と同じに後の年へ効く', () => {
    const s = new Screen(two());
    expect(s.move('A', 0, [5, 75])).toBe(COMMITTED);
    expect(s.points('A', 1500)[0]).toEqual([5, 75]);
    for (const edge of [1, 3]) {
      expect(s.addOnEdge('A', edge, [2, 3])).toBe(COMMITTED);
      expect(s.points('A', 1500)).toEqual(s.points('A'));
    }
    expect(s.remove('A', [4])).toBe('committed');
    expect(s.points('A', 1500)).toEqual(s.points('A'));
    expect(s.points('A')).toHaveLength(4);
    s.expectSound('A');
    s.expectSound('A', 'north', 1500);
  });

  it('1 点の円に足した点と、2 点から消した点も後の年へ効く', () => {
    const s = new Screen(project([hist('P', [
      { year: 1000, end: 1500, features: [circling('P', POINT)], vertices: verts(POINT) },
      { year: 1500, features: [circling('P', POINT)], vertices: verts(POINT) },
    ])]));
    expect(s.addOnEdge('P', 0, [20, 5])).toBe(COMMITTED);
    expect(s.points('P', 1500)).toEqual(s.points('P'));
    expect(s.addOnEdge('P', 1, [0, 3])).toBe(COMMITTED);
    expect(s.points('P', 1500)).toEqual(s.points('P'));
    expect(s.remove('P', [2])).toBe('committed');
    expect(s.points('P', 1500)).toEqual(s.points('P'));
    s.expectSound('P', 'north', 1500);
  });
});

describe('辺へ足すドラッグの途中の輪郭', () => {
  const b: Points = [['p0', 0, 60], ['b1', 0, 40], ['b2', 120, 40], ['p1', 120, 70]];
  /** 輪郭の線の点と、確定した輪の点が、始点と向きを除いて同じこと。 */
  const expectSame = (line: readonly XY[], ring: readonly XY[]): void => {
    const key = (points: readonly XY[]) => [...new Set(points.map((p) => p.map((v) => v.toFixed(6)).join()))].sort();
    expect(key(line)).toEqual(key(ring));
    const at = line.findIndex((p) => p.join() === ring[0]!.join());
    const open = line.slice(0, -1);
    const turned = [...open.slice(at), ...open.slice(0, at)];
    expect([turned, [turned[0]!, ...turned.slice(1).reverse()]].map((l) => l.map((p) => p.map((v) => v.toFixed(6)).join())))
      .toContainEqual(ring.map((p) => p.map((v) => v.toFixed(6)).join()));
  };

  it.each([[0, [0, 5]], [0, [-130, 5]], [1, [0, 5]], [1, [70, -5]]] as const)(
    '離した後の形と同じ線を、隣の面にも描く（辺 %d を %s）', (edge, by) => {
      for (const south of [PAIR, [...PAIR].reverse()]) {
        const s = new Screen(project([one(circling('N', PAIR), PAIR), one(circling('S', south, 'south'), south)]));
        expect(s.addOnEdge('N', edge, by)).toBe(COMMITTED);
        expect(s.outlines).toHaveLength(2);
        expectSame(s.outlines.find((l) => l.length === s.points('N').length + 1)!, s.points('N'));
        for (const line of s.outlines) expect(line).toHaveLength(s.points('N').length + 1);
      }
      const s = new Screen(project([one(circling('N', PAIR), PAIR), one(plain('B', b), b)]));
      expect(s.addOnEdge('N', edge, by)).toBe(COMMITTED);
      // 長いほうの辺に足したときは、短いほうの辺を共有する普通の面は変わらないので描かない。
      expect(s.outlines).toHaveLength(edge === 0 ? 2 : 1);
      if (edge === 0) expectSame(s.outlines.find((l) => l.some((p) => p[1] === 40))!, s.points('B'));
    },
  );
});

describe('2 点の輪への追加の、より新しい年への引き継ぎ', () => {
  const later = (points: Points, after: Points) => new Screen(project([hist('P', [
    { year: 1000, end: 1500, features: [circling('P', points)], vertices: verts(points) },
    { year: 1500, features: [circling('P', after)], vertices: verts(after) },
  ])]));

  it('両端が同じ年には、自動で足した点も同じ番号で入る', () => {
    const s = later(PAIR, PAIR);
    const before = s.root;
    expect(s.addOnEdge('P', 0, [0, 5])).toBe(COMMITTED);
    expect(s.points('P', 1500)).toEqual(s.points('P'));
    expect(s.leaf('P', 1500).shape.rings[0]!.vertexIds).toEqual(s.leaf('P').shape.rings[0]!.vertexIds);
    s.expectOneStep(before);
    s.expectSound('P', 'north', 1500);
  });

  it('隣の面から足しても、一周の面の後の年に同じ点が入る', () => {
    const b: Points = [['p0', 0, 60], ['b1', 0, 40], ['b2', 120, 40], ['p1', 120, 70]];
    const s = new Screen(project([
      hist('P', [
        { year: 1000, end: 1500, features: [circling('P', PAIR)], vertices: verts(PAIR) },
        { year: 1500, features: [circling('P', PAIR)], vertices: verts(PAIR) },
      ]),
      one(plain('B', b), b),
    ]));
    expect(s.addOnEdge('B', 3)).toBe(COMMITTED);
    expect(s.points('P')).toHaveLength(4);
    expect(s.points('P', 1500)).toEqual(s.points('P'));
    s.expectSound('P', 'north', 1500);
  });

  it('端が動いた年にも、足した点がその辺の上に乗れば入り、乗らなければ入らない', () => {
    const flat: Points = [['p0', 0, 60], ['p1', 120, 60]];
    const slid: Points = [['p0', 0, 60], ['p1', 140, 60]];
    const lifted: Points = [['p0', 0, 60], ['p1', 120, 75]];
    for (const edge of [0, 1]) {
      const on = later(flat, slid);
      expect(on.addOnEdge('P', edge)).toBe(COMMITTED);
      expect(on.points('P', 1500)).toEqual(edge === 0
        ? [[0, 60], [60, 60], [140, 60], [-110, 60]]
        : [[0, 60], [140, 60], [-120, 60]]);
      on.expectSound('P', 'north', 1500);
      const off = later(flat, lifted);
      expect(off.addOnEdge('P', edge)).toBe(COMMITTED);
      expect(off.points('P', 1500)).toEqual([[0, 60], [120, 75]]);
      off.expectSound('P', 'north', 1500);
    }
  });
});

describe('近くの面との関係', () => {
  const LOW: Points = [['b0', 20, 30], ['b1', 60, 30], ['b2', 60, 50], ['b3', 20, 50]];
  const apart = () => new Screen(project([one(circling('A', CAP), CAP), one(plain('B', LOW), LOW)]));
  const ids = (s: Screen, id: string) => s.leaf(id).shape.rings[0]!.vertexIds;

  it('普通の面の頂点を一周の面の頂点へ引くと吸着し、共有頂点になる', () => {
    const s = apart();
    expect(s.move('B', 3, [0.2, 59.8])).toBe(COMMITTED);
    expect(ids(s, 'A').filter((v) => ids(s, 'B').includes(v))).toHaveLength(1);
    s.expectSound('A');
  });

  it('一周の面の頂点を普通の面の頂点へ引くと吸着し、共有頂点になる', () => {
    const s = apart();
    expect(s.move('A', 0, [20.2, 50.2])).toBe(COMMITTED);
    expect(ids(s, 'A').filter((v) => ids(s, 'B').includes(v))).toHaveLength(1);
    s.expectSound('A');
  });

  it('普通の面の頂点は、一周の面の海岸線で止まり、中へ入らない', () => {
    // 経度 0 と 360 は、一周の面を普通の輪にふさぐ経線の所。
    for (const west of [-10, 20, 100, 170]) {
      const box: Points = [['b0', west, 30], ['b1', west + 20, 30], ['b2', west + 20, 50], ['b3', west, 50]]
        .map(([v, lon, lat]) => [v as string, (lon as number) > 180 ? (lon as number) - 360 : (lon as number), lat as number] as const);
      const s = new Screen(project([one(circling('A', CAP), CAP), one(plain('B', box), box)]));
      expect(s.move('B', 3, [west + 10, 75])).toBe(COMMITTED);
      expect(s.points('B')[3]![1]).toBe(60);
      s.expectSound('A');
    }
  });

  it('一周の外周の中の穴の頂点は、どの経度でも動かせて、外へ出す移動は確定しない', () => {
    for (const lon of [20, -170, 170]) {
      const at = (d: number) => ((lon + d + 540) % 360) - 180;
      const hole: Points = [['h0', at(0), 70], ['h1', at(20), 70], ['h2', at(20), 80], ['h3', at(0), 80]];
      const ring = createHoleRing(asRingId('h'), hole.map(([v]) => asVertexId(v)), asRingId('r-A'));
      const root = project([one(circling('A', CAP, 'north', [ring]), [...CAP, ...hole])]);
      const s = new Screen(root);
      expect(s.move('A', 2, [at(20) + 5, 85], 1000, 1)).toBe(COMMITTED);
      expect(s.points('A', 1000, 1)[2]).toEqual([at(25), 85]);
      s.expectSound('A');
      const out = new Screen(root);
      expect(out.move('A', 0, [at(0), 40], 1000, 1)).not.toBe(COMMITTED);
    }
  });
});
