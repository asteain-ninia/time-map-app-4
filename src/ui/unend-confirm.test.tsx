// 終わりを外す・延ばす前の確認（復活裁定 3=(イ)今のまま＋確認の文、4=(イ)選ばせる）。
// 戻らない上位領域があると板が出て、やめれば変わらず、確定すれば延びる。後の記録の所属が
// 違えば延ばした期間の所属を選ばせ、選んだ所属になる。材料が無ければ板は出ない。
// 下位領域・直轄領の材料と、割って所属を書き換える確定は空打ち・組み立てで直接見る。

import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { FeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';

import { createAnchorIntervalCommandForRoot, previewAnchorIntervalForRoot } from './consistency-interval-binding';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP, RESTORE_PARENT_CHOICE } from './property/contracts';
import { buildUnendConfirmation } from './property/unend-confirm';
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

async function startEditing(app: AppBench, year: number, selected: string): Promise<void> {
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid(selected)));
  await app.flush();
}

/** ピー（上位領域）は 1400 年で終わり、エーは 1500 年まで残る。エーの終わりを外すと、延ばした期間にピーは居ない。 */
function parentAbsentWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'p');
  const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
  return {
    ...buildEmptyProject(),
    histories: [
      history('p', [
        { year: 1000, end: 1400, features: [withName(aggregate('p', ['a', 'b']), 'ピー')], vertices: [] },
      ]),
      history('a', [{ year: 1000, end: 1500, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
      history('b', [{ year: 1000, end: 1400, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
    ],
  };
}

/** エーは 1000〜1500 年ピー（上位領域）の下、2000 年からはキュー（上位領域）の下。終わりを外すと 1500〜2000 年が延びる。 */
function laterParentWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'p');
  const aLater = leafTile('a', 0, 0, 10, 10, 'q');
  const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
  const c = leafTile('c', 20, 0, 10, 10, 'q', [b]);
  return {
    ...buildEmptyProject(),
    histories: [
      history('p', [
        { year: 1000, features: [withName(aggregate('p', ['a', 'b']), 'ピー')], vertices: [] },
        { year: 1500, features: [withName(aggregate('p', ['b']), 'ピー')], vertices: [] },
      ]),
      history('q', [
        { year: 1000, features: [withName(aggregate('q', ['c']), 'キュー')], vertices: [] },
        { year: 2000, features: [withName(aggregate('q', ['a', 'c']), 'キュー')], vertices: [] },
      ]),
      history('a', [
        { year: 1000, end: 1500, features: [withName(a.feature, 'エー')], vertices: a.vertices },
        { year: 2000, features: [withName(aLater.feature, 'エー')], vertices: aLater.vertices },
      ]),
      history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      history('c', [{ year: 1000, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
    ],
  };
}

describe('終わりを外す前の確認（復活裁定 3・4）', () => {
  it('戻らない上位領域があると板が出て、やめれば変わらず、確定すれば延びる', async () => {
    const app = await mount(parentAbsentWorld());
    await startEditing(app, 1100, 'a');
    const before = app.store.getState().domain;
    await app.click('anchor-interval-end-anchor-a-0-clear');
    expect(app.has('anchor-unend-impact')).toBe(true);
    expect(app.text('anchor-unend-impact')).toContain('上位領域「ピー」は1500年から先に存在しない');
    expect(app.text('anchor-unend-impact')).toContain('最上位として扱われます');
    // やめれば記録は変わらない。
    await app.click('anchor-unend-impact-cancel');
    expect(app.has('anchor-unend-impact')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    // 確定すれば延びる（所属の記録はピーを指したまま、その年は最上位と読まれる）。
    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('anchor-unend-impact-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('p'));
    expect(featureByIdAt(after, timePointYear(1600), fid('p'))).toBeUndefined();
  });

  it('後の記録の所属が違うと選択が出て、後の所属を選ぶと延ばした期間の所属が後の所属になる', async () => {
    const app = await mount(laterParentWorld());
    await startEditing(app, 1100, 'a');
    const before = app.store.getState().domain;
    await app.click('anchor-interval-end-anchor-a-0-clear');
    expect(app.has('anchor-unend-impact')).toBe(true);
    expect(app.text('anchor-unend-impact')).toContain('2000年からの記録では');
    expect(app.has('anchor-unend-impact-choice-original')).toBe(true);
    expect(app.has('anchor-unend-impact-choice-later')).toBe(true);
    await app.click('anchor-unend-impact-cancel');
    expect(app.store.getState().domain).toBe(before);

    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('anchor-unend-impact-choice-later');
    await app.click('anchor-unend-impact-confirm');
    const after = app.store.getState().domain;
    // 延ばした期間（1500〜2000 年）はキューの下、元の期間はピーの下のまま。
    expect(featureByIdAt(after, timePointYear(1200), fid('a'))?.parentId).toBe(fid('p'));
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('q'));
    expect(featureByIdAt(after, timePointYear(2100), fid('a'))?.parentId).toBe(fid('q'));
  });

  it('元の所属のままを選ぶ（既定）と、延ばした期間も元の所属になる', async () => {
    const app = await mount(laterParentWorld());
    await startEditing(app, 1100, 'a');
    await app.click('anchor-interval-end-anchor-a-0-clear');
    expect(app.has('anchor-unend-impact')).toBe(true);
    await app.click('anchor-unend-impact-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('p'));
    expect(featureByIdAt(after, timePointYear(2100), fid('a'))?.parentId).toBe(fid('q'));
  });

  it('何も無い通常の終わり外しでは板が出ず、そのまま延びる', async () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('a', [{ year: 1000, end: 1500, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
      ],
    };
    const app = await mount(root);
    await startEditing(app, 1100, 'a');
    await app.click('anchor-interval-end-anchor-a-0-clear');
    expect(app.has('anchor-unend-impact')).toBe(false);
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1600), fid('a'))).toBeDefined();
  });
});

/** 材料の名前引き（記録のどこかにある名前。無ければ id）。 */
function nameAtOf(root: DomainProject): (id: FeatureId) => string {
  return (id) => {
    for (const h of root.histories) {
      for (const e of h.series.entries) {
        const f = e.anchor.snapshot.features.find((g) => g.id === id);
        if (f !== undefined && f.attributes.name !== '') return f.attributes.name;
      }
    }
    return String(id);
  };
}

function materialOf(root: DomainProject, featureId: string) {
  const own = root.histories.find((h) => h.featureId === fid(featureId))!;
  const intent = {
    featureId: fid(featureId),
    anchorId: own.series.entries[0]!.anchor.id,
    op: ANCHOR_INTERVAL_OP.SetEnd,
    newEnd: null,
  } as const;
  const preview = previewAnchorIntervalForRoot(root, intent);
  if (!preview.ok) throw new Error(`preview:${preview.reason.code}`);
  return buildUnendConfirmation({
    histories: root.histories,
    previewHistories: preview.finalState.histories,
    intent,
    calendar: CAL,
    nameAt: nameAtOf(root),
  });
}

describe('終わりを延ばす確認の材料と、割って所属を書き換える確定', () => {
  it('戻らない下位領域: 別の上位領域へ移った子は、その期間を添えて言う', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'p');
    const aLater = leafTile('a', 0, 0, 10, 10, 'q');
    const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('p', [
          { year: 1000, end: 1500, features: [withName(aggregate('p', ['a', 'b']), 'ピー')], vertices: [] },
        ]),
        history('q', [{ year: 1000, features: [withName(aggregate('q', ['a']), 'キュー')], vertices: [] }]),
        history('a', [
          { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
          { year: 1600, features: [withName(aLater.feature, 'エー')], vertices: aLater.vertices },
        ]),
        history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      ],
    };
    const material = materialOf(root, 'p');
    const lines = material?.groups.flatMap((g) => g.lines) ?? [];
    expect(lines.some((line) => line.includes('下位領域「エー」は1600年から先'))).toBe(true);
    expect(lines.some((line) => line.includes('上位領域「キュー」の下に居る'))).toBe(true);
    expect(material?.choices).toBeUndefined();
  });

  it('直轄領も戻る: 先に直轄領だけ終わらせていた場合も戻ることを言う', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'p');
    const d = leafTile('d', 20, 0, 10, 10, 'p');
    const directDomain = { ...withName(d.feature, 'ピー直轄領'), directDomain: true as const };
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('p', [
          { year: 1000, end: 1500, features: [withName(aggregate('p', ['a', 'd']), 'ピー')], vertices: [] },
        ]),
        history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
        history('d', [{ year: 1000, end: 1500, features: [directDomain], vertices: d.vertices }]),
      ],
    };
    const material = materialOf(root, 'p');
    const lines = material?.groups.flatMap((g) => g.lines) ?? [];
    expect(lines.some((line) => line.includes('直轄領「ピー直轄領」も1500年から先'))).toBe(true);
    expect(lines.some((line) => line.includes('先に直轄領だけ終わらせていた場合も戻ります'))).toBe(true);
  });

  it('割る処理: later を選ぶと元の終わりで割れて、後ろ側だけ後の所属になる（空打ちと確定が同じ）', () => {
    const root = laterParentWorld();
    const own = root.histories.find((h) => h.featureId === fid('a'))!;
    const intent = {
      featureId: fid('a'),
      anchorId: own.series.entries[0]!.anchor.id,
      op: ANCHOR_INTERVAL_OP.SetEnd,
      newEnd: null,
      approvedUnend: true,
      restoreParentChoice: RESTORE_PARENT_CHOICE.Later,
    } as const;
    const preview = previewAnchorIntervalForRoot(root, intent);
    if (!preview.ok) throw new Error(`preview:${preview.reason.code}`);
    expect(featureByIdAt(preview.finalState, timePointYear(1200), fid('a'))?.parentId).toBe(fid('p'));
    expect(featureByIdAt(preview.finalState, timePointYear(1600), fid('a'))?.parentId).toBe(fid('q'));
    // 元の終わり（1500 年）で割れている。
    const starts = preview.finalState.histories
      .find((h) => h.featureId === fid('a'))!
      .series.entries.map((e) => e.start.year);
    expect(starts).toContain(1500);

    const built = createAnchorIntervalCommandForRoot(root, intent);
    if (!built.ok) throw new Error(`build:${built.reason.code}`);
    const after = built.command.execute(root).state;
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('q'));
    // 上位領域の下位領域の一覧も、延ばした期間はキューの側に揃う。
    const q = featureByIdAt(after, timePointYear(1600), fid('q'));
    expect(q?.kind === 'aggregate' ? q.childIds.map(String) : []).toContain('a');
    const p = featureByIdAt(after, timePointYear(1600), fid('p'));
    expect(p?.kind === 'aggregate' ? p.childIds.map(String) : []).not.toContain('a');
  });
});
