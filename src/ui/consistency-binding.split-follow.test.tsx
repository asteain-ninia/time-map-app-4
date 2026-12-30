// B203（横断レビューの報告 2026-11-21 の指摘 8）を、画面の［分割］と同じ確定のまとめ処理で確かめる。分割でできた
// 新しい片が使い回した元の頂点を、隣がより新しい年に削られて落としただけなのに、片がその年から別の頂点へ付け
// 替わると、片が触っていない年に隣を削った三角形と重なり、その年の重なりのダイアログが出て確定できなかった。
// ドメインの検査は`apply-proposal.split-carry.test.ts` の「B203」。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { createLeafFeature, referencedVertexIds, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { executeSplit, largestPieceIndex } from '../domain/knife/split-geometry';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { FeatureHistory } from '../domain/persistence/index';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';
import { createLiveKnifeBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createGeoParams } from '../domain/geo/geo-params';
import { splitOnScreen } from '../test-support/screen-proposals';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));
const leaf = (id: string, ids: readonly string[]): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
  );
function history(id: string, anchors: readonly (readonly [number, LeafFeature, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, feature, vertices], i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot([feature], createVertexStore(vertices))),
          timePointYear(year),
          i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null,
        ),
      ),
      CAL,
    ),
  };
}

// A（左）と N（右）は 0 年から辺 q–v–p を共有する。N は 3000 年に、三角 P に削られて v を落とし、p と q の間に P の
// 頂点 y を参照する（重なりの板で N を削った記録と同じ形）。
const Q = v('q', 10, 0);
const P_ = v('p', 10, 10);
const V = v('v', 10, 5);
const Y = v('y', 13, 5);
const N_V = [Q, v('n1', 20, 0), v('n2', 20, 10), P_];
const root: DomainRoot = {
  histories: [
    history('A', [[0, leaf('A', ['a0', 'q', 'v', 'p', 'a3']), [v('a0', 0, 0), Q, V, P_, v('a3', 0, 10)]]]),
    history('N', [
      [0, leaf('N', ['q', 'n1', 'n2', 'p', 'v']), [...N_V, V]],
      [3000, leaf('N', ['q', 'n1', 'n2', 'p', 'y']), [...N_V, Y]],
    ]),
    history('P', [[3000, leaf('P', ['p', 'y', 'q']), [P_, Y, Q]]]),
  ],
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
};

describe('分けるの新しい片は、使い回した元の頂点が後の年に隣から落ちただけなら付け替わらない（B203。分けるの束ね）', () => {
  it('A を 2000 年に縦に分ける: 板を出さずに確定し、右の片は 3000 年も v を引く', () => {
    const year = timePointYear(2000);
    const a = resolveAt(root.histories[0]!.series, year, CAL);
    if (a.kind !== 'present') throw new Error('A が居ない');
    const target = a.entry.anchor.snapshot.features[0] as LeafFeature;
    const store = a.entry.anchor.snapshot.vertices;
    const result = executeSplit(target, store, createOpenKnifeLine([createCoordinate(6, -1), createCoordinate(6, 11)]));
    if (result === undefined) throw new Error('分けられない線');
    let n = 0;
    const proposal = splitOnScreen(root, year, {
      target,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(largestPieceIndex(result, KNIFE_TEST_GEO)),
      nonInherited: { attributes: createBasicAttributes('新しい片', 2000, 9999), color: COLOR },
      ids: {
        nextFeatureId: () => asFeatureId(`piece-${String((n += 1))}`),
        nextVertexId: () => asVertexId(`cut-v-${String((n += 1))}`),
        nextRingId: () => asRingId(`cut-r-${String((n += 1))}`),
      },
    });
    const outcome = createLiveKnifeBinding({ getRoot: () => root }).startProcess(toEditProposal(proposal, year));
    if (outcome.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${outcome.status}`);
    const piece = proposal.newFeatures[0]!.id;
    const pieceHistory = outcome.state.histories.find((h) => h.featureId === piece)!;
    expect(pieceHistory.series.entries.map((e) => e.start.year)).toEqual([2000]);
    const at3000 = resolveAt(pieceHistory.series, timePointYear(3000), CAL);
    if (at3000.kind !== 'present') throw new Error('片が居ない');
    expect(referencedVertexIds(at3000.entry.anchor.snapshot.features[0]!)).toContain(asVertexId('v'));
  });
});
