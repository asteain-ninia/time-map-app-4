// B702: 手前に表示されている点の本体をクリックしても、記録順によっては奥の線が選択されていた。App
// の選択機能と閲覧専用の入口から、実際の地図入力を通して確認する。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { fid, history } from '../domain/deletion/fixtures';
import { createLineFeature, createPointFeature } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence';
import { createVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import { LONGITUDE_SHIFT_TEXT } from './map/strings';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });

const COLOR = createColorInfo(false, '#102030', '#405060', '#708090');

function fixture(reverse: boolean, seam: boolean): DomainProject {
  const v = createVertex(asVertexId('vp'), { lon: seam ? -180 : 15, lat: 0 });
  const p = createPointFeature(fid('P'), createBasicAttributes('点', 0, 1), COLOR, v.id);
  const ends = [
    createVertex(asVertexId('va'), { lon: seam ? 170 : 0, lat: 0 }),
    createVertex(asVertexId('vb'), { lon: seam ? -170 : 30, lat: 0 }),
  ];
  const l = createLineFeature(fid('L'), createBasicAttributes('線', 0, 1), COLOR, ends.map(e => e.id));
  const records = [
    history('P', [{ year: 1000, features: [p], vertices: [v] }]),
    history('L', [{ year: 1000, features: [l], vertices: ends }]),
  ];
  return { ...buildEmptyProject(), histories: reverse ? records.reverse() : records };
}

describe('B702: 地図の上に重ねて描いた点と線の選択', () => {
  for (const reverse of [false, true]) {
    for (const seam of [false, true]) {
      for (const editing of [false, true]) {
        it(`順序逆=${String(reverse)} 日付変更線=${String(seam)} 編集=${String(editing)}`, async () => {
          const app = await mountApp(
            () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
            fixture(reverse, seam),
          );
          await app.moveTo(1100);
          if (editing) {
            await app.click('mode-view');
            if (app.text('app-active-tool') !== 'edit.select') await app.click('tool-edit.select');
          }
          let lon = 15;
          if (seam) {
            act(() => fireEvent.click(screen.getByRole('button', { name: LONGITUDE_SHIFT_TEXT.presetPacific })));
            await app.flush();
            // 実レンダラーの逆変換で、表示中の周回を確かめる。ストアだけを変えない。
            const hook = (window as unknown as { __E2E__: { screenToWorld(x: number, y: number): { lon: number } } }).__E2E__;
            lon = hook.screenToWorld(400, 300).lon;
            expect(Math.abs(lon)).toBe(180);
          }
          await app.tap('map-input-layer', lon, 0);
          expect(app.text('app-active-feature')).toBe('P');
          expect(app.text('app-active-vertex')).toBe('');
          // 隠すと同じ場所の線へ選択を通す。
          act(() => app.store.getState().setFeatureHidden(fid('P'), true)); await app.flush();
          await app.tap('map-input-layer', lon, 0);
          expect(app.text('app-active-feature')).toBe('L');
        });
      }
    }
  }
});
