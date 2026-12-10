// B191 の形の材料: 上位領域 P の記録が途切れて再び現れる（[1100, 1500) と [1600, 終わりなし]）中に、
// 下位領域 C が 1100 年から終わりなしで居て、**所属を外していない 1 本の錨**で P を指す。
// P と C は同じ 1100 年に始まる（P が C より先に始まると、その間の P は下位領域の一覧に居ない C を挙げる
// 集約地物になり、上位領域の不在とは別の食い違いを持つ）。
//
// 所有者の答え（`docs/ui-redesign/README.md` の A の表、2026-12-10 の B191）は「上位領域が存在しない年は、
// 読む側で最上位と読む。錨は増やさない」。この材料は、その答えのとおりに書いた記録である。
// 1550 年の C は最上位、1650 年の C は P の下位領域と読むのが正しい。
//
// 今の読み込みの検査（`checkConsistency`）がこの形で言うのは、1500 年の C の `tree-topology:dangling-parent`
// だけ（`persistence/consistency.b191.test.ts`。検査を緩めるのは段階 B191-2）。読む側の関数と画面の部品に、
// この材料を直接渡して確かめる。
//
// 地物:
//   - P: 集約地物（形を持たない）。下位領域の一覧は [C]。
//   - C: P の下位領域の面。(10,10)-(20,20)。
//   - D: 最上位の面。(20,10)-(30,20)。C と右の辺の 2 頂点（c1・c2）を共有する（自動配色の隣り合い）。

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { createGeoParams } from '../geo/geo-params';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

export const B191_PARENT: FeatureId = asFeatureId('P');
export const B191_CHILD: FeatureId = asFeatureId('C');
export const B191_NEIGHBOUR: FeatureId = asFeatureId('D');

/** 上位領域 P の名前（画面が名前の無い地物と見分けるよう、id と違う名前にする）。 */
export const B191_PARENT_NAME = '上位の国';

/** P が存在しない年（[1500, 1600) の中）。 */
export const B191_ABSENT_YEAR = 1550;
/** P が再び現れた後の年。 */
export const B191_RETURNED_YEAR = 1650;

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

const vertex = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), { lon, lat });

const C_VERTICES: readonly Vertex[] = [vertex('c0', 10, 10), vertex('c1', 20, 10), vertex('c2', 20, 20), vertex('c3', 10, 20)];
const D_VERTICES: readonly Vertex[] = [vertex('c1', 20, 10), vertex('d1', 30, 10), vertex('d2', 30, 20), vertex('c2', 20, 20)];

function leafOf(id: string, vertices: readonly Vertex[], parentId?: FeatureId): Feature {
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id} の面`, 1000, 1000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parentId === undefined ? {} : { parentId },
  );
}

function historyOf(
  owner: FeatureId,
  feature: Feature,
  vertices: readonly Vertex[],
  spans: readonly (readonly [number, number | null])[],
): FeatureHistory {
  return {
    featureId: owner,
    series: {
      entries: spans.map(([start, end]) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(start)}`), {
            features: [feature],
            vertices: createVertexStore(vertices),
          }),
          timePointYear(start),
          end === null ? null : timePointYear(end),
        ),
      ),
    },
  };
}

/** B191 の形（所属を外していない 1 本の錨）の根。 */
export function b191Root(): DomainProject {
  const p = createAggregateFeature(B191_PARENT, createBasicAttributes(B191_PARENT_NAME, 1000, 1000), COLOR, [B191_CHILD]);
  const c = leafOf('C', C_VERTICES, B191_PARENT);
  const d = leafOf('D', D_VERTICES);
  return {
    histories: [
      historyOf(B191_PARENT, p, [], [
        [1100, 1500],
        [1600, null],
      ]),
      historyOf(B191_CHILD, c, C_VERTICES, [[1100, null]]),
      historyOf(B191_NEIGHBOUR, d, D_VERTICES, [[1000, null]]),
    ],
    settings: {
      calendarId: 'gregorian',
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}
