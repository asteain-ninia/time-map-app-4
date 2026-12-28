// B490 第65: 表示設定だけが変わったとき、同じ地物配列から森を作り直さない。形・失敗・描く順は
// キャッシュを使わない計算結果を比較対象にする。
import { quantizeCoordinate } from '../../domain/geometry/quantize';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency';
import { history, leafTile } from '../../domain/deletion/fixtures';
import { createAggregateFeature, createLeafFeature, referencedVertexIds, type Feature } from '../../domain/feature';
import * as forestModule from '../../domain/hierarchy/forest';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize, type DomainProject } from '../../domain/persistence';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { getCalendar } from '../../domain/time/calendar';
import { checkConsistency } from '../../domain/persistence/consistency';
import { createVertex, getVertex, type Vertex } from '../../domain/vertex';
import * as vertexModule from '../../domain/vertex';
import { resolveDisplayControl, type DisplayControlInput } from '../../render/display-pipeline';
import { createLiveShapeEditBinding } from '../consistency-binding';
import { featuresAt, verticesAt, clearLiveLookupCache } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { buildCommittedFeatures, clearCommittedFeaturesCache } from './committed-features';
import { clearDisplayResolutionCache, resolveDisplayFor } from './display-resolution-cache';
import { drawnAreaAt } from './live-hit-test';

const TIME = timePointYear(1200);
const color = createColorInfo(true, '#102030', '#405060', '#708090');
const fid = asFeatureId;
const control = (globalDepth = 0): DisplayControlInput => ({
  globalDepth, focus: { originId: null, depth: 0, emphasize: false },
});
type Piece = { feature: Feature; vertices: readonly Vertex[] };

function project(pieces: readonly Piece[]): DomainProject {
  return {
    histories: pieces.map(({ feature, vertices }) =>
      history(String(feature.id), [{ year: 1000, features: [feature], vertices }])),
    settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function leaf(id: string, vertices: readonly Vertex[], parent?: string): Piece {
  return {
    feature: createLeafFeature(fid(id), createBasicAttributes(id, 1000, 3000), color,
      createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
      parent === undefined ? {} : { parentId: fid(parent) }),
    vertices,
  };
}

/** 第62相当: 9×7、隣同士が曲がった辺の番号を共有。各面275点。
 * P(63子)+M+離れた710面(各64点) = 775地物、63,040輪参照。 */
function largeMaterial() {
  const bodyByKey = new Map<string, Vertex>();
  const v = (key: string, x: number, y: number): Vertex => {
    let found = bodyByKey.get(key);
    if (found === undefined) {
      found = createVertex(asVertexId(key), quantizeCoordinate({ lon: x, lat: y }));
      bodyByKey.set(key, found);
    }
    return found;
  };
  const corner = (x: number, y: number) => v(`c:${x}:${y}`, x * 2, y * 2);
  const horizontal = (x: number, y: number): readonly Vertex[] => {
    const n = y % 2 === 0 ? 69 : 70;
    return [corner(x, y), ...Array.from({ length: n - 1 }, (_, i) => {
      const t = (i + 1) / n;
      return v(`h:${x}:${y}:${i}`, 2 * (x + t), 2 * y + 0.003 * Math.sin(Math.PI * t));
    }), corner(x + 1, y)];
  };
  const vertical = (x: number, y: number): readonly Vertex[] => [
    corner(x, y), ...Array.from({ length: 67 }, (_, i) => {
      const t = (i + 1) / 68;
      return v(`v:${x}:${y}:${i}`, 2 * x + 0.003 * Math.sin(Math.PI * t), 2 * (y + t));
    }), corner(x, y + 1),
  ];
  const tile = (x: number, y: number, id: string, parent?: string): Piece => leaf(id, [
    ...horizontal(x, y).slice(0, -1),
    ...vertical(x + 1, y).slice(0, -1),
    ...[...horizontal(x, y + 1)].reverse().slice(0, -1),
    ...[...vertical(x, y)].reverse().slice(0, -1),
  ], parent);
  const children = Array.from({ length: 63 }, (_, i) => tile(i % 9, Math.floor(i / 9), `child-${i}`, 'P'));
  const aggregate = createAggregateFeature(fid('P'), createBasicAttributes('P', 1000, 3000), color);
  const adjacent = tile(-1, 0, 'M');
  const unrelated = Array.from({ length: 710 }, (_, i) => leaf(`far-${i}`,
    Array.from({ length: 64 }, (_, j) => {
      const angle = j * Math.PI * 2 / 64;
      return createVertex(asVertexId(`far-${i}-v${j}`), quantizeCoordinate({
        lon: -150 + (i % 30) * 4 + Math.cos(angle),
        lat: -80 + Math.floor(i / 30) * 3 + Math.sin(angle),
      }));
    })));
  const pieces = [{ feature: aggregate, vertices: [] }, ...children, adjacent, ...unrelated];
  const vertex = bodyByKey.get('v:0:0:33')!;
  return { root: project(pieces), adjacent, vertex };
}

function clearAll() {
  clearCommittedFeaturesCache();
  clearDisplayResolutionCache();
  clearLiveLookupCache();
}

afterEach(() => { clearAll(); vi.restoreAllMocks(); });

function uncached(root: DomainProject, time: typeof TIME, c: DisplayControlInput) {
  const areas = featuresAt(root, time).filter((f) => f.kind === 'leaf' || f.kind === 'aggregate');
  return resolveDisplayControl(forestModule.buildForest(areas), verticesAt(root, time), c);
}

function draw(root: DomainProject, c: DisplayControlInput, time = TIME) {
  return buildCommittedFeatures(root, time, null, c);
}

/** 同じ表示設定でも別の値の物にして外側の解決メモを確実に外す。 */
function reads() {
  const forest = vi.spyOn(forestModule, 'buildForest');
  const descendants = vi.spyOn(forestModule, 'descendantIds');
  const vertices = vi.spyOn(vertexModule, 'getVertex');
  return {
    count: () => ({ forest: forest.mock.calls.length, descendants: descendants.mock.calls.length, vertices: vertices.mock.calls.length }),
    clear: () => { forest.mockClear(); descendants.mockClear(); vertices.mockClear(); },
  };
}

describe('表示設定だけが変わったときの森の再利用', () => {
  it('第62の775地物: 同じ時刻の別の表示設定の物では712回の照合をすべて省く', () => {
    const { root } = largeMaterial();
    const rd = reads();
    const firstControl = control();
    const first = draw(root, firstControl);
    const firstBundle = resolveDisplayFor(root, TIME, firstControl);
    expect(firstBundle.features).toHaveLength(775);
    expect(firstBundle.resolved.shapes).toHaveLength(712);
    expect(firstBundle.resolved.failures).toEqual([]);
    expect(firstBundle.areaFeatures.reduce((n, f) => n + referencedVertexIds(f).length, 0)).toBe(63040);
    rd.clear();

    const secondControl = control();
    const second = draw(root, secondControl);
    const secondBundle = resolveDisplayFor(root, TIME, secondControl);
    // focus無し、選択無し、面だけなので desc/getVertex の再読みはsnapshotInputs以外にない。
    expect(rd.count()).toEqual({ forest: 0, descendants: 0, vertices: 0 });
    expect(secondBundle).not.toBe(firstBundle);
    expect(secondBundle.features).toBe(firstBundle.features);
    expect(secondBundle.forest).toBe(firstBundle.forest);
    expect(secondBundle.areaFeatures).toBe(firstBundle.areaFeatures);
    expect(secondBundle.areaFeaturesById).toBe(firstBundle.areaFeaturesById);
    expect(secondBundle.owners).not.toBe(firstBundle.owners);
    expect(second).toEqual(first);
    expect(secondBundle.resolved).toEqual(uncached(root, TIME, secondControl));
  }, 60_000);

  it('深度の往復: 新しく描く子だけ照合し、次の往復は走査無し。描画と当たりは冷たい対照と一致', () => {
    const { root, vertex } = largeMaterial();
    const rd = reads();
    const c0 = control();
    const before = draw(root, c0);
    const bundle = resolveDisplayFor(root, TIME, c0);
    rd.clear();
    const c1 = control(1);
    const expanded = draw(root, c1);
    const expandedBundle = resolveDisplayFor(root, TIME, c1);
    expect(expandedBundle.resolved.shapes).toHaveLength(774);
    // 内側の子の頂点の持ち主は、深度を上げて初めて描画に現れる。
    expect(bundle.grabbable.has(fid('child-0'))).toBe(false);
    expect(expandedBundle.grabbable.has(fid('child-0'))).toBe(true);
    expect(expandedBundle.owners.has(vertex.id)).toBe(true);
    expect(expandedBundle.forest).toBe(bundle.forest);
    // 63子は初めて描く。その他711項目は同じ入力で照合済み。
    expect(rd.count().forest).toBe(0);
    expect(rd.count().descendants).toBe(63);
    expect(expandedBundle.resolved).toEqual(uncached(root, TIME, c1));
    rd.clear();
    const collapsedControl = control();
    const collapsed = draw(root, collapsedControl);
    expect(rd.count()).toEqual({ forest: 0, descendants: 0, vertices: 0 });
    expect(collapsed).toEqual(before);
    rd.clear();
    const expandedAgain = draw(root, control(1));
    expect(rd.count()).toEqual({ forest: 0, descendants: 0, vertices: 0 });
    expect(expandedAgain).toEqual(expanded);
    const probe = { lon: 1, lat: 1 };
    expect(drawnAreaAt({ root, time: TIME, displayControl: c0 }, probe)).toBe(fid('P'));
    expect(drawnAreaAt({ root, time: TIME, displayControl: c1 }, probe)).toBe(fid('child-0'));
    // 個別焦点と強調は森の共有とは独立して解く。選択の描画も冷たい対照と一致。
    const focus: DisplayControlInput = { globalDepth: 0, focus: { originId: fid('P'), depth: 1, emphasize: true } };
    const focused = resolveDisplayFor(root, TIME, focus);
    expect(focused.forest).toBe(bundle.forest);
    expect(focused.resolved).toEqual(uncached(root, TIME, focus));
    const selected = buildCommittedFeatures(root, TIME, fid('child-0'), focus);
    clearAll();
    expect(buildCommittedFeatures(root, TIME, fid('child-0'), focus)).toEqual(selected);
    expect(draw(root, control(1))).toEqual(expanded);
  }, 60_000);

  it('U13で共有点を変更しPを非表示のまま通った後、再表示した森で古い形を返さない', () => {
    const { root, adjacent, vertex } = largeMaterial();
    const before = draw(root, control());
    const original = resolveDisplayFor(root, TIME, control()).resolved;
    let n = 0;
    const binding = createLiveShapeEditBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`q65-new-v-${++n}`),
      nextRingId: () => asRingId(`q65-new-r-${++n}`),
    }, UI_COMMAND_LABEL.VertexMove);
    const result = binding.startProcess(createEditProposal(adjacent.feature.id, TIME, {
      feature: adjacent.feature,
      vertices: [createVertex(vertex.id, quantizeCoordinate({ lon: vertex.coordinate.lon + 0.004, lat: vertex.coordinate.lat }))],
    }));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const changed = result.command.execute(root).state;
    const cal = getCalendar('gregorian');
    expect(checkConsistency(root, cal).inconsistencies).toEqual([]);
    expect(checkConsistency(changed, cal).inconsistencies).toEqual([]);
    const changedFeatures = featuresAt(changed, TIME);
    const firstChild = changedFeatures.find((f) => f.id === fid('child-0'))!;
    const changedM = changedFeatures.find((f) => f.id === fid('M'))!;
    const mIds = new Set(referencedVertexIds(changedM));
    const changedShared = referencedVertexIds(firstChild).filter((id) => mIds.has(id))
      .map((id) => getVertex(verticesAt(changed, TIME), id)?.coordinate)
      .find((p) => p !== undefined && Math.abs(p.lon - vertex.coordinate.lon - 0.004) < 1e-5
        && Math.abs(p.lat - vertex.coordinate.lat) < 1e-5);
    expect(changedShared).toBeDefined();
    const expanded = resolveDisplayFor(changed, TIME, control(1));
    expect(expanded.resolved.shapes.some((s) => s.featureId === fid('P'))).toBe(false);
    expect(expanded.resolved.failures).toEqual([]);
    const rd = reads();
    const c = control();
    const returned = draw(changed, c);
    const bundle = resolveDisplayFor(changed, TIME, c);
    expect(bundle.forest).toBe(expanded.forest);
    const count = rd.count();
    expect(bundle.resolved.shapes.find((s) => s.featureId === fid('P')))
      .not.toEqual(original.shapes.find((s) => s.featureId === fid('P')));
    expect(bundle.resolved).toEqual(uncached(changed, TIME, c));
    expect(count.forest).toBe(0);
    expect(count.descendants).toBe(1); // 非表示中に変更があったPは照合が要る
    expect(returned).not.toEqual(before);
    rd.clear();
    expect(draw(changed, control())).toEqual(returned);
    expect(rd.count()).toEqual({ forest: 0, descendants: 0, vertices: 0 });

    const undone = result.command.undo(changed).state;
    expect(draw(undone, control())).toEqual(before);
    const redone = result.command.redo(undone).state;
    expect(draw(redone, control())).toEqual(returned);
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(redone))) as unknown);
    expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
    const loaded = manifestToProject(parsed.manifest);
    expect(draw(loaded, control())).toEqual(returned);
    const earlier = timePointYear(1100);
    expect(resolveDisplayFor(changed, earlier, control()).resolved).toEqual(uncached(changed, earlier, control()));
  }, 120_000);

  it('別の配列は同じ地物の体でも順序が同じとは限らない。古い森を返さない', () => {
    const a = leafTile('A', 0, 0, 2, 2);
    const b = leafTile('B', 4, 4, 2, 2);
    const firstRoot = project([a,b]);
    const secondRoot = { ...firstRoot, histories: [...firstRoot.histories].reverse() };
    const first = resolveDisplayFor(firstRoot, TIME, control());
    const second = resolveDisplayFor(secondRoot, TIME, control());
    expect(second.features).not.toBe(first.features);
    expect(second.forest).not.toBe(first.forest);
    expect(second.forest.orderedIds).toEqual([...first.forest.orderedIds].reverse());
    expect(second.resolved).toEqual(uncached(secondRoot, TIME, control()));
    // フォーカスの強調など制御状態の答えまで共有しない。
    const focus: DisplayControlInput = { globalDepth: 0, focus: { originId: fid('A'), depth: 0, emphasize: true } };
    expect(resolveDisplayFor(secondRoot, TIME, focus).resolved).toEqual(uncached(secondRoot, TIME, focus));
  });

  it('明示的に解決メモを消すと、地物配列が同じでも森を作り直す', () => {
    const root = project([leafTile('A', 0, 0, 2, 2)]);
    const first = resolveDisplayFor(root, TIME, control());
    clearDisplayResolutionCache();
    const second = resolveDisplayFor(root, TIME, control());
    expect(second.features).toBe(first.features);
    expect(second.forest).not.toBe(first.forest);
    expect(second.resolved).toEqual(first.resolved);
  });

  it('欠損した頂点の失敗を覚えても、補完した根に持ち越さない', () => {
    const a = leafTile('A', 0, 0, 2, 2);
    const missing = project([{ feature: a.feature, vertices: a.vertices.slice(1) }]);
    const restored = project([a]);
    const bad = resolveDisplayFor(missing, TIME, control());
    expect(bad.resolved.failures).toHaveLength(1);
    const same = resolveDisplayFor(missing, TIME, control());
    expect(same.resolved.failures).toEqual(bad.resolved.failures);
    const repaired = resolveDisplayFor(restored, TIME, control());
    expect(repaired.forest).not.toBe(bad.forest);
    expect(repaired.resolved.failures).toHaveLength(0);
    expect(repaired.resolved).toEqual(uncached(restored, TIME, control()));
  });
});
