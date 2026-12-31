// 形状の先頭の断片から半周離れた断片を分割・穴あけしても、切り口の頂点が隣接する面情報へ渡ること（B551）。画面と
// 同じバインディングで確定し、隣接する面と断片が同じ頂点を参照すること、および共有頂点でつながっていない境界が
// 無いことを確認する。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { toEditProposal as toDrillEditProposal } from '../../domain/drill/index';
import { createLeafFeature, referencedVertexIds, type LeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { prepareSplit, largestPieceIndex } from '../../domain/knife/split-geometry';
import { detectUnsharedSeamInconsistencies } from '../../domain/persistence/consistency';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createLiveDrillBinding, createLiveKnifeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { calendar, hist, issues, leafOf, project, verts, Y } from '../fixtures-vanish-shape';
import { featuresAt, verticesAt } from '../live-lookup';
import { drillOnScreen, splitOnScreen } from '../../test-support/screen-proposals';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const NEW = { attributes: createBasicAttributes('新しい地物', 0, 9999), color: COLOR };
const AT = Y(1000);

/** 島（-10〜-2 度）を先頭に、日付変更線をまたぐ本土を持つ国と、本土の西の辺（経度 170）を共有する隣の国。 */
function world(): DomainRoot {
  const ring = (id: string, ids: readonly string[]) => createTerritoryRing(asRingId(id), ids.map(asVertexId));
  const country: LeafFeature = createLeafFeature(
    asFeatureId('国'),
    createBasicAttributes('国', 0, 9999),
    COLOR,
    createShape([ring('島', ['i0', 'i1', 'i2', 'i3']), ring('本土', ['m0', 'm1', 'm2', 'm3'])]),
  );
  const shared = [['m0', 170, -20], ['m3', 170, 20]] as const;
  const island = [['i0', -10, 40], ['i1', -2, 40], ['i2', -2, 50], ['i3', -10, 50]] as const;
  return project([
    hist('国', [{ year: 0, features: [country], vertices: verts([...island, ...shared, ['m1', -170, -20], ['m2', -170, 20]]) }]),
    hist('隣', [{ year: 0, features: [leafOf('隣', ['n0', 'm0', 'm3', 'n3'])], vertices: verts([...shared, ['n0', 150, -20], ['n3', 150, 20]]) }]),
  ]);
}

const leafAt = (root: DomainRoot, id: string): LeafFeature => featuresAt(root, AT).find((f) => f.id === asFeatureId(id)) as LeafFeature;
/** 隣が経度 170 の境で引く頂点（緯度の順）。 */
const neighbourBorder = (root: DomainRoot): { readonly id: VertexId; readonly lat: number }[] =>
  referencedVertexIds(leafAt(root, '隣'))
    .map((id) => ({ id, at: verticesAt(root, AT).byId.get(id)!.coordinate }))
    .filter(({ at }) => at.lon === 170)
    .map(({ id, at }) => ({ id, lat: at.lat }))
    .sort((a, b) => a.lat - b.lat);
function idPorts() {
  let n = 0;
  return {
    nextFeatureId: () => asFeatureId(`f-${String((n += 1))}`),
    nextVertexId: () => asVertexId(`v-${String((n += 1))}`),
    nextRingId: () => asRingId(`r-${String((n += 1))}`),
  };
}
function expectShared(root: DomainRoot, lats: readonly number[]): void {
  const border = neighbourBorder(root);
  expect(border.map((v) => v.lat)).toEqual(lats);
  const others = new Set(featuresAt(root, AT).filter((f) => f.id !== asFeatureId('隣')).flatMap(referencedVertexIds));
  expect(border.filter((v) => !others.has(v.id))).toEqual([]);
  expect(issues(root)).toEqual([]);
  expect(detectUnsharedSeamInconsistencies(root.histories, calendar)).toEqual([]);
}

describe('先頭の片から半周離れた片の切り口', () => {
  it.each<[string, readonly (readonly [number, number])[], number]>([
    ['斜めの線', [[165, -3], [195, 4]], -1.8333333],
    ['西側の画面で打った線', [[-195, 1], [-165, 1]], 1],
  ])('分割の切り口を隣が引く: %s', (_name, line, lat) => {
    const root = world();
    const target = leafAt(root, '国');
    const store = verticesAt(root, AT);
    const result = prepareSplit(target, store, createOpenKnifeLine(line.map(([x, y]) => createCoordinate(x, y)))).result!;
    const ids = idPorts();
    const choice = createInheritanceChoiceAt(largestPieceIndex(result, createGeoParams(40075, 0)));
    const split = splitOnScreen(root, AT, { target, store: store.byId, result, choice, nonInherited: NEW, ids });
    const outcome = createLiveKnifeBinding({ getRoot: () => root, ...ids }).startProcess(toEditProposal(split, AT));
    if (outcome.status !== PROCESS_STATUS.Committed) throw new Error(outcome.status);
    expectShared(outcome.state, [-20, lat, 20]);
  });

  it('本土の縁に接する穴あけの角を隣が引く', () => {
    const root = world();
    const ids = idPorts();
    const region = [[170, -5], [174, -5], [174, 5], [170, 5]].map(([x, y]) => createCoordinate(x!, y!));
    const drilled = drillOnScreen(root, { target: leafAt(root, '国'), store: verticesAt(root, AT), region, editBaseTime: AT, newProperties: NEW, ids });
    if (drilled.status !== 'drilled') throw new Error(drilled.message);
    const proposal = toDrillEditProposal(drilled.proposal, drilled.anchorTime);
    const outcome = createLiveDrillBinding({ getRoot: () => root, ...ids }).startProcess(proposal);
    if (outcome.status !== PROCESS_STATUS.Committed) throw new Error(outcome.status);
    expectShared(outcome.state, [-20, -5, 5, 20]);
  });
});
