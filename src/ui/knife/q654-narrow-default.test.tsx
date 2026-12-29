import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { largestPieceIndex, executeSplit } from '../../domain/knife/index';
import { createGeoParams } from '../../domain/geo/geo-params';
import { PROCESS_STATUS } from '../../domain/consistency';
import { serialize } from '../../domain/persistence';
import { sameWorldLand, worldOverlapDeg2 } from '../../domain/world-ring/world-land';
import { Y,issues,preSave,project,reopen } from '../fixtures-vanish-shape';
import { circle,face,landAt,S,oneYear,type LonLat } from '../fixtures-world-circling';
import { verticesAt } from '../live-lookup';
import { beginSplit, lineOf } from './fixtures-split';
const r=(x:number)=>Math.round(x*1e7)/1e7;
const fold=(x:number)=>r(((x+180)%360+360)%360-180);
// c1e962d2 の実確定と再読込みで保存された内容の SHA256。形・地物・輪・頂点の番号と歴史の錨を比較する。
const master = [
  ["0/false/-3/-1", "ok", 1, "48ab48e8e921c8c1f85de25dac01727f1f82cd87b63630dcbbbbd4314a443690"],
  ["0/false/-3/0", "ok", 1, "353d8aafa3178b58b9aa1c75b4809ba628318639b5f290cf952dde2227dc592b"],
  ["0/false/-3/1", "ok", 1, "9a5be57d97b7d5d5b9ecf17e37ccfc2398c68aefba40a5220b1cc49c11b2dca4"],
  ["0/false/-1/-1", "ok", 1, "6453cc50599036509c6c0a30af0dd18bf6ee8a7e669d101033531969ae855d7e"],
  ["0/false/-1/0", "ok", 1, "463e2a84c71a8045441d9ade80b66076184d89ec4ae7cd08e7edf3aa2f5872ac"],
  ["0/false/-1/1", "ok", 1, "88a588a0eed08655785227b43c4c4ecf0d60f80b71e4b19071baeb220ffe1393"],
  ["0/false/1/-1", "ok", 1, "090d98b8a6a402bb5682da580935ccae6d12bf6fd0a86381c7dce651ee710bb3"],
  ["0/false/1/0", "ok", 1, "090d98b8a6a402bb5682da580935ccae6d12bf6fd0a86381c7dce651ee710bb3"],
  ["0/false/1/1", "ok", 1, "2152c6f52eb640e37bd066bf8706b2b80f5dd67c0f40884dccf8f7c34464985c"],
  ["0/false/3/-1", "ok", 1, "89e9d490f5beeb97a940cd10103c9a9ae5b1270be442445c73121ed3beb02fef"],
  ["0/false/3/0", "ok", 1, "a6cebf6fc708d5c6af354634f3c69da4d58dd15124cf480c61934e5ceaca26ef"],
  ["0/false/3/1", "ok", 1, "332ec0059011c7b5c01cb27068b0dc12f7480f563df2386eeb74cf1bb9dfd102"],
  ["0/true/-3/-1", "ok", 1, "c29efb5eca64381c18e01d8c41c38fd8c8fac4463da74b5cd1183fbcdb1f954f"],
  ["0/true/-3/0", "ok", 1, "b7a93bcb77d58b0e4c0d173423226985b2993d844c35117724e6204de8fd6f8a"],
  ["0/true/-3/1", "ok", 1, "2bc99c2fba723419ca50eacc2b1c7c299049697040ed2be95b5c915501357c9a"],
  ["0/true/-1/-1", "ok", 1, "a050d0a48e8496dd3cff82a28f934f4f1f5704bd4c9671775bd615c0c7eebcc6"],
  ["0/true/-1/0", "ok", 1, "be838f959091d38b7b36779efa85e590ed90628891faa484fd31e1fe3609825f"],
  ["0/true/-1/1", "ok", 1, "a3751086f0313ee3c4ce992a277e3612be5c59cd7412fd4052a4391f88e3e0ac"],
  ["0/true/1/-1", "ok", 1, "89f3c14c55f8fd96e58e6284d0f06def4fdf64a67214a9e816c5b62d2ac810e0"],
  ["0/true/1/0", "ok", 1, "89f3c14c55f8fd96e58e6284d0f06def4fdf64a67214a9e816c5b62d2ac810e0"],
  ["0/true/1/1", "ok", 1, "7b1b125aa48bd93ce003b406fbdb4d30493161bf5127a048e6ba6d780ea50af3"],
  ["0/true/3/-1", "ok", 1, "c40c3ddd21707bd59b127e49d6e1945b9a5a2d5fc9e7481aa8dbeb37bbc6bea0"],
  ["0/true/3/0", "ok", 1, "afbdeea40b2512f6e46adee2796df57e45d6abdd9a0313d4dbbe831d6ca0ad60"],
  ["0/true/3/1", "ok", 1, "1eb2031294589316c619d90890a91d0cdc429470ab2757fce6b90895c05e8278"],
  ["160/false/-3/-1", "ok", 1, "f440b8ef46082c4970434095fb8f899dd30bce741986985452f2227ac452d62f"],
  ["160/false/-3/0", "ok", 1, "f440b8ef46082c4970434095fb8f899dd30bce741986985452f2227ac452d62f"],
  ["160/false/-3/1", "ok", 1, "a560a1f1a0ba4a01319aa707c478305c9ac29d0c00ac57d357bc3150e80d7f69"],
  ["160/false/-1/-1", "ok", 1, "cc553f8e56ab56681bf2bfb761adc21862e5952933496ff92010e4aaacf30114"],
  ["160/false/-1/0", "ok", 1, "cc553f8e56ab56681bf2bfb761adc21862e5952933496ff92010e4aaacf30114"],
  ["160/false/-1/1", "ok", 1, "6349552d6b4b6b64a81c438521043b37625327008ef2227bced5120f2b4545ee"],
  ["160/false/1/-1", "ok", 1, "ad1e4a76d54dc6f0f69877948c7c1fbf53c9fecc1f439271a36a14bbd2cc0c90"],
  ["160/false/1/0", "ok", 1, "3bcaa7ae90c6d9955e417d9964f2755dbffc9f6075d05b93830927cdbca0e2fb"],
  ["160/false/1/1", "Error: invalid-shape: 分割結果が不正な形状になります。分断線を描き直してください。", null, null],
  ["160/false/3/-1", "ok", 1, "65187721d1c018f9565bc648fab2d6e11181ac749466741c9f567fc942b62f1e"],
  ["160/false/3/0", "ok", 1, "0a3befe477e6452b4a78f4d9f25da461c75e3ca5b3f648c84f95d4682d054c36"],
  ["160/false/3/1", "ok", 1, "720c729893359710ffd143759e11185796a1b61d3a31f841aab2cdc8056f3ace"],
  ["160/true/-3/-1", "ok", 1, "bb22fed82a7bad0a3c4b90d34364e077e76c13ffc56e64ea909aa7e2662471e0"],
  ["160/true/-3/0", "ok", 1, "bb22fed82a7bad0a3c4b90d34364e077e76c13ffc56e64ea909aa7e2662471e0"],
  ["160/true/-3/1", "ok", 1, "d02960aa99c80206754617e0c35735c95409ac7fc550e4145de4e1893659c065"],
  ["160/true/-1/-1", "ok", 1, "e29698ee7757d0e4295a915054f93e268c7bdb93ef88f56ccaf625e518fc9431"],
  ["160/true/-1/0", "ok", 1, "e29698ee7757d0e4295a915054f93e268c7bdb93ef88f56ccaf625e518fc9431"],
  ["160/true/-1/1", "ok", 1, "afb2c1be406ba853114bbbae6ddd4b9cd237c4b33d0ea0c7fe6619a009c13b50"],
  ["160/true/1/-1", "ok", 1, "8af9b2e5ef98c237022ce9b0e62e5feb573b82acb3e239859fb7aa4e293766d4"],
  ["160/true/1/0", "ok", 1, "e97fa57199511aaaa5e5d8b78dac4d151770788165d2dff11f6e24980bd57d9f"],
  ["160/true/1/1", "ok", 1, "3c882a90824b9600f47ed563b78057607c6bd30d1ae4b0e710e0ccd736affcd3"],
  ["160/true/3/-1", "ok", 1, "aa17d996a293d45c1bbc754e065aa90c8e4d6fb31a007e736e4fefa1779093c1"],
  ["160/true/3/0", "ok", 1, "94f16ecf631bbb21e1a0d97d2e60752a0f85ded2d75e54ce5debdca3e27ba139"],
  ["160/true/3/1", "ok", 1, "e35df044bfedca781b5c412f8080881fe8b55a843bc982d487fb9b673adf4b24"],
  ["-160/false/-3/-1", "ok", 1, "798064be5eea06c403f80d3c09d0fcef28cd978c73a126250bd0e7fcc58dc3fe"],
  ["-160/false/-3/0", "ok", 1, "798064be5eea06c403f80d3c09d0fcef28cd978c73a126250bd0e7fcc58dc3fe"],
  ["-160/false/-3/1", "ok", 1, "73546669770aa75004308064550a7372629321c104355f27071ab00527a17662"],
  ["-160/false/-1/-1", "ok", 1, "6362d6a74f6445ffa68ef498a4076b32feb3cba2ae308f8c17a8cdb3339d0f92"],
  ["-160/false/-1/0", "ok", 1, "fabb39f56220147d0d0fe31a2f4b0f1dbd7b116cd0638c1a1d94603324c01831"],
  ["-160/false/-1/1", "ok", 1, "caa940521de2210d5fc0ddecb7b245f96ea155274461eddffa8745a56e895108"],
  ["-160/false/1/-1", "ok", 1, "3f05a23b332f09b1e7af50508285c8fa3f16560a9b27a9e195ae2dc70ac8e724"],
  ["-160/false/1/0", "ok", 1, "19a296fcfc0be641699fb13ab8046175b2002c44912b7584bca55054b8a82218"],
  ["-160/false/1/1", "ok", 1, "5bfb26137a886eac5f0166d76de543e3fcdad5e0b1dd2609fafb93bc83c094a6"],
  ["-160/false/3/-1", "ok", 1, "51523f6308f4596b0da364192eb9be8fbbb2a02b2ca65f34a6d9d778596a6415"],
  ["-160/false/3/0", "ok", 1, "de51d2faaa2aa4214272fa31c1eb4dd71437054cfa3d50730860d554b7ef98e4"],
  ["-160/false/3/1", "ok", 1, "b2b3c53b4aa3854d64970d6fc235a117964c50f8bce434fc85b85392df15785d"],
  ["-160/true/-3/-1", "ok", 1, "adc3d0e280c0f83cc9b4c2a1244992ca3cd17a9b465ee6db22dbddf6fc4edf8c"],
  ["-160/true/-3/0", "ok", 1, "adc3d0e280c0f83cc9b4c2a1244992ca3cd17a9b465ee6db22dbddf6fc4edf8c"],
  ["-160/true/-3/1", "ok", 1, "3805cbc6772b679d954ec0d81b74796f96783808e95c84101f035db16d97b431"],
  ["-160/true/-1/-1", "ok", 1, "7a782969735044b3fbc0ff8afc32f04896bd9f6c3a48d71db179f60e037d783f"],
  ["-160/true/-1/0", "ok", 1, "3839d334deca83713f541435763dd63d48eb61d2d0a6d94b700ec053489145b2"],
  ["-160/true/-1/1", "ok", 1, "0f2c3e6bdb89d2671137515fd7e12fed46b2ddbc5ff4ab434ad7270b9a873fcd"],
  ["-160/true/1/-1", "ok", 1, "4a96fc237a1e09f3f58f305e85375a3657ad8d69f237cadf5c96913f3e38ac78"],
  ["-160/true/1/0", "ok", 1, "05b22f46c71ceb285d05c5b48c4d71ca21136310516d4fe00609410c1bc48492"],
  ["-160/true/1/1", "ok", 1, "372a5c7bc8dbf24c6408c376711dfc22a7a9dbfc3c395a9fed09f100e22cfbb3"],
  ["-160/true/3/-1", "ok", 1, "486f98aa6f8757b2f9af05950a9717c4d01177e2fde3db01bde8b479ee42c07e"],
  ["-160/true/3/0", "ok", 1, "b57886f900ea45c9cdc23163f986ae236586a420f4b2e47ff6a885f429dda557"],
  ["-160/true/3/1", "ok", 1, "456492af5297a4b777f203ed3b3fa98eab6eba011fe0ed512443f58bf6a4e9f7"],
] as const;
it.each(master)('既定の保存内容が master と一致する %s', (key,status,expectedInherit,hash) => {
  const [shiftText,polarText,deltaText,offText]=key.split('/');
  const shift=Number(shiftText), polar=polarText==='true', delta=Number(deltaText), off=Number(offText);
  const p=(x:number,y:number):LonLat=>[fold(x+shift),y];
  const top=-160+delta*1e-7, tip=r(-160+delta*0.5e-7)+off*1e-7;
  const west={at:[p(-180,0),p(-160,0),p(top,20),p(-180,20)]};
  const east={at:[p(-160,0),p(-150,0),p(-150,20),p(top,20)]};
  const line=[p(-170,10),p(tip,10),p(-170,15)];
  const f=polar?face('A',circle(-30,S),[],[west,east]):face('A',west,[],[east]);
  const root=project([oneYear(f)]);
  const prepared=executeSplit(f.feature,verticesAt(root,Y(1000)),lineOf(line,true));
  const inherit=prepared===undefined?1:largestPieceIndex(prepared,createGeoParams(40075,0));
  if(status!=='ok'){
    expect(()=>beginSplit(root,'A',line,{closed:true,inherit})).toThrow(status.replace(/^Error: /,''));
    return;
  }
  expect(inherit).toBe(expectedInherit);
  const first=beginSplit(root,'A',line,{closed:true,inherit}).first;
  expect(first.status).toBe(PROCESS_STATUS.Committed);
  if(first.status!==PROCESS_STATUS.Committed) return;
  const undo=first.command.undo(first.state).state;
  const redo=first.command.redo(undo).state;
  const after=reopen(first.state);
  const a=landAt(after,'A')!,b=landAt(after,'NEW1')!;
  expect(sameWorldLand([...a,...b],landAt(root,'A')!)).toBe(true);
  expect(worldOverlapDeg2(a,b)).toBe(0);
  expect([issues(after),preSave(after)]).toEqual([[],[]]);
  expect(serialize(undo)).toEqual(serialize(root));
  expect(serialize(redo)).toEqual(serialize(first.state));
  expect(serialize(after)).toEqual(serialize(first.state));
  expect(createHash('sha256').update(JSON.stringify(serialize(first.state))).digest('hex')).toBe(hash);
});
