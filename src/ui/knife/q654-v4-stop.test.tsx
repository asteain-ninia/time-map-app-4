// 接する島・穴・一周する輪の共有辺を分割し、保存・再読込後の輪そのものを読む。
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { LeafFeature } from '../../domain/feature';
import { createCoordinate } from '../../domain/coordinate';
import { PROCESS_STATUS } from '../../domain/consistency';
import { serialize } from '../../domain/persistence';
import { prepareSplit, ISLAND_PLACE } from '../../domain/knife/index';
import { locateInWorldArea } from '../../domain/world-ring/world-ring';
import { sameWorldLand, worldAreaOfPlanar, worldOverlapDeg2 } from '../../domain/world-ring/world-land';
import { POINT_LOCATION } from '../../domain/geometry';
import { F, Y, issues, preSave, project, reopen } from '../fixtures-vanish-shape';
import { box, face, landAt, N, oneYear, type LonLat } from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { beginSplit, lineOf } from './fixtures-split';

// c1e962d2 の実確定・再読込みの保存内容。接する土地を別々に切り直すことはしない。
const master: Readonly<Record<string,string>> = {
  "point": "cdc70a20120d40cad08a3a9459d1f0e3bb2290261f2fd625d4904115568083f3",
  "0/edge/edge/edge": "08e39cb4ec0fe9322349892ec3166a844058d0ba8a4f2fe37235ad6cfa99d9e8",
  "0/edge/edge/point": "600be5610c79de1b87e7b043a2b764f1977a3580b567dd7e24fc7a555b26a43c",
  "0/edge/edge/gap": "7e2dd4c00a9be6c78e7de85d0c37d470cce9092860785b89ca03788d36beaf54",
  "0/edge/point/edge": "9437d17b8e80bb699e61f8a171cb057ff177eee470221a95f6bafc2baadb988d",
  "0/edge/point/point": "a38715de36fa3142519ccc1fea169839e48adc6fa7a240039973478fc9e68eef",
  "0/edge/point/gap": "884755c446d166f9ff097f1165f3ee17c13d5ba7ecad1a33ecd162c5ab496cd2",
  "0/edge/gap/edge": "30b1b9d4a58c7e2100b154c0b190399c66d8af6886d2e98f0f759148d2608989",
  "0/edge/gap/point": "3ddde65ca5a69d797642472f59a7381f9e9eaa08ff005dba93d6353a25b16cb7",
  "0/edge/gap/gap": "e9692770186c4bf3f5426509b5c978b394772eeea38adccd45d99d9a801ec216",
  "0/point/edge/edge": "9db638c7966e45988fa04b337f8f67847e9486e3df404edd54f90c3821b4c4b4",
  "0/point/edge/point": "e91d2c467781dd29c18fd6430e0b90738d2e5db74ac65eabf1b292639d6858dd",
  "0/point/edge/gap": "cfd607b4c4ac14a23cbf022b85b545ec2abc0d172767308da794b90e62488cae",
  "0/point/point/edge": "5ed47e145868fb46f0c7e17f2827c7d3fc83afa35be8a82be26ef2f72e3a7aaf",
  "0/point/point/point": "a308c43129147ba19f0a4312b397ee5acebf8efeedd6d3f4573d1e67f9e1afb1",
  "0/point/point/gap": "f31c7de70e84f0bb8a513145c5d9933ee064e1f80939045b2c106465984e9c7f",
  "0/point/gap/edge": "a25fdd49f16e725d11f91aea3716dfbdb6ecb8327b649aa7024c6bcf8acb3366",
  "0/point/gap/point": "c58f485063d58de5b39f43f54c659cd6fd0cc9753257fac27b52fd4a4f8f7035",
  "0/point/gap/gap": "fcf8ea4a725cc8b991bd67ce8db65dd2f4a126a7ed226c81761db3ac73c1e64a",
  "0/gap/edge/edge": "81458432ee39f541d563de6ff68064eb0e735cca550ebd11ee25a1f9fcd8345d",
  "0/gap/edge/point": "1bc62207299c418eb6bf20fe50738b686162c97e1b2478e0b1306c637a74562e",
  "0/gap/edge/gap": "e1e12be8e3e672977d705249a24cef79784d5c15a9394aad458afcfd87e7fe06",
  "0/gap/point/edge": "630f507b37fd2870f8818acd6b7bd80b0983fc69e213cf35eeb5fc5efcc5c465",
  "0/gap/point/point": "c78a6f0241ec1ec0d353abc3e2e09203aecede301e596f990bdf9ddad1ff3df3",
  "0/gap/point/gap": "fa06d360adc6d31db6d7c26582743aa7a4b4ba4f76977a71e2d371a17f475f5c",
  "0/gap/gap/edge": "6f89fdc0b8706d28a43dc0bef3bfd3c97bc17f947fa8c57049e63fab61a19143",
  "0/gap/gap/point": "9f47ff21170c3ca2e53949da9c202dc83db3273c076b1c74664f4e95d800fd11",
  "0/gap/gap/gap": "c30babba3999139b8bafc6f995b5d8b0a7d2c72e09d333499c3c09d5d691984f",
  "160/edge/edge/edge": "6b8a6227d3aff28cb7b723edb84ff5178d593158625e1abba6db96adafb27a3a",
  "160/edge/edge/point": "81bf50bba06083a4b3d86dc658b3790a6cad337455ece4d2287151338e1f1b88",
  "160/edge/edge/gap": "9a2093b8716a3fde8d8b39f6a5415e2fa3efb8e9e67620e496ef37b47841ba02",
  "160/edge/point/edge": "d9d8cb091926ef13a06453201cea7de2739a40353da7ea253599a8df12c1dca6",
  "160/edge/point/point": "8b98ee0876e1b729addbbbcfb4193b14d17f5d912a0df96d5e8f28b7681ab475",
  "160/edge/point/gap": "a304fd41d2743bba5eab41856c0a499da04c751366296eca13b315c519ccdb72",
  "160/edge/gap/edge": "10926e17b25394a262431644ddb3d8019d74931160215cc7f0454f4d4edd1e0b",
  "160/edge/gap/point": "e87aae52dcb04a5e0afa91e9b7e72a929c6848dff0ec25612598f02ac417a389",
  "160/edge/gap/gap": "1893458c4990588d2af3b775668ad6f71b4d46824f6ed26366e709b747107b6f",
  "160/point/edge/edge": "ba44f2992b104ba7a86f2fb7d6779deffb003323279b4ff7cdbfea99cccfb497",
  "160/point/edge/point": "a46c8f71219ef08038d509c0fcf63485a52ac9f805c3e65d979b2acc46163c1e",
  "160/point/edge/gap": "820fdfcad57972241abdf234507be3cd228f2b8fd2d1cd5dd387946717fce9b5",
  "160/point/point/edge": "14ec5f66ef1d2923880dc77d04073114e784afc0b79fc28ca2f1ea58912de1bf",
  "160/point/point/point": "cbf4ee1e06d6878e29032a8a42a27e0895b3e7a7761378773c947e20c84a155a",
  "160/point/point/gap": "ca8e0789d666338b1c6e46c134c409bb8254064fed4cfa8d85c68d4878c6d3c5",
  "160/point/gap/edge": "6349b2adf7df2795bf11f5264ec85c31323a7ef98f31fcf6e97cf97782436b0a",
  "160/point/gap/point": "d1a5092d07983e9a27efd2535c40de6e9c0d16174c216ee659d493784646edcf",
  "160/point/gap/gap": "bdd336e7008cdd2a7f703173ba9e76d7013e07c08a70860ca9df557373f2ec99",
  "160/gap/edge/edge": "3d4ff89f44976793545b5b33e367dd68e090fa3f8aec7d06e9ad94e308515292",
  "160/gap/edge/point": "380053f094f0184b39692408afb4e9baa8c0245d6630f3ae0b0e93730ef4f335",
  "160/gap/edge/gap": "653726596711b5b47140c6b21cd57edd5f2edd91280062f4ec3c1016ac515de2",
  "160/gap/point/edge": "ed3889b4a905b30d5f7e4670dd0e9633c15a2271eb7360046205266d0f026fbb",
  "160/gap/point/point": "6ef702d172c4fcb8b86b23d74e4405f9e47adb529c75974e932fc0ecaec0ccc8",
  "160/gap/point/gap": "e218ecdf26c85052bf5c193d3ee3fab3ac9a57441abeb8ef4e9273010f67b9d7",
  "160/gap/gap/edge": "97830b3f1fffd6efe7509c95facfa987ebcc8e51a6e9080d9a279ca0fc076648",
  "160/gap/gap/point": "75fa735e4e26f360b1d321b933923708f4f6ca17a52fb2b44398382b2dcda076",
  "160/gap/gap/gap": "a3f37c7bca7db587a88b2397c01e4c6e0d7e64e3e29576caaa17f916950d8467",
  "-160/edge/edge/edge": "992f454f2c267a3df819aff3f0cacfbf34b4e1744ceb41fee8816469667436e7",
  "-160/edge/edge/point": "250cbf2b0788496f7d731e380683da73c4895662c9935652dff94b65a60bfb37",
  "-160/edge/edge/gap": "fe343e47a91149a11137b4cfcc1aab2eb712b6fc464205ee1f988df7b18869fa",
  "-160/edge/point/edge": "92de1fbc1fc81e54f7fc29fe5e8ab2d315dbf6a085eb3838634c01a4a1d843d4",
  "-160/edge/point/point": "efcf69d4b3b6bd891a276a548b00f22db5cc8bf895237a53b9b7d1607b2ff0ef",
  "-160/edge/point/gap": "6c71a11f4434c1bc693350199a2d03626ae84002c3c25d94c0ad2d7aa596620e",
  "-160/edge/gap/edge": "df28dcf53080274fee02f8d928321fce2caed377fe3db2971f496225e504fe0d",
  "-160/edge/gap/point": "cb39100e1e903138c041e90539b179edc5e1fbb3b0f814f694c1e3b04f1326f0",
  "-160/edge/gap/gap": "280478d59fb2fe40cd83b9516754917b5e84e79c79597222803dee9a58d81888",
  "-160/point/edge/edge": "357f4d688aa1f9d7ef3f5df8e3c1e7f8c01daedf8490f2c7385d29bd84206523",
  "-160/point/edge/point": "adf00d6082468485585069f1cc2f5ced16930a8e4a5c30e6e639b6ceb451ee44",
  "-160/point/edge/gap": "8148aeb9d5375169517c24372cc24ff567e31835b3c0a2e9ef5558f3a09eef63",
  "-160/point/point/edge": "041a599e210b76c5d003595f12fb14ef7cba18406922f195c24184917d288c92",
  "-160/point/point/point": "7ecfd2b5de95a64da39810e1e7767622236ff8158bdc3642c66402291ee20d44",
  "-160/point/point/gap": "02c2f9a3851b28feae064fdc0309ffd56fe405c22c1c53f68622043e223150c1",
  "-160/point/gap/edge": "58261369e469f835a2095c556858f8d085dcd2bcf6c9e5656a7b05dac1ac32ee",
  "-160/point/gap/point": "6a78bc2a97a5fc7092f506622f12b3e8fc4612f34edf89c777540b20286bb643",
  "-160/point/gap/gap": "9e2b4e71c9aab7b936702d39545be13b0652638f3b213fa995c8e32ff8c0e570",
  "-160/gap/edge/edge": "8cf44f81e11b6fd9fcaccf42792e15d5374b221eed6509d3db7c9d308fd95bdc",
  "-160/gap/edge/point": "dc9b6ba5a846cc8486fa710d5c3ac08075e5567f42e9ea95b73bd3821321296b",
  "-160/gap/edge/gap": "afc961a1cff05cc3ed6353fa5402bbd4edcb10c38c42445da3ff26c32b593a3c",
  "-160/gap/point/edge": "769908a7ae7c60f188fcc27702cc1b55dc2de29e96c56662f2a6b8d86ba04a33",
  "-160/gap/point/point": "e27e69734319b05cb9d2db167f948e87eb770f00c9edf8580150a01ac7164850",
  "-160/gap/point/gap": "f8336c619978500be06edcd289af6a800cf080197a84f8131c6cde0dac8ccf39",
  "-160/gap/gap/edge": "0edc363cc504fe7fcb6c4c8961daea14fb990caae5f6345f8f9b11a520d187ba",
  "-160/gap/gap/point": "31d159e95a2be2005765ce1435e23bdb370d905d4f05005d1facec6710d77772",
  "-160/gap/gap/gap": "052c2a5ba7bcfa978feaf1831814a45d1f2001736c0e06c3b99850142993c4cf",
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
  const result=prepareSplit(f.feature,verticesAt(root,Y(1000)),lineOf(line,true)).result;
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
  const result = prepareSplit(featureByIdAt(root, Y(1000), F('A'))!, verticesAt(root,Y(1000)), lineOf(cut(10,-1,20,4),true)).result!;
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
        const result = prepareSplit(featureByIdAt(root, Y(1000), F('A'))!, verticesAt(root, Y(1000)), lineOf(line, true)).result!;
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
