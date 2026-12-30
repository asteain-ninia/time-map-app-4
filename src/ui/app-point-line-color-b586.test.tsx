// B586: 点情報・線情報は通常表示色と選択表示色だけで描く。変更しても地図に反映されない境界色・自動配色は欄を
// 出さず、反映される色は自動配色の許可が付いたままの地物でも編集できる。App を丸ごと描いて確かめる。
//
//   npx vitest run src/ui/app-point-line-color-b586.test.tsx

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature, createPointFeature } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { buildCommittedFeatures } from './map/committed-features';
import { PROPERTY_STRINGS, STYLE_STRINGS } from './property/messages';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const V = [asVertexId('v0'), asVertexId('v1')] as const;
const VERTICES = [createVertex(V[0], { lon: 0, lat: 0 }), createVertex(V[1], { lon: 5, lat: 5 })];
const FACE = leafTile('x', 10, 10, 10, 10);
const RECORDS = {
  点情報: { feature: createPointFeature(fid('x'), createBasicAttributes('甲', 0, 0), COLOR, V[0]), vertices: VERTICES.slice(0, 1) },
  線情報: { feature: createLineFeature(fid('x'), createBasicAttributes('甲', 0, 0), COLOR, V), vertices: VERTICES },
  面情報: { feature: withName(FACE.feature, '甲'), vertices: FACE.vertices },
} as const;

async function open(kind: keyof typeof RECORDS): Promise<AppBench> {
  const { feature, vertices } = RECORDS[kind];
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [history('x', [{ year: 1000, features: [feature], vertices }])],
  });
  await app.moveTo(1200);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('x')));
  return app;
}

describe('B586: 地図に反映されない色の項目は、編集できる状態で表示しない', () => {
  it.each(['点情報', '線情報'] as const)('%s: 反映されない欄は出さず、変えた通常表示色で地図に描く', async (kind) => {
    const app = await open(kind);
    for (const label of [PROPERTY_STRINGS.borderColorLabel, STYLE_STRINGS.autoColorLabel]) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
    expect(screen.queryByText(PROPERTY_STRINGS.colorSectionTitle)).toBeNull();
    expect(app.has('auto-color-notice')).toBe(false);
    expect(screen.getByTestId('style-section').querySelectorAll('select')).toHaveLength(kind === '点情報' ? 2 : 0);
    if (kind === '点情報') {
      expect(screen.getByLabelText(STYLE_STRINGS.pointIconLabel)).toBeEnabled();
      expect(screen.getByLabelText(STYLE_STRINGS.pointSizeLabel)).toBeEnabled();
    }
    const fill = screen.getByLabelText(STYLE_STRINGS.fillColorLabel);
    expect(fill).toBeEnabled();
    fireEvent.change(fill, { target: { value: '#ff0000' } });
    await app.click('save-button');
    const { domain, displayControl } = app.store.getState();
    const drawn = buildCommittedFeatures(domain, timePointYear(1200), null, displayControl);
    expect(drawn.map((f) => f.style.fill)).toEqual(['#ff0000']);
  });

  it('面情報でも使用パレットの欄を外し、境界色と自動配色の欄を残す（B892）', async () => {
    await open('面情報');
    for (const label of [PROPERTY_STRINGS.borderColorLabel, STYLE_STRINGS.autoColorLabel]) {
      expect(screen.getByLabelText(label)).toBeEnabled();
    }
    expect(screen.getByTestId('style-section').querySelectorAll('select')).toHaveLength(0);
  });
});
