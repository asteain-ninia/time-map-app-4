// B323とB324は同じ読み込み口で知らせ、修復の確認に混ぜない。
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { history, leafTile } from '../../domain/deletion/fixtures';
import { createLeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex } from '../../domain/vertex';
import { mountApp } from '../fixtures-app-bench';
import type { SessionStore } from '../state/store';
import { buildEmptyProject } from './save-context';

const harness = vi.hoisted(() => ({stores: [] as unknown[]}));
vi.mock('../state/store', async(importActual) => {
  const actual = await importActual<typeof import('../state/store')>();
  return {...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  }};
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); harness.stores.length=0; });
const mount = (p:DomainProject) => mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, p);
const brokenLabel = '壊れた領土リング';
const seamLabel = '共有頂点でつながっていない境界';

function project(brokenRing: boolean, repair: boolean): DomainProject {
  const a = leafTile('A',0,0,10,10), b = leafTile('B',10,0,10,10);
  const histories = [a,b].map(({feature,vertices}) => history(String(feature.id),[{year:0,features:[feature],vertices}]));
  if (brokenRing) {
    const vertices = [[40,0],[60,0],[60,2],[60,19],[60,18],[60,20],[40,20]].map(([lon,lat],i) =>
      createVertex(asVertexId('x'+i),{lon:lon!,lat:lat!}));
    const feature = createLeafFeature(asFeatureId('X'),createBasicAttributes('傷のある面',0,1),
      createColorInfo(true,'#102030','#405060','#708090'),
      createShape([createTerritoryRing(asRingId('r-x'),vertices.map(v=>v.id))]));
    histories.push(history('X',[{year:0,features:[feature],vertices}]));
  }
  if (repair) {
    const d=leafTile('D',100,0,10,10);
    histories.push(history('D',[{year:0,features:[d.feature],vertices:d.vertices.slice(1)}]));
  }
  return {...buildEmptyProject(),histories};
}

it('通知だけを含むファイルを開くと両方を1回知らせ、記録は変えない', async () => {
  const p=project(true,false), app=await mount(p);
  await waitFor(()=>expect(app.store.getState().domain.histories).toEqual(p.histories));
  expect(app.has('repair-dialog')).toBe(false);
  // 境の件数は、開いた記録を画面に出した後で数えるので、遅れて後ろに続く。
  await waitFor(()=>expect(app.text('statusbar-result')).toContain(seamLabel+' 1 件'));
  const text=app.text('statusbar-result');
  expect(text).toContain(brokenLabel+' 1 件');
  expect(text.split(brokenLabel)).toHaveLength(2);
  await app.open(project(false,false));
  await waitFor(()=>expect(app.store.getState().domain.histories).toEqual(project(false,false).histories));
  expect(app.text('statusbar-result')).not.toContain(brokenLabel);
});

it('修復の確認には混ぜず、別の欠けを修復してから最終の件数を知らせる', async () => {
  const app=await mount(project(true,true));
  expect(app.has('repair-dialog')).toBe(true);
  expect(screen.getByTestId('repair-dialog').textContent).not.toContain(brokenLabel);
  expect(app.text('statusbar-result')).not.toContain(brokenLabel);
  await app.click('repair-apply');
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(false));
  await waitFor(()=>expect(app.text('statusbar-result')).toContain(seamLabel+' 1 件'));
  expect(app.text('statusbar-result')).toContain(brokenLabel+' 1 件');
});

it('修復をやめた場合は元の記録を保ち、壊れた輪の知らせは出さない', async () => {
  const old=project(false,false), app=await mount(old);
  await app.open(project(true,true));
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(true));
  await app.click('repair-abort');
  expect(app.store.getState().domain.histories).toEqual(old.histories);
  expect(app.text('statusbar-result')).not.toContain(brokenLabel);
});
