// 地図の経度中心と、全期間削除・所属変更の予告の回帰。Appの操作入口から確定・取り消しまで通す。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND } from '../domain/feature';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, featuresAt } from './live-lookup';
import { LONGITUDE_SHIFT_TEXT } from './map/strings';
import { affiliationRecordPreview } from './reparent/record-preview';
import { REPARENT_STRINGS } from './reparent/strings';
import { COMMAND_ID } from './shell/commands';
import { MENU_ITEM_LABELS } from './shell/strings';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const CAL = getCalendar('gregorian');
const mount = (project: DomainProject): Promise<AppBench> =>
  mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
async function startEditing(app: AppBench, year: number, selected?: string): Promise<void> {
  await app.moveTo(year);
  await app.click('mode-view');
  if (selected !== undefined) {
    act(() => app.store.getState().setActiveFeature(fid(selected)));
    await app.flush();
  }
}

describe('全期間削除の予告は別の年の下位領域も名前で数える', () => {
  it.each([1000, 2000, 3000])('年 %i の上位領域の全期間削除', async (year) => {
    const a = leafTile('a', 0, 0, 10, 10, 'p');
    const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
    const c = leafTile('c', 20, 0, 10, 10, 'p', [b]);
    const p = leafTile('p', 40, 0, 10, 10);
    const app = await mount({
      ...buildEmptyProject(),
      histories: [
        history('p', [
          { year: 1000, end: 2000, features: [withName(aggregate('p', ['a']), '親')], vertices: [] },
          { year: 2000, end: 3000, features: [withName(aggregate('p', ['b', 'c']), '親')], vertices: [] },
          { year: 3000, features: [withName(p.feature, '親')], vertices: p.vertices },
        ]),
        history('a', [{ year: 1000, end: 2000, features: [withName(a.feature, '甲')], vertices: a.vertices }]),
        history('b', [{ year: 2000, end: 3000, features: [withName(b.feature, '乙')], vertices: b.vertices }]),
        history('c', [{ year: 2000, end: 3000, features: [withName(c.feature, '丙')], vertices: c.vertices }]),
      ],
    });
    await startEditing(app, year, 'p');
    const before = app.store.getState().domain;
    await app.key('Delete', { code: 'Delete' });
    expect(app.text('delete-impact-referenced')).toContain('下位領域 3 件（甲・乙 ほか 1 件）');
    await app.click('delete-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
  });
});

it('合体で作った最上位の地物を同じ年に最上位へ指定しても、増えない錨を予告しない', async () => {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
  const app = await mount({
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    ],
  });
  await startEditing(app, 1200);
  await app.click('tool-edit.merge');
  await app.tap('merge-input-layer', 5, 5);
  await app.tap('merge-input-layer', 15, 5);
  await app.click('merge-confirm');
  await app.click('merge-parent-none');
  await app.click('merge-options-confirm');
  expect(app.has('merge-options-dialog')).toBe(false);
  const at = timePointYear(1200);
  const before = app.store.getState().domain;
  const merged = featuresAt(before, at);
  expect(merged).toHaveLength(1);
  const id = merged[0]!.id;
  expect(merged[0]!.parentId).toBeUndefined();
  const recordIds = (root: DomainProject) =>
    root.histories.find((h) => h.featureId === id)?.series.entries.map((e) => e.anchor.id);
  const idsBefore = recordIds(before);
  expect(idsBefore).toHaveLength(1);
  await app.click('tool-edit.reparent');
  await app.tap('reparent-input-layer', 5, 5);
  await app.click('reparent-confirm');
  await app.click('reparent-parent-none');
  // B466: その年の錨が既にあるので、確定前に新規作成とは言わない。
  await waitFor(() => expect(app.text('reparent-preview')).not.toContain('記録が、移す地物に増えます'));
  await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  const preview=app.text('reparent-preview');
  expect(preview).not.toContain(REPARENT_STRINGS.previewRecordsUnavailable);
  expect(preview).not.toContain('新しく作ります');
  expect(app.store.getState().domain).toBe(before);
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('reparent-options-dialog'), app.text('reparent-options-message')).toBe(false));
  const after = app.store.getState().domain;
  expect(recordIds(after)).toEqual(idsBefore);
  for(const line of affiliationRecordPreview(before,after,CAL) ?? []) expect(preview).toContain(line);
  expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
});

it.each([1000,1200])('B466: 所属変更の年%iで新設・変更・除去の予告が実際の記録に一致する', async start => {
  const c=leafTile('c',0,0,10,10,'p');
  const p=aggregate('p',['c']);
  const app=await mount({...buildEmptyProject(),histories:[
    history('p',[{year:start,features:[p],vertices:[]}]),
    history('c',[{year:start,features:[c.feature],vertices:c.vertices}]),
  ]});
  await startEditing(app,1200);
  const before=app.store.getState().domain;
  await app.click('tool-edit.reparent');
  await app.tap('reparent-input-layer',5,5);
  await app.click('reparent-confirm');
  await app.click('reparent-parent-none');
  await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  const preview=app.text('reparent-preview');
  expect(preview).not.toContain(REPARENT_STRINGS.previewRecordsUnavailable);
  if(start===1000) expect(preview).toContain('新しく作ります');
  else expect(preview).not.toContain('新しく作ります');
  expect(app.store.getState().domain).toBe(before);
  await app.click('reparent-options-confirm');
  await waitFor(()=>expect(app.has('reparent-options-dialog')).toBe(false));
  const after=app.store.getState().domain;
  const actual=affiliationRecordPreview(before,after,CAL);
  expect(actual).not.toBeNull();
  for(const line of actual ?? []) expect(preview).toContain(line);
  if(start===1200) expect(preview).toContain('から取り除きます');
  expect(checkConsistency(after,CAL).inconsistencies).toEqual([]);
  await app.click('menu-edit');
  const undo=screen.getAllByRole('menuitem').find(item=>item.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]));
  expect(undo).toBeDefined();
  act(()=>fireEvent.click(undo!));
  await app.flush();
  expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
});

describe('地図の経度中心を切り替えても穴を追加・削除できる', () => {
  it.each([{ pacific: false, turn: 0 }, { pacific: true, turn: 360 }])(
    '180度中心=$pacific: 西経175〜155度の面', async ({ pacific, turn }) => {
      const a = leafTile('a', -175, 0, 20, 20);
      const app = await mount({
        ...buildEmptyProject(),
        histories: [history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }])],
      });
      await startEditing(app, 1200);
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: pacific
          ? LONGITUDE_SHIFT_TEXT.presetPacific
          : LONGITUDE_SHIFT_TEXT.presetPrimeMeridian }));
      });
      await app.flush();
      const rings = () => {
        const f = featureByIdAt(app.store.getState().domain, timePointYear(1200), fid('a'));
        if (f?.kind !== FEATURE_KIND.Leaf) throw new Error('面が存在しない');
        return f.shape.rings;
      };
      await app.click('tool-edit.ring');
      await app.tap('ring-edit-input-layer', -172 + turn, 2);
      for (const [lon, lat] of [[-170, 5], [-160, 5], [-165, 10]] as const) {
        await app.tap('ring-edit-input-layer', lon + turn, lat);
      }
      await app.click('ring-edit-confirm');
      expect(rings()).toHaveLength(2);
      const afterAdd = app.store.getState().domain;
      expect(checkConsistency(afterAdd, CAL).inconsistencies).toEqual([]);
      // 新しく作った穴の内側を、追加と同じ周で選ぶ。
      if (!app.has('ring-edit-submode')) await app.click('tool-edit.ring');
      await app.click('ring-edit-submode');
      await app.tap('ring-edit-input-layer', -172 + turn, 2);
      await app.tap('ring-edit-input-layer', -165 + turn, 7);
      await app.click('ring-delete-impact-confirm');
      expect(rings()).toHaveLength(1);
      expect(checkConsistency(app.store.getState().domain, CAL).inconsistencies).toEqual([]);
      await app.key('z', { ctrlKey: true });
      expect(serialize(app.store.getState().domain)).toEqual(serialize(afterAdd));
    },
  );
});
