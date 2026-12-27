// B29: 右サイドバーに未確定の入力があるまま記録が変わっても、入力した内容を確認も通知もせずに破棄しない。
// App 全体を描画して、時間軸の右クリック・頂点のツール・元に戻す操作から記録を変える。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';
import type { LoadResponse } from '../shell/ipc/contract';
import { pressHistoryKey, typeInto } from '../test-support/text-typing';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './property/messages';
import { APP_STRINGS } from './shell/strings';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[], laneIndex: 0 }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      harness.stores.push(store);
      return store;
    },
  };
});
// jsdom の時間軸は幅を持たないので、右クリックがどの歴史の錨の印に当たったかだけを決める。
vi.mock('./time/anchor-lane', async (importActual) => {
  const actual = await importActual<typeof import('./time/anchor-lane')>();
  return {
    ...actual,
    laneHitTest: () => ({
      kind: actual.LANE_HIT.Single, count: 1, firstIndex: harness.laneIndex, lastIndex: harness.laneIndex,
    }),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const NEW_NAME = '改名';
const start = (index: number): string => `anchor-interval-start-anchor-b-${String(index)}`;
const end = (index: number): string => `anchor-interval-end-anchor-b-${String(index)}`;

interface Span {
  readonly year: number;
  readonly end?: number;
  readonly name: string;
}

/**
 * b だけが存在する書類を開き、`year` で b を選んで編集できるようにする。`neighbor` を渡すと、その期間に、b と同じ
 * 色で隣り合う面 c も存在する。
 */
async function editing(
  spans: readonly Span[], year: number, neighbor?: { readonly year: number; readonly end?: number },
): Promise<AppBench> {
  const b = leafTile('b', 10, 0, 10, 10);
  const c = leafTile('c', 20, 0, 10, 10, undefined, [b]);
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [history('b', spans.map(({ name, ...span }) => (
      { ...span, features: [withName(b.feature, name)], vertices: b.vertices }))),
    ...(neighbor === undefined ? [] : [history('c', [{ ...neighbor, features: [c.feature], vertices: c.vertices }])])],
  });
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('b')));
  await app.flush();
  return app;
}

const type = (testId: string, value: string): void => {
  act(() => {
    fireEvent.change(screen.getByTestId(testId), { target: { value } });
  });
};
const typeName = (value = NEW_NAME): void => {
  act(() => {
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value } });
  });
};
const valueOf = (testId: string): string => (screen.getByTestId(testId) as HTMLInputElement).value;
const nameValue = (): string => (screen.getByLabelText(PROPERTY_STRINGS.nameLabel) as HTMLInputElement).value;
const nameAt = (app: AppBench, year: number): string | undefined =>
  featureByIdAt(app.store.getState().domain, timePointYear(year), fid('b'))?.attributes.name;
const spansOf = (app: AppBench): readonly string[] =>
  app.store.getState().domain.histories.find((h) => h.featureId === fid('b'))!.series.entries
    .map((e) => `${String(e.start.year)}〜${String(e.end?.year ?? '')}`);

/** 時間軸で `index` 番目の歴史の錨の印を右クリックして、消す確認まで進む。 */
async function askRailDelete(app: AppBench, index: number): Promise<void> {
  harness.laneIndex = index;
  act(() => {
    fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: 1, clientY: 10, button: 2 });
  });
  const item = screen.getAllByRole('menuitem').find((el) => /この錨を(消す|削除)/.test(el.textContent ?? ''));
  act(() => {
    fireEvent.click(item!);
  });
  await app.flush();
  expect(app.has('anchor-delete-impact')).toBe(true);
}

async function railDelete(app: AppBench, index: number): Promise<void> {
  await askRailDelete(app, index);
  await app.click('anchor-delete-impact-confirm');
}

async function press(app: AppBench, key: 'z' | 'y'): Promise<void> {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key(key, { ctrlKey: true, code: key === 'z' ? 'KeyZ' : 'KeyY' });
}

describe('編集対象は同じまま確定値だけが変わったら、入力した項目だけを残す', () => {
  const A_AND_B = [{ year: 100, name: 'A' }, { year: 1000, end: 1800, name: 'B' }] as const;

  it('別の歴史の錨を時間軸から消しても、入力した開始と名前は残り、触っていない終了は新しい確定値になる', async () => {
    const app = await editing(A_AND_B, 500);
    type(`${start(0)}-year`, '50');
    typeName();
    await railDelete(app, 1);
    expect(spansOf(app)).toEqual(['100〜1800']);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect([nameValue(), valueOf(`${start(0)}-year`), valueOf(`${end(0)}-year`)]).toEqual([NEW_NAME, '50', '1800']);

    await press(app, 'z');
    expect([nameValue(), valueOf(`${start(0)}-year`)]).toEqual([NEW_NAME, '50']);
    expect(app.has(`${end(0)}-open`)).toBe(true);
    await press(app, 'y');
    expect([nameValue(), valueOf(`${start(0)}-year`), valueOf(`${end(0)}-year`)]).toEqual([NEW_NAME, '50', '1800']);

    await app.click('save-button');
    expect(nameAt(app, 60)).toBe('A');
    expect(nameAt(app, 1700)).toBe(NEW_NAME);
    expect(nameAt(app, 1800)).toBeUndefined();
  });

  it('残した開始が、戻ってきた歴史の錨をまたぐなら、欄の下と［保存］で断り、入力は残す', async () => {
    const app = await editing(A_AND_B, 500);
    await railDelete(app, 1);
    typeName();
    type(`${start(0)}-year`, '1500');
    expect(app.has(`${start(0)}-error`)).toBe(false);
    await press(app, 'z');
    const before = app.store.getState().domain;
    expect(spansOf(app)).toHaveLength(2);
    expect(app.text(`${start(0)}-error`)).toContain(PROPERTY_TEXT.intervalStartCrossesNewer('1000年'));
    await app.click('save-button');
    expect(app.text('save-message')).toContain(PROPERTY_TEXT.intervalStartCrossesNewer('1000年'));
    expect(app.store.getState().domain).toBe(before);
    expect([nameValue(), valueOf(`${start(0)}-year`)]).toEqual([NEW_NAME, '1500']);
  });

  it('保存を元に戻すと、触っていない名前は元の名前になり、続けて種別を保存しても戻した名前は復活しない', async () => {
    const app = await editing(A_AND_B, 100);
    typeName();
    await app.click('save-button');
    expect(nameAt(app, 100)).toBe(NEW_NAME);
    const kind = (): HTMLInputElement => screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel);
    act(() => {
      fireEvent.change(kind(), { target: { value: '国' } });
    });
    await press(app, 'z');
    expect([nameValue(), kind().value]).toEqual(['A', '国']);
    await app.click('save-button');
    expect(nameAt(app, 100)).toBe('A');
  });

  it('種別の保存を元に戻したら、名前の欄の文字の履歴は捨てる', async () => {
    const app = await editing(A_AND_B, 100);
    act(() => {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel), { target: { value: '国' } });
    });
    await app.click('save-button');
    const name = screen.getByLabelText<HTMLInputElement>(PROPERTY_STRINGS.nameLabel);
    act(() => name.focus());
    typeInto(name, 'Ax');
    typeInto(name, 'A', 'deleteContentBackward');
    type(`${start(0)}-year`, '50');
    await press(app, 'z');
    expect(valueOf(`${start(0)}-year`)).toBe('50');
    act(() => name.focus());
    pressHistoryKey('z', name);
    expect(nameValue()).toBe('A');
  });

  it('色の確定値だけが変わったときは、名前の欄の文字の履歴を残す', async () => {
    const app = await editing([{ year: 1000, end: 1200, name: 'A' }], 1100, { year: 800, end: 1000 });
    const fill = (): string | undefined =>
      featureByIdAt(app.store.getState().domain, timePointYear(1100), fid('b'))?.color.fillColor;
    type(`${start(0)}-year`, '900');
    await app.click('save-button');
    const saved = fill();
    const name = screen.getByLabelText<HTMLInputElement>(PROPERTY_STRINGS.nameLabel);
    act(() => name.focus());
    typeInto(name, 'Ax');
    await press(app, 'z');
    expect(fill()).not.toBe(saved);
    expect(nameValue()).toBe('Ax');
    act(() => name.focus());
    pressHistoryKey('z', name);
    expect(nameValue()).toBe('A');
  });

  it('開始の保存を元に戻したら、開始の欄の履歴だけを捨て、元に戻した年は復活しない。名前の欄の履歴は残る', async () => {
    const app = await editing([{ year: 1000, end: 1200, name: 'A' }], 1100);
    type(`${start(0)}-year`, '900');
    await app.click('save-button');
    const field = screen.getByTestId<HTMLInputElement>(`${start(0)}-year`);
    const name = screen.getByLabelText<HTMLInputElement>(PROPERTY_STRINGS.nameLabel);
    act(() => field.focus());
    typeInto(field, '9001');
    act(() => name.focus());
    typeInto(name, 'Ax');
    await press(app, 'z');
    expect(spansOf(app)).toEqual(['1000〜1200']);
    act(() => field.focus());
    pressHistoryKey('z', field);
    expect(field.value).toBe('9001');
    act(() => name.focus());
    pressHistoryKey('z', name);
    expect(nameValue()).toBe('A');
  });
});

describe('編集している歴史の錨の途中に新しい歴史の錨ができたとき', () => {
  /** 1050 年で b の角を動かし、新しい歴史の錨を作る。 */
  async function dragCorner(app: AppBench): Promise<void> {
    await app.click('tool-edit.vertex');
    await app.drag([20, 10], [24, 14]);
    expect(spansOf(app)).toHaveLength(2);
    expect(app.has('draft-discard-confirm')).toBe(true);
  }
  const NEW_ID = (app: AppBench): string =>
    String(app.store.getState().domain.histories[0]!.series.entries[1]!.anchor.id);
  const lost = (...fields: string[]): string => PROPERTY_STRINGS.draftDiscardIntervalLost(fields);

  it.each([
    ['終了', () => { type(`${end(0)}-year`, '1300'); }, [PROPERTY_STRINGS.intervalEndTitle]],
    ['継続中', (app: AppBench) => app.click(`${end(0)}-clear`), [PROPERTY_STRINGS.intervalEndTitle]],
    ['開始と終了', () => {
      type(`${start(0)}-year`, '900');
      type(`${end(0)}-year`, '1300');
    }, [PROPERTY_STRINGS.intervalStartTitle, PROPERTY_STRINGS.intervalEndTitle]],
  ] as const)('%s: 残らないと確認の文で先に言う。戻ると名前だけが残り、［保存］しても存続期間は変わらない', async (_case, enter, fields) => {
    const app = await editing([{ year: 1000, end: 1200, name: 'A' }], 1050);
    typeName();
    await enter(app);
    await dragCorner(app);
    expect(app.text('draft-discard-confirm')).toContain(lost(...fields));
    await app.click('draft-discard-confirm-cancel');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect([nameValue(), valueOf(`anchor-interval-start-${NEW_ID(app)}-year`), valueOf(`anchor-interval-end-${NEW_ID(app)}-year`)])
      .toEqual([NEW_NAME, '1050', '1200']);
    await app.click('save-button');
    expect(spansOf(app)).toEqual(['1000〜1050', '1050〜1200']);
    expect(nameAt(app, 1100)).toBe(NEW_NAME);
  });

  it('歴史の錨の行を選んでいれば、戻っても入力した歴史の錨のままで、終了も残る', async () => {
    const app = await editing([{ year: 1000, end: 1200, name: 'A' }], 1050);
    await app.click('anchor-row-anchor-b-0');
    await app.moveTo(1050);
    type(`${end(0)}-year`, '1300');
    await dragCorner(app);
    expect(app.text('draft-discard-confirm')).not.toContain('残りません');
    await app.click('draft-discard-confirm-cancel');
    expect(valueOf(`${end(0)}-year`)).toBe('1300');
    await app.click('save-button');
    expect(app.text('save-message')).toContain(PROPERTY_STRINGS.intervalEditFailedPrefix);
    expect(spansOf(app)).toEqual(['1000〜1050', '1050〜1200']);
    expect(valueOf(`${end(0)}-year`)).toBe('1300');
  });

  it('歴史の錨を作った操作を元に戻して、編集していた歴史の錨が消えるときも、残せない欄を先に言う', async () => {
    const app = await editing([{ year: 1000, end: 1200, name: 'A' }], 1050);
    await app.click('tool-edit.vertex');
    await app.drag([20, 10], [24, 14]);
    const id = NEW_ID(app);
    typeName();
    type(`anchor-interval-start-${id}-year`, '1070');
    type(`anchor-interval-end-${id}-year`, '1300');
    await press(app, 'z');
    expect(app.text('draft-discard-confirm')).toContain(
      lost(PROPERTY_STRINGS.intervalStartTitle, PROPERTY_STRINGS.intervalEndTitle),
    );
    await app.click('draft-discard-confirm-cancel');
    expect([nameValue(), valueOf(`${start(0)}-year`), valueOf(`${end(0)}-year`)]).toEqual([NEW_NAME, '1000', '1200']);
  });
});

describe('元に戻す・やり直すで、見ている年の歴史の錨が前からある別の歴史の錨に替わったとき', () => {
  it('削除した歴史の錨が戻ってきても、入力した終了も開始もそちらへは移さず、［保存］してもその歴史の錨は変わらない', async () => {
    const app = await editing([{ year: 100, name: 'A' }, { year: 1000, end: 1800, name: 'B' }], 1200);
    await railDelete(app, 1);
    type(`${start(0)}-year`, '50');
    type(`${end(0)}-year`, '1900');
    typeName();
    await press(app, 'z');
    expect(app.text('draft-discard-confirm')).toContain(
      PROPERTY_STRINGS.draftDiscardIntervalLost([PROPERTY_STRINGS.intervalStartTitle, PROPERTY_STRINGS.intervalEndTitle]));
    await app.click('draft-discard-confirm-cancel');
    expect([nameValue(), valueOf(`${start(1)}-year`), valueOf(`${end(1)}-year`)]).toEqual([NEW_NAME, '1000', '1800']);
    await app.click('save-button');
    expect(spansOf(app).at(-1)).toMatch(/〜1800$/);
    expect(nameAt(app, 1850)).toBeUndefined();
    expect(nameAt(app, 60)).toBeUndefined();
  });

  it('開始の変更をやり直して、別の歴史の錨が見ている年に来ても、入力した終了はそちらへ移さない', async () => {
    const app = await editing([{ year: 1000, name: 'A' }], 1500);
    await app.click('tool-edit.vertex');
    await app.drag([20, 10], [24, 14]);
    await app.click('tool-edit.select');
    const newer = String(app.store.getState().domain.histories[0]!.series.entries[1]!.anchor.id);
    type(`anchor-interval-start-${newer}-year`, '1100');
    await app.click('save-button');
    await press(app, 'z');
    await press(app, 'z');
    await app.moveTo(1150);
    act(() => app.store.getState().setActiveFeature(fid('b')));
    await app.flush();
    await press(app, 'y');
    await app.click(`${end(0)}-specify`);
    type(`${end(0)}-year`, '1400');
    await press(app, 'y');
    expect(spansOf(app)).toEqual(['1000〜', '1100〜']);
    expect(app.text('draft-discard-confirm')).toContain(
      PROPERTY_STRINGS.draftDiscardIntervalLost([PROPERTY_STRINGS.intervalEndTitle]));
    await app.click('draft-discard-confirm-cancel');
    expect(app.has(`anchor-interval-end-${newer}-open`)).toBe(true);
    expect(screen.getByTestId('save-button')).toBeDisabled();
    expect(spansOf(app)).toEqual(['1000〜', '1100〜']);
  });

  it('名前の保存を元に戻してから［元の場所に戻る］を選んだら、元に戻した名前は Ctrl+Z でも復活しない', async () => {
    const app = await editing([{ year: 1000, end: 1200, name: 'A' }], 1050);
    typeName('B');
    await app.click('save-button');
    const name = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>(PROPERTY_STRINGS.nameLabel);
    act(() => name().focus());
    typeInto(name(), 'Bx');
    await press(app, 'z');
    await app.click('draft-discard-confirm-cancel');
    expect(nameValue()).toBe('Bx');
    act(() => name().focus());
    pressHistoryKey('z', name());
    expect(nameValue()).toBe('Bx');
  });
});

describe('歴史の錨を消すと、見ている年に地物が存在しなくなるとき', () => {
  const TWO = [{ year: 1000, name: 'A' }, { year: 1100, name: 'B' }] as const;

  it.each([
    ['右サイドバー', async (app: AppBench) => {
      await app.click('anchor-interval-delete-anchor-b-0');
      await app.click('anchor-delete-impact-confirm');
    }],
    ['時間軸の右クリック', (app: AppBench) => railDelete(app, 0)],
  ] as const)('%s: 名前だけの入力でも、消す前に聞く。戻れば記録も入力も残り、捨てれば消えてもう聞かない', async (_case, remove) => {
    const app = await editing(TWO, 1050);
    const before = app.store.getState().domain;
    typeName();
    await remove(app);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().domain).toBe(before);
    expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeEnabled();
    await app.click('draft-discard-confirm-cancel');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    expect(nameValue()).toBe(NEW_NAME);

    await remove(app);
    await app.click('draft-discard-confirm-confirm');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(spansOf(app)).toEqual(['1100〜']);
    expect(app.text('app-can-undo')).toBe('1');
  });

  it('見ている年に地物が存在し続ける削除では、聞かずに消えて入力も残る', async () => {
    const app = await editing(TWO, 1150);
    typeName();
    await railDelete(app, 0);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(spansOf(app)).toEqual(['1100〜']);
    expect(nameValue()).toBe(NEW_NAME);
  });
});

describe('ファイルを読み込んでいる間の［保存］', () => {
  it.each([
    ['名前と存続期間', true],
    ['名前だけ', false],
  ])('%sの保存を断り、記録も取り消しの手数も変えず、入力を残す。読み込みが終われば保存できる', async (_case, withStart) => {
    const app = await editing([{ year: 1000, end: 1200, name: 'A' }], 1100);
    let finish: (response: LoadResponse) => void = () => {};
    app.api.next = () => new Promise<LoadResponse>((resolve) => { finish = resolve; });
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    const before = app.store.getState().domain;
    typeName();
    if (withStart) type(`${start(0)}-year`, '900');
    await app.click('save-button');
    expect(app.text('save-message')).toContain(APP_STRINGS.editRefusedDuringLoad);
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('app-can-undo')).toBe('0');
    expect([nameValue(), valueOf(`${start(0)}-year`)]).toEqual([NEW_NAME, withStart ? '900' : '1000']);

    act(() => finish({ ok: false, reason: 'cancelled' }));
    await app.flush();
    // まだ未確定なので、年を動かせば聞く。
    await app.moveTo(1150);
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-cancel');
    await app.click('save-button');
    expect(spansOf(app)[0]).toBe(withStart ? '900〜1100' : '1000〜1100');
    expect(nameAt(app, 1150)).toBe(NEW_NAME);
  });
});

describe('保存した後の存続期間の欄', () => {
  it('月日まで入力して保存すると、欄は保存した月日を映し、続けて保存できるものは無い', async () => {
    const app = await editing([{ year: 1000, end: 1500, name: 'A' }], 1100);
    await app.click(`${start(0)}-month-toggle`);
    type(`${start(0)}-month`, '3');
    await app.click(`${start(0)}-day-toggle`);
    type(`${start(0)}-day`, '015');
    await app.click('save-button');
    expect(['year', 'month', 'day'].map((part) => valueOf(`${start(0)}-${part}`))).toEqual(['1000', '3', '15']);
    expect(screen.getByTestId('save-button')).toBeDisabled();
  });

  it('［継続中にする］を保存した後に名前だけを保存しても、終わりは付き直さない', async () => {
    const app = await editing([{ year: 1000, end: 1500, name: 'A' }], 1000);
    await app.click(`${end(0)}-clear`);
    await app.click('save-button');
    expect(screen.getByTestId('save-button')).toBeDisabled();
    typeName();
    await app.click('save-button');
    expect(spansOf(app)).toEqual(['1000〜']);
    expect(nameAt(app, 3000)).toBe(NEW_NAME);
  });

  // B634: 延ばした期間で隣と同じ色になるので色が変わり、元の終わりの年に歴史の錨ができる。
  it.each([
    ['1400 年へ延ばす', '1400', ['1000〜1200', '1200〜1400']],
    ['継続中にする', null, ['1000〜', '1200〜']],
  ] as const)('隣と同じ色になる期間まで%sと、色が分かれ、続けて名前だけを保存しても期間は変わらない。元に戻すの 1 回で期間も色も戻る',
    async (_name, year, expected) => {
      const app = await editing([{ year: 1000, end: 1200, name: 'A' }], 1000, { year: 1200 });
      const before = app.store.getState().domain;
      const fillAt = (id: string, at: number): string | undefined =>
        featureByIdAt(app.store.getState().domain, timePointYear(at), fid(id))?.color.fillColor;
      if (year === null) await app.click(`${end(0)}-clear`);
      else type(`${end(0)}-year`, year);
      await app.click('save-button');
      expect(fillAt('b', 1300)).toBeDefined();
      expect(fillAt('b', 1300)).not.toBe(fillAt('c', 1300));
      expect(spansOf(app)).toEqual(expected);
      expect(screen.getByTestId('save-button')).toBeDisabled();
      if (year !== null) expect(valueOf(`${end(0)}-year`)).toBe('1200');
      typeName();
      await app.click('save-button');
      expect(spansOf(app)).toEqual(expected);
      expect(nameAt(app, 1000)).toBe(NEW_NAME);
      await press(app, 'z');
      await press(app, 'z');
      expect(app.store.getState().domain).toBe(before);
      expect(spansOf(app)).toEqual(['1000〜1200']);
    });
});
