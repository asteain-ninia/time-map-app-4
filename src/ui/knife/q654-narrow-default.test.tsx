import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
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
// c1e962d2 の実確定と再読込みで保存された内容の SHA256。形・地物・輪・頂点の番号と歴史の錨を比較する。
const master = [
  ["0/false/-3/-1", "ok", 1, "fd8084d8dd78644292bc7bc692b5d7b6cfe1ff716400b1e2be65aeb04516d86a"],
  ["0/false/-3/0", "ok", 1, "78d6df118d6914fa5f50a3796a9a035fc84b0a034343088dfbfb6dfa59583189"],
  ["0/false/-3/1", "ok", 1, "bd189e8e2539dca7b131f213550ffaf89e993f0f80290c9ee80ecdbc84201c6b"],
  ["0/false/-1/-1", "ok", 1, "eeac2ec8ef8befbda0dec9efdc49395ebada0b8823b1befb759c8916dfcba810"],
  ["0/false/-1/0", "ok", 1, "345a77f6e6dbb729e9eab7a6d9bff3d4e98c7ac7452e4fb11a845a64da8b9c8f"],
  ["0/false/-1/1", "ok", 1, "1cb3f306470c5f88c5bd2583d554cb2222a5920493d21deb8fb65485719d0521"],
  ["0/false/1/-1", "ok", 1, "a28ce1d136356702d799658897cc08d97be62761545c69965d56989b2f17a2bb"],
  ["0/false/1/0", "ok", 1, "a28ce1d136356702d799658897cc08d97be62761545c69965d56989b2f17a2bb"],
  ["0/false/1/1", "ok", 1, "8e2fd6b7cc28251b59f72164ff4b9edfd9452c6d5c8729b1693c7ea29826a3f2"],
  ["0/false/3/-1", "ok", 1, "f18858a894fb75d14208bd5b1d6eaa4eeb251dd9647e0f97bf8522a101a0fa8f"],
  ["0/false/3/0", "ok", 1, "65bf35db17d8224b47155332fae893660182c4ef30cb647ac785a7bb11d6cfe5"],
  ["0/false/3/1", "ok", 1, "6ba8555d7b6f586089e1d1afd58d2f6894da469151a3a1cef79cc5be2cf64f52"],
  ["0/true/-3/-1", "ok", 1, "6721f70d76de4ac1069a9607cd21affa8fb433f25a1180364faf648cc59a12ae"],
  ["0/true/-3/0", "ok", 1, "49addeeea97e83fd70f3cdbc2cd9df31719ec24fc0db017b58e0c799e0249346"],
  ["0/true/-3/1", "ok", 1, "0e1f9a90fea6a3cd642cd7b07f66caa5b65261a17cf54fc74ea7e97e7ce5f351"],
  ["0/true/-1/-1", "ok", 1, "d5ce5bb86fe0e13d270b9cdfac06807a0d0a4c57df9bc147fb5e517f4e537219"],
  ["0/true/-1/0", "ok", 1, "122336dd9f307861435d99b493c267ff9158d52dd39fa7f02bedf732f8d4447a"],
  ["0/true/-1/1", "ok", 1, "1f73859040877c8b3d625aebea5fe40fbe0f2a2888883e40a083ee8f56ea38f4"],
  ["0/true/1/-1", "ok", 1, "66222fcf3297602612335c06d631370d3cfbe7a368ee04416aa1e89a0edc1e5a"],
  ["0/true/1/0", "ok", 1, "66222fcf3297602612335c06d631370d3cfbe7a368ee04416aa1e89a0edc1e5a"],
  ["0/true/1/1", "ok", 1, "78af183c4c06c3bda3bab3fa88a7365d08df7644c4c766be5432a41b9a7fc4c6"],
  ["0/true/3/-1", "ok", 1, "432b3765d5c5577680fb7a85ea8e4fe61165e75523515aad681c6066b104e849"],
  ["0/true/3/0", "ok", 1, "ccc9249e3f388a9eac1af339cc9acfb30580306933ebfc82a6c66e244f0a04ed"],
  ["0/true/3/1", "ok", 1, "6c90bbb3cc9b6f8d69fdcc3338206d22402808d183835f58cac9840efd127a13"],
  ["160/false/-3/-1", "ok", 1, "bba2d3cde798d07b09941efabd247c0669f4a76907aa4253d281c3a5bb6fd4cf"],
  ["160/false/-3/0", "ok", 1, "bba2d3cde798d07b09941efabd247c0669f4a76907aa4253d281c3a5bb6fd4cf"],
  ["160/false/-3/1", "ok", 1, "1a33467b05e8faef4387e3dd55856b802ca6cecf60b057fd1bbe19fc980a0da0"],
  ["160/false/-1/-1", "ok", 1, "a5a25f78973dd30ef0dbffd0b38ab2035da886fd3422824de31b312f8a998cbd"],
  ["160/false/-1/0", "ok", 1, "a5a25f78973dd30ef0dbffd0b38ab2035da886fd3422824de31b312f8a998cbd"],
  ["160/false/-1/1", "ok", 1, "ccfb20af33150e659d947814c2d8e2148dbcf9d0be7637dfbc18e507e1de04ea"],
  ["160/false/1/-1", "ok", 1, "f45fd8a68f707963a94444405d81e83ebb299db1435b9011dbf36a087c1b0b3c"],
  ["160/false/1/0", "ok", 1, "6ec2cb879a5c3b7c0b62f8534df96f3edc14e2aa535471a8d21d4a79ab0085a7"],
  ["160/false/1/1", "Error: invalid-shape: 分割結果が不正な形状になります。分断線を描き直してください。", null, null],
  ["160/false/3/-1", "ok", 1, "043bf65f071dd128aed4c25a52bcfac8f50f6e3f72bb59e221f41fc7afe7e35a"],
  ["160/false/3/0", "ok", 1, "28dd807704aac515356204ac9bfa09a81478ccbed248d1dbf1a741697201ef9a"],
  ["160/false/3/1", "ok", 1, "b77b1971e94e96f061b28df52bc9f3ee790fd53d001a90192065b746c152b242"],
  ["160/true/-3/-1", "ok", 1, "eba126a6a38e3e96aba4f8f9ba791e05cdf40d89b9cecadd8f12add1648b73c3"],
  ["160/true/-3/0", "ok", 1, "eba126a6a38e3e96aba4f8f9ba791e05cdf40d89b9cecadd8f12add1648b73c3"],
  ["160/true/-3/1", "ok", 1, "9f7f6d8204dcee3b06333d178ced317177eae4ef4e1f71b77ca9bda4c4532d51"],
  ["160/true/-1/-1", "ok", 1, "c09de486392e778da648894e1db15c3a32a93ded9e803ca34754272539672e15"],
  ["160/true/-1/0", "ok", 1, "c09de486392e778da648894e1db15c3a32a93ded9e803ca34754272539672e15"],
  ["160/true/-1/1", "ok", 1, "ee74cdebb34600f04ca748fe515b9ab126d1ca667fa36be65ce105a2e3250702"],
  ["160/true/1/-1", "ok", 1, "7c582b50cb2d8e048472528dad437d8e40947dde40b5091c4f5bc3ba8d66a858"],
  ["160/true/1/0", "ok", 1, "4074b9d26552593258d66c2e436f6b6fc6dde97b513687af36bf4815fd65688c"],
  // この行だけは、輪の辺が 2 つの輪郭の境を横切る所の頂点を、内側の片も持つ内容である（c1e962d2 では、外側の片だけが持っていた）。
  ["160/true/1/1", "ok", 1, "5e9b53eeb9a7886de52f6b20b2489daa8c540cd618d0f3bf5e00d14df875d333"],
  ["160/true/3/-1", "ok", 1, "d75bd0cc903dc4afb0a38f64de7b9668258df4ada5bcb89e0a58028cf642d49b"],
  ["160/true/3/0", "ok", 1, "e5f70a66e152bdef69fc6f47f4d401447e682aeeeb516d201a9ef21508a4bac8"],
  ["160/true/3/1", "ok", 1, "1441e19f4cfe0fd145960d5779d0e77548af811639e43d31ffbf4611df1ea45a"],
  ["-160/false/-3/-1", "ok", 1, "8c4db69acf2da3b032467ca3ad058993ee1d3f90cbaa56958df660055f50469b"],
  ["-160/false/-3/0", "ok", 1, "8c4db69acf2da3b032467ca3ad058993ee1d3f90cbaa56958df660055f50469b"],
  ["-160/false/-3/1", "ok", 1, "7cb3a71be7be2466da5e6afdca5e7638bdb4d6c4fd6f176d20242296acf24f0a"],
  ["-160/false/-1/-1", "ok", 1, "da5a19c2df080f66fb7e36f8a2fcdd9d10604ed557719c73298d2746db483c1d"],
  ["-160/false/-1/0", "ok", 1, "dd918325d43ceefb5c26d09c1c9bed5e5803760a6988128cc39d69c16fb581bb"],
  ["-160/false/-1/1", "ok", 1, "720a04495994cc48a7151ca5903ba0ba49be88a7a2ae39798260acde1f1e886b"],
  ["-160/false/1/-1", "ok", 1, "d88fc2e42f7f57c44f1aabd964a7d4c6874e7f7ffb123730c180831cac0b98a4"],
  ["-160/false/1/0", "ok", 1, "9be1bdde90a74206cebfc815c8ac73132d7b63bc0ac31ae4ef11da9de88cb674"],
  ["-160/false/1/1", "ok", 1, "22f2d6e15d3fe89cdf04e38cc7fc174fa38ed04c59953c74515c6d5e5251a3de"],
  ["-160/false/3/-1", "ok", 1, "aa89723df54895aa36819d7762a96533714d314366f1e58c529a4709c165b553"],
  ["-160/false/3/0", "ok", 1, "5a3e702a6526b402482982e4a01fe81f94e90e30a8c099083e366e11ec81000c"],
  ["-160/false/3/1", "ok", 1, "82d0096fc22d0286e4b36999b101f354b7808d8e0f950f3dcee4b8ebc506c744"],
  ["-160/true/-3/-1", "ok", 1, "5d2543c7c3a253f17b7aa2dfca72c17f8f85f28872cc32b0239e30096af56664"],
  ["-160/true/-3/0", "ok", 1, "5d2543c7c3a253f17b7aa2dfca72c17f8f85f28872cc32b0239e30096af56664"],
  ["-160/true/-3/1", "ok", 1, "732a867c06a2fdec4a3bb72b41d339ea899e12a146890a02f62425ee0fc58ab0"],
  ["-160/true/-1/-1", "ok", 1, "d570560b95c05769db709150ee7e2a7928565e161dcb03eb63c0436dad92a120"],
  ["-160/true/-1/0", "ok", 1, "1d081199ea8074fd396515d546b48dfa7bc974cec763cad62ae3adf3bd3cf274"],
  ["-160/true/-1/1", "ok", 1, "1ca1f39dd054b727109ebbdea3b27daf9f5ce235b1ae8a82fb6a8b8504ffe9e3"],
  ["-160/true/1/-1", "ok", 1, "cdc41e32c74491fe52113bd5c2a73a53cb9f7292480516cc94fa29c60db57b04"],
  ["-160/true/1/0", "ok", 1, "05ca69bfe9a8cc5f3289d05a691de1fac0b8f7bd86e7a13f5dc329eecaae3e09"],
  ["-160/true/1/1", "ok", 1, "f89cd67c5b73f97c217dfd78b10d7084b50cd58363506d869186aedd425dbe3e"],
  ["-160/true/3/-1", "ok", 1, "77a09b41f95ababf9fc4aecddff9b153d487466a4561dfaa29e412d1451525f3"],
  ["-160/true/3/0", "ok", 1, "2bfcb7f24d3b32e5ec17e17f88a2e1b1682feab87932cae40c4b257025f066f0"],
  ["-160/true/3/1", "ok", 1, "cfec5dc2246dcf9c8885bb1d05fffc6633d6c557b60bc38b15011e0058259320"],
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
  expect(createHash('sha256').update(JSON.stringify(serialize(first.state))).digest('hex')).toBe(hash);
});
