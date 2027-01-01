import { expect, it } from 'vitest';
import { savedContentHash } from '../../test-support/saved-content-hash';
import { largestPieceIndex, prepareSplit } from '../../domain/knife/index';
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
// master 866679a78（#907 取り込み前）の実確定・再読込から採った、ui.project を除いた保存内容の SHA256。
const master = [
  ["0/false/-3/-1", "ok", 1, "cfc95cd7492cd85b03e6688c2632096886d5037d0239a16f528ba8af5b7ac4b2"],
  ["0/false/-3/0", "ok", 1, "c296660e98bed3542b1da867c73e2c454378303062e9ab15330ac50715bd1d69"],
  ["0/false/-3/1", "ok", 1, "6ea815d7e4ea7ff3ad330395d45064247d69380ebace4645524310174e9f06b2"],
  ["0/false/-1/-1", "ok", 1, "207feaaab7c5684fc226995993f899fd577eaca316d3656f2fde9f7056e7209f"],
  ["0/false/-1/0", "ok", 1, "6286e389af3b28d8d9ca106328e44cfb52a6b1c8540c854898c355f2808722a3"],
  ["0/false/-1/1", "ok", 1, "39d55383ba47313f9285cedb7d6678489acb206ed9a28b1ca0cb5cffe88d22c5"],
  ["0/false/1/-1", "ok", 1, "e76d02cb4185d51368d89dd1e4eeac799447905fd8502bc98ec75c14d4cc5647"],
  ["0/false/1/0", "ok", 1, "e76d02cb4185d51368d89dd1e4eeac799447905fd8502bc98ec75c14d4cc5647"],
  ["0/false/1/1", "ok", 1, "8257029405a5df37ec1e16c158c934c88c538a6bbb1ecafed235938bf0c61dea"],
  ["0/false/3/-1", "ok", 1, "55d6a2154952fa9f010063c84ad65f17d8abab938270310e81bf4d905376b6d0"],
  ["0/false/3/0", "ok", 1, "c08aa6ee1f488cab3748d695e69eb1e8c9bf5fad705f907e6492274ad464d069"],
  ["0/false/3/1", "ok", 1, "b930b82a353190fe692498a79b6bbafcf42a1ed63315b708f7b00e205ddb3ce1"],
  ["0/true/-3/-1", "ok", 1, "c5a6b306c27c43744c595d22395ab4632366ed021b6a0c14314363807406735c"],
  ["0/true/-3/0", "ok", 1, "e4f81641ec62a0c61c4a8480a33c4bbe6dbb40dc338bc160252c3d195ff35afb"],
  ["0/true/-3/1", "ok", 1, "b124dce36648d686d432196ef89d44abd66342aa8b471041fdebfbb75cb97528"],
  ["0/true/-1/-1", "ok", 1, "2d9c6de15221d8019e811d82fda1e7d95fbb683c40cab2505da541680833cdba"],
  ["0/true/-1/0", "ok", 1, "641d52c80280dfdc8487c561e621d3a86484a6cc0236c31083eb1b706940bb79"],
  ["0/true/-1/1", "ok", 1, "ba61c4105d9cd22b890357ad502d8a12673fdb9e9a823894b58dcaa6ebfb9ca6"],
  ["0/true/1/-1", "ok", 1, "9387c39cbe562da4242d3fde3c7dfef835f52ee163f1183148522dce4a3ebd6f"],
  ["0/true/1/0", "ok", 1, "9387c39cbe562da4242d3fde3c7dfef835f52ee163f1183148522dce4a3ebd6f"],
  ["0/true/1/1", "ok", 1, "24e2a8f4de77cf827b8e9e61e21cfe4ef01f7b5983dca6ec7b36773691587f14"],
  ["0/true/3/-1", "ok", 1, "a9d9152c8c16460cfe6a2a9e8942ad2dc32b0077d7da56dfdad86d24293e7f7c"],
  ["0/true/3/0", "ok", 1, "eeb04103859a11114e855042fd03d6c0e6dc4a66c4c428e03fc17145119177ca"],
  ["0/true/3/1", "ok", 1, "77050007018a70c062dbd48437974aaad441e9e97ddb48ecfc331b8016c0a0d9"],
  ["160/false/-3/-1", "ok", 1, "e740f12a00aa257db0e9f2dda8b921c42b9039f251139d1c687afec799eb6af0"],
  ["160/false/-3/0", "ok", 1, "e740f12a00aa257db0e9f2dda8b921c42b9039f251139d1c687afec799eb6af0"],
  ["160/false/-3/1", "ok", 1, "47c52a93ef74b9e6afdaf4570f467bf70e24da58afbf3b2f4b065d663b393be0"],
  ["160/false/-1/-1", "ok", 1, "1fb55db642370d55bbaaadf7d75f4aad4263a96a822c1507a6cfc272ac8e7ad8"],
  ["160/false/-1/0", "ok", 1, "1fb55db642370d55bbaaadf7d75f4aad4263a96a822c1507a6cfc272ac8e7ad8"],
  ["160/false/-1/1", "ok", 1, "9328ae82d9fdf847161cd2387e8c92eb796704a4a8cbab0af097353cdfde1b47"],
  ["160/false/1/-1", "ok", 1, "a70598545dcabf1c25f56375ecb8cea9feae4939382ed8a90d1ca1e8faacfb7a"],
  ["160/false/1/0", "ok", 1, "d70e0613759f0bd939f109c19dfc4719bc865e747c1eefec00d798cff10716ee"],
  ["160/false/1/1", "Error: invalid-shape: 分割結果が不正な形状になります。分断線を描き直してください。", null, null],
  ["160/false/3/-1", "ok", 1, "8558614c29cbe3aff6b18978e1117e0781b20678d2d6f6dc2d02c5716540ebe7"],
  ["160/false/3/0", "ok", 1, "e4fe7064a7611d4cd539466f6c2a07690bc7d5c558397525a900b664b30bf92d"],
  ["160/false/3/1", "ok", 1, "7544dce4f30100b349c5c17e796e944340558a51a4e654715b1c46f06e88e714"],
  ["160/true/-3/-1", "ok", 1, "983bc5d3823c4faf82e4bba437d59be61cdaed7fd2236c0cd386cd5e2146c290"],
  ["160/true/-3/0", "ok", 1, "983bc5d3823c4faf82e4bba437d59be61cdaed7fd2236c0cd386cd5e2146c290"],
  ["160/true/-3/1", "ok", 1, "54173080ecf40254ab1729058f504933b0fd82021586721c949b7fdee11c891d"],
  ["160/true/-1/-1", "ok", 1, "16dbee5c8cb5bdb9fa7a4cefb11d1b76f1dc5c9b61f17834709371f385a4e8b0"],
  ["160/true/-1/0", "ok", 1, "16dbee5c8cb5bdb9fa7a4cefb11d1b76f1dc5c9b61f17834709371f385a4e8b0"],
  ["160/true/-1/1", "ok", 1, "abe303cabc89926d05bb07eb73d32733fadbb98644f74ed892d5692016d6b829"],
  ["160/true/1/-1", "ok", 1, "22a2544ab2a181f630e49d302c44957e3f6b42c8d23ba134a8d5faee639d8132"],
  ["160/true/1/0", "ok", 1, "c7f8cefe9ae0375ef4284ad09f5adf14c099c878f881dca2ecfaae6bdb5e7375"],
  // この行だけは、輪の辺が 2 つの輪郭の境を横切る所の頂点を、内側の片も持つ内容である（c1e962d2 では、外側の片だけが持っていた）。
  ["160/true/1/1", "ok", 1, "9dc3bb276c8d3234b4391cee0a703ddb4105da2906341d918da3b820b9cf803f"],
  ["160/true/3/-1", "ok", 1, "f50d6e469eb57cd07b88fd52316a593954152421d2ff09889394ee52e67833eb"],
  ["160/true/3/0", "ok", 1, "3aebb39c8a0be2d76928e2c9b07ac4999a0996c1867b7706607613951796fe3e"],
  ["160/true/3/1", "ok", 1, "724b0bc6d163467f277407b24c8ec9d5357e04847f67f6a7f49fad68405f7ed0"],
  ["-160/false/-3/-1", "ok", 1, "90cd8e96a9017db860069da991716e5a4e91616cf9da3c14320e336ec7a1eabf"],
  ["-160/false/-3/0", "ok", 1, "90cd8e96a9017db860069da991716e5a4e91616cf9da3c14320e336ec7a1eabf"],
  ["-160/false/-3/1", "ok", 1, "ac552e61e8d45e232f63fdab29521645afe6f113b0a935e9cd6fdd006d7943c8"],
  ["-160/false/-1/-1", "ok", 1, "7e0ad5aace8f37859774ad295193fc37e7e6a3973de8a80c7316b6c7ed44e3a7"],
  ["-160/false/-1/0", "ok", 1, "bf98ed29659de14783bdd6de7b4468e264f9c7f49b222bdc38cdda32fe0cde71"],
  ["-160/false/-1/1", "ok", 1, "040d754d1752ba5d4b6417f3de357ef8b10e9e6cc3cdbfb4bd61077dc14b4942"],
  ["-160/false/1/-1", "ok", 1, "4e1cc09817f0f9c41c3662e56a210e8f3f9dbafaea81be201446f9dcdc7450cc"],
  ["-160/false/1/0", "ok", 1, "83831dc79eec21a156d041e6bc993f8750df55d446181d244653a5101c218eb1"],
  ["-160/false/1/1", "ok", 1, "f909ff7561e5b6b258c89265f0853b286020fe7c4d8384a9feabf8fb107b37b6"],
  ["-160/false/3/-1", "ok", 1, "f94f339c3c1ec9e0c2be94d75883cc60f0f6e95dca358138d3c43fd67d755e91"],
  ["-160/false/3/0", "ok", 1, "b3fed997e600f69c536bd05c83b961be52bb908140fe915077e695f2ea7b0db4"],
  ["-160/false/3/1", "ok", 1, "ad688574fdf54d6f6b3416cd4832554f5175fe2fd1bb33a4e828221ece5afb9e"],
  ["-160/true/-3/-1", "ok", 1, "60141db4839d13667f11e0f69565b29783bab559e805c97bb6c321fb5df4cc87"],
  ["-160/true/-3/0", "ok", 1, "60141db4839d13667f11e0f69565b29783bab559e805c97bb6c321fb5df4cc87"],
  ["-160/true/-3/1", "ok", 1, "a179d9904bfe8e8c7cb07d8ba95bcfa0ca6f7a7e350cc4cc145e76a3c2153d2d"],
  ["-160/true/-1/-1", "ok", 1, "d6d5dfa431881a36c5e235da37e90d93daa9a18e7e40a8016bf19bb8841bead3"],
  ["-160/true/-1/0", "ok", 1, "187edd6fcb95198e81439e359a8239cc4d689240c2ccf1551a533ff0b66d6f38"],
  ["-160/true/-1/1", "ok", 1, "b0df8df0f0266203c302e4120d5edde393dd0fb8e409c5ad7e45a9cd7ae7f22c"],
  ["-160/true/1/-1", "ok", 1, "5e285d2d56256d97777eb51d54f278fc28d9264cf36a284845270d94e3928b83"],
  ["-160/true/1/0", "ok", 1, "61a202cb25554bcc6b7808f87575de52eaf3bcb56742598f5eed2c60ca12fce0"],
  ["-160/true/1/1", "ok", 1, "a56cda0b4b1e7627d64e1cff564a12465796bc3b8b713a8905c765c41e15ca6f"],
  ["-160/true/3/-1", "ok", 1, "9a7808a79a6fd33162a223657124091e6e058ab00416a3a76e6e9820460dfb6e"],
  ["-160/true/3/0", "ok", 1, "949392a9908e63b831a7d8f10f0de219ee3c25d17e842f51135e51a89807a609"],
  ["-160/true/3/1", "ok", 1, "0f8986e069651db70329c079412c1fb87e34be8d709a8c06c63d66d3f3c9fc02"],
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
  const prepared=prepareSplit(f.feature,verticesAt(root,Y(1000)),lineOf(line,true)).result;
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
  expect(savedContentHash(first.state)).toBe(hash);
});
