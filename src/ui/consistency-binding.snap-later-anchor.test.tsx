// B459: 確定年は合法でも、後年の錨に吸着元と吸着先の両方がある例。
import { describe, expect, it } from 'vitest';
import { resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency';
import { history } from '../domain/deletion/fixtures';
import { applyEditProposal, reportVertexCarryForward } from '../domain/editing/apply-proposal';
import type { FeatureSnapshot } from '../domain/editing/edit-flow';
import { createLeafFeature, createLineFeature, referencedVertexIds } from '../domain/feature';
import { asFeatureId, asVertexId, asRingId } from '../domain/ids';
import { checkConsistency, serialize, parseManifest, manifestToProject, PARSE_OUTCOME, type DomainProject } from '../domain/persistence/index';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, getVertex } from '../domain/vertex';
import { checkVertexCoordinateInvariant } from '../domain/vertex-coordinate-invariant';
import { createLiveShapeEditBinding } from './consistency-binding';
import { buildEmptyProject } from './file-ops/save-context';
import { UI_COMMAND_LABEL } from './shell/command-result';

const cal = getCalendar('gregorian');
const T = timePointYear(1150);
const color = createColorInfo(false, '#90caf9', '#ffb300', '#0d47a1');
type Corner = readonly [id: string, lon: number, lat: number];
type Fixture = 'ring-both' | 'ring-control' | 'ring-moved' | 'line-adjacent' | 'line-separated';

function tile(id: string, corners: readonly Corner[], line = false) {
  const v = corners.map(([name, lon, lat]) => createVertex(asVertexId(name), { lon, lat }));
  const attr = createBasicAttributes(id, 0, 0);
  const ids = v.map((x) => x.id);
  const f = line
    ? createLineFeature(asFeatureId(id), attr, pointLineColorOf(color), ids)
    : createLeafFeature(asFeatureId(id), attr, color, createShape([createTerritoryRing(asRingId('r-' + id), ids)]));
  return { f, v };
}

const s = ['s', 0, 0] as const;
const d = ['d', 4, 0] as const;
const a1 = ['a1', -8, -8] as const;
const a2 = ['a2', -8, 4] as const;

function make(kind: Fixture, withOtherHistory = false, samePoint = false) {
  const line = kind.startsWith('line');
  const first = tile('A', [s, a1, a2], line);
  const target = tile('D', [samePoint ? ['d', 0, 0] : d, ['d1', 8, 3], ['d2', 8, -3]], line);
  const laterS = kind === 'ring-moved' ? ['s-new', -1, 0] as const : s;
  const laterCorners = kind === 'ring-control' || kind === 'ring-moved'
    ? [laterS, a1, a2]
    : kind === 'line-separated' ? [s, a1, d, a2] : [s, d, a1, a2];
  const later = tile('A', laterCorners, line);
  const aHistory = history('A', [
    { year: 1000, end: 1500, features: [first.f], vertices: first.v },
    { year: 1500, ...(kind === 'line-separated' ? { end: 2000 } : {}), features: [later.f], vertices: later.v },
    ...(kind === 'line-separated' ? [{ year: 2000, features: [first.f], vertices: first.v }] : []),
  ]);
  const dHistory = history('D', [{ year: 1000, features: [target.f], vertices: target.v }]);
  const neighbour = tile('C', [s, ['c1', -2, 8], ['c2', 2, 8]], true);
  const cHistory = history('C', [{ year: 1500, features: [neighbour.f], vertices: neighbour.v }]);
  const root: DomainProject = {
    ...buildEmptyProject(),
    histories: withOtherHistory ? [aHistory, dHistory, cHistory] : [aHistory, dHistory],
  };
  const snapshot: FeatureSnapshot = {
    feature: first.f,
    vertices: [createVertex(asVertexId('s'), samePoint ? { lon: 0, lat: 0 } : { lon: 3.8, lat: 0.1 })],
    sharePair: { dragged: asVertexId('s'), target: asVertexId('d') },
  };
  return { root, proposal: createEditProposal(first.f.id, T, snapshot) };
}

function state(root: DomainProject, at: number, id = 'A') {
  const h = root.histories.find((h) => String(h.featureId) === id)!;
  const r = resolveAt(h.series, timePointYear(at), cal);
  if (r.kind !== 'present') throw new Error('absent');
  const sn = r.entry.anchor.snapshot;
  return {
    ids: referencedVertexIds(sn.features[0]!).map(String),
    s: getVertex(sn.vertices, asVertexId('s'))?.coordinate,
    d: getVertex(sn.vertices, asVertexId('d'))?.coordinate,
    entry: r.entry,
  };
}

describe('B459: 後の年の輪・線で畳めない吸着は、旧番号の体を動かさない', () => {
  it.each(['ring-both', 'line-adjacent', 'line-separated'] as const)('%s: 後年の錨をそのまま残す', (kind) => {
    const { root, proposal } = make(kind);
    expect(checkConsistency(root, cal).inconsistencies).toEqual([]);
    expect(checkVertexCoordinateInvariant(root.histories).divergences).toEqual([]);

    const applied = applyEditProposal(root, proposal, cal);
    // 純粋な確定の口で、U13 の形状検査に任せず不変条件を守る。
    expect(state(applied, 1600).entry).toBe(state(root, 1600).entry);
    expect(state(applied, 1600).s).toEqual({ lon: 0, lat: 0 });
    expect(state(applied, 1600).d).toEqual({ lon: 4, lat: 0 });
    if (kind === 'line-separated') {
      // 一度畳めない錨で止まった系列は、次の錨でも旧番号のまま。
      expect(state(applied, 2100).entry).toBe(state(root, 2100).entry);
    }
    expect(checkVertexCoordinateInvariant(applied.histories).divergences).toEqual([]);
    expect(reportVertexCarryForward(root, proposal, cal)).toEqual({ anchorCount: 0, firstStart: null });

    const result = createLiveShapeEditBinding({ getRoot: () => root }, UI_COMMAND_LABEL.VertexMove).startProcess(proposal);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error('確定されない');
    const after = result.state;
    expect(state(after, 1100).s).toEqual({ lon: 0, lat: 0 });
    expect(state(after, 1150).ids).toEqual(['d', 'a1', 'a2']);
    expect(state(after, 1600).entry).toBe(state(root, 1600).entry);
    expect(after.snapMarks).toEqual([{ at: T, from: asVertexId('s'), to: asVertexId('d') }]);
    expect(checkConsistency(after, cal).inconsistencies).toEqual([]);
    expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(after))));
    expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('再読込できない');
    const reloaded = manifestToProject(parsed.manifest);
    expect(checkVertexCoordinateInvariant(reloaded.histories).divergences).toEqual([]);
    expect(state(reloaded, 1600).ids).toEqual(state(root, 1600).ids);
    expect(state(reloaded, 1600).s).toEqual({ lon: 0, lat: 0 });
    const undone = result.command.undo(after).state;
    expect(undone).toBe(root);
    expect(result.command.redo(undone).state).toBe(after);
  });

  it('同じ系列でも畳める錨なら、今までどおり共有を引き継ぐ', () => {
    const { root, proposal } = make('ring-control');
    const applied = applyEditProposal(root, proposal, cal);
    expect(state(applied, 1600).ids).toEqual(['d', 'a1', 'a2']);
    expect(state(applied, 1600).s).toBeUndefined();
    expect(state(applied, 1600).d).toEqual({ lon: 4, lat: 0 });
    expect(reportVertexCarryForward(root, proposal, cal)).toEqual({ anchorCount: 1, firstStart: { granularity: 'year', year: 1500 } });
    expect(checkVertexCoordinateInvariant(applied.histories).divergences).toEqual([]);
  });

  it('既に同じ点にある別番号でも、引用の付け替えを引き継ぎ件数に数える', () => {
    const { root, proposal } = make('ring-control', false, true);
    const applied = applyEditProposal(root, proposal, cal);
    expect(state(applied, 1600).ids).toEqual(['d', 'a1', 'a2']);
    expect(state(applied, 1600).s).toBeUndefined();
    expect(state(applied, 1600).d).toEqual({ lon: 0, lat: 0 });
    expect(reportVertexCarryForward(root, proposal, cal)).toEqual({ anchorCount: 1, firstStart: { granularity: 'year', year: 1500 } });
    expect(applied.snapMarks).toEqual([{ at: T, from: asVertexId('s'), to: asVertexId('d') }]);
    expect(checkVertexCoordinateInvariant(applied.histories).divergences).toEqual([]);
  });

  it('後年に別の番号へ動いた角には触らない', () => {
    const { root, proposal } = make('ring-moved');
    const applied = applyEditProposal(root, proposal, cal);
    expect(state(applied, 1600).entry).toBe(state(root, 1600).entry);
    expect(reportVertexCarryForward(root, proposal, cal)).toEqual({ anchorCount: 0, firstStart: null });
    expect(checkVertexCoordinateInvariant(applied.histories).divergences).toEqual([]);
  });

  it('畳めない系列で止めても、別の系列の合法な吸着引継ぎは止めない', () => {
    const { root, proposal } = make('line-separated', true);
    const applied = applyEditProposal(root, proposal, cal);
    expect(state(applied, 1600).entry).toBe(state(root, 1600).entry);
    expect(state(applied, 2100).entry).toBe(state(root, 2100).entry);
    expect(state(applied, 1600, 'C').ids).toEqual(['d', 'c1', 'c2']);
    expect(state(applied, 1600, 'C').s).toBeUndefined();
    expect(checkVertexCoordinateInvariant(applied.histories).divergences).toEqual([]);
    expect(reportVertexCarryForward(root, proposal, cal)).toEqual({ anchorCount: 1, firstStart: { granularity: 'year', year: 1500 } });
  });
});
