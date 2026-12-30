import {describe,expect,it} from 'vitest';
import {POINT_ICON,POINT_SIZE,DEFAULT_POINT_ICON,DEFAULT_POINT_SIZE} from '../../domain/point-appearance';
import {withPointAppearance} from '../../domain/feature';
import {pointFeature,singleAnchorHistory,DEFAULT_SETTINGS,DEFAULT_BASEMAP,DEFAULT_UI_SETTINGS} from '../../domain/persistence/fixtures';
import {createVertexStore} from '../../domain/vertex';
import {timePointYear} from '../../domain/time/time-point';
import {createCoordinate} from '../../domain/coordinate';
import {HIT_KIND} from '../../domain/selection';
import type {DomainProject} from '../../domain/persistence/index';
import {buildFeaturePrimitives,DEFAULT_SCREEN_SIZES,DEFAULT_LABEL_THRESHOLDS} from '../../render/feature-layer';
import {Canvas2DMapRenderer} from '../../render/canvas2d-renderer';
import {FakeCanvasSurface} from '../../render/fake-canvas';
import {worldToScreen,screenToWorld} from '../../render/vtransform';
import {buildCommittedFeatures} from './committed-features';
import {buildActiveFeatureHandlePrimitives,buildEditPreviewPrimitives} from './active-feature-handles';
import {liveHitTestAt,verticesNearPoint} from './live-hit-test';
import {DEFAULT_FILTER_STATE} from '../discovery/index';

const DISPLAY={globalDepth:0,focus:{originId:null,depth:0,emphasize:false}} as const;
const viewport={widthCss:480,heightCss:360,devicePixelRatio:1};
const time=timePointYear(1000);
const combos=Object.values(POINT_ICON).flatMap(icon=>Object.values(POINT_SIZE).map(size=>({icon,size,radius:size==='small'?3:size==='large'?8:5})));

describe('B890 点の形・大きさを描画から掴む所まで渡す',()=>{
  it.each(combos)('$icon / $size は全倍率で同じ形・寸法になり、選択ハンドルも追従する',({icon,size,radius})=>{
    const pt=pointFeature('pt','首都',179,10),feature=withPointAppearance(pt.feature,icon,size),store=createVertexStore([pt.vertex]);
    const root:DomainProject={histories:[singleAnchorHistory('pt',[feature],store,0)],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,uiSettings:DEFAULT_UI_SETTINGS};
    const committed=buildCommittedFeatures(root,time,feature.id,DISPLAY);
    const novel=icon!==DEFAULT_POINT_ICON||size!==DEFAULT_POINT_SIZE;
    for(const camera of [{centerLon:179,centerLat:10,zoom:4},{centerLon:-181,centerLat:10,zoom:40},{centerLon:539,centerLat:10,zoom:80}]){
      const opts={camera,viewport,sizes:DEFAULT_SCREEN_SIZES,thresholds:{...DEFAULT_LABEL_THRESHOLDS,pointMinZoom:0}};
      const prims=buildFeaturePrimitives(committed,opts);
      const marker=prims.find(p=>p.kind==='point')!;
      const name=prims.find(p=>p.kind==='label')!;
      expect(marker.radiusPx).toBe(radius);
      expect(marker.icon).toBe(novel?icon:undefined);
      expect(name.offsetPx).toEqual({x:radius+6,y:0});
      const surf=new FakeCanvasSurface(),renderer=new Canvas2DMapRenderer(surf,{camera,viewport});
      renderer.drawBatch({primitives:[marker]});
      if(icon==='circle')expect(surf.ctx.arcs).toEqual([expect.objectContaining({x:240,y:180,r:radius})]);
      else if(icon==='double-circle')expect(surf.ctx.arcs).toHaveLength(2);
      else if(icon==='square')expect(surf.ctx.rects).toEqual([{x:240-radius,y:180-radius,w:2*radius,h:2*radius}]);
      else {
        expect(surf.ctx.moveTos).toHaveLength(1);
        expect(surf.ctx.moveTos[0]).toEqual(expect.objectContaining({x:expect.closeTo(240),y:180-radius}));
        expect(surf.ctx.lineTos).toHaveLength(icon==='triangle'?2:9);
      }

      const hit=(dx:number,dy:number,handlesDrawn:boolean,grabRadius=8)=>{
        const point={x:240+dx,y:180+dy},world=screenToWorld(point,camera,viewport);
        return liveHitTestAt({root,time,displayControl:DISPLAY,point,toScreen:p=>worldToScreen(p,camera,viewport),wrap:{camera,viewport},handlesDrawn,activeFeature:handlesDrawn?feature.id:null,radiusPx:grabRadius},createCoordinate(world.lon,world.lat));
      };
      const near=(dx:number,dy:number,grabRadius=8)=>{
        const point={x:240+dx,y:180+dy},world=screenToWorld(point,camera,viewport);
        return verticesNearPoint({root,time,displayControl:DISPLAY,point,toScreen:p=>worldToScreen(p,camera,viewport),wrap:{camera,viewport},handlesDrawn:true,radiusPx:grabRadius},createCoordinate(world.lon,world.lat));
      };
      for(const [dx,dy] of [[0,0],[0,7.99],[0,-radius-2.9]]){
        expect(hit(dx!,dy!,false)).toMatchObject({kind:HIT_KIND.FeatureBody,featureId:feature.id});
        expect(hit(dx!,dy!,true)).toMatchObject({kind:HIT_KIND.Vertex,featureId:feature.id});
        expect(near(dx!,dy!).map(x=>x.featureId)).toEqual([feature.id]);
      }
      const topMiss=-Math.max(8,radius+3)-.1;
      expect(hit(0,topMiss,false).kind).toBe(HIT_KIND.Empty);
      expect(hit(0,topMiss,true).kind).toBe(HIT_KIND.Empty);
      expect(near(0,topMiss)).toEqual([]);
      // 高倍率では既存の中心円が 16px に広がる。輪郭の余白まで 11px には増やさない。
      // この 15 種の輪郭 + 3px はすべて、中心半径 16px より内側に収まる。
      for (const grab of [8,12,16]) {
        const reach=Math.max(grab,radius+3);
        expect(hit(0,-reach+.01,false,grab).kind).toBe(HIT_KIND.FeatureBody);
        expect(hit(0,-reach-.01,false,grab).kind).toBe(HIT_KIND.Empty);
        expect(hit(0,-reach-.01,true,grab).kind).toBe(HIT_KIND.Empty);
        expect(near(0,-reach-.01,grab)).toEqual([]);
      }
      if(icon==='square') {
        expect(hit(radius+2,radius+2,false).kind).toBe(HIT_KIND.FeatureBody);
        expect(hit(radius+2,radius+2,true).kind).toBe(HIT_KIND.Vertex);
        const outside=Math.max(8/Math.SQRT2,radius+3/Math.SQRT2)+.01;
        expect(hit(outside,outside,false).kind).toBe(HIT_KIND.Empty);
      }
      if(icon==='circle'&&radius===8)expect(hit(radius,radius,false).kind).toBe(HIT_KIND.Empty);
    }
    const handles=buildActiveFeatureHandlePrimitives(root,time,feature.id,DISPLAY,null,undefined,undefined,undefined,DEFAULT_FILTER_STATE,{ownerFeatureId:feature.id,selectedVertexIds:new Set([feature.vertexId])});
    const h=handles.find(p=>p.kind==='handle')!;
    expect(h.radiusPx).toBe(radius);
    expect(h.pointIcon).toBe(novel?icon:undefined);
    expect(h.ring?.radiusPx).toBe(radius+3);
    const preview=buildEditPreviewPrimitives(feature,store).find(p=>p.kind==='point')!;
    expect(preview.radiusPx).toBe(radius);
    expect(preview.icon).toBe(novel?icon:undefined);
  });
});

describe('大四角の選択輪だけが地図の端に見えるとき', () => {
  it.each([-1,0,1])('%i 周目でも左右の端で、見えている縁を掴める', (turn) => {
    const camera = {centerLon:360*turn, centerLat:0, zoom:4};
    const toScreen = (p: {lon:number;lat:number}) => worldToScreen(p,camera,viewport);
    for (const side of [-1,1]) {
      // 中心が左端または右端から9px外、本体の8pxは見えないが選択輪は2px画面に入る。
      const lon = side*(viewport.widthCss/2+9)/camera.zoom;
      const pt=pointFeature('edge','境',lon,0), feature=withPointAppearance(pt.feature,'square','large');
      const root:DomainProject={histories:[singleAnchorHistory('edge',[feature],createVertexStore([pt.vertex]),0)],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,uiSettings:DEFAULT_UI_SETTINGS};
      const handles=buildActiveFeatureHandlePrimitives(root,time,feature.id,DISPLAY,null,undefined,undefined,undefined,DEFAULT_FILTER_STATE,{ownerFeatureId:feature.id,selectedVertexIds:new Set([feature.vertexId])});
      const surface=new FakeCanvasSurface(),renderer=new Canvas2DMapRenderer(surface,{camera,viewport});
      renderer.drawBatch({primitives:handles});
      const ring = surface.ctx.rects.find(rect => rect.w === 22);
      expect(ring).toBeDefined();
      const edge = side < 0 ? 0 : viewport.widthCss;
      expect(side < 0 ? ring!.x+ring!.w : ring!.x).toBe(edge-2*side);
      for (const [inset, accepts] of [[1,true],[3,false]] as const) {
        const point = {x:edge-inset*side,y:viewport.heightCss/2},world=screenToWorld(point,camera,viewport);
        const input={root,time,displayControl:DISPLAY,point,toScreen,wrap:{camera,viewport},handlesDrawn:true,activeFeature:feature.id};
        expect(liveHitTestAt(input,world).kind).toBe(accepts?HIT_KIND.Vertex:HIT_KIND.Empty);
        expect(verticesNearPoint(input,world).map(v=>v.vertexId)).toEqual(accepts?[feature.vertexId]:[]);
      }
    }
  });
});
