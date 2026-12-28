// 縮尺バーが、表示の中央の緯度に合わせて描かれることを固定する（B329）。
import { act, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import { buildEmptyProject } from '../file-ops/save-context';
import { CommandRegistry } from '../shell/commands';
import { createSessionStore } from '../state/store';

import { MapViewControls } from './MapViewControls';

it('中央の緯度が変わると、横の線と縦の線の比が変わる。極の近くでは縦の線だけにする', () => {
  const store = createSessionStore({ initialDomain: buildEmptyProject() });
  render(<MapViewControls store={store} registry={new CommandRegistry()} />);
  const moveTo = (centerLat: number): CSSStyleDeclaration => {
    act(() => {
      store.getState().setCamera({ ...store.getState().camera, centerLat });
    });
    return screen.getByTestId('map-scale-bar-rule').style;
  };
  const ratio = (style: CSSStyleDeclaration): number => parseFloat(style.width) / parseFloat(style.height);
  expect(ratio(moveTo(0))).toBeCloseTo(1, 1);
  expect(ratio(moveTo(60))).toBeCloseTo(2, 0);
  expect(moveTo(89).width).toBe('0px');
  expect(screen.getByTestId('map-scale-bar-rule').dataset.horizontal).toBe('false');
});
