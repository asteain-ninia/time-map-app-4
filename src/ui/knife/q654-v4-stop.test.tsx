// #654 再審査3件の指定材料。保存・再読込後の輪そのものを読む。
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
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

// c1e962d2 の実確定・再読込みの保存内容。接する土地を別々に切り直すことはしない。
const master: Readonly<Record<string,string>> = {
  "point": "63e535e8d5ea5a42764c6435ac706fcf27e6c662d62f2532d42265b165565292",
  "0/edge/edge/edge": "422870efaaf78d46ee51fe035580abef9ee59d99ecee5b1d9d17a0524a5f642f",
  "0/edge/edge/point": "3d4fdd51a0c90aede0973369e70ad1ad2b6f09ce5b96fa1359d0cda33a59f061",
  "0/edge/edge/gap": "c209d306e36c253b94cf90ea91ed428228e419a0fac2611c9dd78b2ec1d7d372",
  "0/edge/point/edge": "9a24fb317a034ada44a041805f731af795c3dbbfd29cf2d03fda16bfbebd158a",
  "0/edge/point/point": "04231b7b50cfb7dd8dd24be60e0362cb5a0269b3a86f6d0f03cca65ff18c2fc7",
  "0/edge/point/gap": "f2bd1dde630dd673d3200f540e03ff48cc66dc0c643192563a0a384befd4e8f7",
  "0/edge/gap/edge": "54cf982d200cb583cc140ee3ce3a3920280f9e5fd99cd19e1ea2a4c8659a3bba",
  "0/edge/gap/point": "45cb4e30843ee921c59187df946b408f516c284857550a2fb68baae1d430d34d",
  "0/edge/gap/gap": "f4e159a06503c0f46123f2e1902d397fc415492f7b981f63cbc126010113f290",
  "0/point/edge/edge": "cd587cbfca03da9a77a4706c02a25727edf3f9544da4cb1e689f5bacdfc6fc45",
  "0/point/edge/point": "253eb3d7697a188b5c202ac032a8477bfe6f0534797696243e908ebe0ef3bf14",
  "0/point/edge/gap": "5c3e3e1e25df18d7af2330aa8a445ef3ce2b6242fdd79cc65875c7d34a078db9",
  "0/point/point/edge": "a24e464c899f725e10c2212e985aec65f36cb00d23b6f7246e192eb43c83ed59",
  "0/point/point/point": "57385a820fa08efccd858d32b971d7da932157ebfd6574d372080333b5ab8455",
  "0/point/point/gap": "88faab74c81c3b2c6b998924b24ba5bdf133829bf49111c73bcd9bc9b53227e1",
  "0/point/gap/edge": "b166bf2389a865a0513eb1381b911d6303ccbe173ee52a51111aaed95f64503d",
  "0/point/gap/point": "93b60a634baa40d22f4b5a1cb8e7e58753ecf279d3c4f4f61c0a9fb3dc68fb7a",
  "0/point/gap/gap": "5f91abad2f52aab7fadeab77c6630f73f6efcc544b1712e208117999b016687d",
  "0/gap/edge/edge": "6a912048c504640049dd144be78df6acd3e7c9289b1162f0ebdb80f10de64ca1",
  "0/gap/edge/point": "b866d1ea4277fdb5713f0cd33ce3f9651220d7b44352a464a4270a0dc3424c45",
  "0/gap/edge/gap": "f6d808a0a109f40d2963b9192a373272257d7e4a63a3155c93af52df358dd4b4",
  "0/gap/point/edge": "2fcd80d621d0e51d3fb847eee48e91bb0ec2991bcf8e30da5e80448181158894",
  "0/gap/point/point": "045328f0caf5ee6e6ba6561173e62ae736eafda1587623b7e1abea95174f1c64",
  "0/gap/point/gap": "0e7bba2a2f5aee672dc8ed18ae7e1ba2fe94d424dad272073fe41b2acaa9a5a2",
  "0/gap/gap/edge": "6d68d1c3158fc6986418193cf3d36a3efc50b58bf44e48c56d224d53064c7d1b",
  "0/gap/gap/point": "d18142fa422b45b7c5c37f170c1f4d8aafefd94671baf6087b85a43538294020",
  "0/gap/gap/gap": "adadbaaff8e7de107a62c6336468365abfb8aac719c563e9b29cb7ef4f8ce6a7",
  "160/edge/edge/edge": "e98aeb8d5cf5ae34a345ab12789676cd50126ad67550d01aa7c1eff72e3ef98d",
  "160/edge/edge/point": "a15538e1d8e39df19deb19b763c165864304c70512321baa52ab12d7544e942b",
  "160/edge/edge/gap": "d8ca6363e5355726a40b22f572729e2aaeef466ccbcebe597d8d5b477f3eb108",
  "160/edge/point/edge": "9cf73b190fb838873034c5ed099c6def9d3838a301db754e54588570f4bbd082",
  "160/edge/point/point": "e953987b0ae20765f00ce8242839e56028699e64f4d702c5206db04b5df8a8da",
  "160/edge/point/gap": "37a2172495ce84d57ceb901a79aa2f95c9f0c54610ddd87777afcd3b6c02790d",
  "160/edge/gap/edge": "cc3a0c2ff80e2e371a924223a0fff46462f23c458c5057092fda14a1f27d8ed4",
  "160/edge/gap/point": "0e2affc3cfd049dd1faa97d68e96c42df3ba5aa2f22a043d4871aae27b59f565",
  "160/edge/gap/gap": "786b3c7b59a9043a645e4ccc0a1909262d7386eb8071d2e329d9b905ed935832",
  "160/point/edge/edge": "ceb044fc7f12e4dd88d5cd5ea6f6edcade4302c6f45ac751b2a1a287d963ba19",
  "160/point/edge/point": "961d3d6e5e919283725faed02803d46be8c0c5ec3629089f5f77d329649ed7ad",
  "160/point/edge/gap": "4136c7453bd7368a955ce1fcd05cbc6e45bf4af92cda0d5cb2a245ff7ede35a2",
  "160/point/point/edge": "e37aaa3640602ede710f3e49166a33b09a2de68eb7629137f28828e778e5bbb0",
  "160/point/point/point": "a2ba6b671e90ba1fc1691b40ee86bb37a04a577f80e03913b70d346d774caf3f",
  "160/point/point/gap": "133d123522d8e40c7a3ba0569106a5eface8af1fc9c184bf6f5640b4fec25380",
  "160/point/gap/edge": "7f2f0cd8c82afd9b278d252fa088829d46a24d985e204cc6a47cd8c722a8a6b3",
  "160/point/gap/point": "98545c9b93a02c82f5b0ed77b1040b91be3e681cb276df8a6d87dec490a62505",
  "160/point/gap/gap": "f694ef807e7241023c12dc646a7de463ae0195e8a51e0b73e0ef807649ef2ff3",
  "160/gap/edge/edge": "ea8d363a5617c3b7aa3445a058ef781b89de34f5b9840724c675d4881f7c20b5",
  "160/gap/edge/point": "31f572f0ecfa5ddb9e37ab06c3efbf4523ab5db182a63baa9c4b3a4e3750a57c",
  "160/gap/edge/gap": "5316a66c60737e3df97c2b12d9c6a7aa15d40fb2cf0ba32a1073552f6a312a0d",
  "160/gap/point/edge": "460b427043b0f82b75e255ff4189b543ee6c6d2755eb66ab2edfe4698362ebc4",
  "160/gap/point/point": "77261d05c9c99bdaebe487f9b95d770d82e0a04a7cd9982b336bd9c7192c2082",
  "160/gap/point/gap": "b80759539a518e2a99aaa930acffa8a40d640321eb0c6e94e9e211de81ebc6c3",
  "160/gap/gap/edge": "57f9182f72fcdcb08530d007c6d0a2358fcdaba25440dbaea6a9a909332982ef",
  "160/gap/gap/point": "f0890e6c2537ecd93d74f9f47122ac1a71a2fd6dcba031c8951b9140dbf66ab2",
  "160/gap/gap/gap": "322aff7ec13108f30556ed3dc054980decef14c0a1364097a00dc0e1558943ca",
  "-160/edge/edge/edge": "e5ac2035342cc6538cfb4e4c3e503d7e84f1cd229d8f43f9c88cd247402ccf38",
  "-160/edge/edge/point": "c34aa246066319fc71c7fb1b633dfc8ff296a2093d5a107a84cd1e19735dbf31",
  "-160/edge/edge/gap": "1f3aa0607af2cecea35cab44ddc71f67c82b89884516bdec7b5a5d98cf0a2a1c",
  "-160/edge/point/edge": "9476f15e4c361c80bff89fd151b840ea00b9304538c5fa2403ea56c01160da5a",
  "-160/edge/point/point": "70ad6a1b4f807a2d21ca91f36b65aadec50e71b6e9ef095a24cefb367a92f9d2",
  "-160/edge/point/gap": "1377f00d84bae7e0762f255259e43fe19230c627d73e8bce6c97a22834d53064",
  "-160/edge/gap/edge": "582f5ef48a78e3bb1a88b3e58b72cc2158993ec1348cf6413f88d769ddcfa8bd",
  "-160/edge/gap/point": "074c3cc2301e382f18c9706e30fd0ab85b8c6834658d03fa7a71b1bcf883d3c1",
  "-160/edge/gap/gap": "adb9ae1d828093567db369633f9ffc2c296d34ad3584a4abfe36f5ffd52b35d5",
  "-160/point/edge/edge": "9290d8830d22d9cbdcbe866d1d12ee7f7a32c5b3eb0f7b46b4d0a55c4ae38bd7",
  "-160/point/edge/point": "68abcb93eee42816a1d2fd9b777592713aba108ef900de82af7441143a5b7846",
  "-160/point/edge/gap": "63ce9c85fec7b0174d87aeb7a96a745607e419bc47869bc68636a7778121da49",
  "-160/point/point/edge": "7fce63f8d29c2520a982254dcf0050c0a9d712056c2dd1e9d37edd7ff83e84dc",
  "-160/point/point/point": "2efbc8b5e18cd06ac10951a9f630f5a984b16ed4f53747f07e65c03116710b8e",
  "-160/point/point/gap": "0d5395f9501e17a8f9bb0a72d684e9f395ede4935e1e9bf5a1d9eec180da51ec",
  "-160/point/gap/edge": "84e4b20bbcd41f1d213f49d2f6756a492d24253318457e46aced229446027179",
  "-160/point/gap/point": "73de7a58c2deea347502f2f32f2d1340ce663eb50a36441f27aaa9a5eb873fbc",
  "-160/point/gap/gap": "1bd3c6c73eb13d635f877ae3457e589f8f305dd7b62b2010d0722bfe3a51bc32",
  "-160/gap/edge/edge": "93618d0245c12d818f93715a8555f5c3eeeaff77c6f76def85caac36cd11c5f6",
  "-160/gap/edge/point": "e3e7ad71b3614bbf4a3eed84d98a69a6ee6c6c9f79ac2d21d1e491bdd1d92fc2",
  "-160/gap/edge/gap": "0ab9e27a78964575d30537314c29d5c2ae30ca9ac5fdb1532e2bbecd692c0cf1",
  "-160/gap/point/edge": "0ac84c563582f00c07afd0f06d9bca008bca926738c222596010161a8516744a",
  "-160/gap/point/point": "a63105a8e96b689bc442475e4c20d56dd427055d4f43bd117456201e6600227b",
  "-160/gap/point/gap": "bc174a91bc98562ebd52674e9ab2bffdec5394de7c45c4b205c20861d47a39e6",
  "-160/gap/gap/edge": "652ef726513f235821a28ddf1f60221c5ba5d10098c18f5c2450a034f166cd2f",
  "-160/gap/gap/point": "1b50ea6bd16adbb1379896749d2e9ffa54258711a19e7a41dbb544891a08872a",
  "-160/gap/gap/gap": "1a4c98092931178d6d16d8c7141de428b346849b510af26a767f6659281d6e42",
};
const savedHash=(root: ReturnType<typeof project>) => createHash('sha256').update(JSON.stringify(serialize(root))).digest('hex');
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
  expect(result.outlines?.islands ?? []).toHaveLength(0);
  const after = commit(root,cut(10,-1,20,4));
  expect(savedHash(after)).toBe(master.point);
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
        // 刃が島の角または辺に触れるときは選択できない。離れていても演算結果と一意に対応しなければ選択しない。
        if (islandRelation !== 'gap') expect(ix, key).toBe(-1);
        const after = commit(root, line);
        expect(savedHash(after), key).toBe(master[`${shift}/${key}`]);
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
