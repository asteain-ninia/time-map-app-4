import { describe, expect, it } from 'vitest';
import { fitHalf, placeSquareGrid, placeSquareScene, worldBand, type SceneBox } from '../../e2e/__bughunt__/scene-layout';
import { pressedPole } from '../domain/world-ring/pole-press';
import { createCoordinate } from '../domain/coordinate';
import { DEFAULT_SNAP_TOLERANCE_PX } from '../ui/state/session';

const cameraBox = (x:number,y:number,width:number,height:number,zoom:number,centerLon=0,centerLat=0):SceneBox =>
  ({x,y,width,height,camera:{zoom,centerLon,centerLat}});
function checkPoint(b:SceneBox,x:number,y:number) {
  const c=b.camera!;
  const lon=c.centerLon+(x-b.x-b.width/2)/c.zoom;
  const lat=c.centerLat-(y-b.y-b.height/2)/c.zoom;
  expect(lon).toBeGreaterThan(-180);expect(lon).toBeLessThan(180);
  expect(lat).toBeGreaterThan(-90);expect(lat).toBeLessThan(90);
  expect(pressedPole(createCoordinate(lon,lat),DEFAULT_SNAP_TOLERANCE_PX/c.zoom)).toBeUndefined();
  expect(x).toBeGreaterThan(b.x);expect(x).toBeLessThan(b.x+b.width);
  expect(y).toBeGreaterThan(b.y);expect(y).toBeLessThan(b.y+b.height);
}
describe('実カメラの世界の帯と探索の配置',()=>{
  it('箱のサイズだけから仮定せず、カメラの値から変換する',()=>{
    const b=cameraBox(10,50,1000,500,2,15,-5);
    expect(worldBand(b)).toEqual({left:120,right:840,top:110,bottom:470});
  });
  it.each([
    cameraBox(0,0,800,600,800/360),
    cameraBox(20,70,940,416,416/180),
    cameraBox(20.2,70.7,1000,550,2),
    cameraBox(20.1,70.4,1000,480,2.1,10,5),
    cameraBox(20,70,912,498.8,912/360),
  ])('巣・切り線・格子の点を実際の極と回り込みの内側に置く (%j)', b=>{
    const opts={avoidTopChrome:false,min:100,name:'nest'};
    const half=fitHalf(b,230,opts);
    const nest=placeSquareScene(b,{fx:.5,fy:.5,half,...opts});
    for(const x of [nest.cx-half,nest.cx+half]) for(const y of [nest.cy-half,nest.cy+half]) checkPoint(b,x,y);
    const cutOpts={avoidTopChrome:true,min:40,pierceExtra:40,name:'cut'};
    const cutHalf=fitHalf(b,95,cutOpts);
    const cut=placeSquareScene(b,{fx:.5,fy:.5,half:cutHalf,pierce:cutHalf+40,...cutOpts});
    checkPoint(b,cut.cx,cut.cutTopY);checkPoint(b,cut.cx,cut.cutBottomY);
    const grid=placeSquareGrid(b,{half:20,step:60,cols:5,rows:5,name:'grid'});
    for(let r=0;r<5;r++) for(let c=0;c<5;c++)
      for(const dx of [-20,20]) for(const dy of [-20,20]) checkPoint(b,grid.x+c*60+dx,grid.y+r*60+dy);
  });
  it('格子の希望位置を移し、数・間隔・半径は残す。入らないときは断る',()=>{
    const b=cameraBox(0,0,800,600,800/360);
    const grid=placeSquareGrid(b,{half:14,step:46,cols:6,rows:3,name:'t2-grid',preferredOrigin:{x:285,y:60}});
    expect(grid.x).toBe(285);expect(grid.y).toBeGreaterThan(60);
    expect(()=>placeSquareGrid(cameraBox(0,0,400,300,1),{half:20,step:60,cols:5,rows:5,name:'grid'})).toThrow('does not fit');
  });
});
