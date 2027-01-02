import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createLeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { timePointYear } from '../../domain/time/time-point';
import { checkConsistency, type DomainProject } from '../../domain/persistence/index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory } from '../../domain/persistence/fixtures';
import { beginDrag, constrainSlide, constrainSetSlide, EDIT_TOOL, RELEASE_OUTCOME, type DragSession, type ParentContainment } from '../../domain/editing';
import { PROCESS_STATUS } from '../../domain/consistency';
import { wrapLonDeg } from '../../domain/geo/index';
import { EMPTY_SELECTION, replaceVertices, vertexHit } from '../../domain/selection';
import { getVertex } from '../../domain/vertex';
import type { ScreenPoint } from '../../render';
import { createLiveEditBinding } from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';
import { createEditSessionPort } from './edit-session-adapter';
import { buildEditSnapshot, ringIdForLeafVertex } from './edit-session-snapshot';
import { NO_MODIFIERS } from './ports';
import { createNeighboursQuery } from './slide-snap-neighbours';
import { mountApp } from '../fixtures-app-bench';
import { latestStore } from '../fixtures-store-capture';

vi.mock('../state/store', async (load) =>
  (await import('../fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { vi.restoreAllMocks(); });

const color = createColorInfo(true, '#102030', '#405060', '#708090');
const vertex = (id: string, x: number, y: number) => createVertex(asVertexId(id), createCoordinate(x, y));
const shared = vertex('shared', 2, 10);
function project(shift = 0, options: { readonly sharedEdgeInParent?: boolean; readonly distinctVertex?: boolean } = {}): DomainProject {
  const v = (id: string, x: number, y: number) => vertex(id, wrapLonDeg(x+shift), y);
  const shared = v('shared', 2, 10);
  const bShared = options.distinctVertex === true ? v('B-private', 2, 10) : shared;
  const outerA = [v('a0', 0, 0), v('a1', 20, 0), v('a2', 20, 20), v('a3', 0, 20)];
  const top = v('top', 2, 14), bottom = v('bottom', 2, 6);
  const holeA = [v('ah0', 2, 2), v('ah1', 18, 2), v('ah2', 18, 18), v('ah3', 2, 18), top, shared, bottom];
  const outerB = [bottom, v('b1', 10, 6), v('b2', 10, 14), top, bShared];
  const holeB = options.sharedEdgeInParent === true ? [top, bShared, v('bh2', 4, 11)] : [bShared, v('bh1', 4, 9), v('bh2', 4, 11)];
  const ids = (vs: readonly ReturnType<typeof vertex>[]) => vs.map(v => v.id);
  const leaf = (name: string, outer: readonly ReturnType<typeof vertex>[], hole: readonly ReturnType<typeof vertex>[]) => createLeafFeature(asFeatureId(name), createBasicAttributes(name, 0, 1), color, createShape([
    createTerritoryRing(asRingId(name+'-outer'), ids(outer)),
    createHoleRing(asRingId(name+'-hole'), ids(hole), asRingId(name+'-outer')),
  ]));
  return { settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, histories: [
    singleAnchorHistory('A', [leaf('A', outerA, holeA)], createVertexStore([...outerA, ...holeA]), 0),
    singleAnchorHistory('B', [leaf('B', outerB, holeB)], createVertexStore([...new Map([...outerB, ...holeB].map(v=>[v.id,v])).values()]), 0),
  ], uiSettings: DEFAULT_UI_SETTINGS };
}

describe('B173: 頂点を引くすべての穴の親領域で止める', () => {
  it('Bの穴を掴んでもAの外周より外へ出ない', () => {
    const root = project();
    expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
    const session = beginDrag({ tool: EDIT_TOOL.VertexMove, featureId: asFeatureId('B'), vertexId: shared.id, ringId: asRingId('B-hole') }, shared.coordinate);
    const target = createCoordinate(-4,10);
    const query = createNeighboursQuery({ getRoot:()=>root, getTime:()=>timePointYear(0), snapWorldMargin:()=>0.1 });
    const neighbours = query(target,session);
    const result=constrainSlide({ start:session.start, target, edges:neighbours.edges, candidates:neighbours.candidates, ...(neighbours.containment===undefined?{}:{containment:neighbours.containment}) });
    expect(neighbours.containment?.additional?.map(p=>p.featureId)).toEqual(['A']);
    expect(result.boundaries).toContainEqual(expect.objectContaining({ featureId: 'A', a: createCoordinate(0,20), b: createCoordinate(0,0) }));
    expect(result.position).toEqual(createCoordinate(0,10));
  });
});

const TIME = timePointYear(0);
function frame(root: DomainProject, session: DragSession, target: { lon: number; lat: number }) {
  const query = createNeighboursQuery({ getRoot:()=>root, getTime:()=>TIME, snapWorldMargin:()=>0.1 });
  const n = query(target, session);
  const input = { start: session.start, target, edges: n.edges, candidates: n.candidates,
    ...(n.containment === undefined ? {} : { containment: n.containment }) };
  return { n, result: n.movingSet === undefined ? constrainSlide(input) : constrainSetSlide({ ...input, ...n.movingSet }) };
}

function liveHarness(initial: DomainProject, margin = 0.1, snapDistance = 0) {
  let root = initial;
  const preview: (DragSession | null)[] = [];
  let commits=0;
  const ctx = {getRoot:()=>root, getTime:()=>TIME};
  const binding = createLiveEditBinding({getRoot:()=>root});
  const query = createNeighboursQuery({...ctx, snapWorldMargin:()=>margin});
  const port = createEditSessionPort<DomainProject>({
    screenToWorld: (p:ScreenPoint)=>createCoordinate(p.x,p.y),
    ringIdForVertex: hit=>ringIdForLeafVertex(ctx,hit.featureId,hit.vertexId),
    vertexSelection: ()=>replaceVertices(EMPTY_SELECTION,asFeatureId('B'),new Set([shared.id])),
    anchorTime:()=>TIME,
    startProcessFor: () => (proposal, onFinished) => onFinished(binding.startProcess(proposal)),
    buildSnapshot:session=>buildEditSnapshot(ctx,session),
    onReleased: outcome=>{ if(outcome.kind===RELEASE_OUTCOME.Processed && outcome.result.status===PROCESS_STATUS.Committed){root=outcome.result.state; commits++;} },
    onPreview: p=>preview.push(p),
    worldToScreen: p=>({x:p.lon,y:p.lat}), snapDistancePx:()=>snapDistance,
    neighboursAt:query,
  });
  return {port, preview, root:()=>root, commits:()=>commits};
}

describe('B173: 同じ頂点を使う輪の全入口', () => {
  it('Bの外周を掴んだ場合も（先に見つかる輪）両方の親を見る', () => {
    const root=project();
    const session=beginDrag({tool:EDIT_TOOL.VertexMove,featureId:asFeatureId('B'),vertexId:shared.id,ringId:asRingId('B-outer')},shared.coordinate);
    const { n, result }=frame(root,session,createCoordinate(-4,10));
    expect([n.containment?.featureId,...(n.containment?.additional?.map(p=>p.featureId) ?? [])]).toEqual(['A','B']);
    expect(result.position).toEqual(createCoordinate(0,10));
    expect(frame(root,session,createCoordinate(1,10)).result.position).toEqual(createCoordinate(1,10));
  });

  it('共有辺へ足す頂点は、その辺の両端を引く他方の穴の親でも止まる', () => {
    const root=project();
    const session=beginDrag({tool:EDIT_TOOL.EdgeAdd,featureId:asFeatureId('B'),startVertexId:asVertexId('top'),endVertexId:shared.id,
      ringId:asRingId('B-outer'),newVertexId:asVertexId('new')},createCoordinate(2,12));
    const { n,result }=frame(root,session,createCoordinate(-4,12));
    expect(n.containment?.featureId).toBe('A');
    expect(result.position).toEqual(createCoordinate(0,12));
    expect(frame(root,session,createCoordinate(1,12)).result.position).toEqual(createCoordinate(1,12));
  });

  it('随伴する共有頂点も両方の親領域を満たすまで同一デルタを縮める', () => {
    const root=project();
    const session=beginDrag({tool:EDIT_TOOL.VertexMove,featureId:asFeatureId('B'),vertexId:asVertexId('b1'),ringId:asRingId('B-outer'),companionVertexIds:new Set([shared.id])},createCoordinate(10,6));
    const { n,result }=frame(root,session,createCoordinate(4,6));
    const c=n.movingSet?.companions[0]?.containment;
    expect([c?.featureId,...(c?.additional?.map(p=>p.featureId) ?? [])]).toEqual(['A','B']);
    expect(result.position).toEqual(createCoordinate(8,6));
    expect(frame(root,session,createCoordinate(9,6)).result.position).toEqual(createCoordinate(9,6));
  });

  it('他の地物を読み取らないのはIDが違う場合・親の無い頂点の場合だけ', () => {
    const initial=project();
    const isolated={...initial,histories:initial.histories.filter(h=>h.featureId===asFeatureId('B'))};
    const session=beginDrag({tool:EDIT_TOOL.VertexMove,featureId:asFeatureId('B'),vertexId:shared.id,ringId:asRingId('B-outer')},shared.coordinate);
    let current = initial;
    const query=createNeighboursQuery({getRoot:()=>current,getTime:()=>TIME,snapWorldMargin:()=>0.1});
    expect(query(createCoordinate(-4,10),session).containment?.featureId).toBe('A');
    current = isolated;
    expect(query(createCoordinate(-4,10),session).containment?.featureId).toBe('B');
    expect(query(createCoordinate(-4,10),session).containment?.additional).toBeUndefined();
    const unrelated=beginDrag({tool:EDIT_TOOL.VertexMove,featureId:asFeatureId('B'),vertexId:asVertexId('b1'),ringId:asRingId('B-outer')},createCoordinate(10,6));
    expect(query(createCoordinate(9,6),unrelated).containment).toBeUndefined();
    // 同じ座標でも ID が別なら、他の地物の親輪はこのドラッグの対象にならない。
    current = project(0, { distinctVertex: true });
    const privateDrag = beginDrag({ tool: EDIT_TOOL.VertexMove, featureId: asFeatureId('B'),
      vertexId: asVertexId('B-private'), ringId: asRingId('B-outer') }, shared.coordinate);
    const privateRegion = query(createCoordinate(1,10), privateDrag).containment;
    expect(privateRegion?.featureId).toBe('B');
    expect(privateRegion?.additional).toBeUndefined();
  });

  it('実際の編集の束ね：押す時は外周を掴み、下書きも親の中に留まり、合法な手は確定する', () => {
    const h=liveHarness(project());
    expect(h.port.begin(vertexHit(asFeatureId('B'),shared.id),{x:2,y:10},NO_MODIFIERS)).toBe(true);
    expect(h.preview.at(-1)?.target).toMatchObject({ ringId: asRingId('B-outer') });
    h.port.update({x:-4,y:10});
    expect(h.preview.at(-1)?.preview).toEqual(createCoordinate(0,10));
    h.port.update({x:1,y:10});
    expect(h.preview.at(-1)?.preview).toEqual(createCoordinate(1,10));
    h.port.release({x:1,y:10},true);
    expect(h.commits()).toBe(1);
    expect(getVertex(verticesAt(h.root(),TIME),shared.id)?.coordinate).toEqual(createCoordinate(1,10));
    expect(checkConsistency(h.root(),CAL).inconsistencies).toEqual([]);
  });

  it('滑りで止まった外へ吸着が引き戻さない', () => {
    const initial=project();
    const pin=[vertex('pin',-0.05,10),vertex('pin2',-0.12,10.07),vertex('pin3',-0.12,9.93)];
    const f=createLeafFeature(asFeatureId('pin-feature'),createBasicAttributes('pin',0,1),color,createShape([createTerritoryRing(asRingId('pin-r'),pin.map(v=>v.id))]));
    const root={...initial,histories:[...initial.histories,singleAnchorHistory('pin-feature',[f],createVertexStore(pin),0)]};
    expect(checkConsistency(root,CAL).inconsistencies).toEqual([]);
    const h=liveHarness(root,0.2,0.2);
    expect(h.port.begin(vertexHit(asFeatureId('B'),shared.id),{x:2,y:10},NO_MODIFIERS)).toBe(true);
    h.port.update({x:-0.06,y:10});
    expect(h.preview.at(-1)?.preview).toEqual(createCoordinate(0,10));
    expect(h.preview.at(-1)?.snap).toBeNull();
    h.port.cancel();
    expect(h.commits()).toBe(0);
  });
});

// Set-slide premises are checked independently for each of the parent regions.
it('B173: 既に壊れた親が一つでも、残る親の集合拘束は効く', () => {
  const region = (id:string,left:number,right:number):ParentContainment => {
    const ring=[createCoordinate(left,0),createCoordinate(right,0),createCoordinate(right,10),createCoordinate(left,10)];
    return { featureId:id,polygon:[ring],edges:ring.map((a,i)=>({featureId:id,edgeKey:`${id}-${i}`,a,b:ring[(i+1)%ring.length]!})) };
  };
  const valid=region('valid',0,10), broken=region('broken',30,40);
  const from=createCoordinate(8,5), primaryFrom=createCoordinate(0,0);
  const result=constrainSetSlide({start:primaryFrom,target:createCoordinate(5,0),primaryFrom,edges:[],candidates:[],companions:[{
    vertexId:'s',from,edges:[],candidates:[],containment:{...broken,additional:[valid]},
  }]});
  expect(result.position).toEqual(createCoordinate(2,0));
});

it.each([170, 179])('B173: 継ぎ目にかかる親も同じ周で止める %s', (shift) => {
  const root = project(shift);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  const from = createCoordinate(wrapLonDeg(2 + shift), 10);
  const session = beginDrag({ tool: EDIT_TOOL.VertexMove, featureId: asFeatureId('B'), vertexId: shared.id, ringId: asRingId('B-outer') }, from);
  // Pointer values follow a continuous world turn even when the stored ID is negative.
  expect(frame(root, session, createCoordinate(from.lon - 6, 10)).result.position).toEqual(createCoordinate(from.lon - 2, 10));
  expect(frame(root, session, createCoordinate(from.lon - 1, 10)).result.position).toEqual(createCoordinate(from.lon - 1, 10));
});

it('B173: 複数の親の凹部を通り抜けて反対側の内側へ飛ばさない', () => {
  const ring = (id: string, points: readonly (readonly [number,number])[]): ParentContainment => {
    const p = points.map(([x,y]) => createCoordinate(x,y));
    return {featureId:id,polygon:[p],edges:p.map((a,i)=>({featureId:id,edgeKey:`${id}-${i}`,a,b:p[(i+1)%p.length]!}))};
  };
  const box = ring('outer',[[0,0],[10,0],[10,10],[0,10]]);
  const concave = ring('notch',[[0,0],[10,0],[10,10],[7,10],[7,3],[3,3],[3,10],[0,10]]);
  const result = constrainSlide({start:createCoordinate(2,5),target:createCoordinate(8,5),edges:[],candidates:[],containment:{...box,additional:[concave]}});
  expect(result.position).toEqual(createCoordinate(3,5));
  expect(result.boundaries.map(b=>b.featureId)).toContain('notch');
});

// 動かした頂点は番号が変わることがあるので、B の外周の輪の位置（5 番目）で参照する。
function movedSharedCoord(root: DomainProject, time: ReturnType<typeof timePointYear>) {
  const b = featuresAt(root, time).find(f => f.id === asFeatureId('B'));
  if (b?.kind !== 'leaf') return undefined;
  const ring = b.shape.rings.find(r => r.id === asRingId('B-outer'));
  const id = ring?.vertexIds[4];
  return id === undefined ? undefined : getVertex(verticesAt(root, time), id)?.coordinate;
}

it('B173: Appを描いて共有頂点をドラッグ、合法な移動とUndo/Redoを確認する', async () => {
  const app = await mountApp(latestStore, project());
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(100);
  await app.click('mode-view');
  act(() => {
    const current = app.store.getState();
    current.setActiveFeature(asFeatureId('B'));
  });
  await app.flush();
  await app.click('tool-edit.vertex');
  const hook = (window as unknown as { __E2E__: { screenToWorld(x: number, y: number): { lon: number; lat: number } } }).__E2E__;
  const layer = screen.getByTestId('map-input-layer');
  const measure = () => {
    const origin = hook.screenToWorld(0, 0);
    const right = hook.screenToWorld(100, 0);
    const down = hook.screenToWorld(0, 100);
    return { zoom: 100 / (right.lon - origin.lon),
      x: (2-origin.lon)*100/(right.lon-origin.lon), y: (10-origin.lat)*100/(down.lat-origin.lat) };
  };
  for (let i = 0; i < 15 && measure().zoom < 20; i++) {
    const {x,y} = measure();
    act(() => { fireEvent.wheel(layer, { deltaY: -240, clientX: x, clientY: y }); });
    await app.flush();
  }
  expect(measure().zoom).toBeGreaterThanOrEqual(20);
  const before = app.store.getState().domain;
  const time = app.store.getState().currentTime;
  await app.drag([2,10], [1,12.5]);
  const after = app.store.getState().domain;
  expect(after).not.toBe(before);
  expect(movedSharedCoord(after,time)).toEqual(createCoordinate(1,12.5));
  expect(checkConsistency(after,CAL).inconsistencies).toEqual([]);
  await app.key('z', { ctrlKey: true });
  expect(app.store.getState().domain).toBe(before);
  await app.key('y', { ctrlKey: true });
  expect(app.store.getState().domain).toBe(after);
  await app.key('z', { ctrlKey: true });
  await app.drag([2,10], [-4,10]);
  const result = app.store.getState().domain;
  expect(result).not.toBe(before);
  expect(movedSharedCoord(result, time)).toEqual(createCoordinate(0, 10));
  expect(checkConsistency(result, CAL).inconsistencies).toEqual([]);
  await app.key('z', { ctrlKey: true });
  expect(app.store.getState().domain).toBe(before);
});

it('B173: 親輪自身も足す共有辺を引くとき、残りの固定辺の番号と頂点を保つ', () => {
  // 辺を共有する親輪と穴は画面から作れるとは限らないため、データを直接組み立てる。
  const root = project(0, { sharedEdgeInParent: true });
  const session = beginDrag({ tool: EDIT_TOOL.EdgeAdd, featureId: asFeatureId('B'),
    startVertexId: asVertexId('top'), endVertexId: shared.id, ringId: asRingId('B-hole'), newVertexId: asVertexId('new') },
  createCoordinate(2,12));
  const { n } = frame(root, session, createCoordinate(1,12));
  expect(n.containment?.featureId).toBe('B');
  expect(n.containment?.polygon[0]).toHaveLength(6);
  expect(n.containment?.edges.map(e => e.edgeKey)).toEqual(['parent:B-outer:0','parent:B-outer:1','parent:B-outer:2','parent:B-outer:4']);
  expect(n.containment?.edges.at(-1)).toMatchObject({ a: createCoordinate(2,10), b: createCoordinate(2,6) });
});

// B173 の残り: 単一頂点でも、始点で壊れている親だけを拘束から外し、正しい親は使い続ける。
describe('B173: 既に壊れた親がある単一頂点の下見', () => {
  const region = (id: string, left: number, right: number, shift = 0): ParentContainment => {
    const ring = [createCoordinate(left + shift,0), createCoordinate(right + shift,0),
      createCoordinate(right + shift,10), createCoordinate(left + shift,10)];
    return { featureId:id, polygon:[ring], edges:ring.map((a,i)=>({featureId:id,edgeKey:`${id}-${i}`,a,b:ring[(i+1)%ring.length]!})) };
  };
  it.each([0,170,179].flatMap(shift => [false,true].map(reverse => [shift,reverse] as const)))(
    '経度移動 %i、壊れた親が後ろ %s でも正しい親だけで止める', (shift,reverse) => {
      const from = createCoordinate(8 + shift,5);
      const valid = region('valid',0,10,shift), broken = region('broken',30,40,shift);
      const containment = reverse ? {...valid,additional:[broken]} : {...broken,additional:[valid]};
      const input = { start:from, origin:from, edges:[],candidates:[],containment };
      const legal = constrainSlide({...input,target:createCoordinate(9+shift,5)});
      expect(legal.position).toEqual(createCoordinate(9+shift,5));
      expect(legal.boundaries).toEqual([]);
      const blocked = constrainSlide({...input,target:createCoordinate(13+shift,5)});
      expect(blocked.position).toEqual(createCoordinate(10+shift,5));
      expect(blocked.boundaries.map(b=>b.featureId)).toContain('valid');
      expect(blocked.boundaries.map(b=>b.featureId)).not.toContain('broken');
      expect(constrainSetSlide({...input,target:createCoordinate(13+shift,5),primaryFrom:from,companions:[]}).position).toEqual(blocked.position);
    },
  );
  it('親が全て壊れている場合も、隣面の拘束を捨てない', () => {
    const from=createCoordinate(8,5),broken=region('broken',30,40);
    const neighbour=region('neighbour',10,20);
    const result=constrainSlide({start:from,origin:from,target:createCoordinate(15,5),
      edges:neighbour.edges,candidates:[{featureId:'neighbour',polygon:neighbour.polygon}],containment:broken});
    expect(result.position).toEqual(createCoordinate(10,5));
    expect(result.boundaries.map(b=>b.featureId)).toContain('neighbour');
    expect(constrainSlide({start:from,origin:from,target:createCoordinate(9,5),edges:[],candidates:[],containment:broken}).position).toEqual(createCoordinate(9,5));
  });
  it('押した場所だけが親の外なら記録の頂点を基準に正しい親を保つ', () => {
    const valid=region('valid',0,10),broken=region('broken',30,40);
    const result=constrainSlide({start:createCoordinate(10.1,5),origin:createCoordinate(9,5),
      target:createCoordinate(13,5),edges:[],candidates:[],containment:{...broken,additional:[valid]}});
    expect(result.position).toEqual(createCoordinate(10,5));
  });
  it('丸め幅のわずかに外側にある記録は親を棄権せず、既存の始点補正を保つ', () => {
    const valid=region('valid',0,10),broken=region('broken',30,40);
    const from=createCoordinate(10.0000001,5);
    for(const lon of [9,13]){
      const input={start:from,origin:from,target:createCoordinate(lon,5),edges:[],candidates:[]};
      const baseline=constrainSlide({...input,containment:valid});
      const result=constrainSlide({...input,containment:{...broken,additional:[valid]}});
      // 丸め補正で親の境に戻る規則は、壊れた他の親が無い場合と同じにする。
      expect(result).toEqual(baseline);
      expect(result.position).toEqual(lon===9?createCoordinate(9,5):from);
    }
  });
  it('実際の所有者ごとの親を引く入口で、壊れたAを外してBで止める', () => {
    const v=(id:string,x:number,y:number)=>vertex(id,x,y);
    const s=v('shared',8,5);
    const outerA=[v('a0',30,0),v('a1',40,0),v('a2',40,10),v('a3',30,10)];
    const holeA=[s,v('ah1',7,3),v('ah2',6,5)];
    const outerB=[v('b0',0,0),v('b1',10,0),v('b2',10,10),v('b3',0,10)];
    const holeB=[s,v('bh1',7,4),v('bh2',7,6)];
    const leaf=(id:string,outer:readonly ReturnType<typeof vertex>[],hole:readonly ReturnType<typeof vertex>[]) =>
      createLeafFeature(asFeatureId(id),createBasicAttributes(id,0,1),color,createShape([
        createTerritoryRing(asRingId(id+'-outer'),outer.map(v=>v.id)),
        createHoleRing(asRingId(id+'-hole'),hole.map(v=>v.id),asRingId(id+'-outer')),
      ]));
    const root:DomainProject={settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,uiSettings:DEFAULT_UI_SETTINGS,histories:[
      singleAnchorHistory('A',[leaf('A',outerA,holeA)],createVertexStore([...outerA,...holeA]),0),
      singleAnchorHistory('B',[leaf('B',outerB,holeB)],createVertexStore([...outerB,...holeB]),0),
    ]};
    expect(checkConsistency(root,CAL).inconsistencies.length).toBeGreaterThan(0);
    const session=beginDrag({tool:EDIT_TOOL.VertexMove,featureId:asFeatureId('B'),vertexId:s.id,ringId:asRingId('B-hole')},s.coordinate);
    const {n}=frame(root,session,createCoordinate(13,5));
    expect([n.containment?.featureId,...(n.containment?.additional?.map(p=>p.featureId)??[])].sort()).toEqual(['A','B']);
    const h=liveHarness(root,0.1,0);
    expect(h.port.begin(vertexHit(asFeatureId('B'),s.id),{x:8,y:5},NO_MODIFIERS)).toBe(true);
    h.port.update({x:9,y:5});
    expect(h.preview.at(-1)?.preview).toEqual(createCoordinate(9,5));
    h.port.update({x:13,y:5});
    expect(h.preview.at(-1)?.preview).toEqual(createCoordinate(10,5));
    h.port.cancel();
    expect(h.root()).toBe(root);
    expect(h.commits()).toBe(0);

    // 吸着先での再検査でも、正しい親 B は維持し、壊れた A だけを理由に吸着を破棄しない。
    // 吸着できるのは同じ種類の地物の頂点である。穴の中と親の外に小さな面を置く。
    const pins=[
      [v('inside-pin',7.5,5),v('inside-1',7.4,4.95),v('inside-2',7.4,5.05)],
      [v('outside-pin',10.05,5),v('outside-1',10.15,4.95),v('outside-2',10.15,5.05)],
    ];
    const withPins={...root,histories:[...root.histories,...pins.map(ps=>{
      const name=String(ps[0]!.id);
      const feature=createLeafFeature(asFeatureId(name),createBasicAttributes(name,0,1),color,
        createShape([createTerritoryRing(asRingId(name+'-ring'),ps.map(p=>p.id))]));
      return singleAnchorHistory(name,[feature],createVertexStore(ps),0);
    })]};
    const snap=liveHarness(withPins,0.2,0.2);
    expect(snap.port.begin(vertexHit(asFeatureId('B'),s.id),{x:8,y:5},NO_MODIFIERS)).toBe(true);
    snap.port.update({x:7.6,y:5});
    expect(snap.preview.at(-1)?.preview).toEqual(createCoordinate(7.5,5));
    expect(snap.preview.at(-1)?.snap?.vertexId).toBe(asVertexId('inside-pin'));
    snap.port.cancel();
    expect(snap.root()).toBe(withPins);
    expect(snap.commits()).toBe(0);
    // 壁を横切る入力では、別の面に沿う滑りも働く。親の内側で止め、外の吸着候補だけを比較する。
    const outside=liveHarness(withPins,0.2,0.2);
    expect(outside.port.begin(vertexHit(asFeatureId('B'),s.id),{x:8,y:5},NO_MODIFIERS)).toBe(true);
    outside.port.update({x:9.9,y:5});
    expect(outside.preview.at(-1)?.preview).toEqual(createCoordinate(9.9,5));
    expect(outside.preview.at(-1)?.snap).toBeNull();
    outside.port.cancel();
    expect(outside.root()).toBe(withPins);
    expect(outside.commits()).toBe(0);
  });
});
