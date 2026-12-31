// B374: 「この年で終了する」・歴史の錨の削除・右サイドバーの［保存］で、下位領域を全て失ってどの年にも
// 存在しなくなった上位領域は、操作の前の確認で名前つきで表示し、確定時に記録も一緒に削除する。その上位領域の
// 直轄領の記録のうち、存在しない年の分も一緒に削除し、確認で年を表示する。App 全体を描画して画面の操作から確かめ、
// 同じ操作を確定の命令へ直接渡した結果とも比べる。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { withAutoColorEnabled } from '../domain/attributes';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, isAreaFeature, type AreaFeature, withColor } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, neverExistingRecords } from '../domain/persistence/consistency';
import { CAL } from '../domain/persistence/fixtures';
import { serialize, type DomainProject } from '../domain/persistence/index';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { timePointYear } from '../domain/time/time-point';

import { createLiveIntervalBinding } from './consistency-interval-binding';
import { buildEmptyProject } from './file-ops/save-context';
import { loadedResponse, mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt, featuresAt } from './live-lookup';
import { buildDeleteAnchorIntent, buildEndHereIntent, type AnchorIntervalEditIntent } from './property/index';
import { PROPERTY_STRINGS } from './property/messages';
import { applyToEnd } from '../test-support/apply-to-end';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const y = timePointYear;
const under = (feature: AreaFeature, parent: string): AreaFeature => ({ ...feature, parentId: fid(parent) });
const country = (id: string, parent?: string): AreaFeature =>
  withName(aggregate(id, parent), `国 ${id}`);

/** 遠くにいて、どの操作にも関わらない地物。 */
const bystander = () => {
  const w = leafTile('w', 100, 0, 8, 8);
  return history('w', [{ year: 900, features: [w.feature], vertices: w.vertices }]);
};
/** 自動配色は、編集と関わりの無い地物の色も書き換える。記録をそのまま比べるために切っておく。 */
const project = (...histories: DomainProject['histories'][number][]): DomainProject => ({
  ...buildEmptyProject(),
  histories: [...histories, bystander()].map((h) => ({
    ...h,
    series: {
      entries: h.series.entries.map((e) => ({
        ...e,
        anchor: {
          ...e.anchor,
          snapshot: {
            ...e.anchor.snapshot,
            features: e.anchor.snapshot.features.map((f) => (isAreaFeature(f) ? withColor(f, withAutoColorEnabled(f.color, false)) : f)),
          },
        },
      })),
    },
  })),
});

/**
 * p は 1000 年に単独で始まり、1100 年に q の下へ入る。q は 1050〜1100 年が空の記録で、1100 年から p を持つ。
 * `above` は、q を持つ連合 r を重ねる。`survives` は、q が 900〜1000 年に j を持っていた対照。
 */
function endingWorld(kind: 'aggregate' | 'leaf', extra: 'none' | 'above' | 'survives' | 'domain' | 'empty' = 'none'): DomainProject {
  const t = leafTile('t', 0, 0, 8, 8, 'p');
  const shape = leafTile('p', 0, 0, 8, 8);
  const j = leafTile('j', 20, 0, 8, 8, 'q');
  const p = kind === 'aggregate' ? country('p') : withName(shape.feature, '国 p');
  const vertices = kind === 'aggregate' ? [] : shape.vertices;
  const top = extra === 'above' ? 'r' : undefined;
  return project(
    history('p', [
      { year: 1000, features: [p], vertices },
      { year: 1100, features: [under(p, 'q')], vertices },
    ]),
    history('q', [
      ...(extra === 'survives' ? [{ year: 900, end: 1000, features: [country('q')], vertices: [] }] : []),
      { year: 1050, features: [country('q', top)], vertices: [] },
      { year: 1100, features: [country('q', top)], vertices: [] },
    ]),
    ...(kind === 'aggregate' ? [history('t', [{ year: 1000, features: [t.feature], vertices: t.vertices }])] : []),
    ...(extra === 'above' ? [history('r', [{ year: 1050, features: [country('r')], vertices: [] }])] : []),
    ...(extra === 'survives' ? [history('j', [{ year: 900, end: 1000, features: [j.feature], vertices: j.vertices }])] : []),
    ...(extra === 'empty' ? [history('n', [{ year: 900, features: [country('n')], vertices: [] }])] : []),
    ...(extra === 'domain' ? [hiddenDomain('q', 1000, 1050)] : []),
  );
}

/** 上位領域 `parent` の記録が始まる前の年に、その直轄領の記録だけがある d（d はどの年にも存在しない）。 */
function hiddenDomain(parent: string, start: number, end: number): DomainProject['histories'][number] {
  const d = leafTile('d', 40, 0, 8, 8);
  if (d.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  const { id, attributes, color, shape } = d.feature;
  const domain = createLeafFeature(id, attributes, color, shape, { parentId: fid(parent), directDomain: true });
  return history('d', [{ year: start, end, features: [domain], vertices: d.vertices }]);
}

/** A は 900 年から。1000 年に N の下へ入る。C は 2500 年に N の下へ入る（`gap` なら 2000〜2500 年は存在しない）。 */
function gapWorld(gap: boolean): DomainProject {
  const a = leafTile('A', 0, 0, 8, 8);
  const c = leafTile('C', 20, 0, 8, 8);
  return project(
    history('A', [
      { year: 900, features: [a.feature], vertices: a.vertices },
      { year: 1000, features: [under(a.feature, 'N')], vertices: a.vertices },
    ]),
    history('C', [
      { year: 1000, ...(gap ? { end: 2000 } : {}), features: [c.feature], vertices: c.vertices },
      { year: 2500, features: [under(c.feature, 'N')], vertices: c.vertices },
    ]),
    history('N', [
      { year: 1000, features: [country('N')], vertices: [] },
      { year: 2500, features: [country('N')], vertices: [] },
    ]),
  );
}

/**
 * A は 1200 年に別の面へ移り、B が A の元の面を占める。N は 1050〜1200 年が空で、1200 年から B を持つ。A の 1200 年の歴史の
 * 錨を消すと、A の元の面が続いて B と重なる。`domain` は、N の記録が始まる前の年に、N の直轄領の記録がある形。
 */
function overlapWorld(extra: 'none' | 'domain' = 'none'): DomainProject {
  const a = leafTile('A', 0, 0, 8, 8);
  const moved = leafTile('A', 30, 0, 8, 8);
  const b = leafTile('B', 0, 0, 8, 8, 'N');
  return project(
    history('A', [
      { year: 1000, features: [a.feature], vertices: a.vertices },
      { year: 1200, features: [moved.feature], vertices: moved.vertices },
    ]),
    history('B', [{ year: 1200, features: [b.feature], vertices: b.vertices }]),
    history('N', [
      { year: 1050, features: [country('N')], vertices: [] },
      { year: 1200, features: [country('N')], vertices: [] },
    ]),
    ...(extra === 'domain' ? [hiddenDomain('N', 1000, 1050)] : []),
  );
}

interface Opened {
  readonly app: AppBench;
  readonly saved: ReturnType<typeof serialize>[];
}
async function opened(fixture: DomainProject, year: number, selected: string): Promise<Opened> {
  const saved: ReturnType<typeof serialize>[] = [];
  const app = await mountApp(
    latestStore,
    fixture,
    ({ api }) => {
      const save: typeof api.save = async ({ manifest }) => {
        saved.push(manifest);
        return { ok: true, path: '/tmp/bench.gimoza' };
      };
      Object.assign(api, { save, saveAs: save });
    },
  );
  if (app.has('repair-dialog')) await app.click('repair-apply'); // 既定の「そのまま残す」。
  await app.moveTo(year);
  await app.click('mode-view');
  await select(app, selected);
  return { app, saved };
}
async function select(app: AppBench, id: string): Promise<void> {
  act(() => app.store.getState().setActiveFeature(fid(id)));
  await app.flush();
}
const rootOf = (app: AppBench): DomainProject => app.store.getState().domain;
const hasRecord = (root: DomainProject, id: string): boolean => root.histories.some((h) => h.featureId === fid(id));
const existsAt = (root: DomainProject, id: string, year: number): boolean => featureByIdAt(root, y(year), fid(id)) !== undefined;
const never = (root: DomainProject): readonly string[] =>
  neverExistingRecords(root.histories, CAL).map((r) => String(r.featureId));
const recordOf = (root: DomainProject, id: string) => root.histories.find((h) => h.featureId === fid(id));

async function undoRedo(app: AppBench, before: DomainProject): Promise<void> {
  const after = rootOf(app);
  expect(app.text('app-can-undo')).toBe('1');
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(rootOf(app))).toEqual(serialize(before));
  expect(app.text('app-can-undo')).toBe('0');
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(serialize(rootOf(app))).toEqual(serialize(after));
}

/** 保存しても何も聞かれず、開き直しても修復を聞かれず、同じ記録になる。 */
async function saveAndReopen({ app, saved }: Opened): Promise<void> {
  const after = rootOf(app);
  await app.key('s', { ctrlKey: true, code: 'KeyS' });
  await waitFor(() =>
    expect(app.has('pre-save-dialog') || app.has('overwrite-confirm') || saved.length > 0).toBe(true));
  expect(app.has('pre-save-dialog')).toBe(false);
  if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
  await waitFor(() => expect(saved).toEqual([serialize(after)]));
  app.api.next = async () => ({ ...loadedResponse(after), manifest: saved[0]! });
  await app.key('o', { ctrlKey: true, code: 'KeyO' });
  expect(app.has('repair-dialog')).toBe(false);
  expect(serialize(rootOf(app))).toEqual(serialize(after));
}

/** 確定の命令へ直接渡した結果。重なりが出たら `keep` を優先する。 */
function byCommand(root: DomainProject, intent: AnchorIntervalEditIntent, keep?: string): DomainProject {
  let n = 0;
  const binding = createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`cmd-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`cmd-r-${String((n += 1))}`),
  });
  const begun = binding.start(intent);
  if (!begun.ok) throw new Error(begun.reason.code);
  let result = begun.result;
  if (keep !== undefined) {
    if (result.status !== PROCESS_STATUS.ConflictsPending) throw new Error('重なりが出ない');
    result = applyToEnd(binding, begun.proposal)(
      result.conflicts.map((c) => {
        const [kept, cut] = c.a.featureId === fid(keep) ? [c.a, c.b] : [c.b, c.a];
        return { conflictId: c.id, priorityFeatureId: kept.featureId, adjustFeatureId: cut.featureId };
      }),
    );
  }
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
  const { state, command } = result;
  expect(serialize(command.execute(root).state)).toEqual(serialize(state));
  return state;
}
const endHereIntentOf = (root: DomainProject, id: string, entry: number, year: number): AnchorIntervalEditIntent =>
  buildEndHereIntent(fid(id), recordOf(root, id)!.series.entries[entry]!.anchor.id, y(year));

const deleteAnchor = async (app: AppBench, id: string, index: number): Promise<void> => {
  await app.click(`anchor-interval-delete-anchor-${id}-${String(index)}`);
  expect(app.has('anchor-delete-impact')).toBe(true);
};

describe('この年で終了する', () => {
  it.each([
    ['下位領域を持つ p', 'aggregate', 'none', ['q']],
    ['末端地物の p', 'leaf', 'none', ['q']],
    ['連合 r の下の q', 'aggregate', 'above', ['q', 'r']],
    ['末端地物の p と、連合 r の下の q', 'leaf', 'above', ['q', 'r']],
  ] as const)('%s: 無くなる上位領域を確認で言い、記録も一緒に片付ける', async (_name, kind, extra, gone) => {
    const bench = await opened(endingWorld(kind, extra), 1100, 'p');
    const { app } = bench;
    const before = rootOf(app);
    expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);

    await app.click('end-here');
    const asked = app.text('end-here-impact-cascaded');
    for (const id of gone) {
      expect(asked).toContain(PROPERTY_STRINGS.endHereImpactCascadedWhole(`国 ${id}`));
      expect(asked).not.toContain(PROPERTY_STRINGS.endHereImpactCascaded(`国 ${id}`, '1100年'));
    }
    await app.click('end-here-impact-cancel');
    expect(rootOf(app)).toBe(before);

    await app.click('end-here');
    await app.click('end-here-impact-confirm');
    const after = rootOf(app);
    for (const id of gone) {
      expect(hasRecord(after, id)).toBe(false);
      expect(app.text('statusbar-result')).toContain(`国 ${id}`);
    }
    expect(app.text('statusbar-result')).toContain('記録も同時に削除しました');
    expect(existsAt(after, 'p', 1050)).toBe(true);
    expect(existsAt(after, 'p', 1100)).toBe(false);
    expect(recordOf(after, 'w')).toEqual(recordOf(before, 'w'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
    expect(checkBeforeSave(after, CAL)).toEqual([]);
    expect(serialize(after)).toEqual(serialize(byCommand(before, endHereIntentOf(before, 'p', 1, 1100))));
    await undoRedo(app, before);
    await saveAndReopen(bench);
  });

  it('ほかの年に存在する上位領域は、今までどおり終わる年を言い、記録を残す', async () => {
    const { app } = await opened(endingWorld('aggregate', 'survives'), 1100, 'p');
    const before = rootOf(app);
    await app.click('end-here');
    const asked = app.text('end-here-impact-cascaded');
    expect(asked).toContain(PROPERTY_STRINGS.endHereImpactCascaded('国 q', '1100年'));
    expect(asked).not.toContain('どの年にも存在しなくな');
    await app.click('end-here-impact-confirm');
    const after = rootOf(app);
    expect([existsAt(after, 'q', 950), existsAt(after, 'q', 1100)]).toEqual([true, false]);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDoneCascaded('国 q', '1100年'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
    await undoRedo(app, before);
  });

  it('存在しない年の直轄領の記録に指されている q は、直轄領の記録も一緒に削除すると言って片付け、直轄領を現れさせない', async () => {
    const bench = await opened(endingWorld('aggregate', 'domain'), 1100, 'p');
    const { app } = bench;
    const before = rootOf(app);
    expect(existsAt(before, 'd', 1025)).toBe(false);
    await app.click('end-here');
    const asked = app.text('end-here-impact-cascaded');
    expect(asked).toContain(PROPERTY_STRINGS.endHereImpactCascadedWhole('国 q', '1000年から1050年まで'));
    expect(asked).not.toContain('記録は残ります');
    await app.click('end-here-impact-confirm');
    const after = rootOf(app);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDoneCascadedWhole('国 q', true));
    expect([hasRecord(after, 'q'), hasRecord(after, 'd')]).toEqual([false, false]);
    expect([1000, 1025, 1100].map((year) => existsAt(after, 'd', year))).toEqual([false, false, false]);
    expect(recordOf(after, 'w')).toEqual(recordOf(before, 'w'));
    expect(never(after)).toEqual([]);
    expect(checkBeforeSave(after, CAL)).toEqual([]);
    expect(serialize(after)).toEqual(serialize(byCommand(before, endHereIntentOf(before, 'p', 1, 1100))));
    await undoRedo(app, before);
    await saveAndReopen(bench);
  });

  it('操作の前からどの年にも存在しない、関わりの無い上位領域の記録には触らない', async () => {
    const { app } = await opened(endingWorld('leaf', 'empty'), 1100, 'p');
    const before = rootOf(app);
    expect(never(before)).toEqual(['n']);
    await app.click('end-here');
    expect(app.text('end-here-impact-cascaded')).not.toContain('国 n');
    await app.click('end-here-impact-confirm');
    const after = rootOf(app);
    expect(hasRecord(after, 'q')).toBe(false);
    expect(recordOf(after, 'n')).toBe(recordOf(before, 'n'));
    expect(never(after)).toEqual(['n']);
  });

  it('片付けた上位領域に付いていた印は外れ、一覧・選択・時間軸はもう指さない', async () => {
    const { app } = await opened(endingWorld('leaf'), 1100, 'p');
    act(() => app.store.getState().setFeatureMarks([fid('q'), fid('w')]));
    await app.flush();
    await app.click('end-here');
    await app.click('end-here-impact-confirm');
    await app.flush();
    expect(app.store.getState().activeFeature).not.toBe(fid('q'));
    expect([...app.store.getState().ledger.marked]).toEqual([fid('w')]);
    expect(screen.queryByTestId('ledger-row-q')).toBeNull();
    for (const year of [1000, 1060, 1100, 1500]) {
      await app.moveTo(year);
      expect(featuresAt(rootOf(app), y(year)).map((f) => f.id)).not.toContain(fid('q'));
      expect(screen.queryByTestId('ledger-row-q')).toBeNull();
    }
  });
});

describe('歴史の錨の削除', () => {
  it.each([['途切れの後の C', true], ['途切れの無い C', false]] as const)(
    '%s: A に続けて C の歴史の錨を消すと N は無くなり、確認で言って記録も片付ける',
    async (_name, gap) => {
      const bench = await opened(gapWorld(gap), 1500, 'A');
      const { app } = bench;
      await deleteAnchor(app, 'A', 1);
      expect(document.body.textContent).not.toContain('記録も同時に削除');
      await app.click('anchor-delete-impact-confirm');
      const middle = rootOf(app);
      expect([existsAt(middle, 'N', 1500), existsAt(middle, 'N', 2500)]).toEqual([false, true]);
      expect(checkConsistency(middle, CAL).inconsistencies).toEqual([]);

      await app.moveTo(2500);
      await select(app, 'C');
      await deleteAnchor(app, 'C', 1);
      expect(app.text('anchor-delete-impact-cascaded')).toContain(PROPERTY_STRINGS.endHereImpactCascadedWhole('国 N'));
      await app.click('anchor-delete-impact-confirm');
      const after = rootOf(app);
      expect(hasRecord(after, 'N')).toBe(false);
      expect(existsAt(after, 'C', 2600)).toBe(!gap);
      expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDoneCascadedWhole('国 N'));
      expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
      expect(serialize(after)).toEqual(
        serialize(byCommand(middle, buildDeleteAnchorIntent(fid('C'), recordOf(middle, 'C')!.series.entries[1]!.anchor.id))),
      );
      await saveAndReopen(bench);
    },
  );

  it('存在しない年の直轄領の記録に指されている q が無くなるなら、直轄領の記録の年も確認で言い、一緒に片付ける', async () => {
    const bench = await opened(endingWorld('aggregate', 'domain'), 1100, 'p');
    const { app } = bench;
    const before = rootOf(app);
    await deleteAnchor(app, 'p', 1);
    expect(app.text('anchor-delete-impact-cascaded'))
      .toContain(PROPERTY_STRINGS.endHereImpactCascadedWhole('国 q', '1000年から1050年まで'));
    await app.click('anchor-delete-impact-confirm');
    const after = rootOf(app);
    expect([hasRecord(after, 'q'), hasRecord(after, 'd')]).toEqual([false, false]);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDoneCascadedWhole('国 q', true));
    expect(recordOf(after, 'w')).toEqual(recordOf(before, 'w'));
    expect(never(after)).toEqual([]);
    await undoRedo(app, before);
    await saveAndReopen(bench);
  });

  it.each([
    ['A を優先すると B と N は無くなり、確定の後の知らせで言う', 'A', 'none'],
    ['B を優先すると N は残る', 'B', 'none'],
    ['A を優先すると、直轄領の記録に指されている N も、直轄領の記録と一緒に無くなる', 'A', 'domain'],
  ] as const)('重なりの解決: %s', async (_name, keep, extra) => {
    const bench = await opened(overlapWorld(extra), 1200, 'A');
    const { app } = bench;
    const before = rootOf(app);
    await deleteAnchor(app, 'A', 1);
    expect(document.body.textContent).not.toContain('どの年にも存在しなくな');
    await app.click('anchor-delete-impact-confirm');
    expect(app.has('conflict-dialog')).toBe(true);
    const policy = document.querySelector(`[data-testid="conflict-dialog"] [data-testid^="policy-"][data-testid$="-${keep}"]`);
    act(() => { fireEvent.click(policy!); });
    await app.flush();
    await app.click('conflict-apply');
    // 国 N が無くなるかは残す地物の選び方で決まるため、重なりの解決の画面が記録する前に表示する
    // （B576）。
    if (keep === 'A') {
      await waitFor(() => expect(app.has('conflict-vanish')).toBe(true));
      expect(rootOf(app)).toBe(before);
      expect(app.text('conflict-vanish')).toContain(
        PROPERTY_STRINGS.endHereImpactCascadedWhole('国 N', extra === 'domain' ? '1000年から1050年まで' : undefined),
      );
      await app.click('conflict-vanish-confirm');
    }
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
    const after = rootOf(app);
    const status = app.text('statusbar-result');
    if (keep === 'B') {
      expect([existsAt(after, 'B', 1300), existsAt(after, 'N', 1300)]).toEqual([true, true]);
      expect(status).not.toContain('国 N');
    } else {
      expect(hasRecord(after, 'B')).toBe(false);
      expect([hasRecord(after, 'N'), hasRecord(after, 'd')]).toEqual([false, false]);
      expect(status).toContain(PROPERTY_STRINGS.endHereDoneCascadedWhole('国 N', extra === 'domain'));
      expect(status.split('国 N')).toHaveLength(2);
    }
    expect(existsAt(after, 'd', 1025)).toBe(false);
    expect(never(after).filter((id) => !never(before).includes(id))).toEqual([]);
    const direct = byCommand(before, buildDeleteAnchorIntent(fid('A'), recordOf(before, 'A')!.series.entries[1]!.anchor.id), keep);
    expect(direct.histories.map((h) => h.featureId)).toEqual(after.histories.map((h) => h.featureId));
    expect(never(direct)).toEqual(never(after));
    await undoRedo(app, before);
    if (extra === 'none' || keep === 'A') await saveAndReopen(bench);
  });
});

describe('右サイドバーの［保存］', () => {
  /** c は 1000 年に q の下、1200 年から r の下にいる。q の記録は 1100〜1200 年だけ（`survives` なら 1050 年から）。 */
  const savingWorld = (survives: boolean): DomainProject => {
    const [inQ, inR] = [leafTile('c', 0, 0, 8, 8, 'q'), leafTile('c', 0, 0, 8, 8, 'r')];
    return project(
      history('c', [
        { year: 1000, features: [withName(inQ.feature, '州 c')], vertices: inQ.vertices },
        { year: 1200, features: [withName(inR.feature, '州 c')], vertices: inR.vertices },
      ]),
      history('q', [{ year: survives ? 1050 : 1100, end: 1200, features: [country('q')], vertices: [] }]),
      history('r', [{ year: 1200, features: [country('r')], vertices: [] }]),
    );
  };
  const moveStart = async (app: AppBench): Promise<void> => {
    act(() => {
      fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-c-1-year'), { target: { value: '1100' } });
    });
    await app.click('save-button');
  };

  it('国がどの年にも存在しなくなるなら、確定の前に名前つきで言い、［保存］で片付ける', async () => {
    const { app } = await opened(savingWorld(false), 1200, 'c');
    const before = rootOf(app);
    expect([existsAt(before, 'q', 1050), existsAt(before, 'q', 1150)]).toEqual([false, true]);
    await moveStart(app);
    expect(rootOf(app)).toBe(before);
    expect(app.text('interval-save-impact')).toContain(PROPERTY_STRINGS.intervalSaveTitle('州 c'));
    expect(app.text('interval-save-impact-cascaded')).toContain(PROPERTY_STRINGS.endHereImpactCascadedWhole('国 q'));
    await app.click('interval-save-impact-cancel');
    expect(rootOf(app)).toBe(before);
    expect((screen.getByTestId('anchor-interval-start-anchor-c-1-year') as HTMLInputElement).value).toBe('1100');

    await app.click('save-button');
    await app.click('interval-save-impact-confirm');
    expect(app.has('interval-save-impact')).toBe(false);
    const after = rootOf(app);
    expect(hasRecord(after, 'q')).toBe(false);
    expect(featureByIdAt(after, y(1150), fid('c'))?.parentId).toBe(fid('r'));
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDoneCascadedWhole('国 q'));
    await undoRedo(app, before);
  });

  // 上位領域が一部の年にだけ存在しなくなることも、押す前に知らせる（要件定義書 §4.7 原則 13「上位領域がなくなる」。B765）。
  it('国がほかの年に存在するなら、終了する年を確認で言い、やめれば入力が残る（原則 13）', async () => {
    const { app } = await opened(savingWorld(true), 1200, 'c');
    const before = rootOf(app);
    await moveStart(app);
    expect(app.text('interval-save-impact-cascaded')).toContain(PROPERTY_STRINGS.endHereImpactCascaded('国 q', '1100年'));
    expect(app.text('interval-save-impact-cascaded')).not.toContain('どの年にも');
    await app.click('interval-save-impact-cancel');
    expect(rootOf(app)).toBe(before);
    expect((screen.getByTestId('anchor-interval-start-anchor-c-1-year') as HTMLInputElement).value).toBe('1100');

    await app.click('save-button');
    await app.click('interval-save-impact-confirm');
    const after = rootOf(app);
    expect([existsAt(after, 'q', 1075), existsAt(after, 'q', 1150)]).toEqual([true, false]);
  });
});

/**
 * 国 P は 1000 年から。直轄領 d は 1250 年に、州 c は 1300 年に国 Q の下へ移る。`domain` が `named` なら、
 * 利用者が直轄領に名前を付けている。`none` なら、直轄領が無い。
 */
const ownerWorld = (domain: 'plain' | 'named' | 'none' = 'plain'): DomainProject => {
  const d = leafTile('d', 0, 0, 20, 40);
  const dInQ = leafTile('d', 0, 0, 20, 40, 'Q');
  const c = leafTile('c', 20, 0, 20, 40, 'P', [d]);
  const cInQ = leafTile('c', 20, 0, 20, 40, 'Q', [d]);
  if (d.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  const { id, attributes, color, shape } = d.feature;
  const marked = createLeafFeature(id, { ...attributes, name: '御料地' }, color, shape, {
    parentId: fid('P'), directDomain: true, ...(domain === 'named' ? { directDomainNamedByUser: true } : {}),
  });
  return project(
    history('P', [{ year: 1000, features: [country('P')], vertices: [] }]),
    history('d', [
      ...(domain === 'none' ? [] : [{ year: 1000, features: [marked], vertices: d.vertices }]),
      { year: 1250, features: [dInQ.feature], vertices: dInQ.vertices },
    ]),
    history('c', [
      { year: 1000, features: [withName(c.feature, '州 c')], vertices: c.vertices },
      { year: 1300, features: [withName(cInQ.feature, '州 c')], vertices: cInQ.vertices },
    ]),
    history('Q', [{ year: 1250, features: [country('Q')], vertices: [] }]),
  );
};

describe('上位領域と直轄領の記録を一緒に片付ける（所有者の例）', () => {
  it('P の開始年を 1800 年にすると、P の記録と 1000〜1250 年の直轄領の記録を消すことを、確定の前に表示する', async () => {
    const bench = await opened(ownerWorld(), 1000, 'P');
    const { app } = bench;
    const before = rootOf(app);
    expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
    expect([existsAt(before, 'd', 1100), existsAt(before, 'd', 1260)]).toEqual([true, true]);
    act(() => {
      fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-P-0-year'), { target: { value: '1800' } });
    });
    await app.click('save-button');
    expect(rootOf(app)).toBe(before);
    // 州 c は残るので、編集した国自身の行は「下位領域がすべてなくなるため」と言わない。
    expect(app.text('interval-save-impact-cascaded'))
      .toContain(PROPERTY_STRINGS.endHereImpactSelfWhole('国 P', '1000年から1250年まで'));
    expect(app.text('interval-save-impact-cascaded')).not.toContain('下位領域がすべてなくなる');
    // 直轄領の名前は自動のままなので、消える入力の行は出ない。
    expect(app.has('interval-save-impact-direct-domain-inputs')).toBe(false);
    await app.click('interval-save-impact-cancel');
    expect(rootOf(app)).toBe(before);

    await app.click('save-button');
    await app.click('interval-save-impact-confirm');
    const after = rootOf(app);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDoneSelfWhole('国 P', true));
    expect(app.text('statusbar-result')).not.toContain('下位領域がすべてなくなった');
    expect(app.text('statusbar-result').split('国 P')).toHaveLength(2);
    expect(hasRecord(after, 'P')).toBe(false);
    // 直轄領は、Q の下へ移った 1250 年からの記録だけが残る。州とほかの国の記録は変わらない。
    expect(recordOf(after, 'd')?.series.entries).toEqual([recordOf(before, 'd')!.series.entries[1]]);
    expect(recordOf(after, 'c')?.series.entries[1]).toEqual(recordOf(before, 'c')!.series.entries[1]);
    expect(recordOf(after, 'Q')).toEqual(recordOf(before, 'Q'));
    expect(recordOf(after, 'w')).toEqual(recordOf(before, 'w'));
    expect([existsAt(after, 'd', 1100), existsAt(after, 'd', 1260)]).toEqual([false, true]);
    expect([1100, 1260, 1300].map((year) => featureByIdAt(after, y(year), fid('c'))?.parentId)).toEqual([undefined, undefined, fid('Q')]);
    expect(never(after)).toEqual([]);
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
    expect(checkBeforeSave(after, CAL)).toEqual([]);
    await undoRedo(app, before);
    await saveAndReopen(bench);
  });
});

describe('すべての年からの削除', () => {
  it('最後の下位領域を削除すると、国の記録と直轄領の存在しない年の記録も消えることを、確認で言う', async () => {
    const bench = await opened(endingWorld('leaf', 'domain'), 1100, 'p');
    const { app } = bench;
    const before = rootOf(app);
    act(() => { fireEvent.click(screen.getByTestId('delete-feature').querySelector('button')!); });
    await app.flush();
    expect(app.text('delete-impact-auto')).toContain(PROPERTY_STRINGS.impactAutoRemoved(1, '国 q'));
    expect(app.text('delete-impact-auto')).toContain(PROPERTY_STRINGS.impactAutoRemovedDomainRecords('国 q', '1000年から1050年まで'));
    await app.click('delete-impact-cancel');
    expect(rootOf(app)).toBe(before);

    act(() => { fireEvent.click(screen.getByTestId('delete-feature').querySelector('button')!); });
    await app.flush();
    await app.click('delete-impact-confirm');
    await waitFor(() => expect(rootOf(app)).not.toBe(before));
    const after = rootOf(app);
    expect(['p', 'q', 'd'].map((id) => hasRecord(after, id))).toEqual([false, false, false]);
    expect(recordOf(after, 'w')).toEqual(recordOf(before, 'w'));
    expect(never(after)).toEqual([]);
    expect(checkBeforeSave(after, CAL)).toEqual([]);
    await undoRedo(app, before);
    await saveAndReopen(bench);
  });
});

describe('編集した集約地物自身が、どの年にも存在しなくなる', () => {
  const y1 = '1000年から1250年まで';
  const moveStart = async (app: AppBench): Promise<void> => {
    act(() => {
      fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-P-0-year'), { target: { value: '1800' } });
    });
    await app.click('save-button');
  };
  it('直轄領の記録が消えないときは、理由を言わずに、記録も削除されることだけを言う', async () => {
    const { app } = await opened(ownerWorld('none'), 1000, 'P');
    const before = rootOf(app);
    await moveStart(app);
    const asked = app.text('interval-save-impact-cascaded');
    expect(asked).toContain(PROPERTY_STRINGS.endHereImpactSelfWhole('国 P'));
    expect(asked).not.toContain('下位領域がすべてなくなる');
    expect(asked).not.toContain('直轄領');
    await app.click('interval-save-impact-confirm');
    expect(hasRecord(rootOf(app), 'P')).toBe(false);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDoneSelfWhole('国 P'));
    expect(app.text('statusbar-result')).not.toContain('下位領域がすべてなくなった');
    await undoRedo(app, before);
  });

  it('消える直轄領の記録に利用者の付けた名前があれば、それが失われることも確認で言う', async () => {
    const { app } = await opened(ownerWorld('named'), 1000, 'P');
    await moveStart(app);
    expect(app.text('interval-save-impact-cascaded')).toContain(PROPERTY_STRINGS.endHereImpactSelfWhole('国 P', y1));
    expect(app.text('interval-save-impact-direct-domain-inputs'))
      .toContain(PROPERTY_STRINGS.directDomainInputsLostWithOwner('国 P', '御料地', y1, PROPERTY_STRINGS.nameLabel));
  });

  /** 国 K の、K の載る歴史の錨は 1000 年の 1 つだけ（900〜950 年は中身の無い歴史の錨）。州 c は 1000 年から。 */
  const soleWorld = (withDomain: boolean): DomainProject => {
    const c = leafTile('c', 20, 0, 20, 40, 'K');
    const d = leafTile('d', 0, 0, 20, 40);
    if (d.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
    const { id, attributes, color, shape } = d.feature;
    const domain = createLeafFeature(id, attributes, color, shape, { parentId: fid('K'), directDomain: true });
    return project(
      history('K', [{ year: 900, end: 950, features: [], vertices: [] }, { year: 1000, features: [country('K')], vertices: [] }]),
      history('c', [{ year: 1000, features: [withName(c.feature, '州 c')], vertices: c.vertices }]),
      ...(withDomain ? [history('d', [{ year: 1000, end: 1200, features: [domain], vertices: d.vertices }])] : []),
    );
  };

  it('自分の載る歴史の錨を全部削除して、直轄領の記録も消えないなら、行を出さない', async () => {
    const { app } = await opened(soleWorld(false), 1000, 'K');
    await deleteAnchor(app, 'K', 1);
    expect(app.text('anchor-delete-impact')).toContain(PROPERTY_STRINGS.anchorDeleteLineGone);
    expect(app.has('anchor-delete-impact-cascaded')).toBe(false);
    await app.click('anchor-delete-impact-confirm');
    const after = rootOf(app);
    expect([hasRecord(after, 'K'), hasRecord(after, 'c')]).toEqual([false, true]);
    expect(app.text('statusbar-result')).not.toContain('国 K');
  });

  it('自分の載る歴史の錨を全部削除して、直轄領の記録も消えるなら、州が残っていても理由を言わずに言う', async () => {
    const bench = await opened(soleWorld(true), 1000, 'K');
    const { app } = bench;
    const before = rootOf(app);
    await deleteAnchor(app, 'K', 1);
    expect(app.text('anchor-delete-impact-cascaded')).toBe(
      PROPERTY_STRINGS.endHereImpactHeadingCascaded + PROPERTY_STRINGS.endHereImpactSelfWhole('国 K', '1000年から1200年まで'),
    );
    await app.click('anchor-delete-impact-confirm');
    const after = rootOf(app);
    expect(['K', 'c', 'd'].map((id) => hasRecord(after, id))).toEqual([false, true, false]);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDoneSelfWhole('国 K', true));
    expect(app.text('statusbar-result')).not.toContain('下位領域がすべてなくなった');
    await undoRedo(app, before);
  });
});
