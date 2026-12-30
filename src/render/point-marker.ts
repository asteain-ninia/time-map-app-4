// Q302: one screen-space geometry for point symbols, labels, handles and hit tests.
import type { PointIcon, PointSize } from '../domain/point-appearance';
import type { ScreenPoint } from './vtransform';

export const DEFAULT_POINT_RADIUS_PX = 5;
export const MAX_POINT_RADIUS_PX = 8;
const POINT_OUTLINE_ALLOWANCE_PX = 3;

export function pointMarkerRadiusPx(size?: PointSize, medium = DEFAULT_POINT_RADIUS_PX): number {
  switch (size) {
    case 'small': return 3;
    case 'large': return 8;
    default: return medium;
  }
}

const SQUARE: readonly ScreenPoint[] = [{x:-1,y:-1},{x:1,y:-1},{x:1,y:1},{x:-1,y:1}];
const TRIANGLE: readonly ScreenPoint[] = [{x:0,y:-1},{x:Math.sqrt(3)/2,y:.5},{x:-Math.sqrt(3)/2,y:.5}];
const STAR: readonly ScreenPoint[] = Array.from({length:10}, (_,i) => {
  const angle = -Math.PI/2 + Math.PI*i/5, r = i%2 === 0 ? 1 : .45;
  return {x:Math.cos(angle)*r,y:Math.sin(angle)*r};
});

/** Coordinates in units of the marker radius. Circle and double circle use circular outlines. */
export function pointMarkerVertices(icon: PointIcon | undefined): readonly ScreenPoint[] | undefined {
  switch (icon) {
    case 'square': return SQUARE;
    case 'triangle': return TRIANGLE;
    case 'star': return STAR;
    default: return undefined;
  }
}

/** Actual screen-space outer contour, also used at a larger radius for selection outlines. */
export function tracePointMarker(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, icon?: PointIcon): void {
  if (icon === 'square') { ctx.rect(x-radius,y-radius,2*radius,2*radius); return; }
  const vertices = pointMarkerVertices(icon);
  if (vertices === undefined) { ctx.arc(x,y,radius,0,2*Math.PI); return; }
  ctx.moveTo(x+vertices[0]!.x*radius,y+vertices[0]!.y*radius);
  for (const p of vertices.slice(1)) ctx.lineTo(x+p.x*radius,y+p.y*radius);
  ctx.closePath();
}

/** Two concentric strokes, each contained in the outer marker radius; no image asset. */
export function drawDoublePointMarker(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string): void {
  const stroke = Math.max(1,radius*.22);
  ctx.strokeStyle=color;
  ctx.lineWidth=stroke;
  for (const factor of [1,.45]) {
    ctx.beginPath();
    ctx.arc(x,y,Math.max(0,radius*factor-stroke/2),0,2*Math.PI);
    ctx.stroke();
  }
}

function segmentDistanceSq(x:number,y:number,ax:number,ay:number,bx:number,by:number):number {
  const dx=bx-ax,dy=by-ay,denom=dx*dx+dy*dy;
  const t=denom===0?0:Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/denom));
  return (x-ax-t*dx)**2+(y-ay-t*dy)**2;
}

/** Keep the existing centre grab circle (§M-11); custom marker edges can extend it.
 * The outline allowance is at most 3px even when high zoom enlarges the centre circle.
 * The double circle is one target, including the transparent gap between its rings.
 */
export function pointMarkerContains(icon: PointIcon | undefined, radius: number, grabRadius: number, x:number,y:number):boolean {
  const distanceSq = x * x + y * y;
  if (distanceSq <= grabRadius * grabRadius) return true;
  const pad = outlineAllowance(grabRadius);
  const r=Math.max(0,radius+Math.min(0,grabRadius-DEFAULT_POINT_RADIUS_PX));
  const polygon=pointMarkerVertices(icon);
  if(polygon===undefined||r===0) return distanceSq<=(r+pad)**2;
  let inside=false,best=Infinity;
  let a=polygon.at(-1)!;
  for(const b of polygon){
    const ax=a.x*r,ay=a.y*r,bx=b.x*r,by=b.y*r;
    if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)inside=!inside;
    best=Math.min(best,segmentDistanceSq(x,y,ax,ay,bx,by));
    a=b;
  }
  return inside||best<=pad*pad+1e-12;
}

function outlineAllowance(grabRadius: number): number {
  return Math.min(POINT_OUTLINE_ALLOWANCE_PX, Math.max(0, grabRadius - DEFAULT_POINT_RADIUS_PX));
}

/** Broad phase only; nonpoint exact hit tests still use their original radius. */
export function maxPointGrabReachPx(grabRadius:number):number {
  const pad = outlineAllowance(grabRadius);
  const r=Math.max(0,MAX_POINT_RADIUS_PX+Math.min(0,grabRadius-DEFAULT_POINT_RADIUS_PX));
  return Math.max(grabRadius,Math.SQRT2*r+pad);
}
