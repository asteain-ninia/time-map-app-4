// U26 component a11y test (jsdom): the継承先選択モーダル keyboard handling
// (第5次バグハント MEDIUM / a11y). Verifies focus-on-mount, Esc = 分断線へ戻る, and the
// Tab / Shift+Tab focus trap (背面へ抜けない) added via the shared trap helper.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { ISLAND_PLACE } from '../../domain/knife/index';

import { InheritorModal } from './InheritorModal';

afterEach(() => cleanup());

/**
 * Two simple square pieces for the preview.
 *
 * HB4-1: this fixture used to sit at lat 0〜1, i.e. touching the equator. That
 * made the (broken) `+lat` path space and the `-lat` viewBox窓 degenerately
 * adjacent, so a latitude-dependent rendering bug could never surface here. The
 * band is now closed inside the northern hemisphere (lat 30〜31) so any future
 * coordinate-space drift shows up instead of hiding at y=0.
 */
const PIECES: readonly GeoMultiPolygon[] = [
  [
    [
      [
        { lon: 0, lat: 30 },
        { lon: 1, lat: 30 },
        { lon: 1, lat: 31 },
        { lon: 0, lat: 31 },
        { lon: 0, lat: 30 },
      ],
    ],
  ],
  [
    [
      [
        { lon: 2, lat: 30 },
        { lon: 3, lat: 30 },
        { lon: 3, lat: 31 },
        { lon: 2, lat: 31 },
        { lon: 2, lat: 30 },
      ],
    ],
  ],
];

function renderModal(overrides?: {
  onCancel?: () => void;
  onBack?: () => void;
}): void {
  render(
    <InheritorModal
      pieces={PIECES}
      smallestIndex={0}
      selectedIndex={0}
      onSelect={() => {}}
      onConfirm={() => {}}
      onCancel={overrides?.onCancel ?? (() => {})}
      onBack={overrides?.onBack ?? (() => {})}
    />,
  );
}

describe('InheritorModal keyboard a11y (第5次バグハント / a11y)', () => {
  it('focuses the dialog on mount', () => {
    renderModal();
    expect(document.activeElement).toBe(screen.getByTestId('knife-inheritor-dialog'));
  });

  it('Esc は分断線へ戻る。分割はやめない（設計書 §D.4）', () => {
    const onCancel = vi.fn();
    const onBack = vi.fn();
    renderModal({ onCancel, onBack });
    fireEvent.keyDown(screen.getByTestId('knife-inheritor-dialog'), { key: 'Escape' });
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  // 範囲8・止める指摘: 暗い覆いを押すとフォーカスが body へ移り、Escape が画面にもツールにも
  // 届かなくなっていた。覆いを押したらフォーカスを画面へ戻す。
  it('覆いを押すと焦点が画面へ戻り、Escape が効く', () => {
    const onBack = vi.fn();
    renderModal({ onBack });
    const dialog = screen.getByTestId('knife-inheritor-dialog');
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.pointerDown(screen.getByTestId('knife-backdrop'));
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('Tab from the last button wraps to the first (focus trap, 背面へ抜けない)', () => {
    renderModal();
    const dialog = screen.getByTestId('knife-inheritor-dialog');
    const buttons = dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])');
    const first = buttons[0]!;
    const last = buttons[buttons.length - 1]!;
    last.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });

  it('Shift+Tab from the first button wraps to the last (focus trap)', () => {
    renderModal();
    const dialog = screen.getByTestId('knife-inheritor-dialog');
    const buttons = dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])');
    const first = buttons[0]!;
    const last = buttons[buttons.length - 1]!;
    first.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  // HB4-1: this suite only ever exercised keyboard behaviour, so「四角だけ出る」
  // (every piece falling outside the viewBox) went unnoticed. One drawing
  // assertion over the now northern-hemisphere fixture closes that gap here too.
  it('每片が viewBox 内に描かれる (HB4-1 —「四角だけ出る」回帰ロック)', () => {
    renderModal();
    const raw = screen.getByTestId('knife-preview').getAttribute('viewBox') ?? '';
    const [, vy, , vh] = raw.trim().split(/\s+/).map(Number) as [
      number,
      number,
      number,
      number,
    ];
    for (let i = 0; i < PIECES.length; i += 1) {
      const d = screen.getByTestId(`knife-preview-${String(i)}`).getAttribute('d') ?? '';
      // 数値パターンは指数表記を受けること: `pathFor` は `${-c.lat}` 補間なので
      // |lat| < 1e-6 の頂点は `-1e-7` と出る。`-?[\d.]+` だとそれを `-1` と誤読し、
      // 下の内包アサーションが嘘をつく(HB4-1 レビュー指摘 #3)。
      const num = String.raw`-?[\d.]+(?:[eE][-+]?\d+)?`;
      const ys = [...d.matchAll(new RegExp(String.raw`[ML]\s*${num}\s+(${num})`, 'g'))].map((m) =>
        Number(m[1]),
      );
      expect(ys.length, `piece ${String(i)} has no path points`).toBeGreaterThan(0);
      for (const y of ys) {
        expect(y).toBeGreaterThanOrEqual(vy);
        expect(y).toBeLessThanOrEqual(vy + vh);
      }
    }
  });
});

describe('InheritorModal — 増分 8B（V10 / N-09）', () => {
  it('プレビューが穴を描く（全リングを偶奇規則で描き、穴のリングを落とさない）', () => {
    const holed: GeoMultiPolygon = [
      [
        [
          { lon: 0, lat: 30 },
          { lon: 10, lat: 30 },
          { lon: 10, lat: 40 },
          { lon: 0, lat: 40 },
        ],
        [
          { lon: 4, lat: 34 },
          { lon: 6, lat: 34 },
          { lon: 6, lat: 36 },
          { lon: 4, lat: 36 },
        ],
      ],
    ];
    render(
      <InheritorModal
        pieces={[holed, PIECES[1]!]}
        smallestIndex={1}
        selectedIndex={0}
        onSelect={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
        onBack={() => {}}
      />,
    );
    const path = screen.getByTestId('knife-preview-0');
    // 外周と穴の 2 本の部分路（M が 2 つ）。旧版は外周 1 本だけだった。
    expect((path.getAttribute('d') ?? '').match(/M/g)).toHaveLength(2);
    expect(path.getAttribute('fill-rule')).toBe('evenodd');
  });

  it('面積と元の名前を渡すと、呼び名に面積が入り、引き継ぐものを 1 文で言う', () => {
    render(
      <InheritorModal
        pieces={PIECES}
        smallestIndex={0}
        selectedIndex={1}
        onSelect={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
        onBack={() => {}}
        areas={['1.00 km²', '2.00 km²']}
        targetName="アルラーク国"
        note="注記"
      />,
    );
    expect(screen.getByTestId('knife-choose-0').textContent).toBe(
      '1（西・1.00 km²）',
    );
    expect(screen.getByTestId('knife-choose-1').textContent).toBe(
      '2（東・2.00 km²）',
    );
    expect(screen.getByTestId('knife-inherit-sentence').textContent).toBe(
      '2（東・2.00 km²） が「アルラーク国」として残り、名前・色・歴史の錨を引き継ぎます。残りの 1 つは新しい地物になります。',
    );
    expect(screen.getByTestId('knife-two-pieces-note').textContent).toBe(
      '注記',
    );
  });
});

describe('飛び地の行き先（B69）', () => {
  const CUT = [ISLAND_PLACE.Cut, ISLAND_PLACE.Keep, ISLAND_PLACE.New];
  const mount = (shownIsland: number | null = null) => {
    const onPlace = vi.fn();
    const onShow = vi.fn();
    const onConfirm = vi.fn();
    const islands = [
      { area: PIECES[0]!, label: '飛び地 1（西・10 km²）', options: CUT, place: ISLAND_PLACE.Cut },
      { area: PIECES[1]!, label: '飛び地 2（東・5 km²）', options: CUT.slice(1), place: ISLAND_PLACE.Keep },
    ];
    render(
      <InheritorModal
        pieces={PIECES} smallestIndex={0} selectedIndex={0}
        onSelect={() => {}} onConfirm={onConfirm} onCancel={() => {}} onBack={() => {}}
        islands={{ islands, shownIsland, onPlace, onShow }}
      />,
    );
    return { onPlace, onShow, onConfirm };
  };

  it('線が通る飛び地は 3 つ、通らない飛び地は 2 つの行き先を持ち、いまの行き先が選ばれている', () => {
    mount();
    const row = (name: string) => within(screen.getByRole('group', { name })).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')]);
    expect(row('飛び地 1（西・10 km²）')).toEqual([['分断線で分割する', 'true'], ['元の地物に残す', 'false'], ['新しい地物に入れる', 'false']]);
    expect(row('飛び地 2（東・5 km²）')).toEqual([['元の地物に残す', 'true'], ['新しい地物に入れる', 'false']]);
  });

  it('Tab と Enter だけで行き先を選んで確定できる。行に入ると、その飛び地を示し、一覧を出ると示さない', async () => {
    const { onPlace, onShow, onConfirm } = mount();
    const user = userEvent.setup();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(onShow).toHaveBeenLastCalledWith(0);
    await user.tab();
    await user.tab();
    await user.tab();
    expect(onShow).toHaveBeenLastCalledWith(1);
    await user.tab();
    await user.keyboard('{Enter}');
    expect(onPlace.mock.calls).toEqual([[1, ISLAND_PLACE.New]]);
    await user.tab();
    expect(onShow).toHaveBeenLastCalledWith(null);
    await user.tab();
    await user.keyboard('{Enter}');
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('示している飛び地だけを、図で囲む', () => {
    mount(1);
    expect(screen.getByTestId('knife-shown-island').getAttribute('d')).toBe(screen.getByTestId('knife-preview-1').getAttribute('d'));
    cleanup();
    mount();
    expect(screen.queryByTestId('knife-shown-island')).toBeNull();
  });
});
