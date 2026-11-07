// B140 — 文字の切れと重なり。800×600・1280×800・1600×900 の実寸で見る（教訓 5.49）。
//
// 症状（2026-11-01 の探索）:
//   (a) 800×600 で時刻レールの 2 つの文（左の案内と右の断り書き）が同じ画素に重なって読めない。
//   (b) 切れた文に全文のツールチップが無い（素性欄・レールの「錨を新しく作ります（…）」、アプリ名）。
//   (c) 1600×900 でも地物一覧の名前が 6 文字、種別が 5 文字で切れる（右パネルが 280px のまま）。
//   (d) 重なりの板で名前が語の途中で折れる（「デー／レ共和国領海03」）。
//
// 切る文は省略記号で切り、全文を title で読めること。語は途中で折らない。実データの写しを開く
// 場面は、実データが無い環境では丸ごと skip する（既存の実データ spec と同じ作法）。
// ⚠️ 正準ファイルはアプリで開かない（写しを開く）。

import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';

import { SYNTHETIC_MOVE_IDS as IDS } from '../src/ui/e2e/synthetic-project';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import {
  jumpToYear,
  launchApp,
  leaveViewMode,
  loadProject,
  loadSyntheticAggregateMove,
  worldToClient,
  type WorldPos,
} from './helpers';

const REAL_DATA_FILE = 'derle-world-full-2026-08-16.gimoza';
const dataDir =
  process.env['DERLE_TMAP_DIR'] ??
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'derle-import');
const canonicalPath = join(dataDir, REAL_DATA_FILE);

const SIZES = [
  [800, 600],
  [1280, 800],
  [1600, 900],
] as const;

async function setWindow(
  app: Awaited<ReturnType<typeof launchApp>>['app'],
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await expect
    .poll(() => page.evaluate(() => `${String(window.innerWidth)}x${String(window.innerHeight)}`))
    .toBe(`${String(width)}x${String(height)}`);
  await page.waitForTimeout(250);
}

/**
 * 横に切れている文（`overflow` が見えない器で `scrollWidth > clientWidth`）のうち、
 * 「省略記号で切っていない」または「自分か先祖の title が全文を含まない」ものを集める。
 * title は **全文を含む**ことまで見る（別の文の title を先祖から借りただけのものを通さない）。
 */
async function silentCuts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (cs.overflowX === 'visible' || el.clientWidth === 0) continue;
      if (el.scrollWidth <= el.clientWidth + 1) continue;
      if (el.children.length > 3) continue;
      const text = (el.textContent ?? '').trim();
      if (text === '') continue;
      let titled = false;
      for (let t: HTMLElement | null = el, i = 0; t !== null && i < 4; t = t.parentElement, i += 1) {
        const title = t.getAttribute('title') ?? t.getAttribute('aria-label') ?? '';
        if (title.includes(text)) {
          titled = true;
          break;
        }
      }
      const ellipsis = cs.textOverflow === 'ellipsis';
      if (!ellipsis || !titled) {
        const id = el.getAttribute('data-testid') ?? String(el.className);
        out.push(
          `${id}: 「${text.slice(0, 24)}」 省略記号=${String(ellipsis)} 全文のtitle=${String(titled)}`,
        );
      }
    }
    return out;
  });
}

function overlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    b.x < a.x + a.width - 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    b.y < a.y + a.height - 0.5
  );
}

test.describe('B140 — 実データの写しで、切れと重なりを実寸で見る', () => {
  test.skip(
    !existsSync(canonicalPath),
    `実データが無い (${canonicalPath})。DERLE_TMAP_DIR で置き場を指定する`,
  );

  for (const [width, height] of SIZES) {
    test(`${String(width)}×${String(height)}: 時刻レールの 2 つの文が重ならず、切れた文は省略記号と全文の title を持つ`, async () => {
      test.setTimeout(180_000);
      const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-b140-'));
      const workingCopy = join(workDir, REAL_DATA_FILE);
      copyFileSync(canonicalPath, workingCopy);
      const { app, page } = await launchApp();
      try {
        await setWindow(app, page, width, height);
        expect(await loadProject(page, workingCopy)).toBe('loaded');
        await jumpToYear(page, 3000);

        // --- 何も選んでいない画面 ---------------------------------------------
        expect.soft(await silentCuts(page), '起動直後の画面で黙って切れている文').toEqual([]);

        // --- 右パネルの幅: 広い窓だけ広げ、地物一覧の種別が切れない -------------
        // 列幅の真実源は CSS の変数 1 つ（実寸は端数・スクロール条で ±数 px 動くので変数を読む）。
        const sidebarVar = await page.evaluate(() =>
          getComputedStyle(document.querySelector('.app-shell')!).getPropertyValue('--shell-sidebar-w').trim(),
        );
        expect(sidebarVar).toBe(width >= 1500 ? '340px' : '280px');
        if (width >= 1500) {
          const kindCuts = await page
            .locator('.ledger__kind')
            .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).length);
          expect(kindCuts, '1600 幅では種別の文字が切れない').toBe(0);
        }

        // --- 集約地物の下位領域（アアウェン州）を 1200 年に選ぶ ----------------
        await page.getByTestId('unified-list-filter').fill('アアウェン州');
        await page.locator('[data-testid^="feature-list-item-"]').last().click();
        await leaveViewMode(page);
        await jumpToYear(page, 1200);
        await expect(page.getByTestId('anchor-lane-empty')).toHaveAttribute('data-kind', 'only-origin');
        await expect(page.getByTestId('anchor-lane-owner')).toBeVisible();
        await page.waitForTimeout(300);

        const empty = (await page.getByTestId('anchor-lane-empty').boundingBox())!;
        const owner = (await page.getByTestId('anchor-lane-owner').boundingBox())!;
        expect(overlap(empty, owner), `レールの 2 つの文が重なっている ${JSON.stringify({ empty, owner })}`).toBe(
          false,
        );
        // 2 つの文の外側がレーンの中に収まる（はみ出して隣の行へ重ならない）。
        const lane = (await page.getByTestId('rail-lane').boundingBox())!;
        for (const b of [empty, owner]) {
          expect(b.x).toBeGreaterThanOrEqual(lane.x - 1);
          expect(b.x + b.width).toBeLessThanOrEqual(lane.x + lane.width + 1);
        }

        expect.soft(await silentCuts(page), '選んだ画面で黙って切れている文').toEqual([]);
      } finally {
        await app.close();
        rmSync(workDir, { recursive: true, force: true });
      }
    });
  }
});

test.describe('B140 — 重なりの板で、名前を語の途中で折らない', () => {
  test('800×600: 長い名前の 2 件の組は、「／」の所でだけ折り返す', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticAggregateMove(page);
      await jumpToYear(page, 1000);
      await leaveViewMode(page);

      // 州 C と隣の国の名前を長くする（実データの「デーレ共和国領海03」と同じ型）。
      const rename = async (id: string, was: string, name: string): Promise<void> => {
        await page.getByTestId('unified-list-filter').fill(was);
        await page.getByTestId(`feature-list-item-${id}`).click();
        const input = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
        await input.fill(name);
        await page.getByTestId('save-button').click();
        await page.getByTestId('unified-list-filter').fill(name);
        await expect(page.getByTestId(`feature-list-item-${id}`)).toBeVisible();
      };
      await rename(IDS.stateC, '州C', '北の海に面した大きな州ケン');
      await rename(IDS.neighbour, '隣の国', '東の山脈の隣国ラヴィエンド');

      await page.getByTestId('unified-list-filter').fill('');
      // 集約地物を一覧から選び、［動かす］で州の帯を引く。
      await page.getByTestId(`feature-list-item-${IDS.federation}`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(IDS.federation);
      const tool = page.getByTestId('tool-edit.move');
      await tool.click();
      await expect(tool).toHaveAttribute('aria-pressed', 'true');
      const point: WorldPos = { lon: -10, lat: 10 };
      const at = await worldToClient(page, point);
      const to = await worldToClient(page, { lon: point.lon + 26, lat: point.lat + 6 });
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();

      const dialog = page.getByTestId('conflict-dialog');
      await expect(dialog).toBeVisible();
      // 板は既定の窓で出し、そのまま 800×600 へ縮める（地図の座標は既定の窓で合わせてある）。
      await setWindow(app, page, 800, 600);
      const broken = await page.getByTestId('conflict-row-features').evaluateAll((rows) => {
        const out: string[] = [];
        for (const row of rows) {
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
            const text = (n.textContent ?? '').trim();
            // 名前の文字（「／」だけ・空は数えない）。
            if (text.length < 4) continue;
            const range = document.createRange();
            range.selectNodeContents(n);
            if (range.getClientRects().length > 1) out.push(text);
          }
        }
        return out;
      });
      expect(broken, '名前が語の途中で折れている').toEqual([]);
    } finally {
      await app.close();
    }
  });
});
