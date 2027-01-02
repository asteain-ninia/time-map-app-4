import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setEndWithChildren } from '../domain/anchor-series';
import { planEnding } from '../domain/affiliation/interval-edit';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import type { FeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import type { LoadResponse } from '../shell/ipc/contract';

import { previewAnchorIntervalForRoot } from './consistency-interval-binding';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP, RESTORE_PARENT_CHOICE } from './property/contracts';
import { PROPERTY_STRINGS } from './property/messages';
import { buildUnendConfirmation } from './property/unend-confirm';
import { APP_STRINGS } from './shell/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  vi.restoreAllMocks();
});

const CAL = getCalendar('gregorian');
const mount = (project: DomainProject): Promise<AppBench> =>
  mountApp(latestStore, project);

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
        { year: 1000, end: 1400, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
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
        { year: 1000, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
        { year: 1500, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
      ]),
      history('q', [
        { year: 1000, features: [withName(aggregate('q'), 'キュー')], vertices: [] },
        { year: 2000, features: [withName(aggregate('q'), 'キュー')], vertices: [] },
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

// 元の上位領域ピーが延ばした期間の途中で終わる。
function originalParentEndsWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'p');
  const aLater = leafTile('a', 0, 0, 10, 10, 'q');
  const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
  const c = leafTile('c', 20, 0, 10, 10, 'q', [b]);
  return {
    ...buildEmptyProject(),
    histories: [
      history('p', [
        { year: 1000, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
        { year: 1500, end: 1700, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
      ]),
      history('q', [
        { year: 1000, features: [withName(aggregate('q'), 'キュー')], vertices: [] },
        { year: 2000, features: [withName(aggregate('q'), 'キュー')], vertices: [] },
      ]),
      history('a', [
        { year: 1000, end: 1500, features: [withName(a.feature, 'エー')], vertices: a.vertices },
        { year: 2000, features: [withName(aLater.feature, 'エー')], vertices: aLater.vertices },
      ]),
      history('b', [{ year: 1000, end: 1700, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      history('c', [{ year: 1000, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
    ],
  };
}

// キューは延ばした期間に存在しない。
function laterParentAbsentWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'p');
  const aLater = leafTile('a', 0, 0, 10, 10, 'q');
  const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
  const c = leafTile('c', 20, 0, 10, 10, 'q', [b]);
  return {
    ...buildEmptyProject(),
    histories: [
      history('p', [
        { year: 1000, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
        { year: 1500, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
      ]),
      history('q', [
        { year: 2000, features: [withName(aggregate('q'), 'キュー')], vertices: [] },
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

// エーは 1000〜1500 年にピーの下にあり、2000 年からは印のない最上位になる。
function laterUnmarkedTopLevelWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'p');
  const aLater = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
  const c = leafTile('c', 20, 0, 10, 10, 'p', [b]);
  return {
    ...buildEmptyProject(),
    histories: [
      history('p', [
        { year: 1000, end: 1500, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
      ]),
      history('a', [
        { year: 1000, end: 1500, features: [withName(a.feature, 'エー')], vertices: a.vertices },
        { year: 2000, features: [withName(aLater.feature, 'エー')], vertices: aLater.vertices },
      ]),
      history('b', [{ year: 1000, end: 1500, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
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
    await app.click('save-button');
    expect(app.has('anchor-unend-impact')).toBe(true);
    expect(app.text('anchor-unend-impact')).toContain('上位領域「ピー」は1500年以降存在しない');
    expect(app.text('anchor-unend-impact')).toContain('最上位として扱われます');
    await app.click('anchor-unend-impact-cancel');
    expect(app.has('anchor-unend-impact')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('anchor-interval-end-anchor-a-0-open')).toBe(true);
    await app.click('save-button');
    await app.click('anchor-unend-impact-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('p'));
    expect(featureByIdAt(after, timePointYear(1600), fid('p'))).toBeUndefined();
  });

  it('B1547: 読み込み中に確認が要る保存を押すと、右サイドバーに読み込み中の断りが残る', async () => {
    const app = await mount(parentAbsentWorld());
    await startEditing(app, 1100, 'a');
    const before = app.store.getState().domain;
    let finish: (response: LoadResponse) => void = () => {};
    app.api.next = () => new Promise<LoadResponse>((resolve) => { finish = resolve; });
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('save-button');
    expect(app.has('anchor-unend-impact')).toBe(false);
    expect(app.text('save-message')).toContain(APP_STRINGS.editRefusedDuringLoad);
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('anchor-interval-end-anchor-a-0-open')).toBe(true);

    act(() => finish({ ok: false, reason: 'cancelled' }));
    await app.flush();
    // 読み込みが中止で終わっても、断りの文は右サイドバーに残る。
    expect(app.text('save-message')).toContain(APP_STRINGS.editRefusedDuringLoad);
    await app.click('save-button');
    expect(app.has('anchor-unend-impact')).toBe(true);
    await app.click('anchor-unend-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
  });

  it('後の記録の所属が違うと選択が出て、後の所属を選ぶと延ばした期間の所属が後の所属になる', async () => {
    const app = await mount(laterParentWorld());
    await startEditing(app, 1100, 'a');
    const before = app.store.getState().domain;
    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('save-button');
    expect(app.has('anchor-unend-impact')).toBe(true);
    expect(app.text('anchor-unend-impact')).toContain('2000年以降の記録では');
    expect(app.has('anchor-unend-impact-choice-original')).toBe(true);
    expect(app.has('anchor-unend-impact-choice-later')).toBe(true);
    await app.click('anchor-unend-impact-cancel');
    expect(app.store.getState().domain).toBe(before);

    await app.click('save-button');
    await app.click('anchor-unend-impact-choice-later');
    await app.click('anchor-unend-impact-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(1200), fid('a'))?.parentId).toBe(fid('p'));
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('q'));
    expect(featureByIdAt(after, timePointYear(2100), fid('a'))?.parentId).toBe(fid('q'));
  });

  it('元の所属のままを選ぶ（既定）と、延ばした期間も元の所属になる', async () => {
    const app = await mount(laterParentWorld());
    await startEditing(app, 1100, 'a');
    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('save-button');
    expect(app.has('anchor-unend-impact')).toBe(true);
    await app.click('anchor-unend-impact-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('p'));
    expect(featureByIdAt(after, timePointYear(2100), fid('a'))?.parentId).toBe(fid('q'));
  });

  it('止める2: 元の上位領域が途中で終わる形では、後の所属を選ぶと不在の行が消える', async () => {
    const app = await mount(originalParentEndsWorld());
    await startEditing(app, 1100, 'a');
    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('save-button');
    expect(app.has('anchor-unend-impact')).toBe(true);
    expect(app.text('anchor-unend-impact')).toContain(
      '上位領域「ピー」は1700年から2000年まで存在しないため、この期間中は最上位として扱われます',
    );
    await app.click('anchor-unend-impact-choice-later');
    expect(app.text('anchor-unend-impact')).not.toContain('上位領域「ピー」は1700年から2000年まで');
    expect(app.text('anchor-unend-impact')).toContain('2000年以降の記録では');
    await app.click('anchor-unend-impact-choice-original');
    expect(app.text('anchor-unend-impact')).toContain(
      '上位領域「ピー」は1700年から2000年まで存在しない',
    );
    await app.click('anchor-unend-impact-choice-later');
    await app.click('anchor-unend-impact-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('q'));
  });

  it('止める2逆形: 早め先が居ない期間があると、後の所属を選んだときに不在の行が出る', async () => {
    const app = await mount(laterParentAbsentWorld());
    await startEditing(app, 1100, 'a');
    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('save-button');
    expect(app.has('anchor-unend-impact')).toBe(true);
    expect(app.text('anchor-unend-impact')).not.toContain('存在しないため、この期間中は最上位として扱われます');
    await app.click('anchor-unend-impact-choice-later');
    expect(app.text('anchor-unend-impact')).toContain(
      '上位領域「キュー」は1500年から2000年まで存在しないため、この期間中は最上位として扱われます',
    );
    await app.click('anchor-unend-impact-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('q'));
    expect(featureByIdAt(after, timePointYear(1600), fid('q'))).toBeUndefined();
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
    await app.click('save-button');
    expect(app.has('anchor-unend-impact')).toBe(false);
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1600), fid('a'))).toBeDefined();
  });
});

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

function materialOf(
  root: DomainProject,
  featureId: string,
  restoreParentChoice?: typeof RESTORE_PARENT_CHOICE.Later,
) {
  const own = root.histories.find((h) => h.featureId === fid(featureId))!;
  const intent = {
    featureId: fid(featureId),
    anchorId: own.series.entries[0]!.anchor.id,
    op: ANCHOR_INTERVAL_OP.SetEnd,
    newEnd: null,
    ...(restoreParentChoice === undefined ? {} : { restoreParentChoice }),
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
          { year: 1000, end: 1500, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
        ]),
        history('q', [{ year: 1000, features: [withName(aggregate('q'), 'キュー')], vertices: [] }]),
        history('a', [
          { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
          { year: 1600, features: [withName(aLater.feature, 'エー')], vertices: aLater.vertices },
        ]),
        history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      ],
    };
    const material = materialOf(root, 'p');
    const lines = material?.groups.flatMap((g) => g.lines) ?? [];
    expect(lines.some((line) => line.includes('下位領域「エー」は1600年以降'))).toBe(true);
    expect(lines.some((line) => line.includes('上位領域「キュー」の配下にある'))).toBe(true);
    expect(material?.choices).toBeUndefined();
  });

  it('国が終わるより古い年に別の上位領域へ移っていた下位領域は、言わない（確認も出さない）', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'p');
    const aLater = leafTile('a', 0, 0, 10, 10, 'q');
    const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('p', [
          { year: 1000, end: 1500, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
        ]),
        history('q', [{ year: 1000, features: [withName(aggregate('q'), 'キュー')], vertices: [] }]),
        history('a', [
          { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
          { year: 1200, features: [withName(aLater.feature, 'エー')], vertices: aLater.vertices },
        ]),
        history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      ],
    };
    expect(materialOf(root, 'p')).toBeNull();
  });

  it('直轄領に戻る地物も言う: 最上位の地物として残っていた形と、国と同じ年に終わっていた形。違う年に終わらせていた直轄領は戻らないので言わない', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'p');
    const d = leafTile('d', 20, 0, 10, 10, 'p');
    const directDomain = { ...withName(d.feature, 'ピー直轄領'), directDomain: true as const };
    const linesWith = (directDomainEnd: number | undefined): readonly string[] => {
      const root: DomainProject = {
        ...buildEmptyProject(),
        histories: [
          history('p', [
            { year: 1000, end: 1500, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
          ]),
          history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
          history('d', [
            { year: 1000, ...(directDomainEnd === undefined ? {} : { end: directDomainEnd }), features: [directDomain], vertices: d.vertices },
          ]),
        ],
      };
      return materialOf(root, 'p')?.groups.flatMap((g) => g.lines) ?? [];
    };
    for (const end of [undefined, 1500]) {
      expect(linesWith(end).filter((line) => line.includes('ピー直轄領'))).toEqual(['「ピー直轄領」は1500年以降、この地物の直轄領に戻ります']);
    }
    expect(linesWith(1400).some((line) => line.includes('ピー直轄領'))).toBe(false);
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
    const starts = preview.finalState.histories
      .find((h) => h.featureId === fid('a'))!
      .series.entries.map((e) => e.start.year);
    expect(starts).toContain(1500);

    const built = previewAnchorIntervalForRoot(root, intent);
    if (!built.ok) throw new Error(`build:${built.reason.code}`);
    const after = built.finalState;
    expect(featureByIdAt(after, timePointYear(1600), fid('a'))?.parentId).toBe(fid('q'));
  });

  it('割る処理: 下位領域ごと終わる印のある終わりを外しても、割った歴史の錨の始まりに印は付かない', () => {
    const plain = laterParentWorld();
    const root: DomainProject = { ...plain, histories: plain.histories.map((h) => (h.featureId !== fid('a') ? h : {
      ...h, series: setEndWithChildren(h.series, timePointYear(1500), true, CAL),
    })) };
    const preview = previewAnchorIntervalForRoot(root, {
      featureId: fid('a'), anchorId: root.histories.find((h) => h.featureId === fid('a'))!.series.entries[0]!.anchor.id,
      op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: null, approvedUnend: true, restoreParentChoice: RESTORE_PARENT_CHOICE.Later,
    });
    if (!preview.ok) throw new Error(`preview:${preview.reason.code}`);
    // 始まりは、歴史の錨の行を押すと表示中の年になり、次の編集がほかの地物の歴史の錨に書く。
    expect(preview.finalState.histories.find((h) => h.featureId === fid('a'))!.series.entries.map((e) => e.start))
      .toEqual([timePointYear(1000), timePointYear(1500)]);
  });

  it('止める2材料: 不在の行は選んだ所属で数える（元の上位領域が途中で終わる形・逆形）', () => {
    const parentLinesOf = (
      root: DomainProject,
      choice?: typeof RESTORE_PARENT_CHOICE.Later,
    ): readonly string[] =>
      materialOf(root, 'a', choice)?.groups.find((g) => g.testId === 'unend-parent')?.lines ?? [];
    expect(parentLinesOf(originalParentEndsWorld()).join()).toContain(
      '上位領域「ピー」は1700年から2000年まで存在しない',
    );
    expect(parentLinesOf(originalParentEndsWorld(), RESTORE_PARENT_CHOICE.Later)).toEqual([]);
    expect(parentLinesOf(laterParentAbsentWorld())).toEqual([]);
    expect(parentLinesOf(laterParentAbsentWorld(), RESTORE_PARENT_CHOICE.Later).join()).toContain(
      '上位領域「キュー」は1500年から2000年まで存在しない',
    );
  });

  it.each([
    ['下位領域', false],
    ['直轄領', true],
  ])('国の終わりの年ちょうどから最上位にある%sは、利用者の印が無くても「元に戻らない下位領域」に表示する', (_, direct) => {
    const a = leafTile('a', 0, 0, 10, 10, 'p');
    const free = leafTile('a', 0, 0, 10, 10);
    const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
    const under: Feature = direct ? { ...withName(a.feature, 'エー'), directDomain: true } : withName(a.feature, 'エー');
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('p', [{ year: 1000, end: 1500, features: [withName(aggregate('p'), 'ピー')], vertices: [] }]),
        history('a', [
          { year: 1000, end: 1500, features: [under], vertices: a.vertices },
          { year: 1500, features: [withName(free.feature, 'エー')], vertices: free.vertices },
        ]),
        history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      ],
    };
    const lines = materialOf(root, 'p')?.groups.flatMap((g) => g.lines) ?? [];
    expect(lines).toEqual(['下位領域「エー」は1500年以降、最上位にあるため、この地物の配下には戻りません']);
  });

  it('軽い3: 後の記録が印なし最上位でも「早める」で延ばした期間に印が立ち、元の上位領域を戻しても書き戻らない', () => {
    const root = laterUnmarkedTopLevelWorld();
    const own = root.histories.find((h) => h.featureId === fid('a'))!;
    const intent = {
      featureId: fid('a'),
      anchorId: own.series.entries[0]!.anchor.id,
      op: ANCHOR_INTERVAL_OP.SetEnd,
      newEnd: null,
      approvedUnend: true,
      restoreParentChoice: RESTORE_PARENT_CHOICE.Later,
    } as const;
    const built = previewAnchorIntervalForRoot(root, intent);
    if (!built.ok) throw new Error(`build:${built.reason.code}`);
    const after = built.finalState;
    const extended = featureByIdAt(after, timePointYear(1600), fid('a'));
    expect(extended).toBeDefined();
    expect(extended?.parentId).toBeUndefined();
    expect(extended?.topLevelByUser).toBe(true);
    expect(featureByIdAt(after, timePointYear(2100), fid('a'))).toBeDefined();
    expect(featureByIdAt(after, timePointYear(2100), fid('a'))?.topLevelByUser).toBeUndefined();
    const material = materialOf(after, 'p');
    const lines = material?.groups.flatMap((g) => g.lines) ?? [];
    expect(
      lines.some(
        (line) => line.includes('下位領域「エー」は') && line.includes('最上位にあるため、この地物の配下には戻りません'),
      ),
    ).toBe(true);
    const pOwn = after.histories.find((h) => h.featureId === fid('p'))!;
    const preview = previewAnchorIntervalForRoot(after, {
      featureId: fid('p'),
      anchorId: pOwn.series.entries[0]!.anchor.id,
      op: ANCHOR_INTERVAL_OP.SetEnd,
      newEnd: null,
    });
    if (!preview.ok) throw new Error(`preview:${preview.reason.code}`);
    expect(featureByIdAt(preview.finalState, timePointYear(1600), fid('a'))).toBeDefined();
    expect(featureByIdAt(preview.finalState, timePointYear(1600), fid('a'))?.parentId).toBeUndefined();
  });
});

describe('直轄領を持つ国を終わらせる前の確認と、終わった後の年の直轄領への保存', () => {
  const world = (children: readonly ('a' | 'd')[], returnsAt?: number): DomainProject => {
    const a = leafTile('a', 0, 0, 10, 10, 'p');
    const d = leafTile('d', 10, 0, 10, 10, 'p', [a]);
    const country = [withName(aggregate('p'), 'ピー')];
    return {
      ...buildEmptyProject(),
      histories: [
        history('p', [
          { year: 1000, ...(returnsAt === undefined ? {} : { end: 1500 }), features: country, vertices: [] },
          ...(returnsAt === undefined ? [] : [{ year: returnsAt, features: country, vertices: [] }]),
        ]),
        ...(children.includes('a') ? [history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }])] : []),
        history('d', [{ year: 1000, features: [{ ...withName(d.feature, 'ピー 直轄領'), directDomain: true as const }], vertices: d.vertices }]),
      ],
    };
  };

  it.each([
    ['下位領域と直轄領を持つ国', ['a', 'd'], true],
    ['直轄領だけの国', ['d'], false],
  ] as const)('%s: 直轄領がこの年から最上位の地物として残ると言い、そのとおりになる', async (_name, children, promotes) => {
    const app = await mount(world(children));
    await startEditing(app, 1500, 'p');
    await app.click('end-here');
    expect(app.has('end-here-impact')).toBe(true);
    const text = app.text('end-here-impact-promoted');
    expect(text).toContain('直轄領「ピー 直轄領」は、この年から最上位の地物として残ります');
    expect(text.includes('下位領域 1 件')).toBe(promotes);
    await app.click('end-here-impact-confirm');
    const d = featureByIdAt(app.store.getState().domain, timePointYear(1500), fid('d'));
    expect(d).toMatchObject({ kind: 'leaf', attributes: { name: 'ピー 直轄領' } });
    expect(d?.parentId).toBeUndefined();
  });

  it('州ができた年ちょうどで国を終わらせる: 同じく、直轄領がこの年から最上位の地物として残ると言い、そのとおりになる（B674）', async () => {
    const base = world(['a', 'd']);
    const land = leafTile('p', 0, 0, 20, 10);
    const app = await mount({
      ...base,
      histories: [
        history('p', [
          { year: 500, features: [withName(land.feature, 'ピー')], vertices: land.vertices },
          { year: 1000, features: [withName(aggregate('p'), 'ピー')], vertices: [] },
        ]),
        ...base.histories.slice(1),
      ],
    });
    await startEditing(app, 1000, 'p');
    await app.click('end-here');
    expect(app.text('end-here-impact-ends')).not.toContain('歴史の錨は削除されます');
    const text = app.text('end-here-impact-promoted');
    expect(text).toContain('下位領域 1 件');
    expect(text).toContain('直轄領「ピー 直轄領」は、この年から最上位の地物として残ります');
    await app.click('end-here-impact-confirm');
    const at = (year: number, id: string) => featureByIdAt(app.store.getState().domain, timePointYear(year), fid(id));
    expect(at(999, 'p')?.kind).toBe('leaf');
    expect(at(1000, 'p')).toBeUndefined();
    expect(at(1000, 'd')).toMatchObject({ kind: 'leaf', attributes: { name: 'ピー 直轄領' } });
    expect(at(1000, 'd')?.parentId).toBeUndefined();
  });

  it('国が後の年に戻るなら、押す前の材料と文が、直轄領に戻る年を言う', () => {
    const plan = planEnding(world(['a', 'd'], 1900).histories, fid('p'), timePointYear(1200), CAL);
    expect(plan?.releasedDirectDomains).toEqual([{ featureId: fid('d'), returnsAt: timePointYear(1900) }]);
    expect(PROPERTY_STRINGS.endHereImpactDirectDomainStays('ピー 直轄領', 'この年', '1900年')).toBe(
      '直轄領「ピー 直轄領」は、この年から最上位の地物として残ります（1900年から直轄領に戻ります）',
    );
  });

  it('国が終わっている年の直轄領の名前を変える: 国が戻る年まで続くと言い、戻る年の直轄領の名前は変わらない', async () => {
    const app = await mount(world(['a', 'd'], 1900));
    await startEditing(app, 1600, 'd');
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '旧領' } });
    await app.flush();
    expect(app.text('save-effect-range')).toContain('1900年まで続きます');
    await app.click('save-button');
    const nameAt = (year: number) => featureByIdAt(app.store.getState().domain, timePointYear(year), fid('d'))?.attributes.name;
    expect([1200, 1550, 1600, 1899, 1900].map(nameAt)).toEqual(['ピー 直轄領', 'ピー 直轄領', '旧領', '旧領', 'ピー 直轄領']);
  });
});
