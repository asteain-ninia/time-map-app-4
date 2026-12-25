// B522: 単一行の重なりの解決予告に渡された描画形と、確定後の実記録の形を比べる。
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { history, leafTile } from '../domain/deletion/fixtures';
import { createCoordinate } from '../domain/coordinate';
import { wrapLonDeg } from '../domain/geo/longitude';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import { checkRepairConsistency, type DomainProject } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { Canvas2DMapRenderer } from '../render/canvas2d-renderer';
import type { Conflict } from '../domain/consistency';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { leafShapeAt } from './live-lookup';
import { PREVIEW_COLORS, type ConflictPreview, type ConflictShapes, type PreviewOptions } from './conflict/preview';
import type { SessionStore } from './state/store';

interface Capture { conflict: Conflict; shapes: ConflictShapes; options: PreviewOptions; made: ConflictPreview }
const harness = vi.hoisted(() => ({ stores: [] as unknown[], previews: [] as Capture[] }));
vi.mock('./state/store', async importActual => {
  const real = await importActual<typeof import('./state/store')>();
  return { ...real, createSessionStore: (options: never) => {
    const s: unknown = real.createSessionStore(options);
    harness.stores.push(s); return s;
  } };
});
vi.mock('./conflict/preview', async importActual => {
  const real = await importActual<typeof import('./conflict/preview')>();
  return { ...real, buildConflictPreview: (conflict: Conflict, shapes: ConflictShapes, options: PreviewOptions) => {
    const made = real.buildConflictPreview(conflict, shapes, options);
    harness.previews.push({ conflict, shapes, options, made });
    return made;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); harness.stores.length = 0; harness.previews.length = 0; });
type Tile = ReturnType<typeof leafTile>;
const tile = (id:string,x:number,y:number,w:number,h:number,name:string):Tile=>{
  const t=leafTile(id,x,y,w,h);
  return {...t,feature:withName(t.feature,name),vertices:t.vertices.map(v=>({...v,coordinate:createCoordinate(wrapLonDeg(v.coordinate.lon),v.coordinate.lat)}))};
};
const project=(...tiles:Tile[]):DomainProject=>({...buildEmptyProject(),histories:tiles.map(t=>history(String(t.feature.id),[{year:1000,features:[t.feature],vertices:t.vertices}]))});
const rect=(w:number,s:number,e:number,n:number)=>[[w,s],[e,s],[e,n],[w,n]] as const;
const cases=[
  {name:'日付変更線',root:()=>project(tile('A',165,0,25,30,'国A')),points:rect(-178,-5,-158,35),center:183.5,span:37,overlap:240,a:750,b:800},
  {name:'165度西へ移した対照',root:()=>project(tile('A',0,0,25,30,'国A')),points:rect(17,-5,37,35),center:18.5,span:37,overlap:240,a:750,b:800},
  {name:'完全に覆う',root:()=>project(tile('A',0,0,40,30,'国A')),points:rect(12,10,27,20),center:20,span:40,overlap:150,a:1200,b:150},
  {name:'修復の入口',root:()=>project(tile('A',165,0,25,30,'国A'),tile('B',182,-5,20,40,'新しい国C')),points:undefined,center:183.5,span:37,overlap:240,a:750,b:800},
] as const;
type Case=typeof cases[number];
const latest=():Capture=>{const c=harness.previews.at(-1);if(c===undefined)throw Error('予告が描かれない');return c;};
const polygons=(c:Capture,role:'priority'|'remaining'|'overlap'):GeoMultiPolygon=>c.made.primitives.flatMap(p=>p.kind==='shape'&&p.fill===PREVIEW_COLORS[role]?p.pieces.map(poly=>poly.map(r=>r.map(p=>createCoordinate(p.lon,p.lat)))):[]);

/** 独立した直交図形の検算。全境界の経緯度目盛りから開いたセルを作り、各形の内外を±360の写しで調べる。
 * 生産側の差分・面積・座標整列は使わない。矩形だけでなく穴や飛び地も評価する。 */
function compareCells(a:GeoMultiPolygon,b:GeoMultiPolygon):{a:number;b:number;symmetric:number}{
  const all=[...a,...b].flat(2);
  const xs=[...new Set([-180,180,...all.map(p=>wrapLonDeg(p.lon))])].sort((x,y)=>x-y);
  const ys=[...new Set(all.map(p=>p.lat))].sort((x,y)=>x-y);
  const inside=(mp:GeoMultiPolygon,x:number,y:number):boolean=>mp.some(poly=>[-720,-360,0,360,720].some(turn=>{
    const px=x+turn;
    const inRing=(ring:GeoMultiPolygon[number][number]):boolean=>{
      let hit=false;
      for(let i=0;i<ring.length;i++){
        const p=ring[i]!,q=ring[(i+1)%ring.length]!;
        if((p.lat>y)!==(q.lat>y)&&px<p.lon+(q.lon-p.lon)*(y-p.lat)/(q.lat-p.lat))hit=!hit;
      }
      return hit;
    };
    return poly[0]!==undefined&&inRing(poly[0])&&!poly.slice(1).some(inRing);
  }));
  let areaA=0,areaB=0,symmetric=0;
  for(let i=1;i<xs.length;i++)for(let j=1;j<ys.length;j++){
    const w=xs[i-1]!,e=xs[i]!,s=ys[j-1]!,n=ys[j]!;
    const p=inside(a,(w+e)/2,(s+n)/2),q=inside(b,(w+e)/2,(s+n)/2),area=(e-w)*(n-s);
    if(p)areaA+=area;if(q)areaB+=area;if(p!==q)symmetric+=area;
  }
  return {a:areaA,b:areaB,symmetric};
}
async function toConflict(c:Case):Promise<AppBench>{
  const app=await mountApp(()=>harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,c.root());
  if(c.points===undefined){
    expect(app.has('repair-dialog')).toBe(true);
    const options=Array.from(document.querySelectorAll('[data-testid$="-choose-subtraction"]'));
    expect(options).toHaveLength(1);
    await app.click(options[0]!.getAttribute('data-testid')!);
    await app.click('repair-apply');
  }else{
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(1200);await app.click('mode-view');await app.click('tool-add.area');
    await app.click('option-snap-button');
    if((screen.getByTestId('snap-enabled') as HTMLInputElement).checked)await app.click('snap-enabled');
    if(screen.getByTestId('option-snap-button').getAttribute('aria-expanded')==='true')await app.click('option-snap-button');
    expect(app.store.getState().snapSettings.enabled).toBe(false);
    for(const [x,y] of c.points)await app.tap('add-input-layer',x,y);
    expect(app.text('add-vertex-count')).toBe('4');
    await app.click('add-complete');
    const parent=screen.queryByTestId('add-parent');
    if(parent!==null)fireEvent.change(parent,{target:{value:''}});
    fireEvent.change(screen.getByTestId('add-name'),{target:{value:'新しい国C'}});
    await app.click('add-save');
  }
  await waitFor(()=>expect(app.has('conflict-dialog'),app.text('statusbar-result')).toBe(true),{timeout:15000});
  return app;
}
function camera(c:Case,preview:Capture):void{
  const {camera}=preview.made;
  const {viewport}=preview.options;
  const latSpan=c.name==='完全に覆う'?30:40;
  expect(wrapLonDeg(camera.centerLon-c.center)).toBeCloseTo(0,6);
  expect(camera.centerLat).toBeCloseTo(15,6);
  expect(camera.zoom).toBeCloseTo(Math.min(viewport.widthCss/(c.span*1.3),viewport.heightCss/(latSpan*1.3)),6);
}
describe('B522: 予告と確定の単一行',()=>{
  it.each(cases.flatMap(c=>[false,true].map(keepNew=>({c,keepNew}))))('$c.name 新しい国を残す=$keepNew',async({c,keepNew})=>{
    const draw=vi.spyOn(Canvas2DMapRenderer.prototype,'drawBatch');
    const app=await toConflict(c);
    const rows=Array.from(document.querySelectorAll('[data-testid^="conflict-row-select-"]'));
    expect(rows).toHaveLength(1);
    await app.click(rows[0]!.getAttribute('data-testid')!);
    const before=latest();
    const {a,b}=before.conflict;
    const newId=a.displayName==='新しい国C'?a.featureId:b.featureId;
    const oldId=a.displayName==='国A'?a.featureId:b.featureId;
    expect(newId).not.toBe(oldId);
    const prefer=keepNew?newId:oldId,other=keepNew?oldId:newId;
    // 両方を切り替えるが最後に選んだ行だけ確定し、実際の記録と比較する。
    for(const id of [other,prefer]){
      const testId=`policy-${before.conflict.id}-${String(id)}`;
      await app.click(testId);expect(screen.getByTestId(testId)).toBeChecked();
      const current=latest();
      expect(current.options.priorityFeatureId).toBe(id);
      expect(draw.mock.calls.some(([batch])=>batch.primitives===current.made.primitives)).toBe(true);
    }
    const final=latest();
    const predictedPriority=polygons(final,'priority'),predictedRemaining=polygons(final,'remaining');
    await app.click('conflict-apply');await app.flush();
    await waitFor(()=>expect(app.has('conflict-dialog')).toBe(false),{timeout:15000});
    if(c.points===undefined){expect(app.has('repair-dialog')).toBe(false);await app.moveTo(1200);}
    const root=app.store.getState().domain,time=app.store.getState().currentTime;
    expect(checkRepairConsistency(root,getCalendar(root.settings.calendarId)).ok).toBe(true);
    const actualPriority=leafShapeAt(root,time,prefer)??[],actualRemaining=leafShapeAt(root,time,other)??[];
    expect(compareCells(predictedPriority,actualPriority)).toEqual({a:keepNew?c.b:c.a,b:keepNew?c.b:c.a,symmetric:0});
    const remaining=(keepNew?c.a:c.b)-c.overlap;
    expect(compareCells(predictedRemaining,actualRemaining)).toEqual({a:remaining,b:remaining,symmetric:0});
    expect(compareCells(polygons(final,'overlap'),final.conflict.overlap)).toEqual({a:c.overlap,b:c.overlap,symmetric:0});
    camera(c,before);camera(c,final);
  },30000);
});
