import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { checkConsistency, type DomainProject } from '../domain/persistence';
import { CAL } from '../domain/persistence/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { readRailObservation } from './e2e/rail-observation';
import { PROPERTY_STRINGS } from './property/messages';
import { featureByIdAt } from './live-lookup';

vi.mock('./state/store', async load => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(()=>{cleanup();vi.restoreAllMocks();});
const a=leafTile('a',0,0,20,20),b=leafTile('b',20,0,20,20,undefined,[a]);
const names={a:'甲',b:'乙'} as const;
type Key=keyof typeof names;
function project(first:Key):DomainProject {
  const tiles={a,b};
  const order: Key[] = [first,first==='a'?'b':'a'];
  return {...buildEmptyProject(),histories:order.map(id=>history(id,[
    {year:1000,features:[withName(tiles[id].feature,names[id])],vertices:tiles[id].vertices},
  ]))};
}
async function setup(first:Key,world=project(first)){
  expect(checkConsistency(world,CAL).inconsistencies).toEqual([]);
  const app=await mountApp(latestStore,world);
  await app.moveTo(1100);await app.click('mode-view');await app.click('tool-edit.vertex');
  await app.click('sidebar-tab-properties');
  return app;
}
const selected=(app:AppBench)=>[...app.store.getState().selection.vertexIds].map(String).sort();
function target(app:AppBench,id:Key){
  expect(app.store.getState().selection.activeFeature).toBeNull();
  expect(app.text('property-title-name')).toBe(names[id]);
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue(names[id]);
  expect(readRailObservation()!.getAnchorLaneStats().featureId).toBe(fid(id));
}
describe('B1329 共有角を含む頂点選択から右欄の対象を決める',()=>{
  it.each(['a','b'] as const)('記録の先頭%s: 甲の私有角を押してから甲だけ囲むと、右欄と帯も甲',async first=>{
    const app=await setup(first);
    // 地物本体は選ばず、矩形選択の前に甲だけの角を1個選ぶ。
    await app.tap('map-input-layer',0,0);target(app,'a');
    await app.drag([-10,-10],[24,30]);
    expect(app.store.getState().selection.vertexOwner).toBe('a');
    expect(selected(app)).toEqual(a.vertices.map(v=>String(v.id)).sort());
    target(app,'a');
    const before=app.store.getState().domain.histories.find(h=>h.featureId===fid('b'))!;
    act(()=>fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel),{target:{value:'甲の新名'}}));await app.flush();
    await app.click('save-button');await app.flush();
    expect(featureByIdAt(app.store.getState().domain,app.store.getState().currentTime,fid('a'))?.attributes.name).toBe('甲の新名');
    expect(app.store.getState().domain.histories.find(h=>h.featureId===fid('b'))).toEqual(before);
  });
  it.each(['a','b'] as const)('記録の先頭%s: 共有角だけなら従来の持ち主を使う',async first=>{
    const app=await setup(first);
    await app.drag([17,-10],[23,30]);
    expect(selected(app)).toEqual(['v-a-1','v-a-2']);
    target(app,first);
  });
  it('甲が先でも乙の私有角を選んでから乙の4角を囲むと乙',async()=>{
    const app=await setup('a');
    await app.tap('map-input-layer',40,0);target(app,'b');
    await app.drag([50,-10],[16,30]);
    expect(selected(app)).toEqual(b.vertices.map(v=>String(v.id)).sort());
    expect(app.store.getState().selection.vertexOwner).toBe('b');
    target(app,'b');
  });
  it('共有する2角の最初の持ち主が別々でも、共通の持ち主が甲と乙の2件なら従来の複数案内',async()=>{
    const c=leafTile('c',20,20,20,20,undefined,[a,b]);
    const d=leafTile('d',20,-20,20,20,undefined,[a,b]);
    const world=project('b');
    const app=await setup('b',{...world,histories:[
      history('c',[{year:1000,features:[c.feature],vertices:c.vertices}]),
      history('d',[{year:1000,features:[d.feature],vertices:d.vertices}]),...world.histories,
    ]});
    await app.tap('map-input-layer',0,0);target(app,'a');
    await app.drag([17,-10],[23,30]);
    expect(selected(app)).toEqual(['v-a-1','v-a-2']);
    expect(app.store.getState().selection.vertexOwner).toBe('a');
    expect(app.text('property-guidance')).toContain(PROPERTY_STRINGS.multipleFeatures);
    expect(readRailObservation()!.getAnchorLaneStats().featureId).toBe('');
  });
  it('乙が先でも甲の私有角だけなら甲',async()=>{
    const app=await setup('b');
    await app.drag([-10,-10],[5,30]);
    expect(selected(app)).toEqual(['v-a-0','v-a-3']);
    target(app,'a');
  });
  it('選択していないときに乙が先なら矩形で拾う共有角だけの従来動作を保つ',async()=>{
    const app=await setup('b');
    await app.drag([-10,-10],[24,30]);
    expect(selected(app)).toEqual(['v-a-1','v-a-2']);
    expect(app.store.getState().selection.vertexOwner).toBe('b');
    target(app,'b');
  });
});
