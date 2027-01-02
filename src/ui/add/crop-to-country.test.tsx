import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ADD_TOOL_KIND, parentSelection, PARENT_TOP_LEVEL, type AddProposal } from '../../domain/add/index';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { buildForest } from '../../domain/hierarchy/forest';
import { referencedVertexIds } from '../../domain/feature';
import { asRingId, asVertexId, type VertexId } from '../../domain/ids';
import { resolveFeatureWorldArea } from '../../domain/world-ring/feature-world-area';
import { sameWorldLand, worldLandDeg2 } from '../../domain/world-ring/world-land';
import { applyToEnd } from '../../test-support/apply-to-end';
import { createLiveAddBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { DEFAULT_FILTER_STATE } from '../discovery/index';
import { buildAddPrimitives } from '../../render/add-batch';
import { F, Y, aggOf, hist, issues, project, reopen } from '../fixtures-vanish-shape';
import { box, circle, face, idAt, landAt, N, oneYear, type LonLat } from '../fixtures-world-circling';
import { featuresAt, verticesAt } from '../live-lookup';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';
import { finishAtOnce } from './fixtures';
import { createAddSnapPorts, type AddSnapPorts } from './snap-ports';
import { ADD_STRINGS } from './strings';
import { ADD_PHASE, useAddTool, type AddCommittedInfo } from './useAddTool';

const bay = face('P', { at: [[0, 0], [40, 0], [40, 40], [30, 40], [30, 10], [10, 10], [10, 40], [0, 40]] });
const across = box(5, 15, 35, 30).at;

function draw(root: DomainRoot, points: readonly LonLat[], parents = ['P'], parentLand?: AddSnapPorts['parentLand']) {
  const time = Y(1000);
  const ports = createAddSnapPorts({
    readContext: () => ({
      root, time, displayControl: DEFAULT_DISPLAY_CONTROL, filter: DEFAULT_FILTER_STATE,
      snap: { enabled: true, vertex: true, tolerancePx: 12 },
    }),
    readCamera: () => ({
      camera: { centerLon: 20, centerLat: 15, zoom: 8 },
      viewport: { widthCss: 1000, heightCss: 600, devicePixelRatio: 1 },
    }),
  });
  let n = 0;
  const binding = createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId('t' + String(++n)),
    nextRingId: () => asRingId('tr' + String(++n)),
  });
  let drawn: AddProposal | undefined;
  let outcome: ProcessResult<DomainRoot> | undefined;
  let committed: AddCommittedInfo | undefined;
  const parentCandidates = parents.map((id) => ({ featureId: F(id), displayName: id }));
  const { result } = renderHook(() => useAddTool<DomainRoot>({
    ...ports, parentLand: parentLand ?? ports.parentLand, parentCandidates, currentTime: time, gridSpacing: 10,
    ids: { nextFeatureId: () => F('C'), nextVertexId: () => asVertexId('c' + String(++n)) },
    nextRingId: () => asRingId('cr' + String(++n)),
    startProcessWithProgress: finishAtOnce((proposal) => { drawn = proposal; return (outcome = binding.startProcess(proposal)); }),
    onCommitted: (_, _id, info) => { committed = info; },
  }));
  act(() => result.current.start(ADD_TOOL_KIND.Face));
  for (const [lon, lat] of points) act(() => { result.current.placeAt({ lon, lat }); });
  expect(result.current.session?.vertices).toHaveLength(points.length);
  act(() => result.current.completeShape());
  expect(result.current.phase).toBe(ADD_PHASE.PropertyForm);
  const choose = (id: string | null) => act(() => result.current.chooseParent(id === null ? PARENT_TOP_LEVEL : parentSelection(F(id)), true));
  const save = () => {
    act(() => result.current.save({ attributes: createBasicAttributes('C', 1000, 9999), color: bay.feature.color }));
    return outcome;
  };
  const finish = () => {
    const done = save();
    if (done?.status !== PROCESS_STATUS.Committed) throw new Error(result.current.message ?? String(done?.status));
    expect(issues(done.state)).toEqual([]);
    return { state: reopen(done.state), committed };
  };
  /** 重なりの全部で `kept` を残し、確定した記録を返す。 */
  const keep = (kept: string) => {
    if (outcome?.status !== PROCESS_STATUS.ConflictsPending || drawn === undefined) throw new Error(String(outcome?.status));
    const done = applyToEnd(binding, drawn)(outcome.conflicts.map(({ id, a, b }) => ({
      conflictId: id, priorityFeatureId: F(kept), adjustFeatureId: a.featureId === F(kept) ? b.featureId : a.featureId,
    })));
    if (done.status !== PROCESS_STATUS.Committed) throw new Error(done.status === PROCESS_STATUS.Rejected ? done.message : done.status);
    expect(issues(done.state)).toEqual([]);
    return done.state;
  };
  return { result, choose, finish, save, keep };
}

function verticesIn(root: DomainRoot, id: string, year: number): readonly VertexId[] {
  const found = featuresAt(root, Y(year)).find((f) => f.id === id);
  return found?.kind === 'leaf' ? referencedVertexIds(found) : [];
}

function country(root: DomainRoot) {
  return resolveFeatureWorldArea(buildForest(featuresAt(root, Y(1000))), verticesAt(root, Y(1000)), F('P'))!;
}

describe('国の土地だけに州を描く（B743）', () => {
  it('切り取ると土地が残らない場合は理由を示し、上位領域を選び直せば案内を戻す', () => {
    const tool = draw(project([oneYear(bay)]), across, ['P'], () => []);
    tool.choose('P');
    expect(tool.save()).toBeUndefined();
    expect(tool.result.current.message).toBe(ADD_STRINGS.noParentLand);
    expect(tool.result.current.croppedArea).toEqual([]);
    tool.choose(null);
    expect(tool.result.current.croppedArea).toBeUndefined();
    expect(tool.result.current.message).toBeNull();
    expect(tool.save()?.status).toBe(PROCESS_STATUS.ConflictsPending);
  });

  it('湾の両岸にまたがる州を飛び地にし、隣国と直轄領にも同じ交点を入れる', () => {
    const root = project([oneYear(bay), oneYear(face('Q', box(10, 10, 30, 40)))]);
    const tool = draw(root, across);
    tool.choose('P');
    expect(worldLandDeg2(tool.result.current.croppedArea!)).toBeCloseTo(150);
    tool.choose(null);
    expect(tool.result.current.croppedArea).toBeUndefined();
    tool.choose('P');
    const { state, committed } = tool.finish();
    expect(committed?.cropped).toBe(true);
    expect(worldLandDeg2(landAt(state, 'C')!)).toBeCloseTo(150);
    expect(landAt(state, 'C')).toHaveLength(2);
    expect(sameWorldLand(country(state), country(root))).toBe(true);
    const direct = featuresAt(state, Y(1000)).find((f) => f.kind === 'leaf' && f.directDomain)!;
    for (const lon of [10, 30]) for (const lat of [15, 30]) {
      const p: LonLat = [lon, lat];
      const id = idAt(state, 'C', p);
      expect(id).toBeDefined();
      expect(idAt(state, 'Q', p)).toBe(id);
      expect(idAt(state, direct.id, p)).toBe(id);
    }
  });

  it('直轄領だけの国でも、湾の上を除いた形で予告して保存する', () => {
    const direct = { ...bay, feature: { ...bay.feature, id: F('D'), parentId: F('P'), directDomain: true as const } };
    const root = project([hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]), oneYear(direct)]);
    const tool = draw(root, across);
    expect(tool.result.current.defaultParentId).toBe(F('P'));
    tool.choose('P');
    const { session, croppedArea } = tool.result.current;
    const preview = buildAddPrimitives(session, undefined, croppedArea);
    expect(preview.filter((p) => p.kind === 'point')).toHaveLength(8);
    expect(preview.find((p) => p.kind === 'shape')?.pieces).toHaveLength(2);
    const { state } = tool.finish();
    expect(sameWorldLand(landAt(state, 'C')!, croppedArea!)).toBe(true);
    expect(sameWorldLand(country(state), country(root))).toBe(true);
  });

  it('州を含む国の土地で切り取り、州との重なりは解決に渡す', () => {
    const island = box(6, 18, 9, 24);
    const direct = face('D', { at: [[0, 0], [40, 0], [40, 40], [30, 40], [30, 10], [10, 10], [10, 40], [0, 40]] },
      [island], [], { parent: 'P', directDomain: true });
    const root = project([hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      oneYear(direct), oneYear(face('S', island, [], [], { parent: 'P' }))]);
    const tool = draw(root, across, ['P', 'S']);
    tool.choose('P');
    expect(worldLandDeg2(tool.result.current.croppedArea!)).toBeCloseTo(150);
    expect(tool.save()?.status).toBe(PROCESS_STATUS.ConflictsPending);
  });

  it.each([null, 'Q'])('上位領域を %s に変更したら、湾を含む元の形で重なりを調べる', (parent) => {
    const root = project([oneYear(bay), oneYear(face('Q', box(60, 0, 70, 20)))]);
    const tool = draw(root, across, ['P', 'Q']);
    tool.choose('P');
    tool.choose(parent);
    expect(tool.result.current.croppedArea).toBeUndefined();
    expect(tool.save()?.status).toBe(PROCESS_STATUS.ConflictsPending);
  });

  it('境だけに接する湾を描き、国を指定して広げられる', () => {
    const tool = draw(project([oneYear(bay)]), box(10, 10, 30, 40).at);
    expect(tool.result.current.defaultParentId).toBeNull();
    tool.choose('P');
    const { state, committed } = tool.finish();
    expect(committed).toBeDefined();
    expect(committed?.cropped).toBeUndefined();
    expect(worldLandDeg2(country(state))).toBeCloseTo(1600);
  });

  it('より新しい年に国が縮んでも州は所属を保つ', () => {
    const newer = face('P', box(0, 0, 40, 5));
    const root = project([hist('P', [
      { year: 1000, end: 1200, features: [bay.feature], vertices: bay.vertices },
      { year: 1200, features: [newer.feature], vertices: newer.vertices },
    ])]);
    const tool = draw(root, across);
    tool.choose('P');
    const { state } = tool.finish();
    expect(sameWorldLand(country(state), country(root))).toBe(true);
    expect(featuresAt(state, Y(1200)).find((f) => f.id === F('C'))?.parentId).toBe(F('P'));
    expect(worldLandDeg2(landAt(state, 'C', 1200)!)).toBeCloseTo(150);
  });

  it('斜めの海岸線でも隣国と交点を共有する', () => {
    const root = project([
      oneYear(face('P', { at: [[0, 0], [40, 0], [40, 40], [30, 40], [28, 10], [10, 10], [10, 40], [0, 40]] })),
      oneYear(face('Q', { at: [[10, 10], [28, 10], [30, 40], [10, 40]] })),
    ]);
    const tool = draw(root, across);
    tool.choose('P');
    const { state } = tool.finish();
    const p: LonLat = [28.3333333, 15];
    expect(idAt(state, 'C', p)).toBeDefined();
    expect(idAt(state, 'C', p)).toBe(idAt(state, 'Q', p));
    expect(sameWorldLand(country(state), country(root))).toBe(true);
  });

  // 切り口の角は、斜めの境との交点を目盛りに丸めた位置にできる。
  it.each<readonly [string, readonly LonLat[], readonly LonLat[]]>([
    ['丸めのずれが目盛りより太く残る形',
      [[14.1, 4.2], [20, 26.9], [-3.9, 8], [-28.6, 13.6], [-14.9, -10.1], [5.5, -32.1], [13.9, -13.1]],
      [[17.3, 23.3], [-28.6, 13.6], [5.5, -32.1]]],
    ['直轄領の側の交点が別の目盛りに丸められる形',
      [[18, 5.1], [-2.4, 7.8], [-13.2, 19.4], [-6.9, -9.3], [32.2, -15.3]],
      [[-2.4, 7.8], [21.1, 0.2], [-13.2, 19.4]]],
    ['直轄領の輪郭が自分自身と交わっていた形',
      [[26.5, 11.5], [19.4, 23.1], [3.8, 14.3], [3.6, 22.3], [1.9, 26.5], [-7.4, -15.7], [0.8, -11], [5.6, -15.1], [7.4, -7.6]],
      [[26.5, 11.5], [7.4, -7.6], [1.9, 26.5], [17.2, 2.9]]],
  ])('斜めの境を共有する隣国と重ならず、切り口の角を 1 つずつ共有する（%s）', (_, coast, points) => {
    const root = project([oneYear(face('P', { at: coast })), oneYear(face('Q', box(-50, -50, 50, 50), [{ at: coast }]))]);
    const tool = draw(root, points);
    tool.choose('P');
    const { state, committed } = tool.finish();
    expect(committed?.cropped).toBe(true);
    expect(sameWorldLand(country(state), country(root))).toBe(true);
    expect(sameWorldLand(landAt(state, 'Q')!, landAt(root, 'Q')!)).toBe(true);
    const cornersOf = (id: string): readonly LonLat[] => landAt(state, id)!.flatMap(({ outer, holes }) => [outer, ...holes])
      .flatMap((ring) => ring.points.map(({ lon, lat }): LonLat => [lon, lat]));
    const corners = [...new Map(cornersOf('C').map((c) => [c.join(), c])).values()];
    corners.forEach((a, i) => corners.slice(i + 1).forEach((b) =>
      expect(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]))).toBeGreaterThan(1e-6)));
    const direct = featuresAt(state, Y(1000)).find((f) => f.kind === 'leaf' && f.directDomain)!;
    const cuts = corners.filter((c) => idAt(state, 'Q', c) !== undefined && !coast.some((p) => p.join() === c.join()));
    expect(cuts.length).toBeGreaterThan(0);
    for (const c of cuts) {
      expect(idAt(state, 'Q', c)).toBe(idAt(state, 'C', c));
      expect(idAt(state, direct.id, c)).toBe(idAt(state, 'C', c));
    }
  });

  const CUT_COAST: readonly LonLat[] = [[14.1, 4.2], [20, 26.9], [-3.9, 8], [-28.6, 13.6], [-14.9, -10.1], [5.5, -32.1], [13.9, -13.1]];
  const CUT_POINTS: readonly LonLat[] = [[17.3, 23.3], [-28.6, 13.6], [5.5, -32.1]];

  it('州が一つも無く 1 枚の面として見える国でも、最初の州の切り口の角を隣国・直轄領と共有する', () => {
    const root = project([
      hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      oneYear(face('D', { at: CUT_COAST }, [], [], { parent: 'P', directDomain: true })),
      oneYear(face('Q', box(-50, -50, 50, 50), [{ at: CUT_COAST }])),
    ]);
    const tool = draw(root, CUT_POINTS);
    expect(tool.result.current.defaultParentId).toBe(F('P'));
    tool.choose('P');
    const { state } = tool.finish();
    expect(sameWorldLand(country(state), country(root))).toBe(true);
    expect(sameWorldLand(landAt(state, 'Q')!, landAt(root, 'Q')!)).toBe(true);
    expect(featuresAt(state, Y(1000)).filter((f) => f.kind === 'leaf' && f.directDomain).map((f) => f.id)).toEqual([F('D')]);
    const known = new Set(root.histories.flatMap((h) => verticesIn(root, h.featureId, 1000)));
    const cuts = verticesIn(state, 'Q', 1000).filter((id) => !known.has(id));
    expect(cuts.length).toBeGreaterThan(0);
    for (const id of cuts) for (const face of ['C', 'D']) expect(verticesIn(state, face, 1000)).toContain(id);
  });

  it.each<readonly [string, boolean, LonLat, LonLat, number]>([
    ['隣国の境のうち切り口のある辺', false, [20, 26.9], [24, 32], 0],
    ['国と隣国の境のうち切り口のある辺', true, [20, 26.9], [24, 32], 0],
    ['国と隣国の境のうち切り口の無い辺', true, [-14.9, -10.1], [-20, -14], 1],
  ])(
    '%sが動く年の手前まで切り口の角を共有し、歴史の錨を余分に作らない', (_, countryMoves, from, to, sharedAfter) => {
      const movedCoast = CUT_COAST.map((c): LonLat => (c.join() === from.join() ? to : c));
      const over = (id: string, before: ReturnType<typeof face>, after: ReturnType<typeof face>) => hist(id, [
        { year: 900, end: 1200, features: [before.feature], vertices: before.vertices },
        { year: 1200, features: [after.feature], vertices: after.vertices },
      ]);
      const p = face('P', { at: CUT_COAST });
      const root = project([
        countryMoves ? over('P', p, face('P', { at: movedCoast })) : hist('P', [{ year: 900, features: [p.feature], vertices: p.vertices }]),
        over('Q', face('Q', box(-50, -50, 50, 50), [{ at: CUT_COAST }]), face('Q', box(-50, -50, 50, 50), [{ at: movedCoast }])),
      ]);
      const tool = draw(root, CUT_POINTS);
      tool.choose('P');
      const { state } = tool.finish();
      const added = (year: number) => verticesIn(state, 'Q', year).filter((id) => !verticesIn(root, 'Q', year).includes(id));
      expect(added(900)).toEqual([]);
      expect(added(1000)).toHaveLength(1);
      for (const id of added(1000)) expect(verticesIn(state, 'C', 1000)).toContain(id);
      expect(added(1199)).toEqual(added(1000));
      expect(added(1200)).toEqual(added(1000).slice(0, sharedAfter));
      expect(state.histories.find((h) => h.featureId === F('Q'))!.series.entries.map((e) => e.start.year)).toEqual([900, 1000, 1200]);
      for (const year of [900, 1000, 1200]) expect(sameWorldLand(landAt(state, 'Q', year)!, landAt(root, 'Q', year)!)).toBe(true);
    });

  describe('切り取った 2 つの飛び地が、国の角の動く年に重なる（B1049）', () => {
    const moving = (id: string, at: (coast: readonly LonLat[]) => ReturnType<typeof face>, coast: readonly LonLat[], from: LonLat, to: LonLat) => {
      const before = at(coast);
      const vertices = before.vertices.map((v) =>
        v.coordinate.lon === from[0] && v.coordinate.lat === from[1] ? { ...v, coordinate: { lon: to[0], lat: to[1] } } : v);
      return hist(id, [
        { year: 900, end: 1200, features: [before.feature], vertices: before.vertices },
        { year: 1200, features: [before.feature], vertices },
      ]);
    };

    it('重なりの解決が要らないときも、確定しない', () => {
      const coast: readonly LonLat[] = [[30, 15.3], [-18.6, -22.7], [-10.1, -19.7], [-8.1, -23.5], [4, -15.4]];
      const root = project([moving('P', (at) => face('P', { at }), coast, [-10.1, -19.7], [-12.2, -23.8])]);
      const tool = draw(root, [[-18.6, -22.7], [30, 15.3], [-10.1, -19.7], [4, -15.4]]);
      tool.choose('P');
      expect(tool.save()?.status).toBe(PROCESS_STATUS.Rejected);
      expect(tool.result.current.message).toContain('飛び地と飛び地が交わるため、この形を確定しませんでした');
      expect(tool.result.current.message).toContain('1200年');
    });

    it('重なりの解決では、重なったまま残る選び方だけを断る', () => {
      const coast: readonly LonLat[] = [[-0.9, 11.8], [-3, 11.8], [-7.2, 12.6], [-5.1, 2.8], [-7.5, 3.2], [9.5, -7.4]];
      const root = project([
        hist('P', [{ year: 900, features: [aggOf('P')], vertices: [] }]),
        moving('D', (at) => face('D', { at }, [], [], { parent: 'P', directDomain: true }), coast, [-0.9, 11.8], [-2.5, 16.4]),
        moving('Q', (at) => face('Q', box(-50, -50, 50, 50), [{ at }]), coast, [-0.9, 11.8], [-2.5, 16.4]),
      ]);
      const tool = draw(root, [[-7.5, 3.2], [-0.3, 1.6], [-0.9, 11.8], [-5.1, 2.8], [-3, 11.8]]);
      tool.choose('P');
      expect(tool.save()?.status).toBe(PROCESS_STATUS.ConflictsPending);
      expect(() => tool.keep('C')).toThrow('飛び地と飛び地が交わるため、この選択では確定しませんでした');
      expect(landAt(tool.keep('Q'), 'C', 1200)).toBeDefined();
    });
  });

  it('州との重なりで州を残し、切り口の角が無くなったら、隣国の記録を変えない', () => {
    const notch: readonly LonLat[] = [[22, 40], [20, 30], [18, 40]];
    const neighbour = face('Q', { at: notch });
    const root = project([
      hist('P', [{ year: 900, features: [aggOf('P')], vertices: [] }]),
      oneYear(face('D', { at: [[0, 0], [40, 0], [40, 40], [28, 40], [28, 20], [12, 20], [12, 40], [0, 40]] }, [], [], { parent: 'P', directDomain: true })),
      oneYear(face('S', { at: [[12, 20], [28, 20], [28, 40], ...notch, [12, 40]] }, [], [], { parent: 'P' })),
      hist('Q', [{ year: 900, features: [neighbour.feature], vertices: neighbour.vertices }]),
    ]);
    const tool = draw(root, [[10, 35], [30, 35], [20, 5]], ['P', 'S']);
    tool.choose('P');
    expect(tool.save()?.status).toBe(PROCESS_STATUS.ConflictsPending);
    const state = tool.keep('S');
    const recordOf = (of: DomainRoot) => of.histories.find((h) => h.featureId === F('Q'));
    expect(recordOf(state)).toEqual(recordOf(root));
  });

  // 1200 年の歴史の錨は 900 年と中身が同じで、確定の前からある。
  it.each([{ years: [900] }, { years: [900, 1200] }])('900 年から続く州を残し、切り口の角が無くなったら、州と隣国の歴史の錨を増やさない（$years）', ({ years }) => {
    const notch: readonly LonLat[] = [[22, 40], [20, 30], [18, 40]];
    const since = (id: string, { feature, vertices }: ReturnType<typeof face>) =>
      hist(id, years.map((year) => ({ year, features: [feature], vertices })));
    const root = project([
      hist('P', [{ year: 900, features: [aggOf('P')], vertices: [] }]),
      since('D', face('D', { at: [[0, 0], [40, 0], [40, 40], [28, 40], [28, 20], [12, 20], [12, 40], [0, 40]] }, [], [], { parent: 'P', directDomain: true })),
      since('S', face('S', { at: [[12, 20], [28, 20], [28, 40], ...notch, [12, 40]] }, [], [], { parent: 'P' })),
      since('Q', face('Q', box(-50, -50, 90, 90), [{ at: [[0, 0], [40, 0], [40, 40], [28, 40], ...notch, [12, 40], [0, 40]] }])),
    ]);
    expect(issues(root)).toEqual([]);
    const tool = draw(root, [[10, 35], [30, 35], [20, 5]], ['P', 'S']);
    tool.choose('P');
    expect(tool.save()?.status).toBe(PROCESS_STATUS.ConflictsPending);
    const state = tool.keep('S');
    const recordOf = (of: DomainRoot, id: string) => of.histories.find((h) => h.featureId === F(id));
    expect(recordOf(state, 'S')?.series.entries.map((e) => e.start.year)).toEqual(years);
    expect(recordOf(state, 'Q')).toEqual(recordOf(root, 'Q'));
  });

  it('海岸線の頂点を飛ばして湾を埋めても、見えない細さの重なりだけを州にしない', () => {
    const coastWith = (lat: number) => face('P', { at: [[0, 0], [40, 0], [40, 40], [30, 40], [30, 10], [20, lat], [10, 10], [10, 40], [0, 40]] });
    const filled = box(10, 10, 30, 40).at;
    const tool = draw(project([oneYear(coastWith(10.00001))]), filled);
    expect(tool.result.current.defaultParentId).toBeNull();
    tool.choose('P');
    const { state, committed } = tool.finish();
    expect(committed).toBeDefined();
    expect(committed?.cropped).toBeUndefined();
    expect(worldLandDeg2(landAt(state, 'C')!)).toBeCloseTo(600);
    // 初期値の最上位のままなら、細い重なりの解決を通り、どちらを残しても湾は残る。
    for (const kept of ['P', 'C']) {
      const top = draw(project([oneYear(coastWith(10.00001))]), filled);
      expect(top.save()?.status).toBe(PROCESS_STATUS.ConflictsPending);
      const after = top.keep(kept);
      expect(worldLandDeg2(landAt(after, 'C')!)).toBeCloseTo(600);
      expect(worldLandDeg2(landAt(after, 'P')!)).toBeCloseTo(1000);
    }
    // 拡大すれば見える重なりは、国の土地に描いた分として切り取る。
    expect(draw(project([oneYear(coastWith(10.01))]), filled).result.current.defaultParentId).toBe(F('P'));
  });

  it('州の中に描いた面の上位領域を州から国へ選び直しても、国の土地で切り取る（B1530）', () => {
    // 国 P は L 字の州 S1 だけを持つ。三角の角はすべて S1 の中にあるが、斜辺は国の外の
    // くぼみを通る。既定の上位領域は S1 で、P に選び直しても国の範囲は広がらない。
    const root = project([
      hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      oneYear(face('S1', { at: [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]] }, [], [], { parent: 'P' })),
    ]);
    const tool = draw(root, [[2, 8], [2, 2], [8, 2]], ['P', 'S1']);
    expect(tool.result.current.defaultParentId).toBe(F('S1'));
    tool.choose('P');
    // 三角の面積18から、くぼみにはみ出した部分（面積2）を除いた形で予告する。
    expect(worldLandDeg2(tool.result.current.croppedArea!)).toBeCloseTo(16);
    expect(tool.save()?.status).toBe(PROCESS_STATUS.ConflictsPending);
    const state = tool.keep('C');
    expect(worldLandDeg2(landAt(state, 'C')!)).toBeCloseTo(16);
    expect(sameWorldLand(country(state), country(root))).toBe(true);
  });

  it.each([
    ['湖', face('P', box(0, 0, 40, 40), [box(10, 10, 30, 30)]), box(5, 5, 35, 35).at],
    ['一周する国の湖', face('P', circle(0, N), [box(10, 10, 30, 30)]), box(5, 5, 35, 35).at],
    ['日付変更線上の湖', face('P', box(160, 0, -160, 40), [box(170, 10, -170, 30)]), box(165, 5, -165, 35).at],
  ] as const)('%s を州に含めない', (_, parent, points) => {
    const root = project([oneYear(parent)]);
    const tool = draw(root, points);
    tool.choose('P');
    const { state } = tool.finish();
    expect(worldLandDeg2(landAt(state, 'C')!)).toBeCloseTo(500);
    expect(sameWorldLand(country(state), country(root))).toBe(true);
  });
});
