// 接する島・穴・一周する輪の共有辺を分割し、保存・再読込後の輪そのものを読む。
import { expect, it } from 'vitest';
import { savedContentHash } from '../../test-support/saved-content-hash';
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
// master 866679a78（#907 取り込み前）で ui.project を除いて採った照合値。
const master: Readonly<Record<string,string>> = {
  "point": "35d3f7f9ee16014f75c49860a7c38a8471c85956d8a0b748456fdf153aa698d2",
  "0/edge/edge/edge": "e2696ce07f22048c17364126adee8f80873d06853cbbc184af296e6a4125d491",
  "0/edge/edge/point": "ddb76a7e1b5799e448bd6d7c7041e409ec5b2658131847e96d1ed85ee7b59f77",
  "0/edge/edge/gap": "4f64b48e6cc6efdcedb4db2d1d577395595fe9f4999841e0014579760bbd0799",
  "0/edge/point/edge": "cc380bcd101a7b3fe591d9d641851ef4538fe4934d8a94f10b2b472e5386703f",
  "0/edge/point/point": "b565ec0f5b10793682e15b7805333e7d655c1ed403ffa1384acd3d716f5030e6",
  "0/edge/point/gap": "c15c0ee99b44a49ec3d882a0d0175b287f8573b00648788335125837faa9cc42",
  "0/edge/gap/edge": "c8c08c7f92a0953c02892b29f16755cd10b233f2d139f5fc07e0c93790b06b78",
  "0/edge/gap/point": "b3c9b2e3d86c30a46e98bfad0ba8bdeab751245cdb38442139a327942ae6ebad",
  "0/edge/gap/gap": "5ebdc3825a5f81e643b4686ba510b869ee6d015be79de1b032636e5505b74b17",
  "0/point/edge/edge": "c7a4915f149cb6d188d59ddb8b7c2435bc34ec646f581230448b311eeec512cc",
  "0/point/edge/point": "7f2ce669c693fdd61806938cc5807e80f69c76e5652a1e4be57de5e27a80cf4c",
  "0/point/edge/gap": "c6adb38332fd87909ba00ccaeb88a89cb3a2278e6fc616a1e492a430119281f7",
  "0/point/point/edge": "e45b8ff6f3073912b48108cdcd70fc1c29a9ddd8afc5bdc7ed7ca817a65ca0e3",
  "0/point/point/point": "6e004bc590e4e2e4dcc6b05b566e771f5df6a0d410b05b25f896a53c8c318280",
  "0/point/point/gap": "6069845ed82bec01780b54fec64a8684645a0cb8a64be44a11dc06a08554d63a",
  "0/point/gap/edge": "4b4fbb951e262572a0667fafaf9ddfcc0e5f53cf265366eee1affa10345bb2fc",
  "0/point/gap/point": "f1493a0bd7e31e85db5b1e644c7930386bd469267f9a527efaeca2480b4e0b63",
  "0/point/gap/gap": "d3a7a7c1bb5ee0a8cae6a7d963523d1fc218cc0de6d5cf7aefb2fab6375709e2",
  "0/gap/edge/edge": "85111d6ec82c5452768d5da487db54002705ccd65396f9cd361acb0300a0c260",
  "0/gap/edge/point": "6fbae2e66d18320f1922549a68b793e900e7af83859fe91a8742047e47de64e9",
  "0/gap/edge/gap": "5b8140fb9c9557d2e4d6eb3ee7308e34949e8d23740c2e56b345b10f41dd7fca",
  "0/gap/point/edge": "9246b3d2ae428550720be9142625417ec7bccb9ceaf048397e2067b1e98cf047",
  "0/gap/point/point": "0bcb2d9bab1e61e46681b66b021aab7d4412856a58537497b1a3ea936d530cec",
  "0/gap/point/gap": "386fb15ca56d45f8ee3e2bee611be96bc632cc98e3e70be0b68a0e1de5ca80f9",
  "0/gap/gap/edge": "782934e582c0945774c1823b22dc80f9a5e1b1433425e15a6844109835dd4e37",
  "0/gap/gap/point": "8af0b52d3ec79abcf978883ad7952ccf57c17cd8b81aacbbe31d4ef510006f05",
  "0/gap/gap/gap": "443606969187427e9d8c2f1e6336e2e59dd771e6c0e96fb51d94f61a1e9ed03d",
  "160/edge/edge/edge": "8128af3d985b7951f229a7695a2e39adc5a2bb85b280bdc1a29f59bc7040bde9",
  "160/edge/edge/point": "c739aa263d7de9705001f4b78edefc3c42b10c3a1bb9eef7540ab149738010a8",
  "160/edge/edge/gap": "e12d60509cafc16897e457643ae99b4df4a0629363d93f44b2fdea2dba94c2bf",
  "160/edge/point/edge": "2427d69d863db91409d5da9601c9a76eddea8c22e1000942fc53d8babb309630",
  "160/edge/point/point": "6a5456dc74a77a4531f48c699e4995dfc8af0e3cc9b4b7e8db4ea604ee9c5f29",
  "160/edge/point/gap": "97639c1aa15e3bf61f5e3d7a3a421aed6f96f0adf347a4b72a822f4e96ad6b1e",
  "160/edge/gap/edge": "60be09f43dbb2360724b965d96760161529d8ca8bc0cb2068ec8ffdb6f4caf5f",
  "160/edge/gap/point": "628c3391b3966cd84733331fdd756137558d7590f534bb57dbe52af85b5be85a",
  "160/edge/gap/gap": "82a20314b3cdf4150da68259f296ace0c62ed02147f9bba19da687fbbad3396c",
  "160/point/edge/edge": "9ca01fc77a9ffea2a71ec72b16c052129f2c31014dae3eeb411fc0bddd88d55a",
  "160/point/edge/point": "818e9f3bc247f94d913103d1133634bb76316e76a7de9b05490ad5ee1f7a6cf5",
  "160/point/edge/gap": "2f7dd5c1ebbd7f3368184825be3ab9476f0c2d9717ebab2ae45f3a7b890c6f6b",
  "160/point/point/edge": "a63bbe797d8d4269cb8b0e8d74c604a6f8ea4c0f879f8d351203045f3b8d92f8",
  "160/point/point/point": "8d7c50764cef2b19b8fbda59cad5832af29765e51e37f8a8811162abbb8c4f40",
  "160/point/point/gap": "233fd6116d929022b4a0f1d6de7a8cf6ae56ab57e09ff28d2e6f48d03fef48eb",
  "160/point/gap/edge": "f89a0d35e7d39a3ba37f2d5eb5df0d727bb1ee3242002ef3ad70609bbe14a27c",
  "160/point/gap/point": "1b0054e766dfc4b2bb89eadc1ea8e97741390e705b36a070eecc42879abd85ec",
  "160/point/gap/gap": "3ee2c0e7b63cd6b6f08191ec3fe75ca83ccd489821a420b39083ec6eabadbda9",
  "160/gap/edge/edge": "1ad736fd9f2744fd6536e2c6a137169c514e710ff067ae77235335f4a7338cb4",
  "160/gap/edge/point": "4540009cd2a538efde5d7b7955087719d2dd7bb2e53b12a286dd0a2d240663f8",
  "160/gap/edge/gap": "27401d7b5c828211d9116fd63fd961cc1dceda307c1d1f8de7e6527c8f86bb1e",
  "160/gap/point/edge": "ebbef24359aa30f165475feee9079f918a93170afa7ad4340373371496893af8",
  "160/gap/point/point": "17e791e4020a9f1a4e235f9c809cd410bf0bd5b599f92306418201c9a7adb97e",
  "160/gap/point/gap": "a9d609b8b48d03236dc6653c48e512e33a5f401e0975d6fa94e408c594711c44",
  "160/gap/gap/edge": "f1d1e1ae91eb547a071153f84f9eb74bdfd7fc855cddaaa75bfee6fa2bc7e17a",
  "160/gap/gap/point": "edcb60fac957a772e330cc2d0f92bbff04c9bae88f3f5e3c182427666f6351c8",
  "160/gap/gap/gap": "0ccab66bed459be152b78c9aa79a8d4739615babb1e79e6cd719912aa18cfa2f",
  "-160/edge/edge/edge": "04d980fbe9f534f3c4956c42e37ec1aeeabe9f952bc752423cf8d9b98adad797",
  "-160/edge/edge/point": "795c137bcf2e278b5cb7609e995cf804d145277290ff7a5f2e1fa646dcc66bd1",
  "-160/edge/edge/gap": "ac2f4b78761baffba05dd8e5f7ec655769c1de74d1122ec55307ad182470975d",
  "-160/edge/point/edge": "1553e9c3b329296b71219821b413c9e971d0016d2374d2aac03e5d3df5d01180",
  "-160/edge/point/point": "e3e7493fbf8324ff75e8e93d891757fef0c8557fc6cbb198ead52bb973942234",
  "-160/edge/point/gap": "d0d0cc5abe4e70ad6b9dc6470efbf726291215d3829ffec465c34c946b7f6846",
  "-160/edge/gap/edge": "6280d8358540b6b1de33b8e2cb6e78d919855c4c04681221bebf3f16dffb0b36",
  "-160/edge/gap/point": "4ab2b620ad8a548d00c5ed110d35a689a2ead99a6b1b7e01f57600ece15b4a55",
  "-160/edge/gap/gap": "92e384ba4fdca0abde6980eca2df3a98a7b3b79050e839ebd5cd6692948ff74b",
  "-160/point/edge/edge": "dba829ec1e4b98440afd51ff72720c961349f08558032cae9918630e4ffe2cf9",
  "-160/point/edge/point": "19e933f464d6ca3c275cc77f807e5378a6ed89835c35f75807e1cfe91dc715b9",
  "-160/point/edge/gap": "3f81409935c1cda4155ce6802907d7384fe3084e4f69f5b324e6659f0d23b0a3",
  "-160/point/point/edge": "5a719e28099d651289a013b3f058d47c4467db4fe4f7752d903c6670b680d4e2",
  "-160/point/point/point": "f2df7abed0fdd9a1e07d32db79e152caa4253efdd2359dbf868b355727945443",
  "-160/point/point/gap": "a5fc0e7fe88602b3e9224bab925e628b75411b5fdc15f68943d773e1870b0df4",
  "-160/point/gap/edge": "8503cbf51dc6a86d6acaf6d12f655caa1ef3304d612f2bf2a56a0c29797c4f1f",
  "-160/point/gap/point": "1ab9f695b277393df9d689d827eba3935e8680a9caddf84531b5d96195abb078",
  "-160/point/gap/gap": "460632b6d229cacb6827d7f27c3bd0e057650a063c208c02ea53230ba00df736",
  "-160/gap/edge/edge": "4c47b7888377390aec08a750f4fd71cd22a025784668ce6754f874f1b6490e80",
  "-160/gap/edge/point": "008b3132ea1f6c87cf85d6cb52bfcf6d43f00d3f37e866364b40458bbfa08176",
  "-160/gap/edge/gap": "546d40112c73c89ff4a7973f594697c5b0282d2af7501c483975426cca882869",
  "-160/gap/point/edge": "b8e12736c784d7c3b287afb14fe9c9fdd52f052e5de304af3427af73896771a2",
  "-160/gap/point/point": "f4daf3360b124fc816329d018e005c25ce06843423af7bb116097e866121a701",
  "-160/gap/point/gap": "a443ddb8c2bda16ed5bc6225045db932f5f4d7154f203b078946845cb6bacdfa",
  "-160/gap/gap/edge": "67676ec361fdbadc060ca2f4697aa1697117c499e4fa363f06044cf3aa307ae9",
  "-160/gap/gap/point": "ca3902cc5f006464162fc1e5ea2f64c864751b1fec9058b0e5d328d51737b889",
  "-160/gap/gap/gap": "a8cd894aba64adbc30136ace9ee8fb9c2d670748e217547b99cd6eac2747fa7f",
};
const savedHash=(root: ReturnType<typeof project>) => savedContentHash(root);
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
