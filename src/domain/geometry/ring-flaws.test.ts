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
