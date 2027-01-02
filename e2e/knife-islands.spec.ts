// 飛び地のある国の分割（B69・B937）を、画面の操作で見る。分けられない線は［分断線を確定］で断ること、飛び地だけを通る線、
// 引き継ぎ先を選ぶ画面の飛び地の一覧、行き先を変えたときの地図の下見。
//
// 国は、本土・大きい飛び地・小さい飛び地 5 つ。緯度 0 の線は本土と大きい飛び地だけを通る。

import { expect, test, type Locator, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { ISLAND_PLACE } from '../src/domain/knife/islands';
import { SPLIT_REJECT_TEXT } from '../src/domain/knife/messages';
import { createShape } from '../src/domain/ring';
import {
  enterEditMode,
  jumpToYear,
  launchApp,
  leafReport,
  loadProject,
  returnToViewMode,
  worldToClient,
  type LonLat,
  clickWorld,
} from './helpers';
import { writeProjectFile } from './fixtures/project-file';

const LANDS = [
  leafTile('main', -60, -20, 50, 50),
  leafTile('large', 10, -20, 30, 50),
  ...[0, 1, 2, 3, 4].map((i) => leafTile(`small${String(i)}`, -60 + 20 * i, -60, 10 - i, 10)),
];

function writeProject(): string {
  const shape = createShape(LANDS.flatMap(({ feature }) => (feature.kind === 'leaf' ? feature.shape.rings : [])));
  const base = leafTile('A', 0, 0, 1, 1).feature;
  if (base.kind !== 'leaf') throw new Error('末端地物でない');
  const histories = [history('A', [{ year: 1000, features: [{ ...base, shape }], vertices: LANDS.flatMap(({ vertices }) => vertices) }])];
  return writeProjectFile('islands.gimoza', { histories });
}

/** 国を読み込み、分割ツールで本土を対象に選んで `line` を描く。 */
async function drawCut(page: Page, line: readonly LonLat[]): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await loadProject(page, writeProject())).toBe('loaded');
  await jumpToYear(page, 1000);
  await enterEditMode(page);
  await page.getByTestId('tool-edit.knife').click();
  await clickWorld(page, [-35, 10]);
  for (const point of line) await clickWorld(page, point);
  await expect(page.getByTestId('knife-cut-count')).toHaveText(String(line.length));
}

/** 地図のキャンバスの、`points` の色（RGB）。上に開いている画面の影は入らない。 */
async function mapColors(page: Page, points: readonly LonLat[]): Promise<number[][]> {
  const at = await Promise.all(points.map(([lon, lat]) => worldToClient(page, { lon, lat })));
  return page.getByTestId('map-canvas-mount').locator('canvas').first().evaluate((el, clients) => {
    const canvas = el as HTMLCanvasElement;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext('2d')!;
    return clients.map(({ x, y }) => Array.from(ctx.getImageData(
      Math.round(((x - rect.left) * canvas.width) / rect.width),
      Math.round(((y - rect.top) * canvas.height) / rect.height),
      1,
      1,
    ).data).slice(0, 3));
  }, at);
}

/** 部品の全体が窓の中にあり、真ん中を押すとその部品に当たるか。 */
const isReachable = (part: Locator): Promise<boolean> =>
  part.evaluate((el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return left >= 0 && top >= 0 && right <= window.innerWidth && bottom <= window.innerHeight &&
      el.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
  });

async function withApp(body: (page: Page) => Promise<void>): Promise<void> {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await body(page);
  } finally {
    await app.close();
  }
}

test('本土を通り抜けて飛び地の中で折り返す線は、確定を押した所で断られ、続きを描けば進める', async () => {
  await withApp(async (page) => {
    await drawCut(page, [[-70, 0], [25, 0], [0, 0]]);
    await page.getByTestId('knife-confirm-cut').click();
    await expect(page.getByTestId('option-bar-next-step')).toContainText(SPLIT_REJECT_TEXT.chordEmptiesSide);
    await expect(page.getByTestId('knife-inheritor-dialog')).toHaveCount(0);
    await expect(page.getByTestId('knife-cut-count')).toHaveText('3');
    await page.screenshot({ path: test.info().outputPath('refused.png') });

    // 押しても何も起きない場所をクリックし、ボタンからフォーカスを外してから 1 点戻す。
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect(page.getByTestId('knife-cut-count')).toHaveText('2');
    await clickWorld(page, [60, 0]);
    await page.getByTestId('knife-confirm-cut').click();
    await expect(page.getByTestId('knife-inheritor-dialog')).toBeVisible();
  });
});

test('本土と飛び地の間だけを通る線を断る文は、帯で切れても全文を地図に出す（B1333）', async () => {
  await withApp(async (page) => {
    await drawCut(page, [[0, -30], [0, 40]]);
    await page.getByTestId('knife-confirm-cut').click();
    const text = page.locator('.option-bar__next-text');
    const notice = page.getByTestId('clipped-notice');
    await expect(text).toHaveText(SPLIT_REJECT_TEXT.doesNotPierce);
    await expect(page.getByTestId('knife-inheritor-dialog')).toHaveCount(0);
    for (const width of [800, 1280, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      const dimensions = await text.evaluate(el => ({ available: el.clientWidth, required: el.scrollWidth }));
      await test.info().attach(`B1333-${String(width)}px`, {
        body: JSON.stringify(dimensions), contentType: 'application/json',
      });
      if (dimensions.required > dimensions.available) {
        await expect(notice).toBeVisible();
        await expect(notice).toHaveText(SPLIT_REJECT_TEXT.doesNotPierce);
        expect(await notice.evaluate(el => {
          const r = el.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(el);
          const t = range.getBoundingClientRect();
          return t.left >= r.left && t.right <= r.right && t.top >= r.top && t.bottom <= r.bottom;
        })).toBe(true);
      } else {
        await expect(notice).toHaveCount(0);
      }
    }
  });
});

test('飛び地だけを通る線では、本土は割れずに行き先の一覧に出て、元の地物に残る', async () => {
  await withApp(async (page) => {
    await drawCut(page, [[0, 0], [60, 0]]);
    await page.getByTestId('knife-confirm-cut').click();
    await expect(page.getByTestId('knife-inheritor-dialog')).toBeVisible();
    // いちばん大きい 1 番が本土。線が通っていないので、分割は選べない。
    await expect(page.locator('li[data-testid^="knife-island-"]')).toHaveCount(6);
    await expect(page.getByTestId(`knife-island-0-${ISLAND_PLACE.Cut}`)).toHaveCount(0);
    await expect(page.getByTestId(`knife-island-0-${ISLAND_PLACE.Keep}`)).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: test.info().outputPath('island-only.png') });

    await page.getByTestId('knife-confirm-inheritor').click();
    await expect(page.getByTestId('add-property-form')).toBeVisible();
    await page.getByTestId('add-save').click();
    // 線の南側だけが、国 A の土地でなくなる。
    const inside = async (): Promise<readonly boolean[]> =>
      (await leafReport(page, {
        ids: ['A'],
        probes: [{ lon: -35, lat: 10 }, { lon: -35, lat: -10 }, { lon: 25, lat: 10 }, { lon: 25, lat: -10 }],
      })).probeOwners.map((owner) => owner === 'A');
    await expect.poll(inside).toEqual([true, true, true, false]);
    // 南側をクリックすると、国 A でない地物が選ばれる。
    await returnToViewMode(page);
    await clickWorld(page, [25, -10]);
    await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
    await expect(page.getByTestId('app-active-feature')).not.toHaveText('A');
  });
});

test('飛び地の行き先を変えると、地図の下見がその場で変わる。800×600 でも一覧を送れて、確定のボタンが押せる', async () => {
  await withApp(async (page) => {
    await drawCut(page, [[-70, 0], [60, 0]]);
    await page.getByTestId('knife-confirm-cut').click();
    const dialog = page.getByTestId('knife-inheritor-dialog');
    await expect(dialog).toBeVisible();

    // 本土の北と南、大きい飛び地の北と南について、地図の色からどちらの地物に入るかを確認する。
    const sides = async (): Promise<string> => {
      const [north, south, ...island] = (await mapColors(page, [[-53, 23], [-53, -13], [13, 23], [13, -13]])).map(String);
      if (north === south) return '本土が塗り分けられていない';
      return island.map((color) => (color === north ? '北' : color === south ? '南' : color)).join('');
    };
    const place = (to: string): Locator => page.getByTestId(`knife-island-0-${to}`);
    await expect.poll(sides).toBe('北南');
    // 広い北側が元の地物として残る。
    for (const [to, expected] of [[ISLAND_PLACE.Keep, '北北'], [ISLAND_PLACE.New, '南南'], [ISLAND_PLACE.Cut, '北南']] as const) {
      await place(to).click();
      await expect(place(to)).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(sides).toBe(expected);
    }

    // 選択中の飛び地の輪郭だけが赤い。点は、大きい飛び地と、いちばん大きい小さな飛び地の西の辺の途中。
    const redOutlines = async (): Promise<boolean[]> =>
      (await mapColors(page, [[10, 23], [-60, -53]])).map(([r, g, b]) => r! > 180 && g! < 60 && b! < 60);
    await place(ISLAND_PLACE.Cut).hover();
    await expect.poll(redOutlines).toEqual([true, false]);
    await page.screenshot({ path: test.info().outputPath('large-island.png') });
    await page.getByTestId(`knife-island-1-${ISLAND_PLACE.Keep}`).hover();
    await expect.poll(redOutlines).toEqual([false, true]);

    await page.setViewportSize({ width: 800, height: 600 });
    const confirm = page.getByTestId('knife-confirm-inheritor');
    await expect.poll(() => isReachable(confirm)).toBe(true);
    expect(await dialog.evaluate((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return left >= 0 && top >= 0 && right <= window.innerWidth && bottom <= window.innerHeight && el.scrollWidth <= el.clientWidth;
    })).toBe(true);
    const list = page.getByTestId('knife-islands').locator('ul');
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    const last = page.getByTestId(`knife-island-5-${ISLAND_PLACE.New}`);
    // 確定ボタンの欄は画面の下に重なったまま残るため、中央までスクロールする。
    await last.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await isReachable(last)).toBe(true);
    await last.click();
    await expect(last).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: test.info().outputPath('800x600.png') });
    expect(await isReachable(confirm)).toBe(true);
    await confirm.click();
    await expect(page.getByTestId('add-property-form')).toBeVisible();
  });
});

test('閉じた線で囲んだ島だけを新しい地物に入れ、空の片を断り、別の島も移して保存できる（B69）', async () => {
  await withApp(async (page) => {
    const loop = [[-1, -30], [50, -30], [50, 40], [-1, 40]] as const;
    await drawCut(page, loop);
    await clickWorld(page, loop[0]);
    await expect(page.getByTestId('knife-cut-count')).toHaveText('4');
    await page.getByTestId('knife-confirm-cut').click();
    const dialog = page.getByTestId('knife-inheritor-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.locator('li[data-testid^="knife-island-"]')).toHaveCount(7);
    const place = (index: number, to: string) => page.getByTestId(`knife-island-${String(index)}-${to}`);
    await expect(place(1, ISLAND_PLACE.New)).toHaveAttribute('aria-pressed', 'true');
    await place(1, ISLAND_PLACE.Keep).click();
    await expect(page.getByTestId('knife-inheritor-refusal')).toBeVisible();
    await page.getByTestId('knife-confirm-inheritor').click();
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    await place(1, ISLAND_PLACE.New).click();
    await expect(page.getByTestId('knife-inheritor-refusal')).toHaveCount(0);
    await place(2, ISLAND_PLACE.New).click();
    await page.getByTestId('knife-confirm-inheritor').click();
    await expect(page.getByTestId('add-property-form')).toBeVisible();
    await page.getByTestId('add-name').fill('閉じた線の新しい地物');
    await page.getByTestId('add-save').click();
    await expect.poll(async () => {
      const report = await leafReport(page, {
        ids: ['A'], names: ['閉じた線の新しい地物'],
        probes: [{ lon: -35, lat: 10 }, { lon: 25, lat: 10 }, { lon: -55, lat: -55 }, { lon: -35, lat: -55 }],
      });
      const created = report.entries.find(({ name }) => name === '閉じた線の新しい地物')?.id;
      return report.probeOwners.map((owner) => owner === 'A' ? 'A'
        : created !== undefined && owner === created ? 'new' : null);
    }).toEqual(['A', 'new', 'new', 'A']);
  });
});

test('閉じた線に触れた大きい島は行き先を選べず、離れた島だけを移せる（B69）', async () => {
  await withApp(async (page) => {
    const loop = [[-70, -30], [20, -30], [20, 40], [-70, 40]] as const;
    await drawCut(page, loop);
    await clickWorld(page, loop[0]);
    await expect(page.getByTestId('knife-cut-count')).toHaveText('4');
    await page.getByTestId('knife-confirm-cut').click();
    await expect(page.getByTestId('knife-inheritor-dialog')).toBeVisible();
    const rows = page.locator('li[data-testid^="knife-island-"]');
    // 本土と南の5つの島は切られない。大きい飛び地は分断線が通るので並ばない。
    await expect(rows).toHaveCount(6);
    const place = (i: number, to: string) => page.getByTestId(`knife-island-${String(i)}-${to}`);
    await expect(page.getByTestId('knife-choose-0')).toHaveAttribute('aria-pressed', 'true');
    await expect(place(0, ISLAND_PLACE.Keep)).toHaveAttribute('aria-pressed', 'true');
    await expect(place(1, ISLAND_PLACE.New)).toHaveAttribute('aria-pressed', 'true');
    await place(1, ISLAND_PLACE.Keep).click();
    await page.getByTestId('knife-confirm-inheritor').click();
    await expect(page.getByTestId('add-property-form')).toBeVisible();
    await page.getByTestId('add-name').fill('外側');
    await page.getByTestId('add-save').click();
    await expect.poll(async () => {
      const report = await leafReport(page, {
        ids: ['A'], names: ['外側'],
        probes: [{lon:-35,lat:10},{lon:15,lat:10},{lon:25,lat:10},{lon:-55,lat:-55},{lon:-35,lat:-55}],
      });
      const created = report.entries.find(({name})=>name==='外側')?.id;
      return report.probeOwners.map(owner=>owner==='A'?'A':created!==undefined&&owner===created?'new':null);
    }).toEqual(['A','A','new','A','new']);
  });
});
