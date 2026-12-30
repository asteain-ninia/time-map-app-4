// B590: 地物を選択してから［分割］［所属］［結合］を選ぶと、選択している地物がそのまま対象になる。［結合］では 1 つ目の
// 対象になる。別の地物にするときは［選択を解除］を押す。分割できない集約地物などを選択しているときは、今までどおり
// ツールの中で選択する。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature, createPointFeature } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { createVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { MERGE_STRINGS } from './merge/strings';
import { REPARENT_STRINGS } from './reparent/strings';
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

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const a = leafTile('a', 0, 0, 20, 20);
const b = leafTile('b', 20, 0, 20, 20, undefined, [a]);
const c = leafTile('c', 60, 0, 20, 20);
const s1 = leafTile('s1', 100, 0, 20, 20, 'land');
const s2 = leafTile('s2', 120, 0, 20, 20, 'land', [s1]);

const vp = createVertex(asVertexId('v-p'), createCoordinate(3, 3));
const vl = [createVertex(asVertexId('v-l-0'), createCoordinate(3, 17)), createVertex(asVertexId('v-l-1'), createCoordinate(8, 17))];
const COLOR = a.feature.color;
/** 点情報 p と線情報 l は、どちらもエーの土地の中にある。 */
const p = { feature: createPointFeature(fid('p'), createBasicAttributes('p', 0, 1), COLOR, vp.id), vertices: [vp] };
const l = { feature: createLineFeature(fid('l'), createBasicAttributes('l', 0, 1), COLOR, vl.map((v) => v.id)), vertices: vl };

const own = (id: string, name: string, t: { feature: Parameters<typeof withName>[0]; vertices: Parameters<typeof history>[1][number]['vertices'] }, end?: number) =>
  history(id, [{ year: 1000, ...(end === undefined ? {} : { end }), features: [withName(t.feature, name)], vertices: t.vertices }]);

/** a・b・c は 1000 年からの国（c は 1300 年で終わる）。land は州 s1・s2 を持つ国。 */
const WORLD: DomainProject = {
  ...buildEmptyProject(),
  histories: [
    own('a', 'エー', a),
    own('b', 'ビー', b),
    own('c', 'シー', c, 1300),
    history('land', [{ year: 1000, features: [withName(aggregate('land'), 'ランド')], vertices: [] }]),
    own('s1', '東州', s1),
    own('s2', '西州', s2),
    own('p', '港', p),
    own('l', '街道', l),
  ],
};

async function mountSelecting(id: string | null, year = 1200): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, WORLD);
  await app.click('mode-view');
  await app.moveTo(year);
  if (id !== null) await select(app, id);
  return app;
}

async function select(app: AppBench, id: string): Promise<void> {
  act(() => { app.store.getState().setActiveFeature(fid(id)); });
  await app.flush();
}

const active = (app: AppBench): string | null => app.store.getState().activeFeature;
const target = (app: AppBench): string => app.text('option-bar-target');

const TOOLS = [
  ['分割', 'tool-edit.knife', 'knife', 'k'],
  ['所属', 'tool-edit.reparent', 'reparent', 'h'],
  ['結合', 'tool-edit.merge', 'merge', 'j'],
] as const;

describe('B590: 選択している国が、そのまま対象になる', () => {
  it.each(TOOLS)('%s: ボタンでもキーでも対象になり、選択も残る', async (_label, button, _slot, key) => {
    const app = await mountSelecting('a');
    await app.click(button);
    expect(target(app)).toContain('エー');
    expect(active(app)).toBe('a');
    await app.click('tool-edit.select');
    await select(app, 'b');
    await app.key(key);
    expect(target(app)).toContain('ビー');
    expect(target(app)).not.toContain('エー');
  });

  it.each(TOOLS)('%s: ［選択を解除］で未選択に戻り、別の国をクリックするとその国が対象になる', async (_label, button, slot) => {
    const app = await mountSelecting('a');
    await app.click(button);
    await app.click(`${slot}-clear`);
    expect(target(app)).toContain('未選択');
    expect(screen.getByTestId(`${slot}-clear`)).toBeDisabled();
    await app.tap(`${slot}-input-layer`, 70, 10);
    expect(target(app)).toContain('シー');
    expect(target(app)).not.toContain('エー');
  });

  it.each(TOOLS)('%s: Esc は対象・選択・ツールの順に 1 段ずつ戻る', async (_label, button, slot) => {
    const app = await mountSelecting('a');
    await app.click(button);
    await app.key('Escape');
    expect(target(app)).toContain('未選択');
    expect(active(app)).toBe('a');
    await app.key('Escape');
    expect(active(app)).toBeNull();
    await app.key('Escape');
    expect(app.has(`${slot}-input-layer`)).toBe(false);
  });

  it.each(TOOLS)('%s: 何も選択していなければ、未選択から始まる', async (_label, button, slot) => {
    const app = await mountSelecting(null);
    await app.click(button);
    expect(target(app)).toContain('未選択');
    await app.tap(`${slot}-input-layer`, 10, 10);
    expect(target(app)).toContain('エー');
  });

  it.each(TOOLS)('%s: 表示中の年に存在しない国を選択していれば、未選択から始まる', async (_label, button, slot) => {
    const app = await mountSelecting('c', 1250);
    await app.moveTo(1400);
    expect(active(app)).toBe('c');
    await app.click(button);
    expect(target(app)).toContain('手順 1/');
    await app.tap(`${slot}-input-layer`, 10, 10);
    expect(target(app)).toContain('エー');
    expect(target(app)).not.toContain('シー');
  });

  it.each(TOOLS)('%s: ツールを選んだ後に一覧で別の国を選択しても、対象は入れ替わらない', async (_label, button, slot) => {
    const app = await mountSelecting('a');
    await app.click(button);
    await app.click(`${slot}-clear`);
    await select(app, 'b');
    expect(target(app)).toContain('未選択');
  });

  it.each(TOOLS)('%s: 閲覧のみでは、ボタンもキーもツールを選ばない', async (_label, button, slot, key) => {
    const app = await mountSelecting('a');
    await app.click('mode-view');
    act(() => { fireEvent.click(screen.getByTestId(button)); });
    await app.key(key);
    expect(app.has(`${slot}-input-layer`)).toBe(false);
    // 編集に戻しただけでは、ツールも対象も入らない。
    await app.click('mode-view');
    expect(app.has(`${slot}-input-layer`)).toBe(false);
  });

  it.each([
    ['split', 'エー'], ['changeAffiliation', 'エー'], ['merge', 'エー'],
  ])('右クリックメニューの %s でも、右クリックした国が対象になる', async (item, name) => {
    const app = await mountSelecting('b');
    await app.click('tool-edit.select');
    await app.rightClick('map-input-layer', 10, 10);
    act(() => {
      fireEvent.click(screen.getByTestId('context-menu').querySelector(`[data-item-kind="${item}"]`)!);
    });
    await app.flush();
    expect(target(app)).toContain(name);
    expect(target(app)).not.toContain('ビー');
  });
});

describe('B590: 分割', () => {
  it.each(['p', 'l'])('点情報・線情報（%s）は、分割でも結合でも対象にならない', async (id) => {
    const app = await mountSelecting(id);
    await app.click('tool-edit.knife');
    expect(target(app)).toContain('未選択');
    await app.click('tool-edit.merge');
    expect(target(app)).toContain('未選択');
    expect(active(app)).toBe(id);
  });

  it('対象になった後のクリックは、分断線の頂点になる', async () => {
    const app = await mountSelecting('a');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 10, 25);
    await app.tap('knife-input-layer', 10, -5);
    expect(app.text('knife-point-count')).toContain('2');
    await app.click('knife-confirm-cut');
    await screen.findByTestId('knife-confirm-inheritor');
  });

  it('州を持つ国は分割できないので、断らずに未選択から始まる', async () => {
    const app = await mountSelecting('land');
    await app.click('tool-edit.knife');
    expect(target(app)).toContain('未選択');
    expect(active(app)).toBe('land');
    await app.tap('knife-input-layer', 10, 10);
    expect(target(app)).toContain('エー');
  });

  it('対象を離すと、前に分割で選んだ国でなく、いまの選択のままになる', async () => {
    const app = await mountSelecting('b');
    await app.click('tool-edit.knife');
    await app.click('tool-edit.select');
    await select(app, 'a');
    await app.click('tool-edit.knife');
    await app.click('knife-clear');
    expect(active(app)).toBe('a');
  });

  it('［選択を解除］は、頂点が 1 つなら聞かずに離し、確定できる分断線があれば聞く', async () => {
    const app = await mountSelecting('a');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 10, 25);
    await app.click('knife-clear');
    expect(target(app)).toContain('未選択');
    await app.tap('knife-input-layer', 10, 10);
    await app.tap('knife-input-layer', 10, 25);
    await app.tap('knife-input-layer', 10, -5);
    await app.click('knife-clear');
    expect(app.has('knife-draft-discard-confirm')).toBe(true);
    await app.click('knife-draft-discard-no');
    expect(app.text('knife-point-count')).toContain('2');
    // 続けた後の Esc は、今までどおり分断線だけを捨てる。
    await app.key('Escape');
    await app.click('knife-draft-discard-yes');
    expect(target(app)).toContain('エー');
    await app.tap('knife-input-layer', 10, 25);
    await app.tap('knife-input-layer', 10, -5);
    await app.click('knife-clear');
    await app.click('knife-draft-discard-yes');
    expect(target(app)).toContain('未選択');
  });

  it('分割を確定した後は、未選択に戻る', async () => {
    const app = await mountSelecting('a');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 10, 25);
    await app.tap('knife-input-layer', 10, -5);
    await app.click('knife-confirm-cut');
    await screen.findByTestId('knife-confirm-inheritor');
    await app.click('knife-confirm-inheritor');
    await screen.findByTestId('add-name');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新国' } }); });
    await app.click('add-save');
    await waitFor(() => expect(app.has('add-name')).toBe(false));
    await app.flush();
    expect(app.store.getState().activeTool).toBe('edit.knife');
    expect(target(app)).toContain('未選択');
  });
});

describe('B590: 結合', () => {
  const targets = (): string => screen.getByTestId('option-bar-target').textContent?.replace(/^手順 \d\/2/, '') ?? '';

  it('選択している国が 1 つ目の対象になり、もう 1 つクリックすれば結合できる', async () => {
    const app = await mountSelecting('a');
    await app.click('tool-edit.merge');
    await app.tap('merge-input-layer', 30, 10);
    expect(targets()).toBe('エー（末端地物） ほか 1 件');
    expect(screen.getByTestId('merge-confirm')).toBeEnabled();
  });

  it('対象が選択済みの国を同じ所でクリックしても、外れも二重に入りもしない。ほかの国は今までどおり外れる', async () => {
    const app = await mountSelecting('a');
    await app.click('tool-edit.merge');
    await app.tap('merge-input-layer', 10, 10);
    expect(targets()).toBe('エー（末端地物）');
    expect(app.text('statusbar-result')).toContain(MERGE_STRINGS.targetKept('エー'));
    await app.tap('merge-input-layer', 30, 10);
    await app.tap('merge-input-layer', 30, 10);
    expect(targets()).toBe('エー（末端地物）');
    // ［選択を解除］の後に選んだ国は、ほかの国と同じ扱いになる。
    await app.click('merge-clear');
    await app.tap('merge-input-layer', 10, 10);
    await app.tap('merge-input-layer', 10, 10);
    expect(targets()).toBe('（未選択）');
  });

  it('州を持つ国も 1 つ目の対象になる', async () => {
    const app = await mountSelecting('land');
    await app.click('tool-edit.merge');
    expect(targets()).toContain('ランド');
  });

  it('一覧のチェックが 2 件以上あれば、チェックを付けた地物が対象になる。1 件なら、選択している国が対象になる', async () => {
    const app = await mountSelecting('a');
    await app.click('ledger-mark-b');
    await app.click('tool-edit.merge');
    expect(targets()).toBe('エー（末端地物）');
    await app.click('ledger-mark-c');
    expect(targets()).toMatch(/^[ビシ]ー（末端地物） ほか 1 件$/);
    // チェックを全部外せば、チェックから入れた対象は離す。
    await app.click('ledger-mark-b');
    await app.click('ledger-mark-c');
    expect(targets()).toBe('（未選択）');
  });

  it('チェックを付け外ししても、選択から入った対象は残る', async () => {
    const app = await mountSelecting('a');
    await app.click('tool-edit.merge');
    await app.click('ledger-mark-b');
    await app.click('ledger-mark-b');
    expect(targets()).toBe('エー（末端地物）');
  });
});

describe('B972: 結合の対象は、一覧のチェックを 1 件に減らしてもチェックに合わせる', () => {
  const targets = (): string => screen.getByTestId('option-bar-target').textContent?.replace(/^手順 \d\/2/, '') ?? '';

  it('チェックを外した地物は対象からも外れ、結合を確定できない', async () => {
    const app = await mountSelecting('a');
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    await app.click('tool-edit.merge');
    expect(screen.getByTestId('merge-confirm')).toBeEnabled();
    await app.click('ledger-mark-b');
    expect(targets()).toBe('エー（末端地物）');
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
    await app.click('ledger-mark-a');
    expect(targets()).toBe('（未選択）');
  });

  it('年を移してチェックが 1 件になったときも、チェックに合わせる', async () => {
    const app = await mountSelecting(null);
    await app.click('ledger-mark-b');
    await app.click('ledger-mark-c');
    await app.click('tool-edit.merge');
    await app.moveTo(1400);
    expect(targets()).toBe('ビー（末端地物）');
  });

  it('地図でクリックして足した対象は、チェックが 1 件・0 件になっても残る', async () => {
    const app = await mountSelecting(null);
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    await app.click('tool-edit.merge');
    await app.tap('merge-input-layer', 70, 10);
    await app.click('ledger-mark-a');
    expect(targets()).toBe('ビー（末端地物） ほか 1 件');
    await app.click('ledger-mark-b');
    expect(targets()).toBe('シー（末端地物）');
  });

  it('［選択を解除］の後に地図でクリックした地物は、チェックを外しても対象に残る', async () => {
    const app = await mountSelecting(null);
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    await app.click('tool-edit.merge');
    await app.click('merge-clear');
    await app.tap('merge-input-layer', 30, 10);
    await app.click('ledger-mark-b');
    expect(targets()).toBe('ビー（末端地物）');
  });

  it('選択から入った対象は、チェックが 1 件になっただけでは外れない', async () => {
    const app = await mountSelecting('a');
    await app.click('tool-edit.merge');
    await app.click('ledger-mark-b');
    expect(targets()).toBe('エー（末端地物）');
  });
});

describe('B590: 所属', () => {
  it('同じ国をもう一度クリックしても対象のままで、次のクリックが新しい上位領域になる', async () => {
    const app = await mountSelecting('a');
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', 10, 10);
    expect(app.text('option-bar-next-step')).toBe(REPARENT_STRINGS.samePickNotice);
    expect(app.text('reparent-target')).toBe('a');
    expect(app.text('reparent-parent')).toBe('');
    await app.tap('reparent-input-layer', 30, 10);
    expect(app.text('reparent-target')).toBe('a');
    expect(app.text('reparent-parent')).toBe('b');
  });

  it.each(['p', 'l'])('点情報・線情報（%s）は所属を持たないので、未選択から始まる。その上を押すと下の国が対象になる', async (id) => {
    const app = await mountSelecting(id);
    expect(app.has('basic-info')).toBe(true);
    expect(app.has('parent-row')).toBe(false);
    await app.click('tool-edit.reparent');
    expect(target(app)).toContain('未選択');
    expect(active(app)).toBe(id);
    await app.tap('reparent-input-layer', 3, 3);
    expect(app.text('reparent-target')).toBe('a');
  });

  it('一覧のチェックがあれば、チェックを付けた地物が対象になる', async () => {
    const app = await mountSelecting('a');
    await app.click('ledger-mark-b');
    await app.click('tool-edit.reparent');
    expect(app.text('reparent-target')).toBe('b');
  });

  it('点情報・線情報だけにチェックがあれば、チェックが無いときと同じに始まる', async () => {
    const app = await mountSelecting(null);
    await app.click('ledger-mark-p');
    await app.click('ledger-mark-l');
    await app.click('tool-edit.reparent');
    expect(target(app)).toContain('未選択');
    await app.tap('reparent-input-layer', 30, 10);
    expect(app.text('reparent-target')).toBe('b');
    expect(app.text('reparent-parent')).toBe('');
    await app.click('tool-edit.select');
    await select(app, 'a');
    await app.key('h');
    expect(app.text('reparent-target')).toBe('a');
  });

  it('面情報のチェックを外して点情報だけが残れば、未選択に戻る', async () => {
    const app = await mountSelecting(null);
    await app.click('ledger-mark-p');
    await app.click('ledger-mark-b');
    await app.click('tool-edit.reparent');
    expect(target(app)).not.toContain('未選択');
    await app.click('ledger-mark-b');
    expect(target(app)).toContain('未選択');
  });

  it('右サイドバーのボタンから来たときは、その地物の画面が今までどおり開く', async () => {
    const app = await mountSelecting('a');
    await app.click('parent-pick');
    expect(app.has('reparent-options-dialog')).toBe(true);
    expect(app.text('reparent-target')).toBe('a');
  });
});

describe('B590: 対象になった直後の、ほかの操作', () => {
  it.each(TOOLS)('%s: Ctrl+Z と［元に戻す］は、クリックで対象にしたときと同じ結果になる', async (_label, button, slot) => {
    const run = async (byClick: boolean): Promise<readonly unknown[]> => {
      const app = await mountSelecting(byClick ? null : 'a');
      await app.click(button);
      if (byClick) await app.tap(`${slot}-input-layer`, 10, 10);
      const before = app.store.getState().domain;
      const seen: unknown[] = [target(app)];
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      seen.push(app.store.getState().domain === before, target(app), app.text('statusbar-result'));
      await app.key('Delete');
      seen.push(app.store.getState().domain === before, target(app), app.has('delete-impact'), app.text('statusbar-result'));
      cleanup();
      return seen;
    };
    expect(await run(false)).toEqual(await run(true));
  });

  it.each(TOOLS)('%s: ［○年で終了する］で対象が存在しなくなれば、未選択に戻る', async (_label, button) => {
    const app = await mountSelecting('a');
    await app.click(button);
    await app.click('end-here');
    if (app.has('end-here-impact-confirm')) await app.click('end-here-impact-confirm');
    await app.flush();
    expect(app.text('end-here-state')).toContain('終了しています');
    expect(target(app)).toContain('手順 1/');
  });
});
