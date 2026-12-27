// 探索の場面配置だけを検査する。実 App のポインタ入口と既定の吸着を使う。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { fitHalf, placeSquareGrid, placeSquareScene, worldBand, type SceneBox } from '../../e2e/__bughunt__/scene-layout';
import type { DomainProject } from '../domain/persistence/index';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { hist, project } from './fixtures-vanish-shape';
import { face } from './fixtures-world-circling';
import type { SessionStore } from './state/store';
import { ADD_STRINGS } from './add/strings';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });
async function open(world = project([])) {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world);
  await app.moveTo(1150);
  await app.click('mode-view');
  await app.click('tool-add.area');
  return app;
}
function liveBox(): SceneBox {
  const el = screen.getByTestId('map-input-layer');
  const { x, y, width, height } = el.getBoundingClientRect();
  return { x, y, width, height, camera: {
    zoom: Number(el.dataset.zoom), centerLat: Number(el.dataset.panY), centerLon: Number(el.dataset.panX),
  } };
}
async function draw(app: AppBench, cx: number, cy: number, half: number) {
  const b = liveBox(), c = b.camera!;
  const counts: string[] = [];
  for (const [x,y] of [[cx-half,cy-half],[cx+half,cy-half],[cx+half,cy+half],[cx-half,cy+half]] as const) {
    await app.tap('add-input-layer',
      c.centerLon + (x - b.x - b.width / 2) / c.zoom,
      c.centerLat - (y - b.y - b.height / 2) / c.zoom);
    counts.push(app.text('add-vertex-count'));
  }
  return counts;
}
async function save(app: AppBench, parent?: string) {
  const previous = app.text('app-active-feature');
  await app.click('add-complete');
  expect(app.has('add-save')).toBe(true);
  if (parent !== undefined) act(() => fireEvent.change(screen.getByTestId('add-parent'), { target: { value: parent } }));
  act(() => fireEvent.change(screen.getByTestId('add-name'), { target: { value: '探索の面' } }));
  await app.click('add-save');
  await waitFor(() => expect(app.has('add-save')).toBe(false));
  const id = app.text('app-active-feature');
  expect(id).toMatch(/\S/);
  expect(id).not.toBe(previous);
  return id;
}
describe('探索の地図内の角', () => {
  it('t2 の旧10px余白は極への吸着で確定を断る。実カメラと余白を使うと確定する', async () => {
    const app = await open();
    const b = liveBox();
    const oldBox = { x: b.x, y: b.y, width: b.width, height: b.height };
    const opts = { avoidTopChrome: false, min: 100, name: 't2-nest' };
    const oldHalf = fitHalf(oldBox, 230, opts);
    const old = placeSquareScene(oldBox, { fx: .5, fy: .5, half: oldHalf, ...opts });
    expect(await draw(app, old.cx, old.cy, oldHalf)).toEqual(['1','2','3','4']);
    await app.click('add-complete');
    expect(app.text('add-message')).toBe(ADD_STRINGS.polesAdjacentRefused);
    expect(app.has('add-save')).toBe(false);
    await app.click('add-cancel');
    const half = fitHalf(b, 230, opts);
    const next = placeSquareScene(b, { fx: .5, fy: .5, half, ...opts });
    expect(await draw(app, next.cx, next.cy, half)).toEqual(['1','2','3','4']);
    await save(app);
  });
  it.each([[230,5,.74],[150,6,.72]] as const)('入れ子 %i の深さ %i を変えず確定する', async (requested,depth,ratio)=>{
    const app=await open(), b=liveBox();
    const opts={avoidTopChrome:false,min:100,name:'nest'};
    let half=fitHalf(b,requested,opts);
    const nest=placeSquareScene(b,{fx:.5,fy:requested===230?.5:.42,half,...opts});
    let parent:string|undefined;
    const ids=new Set<string>();
    for(let i=0;i<depth;i++){
      expect(await draw(app,nest.cx,nest.cy,half)).toEqual(['1','2','3','4']);
      parent=await save(app,parent);
      ids.add(parent);
      half=Math.round(half*ratio);
    }
    expect(ids.size).toBe(depth);
  });
  it('旧 grid-0-0 は世界の北側に出る。地図内に置き直すと4点の面が確定する', async () => {
    const app = await open();
    const b = liveBox();
    expect(b.y + 14).toBeLessThan(worldBand(b).top);
    const old = await draw(app, b.x + 32, b.y + 34, 20);
    expect(old).toEqual(['1','2','3','4']);
    await app.click('add-complete');
    expect(app.has('add-save')).toBe(false);
    expect(app.text('add-message')).toContain('面積がありません');
    await app.click('add-cancel');
    const grid = placeSquareGrid(b, { half: 20, step: 60, cols: 5, rows: 5, name: 'r1-grid' });
    expect(await draw(app, grid.x, grid.y, 20)).toEqual(['1','2','3','4']);
    await save(app);
  });
  it('横長の箱で日付変更線の外へ出た旧 grid は反対側の面に2点を断られる', async () => {
    const f = face('B', { at: [[145,55],[179.9,55],[179.9,76],[145,76]] });
    const app = await open(project([hist('B', [{year:1000,features:[f.feature],vertices:f.vertices}])]));
    // 幅940×高さ416では世界の西端が x=54。旧 grid の左2隅は
    // 日付変更線の向こうへ回り込む。経緯度を実Appの入口へ渡して再現。
    const b = { x:0, y:0, width:940, height:416, camera:{zoom:416/180,centerLon:0,centerLat:0} };
    const tapScene = async (cx:number,cy:number) => {
      const counts:string[] = [], messages:string[] = [];
      for(const [x,y] of [[cx-20,cy-20],[cx+20,cy-20],[cx+20,cy+20],[cx-20,cy+20]] as const) {
        await app.tap('add-input-layer',(x-470)/b.camera.zoom,(208-y)/b.camera.zoom);
        counts.push(app.text('add-vertex-count')); messages.push(app.text('add-message'));
      }
      return {counts,messages};
    };
    const old=await tapScene(32,34);
    expect(old.counts).toEqual(['1','2','2','2']);
    expect(old.messages[2]).toContain('面の頂点は他の面の内側に配置できません');
    expect(old.messages[3]).toContain('面の頂点は他の面の内側に配置できません');
    expect(app.has('add-save')).toBe(false);
    await app.click('add-cancel');
    const next=placeSquareGrid(b,{half:20,step:60,cols:5,rows:5,name:'r1-grid'});
    expect((await tapScene(next.x,next.y)).counts).toEqual(['1','2','3','4']);
    await save(app);
  });

});
