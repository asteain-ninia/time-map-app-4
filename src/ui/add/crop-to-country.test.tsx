import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ADD_TOOL_KIND, parentSelection, PARENT_TOP_LEVEL } from '../../domain/add/index';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { buildForest } from '../../domain/hierarchy/forest';
import { asRingId, asVertexId } from '../../domain/ids';
import { resolveFeatureWorldArea } from '../../domain/world-ring/feature-world-area';
import { sameWorldLand, worldLandDeg2 } from '../../domain/world-ring/world-land';
import { createLiveAddBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { DEFAULT_FILTER_STATE } from '../discovery/index';
import { buildAddPrimitives } from '../../render/add-batch';
import { F, Y, aggOf, hist, issues, project, reopen } from '../fixtures-vanish-shape';
import { box, circle, face, idAt, landAt, N, oneYear, type LonLat } from '../fixtures-world-circling';
import { featuresAt, verticesAt } from '../live-lookup';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';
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
  const binding = createLiveAddBinding({ getRoot: () => root });
  let outcome: ProcessResult<DomainRoot> | undefined;
  let committed: AddCommittedInfo | undefined;
  const parentCandidates = parents.map((id) => ({ featureId: F(id), displayName: id }));
  const { result } = renderHook(() => useAddTool<DomainRoot>({
    ...ports, parentLand: parentLand ?? ports.parentLand, parentCandidates, currentTime: time, gridSpacing: 10,
    ids: { nextFeatureId: () => F('C'), nextVertexId: () => asVertexId('c' + String(++n)) },
    nextRingId: () => asRingId('cr' + String(++n)),
    startProcess: (proposal) => (outcome = binding.startProcess(proposal)),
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
  return { result, choose, finish, save };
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
