import { expect, it } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createEditProposal } from '../../domain/consistency/index';
import { history } from '../../domain/deletion/fixtures';
import { applyEditProposal } from '../../domain/editing/apply-proposal';
import { createLeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { buildEmptyProject } from '../file-ops/save-context';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { resolvedVertexCarryForward } from './aggregate-move';
import { sameLeafCoordinates, sameLeafShape } from '../same-records';

const COLOR = createColorInfo(false, '#112233', '#445566', '#778899');
const v = (id: string, lon: number, lat: number) => createVertex(asVertexId(id), { lon, lat });
const shape = (name: string, points: ReturnType<typeof v>[]) =>
  createLeafFeature(asFeatureId(name), createBasicAttributes(name, 0, 1), COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), points.map((p) => p.id))]));

it('B689: 交点の再採番・輪順・始点・向きだけ変わった輪郭は同じ。小さくても座標差があれば異なる', () => {
  const a = [v('a', 0, 0), v('b', 20, 0), v('c', 20, 20), v('d', 0, 20)];
  const b = [v('x', 20, 20), v('y', 20, 0), v('z', 0, 0), v('w', 0, 20)];
  const aHole = [v('ha', 5, 5), v('hb', 10, 5), v('hc', 10, 10), v('hd', 5, 10)];
  const bHole = [v('hx', 10, 10), v('hy', 10, 5), v('hz', 5, 5), v('hw', 5, 10)];
  const ar = createTerritoryRing(asRingId('a-outer'), a.map(p=>p.id));
  const br = createTerritoryRing(asRingId('b-outer'), b.map(p=>p.id));
  const ah = createHoleRing(asRingId('a-hole'), aHole.map(p=>p.id),ar.id);
  const bh = createHoleRing(asRingId('b-hole'), bHole.map(p=>p.id),br.id);
  const first = createLeafFeature(asFeatureId('a'), createBasicAttributes('a',0,1),COLOR,createShape([ar,ah]));
  const second = createLeafFeature(asFeatureId('a'), createBasicAttributes('a',0,1),COLOR,createShape([bh,br]));
  const aStore = createVertexStore([...a,...aHole]), bStore = createVertexStore([...b,...bHole]);
  expect(sameLeafShape(first,aStore,second,bStore)).toBe(false);
  expect(sameLeafCoordinates(first,aStore,second,bStore)).toBe(true);
  const changed = createVertexStore([...b.map((p,i)=>i===0 ? v(String(p.id),20.0000001,20) : p),...bHole]);
  expect(sameLeafCoordinates(first,aStore,second,changed)).toBe(false);
  expect(sameLeafCoordinates(first,aStore,second,createVertexStore([...b,...bHole.slice(1)]))).toBe(false);
  // 同じ点の列でも穴を飛び地として扱う形なら別の輪郭。
  const changedType = createLeafFeature(asFeatureId('a'), createBasicAttributes('a',0,1),COLOR,
    createShape([br,createTerritoryRing(bh.id,bh.vertexIds)]));
  expect(sameLeafCoordinates(first,aStore,changedType,bStore)).toBe(false);
});

it('座標と入れ子が同じでも、世界を一周する輪かどうかと内側の極が違えば別の輪郭', () => {
  const points = [v('a', 0, 60), v('b', 120, 60), v('c', -120, 60)];
  const store = createVertexStore(points);
  const cap = (side?: 'north' | 'south') => createLeafFeature(asFeatureId('a'), createBasicAttributes('a', 0, 1), COLOR,
    createShape([createTerritoryRing(asRingId('r'), points.map((p) => p.id), undefined, side)]));
  expect(sameLeafCoordinates(cap('north'), store, cap('north'), store)).toBe(true);
  expect(sameLeafCoordinates(cap('north'), store, cap('south'), store)).toBe(false);
  expect(sameLeafCoordinates(cap('north'), store, cap(), store)).toBe(false);
});

it('B689: 座標が同じでも意図した吸着で共有番号が変わった錨は引き続き数える', () => {
  const points = [v('s',0,0),v('a1',-8,-8),v('a2',-8,4)];
  const target = [v('d',0,0),v('d1',8,3),v('d2',8,-3)];
  const a = shape('A',points), d = shape('D',target);
  const root = { ...buildEmptyProject(), histories: [
    history('A',[{year:1000,features:[a],vertices:points},{year:1500,features:[a],vertices:points}]),
    history('D',[{year:1000,features:[d],vertices:target}]),
  ] };
  const at = timePointYear(1150);
  const proposal = createEditProposal(a.id,at,{feature:a,vertices:[points[0]!],
    sharePair:{dragged:points[0]!.id,target:target[0]!.id}});
  const after = applyEditProposal(root,proposal,getCalendar('gregorian'));
  const y = timePointYear(1500);
  const first = featureByIdAt(root,y,a.id), second = featureByIdAt(after,y,a.id);
  if (first?.kind !== 'leaf' || second?.kind !== 'leaf') throw new Error('面がない');
  expect(sameLeafCoordinates(first,verticesAt(root,y),second,verticesAt(after,y))).toBe(true);
  expect(sameLeafShape(first,verticesAt(root,y),second,verticesAt(after,y))).toBe(false);
  expect(resolvedVertexCarryForward(root,after,proposal)).toEqual({from:at,to:y,anchorCount:1});
});
