// 録画と同じ生成資料・操作座標で、Electron を必要としない保存後検査を通す。
// npm run manual:sample -- 03-dakota 09-brazil を済ませてから実行する。
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../../src/domain/attributes';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../../src/domain/consistency/index';
import type { WorldCoordinate } from '../../src/domain/coordinate';
import { drillRegion, toEditProposal as toDrillEditProposal } from '../../src/domain/drill/index';
import { buildSnapshot } from '../../src/domain/editing/edit-flow';
import type { LeafFeature } from '../../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../src/domain/ids';
import { createOpenKnifeLine } from '../../src/domain/knife/knife-line';
import { PIECE_DIRECTION, summarizePieces, type PieceDirection } from '../../src/domain/knife/piece-summary';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../../src/domain/knife/proposal';
import { prepareSplit } from '../../src/domain/knife/split-geometry';
import { manifestToProject, serialize, type DomainProject } from '../../src/domain/persistence/index';
import { getCalendar } from '../../src/domain/time/calendar';
import { timePointYear } from '../../src/domain/time/time-point';
import { createVertexReuseCheck } from '../../src/domain/vertex-reuse';
import { createVertex } from '../../src/domain/vertex';
import { loadTmapBytes } from '../../src/shell/io/load';
import { buildTmap } from '../../src/shell/io/tmap';
import { createLiveDrillBinding, createLiveKnifeBinding, createLiveShapeEditBinding } from '../../src/ui/consistency-binding';
import { featuresAt, verticesAt } from '../../src/ui/live-lookup';
import { UI_COMMAND_LABEL } from '../../src/ui/shell/command-result';
import { historicalShapeProblems } from './historical-shape';
import { type LonLat, thinPath, thinRing } from './thin';
import { verifySampleBytes } from './verify';

const path = (sample: string) => `manual/out/${sample}.gimoza`;
function load(sample: string) {
  const file = loadTmapBytes(path(sample), readFileSync(path(sample)));
  if (!file.ok) throw new Error(file.reason);
  return { root: manifestToProject(file.manifest), image: file.baseMapImage };
}
const world = (p: LonLat): WorldCoordinate => ({ lon: p[0], lat: p[1] });
const year = timePointYear;
class Session {
  private n = 0;
  readonly ids = {
    nextFeatureId: () => asFeatureId(`test-feature-${++this.n}`),
    nextVertexId: () => asVertexId(`test-vertex-${++this.n}`),
    nextRingId: () => asRingId(`test-ring-${++this.n}`),
  };
  readonly access = { getRoot: () => this.root, ...this.ids };
  constructor(public root: DomainProject) {}
  private commit(result: ProcessResult<DomainProject>) {
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`操作が確定しない: ${JSON.stringify(result).slice(0, 500)}`);
    this.root = result.state;
  }
  private leaf(id: string, at: number): LeafFeature {
    const f = featuresAt(this.root, year(at)).find(f => f.id === id);
    if (f?.kind !== 'leaf') throw new Error(`${id} が面ではない`);
    return f;
  }
  split(id: string, at: number, line: readonly WorldCoordinate[], direction: PieceDirection) {
    const t = year(at), target = this.leaf(id, at), store = verticesAt(this.root, t);
    const result = prepareSplit(target, store, createOpenKnifeLine([...line])).result;
    if (result === undefined) throw new Error('分けられない線');
    const pieces = summarizePieces(result.pieces.map(p => p.area));
    const index = pieces.findIndex(p => p.direction === direction);
    if (pieces.length !== 2 || index < 0) throw new Error('継承先が見つからない');
    const proposal = assembleSplitProposal({
      target, store: store.byId, result, choice: createInheritanceChoiceAt(index),
      nonInherited: { attributes: createBasicAttributes('片', 0, 9999), color: target.color },
      ids: this.ids, reusable: createVertexReuseCheck(this.root.histories, t, getCalendar(this.root.settings.calendarId)),
    });
    this.commit(createLiveKnifeBinding(this.access).startProcess(toEditProposal(proposal, t)));
  }
  drill(id: string, at: number, region: readonly WorldCoordinate[]) {
    const t = year(at), target = this.leaf(id, at);
    const result = drillRegion({
      target, store: verticesAt(this.root, t), region, editBaseTime: t,
      newProperties: { attributes: createBasicAttributes('穴', 0, 9999), color: target.color },
      ids: this.ids, reusable: createVertexReuseCheck(this.root.histories, t, getCalendar(this.root.settings.calendarId)),
    });
    if (result.status !== 'drilled') throw new Error(result.message);
    this.commit(createLiveDrillBinding(this.access).startProcess(toDrillEditProposal(result.proposal, result.anchorTime)));
  }
  movePoint(id: string, at: number, position: WorldCoordinate) {
    const t = year(at), f = featuresAt(this.root, t).find(f => f.id === id);
    if (f?.kind !== 'point') throw new Error('点ではない');
    const proposal = createEditProposal(f.id, t, buildSnapshot({ feature: f, vertices: [createVertex(f.vertexId, position)] }));
    this.commit(createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.FeatureMove).startProcess(proposal));
  }
}

// 古い年の状態を丸ごと比べる。境に頂点が増えた見本では、この比較で実際に食い違うことも確かめる。
function oldDigest(project: DomainProject, at: number): string {
  const t = year(at);
  const features = [...featuresAt(project, t)].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const vertices = [...verticesAt(project, t).byId.values()]
    .map(v => [String(v.id), v.coordinate.lon, v.coordinate.lat] as const).sort((a, b) => a[0].localeCompare(b[0]));
  return JSON.stringify({ features, vertices }, (_key, value: unknown) => {
    if (value instanceof Map) return [...value.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    if (value instanceof Set) return [...value.values()].map(String).sort();
    return value;
  });
}
/** `addedVertices` は、切り口の端として `at` の年の境に増える共有頂点の数。 */
function checkSaved(before: ReturnType<typeof load>, after: DomainProject, at: number, addedVertices: number) {
  const bytes = buildTmap({ manifest: serialize(after), baseMapImage: before.image });
  expect(verifySampleBytes(bytes, after)).toMatchObject({ ok: true, roundTripEqual: true, topology: [], inconsistencies: [], recordsOutsideOwnSeries: 0, autoRealigned: 0 });
  const saved = loadTmapBytes('after.gimoza', bytes);
  if (!saved.ok) throw new Error(saved.reason);
  const root = manifestToProject(saved.manifest);
  expect(oldDigest(root, at) === oldDigest(before.root, at)).toBe(addedVertices === 0);
  expect(verticesAt(root, year(at)).byId.size - verticesAt(before.root, year(at)).byId.size).toBe(addedVertices);
  expect(historicalShapeProblems(before.root, root, at)).toEqual([]);
}

describe('B434 生成した見本の保存後検査', () => {
  it.skipIf(!existsSync(path('03-dakota')))('03 ダコタ: 1889 年分割。三つ角の頂点を通る線なので、頂点が増えず 1888 年は変わらない', () => {
    const before = load('03-dakota'), session = new Session(before.root);
    session.split('dakota', 1889, [{ lon: -105.044891, lat: 45.942057 }, { lon: -95.556342, lat: 45.941716 }], PIECE_DIRECTION.South);
    checkSaved(before, session.root, 1888, 0);
  });
  it.skipIf(!existsSync(path('09-brazil')))('09 ブラジル: 首都移動・穴あけ・2回の分割、1950年の共有境', () => {
    const before = load('09-brazil'), session = new Session(before.root);
    const clicks = JSON.parse(readFileSync('manual/samples/09-brazil/clicks.json', 'utf8')) as {
      federalDistrict: { points: LonLat[] };
      cuts: { points: LonLat[]; outsideStart: LonLat; outsideEnd: LonLat }[];
    };
    session.movePoint('capital', 1960, { lon: -47.917998, lat: -15.781394 });
    session.drill('goias', 1960, thinRing(clicks.federalDistrict.points, { maxPoints: 30, minSpacingM: 1500 }).points.map(world));
    expect(oldDigest(session.root, 1950)).toBe(oldDigest(before.root, 1950));
    const cuts = clicks.cuts.map(c => [c.outsideStart, ...thinPath(c.points, { maxPoints: 28, minSpacingM: 6000 }).points.slice(1, -1), c.outsideEnd].map(world));
    session.split('mato-grosso', 1977, cuts[0]!, PIECE_DIRECTION.North);
    session.split('goias', 1988, cuts[1]!, PIECE_DIRECTION.South);
    checkSaved(before, session.root, 1950, 2);
  });
});
