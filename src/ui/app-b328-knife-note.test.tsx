// #700 B328：地図でつないだ表示の輪は一片でも、ナイフが切る記録の外周は二片。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { mountApp } from './fixtures-app-bench';
import { project, F } from './fixtures-vanish-shape';
import { box, face, oneYear } from './fixtures-world-circling';
import { LONGITUDE_SHIFT_TEXT } from './map/strings';
import { KNIFE_STRINGS } from './knife/strings';
import { leafTargetShapeAt, leafShapeAt } from './live-lookup';
import type { SessionStore } from './state/store';

const captured=vi.hoisted(()=>({stores:[] as unknown[]}));
vi.mock('./state/store',async(importActual)=>{
  const actual=await importActual<typeof import('./state/store')>();
  return {...actual,createSessionStore:(options:never)=>{
    const store:unknown=actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  }};
});
afterEach(()=>{cleanup();vi.restoreAllMocks();captured.stores.length=0;});

it('実App: 日付変更線でつないで描く二片の面にも、両片を切る前と継承先の板で二分割の案内が出る',async()=>{
  const f=face('A',box(160,0,180,20),[],[box(-180,0,-160,20)]);
  const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,project([oneYear(f)]));
  await app.moveTo(1000);
  await app.click('mode-view');
  act(()=>fireEvent.click(screen.getByRole('button',{name:LONGITUDE_SHIFT_TEXT.presetPacific})));
  await app.flush();
  const root=app.store.getState().domain,time=timePointYear(1000);
  expect(leafTargetShapeAt(root,time,F('A'))).toHaveLength(1);
  expect(leafShapeAt(root,time,F('A'))).toHaveLength(2);
  await app.click('tool-edit.knife');
  await app.tap('knife-input-layer',170,5);
  expect(app.store.getState().activeFeature).toBe(F('A'));
  const reason=KNIFE_STRINGS.twoPiecesReasonExclave;
  expect(app.text('option-bar-next-step')).toContain(KNIFE_STRINGS.twoPiecesShort(reason));
  await app.tap('knife-input-layer',155,10);
  await app.tap('knife-input-layer',205,10);
  await app.click('knife-confirm-cut');
  await screen.findByTestId('knife-confirm-inheritor');
  expect(app.text('knife-two-pieces-note')).toBe(KNIFE_STRINGS.twoPiecesNote(reason));
  expect(app.has('knife-choose-2')).toBe(false);
});
