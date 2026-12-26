// B380: 州の開始年を動かす・歴史の錨を削除すると、国が 1 枚の面に戻る年ができる。その年の直轄領の記録に利用者が付けた
// 名前・色などが無くなることを、操作の前の確認で言う。App を丸ごと描いて画面の操作から確かめる。
//
//   npx vitest run src/ui/app-direct-domain-inputs-b380.test.tsx

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, type Feature } from '../domain/feature';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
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

/**
 * 国 P は 900 年に 1 枚の面、1000 年から州 s と直轄領 d を持つ。s は 1200 年に名前を変える。`byUser` なら、d に利用者が付けた
 * 名前と種別がある。
 */
function world(byUser: boolean): DomainProject {
  const face = leafTile('P', 0, 0, 20, 10);
  const state = leafTile('s', 0, 0, 10, 10, 'P');
  const rest = leafTile('d', 10, 0, 10, 10, undefined, [state]);
  if (rest.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  const { id, attributes, color, shape } = rest.feature;
  const domain: Feature = createLeafFeature(id, attributes, color, shape, {
    parentId: fid('P'), directDomain: true, ...(byUser ? { directDomainNamedByUser: true, kindLabel: '天領' } : {}),
  });
  return {
    ...buildEmptyProject(),
    histories: [
      history('P', [
        { year: 900, features: [withName(face.feature, '国')], vertices: face.vertices },
        { year: 1000, features: [withName(aggregate('P'), '国')], vertices: [] },
      ]),
      history('s', [
        { year: 1000, features: [withName(state.feature, '州')], vertices: state.vertices },
        { year: 1200, features: [withName(state.feature, '新しい州')], vertices: state.vertices },
      ]),
      history('d', [{ year: 1000, features: [withName(domain, byUser ? '御料地' : '国 直轄領')], vertices: rest.vertices }]),
    ],
  };
}

/**
 * 連合 P が 1000 年に、国 N（州 s、1200 年からは州 t も）と直轄領 d を持つ。1000 年に s を終えると、N は 1200 年まで存在せず、
 * 連合はその間 1 枚の面に戻る。
 */
function nestedWorld(): DomainProject {
  const base = world(true);
  const elsewhere = leafTile('s', 0, 20, 10, 10, 'N');
  const s = leafTile('s', 0, 0, 10, 10, 'N');
  const t = leafTile('t', 0, 20, 10, 10, 'N');
  return {
    ...base,
    histories: [
      ...base.histories.filter((h) => h.featureId !== fid('s')),
      history('s', [
        { year: 900, end: 1000, features: [withName(elsewhere.feature, '州')], vertices: elsewhere.vertices },
        { year: 1000, features: [withName(s.feature, '州')], vertices: s.vertices },
      ]),
      history('N', [
        { year: 900, features: [withName(aggregate('N'), '郡')], vertices: [] },
        { year: 1000, features: [withName(aggregate('N', 'P'), '郡')], vertices: [] },
      ]),
      history('t', [{ year: 1200, features: [withName(t.feature, '町')], vertices: t.vertices }]),
    ],
  };
}

async function opened(byUser: boolean, project = world(byUser)): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(1000);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('s')));
  await app.flush();
  return app;
}
const LINE = '「国」は1000年から1200年まで末端地物に戻るため、直轄領「御料地」に設定した名前・種別は、その期間の分が削除されます';
const lookAt = (app: AppBench, year: number): readonly unknown[] => {
  const at = (id: string) => featureByIdAt(app.store.getState().domain, timePointYear(year), fid(id));
  return [at('P')?.kind, at('d')?.attributes.name];
};

describe('国が 1 枚の面に戻る年の、直轄領に付けた内容（B380）', () => {
  it.each([[true, [LINE]], [false, []]] as const)('歴史の錨の削除（利用者が付けた: %s）', async (byUser, lines) => {
    const app = await opened(byUser);
    await app.click('anchor-interval-delete-anchor-s-0');
    const items = screen.queryByTestId('anchor-delete-impact-direct-domain-inputs')?.querySelectorAll('li') ?? [];
    expect(Array.from(items, (e) => e.textContent)).toEqual(lines);
    await app.click('anchor-delete-impact-confirm');
    expect(lookAt(app, 1100)).toEqual([FEATURE_KIND.Leaf, undefined]);
    expect(lookAt(app, 1200)).toEqual([FEATURE_KIND.Aggregate, byUser ? '御料地' : '国 直轄領']);
  });

  const moveStart = async (app: AppBench): Promise<void> => {
    act(() => {
      fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-s-0-year'), { target: { value: '1100' } });
    });
    await app.click('save-button');
  };
  it('開始年を動かす保存でも、確認を出して言い、やめれば何も確定しない', async () => {
    const app = await opened(true);
    const before = app.store.getState().domain;
    await moveStart(app);
    expect(app.text('interval-save-impact-direct-domain-inputs')).toContain(LINE.replace('1200年', '1100年'));
    await app.click('interval-save-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
    await app.click('save-button');
    await app.click('interval-save-impact-confirm');
    expect(lookAt(app, 1050)).toEqual([FEATURE_KIND.Leaf, undefined]);
  });

  it('「この年で終了する」で国が途中の年だけ存在しなくなり、連合が 1 枚の面に戻るときも言う', async () => {
    const app = await opened(true, nestedWorld());
    await app.click('end-here');
    expect(app.text('end-here-impact-direct-domain-inputs')).toContain(LINE);
    await app.click('end-here-impact-confirm');
    expect(lookAt(app, 1100)).toEqual([FEATURE_KIND.Leaf, undefined]);
    expect(lookAt(app, 1200)).toEqual([FEATURE_KIND.Aggregate, '御料地']);
  });

  it.each([[true, ['直轄領「御料地」はどの年にも存在しなくなるため、設定した名前・種別も削除されます']], [false, []]] as const)(
    '国が 1 枚の面の年に「この年で終了する」で終わり、直轄領がどの年にも存在しなくなるときも言う（B762。利用者が付けた: %s）',
    async (byUser, lines) => {
      const app = await opened(byUser);
      await app.moveTo(950);
      act(() => app.store.getState().setActiveFeature(fid('P')));
      await app.flush();
      await app.click('end-here');
      const items = screen.queryByTestId('end-here-impact-direct-domain-inputs')?.querySelectorAll('li') ?? [];
      expect(Array.from(items, (e) => e.textContent)).toEqual(lines);
      await app.click('end-here-impact-confirm');
      expect(app.store.getState().domain.histories.some((h) => h.featureId === fid('d'))).toBe(false);
    },
  );

  it('自動の名前のままなら、開始年を動かす保存で確認を出さない', async () => {
    const app = await opened(false);
    await moveStart(app);
    expect(app.has('interval-save-impact')).toBe(false);
    expect(lookAt(app, 1050)).toEqual([FEATURE_KIND.Leaf, undefined]);
  });
});
