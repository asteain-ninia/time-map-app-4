// 受け取ったファイルの値が、画面の側で外の読み込みに変わらないこと（B923。教訓 §5.126）。
//
// `background` は url() を受け付けるので、色の欄に `url("file://相手のPC/…")` と書いたファイルを開くと、
// 一覧に出しただけで Windows が相手の PC へ接続しに行く。`backgroundColor` は色しか受け付けない。

import { resolve } from 'node:path';

import { render } from '@testing-library/react';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

import { FULL_WORLD_META } from '../domain/basemap/index';
import { createColorInfo } from '../domain/attributes';
import { singleAnchorHistory, squareLeaf, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import { createVertexStore } from '../domain/vertex';
import { readSourceText } from '../test-support/read-source-text';
import type { DomainRoot } from './consistency-context';
import { FeatureLedger } from './discovery/FeatureLedger';
import { PRESET_BASEMAP_URL } from './map/base-map-asset';
import { createSessionStore } from './state/store';

const HOSTILE_COLOR = 'url("file://attacker.invalid/share/a.png")';

describe('ファイルの中の色の文字列', () => {
  it('地物の一覧の色の見本が、画像の読み込みにならない', () => {
    const { feature, vertices } = squareLeaf('a', 'A国', 0, 0);
    const hostile = { ...feature, color: createColorInfo(false, HOSTILE_COLOR, '#405060', '#708090') };
    const root: DomainRoot = {
      histories: [singleAnchorHistory('a', [hostile], createVertexStore(vertices))],
      settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
      baseMap: { source: 's', meta: FULL_WORLD_META },
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const store = createSessionStore<DomainRoot>({ initialDomain: root });
    const view = render(
      <FeatureLedger<DomainRoot>
        store={store}
        getRoot={() => store.getState().domain}
        getTime={() => store.getState().currentTime}
      />,
    );
    const swatch = view.getByTestId('ledger-color-a');
    expect(swatch.getAttribute('style') ?? '').not.toContain('url(');
  });

  it('画像を読み込める CSS の欄へ値を渡すコードは lint が止める', async () => {
    const eslint = new ESLint({ cwd: resolve(import.meta.dirname, '../..') });
    const messagesOf = async (style: string): Promise<string[]> => {
      const code = `export const X = (p: { readonly c: string }): JSX.Element => <i style={{ ${style} }} />;\n`;
      const [result] = await eslint.lintText(code, { filePath: 'src/ui/x-probe.tsx' });
      return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-syntax').map((m) => m.message);
    };
    expect(await messagesOf('background: p.c')).toHaveLength(1);
    expect(await messagesOf('backgroundImage: `url(${p.c})`')).toHaveLength(1);
    expect(await messagesOf("background: 'none'")).toEqual([]);
    expect(await messagesOf('backgroundColor: p.c')).toEqual([]);
  }, 60_000);
});

describe('画面の Content-Security-Policy', () => {
  it("画像の読み込み先に 'self' を入れない（file: のページでは、ほかの PC の共有フォルダも 'self' に当たる）", () => {
    const html = readSourceText(resolve(import.meta.dirname, 'index.html'));
    const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
    const directives = new Map(
      policy.split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]),
    );
    expect(directives.get('default-src')).toEqual(["'self'"]);
    expect(directives.get('img-src')).toEqual(['data:']);
  });

  it('同梱の背景地図は、読み込みを許す data: で埋め込む', () => {
    expect(PRESET_BASEMAP_URL.slice(0, 18)).toBe('data:image/svg+xml');
  });
});
