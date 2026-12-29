// #654 再審査3件の指定材料。保存・再読込後の輪そのものを読む。
import { expect, it } from 'vitest';
import type { LeafFeature } from '../../domain/feature';
import { createCoordinate } from '../../domain/coordinate';
import { PROCESS_STATUS } from '../../domain/consistency';
import { serialize } from '../../domain/persistence';
import { executeSplit, ISLAND_PLACE } from '../../domain/knife/index';
import { locateInWorldArea } from '../../domain/world-ring/world-ring';
import { sameWorldLand, worldAreaOfPlanar, worldOverlapDeg2 } from '../../domain/world-ring/world-land';
import { POINT_LOCATION } from '../../domain/geometry';
import { F, Y, issues, preSave, project, reopen } from '../fixtures-vanish-shape';
import { box, face, landAt, N, oneYear, type LonLat } from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { beginSplit, lineOf } from './fixtures-split';

const points = (root: ReturnType<typeof project>, id: string) => {
  const f = featureByIdAt(root, Y(1000), F(id)) as LeafFeature;
  const store = verticesAt(root, Y(1000));
  return f.shape.rings.map((ring) => ({
    kind: ring.kind, side: ring.circlingSide ?? null,
    points: ring.vertexIds.map((v) => {
      const { lon, lat } = store.byId.get(v)!.coordinate;
      return [lon, lat] as const;
    }),
  }));
};
// 輪は始点の違いだけを許し、頂点の順序や数は同じかを読む。
const cycle = (p: readonly LonLat[]): string => p.map((_, i) => JSON.stringify([...p.slice(i), ...p.slice(0, i)])).sort()[0]!;
const cut = (w: number, s: number, e: number, n: number): readonly LonLat[] => box(w, s, e, n).at;
function commit(root: ReturnType<typeof project>, line: readonly LonLat[], places?: ReadonlyMap<number, typeof ISLAND_PLACE[keyof typeof ISLAND_PLACE]>) {
  const first=beginSplit(root,'A',line,{closed:true,inherit:1,...(places === undefined ? {} : {places})}).first;
  expect(first.status).toBe(PROCESS_STATUS.Committed);
  if(first.status!==PROCESS_STATUS.Committed)throw Error(first.status);
  const undone=first.command.undo(first.state).state;
  expect(serialize(undone)).toEqual(serialize(root));
  expect(serialize(first.command.redo(undone).state)).toEqual(serialize(first.state));
  const after=reopen(first.state);
  expect([issues(after), preSave(after)]).toEqual([[],[]]);
  return after;
}

it('STOP1: 片端だけ接する島の穴の3頂点をそのまま保つ',()=>{
  const hole={at:[[20,0],[20.0000002,8],[23,6]] as const};
  const root=project([oneYear(face('A',box(20,0,24,20),[hole],[box(0,0,20,20)]))]);
  const after=commit(root,cut(10,-1,20,4));
  const rings=['A','NEW1'].flatMap(id=>points(after,id));
  const lakes=rings.filter(r=>r.kind==='hole');
  expect(lakes).toHaveLength(1);
  expect(cycle(lakes[0]!.points)).toEqual(cycle(hole.at));
});

it.each([19.9999998,19.9999999])('STOP2: 近くの穴の切り口を共有辺に渡さない x=%s',east=>{
  const f=face('A',box(0,0,20,20),[box(15,2,19.9999998,8)],[box(20,0,24,20)]);
  const root=project([oneYear(f)]);
  const line=cut(12,3,east,6);
  const result=executeSplit(f.feature,verticesAt(root,Y(1000)),lineOf(line,true));
  if(result?.outlines?.islands.length){
    const ix=result.outlines.islands.findIndex(({whole})=>whole.area.some(poly=>poly[0]!.some(p=>p.lon===24)));
    expect(ix).toBeGreaterThanOrEqual(0);
    const moved=commit(root,line,new Map([[ix,ISLAND_PLACE.New]]));
    const rings=points(moved,'NEW1'), island=rings.find(r=>r.points.some(p=>p[0]===24));
    expect(cycle(island!.points)).toBe(cycle(box(20,0,24,20).at));
    expect(locateInWorldArea(createCoordinate(19.9999999,10),landAt(moved,'NEW1')!)).toBe(POINT_LOCATION.Outside);
  }
  const after=commit(root,line);
  const rings=['A','NEW1'].flatMap(id=>points(after,id));
  const expectedHole: LonLat[] = [[12,3],[12,6],[15,6],[15,8],[19.9999998,8],[19.9999998,6],
    ...(east === 19.9999999 ? [[east,6],[east,3]] as const : []),
    [19.9999998,3],[19.9999998,2],[15,2],[15,3]];
  const hole = rings.find((ring) => ring.kind === 'hole');
  expect(cycle(hole!.points)).toBe(cycle(expectedHole));
  expect(sameWorldLand([...landAt(after,'A')!,...landAt(after,'NEW1')!],landAt(root,'A')!)).toBe(true);
});

it.each([
  ['closed north',cut(5,20,15,40)],
  ['round',[[0,30],[10,20],[120,30],[240,30]] as const],
  ['closed south',cut(5,5,15,20)],
] as const)('STOP3: 2頂点の一周輪の共有辺でも分割できる %s',(_kind,line)=>{
  const root=project([oneYear(face('A',{at:[[0,20],[20,20]],side:N},[],[box(0,0,20,20)]))]);
  const after=commit(root,line);
  expect(sameWorldLand([...landAt(after,'A')!,...landAt(after,'NEW1')!],landAt(root,'A')!)).toBe(true);
  expect(verticesAt(after, Y(1000)).byId.size).toBe(9); // masterの保存後の頂点数
});

it('片端で触れるだけの島に本土の切り口を渡さない', () => {
  const island = { at: [[20,0],[24,0],[24,20],[20.0000002,20]] as const };
  const root = project([oneYear(face('A', box(0,0,20,20), [], [island]))]);
  const result = executeSplit(featureByIdAt(root, Y(1000), F('A'))!, verticesAt(root,Y(1000)), lineOf(cut(10,-1,20,4),true))!;
  const ix=result.outlines!.islands.findIndex(({ whole }) => whole.area.some(poly => poly[0]!.some(p=>p.lon===24)));
  expect(ix).toBeGreaterThanOrEqual(0);
  const after = commit(root,cut(10,-1,20,4),new Map([[ix,ISLAND_PLACE.New]]));
  const moved = points(after,'NEW1').find(r=>r.points.some(p=>p[0]===24))!;
  expect(cycle(moved.points)).toBe(cycle(island.at));
});

it('点で触れる別地物の輪も切り口で曲げない', () => {
  const other = { at: [[20, 0], [24, 0], [24, 20], [20.0000002, 20]] as const };
  const root = project([
    oneYear(face('A', box(0, 0, 20, 20), [], [box(-10, 2, -5, 6)])),
    oneYear(face('B', other)),
  ]);
  const recordedBefore = root.histories.find(({ featureId }) => featureId === F('B'));
  const after = commit(root, cut(10, -1, 20, 4));
  expect(after.histories.find(({ featureId }) => featureId === F('B'))).toEqual(recordedBefore);
  expect(cycle(points(after, 'B')[0]!.points)).toBe(cycle(other.at));
  expect(landAt(after, 'B')).toEqual(landAt(root, 'B'));
});

// master 9cb3b04f9 で同一の実確定を行ったときの頂点数（隣の地物を含む）。
// 隣は共有辺、片端で接する、2目盛り離れる順に0,1,2個増える。
// 外周を1本へ組み直すmasterと外周を保つ候補では、輪の参照回数でなく頂点実体の数を比べる。
const relations = ['edge', 'point', 'gap'] as const;
const masterVertexCounts = [[12, 13, 15], [13, 14, 17], [14, 15, 17]] as const;

it.each([0, 160, -160])('共有辺・点接触・2目盛り離れた飛び地と穴と隣（経度移動 %i 度）', (shift) => {
  for (const [i, islandRelation] of relations.entries()) {
    for (const [j, holeRelation] of relations.entries()) {
      for (const [k, neighbourRelation] of relations.entries()) {
        const key = `${islandRelation}/${holeRelation}/${neighbourRelation}`;
        const w = 20 + (islandRelation === 'gap' ? 2e-7 : 0);
        const top = w + (islandRelation === 'point' ? 2e-7 : 0);
        const ring = (pts: readonly LonLat[]) => ({ at: pts.map(([x, y]) => [x + shift, y] as const) });
        const island = ring([[w, 0], [24, 0], [24, 20], [top, 20]]);
        const hole = holeRelation === 'edge'
          ? ring([[w, 0], [top, 20], [23, 6]])
          : holeRelation === 'point'
            ? ring([[w, 0], [w + 3e-7, 8], [23, 6]])
            : ring([[w + 2e-7, 2], [22, 2], [22, 8], [w + 2e-7, 8]]);
        const n = 24 + (neighbourRelation === 'gap' ? 2e-7 : 0);
        const nt = n + (neighbourRelation === 'point' ? 2e-7 : 0);
        const root = project([
          oneYear(face('A', island, [hole], [box(shift, 0, 20 + shift, 20)])),
          oneYear(face('B', ring([[n, 0], [28, 0], [28, 20], [nt, 20]]))),
        ]);
        const line = cut(10 + shift, -1, 20 + shift, 4);
        const result = executeSplit(featureByIdAt(root, Y(1000), F('A'))!, verticesAt(root, Y(1000)), lineOf(line, true))!;
        const ix = result.outlines?.islands.findIndex(({ whole }) =>
          whole.world !== undefined
            ? locateInWorldArea(createCoordinate(23.5 + shift, 15), whole.world) === POINT_LOCATION.Inside
            : locateInWorldArea(createCoordinate(23.5 + shift, 15), worldAreaOfPlanar(whole.area)) === POINT_LOCATION.Inside) ?? -1;
        // 旧PRでも、この近接穴18条件では組み直した2片だけになり個別選択は出ない。既定で島を残す。
        // 将来個別選択が可能になれば明示して残す。
        if (ix < 0) expect(holeRelation === 'gap' && islandRelation !== 'gap', key).toBe(true);
        const after = commit(root, line, ix < 0 ? undefined : new Map([[ix, ISLAND_PLACE.Keep]]));
        const [a, b, neighbour] = ['A', 'NEW1', 'B'].map((id) => landAt(after, id)!);
        const expectedNew = worldAreaOfPlanar([[box(10 + shift, 0, 20 + shift, 4).at.map((p) => createCoordinate(...p))]]);
        expect(sameWorldLand(b!, expectedNew), key).toBe(true);
        expect(sameWorldLand([...a!, ...b!], landAt(root, 'A')!), key).toBe(true);
        expect(sameWorldLand(neighbour!, landAt(root, 'B')!), key).toBe(true);
        expect(worldOverlapDeg2(a!, b!), key).toBe(0);
        expect(verticesAt(after, Y(1000)).byId.size, key).toBe(masterVertexCounts[i]![j]! + k);
      }
    }
  }
});
