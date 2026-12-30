// B323: 保存済みの傷を知らせるが、修復や保存の可否は変えない。
import { expect, it } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { history } from '../deletion/fixtures';
import { createLeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { grownFlaw, NO_FLAWS, ringCoordinates, ringFlaws } from '../geometry/ring-flaws';
import { createShape, createTerritoryRing, createHoleRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex } from '../vertex';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { checkConsistency, checkRepairConsistency, detectBrokenTerritoryRings, detectWorldCirclingRings, type DomainProject } from './index';
import { checkBeforeSave } from './pre-save';

type Points = readonly (readonly [number, number])[];
function shape(id: string, points: Points, ring = 'r') {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(id + ':' + i), { lon, lat }));
  const feature = createLeafFeature(asFeatureId(id), createBasicAttributes('領土-' + id, 0, 1),
    createColorInfo(true, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId(ring), vertices.map(v => v.id))]));
  return { features: [feature], vertices };
}
function project(...histories: DomainProject['histories']): DomainProject {
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}
const fold = [[0,0],[20,0],[20,2],[20,19],[20,18],[20,20],[0,20]] as const;
const square = [[0,0],[20,0],[20,20],[0,20]] as const;

it.each([
  ['折り返し', fold, 'self-cross'],
  ['蝶結び', [[0,0],[20,20],[20,0],[0,20]], 'self-cross'],
  ['長さ0', [[0,0],[10,0],[10,0],[10,10],[0,10]], 'zero-length-edge'],
  ['一直線', [[0,0],[10,0],[20,0]], 'no-area'],
  ['自己接触', [[0,0],[10,0],[5,5],[10,10],[0,10],[5,5]], 'self-cross'],
] as const)('%s を通知だけで知らせる', (_name, points, detail) => {
  const p = project(history('A', [{year:0, ...shape('A', points)}]));
  const before = JSON.stringify(p);
  const report = checkConsistency(p, CAL);
  expect(report).toMatchObject({ok:true,inconsistencies:[],notices:[{
    kind:'broken-territory-ring',featureIds:['A'],featureNames:['領土-A'],
    ringId:'r',atTime:timePointYear(0),detail,
  }]});
  expect(checkRepairConsistency(p, CAL)).toEqual({ok:true,inconsistencies:[]});
  expect(checkBeforeSave(p, CAL)).toEqual([]);
  expect(JSON.stringify(p)).toBe(before);
});

it('日付変更線をまたぐ正常な面は、折り返した目盛り上で調べても知らせない', () => {
  const p = project(history('A', [{year:0, ...shape('A', [[170,1],[-170,1],[-170,10],[170,10]])}]));
  expect(checkConsistency(p,CAL)).toEqual({ok:true,inconsistencies:[]});
});

it('同じ輪は最初に壊れた錨の時点で1件。修復した年があっても古い傷を消さない', () => {
  const p = project(history('A', [
    {year:0,...shape('A',square)},
    {year:100,...shape('A',fold)},
    {year:200,...shape('A',fold)},
    {year:300,...shape('A',square)},
  ]));
  expect(checkConsistency(p,CAL).notices).toEqual([{
    kind:'broken-territory-ring',featureIds:['A'],featureNames:['領土-A'],ringId:'r',
    atTime:timePointYear(100),detail:'self-cross',
  }]);
});

it('同じ頂点IDを離れた2か所で引く自己接触も、輪の傷である', () => {
  const v=shape('A',[[0,0],[10,0],[5,5],[10,10],[0,10]]);
  const feature=v.features[0]!;
  const ring=createTerritoryRing(asRingId('r'),[...v.vertices.map(x=>x.id),v.vertices[2]!.id]);
  const p=project(history('A',[{year:0,features:[{...feature,shape:createShape([ring])}],vertices:v.vertices}]));
  expect(detectBrokenTerritoryRings(p.histories,CAL).map(r=>r.detail)).toEqual(['self-cross']);
});

it('同じ輪IDでも別の持ち主は別件、先に見た錨でなく最初の時点を報告する', () => {
  const p=project(history('A',[{year:200,...shape('A',fold)},{year:100,...shape('A',fold)}]),
    history('B',[{year:150,...shape('B',fold)}]));
  expect(detectBrokenTerritoryRings(p.histories,CAL).map(row=>[row.featureIds,row.ringId,row.atTime])).toEqual([
    [['A'],'r',timePointYear(100)],[['B'],'r',timePointYear(150)],
  ]);
});

it('体の欠けた輪から幾何を作らず、参照の修復だけに任せる', () => {
  const v=shape('A',fold);
  const p=project(history('A',[{year:0,features:v.features,vertices:v.vertices.slice(1)}]));
  const report=checkConsistency(p,CAL);
  expect(report.ok).toBe(false);
  expect(report.inconsistencies.some(row=>row.kind==='missing-vertex-reference')).toBe(true);
  expect(detectBrokenTerritoryRings(p.histories,CAL)).toEqual([]);
});

it('B323の領土リングとは穴の輪を区別する（穴の判定は従来の検査のまま）', () => {
  const a=shape('A',square), hole=shape('H',[[2,2],[8,8],[8,2],[2,8]]);
  const feature=a.features[0]!;
  const ring=createHoleRing(asRingId('hole'),hole.vertices.map(v=>v.id),asRingId('r'));
  const p=project(history('A',[{year:0,features:[{...feature,shape:createShape([...feature.shape.rings,ring])}],vertices:[...a.vertices,...hole.vertices]}]));
  expect(detectBrokenTerritoryRings(p.histories,CAL)).toEqual([]);
  const coordinates = ringCoordinates(ring.vertexIds,p.histories[0]!.series.entries[0]!.anchor.snapshot.vertices);
  expect(coordinates).toBeDefined();
  expect(grownFlaw(ringFlaws(coordinates!),NO_FLAWS)).toBe('self-cross');
});

it('穴の中の飛び地も領土リングとして1件を報告する', () => {
  const a=shape('A',square);
  const h=shape('H',[[2,2],[18,2],[18,18],[2,18]]);
  const e=shape('E',[[4,4],[8,8],[8,4],[4,8]]);
  const feature=a.features[0]!;
  const hole=createHoleRing(asRingId('hole'),h.vertices.map(v=>v.id),asRingId('r'));
  const enclave=createTerritoryRing(asRingId('enclave'),e.vertices.map(v=>v.id),hole.id);
  const p=project(history('A',[{year:0,features:[{...feature,shape:createShape([...feature.shape.rings,hole,enclave])}],vertices:[...a.vertices,...h.vertices,...e.vertices]}]));
  expect(detectBrokenTerritoryRings(p.histories,CAL).map(r=>[r.ringId,r.detail])).toEqual([['enclave','self-cross']]);
});

it('保存値の面積が正でも目盛りでつぶれる辺は既存の確定前の検査どおり。別の目盛りを引く小さい面は通す', () => {
  const p=project(history('A',[{year:0,...shape('A',[[0,0],[0.00000001,0],[0,0.00000001]])}]));
  expect(detectBrokenTerritoryRings(p.histories,CAL).map(r=>r.detail)).toEqual(['zero-length-edge']);
  const q=project(history('A',[{year:0,...shape('A',[[0,0],[0.00000011,0],[0,0.00000011]])}]));
  expect(detectBrokenTerritoryRings(q.histories,CAL)).toEqual([]);
});

it('±180で同じ点を連続して引いた辺は、畳まれた値が別でも長さ0になる', () => {
  const p=project(history('A',[{year:0,...shape('A',[[170,0],[180,0],[-180,0],[-170,10],[170,10]])}]));
  expect(detectBrokenTerritoryRings(p.histories,CAL).map(r=>r.detail)).toEqual(['zero-length-edge']);
});

// B660: 極を囲んで世界を一周する輪は、壊れた領土リングとは区別し、地物の名前と年を添えて通知する。
const circling = [[-150,-70],[-90,-65],[-30,-72],[30,-68],[90,-75],[150,-66]] as const;

it.each([
  ['緯度が上下する輪', circling],
  ['緯度がそろった輪', [[-150,-70],[-90,-70],[-30,-70],[30,-70],[90,-70],[150,-70]]],
  ['北極を囲む輪', [[-150,70],[-90,65],[-30,72],[30,68],[90,75],[150,66]]],
  ['下端の行に途中の点が無く、保存の決まりで一周する輪として読まれる形', [[-180,-70],[-90,-70],[0,-70],[90,-70],[179.99999,-70],[179.99999,-90],[-180,-90]]],
] as const)('B660: %s は「世界を一周する輪」として知らせ、壊れた領土リングには数えない', (_name, points) => {
  const p = project(history('A', [{year:1900, ...shape('A', points)}]));
  const before = JSON.stringify(p);
  expect(checkConsistency(p, CAL)).toEqual({ok:true,inconsistencies:[],notices:[{
    kind:'world-circling-ring',featureIds:['A'],featureNames:['領土-A'],ringId:'r',atTime:timePointYear(1900),
  }]});
  expect(detectWorldCirclingRings(p.histories, CAL).map(r=>[r.featureNames,r.atTime])).toEqual([[['領土-A'],timePointYear(1900)]]);
  expect(detectBrokenTerritoryRings(p.histories, CAL)).toEqual([]);
  expect(checkRepairConsistency(p, CAL)).toEqual({ok:true,inconsistencies:[]});
  expect(checkBeforeSave(p, CAL)).toEqual([]);
  expect(JSON.stringify(p)).toBe(before);
});

it.each([
  ['地図の下端まで下ろした面', [[-180,-70],[-90,-70],[0,-70],[90,-70],[179.99999,-70],[179.99999,-90],[90,-90],[0,-90],[-90,-90],[-180,-90]]],
  ['両端が経度 -180 と +180 の面', [[-180,-70],[-90,-70],[0,-70],[90,-70],[180,-70],[180,-90],[90,-90],[0,-90],[-90,-90],[-180,-90]]],
  ['日付変更線をまたぐ面', [[170,1],[-170,1],[-170,10],[170,10]]],
] as const)('B660: %s は一周する輪として知らせない', (_name, points) => {
  const p = project(history('A', [{year:0, ...shape('A', points)}]));
  expect(checkConsistency(p, CAL)).toEqual({ok:true,inconsistencies:[]});
});

it('B660: 一周する輪は、最初にその形になった歴史の錨の年で 1 件。壊れた輪と混ざっても別々に数える', () => {
  const p = project(
    history('A', [{year:0,...shape('A',square)},{year:100,...shape('A',circling)},{year:200,...shape('A',circling)}]),
    history('B', [{year:50,...shape('B',fold)}]),
  );
  expect(detectWorldCirclingRings(p.histories, CAL).map(r=>[r.featureIds,r.atTime])).toEqual([[['A'],timePointYear(100)]]);
  expect(detectBrokenTerritoryRings(p.histories, CAL).map(r=>[r.featureIds,r.detail])).toEqual([[['B'],'self-cross']]);
});
