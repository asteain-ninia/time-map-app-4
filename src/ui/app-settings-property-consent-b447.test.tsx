// 設定で時間軸の範囲を狭めて、いま見ている年が範囲の外へ出るとき、右サイドバーに未確定の入力があれば、設定を
// 保存する前に設定画面内で確認する（B492 と同じ方針）。保存した後では範囲も年も決まっていて、［元の場所に
// 戻る］を選べない。実際の App で確認する。差し替えるのは、追加の保存を途中で止めるためのタイマーだけ。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import type { ProcessSteps } from '../domain/consistency';
import { history, leafTile } from '../domain/deletion/fixtures';
import { asFeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence';
import { timePointYear, timePointYearMonth, type TimePoint } from '../domain/time/time-point';
import type { LoadResponse } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench, type AppBenchApi } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import { STYLE_STRINGS } from './property/style-section';
import { PROJECT_FIELD_STRINGS, SETTINGS_STRINGS } from './settings/strings';
import { COMMAND_ID } from './shell/commands';
import type { StepRunnerOptions } from './shell/process-progress';
import { APP_STRINGS } from './shell/strings';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';

const harness = vi.hoisted(() => ({
  stores: [] as unknown[], queued: [] as (() => void)[], time: 0, holdSteps: false,
}));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});
vi.mock('./shell/process-progress', async (importActual) => {
  const actual = await importActual<typeof import('./shell/process-progress')>();
  return { ...actual, runProcessSteps: <T,>(steps: ProcessSteps<T>, options: StepRunnerOptions<T>) =>
    actual.runProcessSteps(steps, !harness.holdSteps ? options : {
      ...options,
      now: () => { harness.time += 130; return harness.time; },
      schedule: (run) => { harness.queued.push(run); },
    }) };
});

afterEach(() => {
  cleanup();
  harness.queued.length = 0;
  harness.holdSteps = false;
  vi.restoreAllMocks();
});

const TYPED = '編集中';
const FULL_MAX = 10000;

/** 1000 年から在る面「エー」を選び、`at` の年で鍵を開ける。`later` は「エー」の 2 つ目の歴史の錨の年月。 */
async function mount(at: TimePoint, options: {
  readonly later?: TimePoint;
  readonly prepareApi?: (bench: AppBenchApi) => void;
} = {}): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 20, 20);
  const feature = withName(a.feature, 'エー');
  const base = history('a', [
    { year: 1000, features: [feature], vertices: a.vertices },
    ...(options.later === undefined ? [] : [{ year: options.later.year, features: [feature], vertices: a.vertices }]),
  ]);
  const later = options.later;
  const own = later === undefined ? base : { ...base, series: { ...base.series,
    entries: base.series.entries.map((entry, i) => (i === 0 ? { ...entry, end: later } : { ...entry, start: later })) } };
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    { ...buildEmptyProject(), histories: [own] }, options.prepareApi, { waitForCommit: false });
  await moveTo(app, at);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(asFeatureId('a')));
  await app.flush();
  return app;
}

async function moveTo(app: AppBench, at: TimePoint): Promise<void> {
  act(() => app.store.getState().setCurrentTime(at, TIME_CHANGE_SOURCE.NumericJump));
  await app.flush();
}

/** 右サイドバーの名前の欄（追加の道具の名前の欄は別）。 */
function nameInput(): HTMLElement {
  const found = screen.getAllByLabelText(PROPERTY_STRINGS.nameLabel)
    .find((element) => element.getAttribute('data-testid') !== 'add-name');
  if (found === undefined) throw new Error('右サイドバーに名前の欄が無い');
  return found;
}

async function typeName(app: AppBench): Promise<void> {
  act(() => { fireEvent.change(nameInput(), { target: { value: TYPED } }); });
  await app.flush();
}

async function runCommand(app: AppBench, menu: string, command: string): Promise<void> {
  await app.click(`menu-${menu}`);
  const item = screen.getByTestId(`menu-items-${menu}`).querySelector(`[data-command="${command}"]`);
  if (item === null) throw new Error(`${command} が無い`);
  act(() => { fireEvent.click(item); });
  await app.flush();
}

async function openSettings(app: AppBench): Promise<void> {
  await runCommand(app, 'tools', COMMAND_ID.ToolsSettings);
  await app.click('settings-tab-project');
}

function typeMaxYear(year: number): void {
  act(() => {
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear), { target: { value: String(year) } });
  });
}

async function saveMaxYear(app: AppBench, year: number): Promise<void> {
  await openSettings(app);
  typeMaxYear(year);
  await app.click('settings-save');
}

const maxYear = (app: AppBench): number => app.store.getState().projectSettings.timelineMaxYear;

/** 面の道具で、「エー」から離れた所に 3 点打つ。 */
async function drawFace(app: AppBench): Promise<void> {
  await app.click('tool-add.area');
  for (const [x, y] of [[-40, 40], [-20, 40], [-20, 55]] as const) await app.tap('add-input-layer', x, y);
  expect(app.text('add-vertex-count')).toBe('3');
}

/** 面を描いて名前を打ち、［保存］が進んでいる途中で止める。 */
async function holdAddSave(app: AppBench): Promise<void> {
  await drawFace(app);
  await app.click('add-complete');
  fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい面' } });
  harness.holdSteps = true;
  await app.click('add-save');
  expect(app.has('add-save-busy')).toBe(true);
}

/** 止めてある追加の保存を最後まで進める。 */
async function finishAddSave(app: AppBench): Promise<void> {
  for (let pass = 0; harness.queued.length > 0 && pass < 200; pass += 1) {
    act(() => harness.queued.shift()!());
    await app.flush();
  }
  expect(harness.queued).toHaveLength(0);
  harness.holdSteps = false;
}

describe('右サイドバーの入力を捨てることになる時間軸の範囲の保存は、保存する前に聞く', () => {
  it.each(['button', 'escape'] as const)('［設定に戻る］なら設定も年も入力も変わらない（%s）', async (answer) => {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    const before = app.store.getState().domain;
    await saveMaxYear(app, 1100);
    expect(app.text('settings-property-consent')).toContain(SETTINGS_STRINGS.propertyConsentBody);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().domain).toBe(before);

    if (answer === 'button') await app.click('settings-property-keep');
    else await app.key('Escape');
    expect(app.has('settings-property-consent')).toBe(false);
    expect(app.has('settings-dialog')).toBe(true);
    expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear)).toHaveValue(1100);
    expect(maxYear(app)).toBe(FULL_MAX);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1500));
    expect(nameInput()).toHaveValue(TYPED);
  });

  it('捨てると答えると、入力を捨てて設定を保存し、その後に全画面の確認は出ない', async () => {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    await saveMaxYear(app, 1100);
    await app.click('settings-property-discard');
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(maxYear(app)).toBe(1100);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1100));
    expect(app.store.getState().activeFeature).toBe(asFeatureId('a'));
    expect(nameInput()).toHaveValue('エー');
    expect(app.text('app-can-undo')).toBe('1');
  });

  it('世代数の確認で設定が閉じないときも、設定の下に確認は立たない', async () => {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    await openSettings(app);
    typeMaxYear(1100);
    await app.click('settings-tab-backup');
    act(() => {
      fireEvent.change(screen.getByTestId('settings-backup-generations'), { target: { value: '3' } });
    });
    await app.click('settings-save');
    await app.click('settings-property-discard');
    expect(app.has('backup-shrink')).toBe(true);
    expect(maxYear(app)).toBe(1100);
    expect(app.has('draft-discard-confirm')).toBe(false);
  });

  it('描きかけもあるときは、描きかけ・右サイドバーの入力の順に聞く。後のほうで戻っても両方残る', async () => {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    await drawFace(app);
    await saveMaxYear(app, 1100);
    expect(app.has('settings-drawing-consent')).toBe(true);
    expect(app.has('settings-property-consent')).toBe(false);
    await app.click('settings-drawing-discard');
    expect(app.has('settings-drawing-consent')).toBe(false);
    expect(app.has('settings-property-consent')).toBe(true);
    await app.click('settings-property-keep');
    expect(maxYear(app)).toBe(FULL_MAX);
    expect(app.text('add-vertex-count')).toBe('3');
    expect(nameInput()).toHaveValue(TYPED);

    await app.click('settings-save');
    await app.click('settings-drawing-discard');
    await app.click('settings-property-discard');
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(maxYear(app)).toBe(1100);
    expect(app.text('add-vertex-count')).toBe('0');
    expect(nameInput()).toHaveValue('エー');
  });

  it('聞かない: 年が範囲の中に残る保存では、入力も残る', async () => {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    await saveMaxYear(app, 2000);
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(maxYear(app)).toBe(2000);
    expect(nameInput()).toHaveValue(TYPED);
  });

  it('聞かない: 同じ年の中で寄り、編集対象が変わらなければ、入力は残る', async () => {
    const app = await mount(timePointYearMonth(1500, 6));
    await typeName(app);
    await saveMaxYear(app, 1500);
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1500));
    expect(nameInput()).toHaveValue(TYPED);
  });

  it('同じ年の中で寄っても、歴史の錨が替わるなら聞く', async () => {
    const app = await mount(timePointYearMonth(1500, 6), { later: timePointYearMonth(1500, 3) });
    await typeName(app);
    await saveMaxYear(app, 1500);
    expect(app.has('settings-property-consent')).toBe(true);
    await app.click('settings-property-discard');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1500));
    expect(nameInput()).toHaveValue('エー');
  });
});

describe('保存が断られたときは、右サイドバーの入力を捨てない', () => {
  it('値の検査で断られたら、聞かずに理由を出し、入力は残る', async () => {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    await saveMaxYear(app, -5000);
    expect(app.has('settings-errors')).toBe(true);
    expect(app.has('settings-property-consent')).toBe(false);
    expect(maxYear(app)).toBe(FULL_MAX);
    expect(nameInput()).toHaveValue(TYPED);
  });

  it('ファイルを読み込んでいる間は断り、入力は残る', async () => {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    app.api.next = () => new Promise<LoadResponse>(() => {});
    await runCommand(app, 'file', COMMAND_ID.FileOpen);
    await app.click('unsaved-discard');
    await saveMaxYear(app, 1100);
    expect(app.text('settings-errors')).toContain(APP_STRINGS.editRefusedDuringLoad);
    expect(app.has('settings-property-consent')).toBe(false);
    expect(maxYear(app)).toBe(FULL_MAX);
    expect(nameInput()).toHaveValue(TYPED);
  });

  it('聞いている間に追加の保存が終わって記録が替わったら、捨てると答えても断り、入力は残る', async () => {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    await holdAddSave(app);
    await openSettings(app);
    typeMaxYear(1100);
    await app.click('settings-save');
    // 追加の道具も描いた形を持っているので、先に描きかけを聞く。
    await app.click('settings-drawing-discard');
    expect(app.has('settings-property-consent')).toBe(true);
    await finishAddSave(app);
    // 新しい面へ選択が移ったので、入力を捨てるかの確認が設定の上に出る。先に答える。
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-cancel');
    await app.click('settings-property-discard');
    expect(app.text('settings-property-consent-notice')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    expect(maxYear(app)).toBe(FULL_MAX);
    expect(nameInput()).toHaveValue(TYPED);
  });
});

describe('設定を開いている間に確認が立ったら、設定の上に出て先に答えてもらう', () => {
  /** 追加の保存の途中で設定を開き、`meanwhile` のあと保存を終わらせて、確認を立てる。 */
  async function confirmOverSettings(meanwhile: (app: AppBench) => Promise<void> = async () => {}): Promise<AppBench> {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    await holdAddSave(app);
    await openSettings(app);
    act(() => screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear).focus());
    await meanwhile(app);
    await finishAddSave(app);
    expect(app.has('settings-dialog')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(true);
    return app;
  }

  it('確認は設定より後ろに置かれ（同じ重なりの順では後が上）、焦点を受け取る', async () => {
    await confirmOverSettings();
    const confirm = screen.getByTestId('draft-discard-confirm');
    expect(screen.getByTestId('settings-dialog').compareDocumentPosition(confirm)
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(confirm.contains(document.activeElement)).toBe(true);
  });

  it.each(['button', 'escape', 'discard'] as const)('答えると確認だけが閉じ、焦点は設定に戻る（%s）', async (answer) => {
    const app = await confirmOverSettings();
    if (answer === 'escape') await app.key('Escape');
    else await app.click(`draft-discard-confirm-${answer === 'button' ? 'cancel' : 'confirm'}`);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.has('settings-dialog')).toBe(true);
    expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear)).toHaveFocus();
    if (answer !== 'discard') {
      expect(app.store.getState().activeFeature).toBe(asFeatureId('a'));
      expect(nameInput()).toHaveValue(TYPED);
    }
    await app.key('Escape');
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
  });

  it('設定の中で聞いている間に立っても、Esc は上の確認だけに効き、設定の問いは残る', async () => {
    const app = await confirmOverSettings(async (bench) => {
      typeMaxYear(1100);
      await bench.click('settings-save');
      await bench.click('settings-drawing-discard');
      expect(bench.has('settings-property-consent')).toBe(true);
    });
    await app.key('Escape');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.has('settings-property-consent')).toBe(true);
    expect(nameInput()).toHaveValue(TYPED);
  });

  // 追加の自動配色で 1500 年に歴史の錨ができたので、配色を変えても編集対象は替わらない。
  it('戻ると答えた後に配色を保存すると、聞かずに保存し、入力した項目は残る（B554）', async () => {
    const app = await confirmOverSettings();
    await app.click('draft-discard-confirm-cancel');
    const before = app.store.getState().domain;
    await app.click('settings-palette-add');
    await app.click('settings-save');
    expect(app.has('settings-property-consent')).toBe(false);
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().domain).not.toBe(before);
    expect(nameInput()).toHaveValue(TYPED);
  });
});

describe('［元の場所に戻る］を選ぶと、入力した項目が残る', () => {
  const colorOf = (app: AppBench, year: number): string | undefined =>
    featureByIdAt(app.store.getState().domain, timePointYear(year), asFeatureId('a'))?.color.fillColor;

  async function addFace(app: AppBench): Promise<void> {
    await drawFace(app);
    await app.click('add-complete');
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい面' } });
    await app.click('add-save');
    expect(app.has('draft-discard-confirm')).toBe(true);
  }

  it.each([
    ['歴史の錨がある年', 1000, undefined],
    ['歴史の錨が無い年', 1500, undefined],
    ['月の付いた歴史の錨がある年', 1500, timePointYearMonth(1500, 3)],
  ] as const)('面を追加した後（%s）。触っていない色は新しい値になり、保存しても古い色へ戻らない', async (_, year, later) => {
    const at = later === undefined ? timePointYear(year) : timePointYearMonth(year, 6);
    const app = await mount(at, later === undefined ? {} : { later });
    const old = featureByIdAt(app.store.getState().domain, at, asFeatureId('a'))?.color.fillColor;
    await typeName(app);
    await addFace(app);
    const now = featureByIdAt(app.store.getState().domain, at, asFeatureId('a'))?.color.fillColor;
    expect(now).not.toBe(old);

    await app.click('draft-discard-confirm-cancel');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().activeFeature).toBe(asFeatureId('a'));
    expect(app.store.getState().currentTime).toEqual(at);
    expect(nameInput()).toHaveValue(TYPED);
    expect(screen.getByLabelText(STYLE_STRINGS.fillColorLabel)).toHaveValue(now);

    await app.click('save-button');
    const saved = featureByIdAt(app.store.getState().domain, at, asFeatureId('a'));
    expect(saved?.color.fillColor).toBe(now);
    expect(nameInput()).toHaveValue(TYPED);
    expect(app.has('draft-discard-confirm')).toBe(false);
  });

  it('別の年の歴史の錨を選んで入力していても、戻れて、保存の行き先は変わらない', async () => {
    const app = await mount(timePointYear(1500));
    await app.click('anchor-section-summary');
    await app.click('anchor-row-anchor-a-0');
    await moveTo(app, timePointYear(1500));
    expect(screen.getByTestId('anchor-row-anchor-a-0')).toHaveAttribute('aria-selected', 'true');
    await typeName(app);
    const target = app.text('save-button');
    act(() => app.store.getState().setActiveFeature(null));
    await app.flush();
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-cancel');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameInput()).toHaveValue(TYPED);
    expect(app.text('save-button')).toBe(target);
    await app.click('save-button');
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1500), asFeatureId('a'))?.attributes.name).toBe(TYPED);
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1000), asFeatureId('a'))?.attributes.name).toBe('エー');
  });

  it('戻った後に別の年へ移ると、また聞く', async () => {
    const app = await mount(timePointYear(1500));
    await typeName(app);
    await addFace(app);
    await app.click('draft-discard-confirm-cancel');
    await moveTo(app, timePointYear(1600));
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime).toEqual(timePointYear(1500));
    expect(nameInput()).toHaveValue(TYPED);
  });

  it('戻った後の「元に戻す」は、聞かずに、入力した名前を残して、触っていない色だけを確定済みの色へ合わせる', async () => {
    const app = await mount(timePointYear(1000));
    const old = colorOf(app, 1000);
    await typeName(app);
    await addFace(app);
    await app.click('draft-discard-confirm-cancel');
    await runCommand(app, 'edit', COMMAND_ID.EditUndo);
    expect(colorOf(app, 1000)).toBe(old);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameInput()).toHaveValue(TYPED);
    expect(screen.getByLabelText(STYLE_STRINGS.fillColorLabel)).toHaveValue(old);
  });
});

describe('設定の取り消し・やり直しで右の欄の入力が失われるとき（B1118）', () => {
  it.each([
    ['元に戻す', COMMAND_ID.EditUndo, 3000],
    ['やり直す', COMMAND_ID.EditRedo, FULL_MAX],
  ] as const)('%s で範囲が狭まる前に聞き、断れば元の場所と入力を残す', async (_, command, beforeMax) => {
    const app = await mount(timePointYear(1050));
    await saveMaxYear(app, 1100);
    if (command === COMMAND_ID.EditUndo) await saveMaxYear(app, beforeMax);
    else await runCommand(app, 'edit', COMMAND_ID.EditUndo);
    await moveTo(app, timePointYear(1500));
    await typeName(app);
    const before = app.store.getState().domain;

    await runCommand(app, 'edit', command);
    expect(maxYear(app)).toBe(beforeMax);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeEnabled();
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1500));
    expect(nameInput()).toHaveValue(TYPED);

    await runCommand(app, 'edit', command);
    await app.click('draft-discard-confirm-confirm');
    expect(maxYear(app)).toBe(1100);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1100));
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameInput()).toHaveValue('エー');
  });

  it.each([COMMAND_ID.EditUndo, COMMAND_ID.EditRedo])('範囲内に居るときは聞かず入力を保つ（%s）', async (command) => {
    const app = await mount(timePointYear(1050));
    await saveMaxYear(app, 1100);
    if (command === COMMAND_ID.EditUndo) await saveMaxYear(app, 3000);
    else await runCommand(app, 'edit', COMMAND_ID.EditUndo);
    await typeName(app);

    await runCommand(app, 'edit', command);
    expect(maxYear(app)).toBe(1100);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1050));
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameInput()).toHaveValue(TYPED);
  });
});

describe('B1118: 同じ年への補正と、続けて範囲を狭める履歴', () => {
  async function prepareNarrowing(app: AppBench, command: typeof COMMAND_ID.EditUndo | typeof COMMAND_ID.EditRedo): Promise<void> {
    if (command === COMMAND_ID.EditUndo) {
      for (const max of [1100, 1500, 3000]) await saveMaxYear(app, max);
    } else {
      for (const max of [3000, 1500, 1100]) await saveMaxYear(app, max);
      await runCommand(app, 'edit', COMMAND_ID.EditUndo);
      await runCommand(app, 'edit', COMMAND_ID.EditUndo);
    }
    expect(maxYear(app)).toBe(3000);
    await moveTo(app, timePointYearMonth(1500, 6));
    await typeName(app);
  }

  it.each([COMMAND_ID.EditUndo, COMMAND_ID.EditRedo] as const)('同じ錨で6月から年ちょうどに補正した後も、次の補正を取りやめられる（%s）', async (command) => {
    const app = await mount(timePointYear(1050));
    await prepareNarrowing(app, command);
    await runCommand(app, 'edit', command);
    expect(maxYear(app)).toBe(1500);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1500));
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameInput()).toHaveValue(TYPED);
    const before = app.store.getState().domain;
    const beforeSelection = app.store.getState().selection;
    await runCommand(app, 'edit', command);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(maxYear(app)).toBe(1500);
    expect(app.store.getState().domain).toBe(before);
    expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeEnabled();
    await app.click('draft-discard-confirm-cancel');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(maxYear(app)).toBe(1500);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1500));
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().selection).toEqual(beforeSelection);
    expect(nameInput()).toHaveValue(TYPED);
    await runCommand(app, 'edit', command);
    await app.click('draft-discard-confirm-confirm');
    expect(maxYear(app)).toBe(1100);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1100));
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameInput()).toHaveValue('エー');
  });

  it('確認を開いた後に入力だけが更新された場合、前の回答で新しい入力を消さない', async () => {
    const app = await mount(timePointYear(1050));
    await prepareNarrowing(app, COMMAND_ID.EditUndo);
    await runCommand(app, 'edit', COMMAND_ID.EditUndo);
    const before = app.store.getState().domain;
    await runCommand(app, 'edit', COMMAND_ID.EditUndo);
    expect(app.has('draft-discard-confirm')).toBe(true);
    // 通常は全面の確認が入力を遮る。遅れて届いた入力更新を模擬し、古い回答で消さないことだけを検査する。
    act(() => fireEvent.change(nameInput(), { target: { value: '新しい未確定の入力' } }));
    await app.flush();
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().domain).toBe(before);
    expect(maxYear(app)).toBe(1500);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1500));
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameInput()).toHaveValue('新しい未確定の入力');
    await runCommand(app, 'edit', COMMAND_ID.EditUndo);
    await app.click('draft-discard-confirm-confirm');
    expect(maxYear(app)).toBe(1100);
    expect(nameInput()).toHaveValue('エー');
  });

  it.each([COMMAND_ID.EditUndo, COMMAND_ID.EditRedo] as const)('同年3月の錨から年ちょうどに補正する前にも確認する（%s）', async (command) => {
    const app = await mount(timePointYear(1050), { later: timePointYearMonth(1500, 3) });
    await prepareNarrowing(app, command);
    const before = app.store.getState().domain;
    await runCommand(app, 'edit', command);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(maxYear(app)).toBe(3000);
    expect(app.store.getState().currentTime).toEqual(timePointYearMonth(1500, 6));
    expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeEnabled();
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().currentTime).toEqual(timePointYearMonth(1500, 6));
    expect(nameInput()).toHaveValue(TYPED);
    await runCommand(app, 'edit', command);
    await app.click('draft-discard-confirm-confirm');
    expect(maxYear(app)).toBe(1500);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1500));
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameInput()).toHaveValue('エー');
  });
});
