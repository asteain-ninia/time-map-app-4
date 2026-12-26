// B227: 独立した試験材料から、新しい .gimoza を明示したパスへ1つ作る。既存ファイルは上書きしない。
// npx vite-node scripts/measure-disjoint-material.ts --mode=tilt --out=copy.gimoza
import { writeFileSync } from 'node:fs';
import { createAnchor, createAnchorSnapshot } from '../src/domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../src/domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { FULL_WORLD_META, PRESET_BASEMAP_ID } from '../src/domain/basemap/preset';
import { createLeafFeature } from '../src/domain/feature';
import { quantizeCoordinate } from '../src/domain/geometry/quantize';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { serialize, type DomainProject } from '../src/domain/persistence';
import { createShape, createTerritoryRing, createHoleRing, type Ring } from '../src/domain/ring';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear } from '../src/domain/time/time-point';
import { createVertex, createVertexStore } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
const mode=process.argv.find(a=>a.startsWith('--mode='))?.slice(7)??'tilt';
const path=process.argv.find(a=>a.startsWith('--out='))?.slice(6);
if(path===undefined||!['tilt','tilt-hole','islands'].includes(mode))throw Error('--mode=tilt|tilt-hole|islands --out=<新しいファイル>');
const calendar=getCalendar('gregorian');
const style=createColorInfo(false,'#102030','#405060','#708090');
const tilted=()=>Array.from({length:861},(_,i)=>{
 const id=asFeatureId('face-'+i), x=-128+(i%31)*8,y=-56+Math.floor(i/31)*4;
 const steps=Array.from({length:32},(_,k)=>k/32);
 const points=[...steps.map(t=>({lon:x+8*t,lat:y})),...steps.map(t=>({lon:x+8,lat:y+4*t})),...steps.map(t=>({lon:x+8-8*t,lat:y+4})),...steps.map(t=>({lon:x,lat:y+4-4*t}))];
 const warp=(pt:{lon:number;lat:number})=>quantizeCoordinate(mode.startsWith('tilt')?{lon:pt.lon+pt.lat/4,lat:pt.lat+pt.lon/8}:pt);
 const vs=points.map(warp).map(p=>createVertex(asVertexId('v-'+p.lon+','+p.lat),p));
 const rid=asRingId(id+'-outer'),rings:Ring[]=[createTerritoryRing(rid,vs.map(v=>v.id))];
 if(mode==='tilt-hole'&&i<365){
   const hole=[{lon:x+3,lat:y+1},{lon:x+3,lat:y+3},{lon:x+7,lat:y+3},{lon:x+7,lat:y+1}].map(warp).map((p,j)=>createVertex(asVertexId(id+'-hole-'+j),p));
   vs.push(...hole);
   rings.push(createHoleRing(asRingId(id+'-hole'),hole.map(v=>v.id),rid));
 }
 const f=createLeafFeature(id,createBasicAttributes(id,0,1),style,createShape(rings));
 const anchor=createAnchor(asAnchorId(id+'-anchor'),createAnchorSnapshot([f],createVertexStore(vs)));
 return {featureId:id,series:normalizeSeries([createAnchorEntry(anchor,timePointYear(0),null)],calendar)};
});
const islands=()=>Array.from({length:861},(_,i)=>{
 const id=asFeatureId('island-'+i),block=Math.floor(i/2),x=-126+(block%21)*12,y=-63+Math.floor(block/21)*6;
 const corners:readonly (readonly [number,number])[]=i%2===0?[[x,y],[x+6,y+3]]:[[x+6,y],[x,y+3]];
 const vs:ReturnType<typeof createVertex>[]=[];const rings:ReturnType<typeof createTerritoryRing>[]=[];
 for(const [j,[a,b]] of corners.entries()){
  const steps=Array.from({length:16},(_,k)=>k/16);
  const coords=[...steps.map(t=>({lon:a+3*t,lat:b})),...steps.map(t=>({lon:a+3,lat:b+2*t})),...steps.map(t=>({lon:a+3-3*t,lat:b+2})),...steps.map(t=>({lon:a,lat:b+2-2*t}))];
  const verts=coords.map(quantizeCoordinate).map((p,k)=>createVertex(asVertexId(id+'-'+j+'-'+k),p));
  vs.push(...verts);rings.push(createTerritoryRing(asRingId(id+'-ring-'+j),verts.map(v=>v.id)));
 }
 const f=createLeafFeature(id,createBasicAttributes(id,0,1),style,createShape(rings));
 const anchor=createAnchor(asAnchorId(id+'-anchor'),createAnchorSnapshot([f],createVertexStore(vs)));
 return {featureId:id,series:normalizeSeries([createAnchorEntry(anchor,timePointYear(0),null)],calendar)};
});
const project:DomainProject={histories:mode==='islands'?islands():tilted(),settings:{calendarId:'gregorian',gridSpacingDeg:10,snapDistancePx:50,autoColorDefault:true},baseMap:{source:PRESET_BASEMAP_ID,meta:FULL_WORLD_META}};
writeFileSync(path, buildTmap({manifest:serialize(project),baseMapImage:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=','base64')}),{flag:'wx'});
