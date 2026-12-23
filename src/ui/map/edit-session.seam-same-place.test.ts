// B460: 経度 180 で記録された頂点を引いて元の場所で離すと、保存する体は -180 に畳まれるが、同じ場所なので動いて
// いない。番号・書き置き・ほかの地物の歴史の錨が、継ぎ目から離れた同じ形で離したときと同じになること。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency';
import { createCoordinate } from '../../domain/coordinate';
import { RELEASE_OUTCOME } from '../../domain/editing';
import { createLeafFeature, referencedVertexIds } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { checkConsistency } from '../../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, singleAnchorHistory } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { EMPTY_SELECTION, vertexHit } from '../../domain/selection';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../../domain/vertex';
import { createLiveShapeEditBinding } from '../consistency-binding';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { createEditSessionPort } from './edit-session-adapter';
import { buildEditSnapshot } from './edit-session-snapshot';
import { NO_MODIFIERS } from './ports';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);

/** 経度 `border` で頂点 a・b を共有する 2 面 W・E（どちらも 0 年の錨だけ）。東の端は `east`。 */
function loaded(border: number, east: number): DomainProject {
  const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));
  const a = v('a', border, 0);
  const b = v('b', border, 10);
  const one = (id: string, vs: readonly Vertex[]) =>
    singleAnchorHistory(
      id,
      [createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 3000), COLOR,
        createShape([createTerritoryRing(asRingId(`${id}-r`), vs.map((x) => x.id))]))],
      createVertexStore(vs),
      0,
    );
  return {
    histories: [
      one('W', [v('w0', border - 10, 0), a, b, v('w1', border - 10, 10)]),
      one('E', [a, v('e0', east, 0), v('e1', east, 10), b]),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

/** `year` 年に W の頂点 b を、同じ端の少し外れた所で押して (`toLon`, `toLat`) で離す（App と同じ配線。画素 = 度）。 */
function dragB(initial: DomainProject, toLon: number, toLat: number, year = 1000): DomainProject {
  const time = timePointYear(year);
  let root = initial;
  let minted = 0;
  const binding = createLiveShapeEditBinding({ getRoot: () => root }, UI_COMMAND_LABEL.FeatureMove);
  const ctx = { getRoot: () => root, getTime: () => time };
  const port = createEditSessionPort<DomainProject>({
    screenToWorld: (p) => createCoordinate(p.x, p.y),
    ringIdForVertex: () => asRingId('W-r'),
    vertexSelection: () => EMPTY_SELECTION,
    nextVertexId: () => asVertexId(`new-${String(year)}-${String((minted += 1))}`),
    anchorTime: () => time,
    currentState: () => root,
    ports: binding.ports,
    buildSnapshot: (session) => buildEditSnapshot(ctx, session),
    onReleased: (outcome) => {
      if (outcome.kind !== RELEASE_OUTCOME.Processed || outcome.result.status !== PROCESS_STATUS.Committed) {
        throw new Error('確定しない');
      }
      root = outcome.result.state;
    },
    onPreview: () => undefined,
  });
  port.begin(vertexHit(asFeatureId('W'), asVertexId('b')), { x: toLon - 0.1, y: 10 }, NO_MODIFIERS);
  port.update({ x: toLon, y: toLat });
  port.release({ x: toLon, y: toLat }, true);
  return root;
}

/** 書き置きと、履歴ごとの錨の始まり・引いている番号・b の経度。 */
function summary(root: DomainProject): unknown {
  return {
    marks: root.snapMarks ?? [],
    anchors: root.histories.map((h) =>
      h.series.entries.map((e) => ({
        start: e.start,
        ids: e.anchor.snapshot.features.flatMap(referencedVertexIds),
        heldB: getVertex(e.anchor.snapshot.vertices, asVertexId('b'))?.coordinate.lon,
      })),
    ),
  };
}

describe('B460: 頂点を元の場所で離したら、経度の表記が変わっても動いていない', () => {
  it.each([180, -180])('経度 180 の頂点を、地図の %i 度の端で押して離す: 番号も書き置きも体も変わらない', (toLon) => {
    const root = dragB(loaded(180, -170), toLon, 10);
    expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
    expect(root.snapMarks ?? []).toEqual([]);
    // 継ぎ目から離れた同じ形で同じ手をしたときと、体の経度のほかは同じ記録になる。
    const away = dragB(loaded(100, 110), 100, 10);
    const relabel = (x: unknown): unknown => JSON.parse(JSON.stringify(x).replaceAll('"heldB":100', '"heldB":180'));
    expect(summary(root)).toEqual(relabel(summary(away)));
  });

  it('元の場所で離した年の記録は、その後の前の年の移動に付いて来る（継ぎ目から離れた形と同じ）', () => {
    const lonsAt1500 = (border: number, east: number): unknown => {
      const root = dragB(dragB(loaded(border, east), border, 10, 1500), border - 2, 10);
      expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
      return ['W', 'E'].map((id) => {
        const feature = featureByIdAt(root, timePointYear(1500), asFeatureId(id));
        return feature === undefined
          ? undefined
          : referencedVertexIds(feature).map((v) => {
              const lon = getVertex(verticesAt(root, timePointYear(1500)), v)?.coordinate.lon ?? NaN;
              return ((lon - border + 540) % 360) - 180;
            });
      });
    };
    expect(lonsAt1500(180, -170)).toEqual([[-10, 0, -2, -10], [0, 10, 10, -2]]);
    expect(lonsAt1500(180, -170)).toEqual(lonsAt1500(100, 110));
  });

  it('経度 180 の頂点を本当に動かせば、新しい番号になり、-180 側へ畳んで記録する', () => {
    const root = dragB(loaded(180, -170), 180, 9);
    expect((root.snapMarks ?? []).map((m) => [m.from, m.to])).toEqual([[asVertexId('b'), asVertexId('new-1000-1')]]);
    const held = root.histories.map((h) => getVertex(h.series.entries.at(-1)!.anchor.snapshot.vertices, asVertexId('new-1000-1'))?.coordinate);
    expect(held).toEqual([{ lon: -180, lat: 9 }, { lon: -180, lat: 9 }]);
  });
});
