// 閉じた分断線・一周する分断線の選択肢。分割計算は呼ばない。元の輪と、確定済みの幾何の片の輪が
// 完全に対応するときだけ、その片を移せる。
import type { WorldCoordinate } from '../coordinate';
import type { LeafFeature } from '../feature';
import { SEGMENT_RELATION, segmentRelation } from '../geometry/predicates';
import { QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { samePointKey } from '../geo/seam';
import type { VertexStore } from '../vertex';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { worldAreaOfPlanar } from '../world-ring/world-land';
import { edgeLonSteps, oneTurnRings, ordinaryRing, WORLD_RING_KIND, type WorldPiece, type WorldRing } from '../world-ring/world-ring';
import { isPole } from '../world-ring/pole-corner';
import { circlingCut } from './circling-cut';
import { KNIFE_LINE_KIND, type KnifeLine } from './knife-line';
import { largestFirst, type SplitOutline, type SplitOutlines } from './islands';
import type { SplitResult, SplitSide } from './split-geometry';

const TURN = 360 * QUANTIZE_SCALE;
type Edge = readonly [WorldCoordinate, WorldCoordinate];
const onGrid = (v: number): boolean => Math.abs(v - toCell(v) / QUANTIZE_SCALE) < 1e-9;

/** 格子の輪と実際にたどる辺。極の特別な経線など、証明できない輪は選択肢にしない。 */
function edgesOf(ring: WorldRing): readonly Edge[] | undefined {
  if (ring.points.length === 0 || ring.points.some((p) => isPole(p) || !onGrid(p.lon) || !onGrid(p.lat))) return undefined;
  const steps = edgeLonSteps(ring.points, ring.kind === WORLD_RING_KIND.Circling);
  if (steps === undefined) return undefined;
  return ring.points.map((p, i) => {
    const a = { lon: toCell(p.lon), lat: toCell(p.lat) };
    const b = { lon: a.lon + steps[i]!, lat: toCell(ring.points[(i + 1) % ring.points.length]!.lat) };
    return [a, b] as const;
  });
}

const touches = ([a,b]: Edge, [c,d]: Edge): boolean => {
  if (Math.min(a.lat,b.lat) > Math.max(c.lat,d.lat) || Math.min(c.lat,d.lat) > Math.max(a.lat,b.lat)) return false;
  const first = Math.ceil((Math.min(a.lon,b.lon)-Math.max(c.lon,d.lon))/TURN);
  const last = Math.floor((Math.max(a.lon,b.lon)-Math.min(c.lon,d.lon))/TURN);
  for (let i=first; i<=last; i+=1) {
    const shift = (p: WorldCoordinate): WorldCoordinate => ({ lon:p.lon+i*TURN, lat:p.lat });
    if(segmentRelation(a,b,shift(c),shift(d)).relation!==SEGMENT_RELATION.Disjoint) return true;
  }
  return false;
};

/** 順序の始点と正逆の違いだけを許容する。点数・種類・極・実頂点・辺の進み方は、すべて一致する必要がある。 */
function ringKey(ring: WorldRing): string | undefined {
  const edges = edgesOf(ring);
  if (edges === undefined) return undefined;
  const tokens = ring.points.map((p) => samePointKey(p));
  const canonical = (reverse: boolean): string => {
    const n=tokens.length;
    // 一番小さい頂点を始点にする。同じ点を巡る輪は対応を証明しない。
    let start=0;
    for(let i=1;i<n;i+=1) if(tokens[i]!<tokens[start]!) start=i;
    return Array.from({length:n},(_,j)=>{
      const i=(start+(reverse?-j:j)+n)%n;
      const [a,b]=edges[reverse?(i+n-1)%n:i]!;
      return [tokens[i],(b.lon-a.lon)*(reverse?-1:1)];
    }).map((token) => JSON.stringify(token)).join(';');
  };
  if (new Set(tokens).size !== tokens.length) return undefined;
  return JSON.stringify([ring.kind,ring.kind===WORLD_RING_KIND.Circling?ring.poleSide:null,[canonical(false),canonical(true)].sort()[0]]);
}

function pieceKey(piece: WorldPiece): string | undefined {
  const outer=ringKey(piece.outer), holes=piece.holes.map(ringKey);
  if(outer===undefined||holes.some(k=>k===undefined)) return undefined;
  return JSON.stringify([outer,holes.sort()]);
}

/** 分割の結果の片と 1 対 1 で対応し、分断線に触れない、元の面の外周の一覧。 */
export function untouchedIslands(target: LeafFeature,store: VertexStore,line: KnifeLine,result: SplitResult,points: readonly WorldCoordinate[]): SplitOutlines | undefined {
  if(line.kind!==KNIFE_LINE_KIND.Closed||result.pieces.length!==2||result.outlines!==undefined) return undefined;
  const source=resolveWorldArea(target.shape,store);
  if(source===undefined||source.length<2) return undefined;
  const blade=edgesOf(circlingCut(line)??ordinaryRing(points));
  if(blade===undefined) return undefined;
  // 元の記録が目盛り外なら、演算で同じセルに丸められていても同じ実頂点とは扱わない。
  // 展開された結果の数値誤差を吸収することと、元の座標を丸めて一致させることは別。
  const originalKeys=source.map((piece)=>{
    const exact=[piece.outer,...piece.holes].every(({points})=>points.every(p=>
      p.lon===toCell(p.lon)/QUANTIZE_SCALE && p.lat===toCell(p.lat)/QUANTIZE_SCALE));
    return exact?pieceKey(piece):undefined;
  });
  const originalCounts=new Map<string,number>();
  for(const key of originalKeys) if(key!==undefined) originalCounts.set(key,(originalCounts.get(key)??0)+1);
  const output = result.pieces.flatMap<{ piece: WorldPiece; index: number; sideIndex: number; whole: SplitSide }>((side,sideIndex) => {
    if(side.world!==undefined) return side.world.map((piece,index)=>({piece,index,sideIndex,whole:{area:oneTurnRings([piece]),world:[piece]} satisfies SplitSide}));
    return side.area.map((polygon,index)=>({piece:worldAreaOfPlanar([polygon])[0]!,index,sideIndex,whole:{area:[polygon]} satisfies SplitSide}));
  });
  const matching=new Map<string,(typeof output)[number]|null>();
  for(const item of output) {
    const key=pieceKey(item.piece);
    if(key!==undefined) matching.set(key,matching.has(key)?null:item);
  }
  const islands: SplitOutline[]=[];
  for(const [index,piece] of source.entries()) {
    const key=originalKeys[index];
    if(key===undefined||originalCounts.get(key)!==1) continue;
    const item=matching.get(key);
    if(item===undefined||item===null) continue;
    const edges=[piece.outer,...piece.holes].map(edgesOf);
    if(edges.some(e=>e===undefined)||edges.some(ring=>ring!.some(edge=>blade.some(cut=>touches(edge,cut))))) continue;
    islands.push({whole:item.whole,defaultSide:item.sideIndex as 0|1,outputIndex:item.index});
  }
  return islands.length===0?undefined:{
    fixed:[],islands:largestFirst(islands,({whole})=>whole),geometric:true,
    original:{pieces:result.pieces as readonly [SplitSide,SplitSide],edgeCuts:result.edgeCuts,cutsBeyondLine:result.cutsBeyondLine===true},
  };
}
