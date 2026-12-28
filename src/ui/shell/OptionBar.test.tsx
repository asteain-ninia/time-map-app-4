// オプションバー（設計書 §C.4 / §B.4）の描画テスト。
//
// この増分で作るのは **器と API だけ** なので、テストも器の性質だけを固定する。
//  - 5 区画が常に存在する（対象が 0 件でも、確定の要らない道具でも枠は消えない ＝ K-3）。
//  - 道具が押し込んだ内容が出る（4 本の API のそれぞれ）。
//  - 確定ボタンが押せる／無効にできる。
//
// **寸法そのものは CSS 側の契約テスト（shell-layout.test.ts）で固定する。** jsdom は
// レイアウトを持たず `getBoundingClientRect()` が常に 0 を返すので、ここで px を測ると
// 「常に緑のテスト」になる（設計書 §O の B-13 が指摘した失敗の型そのもの）。

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OptionBar } from './OptionBar';
import { OptionBarStore } from './option-bar';
import { OPTION_BAR_STRINGS } from './strings';

/**
 * 設定欄の畳み「≫」を jsdom で試すための **寸法の差し込み**（手直し D3）。
 *
 * jsdom はレイアウトを計算しないので幅は全部 0 になる（開発ガイド §5.49）。ここで
 * 固定したいのは「**測った結果をどう畳むか**」という判断そのものなので、測る側を
 * 差し替えて数字を与える。**「入るかどうか」を jsdom の実測で見ているわけではない**
 * （それは E2E の担当で、`e2e/inc5-shell.spec.ts` が 5 段の窓幅で見る）。
 */
function stubWidths(opts: {
  bar: number;
  slot: number;
  button: number;
  /** 部品ごとの幅（無ければ `slot`）。帯に出ていても「≫」の中でも同じ値を返す。 */
  slotById?: Readonly<Record<string, number>>;
  /** 「≫」の中にあるときだけ違う幅を返す部品（帯と板で幅が変わる形を作る）。 */
  panelSlotById?: Readonly<Record<string, number>>;
  /** 部品の幅を測った回数を数える。 */
  onMeasureSlot?: () => void;
}): () => void {
  const clientWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
  const rect = Element.prototype.getBoundingClientRect;

  // **測るのは帯そのものの内寸**である（設定欄の幅は中身で動くので、そこを測ると
  // 「送る → 器が縮む → もっと送る」の輪になる＝`settingsBudget` の注記）。
  const widthOf = (el: Element): number => {
    if (el.classList.contains('option-bar')) return opts.bar;
    const panelSlotId = el.getAttribute('data-overflow-slot-id');
    const slotId = el.getAttribute('data-slot-id') ?? panelSlotId;
    if (slotId !== null) {
      opts.onMeasureSlot?.();
      if (panelSlotId !== null && opts.panelSlotById?.[panelSlotId] !== undefined) {
        return opts.panelSlotById[panelSlotId];
      }
      return opts.slotById?.[slotId] ?? opts.slot;
    }
    if (el.classList.contains('option-bar__overflow-button')) return opts.button;
    return 0;
  };

  Object.defineProperty(Element.prototype, 'clientWidth', {
    configurable: true,
    get(this: Element) {
      return widthOf(this);
    },
  });
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const width = widthOf(this);
    return {
      x: 0,
      y: 0,
      width,
      height: 0,
      top: 0,
      right: width,
      bottom: 0,
      left: 0,
      toJSON: () => ({}),
    } as DOMRect;
  };

  return () => {
    if (clientWidth !== undefined) {
      Object.defineProperty(Element.prototype, 'clientWidth', clientWidth);
    }
    Element.prototype.getBoundingClientRect = rect;
  };
}

let restoreWidths: (() => void) | null = null;
afterEach(() => {
  restoreWidths?.();
  restoreWidths = null;
});

describe('OptionBar — 5 区画の器（K-3）', () => {
  it('何も押し込まれていなくても 5 区画が全部ある', () => {
    render(<OptionBar store={new OptionBarStore()} />);
    expect(screen.getByTestId('option-bar')).toBeInTheDocument();
    expect(screen.getByTestId('option-bar-tool')).toBeInTheDocument();
    expect(screen.getByTestId('option-bar-target')).toBeInTheDocument();
    expect(screen.getByTestId('option-bar-next-step')).toBeInTheDocument();
    expect(screen.getByTestId('option-bar-settings')).toBeInTheDocument();
    // 確定欄は「確定の要らない道具」のとき空だが、枠そのものは残る（設計書 §B.4）。
    expect(screen.getByTestId('option-bar-commit')).toBeInTheDocument();
    expect(screen.getByTestId('option-bar-commit')).toBeEmptyDOMElement();
  });

  it('既定の文言が出る（「選択」／「（未選択）」／案内文／「（設定なし）」）', () => {
    render(<OptionBar store={new OptionBarStore()} />);
    expect(screen.getByTestId('option-bar-tool')).toHaveTextContent(
      OPTION_BAR_STRINGS.defaultToolName,
    );
    expect(screen.getByTestId('option-bar-target')).toHaveTextContent(OPTION_BAR_STRINGS.noTarget);
    expect(screen.getByTestId('option-bar-next-step')).toHaveTextContent(
      OPTION_BAR_STRINGS.defaultNextStep,
    );
    expect(screen.getByTestId('option-bar-settings')).toHaveTextContent(
      OPTION_BAR_STRINGS.noSettings,
    );
  });

  it('段階表示は「手順 n/m」を持つ道具のときだけ出る（U-1: 内部語を出さない）', () => {
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    expect(screen.queryByTestId('option-bar-stage')).not.toBeInTheDocument();

    act(() => store.setTarget('手順 2/3', '南ケナ州 → 上位領域: ?'));
    expect(screen.getByTestId('option-bar-stage')).toHaveTextContent('手順 2/3');
    expect(screen.getByTestId('option-bar-target')).toHaveTextContent('南ケナ州 → 上位領域: ?');
  });

  it('B775: 対象の名前の全文が title にもある（欄に収まらない名前も、カーソルを載せれば読める）', () => {
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    const name = '北東の州 → 上位領域: ベータ';
    act(() => store.setTarget('手順 3/3', name));
    expect(screen.getByText(name)).toHaveAttribute('title', name);
  });
});

describe('OptionBar — 道具が押し込んだ内容が出る', () => {
  it('4 本の API がそれぞれの区画へ反映される', () => {
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);

    act(() => {
      store.setToolName('▱ 面を描く');
      store.setTarget(null, '頂点 4 個（未確定）');
      store.setNextStep('もう 1 点打つか、Enter で閉じます');
      store.setCommit([
        { id: 'commit', label: '閉じて確定', onClick: () => undefined },
        { id: 'cancel', label: 'キャンセル', onClick: () => undefined },
      ]);
    });

    expect(screen.getByTestId('option-bar-tool')).toHaveTextContent('▱ 面を描く');
    expect(screen.getByTestId('option-bar-target')).toHaveTextContent('頂点 4 個（未確定）');
    expect(screen.getByTestId('option-bar-next-step')).toHaveTextContent(
      'もう 1 点打つか、Enter で閉じます',
    );
    expect(screen.getByTestId('option-bar-commit-commit')).toHaveTextContent('閉じて確定');
    expect(screen.getByTestId('option-bar-commit-cancel')).toHaveTextContent('キャンセル');
  });

  it('次の一手の全文が title にもある（縮んで「…」で切れても指を載せれば読める。増分 8C）', () => {
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    const text = () =>
      screen.getByTestId('option-bar-next-step').querySelector('.option-bar__next-text');
    expect(text()?.getAttribute('title')).toBe(OPTION_BAR_STRINGS.defaultNextStep);
    act(() => store.setNextStep('地図で 2 点を押すと距離が出ます。測っている間は地物を選べません。'));
    expect(text()?.getAttribute('title')).toBe(
      '地図で 2 点を押すと距離が出ます。測っている間は地物を選べません。',
    );
  });

  it('確定ボタンが押せる／無効にできる', () => {
    const store = new OptionBarStore();
    const onClick = vi.fn();
    render(<OptionBar store={store} />);

    act(() => store.setCommit([{ id: 'commit', label: '点を確定', onClick }]));
    screen.getByTestId('option-bar-commit-commit').click();
    expect(onClick).toHaveBeenCalledTimes(1);

    act(() => store.setCommit([{ id: 'commit', label: '点を確定', onClick, disabled: true }]));
    expect(screen.getByTestId('option-bar-commit-commit')).toBeDisabled();
  });

  it('registerOptionSlot で設定欄に部品を差し込める', () => {
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);

    let off = (): void => undefined;
    act(() => {
      off = store.registerOptionSlot('snap', <button type="button">吸着 ▾</button>);
    });
    expect(screen.getByTestId('option-slot-snap')).toHaveTextContent('吸着 ▾');
    expect(screen.getByTestId('option-bar-settings')).not.toHaveTextContent(
      OPTION_BAR_STRINGS.noSettings,
    );

    act(() => off());
    expect(screen.queryByTestId('option-slot-snap')).not.toBeInTheDocument();
    expect(screen.getByTestId('option-bar-settings')).toHaveTextContent(
      OPTION_BAR_STRINGS.noSettings,
    );
  });
});

// --- 設定欄の畳み「≫」（手直し D3 / 設計書 §B.4）-------------------------------
describe('OptionBar — 設定欄の畳み「≫」', () => {
  function withSlots(store: OptionBarStore, ids: readonly string[]): void {
    act(() => {
      for (const id of ids) {
        store.registerOptionSlot(
          id,
          <button type="button">{id} ▾</button>,
        );
      }
    });
  }

  it('幅が測れないときは全部そのまま出す（「≫」を出さない）', () => {
    // **jsdom は幅が全部 0 になる。0 は「まだ分からない」であって「狭い」ではない**
    // ―― ここを取り違えると、単体テストの世界で部品が全部「≫」の中へ消える
    // （既存のテストが軒並み「部品が無い」で落ちる形になる＝開発ガイド §5.49 の裏面）。
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    withSlots(store, ['snap', 'depth', 'display']);

    for (const id of ['snap', 'depth', 'display']) {
      expect(screen.getByTestId(`option-slot-${id}`)).toBeInTheDocument();
    }
    expect(screen.queryByTestId('option-bar-overflow')).not.toBeInTheDocument();
  });

  it('入り切らないぶんが「≫」へ送られ、開くと同じ testid のまま押せる', () => {
    // 帯の内寸 260px から「次の一手」に残す 160px を引くと、設定欄に使える幅は 100px。部品は 60px
    // ずつ、「≫」は 30px。前から詰めると 30 ＋ 6 ＋ 60 = 96 で 1 個しか入らない（2 個目は 162px で
    // 入らない）。
    restoreWidths = stubWidths({ bar: 260, slot: 60, button: 30 });
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    withSlots(store, ['snap', 'depth', 'display']);

    const overflow = screen.getByTestId('option-bar-overflow');
    expect(overflow).toBeInTheDocument();
    expect(overflow).toHaveAttribute('aria-expanded', 'false');

    // 帯（設定欄）に残るのは先頭の 1 個だけ。残りは「≫」の中へ移る。
    const settings = screen.getByTestId('option-bar-settings');
    const panel = screen.getByTestId('option-bar-overflow-panel');
    expect(settings).toContainElement(screen.getByTestId('option-slot-snap'));
    expect(settings).not.toContainElement(screen.getByTestId('option-slot-depth'));
    expect(settings).not.toContainElement(screen.getByTestId('option-slot-display'));
    // **閉じているあいだは要素を残したまま `hidden` で閉じる**（`OptionPopover` と同じ
    // 作法。開くたびに矩形の計算をやり直さないため）。`[hidden]` の打ち消しを CSS に
    // 併記してあることは `shell-layout.test.ts` が別に見ている（教訓 5.56）。
    expect(panel).toHaveAttribute('hidden');

    fireEvent.click(overflow);
    expect(overflow).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveAttribute('hidden');
    // **testid は変わらない**（T-1: 置き場が変わっても役割は同じ）。
    expect(panel).toContainElement(screen.getByTestId('option-slot-depth'));
    expect(panel).toContainElement(screen.getByTestId('option-slot-display'));
  });

  it('「≫」のパネルは、日本語変換を取り消す Esc では閉じない（B882）', () => {
    restoreWidths = stubWidths({ bar: 260, slot: 60, button: 30 });
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    withSlots(store, ['snap', 'depth', 'display']);
    fireEvent.click(screen.getByTestId('option-bar-overflow'));
    const panel = screen.getByTestId('option-bar-overflow-panel');
    fireEvent.keyDown(panel, { key: 'Escape', isComposing: true });
    expect(panel).not.toHaveAttribute('hidden');
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(panel).toHaveAttribute('hidden');
  });

  it('「≫」の中の部品の中身が縮めば、顔ぶれが同じでも帯へ戻す（B103。閉じた板は閉じたまま）', () => {
    // 読み取りが測っている間は 400px で、先頭から全部「≫」へ入る。切ると 0px になる。
    const widths: Record<string, number> = { readout: 400, display: 60, grid: 80 };
    restoreWidths = stubWidths({ bar: 260, slot: 60, button: 30, slotById: widths });
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    withSlots(store, ['readout', 'display', 'grid']);
    const settings = screen.getByTestId('option-bar-settings');
    const panel = screen.getByTestId('option-bar-overflow-panel');
    expect(panel).toContainElement(screen.getByTestId('option-slot-display'));
    expect(panel).toHaveAttribute('hidden');

    widths['readout'] = 0;
    // 同じ id の並びのまま中身だけを差し替える（測量を切ったときの形）。
    act(() => {
      store.registerOptionSlot('readout', <span>空</span>);
    });

    expect(settings).toContainElement(screen.getByTestId('option-slot-readout'));
    expect(settings).toContainElement(screen.getByTestId('option-slot-display'));
    expect(panel).toContainElement(screen.getByTestId('option-slot-grid'));
    expect(panel).toHaveAttribute('hidden');
    expect(panel.style.visibility).toBe('');
  });

  it('測量の入り切りを何度繰り返しても、切れば「表示」が帯へ戻る（測り直しの回数を持ち越さない）', () => {
    const widths: Record<string, number> = { readout: 0, display: 60, grid: 80 };
    restoreWidths = stubWidths({ bar: 260, slot: 60, button: 30, slotById: widths });
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    withSlots(store, ['readout', 'display', 'grid']);
    const settings = screen.getByTestId('option-bar-settings');
    const panel = screen.getByTestId('option-bar-overflow-panel');
    expect(settings).toContainElement(screen.getByTestId('option-slot-display'));

    for (let round = 1; round <= 10; round += 1) {
      widths['readout'] = 400;
      act(() => {
        store.registerOptionSlot('readout', <span>読み取り {round}</span>);
      });
      expect(panel, `${String(round)} 回目の入`).toContainElement(screen.getByTestId('option-slot-display'));

      widths['readout'] = 0;
      act(() => {
        store.registerOptionSlot('readout', <span>空 {round}</span>);
      });
      expect(settings, `${String(round)} 回目の切`).toContainElement(screen.getByTestId('option-slot-display'));
    }
  });

  it('帯と「≫」で幅が変わる部品でも、1 回の測定の往復は有限で止まる', () => {
    // b は帯では 400px で入らず、「≫」の中では 10px で入るように読める。測るたびに置き場が入れ替わる。
    let measured = 0;
    restoreWidths = stubWidths({
      bar: 260,
      slot: 60,
      button: 30,
      slotById: { a: 60, b: 400 },
      panelSlotById: { b: 10 },
      onMeasureSlot: () => {
        measured += 1;
      },
    });
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    measured = 0;
    withSlots(store, ['a', 'b']);
    // 上限が無いと React が「Maximum update depth exceeded」で落ちる。1 回の連鎖は上限 12 回の
    // 置き場の変更まで。1 回の測定で部品を 2 つ測るので、余裕を見ても 60 回には届かない。
    expect(measured).toBeLessThan(60);
    expect(screen.getByTestId('option-slot-a')).toBeInTheDocument();
    expect(screen.getByTestId('option-slot-b')).toBeInTheDocument();
  });

  it('Escape で閉じ、そこで止める（大域の Escape と同時に走らない）', () => {
    restoreWidths = stubWidths({ bar: 260, slot: 60, button: 30 });
    const global = vi.fn();
    window.addEventListener('keydown', global);
    try {
      const store = new OptionBarStore();
      render(<OptionBar store={store} />);
      withSlots(store, ['snap', 'depth', 'display']);
      fireEvent.click(screen.getByTestId('option-bar-overflow'));

      fireEvent.keyDown(document.body, { key: 'Escape' });

      expect(screen.getByTestId('option-bar-overflow-panel')).toHaveAttribute('hidden');
      expect(global, '「≫」を閉じる Escape が大域まで抜けた').not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', global);
    }
  });

  it('開閉が onOverflowOpenChange で外へ伝わる', () => {
    restoreWidths = stubWidths({ bar: 260, slot: 60, button: 30 });
    const onOverflowOpenChange = vi.fn();
    const store = new OptionBarStore();
    render(<OptionBar store={store} onOverflowOpenChange={onOverflowOpenChange} />);
    expect(onOverflowOpenChange).toHaveBeenLastCalledWith(false);

    withSlots(store, ['snap', 'depth', 'display']);
    fireEvent.click(screen.getByTestId('option-bar-overflow'));
    expect(onOverflowOpenChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByTestId('option-bar-overflow'));
    expect(onOverflowOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('全部入る幅なら「≫」は出ない', () => {
    // 帯の内寸 560px − 「次の一手」に残す 160px ＝ 予算 400px。部品 3 個（60px ずつ）は
    // すき間を入れても 192px なので全部入る。
    restoreWidths = stubWidths({ bar: 560, slot: 60, button: 30 });
    const store = new OptionBarStore();
    render(<OptionBar store={store} />);
    withSlots(store, ['snap', 'depth', 'display']);

    expect(screen.queryByTestId('option-bar-overflow')).not.toBeInTheDocument();
    for (const id of ['snap', 'depth', 'display']) {
      expect(screen.getByTestId(`option-slot-${id}`)).toBeInTheDocument();
    }
  });
});
