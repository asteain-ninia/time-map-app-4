import { describe, expect, it, vi } from 'vitest';
import { withName } from '../attributes';
import { createCoordinate } from '../coordinate';
import { fid, history, leafTile } from '../deletion/fixtures';
import { withAttributes } from '../feature';
import { asVertexId } from '../ids';
import { timePointYear } from '../time/time-point';
import { createVertex } from '../vertex';
import { checkConsistency, checkRepairConsistency, INCONSISTENCY } from './consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { isParsed, manifestToProject, parseManifest, serialize, type DomainProject } from './index';

const projectOf = (histories: DomainProject['histories']): DomainProject => ({
  histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});
function reopen(project: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(project))));
  if (!isParsed(parsed)) throw new Error('試験材料の読み込みに失敗しました');
  return manifestToProject(parsed.manifest);
}
const name = (tile: ReturnType<typeof leafTile>, value: string) =>
  withAttributes(tile.feature, withName(tile.feature.attributes, value));

describe('B227: 同一の形の正常な検査だけを再利用する', () => {
  it('最初の正常な断面を覚えても、座標だけ変わる年と欠落する錨、異常の改名、復元を見落とさない', () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
    const shared = a.vertices[1]!;
    const missing = a.vertices[2]!;
    const normal = b.vertices.map(v => createVertex(v.id, createCoordinate(v.coordinate.lon, v.coordinate.lat)));
    const changed = normal.map(v => v.id === shared.id ? createVertex(v.id, createCoordinate(10, -1)) : v);
    const p = reopen(projectOf([
      history('a', [
        {year:0,end:20,features:[name(a,'A first')],vertices:a.vertices},
        {year:20,end:40,features:[name(a,'A missing')],vertices:a.vertices.filter(v => v.id !== missing.id)},
        {year:40,features:[name(a,'A restored')],vertices:a.vertices},
      ]),
      history('b', [
        {year:0,end:10,features:[name(b,'B first')],vertices:normal},
        {year:10,end:20,features:[name(b,'B renamed')],vertices:normal},
        {year:20,end:30,features:[name(b,'B changed')],vertices:changed},
        {year:30,end:40,features:[name(b,'B changed renamed')],vertices:changed},
        {year:40,features:[name(b,'B restored')],vertices:normal},
      ]),
    ]));
    const rows = checkRepairConsistency(p,CAL).inconsistencies;
    const targets = rows.filter(r => r.kind === INCONSISTENCY.MissingVertexReference || r.kind === INCONSISTENCY.VertexCoordinateDivergence);
    expect(targets).toEqual([
      {kind:INCONSISTENCY.MissingVertexReference,featureIds:[fid('a')],featureNames:['A missing'],atTime:timePointYear(20),detail:'missing:'+missing.id,missingVertexIds:[missing.id]},
      {kind:INCONSISTENCY.VertexCoordinateDivergence,featureIds:[fid('a'),fid('b')],featureNames:['A missing','B changed'],atTime:timePointYear(20),detail:'vertex:'+shared.id},
      {kind:INCONSISTENCY.MissingVertexReference,featureIds:[fid('a')],featureNames:['A missing'],atTime:timePointYear(30),detail:'missing:'+missing.id,missingVertexIds:[missing.id]},
      {kind:INCONSISTENCY.VertexCoordinateDivergence,featureIds:[fid('a'),fid('b')],featureNames:['A missing','B changed renamed'],atTime:timePointYear(30),detail:'vertex:'+shared.id},
    ]);
    expect(checkConsistency(p,CAL).inconsistencies).toEqual(rows);
  });

  it('参照されない頂点も、最初の体との食い違いを発見順で報せる。格子内の揺れは正常のまま', () => {
    const a=leafTile('a',0,0,2,2), b=leafTile('b',10,0,2,2), c=leafTile('c',20,0,2,2);
    const u=asVertexId('unused : u'), v=asVertexId('unused , v');
    const body=(id:typeof u, lon:number)=>createVertex(id,createCoordinate(lon,50));
    const p=reopen(projectOf([
      history('a',[{year:0,features:[a.feature],vertices:[...a.vertices,body(u,0),body(v,0)]}]),
      history('b',[
        {year:0,end:10,features:[b.feature],vertices:[...b.vertices,body(v,1e-9),body(u,-1e-9)]},
        {year:10,end:20,features:[name(b,'new b')],vertices:[...b.vertices,body(v,1),body(u,2)]},
        {year:20,features:[name(b,'restored b')],vertices:[...b.vertices,body(v,0),body(u,0)]},
      ]),
      history('c',[
        {year:0,end:10,features:[c.feature],vertices:[...c.vertices,body(u,0),body(v,0)]},
        {year:10,end:20,features:[c.feature],vertices:[...c.vertices,body(u,3),body(v,4)]},
        {year:20,features:[c.feature],vertices:[...c.vertices,body(u,0),body(v,0)]},
      ]),
    ]));
    expect(checkRepairConsistency(p,CAL).inconsistencies.filter(r=>r.kind===INCONSISTENCY.VertexCoordinateDivergence)).toEqual([
      {kind:INCONSISTENCY.VertexCoordinateDivergence,featureIds:[],featureNames:[],atTime:timePointYear(10),detail:'vertex:'+v},
      {kind:INCONSISTENCY.VertexCoordinateDivergence,featureIds:[],featureNames:[],atTime:timePointYear(10),detail:'vertex:'+u},
    ]);
  });

  it('改名だけの24断面で正常な錨の頂点の有無を繰り返し照会しない', () => {
    const a=leafTile('a',0,0,2,2), b=leafTile('b',10,0,2,2);
    const root=reopen(projectOf([
      history('a',[{year:0,features:[a.feature],vertices:a.vertices}]),
      history('b',Array.from({length:24},(_,i)=>({year:i,...(i===23?{}:{end:i+1}),features:[name(b,'name '+String(i))],vertices:b.vertices}))),
    ]));
    const store=root.histories[0]!.series.entries[0]!.anchor.snapshot.vertices.byId;
    const spy=vi.spyOn(store,'has');
    const valueReads=vi.spyOn(store,'values');
    try {
      expect(checkRepairConsistency(root,CAL).inconsistencies).toEqual([]);
      expect(spy.mock.calls.length).toBeLessThan(12);
      expect(valueReads.mock.calls.length).toBeLessThan(12);
    } finally {spy.mockRestore();valueReads.mockRestore();}
  });

  it('形の番号が変わる年の重なりを報告し、同じ形で名前だけ変わった年も現在の名で報告する', () => {
    const a = leafTile('a', 0, 0, 4, 4);
    const b = leafTile('b', 8, 0, 4, 4);
    const moved = b.vertices.map(v => createVertex(v.id, createCoordinate(v.coordinate.lon - 6, v.coordinate.lat)));
    const p = reopen(projectOf([
      history('a',[{year:0,features:[name(a,'A')],vertices:a.vertices}]),
      history('b',[
        {year:0,end:10,features:[name(b,'B far')],vertices:b.vertices},
        {year:10,end:20,features:[name(b,'B near')],vertices:moved},
        {year:20,end:30,features:[name(b,'B renamed')],vertices:moved},
        {year:30,features:[name(b,'B restored')],vertices:b.vertices},
      ]),
    ]));
    expect(checkRepairConsistency(p,CAL).inconsistencies).toEqual([
      ...[INCONSISTENCY.TerminalExclusion,INCONSISTENCY.AnchorSpatialOverlap].map((kind,i)=>({
        kind,featureIds:[fid('a'),fid('b')],featureNames:['A','B near'],atTime:timePointYear(10),
        detail:i===0?'positive-area-overlap':'same-time-spatial-conflict',
      })),
      ...[INCONSISTENCY.TerminalExclusion,INCONSISTENCY.AnchorSpatialOverlap].map((kind,i)=>({
        kind,featureIds:[fid('a'),fid('b')],featureNames:['A','B renamed'],atTime:timePointYear(20),
        detail:i===0?'positive-area-overlap':'same-time-spatial-conflict',
      })),
    ]);
  });
});
