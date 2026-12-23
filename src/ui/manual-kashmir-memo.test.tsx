// B434: 生成した実際の見本を App の配線に通す。jsdom のため、巻く位置・実マウス録画は別の検査。
import { existsSync, readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { asFeatureId } from '../domain/ids';
import { checkConsistency, manifestToProject, projectsEqual, serialize, type DomainProject } from '../domain/persistence/index';
import { featuresEqual } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import { mountApp } from './fixtures-app-bench';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const samplePath = 'manual/out/20-kashmir.gimoza';
it.skipIf(!existsSync(samplePath))('20 カシミールの1972年・1984年の作業メモが保存され以前の年は変わらない', async () => {
  const file = loadTmapBytes(samplePath, readFileSync(samplePath));
  if (!file.ok) throw new Error(file.reason);
  const original = manifestToProject(file.manifest);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, original);
  const y = timePointYear;
  const line = asFeatureId('ceasefire-line'), siachen = asFeatureId('siachen');
  const lineText = '1972-07-02 のシムラ協定で、停戦線を実効支配線と呼び替えた。';
  const siachenText = '1984 年 4 月から、インド軍が氷河とサルトロ山脈の峠と高みを、パキスタン軍がサルトロ山脈のすぐ西の谷を押さえる。境は引かれていない。';
  const write = async (id: typeof line, year: number, extra: string, label?: string) => {
    await app.moveTo(year);
    if (year === 1972) await app.click('mode-view');
    await app.click(`feature-list-item-${id}`);
    expect(app.text('app-active-feature')).toBe(id);
    const field = screen.getByTestId('basic-info');
    if (label !== undefined) {
      act(() => {
        fireEvent.change(within(field).getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: label } });
        fireEvent.change(within(field).getByLabelText(PROPERTY_STRINGS.kindLabelLabel), { target: { value: label } });
      });
    }
    const details = screen.getByTestId('detail-document-section') as HTMLDetailsElement;
    if (!details.open) await app.click('detail-document-summary');
    const memo = screen.getByTestId('detail-doc-textarea') as HTMLTextAreaElement;
    const initialMemo = memo.value;
    act(() => fireEvent.change(memo, { target: { value: initialMemo + extra } }));
    expect(memo.value).toBe(initialMemo + extra);
    await app.click('save-button');
    const result = featureByIdAt(app.store.getState().domain, y(year), id)!;
    expect(result.detailDocument).toBe(initialMemo + extra);
    if (label !== undefined) {
      expect(result.attributes.name).toBe(label);
      expect(result.kindLabel).toBe(label);
    }
    expect((screen.getByTestId('save-button') as HTMLButtonElement).disabled).toBe(true);
    await app.key('Escape');
  };
  await write(line,1972,lineText,'実効支配線');
  await write(siachen,1984,siachenText);
  const saved = app.store.getState().domain;
  const starts = (id: typeof line) => saved.histories.find(h => h.featureId === id)?.series.entries.map(e => e.start.year);
  expect(starts(line)).toEqual([1963,1972]);
  expect(starts(siachen)).toEqual([1963,1984]);
  const line1963=featureByIdAt(saved,y(1963),line);
  const line1972=featureByIdAt(saved,y(1972),line);
  if(line1963?.kind !== 'line' || line1972?.kind !== 'line') throw new Error('line expected');
  expect(line1972.vertexIds).toEqual(line1963.vertexIds);
  expect(line1972.vertexIds).toHaveLength(153);
  const before = featuresAt(original,y(1963));
  const after = featuresAt(saved,y(1963));
  expect(after).toHaveLength(before.length);
  for (const f of before) expect(featuresEqual(f,after.find(g=>g.id===f.id)!)).toBe(true);
  expect(verticesAt(saved,y(1963)).byId).toEqual(verticesAt(original,y(1963)).byId);
  expect(featureByIdAt(saved,y(1984),siachen)?.parentId).toBe(featureByIdAt(original,y(1984),siachen)?.parentId);
  const bytes = buildTmap({ manifest: serialize(saved), baseMapImage: file.baseMapImage });
  const reopened=loadTmapBytes('after.gimoza',bytes);
  if(!reopened.ok)throw new Error(reopened.reason);
  const restored=manifestToProject(reopened.manifest);
  expect(projectsEqual(restored,saved)).toBe(true);
  expect(checkConsistency(restored,getCalendar(restored.settings.calendarId)).ok).toBe(true);
}, 30_000);
