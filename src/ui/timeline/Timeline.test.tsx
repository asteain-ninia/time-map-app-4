// U21: 時刻レール（設計書 §C.7）の組み立てを固定する。
//
// 帯は 4 段（読み取り／錨レーン／目盛り／操作列）。ここで守るのは
//   ① 年の欄が現在時刻に追従すること（他の経路で時刻が動いても置き去りにならない）
//   ② **打ちかけがあるあいだは追従しない**（中身 6。現在時刻を `key` にして入力欄を
//      作り直すと、打っている途中の数字が消える）
//   ③ 範囲外の年は **丸めずに断る**（中身 7）
//   ④ 錨レーンは選択が無くても高さを保ち、淡い 1 行を出す（§B.4 / §H.4）
// の 4 つである。
//
// jsdom はレイアウトを持たないので **寸法はここで測らない**（教訓 5.49）。112px の
// 内訳は CSS の契約テスト（`shell/shell-layout.test.ts`）が、実寸は E2E が見る。


import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';
import { BLOCKED, pressHistoryKey, typeInto } from '../../test-support/text-typing';
import { COMMAND_ID, CommandRegistry } from '../shell/commands';
import { buildDefaultKeymap } from '../shell/default-keymap';
import { moveTrailerKey, StatusMessageStore } from '../shell/status-message';
import { useShortcuts } from '../shell/useShortcuts';
import { EDIT_MODE } from '../state/session';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { viewFromTimePoints } from '../time/timebar';

import { RailTicks } from './RailTicks';
import { Timeline } from './Timeline';
import { RAIL_STRINGS } from './rail-strings';
import { YMD_ERROR_TEXT } from './strings';
import { formatYear } from './time-display';
import { ymdErrorMessage } from './ymd-draft';

// **窓幅で畳む段は 1280px（既定の起動サイズ）に固定して測る**。jsdom の既定は 1024px で、
// そこでは「ステップ単位」が「≫」の中へ畳まれる（＝ `hidden` なので role では引けない）。
// 段そのものの正しさは `time/rail-fold.test.ts` が窓幅の関数として固定しているので、
// ここは「既定の窓で何が出ているか」だけを見る。
beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
});

function store() {
  return createSessionStore<null>({
    initialDomain: null,
    initial: { currentTime: timePointYear(1000) },
  });
}

function yearInput(): HTMLInputElement {
  return screen.getByLabelText(RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle)) as HTMLInputElement;
}

function jump(year: string): void {
  fireEvent.change(yearInput(), { target: { value: year } });
  fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.jumpLabel }));
}

describe('年の欄は現在時刻に追従する（打ちかけが無いあいだ）', () => {
  it('初期値は現在の年', () => {
    render(<Timeline store={store()} />);
    expect(yearInput().value).toBe('1000');
  });

  it('他の経路（つまみ・再生・錨の選択）で時刻が動くと追従する', () => {
    const s = store();
    render(<Timeline store={s} />);
    act(() => {
      s.getState().setCurrentTime(timePointYear(2500), TIME_CHANGE_SOURCE.NumericJump);
    });
    expect(yearInput().value).toBe('2500');
    act(() => {
      s.getState().setCurrentTime(timePointYear(7777), TIME_CHANGE_SOURCE.Playback);
    });
    expect(yearInput().value).toBe('7777');
  });
});

describe('年の欄の Ctrl+Z（B507）', () => {
  it('打っている間は打った文字を戻し、年を確定した後は地図の操作を戻す', () => {
    const mapUndo = vi.fn();
    const registry = new CommandRegistry();
    registry.register(COMMAND_ID.EditUndo, { run: mapUndo });
    const keymap = buildDefaultKeymap();
    const s = store();
    function Host(): JSX.Element {
      useShortcuts({ keymap, registry, mode: EDIT_MODE.Edit });
      return <Timeline store={s} />;
    }
    render(<Host />);
    yearInput().focus();
    typeInto(yearInput(), '2000');
    pressHistoryKey('z', yearInput());
    expect(yearInput()).toHaveValue('1000');
    expect(mapUndo).not.toHaveBeenCalled();

    typeInto(yearInput(), '2000');
    fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.jumpLabel }));
    yearInput().focus();
    expect(pressHistoryKey('z', yearInput())).toEqual(BLOCKED);
    expect(yearInput()).toHaveValue('2000');
    expect(mapUndo).toHaveBeenCalledTimes(1);
  });
});

describe('中身 6 — 打ちかけの年入力が他経路の時刻変更で消えない', () => {
  it('打ちかけがあるあいだは追従しない', () => {
    const s = store();
    render(<Timeline store={s} />);
    fireEvent.change(yearInput(), { target: { value: '15' } });
    act(() => {
      s.getState().setCurrentTime(timePointYear(2500), TIME_CHANGE_SOURCE.Playback);
    });
    expect(yearInput().value).toBe('15');
  });

  it('入力途中かどうかを欄自身が示す（全体のキー入力の判定が読む）', () => {
    render(<Timeline store={store()} />);
    expect(yearInput().getAttribute('data-pristine')).toBe('true');
    fireEvent.change(yearInput(), { target: { value: '15' } });
    expect(yearInput().getAttribute('data-pristine')).toBe('false');
  });

  it('確定したら打ちかけは無くなり、また追従する', () => {
    const s = store();
    render(<Timeline store={s} />);
    jump('2000');
    expect(s.getState().currentTime.year).toBe(2000);
    act(() => {
      s.getState().setCurrentTime(timePointYear(3000), TIME_CHANGE_SOURCE.Playback);
    });
    expect(yearInput().value).toBe('3000');
  });

  it('Enter でも確定する（§I.2）', () => {
    const s = store();
    render(<Timeline store={s} />);
    fireEvent.change(yearInput(), { target: { value: '4321' } });
    fireEvent.keyDown(yearInput(), { key: 'Enter' });
    expect(s.getState().currentTime.year).toBe(4321);
  });
});

describe('中身 7 — 範囲外の年は丸めずに断る', () => {
  // 既定の時間軸は 0 年〜10000 年（FR-66）。

  it('範囲の外の年は飛ばず、理由が読み上げに出る', () => {
    const s = store();
    render(<Timeline store={s} />);
    jump('20000');
    expect(s.getState().currentTime.year).toBe(1000);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(RAIL_STRINGS.outOfRange('20000年', '0年', '10000年'));
    expect(alert.textContent).toContain('20000年');
    // **帯は伸びない**ので、断りは見える形では状態行が出す（ここは読み上げだけ）。
    expect(yearInput().getAttribute('aria-invalid')).toBe('true');
  });

  it('紀元前側の範囲外も同じ', () => {
    const s = store();
    render(<Timeline store={s} />);
    jump('-1');
    expect(s.getState().currentTime.year).toBe(1000);
    expect(screen.getByRole('alert').textContent).toContain(
      RAIL_STRINGS.outOfRange('紀元前1年', '0年', '10000年'),
    );
  });

  it('断りは状態行の「直前の結果」枠にも出る', () => {
    const s = store();
    const messages: string[] = [];
    const messageStore = {
      failure: (text: string) => messages.push(text),
    } as unknown as StatusMessageStore;
    render(<Timeline store={s} statusMessages={messageStore} />);
    jump('20000');
    expect(messages.length).toBe(1);
    expect(messages[0]).toBe(RAIL_STRINGS.outOfRange('20000年', '0年', '10000年'));
  });
});

describe('年の欄の断りと粒度（2026-09-07 の手直し）', () => {
  function withStatus() {
    const s = store();
    const messages: { kind: string; text: string }[] = [];
    const messageStore = {
      failure: (text: string) => messages.push({ kind: 'failure', text }),
      notice: (text: string) => messages.push({ kind: 'notice', text }),
      // 移動の知らせに続ける文。この検査では控えは無い。
      takeMoveTrailers: () => '',
    } as unknown as StatusMessageStore;
    render(<Timeline store={s} statusMessages={messageStore} />);
    return { s, messages };
  }

  it('空欄で確定すると、状態行に断りが出る（旧版は画面のどこにも何も起きなかった）', () => {
    const { s, messages } = withStatus();
    jump('');
    expect(s.getState().currentTime.year).toBe(1000);
    expect(messages.at(-1)?.text).toBe(RAIL_STRINGS.emptyYear);
  });

  it('数字でない文字を打って確定しても、断りが状態行に出る', () => {
    const { s, messages } = withStatus();
    jump('あああ');
    expect(s.getState().currentTime.year).toBe(1000);
    expect(messages.at(-1)?.kind).toBe('failure');
    expect(messages.at(-1)?.text.length).toBeGreaterThan(0);
  });

  it('断ったあとに移動できたら、状態行は成功の文へ置き換わる（断りが残らない）', () => {
    const { messages } = withStatus();
    jump('20000');
    expect(messages.at(-1)?.kind).toBe('failure');
    jump('2000');
    expect(messages.at(-1)?.kind).toBe('notice');
    expect(messages.at(-1)?.text).toBe(RAIL_STRINGS.movedTo('2000年'));
  });

  it('全角の数字も読む（`type=number` の欄は空になっていた）', () => {
    const s = store();
    render(<Timeline store={s} />);
    jump('１２３４');
    expect(s.getState().currentTime.year).toBe(1234);
  });

  it('IME で変換中の Enter は確定ではない（読みを打ち終える前に飛ばない）', () => {
    const s = store();
    render(<Timeline store={s} />);
    fireEvent.change(yearInput(), { target: { value: '2000' } });
    fireEvent.compositionStart(yearInput());
    fireEvent.keyDown(yearInput(), { key: 'Enter' });
    expect(s.getState().currentTime.year).toBe(1000);
    fireEvent.compositionEnd(yearInput());
    fireEvent.keyDown(yearInput(), { key: 'Enter' });
    expect(s.getState().currentTime.year).toBe(2000);
  });

  it('年だけ打ち直したら年の粒度に戻る（前の月日を引きずらない＝決定 (5)）', () => {
    const s = store();
    act(() => {
      s.getState().setCurrentTime(
        { granularity: 'yearMonthDay', year: 1500, month: 6, day: 15 },
        TIME_CHANGE_SOURCE.NumericJump,
      );
    });
    render(<Timeline store={s} />);
    jump('1600');
    expect(s.getState().currentTime).toEqual(timePointYear(1600));
  });

  /** 「月日 ▾」を開いて月を指定し、`month` を入れる。 */
  function enterMonth(month: string): void {
    fireEvent.click(screen.getByTestId('rail-ymd-button'));
    fireEvent.click(
      screen.getByLabelText(RAIL_STRINGS.jumpFieldMonthUnsetLabel(RAIL_STRINGS.jumpFieldTitle)),
    );
    fireEvent.change(
      screen.getByLabelText(RAIL_STRINGS.jumpFieldMonthLabel(RAIL_STRINGS.jumpFieldTitle)),
      { target: { value: month } },
    );
  }

  /** 欄が誤りを示しているか。 */
  const invalid = (input: HTMLElement): boolean => input.getAttribute('aria-invalid') === 'true';
  const field = (label: (title: string) => string): HTMLElement =>
    screen.getByLabelText(label(RAIL_STRINGS.jumpFieldTitle));

  it('年の誤りは、確定する前の入力中に示し、直すと消える（FR-67）', () => {
    const { messages } = withStatus();
    for (const [typed, message] of [
      ['12a', YMD_ERROR_TEXT.notInteger],
      ['99999999999', ymdErrorMessage('year-out-of-range')],
    ] as const) {
      fireEvent.change(yearInput(), { target: { value: typed } });
      expect(invalid(yearInput())).toBe(true);
      expect(yearInput().title).toBe(message);
      expect(screen.getByRole('alert').textContent).toBe(message);
      fireEvent.change(yearInput(), { target: { value: '12' } });
      expect(invalid(yearInput())).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
    }
    // 状態行の直前の結果は、入力の途中では置き換えない。
    expect(messages).toEqual([]);
  });

  it.each(['', '-', '2'])('入力の途中の「%s」は、年の誤りにしない', (typed) => {
    withStatus();
    fireEvent.change(yearInput(), { target: { value: typed } });
    expect(invalid(yearInput())).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('日本語変換の間は判定せず、変換が終わったら判定する', () => {
    withStatus();
    fireEvent.compositionStart(yearInput());
    fireEvent.change(yearInput(), { target: { value: 'あ' } });
    expect(invalid(yearInput())).toBe(false);
    fireEvent.compositionEnd(yearInput());
    expect(invalid(yearInput())).toBe(true);
  });

  it('月と日の誤りは、その欄と「月日」の中の文で示す（FR-67）', () => {
    withStatus();
    enterMonth('');
    expect(screen.queryByTestId('rail-ymd-error')).toBeNull();
    fireEvent.change(field(RAIL_STRINGS.jumpFieldMonthLabel), { target: { value: '13' } });
    expect(screen.getByTestId('rail-ymd-error')).toHaveTextContent(YMD_ERROR_TEXT.monthOutOfRange);
    expect(invalid(field(RAIL_STRINGS.jumpFieldMonthLabel))).toBe(true);
    expect(invalid(yearInput())).toBe(false);
    // 日を指定に切り替えただけ（日はまだ空）でも、月の誤りは残る。
    fireEvent.click(field(RAIL_STRINGS.jumpFieldDayUnsetLabel));
    expect(invalid(field(RAIL_STRINGS.jumpFieldMonthLabel))).toBe(true);

    fireEvent.change(field(RAIL_STRINGS.jumpFieldMonthLabel), { target: { value: '2' } });
    fireEvent.change(field(RAIL_STRINGS.jumpFieldDayLabel), { target: { value: '30' } });
    expect(screen.getByTestId('rail-ymd-error')).toHaveTextContent(YMD_ERROR_TEXT.dayOutOfRange);
    expect(invalid(field(RAIL_STRINGS.jumpFieldDayLabel))).toBe(true);
    expect(invalid(field(RAIL_STRINGS.jumpFieldMonthLabel))).toBe(false);
    // 月を 3 月にすると、30 日は正しい日になる。
    fireEvent.change(field(RAIL_STRINGS.jumpFieldMonthLabel), { target: { value: '3' } });
    expect(screen.queryByTestId('rail-ymd-error')).toBeNull();
  });

  it('月を先に入れてから年を打っても、見えている月で飛ぶ（2026-11-03 の所有者の裁定）', () => {
    const s = store();
    render(<Timeline store={s} />);
    enterMonth('6');
    jump('1400');
    expect(s.getState().currentTime).toEqual({ granularity: 'yearMonth', year: 1400, month: 6 });
  });

  it('月を入れたあと、範囲外の年で断られても、打ち直した年で同じ月を使う', () => {
    const s = store();
    render(<Timeline store={s} />);
    enterMonth('6');
    jump('20000');
    expect(s.getState().currentTime).toEqual(timePointYear(1000));
    jump('1400');
    expect(s.getState().currentTime).toEqual({ granularity: 'yearMonth', year: 1400, month: 6 });
  });

  it('月を入れて飛んだあと、年だけ打ち直したら年の粒度に戻る（決定 (5) はそのまま）', () => {
    const s = store();
    render(<Timeline store={s} />);
    enterMonth('6');
    jump('1400');
    jump('1600');
    expect(s.getState().currentTime).toEqual(timePointYear(1600));
  });

  it('すでに端に居るときは「移動しました」と言わない（2026-09-07 の最終手直し）', () => {
    const s = store();
    const messages: string[] = [];
    const messageStore = {
      failure: (text: string) => messages.push(text),
      notice: (text: string) => messages.push(text),
    } as unknown as StatusMessageStore;
    act(() => {
      s.getState().setCurrentTime(timePointYear(0), TIME_CHANGE_SOURCE.NumericJump);
    });
    render(<Timeline store={s} statusMessages={messageStore} />);
    const back = screen.getByRole('button', { name: RAIL_STRINGS.stepBackLabel(10, RAIL_STRINGS.unitYear) });
    fireEvent.pointerDown(back);
    fireEvent.pointerUp(back);
    expect(s.getState().currentTime.year).toBe(0);
    // 1 年も動いていないので「移動しました」ではない。
    expect(messages.at(-1)).toBe(RAIL_STRINGS.alreadyAtEdge('0年'));
  });

  it('送りが端を越えたら端で止まり、そう言う。同時に捨てた下書きの文も続ける（決定 (4) / 指摘 4）', () => {
    const s = store();
    const messageStore = new StatusMessageStore();
    act(() => {
      s.getState().setCurrentTime(timePointYear(9995), TIME_CHANGE_SOURCE.NumericJump);
    });
    render(<Timeline store={s} statusMessages={messageStore} />);
    // 1280px の窓では 100 年送りは「≫」の中なので、行に出ている 10 年送りで見る。
    const forward = screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(10, RAIL_STRINGS.unitYear) });
    fireEvent.pointerDown(forward);
    fireEvent.pointerUp(forward);
    expect(s.getState().currentTime.year).toBe(10000);
    expect(messageStore.get()?.text).toBe(RAIL_STRINGS.stepClampedTo('10000年'));

    // 確認で止められた送りは、端へ動いたと出さない。
    act(() => {
      s.getState().setCurrentTime(timePointYear(9995), TIME_CHANGE_SOURCE.NumericJump);
    });
    messageStore.clear();
    const remove = s.getState().addTimeChangeGate(() => true);
    fireEvent.pointerDown(forward);
    fireEvent.pointerUp(forward);
    expect(s.getState().currentTime.year).toBe(9995);
    expect(messageStore.get()).toBeNull();
    remove();

    // 確認を通って動いたら、控えた文を同じ 1 文の後ろへ続ける。
    messageStore.stageMoveTrailer(moveTrailerKey(timePointYear(10000)), 'trailer');
    fireEvent.pointerDown(forward);
    fireEvent.pointerUp(forward);
    expect(s.getState().currentTime.year).toBe(10000);
    expect(messageStore.get()?.text).toBe(`${RAIL_STRINGS.stepClampedTo('10000年')}trailer。`);
  });

  it('確認で止められた端の送りの印は残らない。あとで別の経路で端へ着いても断らず、控えも消費しない', () => {
    const s = store();
    const messageStore = new StatusMessageStore();
    act(() => {
      s.getState().setCurrentTime(timePointYear(9995), TIME_CHANGE_SOURCE.NumericJump);
    });
    render(<Timeline store={s} statusMessages={messageStore} />);
    messageStore.clear();
    const remove = s.getState().addTimeChangeGate(() => true);
    const forward = screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(10, '年') });
    fireEvent.pointerDown(forward);
    fireEvent.pointerUp(forward);
    remove();
    expect(s.getState().currentTime.year).toBe(9995);

    const key = moveTrailerKey(timePointYear(10000));
    messageStore.stageMoveTrailer(key, 'trailer');
    act(() => {
      s.getState().setCurrentTime(timePointYear(10000), TIME_CHANGE_SOURCE.Playback);
    });
    expect(s.getState().currentTime.year).toBe(10000);
    expect(messageStore.get()).toBeNull();
    expect(messageStore.takeMoveTrailers(key)).toContain('trailer');
  });

  it('確認で止められた普通の送りの印も残らない。あとで別の経路でその年へ着いても「移動しました」と言わない', () => {
    const s = store();
    const messageStore = new StatusMessageStore();
    act(() => {
      s.getState().setCurrentTime(timePointYear(5000), TIME_CHANGE_SOURCE.NumericJump);
    });
    render(<Timeline store={s} statusMessages={messageStore} />);
    messageStore.clear();
    const remove = s.getState().addTimeChangeGate(() => true);
    const forward = screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(10, '年') });
    fireEvent.pointerDown(forward);
    fireEvent.pointerUp(forward);
    remove();
    expect(s.getState().currentTime.year).toBe(5000);

    const key = moveTrailerKey(timePointYear(5010));
    messageStore.stageMoveTrailer(key, 'trailer');
    act(() => {
      s.getState().setCurrentTime(timePointYear(5010), TIME_CHANGE_SOURCE.Playback);
    });
    expect(messageStore.get()).toBeNull();
    expect(messageStore.takeMoveTrailers(key)).toContain('trailer');
  });

  it('板で預かった端の送りは、［破棄する］にあたる続きで動いたときに端の文を言う。［続ける］なら残らない', () => {
    const s = store();
    const messageStore = new StatusMessageStore();
    act(() => {
      s.getState().setCurrentTime(timePointYear(9995), TIME_CHANGE_SOURCE.NumericJump);
    });
    render(<Timeline store={s} statusMessages={messageStore} />);
    messageStore.clear();
    let held: { readonly go: () => void } | null = null;
    let passing = false;
    const remove = s.getState().addTimeChangeGate((time, source, andThen) => {
      if (passing) return false;
      held = {
        go: () => {
          passing = true;
          s.getState().setCurrentTime(time, source, andThen);
          passing = false;
        },
      };
      return true;
    });
    const forward = screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(10, '年') });
    fireEvent.pointerDown(forward);
    fireEvent.pointerUp(forward);
    expect(messageStore.get()).toBeNull();
    act(() => {
      (held as { readonly go: () => void } | null)?.go();
    });
    remove();
    expect(s.getState().currentTime.year).toBe(10000);
    expect(messageStore.get()?.text).toBe(RAIL_STRINGS.stepClampedTo('10000年'));
  });
});

describe('B123 — 表示範囲の両端の年を読み取りの段に出す', () => {
  it('左端の年と対になって、右端の年が出る（全体表示なら時間軸の両端）', () => {
    const s = store();
    render(<Timeline store={s} />);
    const min = screen.getByTestId('rail-view-min');
    const max = screen.getByTestId('rail-view-max');
    expect(min.textContent).toBe(formatYear(s.getState().timelineMin.year));
    expect(max.textContent).toBe(formatYear(s.getState().timelineMax.year));
    // 左端と同じ段（読み取り）にあり、左端より後ろに並ぶ。
    expect(max.parentElement).toBe(min.parentElement);
    expect(min.compareDocumentPosition(max) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('錨レーンの空状態（§B.4 / §H.4）', () => {
  it('選んでいないときも高さを保ち、淡い 1 行を出す', () => {
    render(<Timeline store={store()} />);
    expect(screen.getByTestId('rail-lane')).toBeInTheDocument();
    expect(screen.getByTestId('anchor-lane-empty').textContent).toBe(
      RAIL_STRINGS.laneEmptyNoSelection,
    );
  });
});

describe('U-8 / HB-13 — ±1 の送りと再生の文字と読み上げ名は据え置く', () => {
  it('可視テキスト「前へ」「次へ」「再生」と読み上げ名が残っている', () => {
    render(<Timeline store={store()} />);
    // 文言の固定: U-8 / HB-13 の読み上げ名自体を据え置く裁定。
    const forward = screen.getByRole('button', { name: '1年後へ進む' });
    expect(forward.textContent).toContain('次へ');
    // 文言の固定: U-8 / HB-13 の読み上げ名自体を据え置く裁定。
    expect(screen.getByRole('button', { name: '1年前へ戻る' }).textContent).toContain('前へ');
    // 文言の固定: U-8 / HB-13 の読み上げ名自体を据え置く裁定。
    expect(screen.getByRole('button', { name: '再生' }).textContent).toContain('再生');
    // 「ステップ単位」の select も残す。
    // 文言の固定: U-8 / HB-13 の読み上げ名自体を据え置く裁定。
    expect(screen.getByRole('combobox', { name: 'ステップ単位' })).toBeInTheDocument();
  });

  it('10・100 の送りの読み上げ名は、ステップ単位に追従する', () => {
    // 単位を「月」にしたのに読み上げ名が「10年次へ進む」のままだと、**画面が嘘をつく**。
    const s = store();
    render(<Timeline store={s} />);
    expect(screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(10, RAIL_STRINGS.unitYear) })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: RAIL_STRINGS.unitAriaLabel }), {
      target: { value: 'month' },
    });
    expect(screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(10, RAIL_STRINGS.unitMonth) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: RAIL_STRINGS.stepBackLabel(1, RAIL_STRINGS.unitMonth) })).toBeInTheDocument();
  });

  it('「単位: 年」は消さない（U-27）。目盛りの器の中にある', () => {
    render(<Timeline store={store()} />);
    const ticks = screen.getByTestId('timeline-ticks');
    expect(ticks.querySelector('[data-testid="timeline-ticks-unit"]')?.textContent).toContain(
      '年',
    );
  });

  it('B913: 日まで拡大して目盛りが日付になったら、単位も「日」と言う', () => {
    const calendar = getCalendar('gregorian');
    render(
      <RailTicks
        view={viewFromTimePoints(timePointYearMonthDay(1200, 12, 30), timePointYearMonthDay(1200, 12, 31), 1000, calendar)}
        calendar={calendar}
        fraction={0}
        currentTimeLabel="1200年12月30日"
        playheadOutside={false}
        onDragStart={() => {}}
        onFraction={() => {}}
        onArrowStep={() => {}}
      />,
    );
    expect(screen.getAllByTestId('timeline-tick-label').map((e) => e.textContent)).toEqual(['1200年12月30日', '1200年12月31日']);
    expect(screen.getByTestId('timeline-ticks-unit').textContent).toBe('単位: 日');
  });
});

describe('B404 — 時間軸スライダーの打鍵', () => {
  function slider(): HTMLInputElement {
    return screen.getByLabelText(RAIL_STRINGS.sliderLabel) as HTMLInputElement;
  }

  it('大域の打鍵を通す名乗りを持つ（押した直後も Ctrl+Z・年送りが効く）', () => {
    render(<Timeline store={store()} />);
    expect(slider().getAttribute('data-global-shortcuts')).toBe('true');
  });

  it('素の矢印は単位 1 つ送るが、Alt+矢印は送らない（大域の割り当てへ渡す）', () => {
    render(<Timeline store={store()} />);
    fireEvent.keyDown(slider(), { key: 'ArrowRight' });
    expect(yearInput().value).toBe('1001');
    // Alt+←（時間を戻す）は大域のショートカット。ここでも処理すると、年が変わったうえで大域の
    // 処理も動き、二重に実行される。
    fireEvent.keyDown(slider(), { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(slider(), { key: 'ArrowUp', altKey: true });
    fireEvent.keyDown(slider(), { key: 'ArrowDown', altKey: true });
    expect(yearInput().value).toBe('1001');
  });
});

describe('B1124（第245 D1）: まとめて送るときは着いた月でだけ日をそろえる', () => {
  it.each([
    [2001, 5, 31, 1, 2002, 3, 31],
    [2002, 3, 31, -1, 2001, 5, 31],
    [2001, 4, 30, 1, 2002, 2, 28],
    [2001, 1, 31, -1, 2000, 3, 31],
  ] as const)('10か月送り %i年%i月%i日 × %i', (year, month, day, direction, endYear, endMonth, endDay) => {
    const s = store();
    act(() => s.getState().setCurrentTime(timePointYearMonthDay(year, month, day), TIME_CHANGE_SOURCE.NumericJump));
    render(<Timeline store={s} />);
    fireEvent.change(screen.getByRole('combobox', { name: RAIL_STRINGS.unitAriaLabel }), { target: { value: 'month' } });
    const label = direction === 1 ? RAIL_STRINGS.stepForwardLabel : RAIL_STRINGS.stepBackLabel;
    const button = screen.getByRole('button', { name: label(10, RAIL_STRINGS.unitMonth) });
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    expect(s.getState().currentTime).toEqual(timePointYearMonthDay(endYear, endMonth, endDay));
  });

  it.each([
    ['month', RAIL_STRINGS.unitMonth, 1, 2009, 9, 30],
    ['month', RAIL_STRINGS.unitMonth, -1, 1993, 1, 31],
    ['day', RAIL_STRINGS.unitDay, 1, 2001, 9, 8],
  ] as const)('100単位ボタンでも送り先だけを計算する（%s, %s, %i）', (unit, label, direction, y, m, d) => {
    Object.defineProperty(window, 'innerWidth', { value: 1600, configurable: true });
    const s = store();
    act(() => s.getState().setCurrentTime(timePointYearMonthDay(2001, 5, 31), TIME_CHANGE_SOURCE.NumericJump));
    render(<Timeline store={s} />);
    fireEvent.change(screen.getByRole('combobox', { name: RAIL_STRINGS.unitAriaLabel }), { target: { value: unit } });
    const buttonLabel = direction === 1 ? RAIL_STRINGS.stepForwardLabel : RAIL_STRINGS.stepBackLabel;
    const button = screen.getByRole('button', { name: buttonLabel(100, label) });
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    expect(s.getState().currentTime).toEqual(timePointYearMonthDay(y, m, d));
  });

  it.each([
    [1904, 1, 2004, 29],
    [2004, -1, 1904, 29],
    [2000, -1, 1900, 28],
    [2000, 1, 2100, 28],
  ] as const)('100年送り %i年2月29日 × %i', (year, direction, endYear, endDay) => {
    const s = store();
    const registry = new CommandRegistry();
    act(() => s.getState().setCurrentTime(timePointYearMonthDay(year, 2, 29), TIME_CHANGE_SOURCE.NumericJump));
    render(<Timeline store={s} registry={registry} />);
    act(() => registry.dispatch(direction === 1 ? COMMAND_ID.TimeStepForward100 : COMMAND_ID.TimeStepBack100));
    expect(s.getState().currentTime).toEqual(timePointYearMonthDay(endYear, 2, endDay));
  });
});

describe('B1125（第245 D3）: 年だけ書き直したときの月日の見え方', () => {
  function openFromDay(year: number, month: number, day: number, nextYear: string) {
    const s = store();
    act(() => s.getState().setCurrentTime(timePointYearMonthDay(year, month, day), TIME_CHANGE_SOURCE.NumericJump));
    render(<Timeline store={s} />);
    fireEvent.change(yearInput(), { target: { value: nextYear } });
    fireEvent.click(screen.getByTestId('rail-ymd-button'));
    const monthInput = screen.getByLabelText(RAIL_STRINGS.jumpFieldMonthLabel(RAIL_STRINGS.jumpFieldTitle));
    const dayInput = screen.getByLabelText(RAIL_STRINGS.jumpFieldDayLabel(RAIL_STRINGS.jumpFieldTitle));
    const monthToggle = screen.getByLabelText(RAIL_STRINGS.jumpFieldMonthUnsetLabel(RAIL_STRINGS.jumpFieldTitle));
    const dayToggle = screen.getByLabelText(RAIL_STRINGS.jumpFieldDayUnsetLabel(RAIL_STRINGS.jumpFieldTitle));
    return { s, monthInput, dayInput, monthToggle, dayToggle };
  }

  it.each([[1200, 6, 15, '1400'], [2000, 2, 29, '2001']] as const)(
    '%i年%i月%i日から年だけ変えたとき、数字は残して月日を未指定として表示する',
    (year, month, day, nextYear) => {
      const { s, monthInput, dayInput, monthToggle, dayToggle } = openFromDay(year, month, day, nextYear);
      expect(monthInput).toHaveValue(String(month));
      expect(dayInput).toHaveValue(String(day));
      expect(monthToggle).toHaveTextContent(RAIL_STRINGS.ymdUnspecified);
      expect(dayToggle).toHaveTextContent(RAIL_STRINGS.ymdUnspecified);
      expect(monthInput).toBeDisabled();
      expect(dayInput).toBeDisabled();
      expect(dayToggle).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.jumpLabel }));
      expect(s.getState().currentTime).toEqual(timePointYear(Number(nextYear)));
    },
  );

  it('残った数字を月だけ指定し直したら、日まで勝手に指定しない', () => {
    const { s, monthInput, dayInput, monthToggle, dayToggle } = openFromDay(1200, 6, 15, '1400');
    fireEvent.click(monthToggle);
    expect(monthInput).toBeEnabled();
    expect(monthInput).toHaveValue('6');
    expect(dayInput).toBeDisabled();
    expect(dayToggle).toHaveTextContent(RAIL_STRINGS.ymdUnspecified);
    expect(dayInput).toHaveValue('15');
    fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.jumpLabel }));
    expect(s.getState().currentTime).toEqual({ granularity: 'yearMonth', year: 1400, month: 6 });
  });

  it('明示して月を指定し直した後なら、次に年を打ち直しても月の指定を保つ', () => {
    const { s, monthToggle, dayToggle } = openFromDay(1200, 6, 15, '1400');
    fireEvent.click(monthToggle);
    fireEvent.change(yearInput(), { target: { value: '1500' } });
    expect(monthToggle).toHaveTextContent(RAIL_STRINGS.ymdSpecified);
    expect(dayToggle).toHaveTextContent(RAIL_STRINGS.ymdUnspecified);
    fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.jumpLabel }));
    expect(s.getState().currentTime).toEqual({ granularity: 'yearMonth', year: 1500, month: 6 });
  });

  it('月・日を明示して指定し直した場合は、前の数字で移動できる', () => {
    const { s, monthToggle, dayToggle } = openFromDay(1200, 6, 15, '1400');
    fireEvent.click(monthToggle);
    fireEvent.click(dayToggle);
    fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.jumpLabel }));
    expect(s.getState().currentTime).toEqual(timePointYearMonthDay(1400, 6, 15));
  });
});

it('B1297: レールの「月日」で全角の月と日を共通の読み方へ渡す',()=>{
  const s=store();
  act(()=>s.getState().setCurrentTime(timePointYearMonthDay(1200,1,1),TIME_CHANGE_SOURCE.NumericJump));
  render(<Timeline store={s}/>);
  fireEvent.click(screen.getByTestId('rail-ymd-button'));
  const month=screen.getByLabelText(RAIL_STRINGS.jumpFieldMonthLabel(RAIL_STRINGS.jumpFieldTitle)) as HTMLInputElement;
  const day=screen.getByLabelText(RAIL_STRINGS.jumpFieldDayLabel(RAIL_STRINGS.jumpFieldTitle)) as HTMLInputElement;
  fireEvent.change(month,{target:{value:'２'}});
  fireEvent.change(day,{target:{value:'２９'}});
  expect(month.value).toBe('２');
  expect(day.value).toBe('２９');
  fireEvent.click(screen.getByRole('button',{name:RAIL_STRINGS.jumpLabel}));
  expect(s.getState().currentTime).toEqual(timePointYearMonthDay(1200,2,29));
});

describe('B1540: 頂点や面を引いている間は再生を始めない', () => {
  it('ボタンでも Space（コマンド）でも始めず、引いていなければ始める', () => {
    const s = store();
    const registry = new CommandRegistry();
    let dragging = true;
    const refusePlaybackStartRef = { current: () => dragging };
    render(
      <Timeline store={s} registry={registry} refusePlaybackStartRef={refusePlaybackStartRef} />,
    );
    const playButton = () => screen.getByRole('button', { name: RAIL_STRINGS.playLabel });
    fireEvent.click(playButton());
    expect(playButton()).toHaveAttribute('aria-pressed', 'false');
    act(() => registry.dispatch(COMMAND_ID.TimeTogglePlay));
    expect(playButton()).toHaveAttribute('aria-pressed', 'false');
    dragging = false;
    fireEvent.click(playButton());
    expect(screen.getByRole('button', { name: RAIL_STRINGS.pauseLabel })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});
