// 確定の数え方と、知らせの最初の傷の読み方を独立した材料で比較する。
import { expect,it } from 'vitest';
import { firstRingFlaw,grownFlaw,NO_FLAWS,ringFlaws } from './ring-flaws';

it('量子化・経度の継ぎ目・同じ点を含む固定種600本で、最初だけの判定と全組の数が一致',()=>{
  let state=0x485e321;
  const next=(n:number)=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return state%n;
  };
  for(let i=0;i<600;i++){
    const n=3+next(20),seam=next(3)===0;
    const coordinates=Array.from({length:n},()=>({
      lon:seam ? (next(2)===0?179:-179)+next(10)/1e7 : next(30)/10+next(4)/1e8,
      lat:next(30)/10+next(4)/1e8,
    }));
    expect(firstRingFlaw(coordinates)).toBe(grownFlaw(ringFlaws(coordinates),NO_FLAWS));
  }
});

it('多数の辺の交差があっても、知らせで必要な傷は最初の一組だけ',()=>{
  const n=3001;
  const ring=Array.from({length:n},(_,i)=>{
    const a=2*Math.PI*((i*1500)%n)/n;
    return {lon:20*Math.cos(a),lat:20*Math.sin(a)};
  });
  expect(firstRingFlaw(ring)).toBe('self-cross');
  const small=ring.slice(0,101);
  expect(ringFlaws(small).crossings).toBeGreaterThan(1);
  expect(firstRingFlaw(small)).toBe(grownFlaw(ringFlaws(small),NO_FLAWS));
});

// B664: 幅が 360 度を超える輪は、世界を 1 周ずらした自分の写しと土地が重なることがある。
// 平らな輪としては交わっていないので、写しとも比べる。
const at = (points: readonly (readonly [number, number])[]) => points.map(([lon, lat]) => ({ lon, lat }));

it('B664: 経度 -180〜190 の帯は、1 周先の自分と経度 180〜190 で重なるので、自己交差として数える', () => {
  const band = at([[-180, -70], [-90, -70], [0, -70], [90, -70], [190, -70], [190, -80], [90, -80], [0, -80], [-90, -80], [-180, -80]]);
  expect(ringFlaws(band).crossings).toBeGreaterThan(0);
  expect(firstRingFlaw(band)).toBe('self-cross');
  // 保存の座標（経度 190 は -170 に畳まれる）でも同じ。
  const stored = band.map(({ lon, lat }) => ({ lon: lon > 180 ? lon - 360 : lon, lat }));
  expect(ringFlaws(stored).crossings).toBeGreaterThan(0);
  expect(firstRingFlaw(stored)).toBe(grownFlaw(ringFlaws(stored), NO_FLAWS));
});

it('B664: 角 1 つだけが 1 周先の自分に入る形も数える', () => {
  const band = at([[-180, -70], [-90, -70], [0, -70], [90, -70], [190, -70], [179.99999, -80], [90, -80], [0, -80], [-90, -80], [-180, -80]]);
  expect(ringFlaws(band).crossings).toBeGreaterThan(0);
});

it.each([
  ['日付変更線をまたぐ四角', [[170, -70], [-170, -70], [-170, -80], [170, -80]]],
  ['幅 300 度の帯', [[-150, -70], [-90, -70], [-30, -70], [30, -70], [90, -70], [150, -70], [150, -80], [90, -80], [30, -80], [-30, -80], [-90, -80], [-150, -80]]],
  ['地図の下端まで下ろした、幅 359.99999 度の面', [[-180, -70], [-90, -70], [0, -70], [90, -70], [179.99999, -70], [179.99999, -90], [90, -90], [0, -90], [-90, -90], [-180, -90]]],
  ['両端が経度 -180 と +180 ちょうどの面（1 周先の自分と辺で接するだけ）', [[-180, -70], [-90, -70], [0, -70], [90, -70], [180, -70], [180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90]]],
  ['同じ面を追加ツールで描いた記録（+180 は -180 に畳まれる）', [[-180, -70], [-90, -70], [0, -70], [90, -70], [-180, -70], [-180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90]]],
  ['東の出っ張りが、1 周先の自分の西のくぼみをちょうど埋める幅 361 度の面', [[-180, -70], [-90, -70], [0, -70], [90, -70], [180, -70], [181, -75], [180, -80], [90, -80], [0, -80], [-90, -80], [-180, -80], [-179, -75]]],
  ['緯度をずらしながら 1 周半する帯（1 周先の自分と重ならない）', [[-180, -60], [-90, -62], [0, -64], [90, -66], [180, -68], [270, -70], [360, -72], [360, -73], [270, -71], [180, -69], [90, -67], [0, -65], [-90, -63], [-180, -61]]],
] as const)('B664: %s は傷に数えない', (_name, points) => {
  expect(ringFlaws(at(points))).toEqual(NO_FLAWS);
  expect(firstRingFlaw(at(points))).toBeUndefined();
});
