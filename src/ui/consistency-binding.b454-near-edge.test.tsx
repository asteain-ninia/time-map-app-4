// B454: 角の共有の試し引き算を、角を入れる辺の近くにある面だけに絞る修正の回帰検査。外接矩形の
// 比較を壊すと（辺の始点だけにする／経度を 1 周ずらした比較を外す）、どちらも「編集制約に
// 違反しているため、確定できません」で拒否されるケースを固定する。材料は審査側の乱数比較で出た
// 最小形。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { createLeafFeature, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';

import { createLiveEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { applyToEnd } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
type Pt = readonly [number, number];

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 同じ座標の角は同じ頂点 id（共有頂点）にするための置き場。材料ごとに作り直す。 */
function makeFaces() {
  const byCoord = new Map<string, Vertex>();
  const vertexAt = ([lon, lat]: Pt): Vertex => {
    const key = `${String(lon)},${String(lat)}`;
    let vertex = byCoord.get(key);
    if (vertex === undefined) {
      vertex = createVertex(asVertexId(`v${String(byCoord.size)}`), { lon, lat });
      byCoord.set(key, vertex);
    }
    return vertex;
  };
  const face = (id: string, rings: readonly (readonly Pt[])[]): Face => ({
    feature: createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(id, 1000, 9999),
      COLOR,
      createShape(
        rings.map((ring, i) =>
          createTerritoryRing(asRingId(`r-${id}-${String(i)}`), ring.map((p) => vertexAt(p).id)),
        ),
      ),
    ),
    vertices: rings.flatMap((ring) => ring.map(vertexAt)),
  });
  return { face, vertexAt };
}

function history(id: string, f: Face): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${id}`), {
            features: [f.feature],
            vertices: createVertexStore(f.vertices),
          }),
          timePointYear(1000),
        ),
      ],
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainRoot {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 編集を確定の束ねへ通し、競合は choose が返す側を残して解決する。 */
function runEdit(
  root: DomainRoot,
  id: string,
  edited: Face,
  choose: (a: string, b: string) => string,
  label: typeof UI_COMMAND_LABEL.Edit | typeof UI_COMMAND_LABEL.VertexMove = UI_COMMAND_LABEL.Edit,
) {
  const proposal = createEditProposal(asFeatureId(id), timePointYear(1000), {
    feature: edited.feature,
    vertices: edited.vertices,
  });
  let n = 0;
  const binding = createLiveEditBinding(
    {
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    },
    label,
  );
  let result = binding.startProcess(proposal);
  const apply = applyToEnd(binding, proposal);
  for (let round = 0; round < 8 && result.status === PROCESS_STATUS.ConflictsPending; round += 1) {
    result = apply(
      result.conflicts.map((c) => {
        const a = String(c.a.featureId);
        const b = String(c.b.featureId);
        const priority = choose(a, b);
        return {
          conflictId: c.id,
          priorityFeatureId: asFeatureId(priority),
          adjustFeatureId: asFeatureId(priority === a ? b : a),
        };
      }),
    );
  }
  return result;
}

describe('B454: 試し引き算を辺の近くの面だけに絞っても確定する', () => {
  it('飛び地を足し、重なった組はどちらも b 側を残すと確定する', () => {
    // 外接矩形を辺の始まりの点だけにすると、試すべき第三の面が外れて断られる。
    const { face } = makeFaces();
    const t00: Pt[] = [[-30.5184, -0.0765], [-40.7819, 0.3934], [-39.8925, -4.5881]];
    const t01: Pt[] = [[-35.65015, 0.15845], [-30.5184, -0.0765], [-40.4017, 5.45715]];
    const t11: Pt[] = [[-24.75335, 9.6694], [-29.1287, 9.1828], [-29.82355, 4.55315]];
    const exclave: Pt[] = [[-38.3537855, -10.7913413], [-26.2447836, -6.3267417], [-36.2118503, 1.8719264]];
    const root = project([
      history('T00', face('T00', [t00])),
      history('T01', face('T01', [t01])),
      history('T11', face('T11', [t11])),
    ]);
    const result = runEdit(root, 'T11', face('T11', [t11, exclave]), (_a, b) => b);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
  });

  it('経度180度の近くで共有辺に頂点を足して動かし、全部 a 側を残すと確定する', () => {
    // 経度を1周ずらした外接矩形の比べを外すと、試すべき第三の面が外れて断られる。
    const { face, vertexAt } = makeFaces();
    const g: Pt = [169.2430276, 0.9686454];
    const m: Pt = [169.7462416, 5.1923302];
    const h: Pt = [179.0770536, 0.0401454];
    const west: Pt = [159.5753587, 4.8275081];
    const root = project([
      history('T11', face('T11', [[g, m, west]])),
      history('T20', face('T20', [[h, g, [169.4687605, -4.571608]]])),
      history('T21', face('T21', [[g, h, m]])),
    ]);
    // 辺 m-g は T11 と T21 の共有境。頂点の追加は両側のリングに入る。
    const mid: Pt = [(m[0] + g[0]) / 2, (m[1] + g[1]) / 2];
    const step1 = runEdit(root, 'T21', face('T21', [[g, h, m, mid]]), (_a, b) => b);
    expect(step1.status).toBe(PROCESS_STATUS.Committed);
    if (step1.status !== PROCESS_STATUS.Committed) return;
    const step2 = runEdit(step1.state, 'T11', face('T11', [[g, mid, m, west]]), (_a, b) => b);
    expect(step2.status).toBe(PROCESS_STATUS.Committed);
    if (step2.status !== PROCESS_STATUS.Committed) return;
    // 中点から (+12.357536, -5.7247792) へ動かす。経度は180度を越えるので
    // -178.1478294 と書く。残す側の組み合わせは全部 a 側で確定する。
    const moved: Pt = [mid[0] + 12.357536 - 360, mid[1] - 5.7247792];
    const result = runEdit(
      step2.state,
      'T21',
      {
        feature: face('T21', [[g, h, m, mid]]).feature,
        vertices: [createVertex(vertexAt(mid).id, { lon: moved[0], lat: moved[1] })],
      },
      (a) => a,
      UI_COMMAND_LABEL.VertexMove,
    );
    expect(result.status).toBe(PROCESS_STATUS.Committed);
  });
});
