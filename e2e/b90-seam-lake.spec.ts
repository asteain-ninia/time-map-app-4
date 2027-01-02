// B90 — 経度 180 度に接する面の中に子を描いても、直轄領の湖（穴）が陸に変わらない。
//
// 実データのコピーの「クラン島」の東の端の面（`area-769`、経度 123.98〜180、穴 3 つ。地図の西の端の面
// `area-542` も同じ名前）で、実アプリの描く → 保存 → 開き直すの経路を通す（直轄領は、面の中に描いた確定で
// 作られる。B39）。直轄領の輪が全部領土になると、湖が陸に変わる。
//
// 輪の階層と面積の細かい形は単体（`src/domain/promotion/direct-domain.seam.test.ts`）が見る。

import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  armAddAreaTool,
  jumpToYear,
  launchApp,
  leafReport,
  leaveViewMode,
  liveCamera,
  loadProject,
  placeVertices,
  worldToClient,
} from './helpers';
import { canonicalPath, REAL_DATA_FILE } from '../src/test-support/real-data-files';
import { saveOverCopy } from './save-reopen';
import { savedManifest } from './saved-manifest';

const ISLAND_ID = 'area-769';
const ISLAND_NAME = 'クラン島';
const YEAR = 3000;
/** 島の内側で、穴にも海岸にも当たらない四角（探針で確かめた場所）。 */
const CHILD = { west: 151.5, east: 152.5, south: 74.2, north: 74.8 };
/** もとの穴 3 つの、それぞれの中の点（各穴の頂点の平均）。 */
const IN_LAKES = [
  { lon: 158.7461, lat: 75.0633 },
  { lon: 159.3359, lat: 75.1572 },
  { lon: 162.5637, lat: 77.6658 },
];
/** 陸の点（穴でも子でもない）。 */
const ON_LAND = { lon: 150, lat: 74.5 };

interface SavedRing {
  readonly kind?: string;
}

/** 保存したファイルから、直轄領の輪の種類を数える。 */
function savedDirectDomainRingKinds(path: string): readonly string[] {
  const manifest = savedManifest(path);
  const kinds: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const x of node) walk(x);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (o['directDomain'] === true && o['parentId'] === ISLAND_ID) {
      const rings = (o['shape'] as { rings?: readonly SavedRing[] } | undefined)?.rings ?? [];
      if (kinds.length === 0) for (const r of rings) kinds.push(r.kind ?? '');
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(manifest);
  return kinds;
}

test.describe('B90 — 実データのコピーで', () => {
  test.skip(!existsSync(canonicalPath), `実データ ${REAL_DATA_FILE} が無い`);

  test('経度 180 度に接する島の中に子を描く → 保存 → 開き直す → 穴 3 つは湖のまま', async () => {
    test.setTimeout(240_000);
    const dir = mkdtempSync(join(tmpdir(), 'gimoza-b90-'));
    const copy = join(dir, REAL_DATA_FILE);
    copyFileSync(canonicalPath, copy);
    const canonicalBefore = statSync(canonicalPath);
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, copy)).toBe('loaded');
      await jumpToYear(page, YEAR);
      await leaveViewMode(page);

      // 一覧から選んで、島へ視点を合わせる。
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('unified-list-filter').fill(ISLAND_NAME);
      await page.getByTestId(`feature-list-item-${ISLAND_ID}`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(ISLAND_ID);

      const before = (await leafReport(page, { ids: [ISLAND_ID] })).entries[0]!;
      expect(before.ringCount).toBe(4);
      const corners = [
        { lon: CHILD.west, lat: CHILD.south },
        { lon: CHILD.east, lat: CHILD.south },
        { lon: CHILD.east, lat: CHILD.north },
        { lon: CHILD.west, lat: CHILD.north },
      ];
      // 前提: 四角の 4 隅と陸の点は島の上、湖の点は島の上ではない。
      const beforeProbes = await leafReport(page, {
        ids: [ISLAND_ID],
        probes: [...corners, ON_LAND, ...IN_LAKES],
      });
      expect(beforeProbes.probeOwners).toEqual([...Array<string>(5).fill(ISLAND_ID), null, null, null]);

      await armAddAreaTool(page);
      // 四角が画面で 40px 幅くらいになるまで拡大する（遠いと 4 隅が吸着で 1 点に潰れる）。
      for (let i = 0; i < 30 && (await liveCamera(page)).zoom < 40; i += 1) {
        const at = await worldToClient(page, corners[0]!);
        await page.mouse.move(at.x, at.y);
        const beforeZoom = (await liveCamera(page)).zoom;
        await page.mouse.wheel(0, -240);
        await expect.poll(async () => (await liveCamera(page)).zoom).toBeGreaterThan(beforeZoom);
      }
      expect((await liveCamera(page)).zoom).toBeGreaterThanOrEqual(40);
      const points = await Promise.all(corners.map((p) => worldToClient(page, p)));
      await placeVertices(
        page,
        points.map((q) => [q.x, q.y] as const),
      );
      await page.getByTestId('add-complete').click();
      const parent = page.getByTestId('add-parent');
      await expect(parent).toBeVisible();
      expect(await parent.inputValue()).toBe(ISLAND_ID);
      await page.getByTestId('add-name').fill('島の子');
      await page.getByTestId('add-save').click();
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);

      await saveOverCopy(page);

      // 面の中に描いて確定したことで、島は集約地物と直轄領になっているので、開き直しても修復ダイアログは出ない。
      const board = page.getByTestId('repair-dialog');
      expect(await loadProject(page, copy)).toBe('loaded');
      await expect(board).toHaveCount(0);

      await jumpToYear(page, YEAR);
      const directDomainName = `${ISLAND_NAME} 直轄領`;
      const after = await leafReport(page, {
        names: ['島の子', directDomainName],
        probes: [...IN_LAKES, ON_LAND],
      });
      const domain = after.entries.find((e) => e.name === directDomainName);
      const child = after.entries.find((e) => e.name === '島の子');
      if (domain === undefined || child === undefined) {
        throw new Error(`直轄領か子が無い: ${JSON.stringify(after.entries)}`);
      }
      // もとの外周 1 + もとの穴 3 + 子のぶんの穴 1。片は 1 つのまま。
      expect(domain.ringCount).toBe(5);
      expect(domain.polygonCount).toBe(1);
      expect(after.maxPairOverlapKm2).toBe(0);
      // 面積が保存される（直轄領 ＋ 子 ＝ もとの島）。穴が陸に変わると増える。
      expect(before.areaKm2).not.toBeNull();
      expect(((domain.areaKm2 ?? 0) + (child.areaKm2 ?? 0)) / before.areaKm2!).toBeCloseTo(1, 4);
      // 湖は直轄領の上ではなく、陸は直轄領の上。
      expect(after.probeOwners).toEqual([null, null, null, domain.id]);

      // 開き直した状態は保存したファイルと同じ（書き直す変更が無い）。ファイルの輪の階層も同じで、次に開くときも
      // ダイアログが出ない。
      await saveOverCopy(page, { expectUnchanged: true });
      const kinds = savedDirectDomainRingKinds(copy);
      expect(kinds.filter((k) => k === 'hole')).toHaveLength(4);
      expect(kinds.filter((k) => k === 'territory')).toHaveLength(1);
      expect(await loadProject(page, copy)).toBe('loaded');
      await expect(board).toHaveCount(0);

      // 正本には触っていない（開発ガイド §5.48）。
      const canonicalAfter = statSync(canonicalPath);
      expect(canonicalAfter.size).toBe(canonicalBefore.size);
      expect(canonicalAfter.mtimeMs).toBe(canonicalBefore.mtimeMs);
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
