// 本番相当の起動（`E2E_TEST` 未設定）では、E2E 専用の口が 1 つも現れないことを実物で確かめる。
//
// 口を出すかは、main が旗を積むか → preload がブリッジを公開するか → renderer が登録するか、の 3 段で決まる。
// それぞれの単体テストが緑でも、旗の綴り違いや additionalArguments の渡し忘れで、組み上げると現れることがある。
//
// E2E_TEST / SMOKE_TEST を外すとふつうはウィンドウが開くので、`E2E_OFFSCREEN=1`（画面に出さないだけで、口の旗は
// 積まない）で起動する。専用の userData を使うので、利用者の設定には触れない。

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { test, expect, _electron as electron } from '@playwright/test';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test.describe('本番相当の起動では E2E 専用の口が露出しない (P-4 の門番)', () => {
  test('操作口（window.__E2E__ の操作）も window.timeMapE2E も存在しない', async () => {
    test.setTimeout(120_000);

    const userDataDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-prod-'));

    // 現在の環境から E2E_TEST / SMOKE_TEST を **消して** 渡す（未設定 = 本番と同じ）。
    // ELECTRON_RUN_AS_NODE の漏れも他の spec と同じ理由で消す。
    const childEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) childEnv[key] = value;
    }
    delete childEnv['ELECTRON_RUN_AS_NODE'];
    delete childEnv['E2E_TEST'];
    delete childEnv['SMOKE_TEST'];
    // 描画だけオフスクリーンにする（テスト用の投入口のフラグは設定されない＝本番と同じ公開状態）。
    childEnv['E2E_OFFSCREEN'] = '1';

    const app = await electron.launch({
      args: [
        '.',
        `--user-data-dir=${userDataDir}`,
        '--disable-gpu',
        '--no-sandbox',
        '--disable-software-rasterizer',
      ],
      cwd: projectRoot,
      env: childEnv,
    });
    try {
      const page = await app.firstWindow();
      await page.waitForSelector('[data-testid="app-shell"]', {
        state: 'attached',
        timeout: 45_000,
      });

      const exposed = await page.evaluate(() => {
        // 観測と操作は同じ window.__E2E__ に同居する（B5）。観測は描画検証の常設フックなので有無を
        // 問わず（T-2: 隠し観測は仕様として残す）、操作用のメソッドが 1 つも存在しないことだけを
        // 確認する。
        const e2e = (globalThis as Record<string, unknown>)['__E2E__'] as
          | Record<string, unknown>
          | undefined;
        // 観測用インターフェースの一覧（`src/ui/map/mount/observation.ts`）。これ以外のキーが
        // 存在していたら、操作用インターフェースの新設を見落としたか、検査処理が壊れている。
        const observationKeys = [
          'getActiveFeature',
          'getActiveTool',
          'getMode',
          'getPrimitiveCounts',
          'hasLivePreview',
          'getDrawnFeatureCount',
          'getDrawnFeatureFills',
          'getVertexHandlePositions',
          'screenToWorld',
          'getCommittedVertices',
          'getSelectedVertexIds',
          'getAnchorLaneStats',
          'getAnchorMarkPositions',
          'getRailView',
          'getAnchorLaneLabels',
          'getDrawnFeatureShapes',
        ];
        return {
          exposedActions: Object.keys(e2e ?? {}).filter((name) => !observationKeys.includes(name)),
          bridge: typeof (globalThis as Record<string, unknown>)['timeMapE2E'],
        };
      });

      expect(exposed.exposedActions).toEqual([]);
      expect(exposed.bridge).toBe('undefined');
    } finally {
      await app.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
