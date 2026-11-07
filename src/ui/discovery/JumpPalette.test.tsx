// 地物へ跳ぶ欄（`JumpPalette`）は、日本語変換を確定する Enter で跳ばず、変換を取り消す Escape で
// 閉じない（検証の指摘 D1。素性欄の 3 欄と同じ守り）。
//
//   npx vitest run src/ui/discovery/JumpPalette.test.tsx

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { createGeoParams } from '../../domain/geo/geo-params';
import { timePointYear } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-binding';
import { CommandRegistry } from '../shell/commands';
import { createSessionStore } from '../state/store';

import { JumpPalette } from './JumpPalette';

function emptyProject(): DomainRoot {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

function renderPalette() {
  const store = createSessionStore<DomainRoot>({
    initialDomain: emptyProject(),
    initial: { currentTime: timePointYear(1000) },
  });
  const onClose = vi.fn();
  render(
    <JumpPalette
      store={store}
      registry={new CommandRegistry()}
      getRoot={() => store.getState().domain}
      getTime={() => store.getState().currentTime}
      open
      onClose={onClose}
    />,
  );
  return { store, onClose, input: screen.getByTestId('jump-palette-input') };
}

describe('JumpPalette — 日本語変換中の Enter / Escape', () => {
  it('変換中の Enter は跳ばない。確定のあとの Enter は年へ跳ぶ', () => {
    const { store, onClose, input } = renderPalette();
    fireEvent.change(input, { target: { value: '1500' } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(store.getState().currentTime.year).toBe(1000);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(store.getState().currentTime.year).toBe(1500);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('変換中の Escape は閉じない（変換の取り消し）', () => {
    const { onClose, input } = renderPalette();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
