// 穴・飛び地・穴あけ・共有頂点・ツールの対象の強調を、実際の画面で撮って目で確かめるための実行台本。成果物は画像で、
// 途中で詰まったら記録して先へ進む。
//
// 当たり判定は穴を通り抜けるので、面を選ぶときは塗られた所をクリックする。面を選んだあとのクリックは当たり判定に
// よらないので、面の外に頂点を置くことも、穴の内側をクリックして穴を消すこともできる。

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect, type Locator, type Page } from '@playwright/test';

import {
  armVertexTool,
  armAddAreaTool,
  commitFace,
  confirmRingDeleteIfAsked,
  enterEditMode,
  launchApp,
  listedFeatureCount,
  openDepthOptions,
  placeVertices,
  committedVertices,
  worldToClient,
  armToolUnselected,
  clearSelection,
  TOOLS_TAKING_SELECTION,
  textOf,
  activeFeature,
  activeVertex,
  jumpToYear,
  openDisplayFilter,
  vertexHandlePositions,
  squareCorners,
} from '../helpers';
import { placeSquareScene, assertClickable, type SceneBox, fitHalf } from '../__bughunt__/scene-layout';
import { APP_STRINGS } from '../../src/ui/shell/strings';
import { drawnFeatureCount, handleCount, screenToWorld, waitForE2EHook } from '../map-observations';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const shotDir = resolve(projectRoot, 'screenshots', '__visual__');
mkdirSync(shotDir, { recursive: true });

interface Note {
  readonly kind: string;
  readonly detail: string;
}
const notes: Note[] = [];
function record(kind: string, detail: string): void {
  notes.push({ kind, detail });
  console.log(`VISUALA:${kind}: ${detail}`);
}

async function shot(page: Page, name: string): Promise<void> {
  try {
    await page.screenshot({ path: resolve(shotDir, `${name}.png`) });
  } catch (e) {
    record('screenshot-fail', `${name}: ${String(e)}`);
  }
}

async function shotClip(
  page: Page,
  name: string,
  clip: { x: number; y: number; width: number; height: number },
): Promise<Buffer | null> {
  try {
    return await page.screenshot({ path: resolve(shotDir, `${name}.png`), clip });
  } catch (e) {
    record('screenshot-fail', `${name}: ${String(e)}`);
    return null;
  }
}

function attachListeners(page: Page): void {
  page.on('console', (msg) => {
    const text = msg.text();
    if (text.startsWith('VISUALA')) return;
    if (msg.type() === 'error') record('console.error', text);
  });
  page.on('pageerror', (err) => record('pageerror', `${err.name}: ${err.message}`));
  page.on('crash', () => record('page.crash', 'renderer crashed'));
}

async function showListTab(page: Page): Promise<void> {
  const tab = page.getByTestId('sidebar-tab-list');
  if (await tab.isVisible().catch(() => false)) await tab.click().catch(() => undefined);
  const current = page.getByTestId('list-mode-current');
  if (await current.isVisible().catch(() => false)) await current.click().catch(() => undefined);
}
async function featureListCount(page: Page): Promise<number> {
  await showListTab(page);
  return listedFeatureCount(page);
}

async function armEditTool(page: Page, tool: string): Promise<boolean> {
  await enterEditMode(page);
  const btn = page.getByTestId(`tool-edit.${tool}`);
  if (!(await btn.isVisible().catch(() => false))) {
    record('edit-tool-missing', `tool-edit.${tool} not visible`);
    return false;
  }
  if ((await btn.getAttribute('aria-pressed')) !== 'true') {
    if (TOOLS_TAKING_SELECTION.includes(`edit.${tool}`)) await armToolUnselected(page, `edit.${tool}`);
    else await btn.click();
  }
  return (await btn.getAttribute('aria-pressed')) === 'true';
}

async function commitFaceAt(
  page: Page,
  corners: ReadonlyArray<readonly [number, number]>,
): Promise<string> {
  await armAddAreaTool(page);
  await placeVertices(page, corners);
  const complete = page.getByTestId('add-complete');
  await expect(complete).toBeEnabled();
  await complete.click();
  await page.getByTestId('add-save').click();
  try {
    await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/, { timeout: 8000 });
  } catch {
    record('add-no-selection', 'active-feature empty after add commit');
  }
  return activeFeature(page);
}

// 画面座標と世界座標の変換を、描画の逆変換から測る。
interface Affine {
  lonAt(x: number): number;
  latAt(y: number): number;
  xAt(lon: number): number;
  yAt(lat: number): number;
  readonly lonPerPx: number;
  readonly latPerPx: number;
}

async function measureAffine(page: Page, x0: number, y0: number): Promise<Affine> {
  const a = await screenToWorld(page, x0, y0);
  const b = await screenToWorld(page, x0 + 200, y0);
  const c = await screenToWorld(page, x0, y0 + 200);
  const lonPerPx = (b.lon - a.lon) / 200;
  const latPerPx = (c.lat - a.lat) / 200;
  record(
    'affine',
    `origin=(${x0},${y0}) world=(${a.lon.toFixed(3)},${a.lat.toFixed(3)}) ` +
      `lonPerPx=${lonPerPx.toFixed(4)} latPerPx=${latPerPx.toFixed(4)} ` +
      `crossLat=${(b.lat - a.lat).toFixed(4)} crossLon=${(c.lon - a.lon).toFixed(4)}`,
  );
  return {
    lonAt: (x) => a.lon + (x - x0) * lonPerPx,
    latAt: (y) => a.lat + (y - y0) * latPerPx,
    xAt: (lon) => Math.round(x0 + (lon - a.lon) / lonPerPx),
    yAt: (lat) => Math.round(y0 + (lat - a.lat) / latPerPx),
    lonPerPx,
    latPerPx,
  };
}

/** 地図の画像のうち、点の周りにある琥珀色（共有頂点）の画素を数える。 */
async function sampleHandleColors(
  page: Page,
  x: number,
  y: number,
  radius: number,
): Promise<string> {
  return page.evaluate(
    ([cx, cy, r]: readonly [number, number, number]) => {
      const mount = document.querySelector('[data-testid="map-canvas-mount"]');
      const canvas = mount?.querySelector('canvas') as HTMLCanvasElement | null;
      if (canvas === null) return 'no-canvas';
      const rect = canvas.getBoundingClientRect();
      const sx = canvas.width / rect.width;
      const sy = canvas.height / rect.height;
      const px = Math.round((cx - rect.left) * sx);
      const py = Math.round((cy - rect.top) * sy);
      const half = Math.round(r * sx);
      const ctx = canvas.getContext('2d');
      if (ctx === null) return 'no-2d-context';
      let data: ImageData;
      try {
        data = ctx.getImageData(px - half, py - half, half * 2, half * 2);
      } catch (e) {
        return `getImageData-failed: ${String(e)}`;
      }
      let amber = 0;
      let white = 0;
      let blue = 0;
      const counts = new Map<string, number>();
      for (let i = 0; i < data.data.length; i += 4) {
        const rr = data.data[i]!;
        const gg = data.data[i + 1]!;
        const bb = data.data[i + 2]!;
        const key = `${rr},${gg},${bb}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (Math.abs(rr - 255) < 24 && Math.abs(gg - 213) < 24 && Math.abs(bb - 74) < 40) amber += 1;
        else if (rr > 240 && gg > 240 && bb > 240) white += 1;
        else if (Math.abs(rr - 10) < 40 && Math.abs(gg - 102) < 40 && Math.abs(bb - 194) < 50) blue += 1;
      }
      const top = [...counts.entries()].sort((p, q) => q[1] - p[1]).slice(0, 4);
      return `amber=${amber} white=${white} blueStroke=${blue} top=${JSON.stringify(top)}`;
    },
    [x, y, radius] as const,
  );
}

// 地図の canvas は、file:// の背景画像のせいで `getImageData` が拒まれることがある。画素で合否を決める検査では、
// その矩形のスクリーンショットを撮り、`data:` の URL から読み直して測る。
interface Clip {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function clipAround(x: number, y: number, size: number): Clip {
  return {
    x: Math.round(x - size / 2),
    y: Math.round(y - size / 2),
    width: size,
    height: size,
  };
}

async function meanRgb(page: Page, clip: Clip): Promise<Rgb> {
  const buf = await page.screenshot({ clip });
  const decoded = await page.evaluate(async (data: string) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    if (ctx === null) return null;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    let r = 0;
    let g = 0;
    let b = 0;
    const n = px.length / 4;
    for (let i = 0; i < px.length; i += 4) {
      r += px[i] ?? 0;
      g += px[i + 1] ?? 0;
      b += px[i + 2] ?? 0;
    }
    return { r: r / n, g: g / n, b: b / n };
  }, buf.toString('base64'));
  if (decoded === null) throw new Error('meanRgb: no 2d context for the decode canvas');
  return decoded;
}

/**
 * 対象の面の強調は琥珀色の半透明を重ねるので、赤が上がって青が下がる。`r - b` をその強さとして使う。値は下の色に
 * よって変わるので、同じ矩形を強調の有無で比べる。
 */
function amberScore(c: Rgb): number {
  return c.r - c.b;
}

async function probeAmber(page: Page, x: number, y: number, size: number): Promise<number> {
  return amberScore(await meanRgb(page, clipAround(x, y, size)));
}

async function drawnFeatureIds(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => {
    const e2e = (window as unknown as {
      __E2E__?: { getDrawnFeatureFills: () => Record<string, string> };
    }).__E2E__;
    return e2e === undefined ? [] : Object.keys(e2e.getDrawnFeatureFills());
  });
}

/** ナイフの段階（`data-flow`）。ツールが画面に無ければ空文字。 */
async function knifeFlow(page: Page): Promise<string> {
  const tool = page.getByTestId('knife-tool');
  if ((await tool.count()) === 0) return '';
  return (await tool.getAttribute('data-flow')) ?? '';
}

/**
 * ツールバーを触る前に、開いているツールチップを閉じる。ボタンはクリックのあとも焦点を持ち、ツールチップは
 * 焦点でも開くので、隣のボタンを覆ってクリックを受け取ってしまう。
 */
async function dismissTooltips(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const b = await page.getByTestId('map-input-layer').boundingBox();
  if (b !== null) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.locator('[data-testid="tooltip-bubble"]:not([hidden])')).toHaveCount(0);
}

/** キャンセルのボタンと Escape のどちらでもツールの選択が外れ、同じボタンでまた選べることを確かめる。 */
async function assertCancelReArms(
  page: Page,
  tool: string,
  chromeTestId: string,
  cancelTestId: string | null,
): Promise<void> {
  const button = page.getByTestId(`tool-edit.${tool}`);
  const chrome = page.getByTestId(chromeTestId);

  await clearSelection(page);
  await dismissTooltips(page);
  await expect(button).toBeVisible();
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(chrome).toBeVisible();

  if (cancelTestId !== null) {
    await page.getByTestId(cancelTestId).click();
    await page.waitForTimeout(250);
    const goneByButton = (await chrome.count()) === 0;
    const pressedByButton = (await button.getAttribute('aria-pressed')) === 'true';
    record(
      `${tool}-cancel-button`,
      `chrome gone=${goneByButton} toolbar aria-pressed=${pressedByButton}`,
    );
    expect(goneByButton, `${cancelTestId} must drop the ${tool} chrome`).toBe(true);
    expect(pressedByButton, `${cancelTestId} must release tool-edit.${tool}`).toBe(false);

    await dismissTooltips(page);
    await button.click();
    await page.waitForTimeout(250);
    const revivedByButton = (await chrome.count()) > 0;
    record(`${tool}-rearm-button`, `same-button re-press revived=${revivedByButton}`);
    expect(
      revivedByButton,
      `pressing tool-edit.${tool} again after キャンセル must RE-ARM it`,
    ).toBe(true);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }

  // Escape は 1 回で 1 段だけ戻るので、何回でツールが外れるかは、そのときの選択で変わる。上限を決めて、その中で
  // 外れることを見る（上限が無いと、同じ段をくり返していても気づけない）。
  const escapesUsed = await pressEscapeUntilDisarmed(page, button);
  record(`${tool}-cancel-escape`, `Escape ${escapesUsed} 回で降りた`);
  expect(await chrome.count(), `Escape で ${tool} の器が残った`).toBe(0);

  await dismissTooltips(page);
  await button.click();
  await page.waitForTimeout(250);
  const revivedByEsc = (await chrome.count()) > 0;
  record(`${tool}-rearm-escape`, `same-button re-press after Escape revived=${revivedByEsc}`);
  expect(revivedByEsc, `pressing tool-edit.${tool} again after Escape must RE-ARM it`).toBe(true);

  await pressEscapeUntilDisarmed(page, button);
  await expect(button).toHaveAttribute('aria-pressed', 'false');
}

/** ツールの選択が外れるまで Escape を押し、押した回数を返す。`limit` 回で外れなければ失敗させる。 */
async function pressEscapeUntilDisarmed(
  page: Page,
  button: Locator,
  limit = 6,
): Promise<number> {
  for (let i = 1; i <= limit; i += 1) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    if ((await button.getAttribute('aria-pressed')) !== 'true') return i;
  }
  throw new Error(`Escape を ${limit} 回押しても道具が降りない（§D.4.1 の階段が輪になっている）`);
}

test.describe('VISUAL-A — FR-22 / FR-24 穴・飛び地', () => {
  test('A1 穴を追加 / A2 飛び地を追加 / A3 リング削除', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const inputLayer = page.getByTestId('map-input-layer');
      const raw = await inputLayer.boundingBox();
      expect(raw).not.toBeNull();
      const box: SceneBox = raw!;
      record('map-box', JSON.stringify(box));

      // 飛び地を置く余地を左に残すため、面を右に寄せる。大きさは地図に収まる値まで縮める。
      const half = fitHalf(box, 120, { avoidTopChrome: true, min: 70, name: 'ring-face' });
      const scene = placeSquareScene(box, {
        fx: 0.6,
        fy: 0.45,
        half,
        avoidTopChrome: true,
        name: 'ring-face',
      });
      const { cx, cy } = scene;

      const aff = await measureAffine(page, cx, cy);

      const faceCorners: ReadonlyArray<readonly [number, number]> = squareCorners(cx, cy, half);
      record(
        'scene',
        `cx=${cx} cy=${cy} half=${half} ` +
          `faceLon=[${aff.lonAt(cx - half).toFixed(2)}, ${aff.lonAt(cx + half).toFixed(2)}] ` +
          `faceLat=[${aff.latAt(cy + half).toFixed(2)}, ${aff.latAt(cy - half).toFixed(2)}]`,
      );
      assertClickable(box, faceCorners, { avoidTopChrome: true, name: 'ring-face-corners' });

      const faceId = await commitFaceAt(page, faceCorners);
      record('face-committed', `faceId="${faceId}"`);

      // solid は面の中で穴より上、holeIn は穴の真ん中、enclaveIn は面から離れた飛び地の真ん中。
      const solid: readonly [number, number] = [cx, cy - 90];
      const holeIn: readonly [number, number] = [cx, cy];
      const holeCorners: ReadonlyArray<readonly [number, number]> = squareCorners(cx, cy, 55);
      const enclaveIn: readonly [number, number] = [cx - half - 110, cy];
      const enclaveCorners: ReadonlyArray<readonly [number, number]> = [
        [cx - half - 60, cy - 60],
        [cx - half - 160, cy - 60],
        [cx - half - 160, cy + 60],
        [cx - half - 60, cy + 60],
      ];
      assertClickable(box, [solid, holeIn, enclaveIn], {
        avoidTopChrome: true,
        name: 'ring-spots',
      });
      assertClickable(box, holeCorners, { avoidTopChrome: true, name: 'hole-corners' });
      assertClickable(box, enclaveCorners, { avoidTopChrome: true, name: 'enclave-corners' });

      const flowOf = async (): Promise<string> =>
        (await page.getByTestId('ring-edit-tool').getAttribute('data-flow')) ?? '';
      const clickAt = async ([px, py]: readonly [number, number]): Promise<void> => {
        await page.mouse.click(px, py);
        await page.waitForTimeout(120);
      };
      const dismissConflict = async (label: string): Promise<void> => {
        if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
          record('conflict-modal', `${label} surfaced the conflict modal`);
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
          await page.waitForTimeout(200);
        }
      };

      // A1: 既存の地物へ穴を追加する。
      const armedRing = await armEditTool(page, 'ring');
      record('ring-armed', `tool-edit.ring pressed=${armedRing}`);
      await expect(page.getByTestId('ring-edit-tool')).toBeVisible();
      record('ring-guide', await textOf(page, 'ring-edit-guide'));
      // グリッド吸着のチェックは、下書きを始める前から設定どおりに表示される。
      const gridSnap = page.getByTestId('ring-edit-gridsnap');
      await gridSnap.click();
      await page.waitForTimeout(150);
      const snapCheckedNoDraft = await gridSnap.isChecked();
      record('gridsnap-before-draft', `checked=${snapCheckedNoDraft} (no draft yet)`);
      expect(snapCheckedNoDraft).toBe(true);
      await gridSnap.click(); // 以降のクリックを格子に吸着させない
      await page.waitForTimeout(150);
      expect(await gridSnap.isChecked()).toBe(false);
      await shot(page, 'a-01-hole-before');

      // 1 回目のクリックは対象の面を選ぶだけで、頂点を置かない。
      await clickAt(solid);
      record(
        'hole-target',
        `flow=${await flowOf()} vertex-count=${await textOf(page, 'ring-edit-vertex-count')} ` +
          `active-feature="${await activeFeature(page)}" ` +
          `guide="${await textOf(page, 'ring-edit-guide')}"`,
      );
      expect(await flowOf()).toBe('drafting');
      expect(await textOf(page, 'ring-edit-vertex-count')).toBe('0');

      // 面の中に 4 点を打つと、穴になる。
      for (const c of holeCorners) await clickAt(c);
      record(
        'hole-draft',
        `vertex-count=${await textOf(page, 'ring-edit-vertex-count')} flow=${await flowOf()}`,
      );
      expect(await textOf(page, 'ring-edit-vertex-count')).toBe('4');
      await shot(page, 'a-02-hole-draft');

      const confirmRing = page.getByTestId('ring-edit-confirm');
      record('hole-confirm-enabled', String(await confirmRing.isEnabled()));
      expect(await confirmRing.isEnabled()).toBe(true);
      await confirmRing.click();
      await page.waitForTimeout(500);
      await dismissConflict('hole add');
      record(
        'hole-committed',
        `message="${await textOf(page, 'ring-edit-message')}" ` +
          `vertex-count=${await textOf(page, 'ring-edit-vertex-count')} ` +
          `drawn-features=${await drawnFeatureCount(page)}`,
      );
      expect(await textOf(page, 'ring-edit-message')).toBe('');
      await shot(page, 'a-03-hole-after');

      // 当たり判定は穴を通り抜けるので、穴の中では面が見つからず、その旨の文が出る。
      await clickAt(holeIn);
      const holeVoidMessage = await textOf(page, 'ring-edit-message');
      record('hole-void-is-a-miss', `message="${holeVoidMessage}" flow=${await flowOf()}`);
      expect(holeVoidMessage).not.toBe('');
      expect(await flowOf()).toBe('selecting-target');

      // A2: 面の外に頂点を打って、飛び地を追加する。
      await clickAt(solid); // 前の輪郭を確定したので、対象を選び直す
      expect(await flowOf()).toBe('drafting');
      for (const c of enclaveCorners) await clickAt(c);
      record(
        'enclave-draft',
        `vertex-count=${await textOf(page, 'ring-edit-vertex-count')} ` +
          `message="${await textOf(page, 'ring-edit-message')}" ` +
          `active-feature="${await activeFeature(page)}"`,
      );
      expect(await textOf(page, 'ring-edit-vertex-count')).toBe('4');
      await shot(page, 'a-04-enclave-draft');

      const confirmEnclave = page.getByTestId('ring-edit-confirm');
      expect(await confirmEnclave.isEnabled()).toBe(true);
      await confirmEnclave.click();
      await page.waitForTimeout(500);
      await dismissConflict('enclave add');
      const enclaveMessage = await textOf(page, 'ring-edit-message');
      record(
        'enclave-result',
        `message="${enclaveMessage}" ` +
          `vertex-count=${await textOf(page, 'ring-edit-vertex-count')} ` +
          `drawn-features=${await drawnFeatureCount(page)}`,
      );
      expect(enclaveMessage).toBe('');
      await shot(page, 'a-05-enclave-after');

      // A3: 穴と飛び地を消す。
      await page.getByTestId('ring-edit-submode').click();
      await page.waitForTimeout(200);
      record(
        'delete-submode',
        `guide="${await textOf(page, 'ring-edit-guide')}" flow=${await flowOf()}`,
      );
      expect(await flowOf()).toBe('selecting-target');
      const listBeforeDelete = await featureListCount(page);
      await shot(page, 'a-06-ringdelete-before');

      // 塗られた所で面を選んでから、穴の中をクリックする。
      await clickAt(solid);
      expect(await flowOf()).toBe('deleting');
      await clickAt(holeIn);
      await confirmRingDeleteIfAsked(page);
      await page.waitForTimeout(400);
      await dismissConflict('hole delete');
      record(
        'holedelete-result',
        `message="${await textOf(page, 'ring-edit-message')}" ` +
          `feature-list=${await featureListCount(page)} ` +
          `drawn-features=${await drawnFeatureCount(page)}`,
      );
      expect(await textOf(page, 'ring-edit-message')).toBe('');
      // 穴が消えていれば、同じ点のクリックで面が選ばれる。
      await clickAt(holeIn);
      record(
        'holedelete-proof',
        `re-click in the former hole → flow=${await flowOf()} ` +
          `message="${await textOf(page, 'ring-edit-message')}"`,
      );
      expect(await flowOf()).toBe('deleting');
      expect(await textOf(page, 'ring-edit-message')).toBe('');

      // 面はすでに対象なので、飛び地の中をクリックする。
      await clickAt(enclaveIn);
      await confirmRingDeleteIfAsked(page);
      await page.waitForTimeout(400);
      await dismissConflict('enclave delete');
      const listAfterDelete = await featureListCount(page);
      record(
        'ringdelete-result',
        `message="${await textOf(page, 'ring-edit-message')}"; ` +
          `feature-list ${listBeforeDelete} -> ${listAfterDelete}; ` +
          `drawn-features=${await drawnFeatureCount(page)}`,
      );
      expect(listAfterDelete).toBe(listBeforeDelete);
      // 飛び地が消えていれば、同じ点のクリックでは面が見つからない。
      await clickAt(enclaveIn);
      const enclaveGoneMessage = await textOf(page, 'ring-edit-message');
      record(
        'enclavedelete-proof',
        `re-click in the former 飛び地 → message="${enclaveGoneMessage}" flow=${await flowOf()}`,
      );
      expect(enclaveGoneMessage).not.toBe('');
      await shot(page, 'a-07-ringdelete-after');

      await page.getByTestId('ring-edit-cancel').click().catch(() => undefined);
      await page.waitForTimeout(250);
      const goneAfterCancel = (await page.getByTestId('ring-edit-tool').count()) === 0;
      const stillPressed =
        (await page.getByTestId('tool-edit.ring').getAttribute('aria-pressed')) === 'true';
      await page.getByTestId('tool-edit.ring').click();
      await page.waitForTimeout(250);
      const revivedBySameButton = (await page.getByTestId('ring-edit-tool').count()) > 0;
      record(
        'ring-cancel-rearm',
        `after キャンセル: chrome gone=${goneAfterCancel}, toolbar still aria-pressed=${stillPressed}, ` +
          `re-click same button revived=${revivedBySameButton}`,
      );
      expect(goneAfterCancel).toBe(true);
      expect(stillPressed).toBe(false);
      expect(revivedBySameButton).toBe(true);

      console.log(`VISUALA_SUMMARY_A123: ${JSON.stringify(notes)}`);
    } finally {
      await app.close();
    }
  });

  test('A4 drill ツールで穴あけ → 新地物が生成され選択・一覧に現れる', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const box = (await page.getByTestId('map-input-layer').boundingBox())!;
      const half = 120;
      const scene = placeSquareScene(box, {
        fx: 0.5,
        fy: 0.45,
        half,
        avoidTopChrome: true,
        name: 'drill-face',
      });
      const { cx, cy } = scene;
      const faceId = await commitFaceAt(page, squareCorners(cx, cy, half));
      record('drill-face-committed', `faceId="${faceId}"`);

      const listBefore = await featureListCount(page);
      const armed = await armEditTool(page, 'drill');
      record('drill-armed', `tool-edit.drill pressed=${armed}`);
      await expect(page.getByTestId('drill-tool')).toBeVisible();
      record('drill-guide', await textOf(page, 'drill-guide'));
      await page.waitForTimeout(250);
      await shot(page, 'a-08-drill-before');

      // 1 回目のクリックは対象の末端地物を選ぶだけで、頂点を置かない。
      await page.mouse.click(cx, cy);
      await page.waitForTimeout(90);
      const region: ReadonlyArray<readonly [number, number]> = [
        [cx - 60, cy - 60],
        [cx + 60, cy - 60],
        [cx + 60, cy + 60],
        [cx - 60, cy + 60],
      ];
      assertClickable(box, region, { avoidTopChrome: true, name: 'drill-region' });
      for (const [px, py] of region) {
        await page.mouse.click(px, py);
        await page.waitForTimeout(90);
      }
      record(
        'drill-region',
        `vertex-count=${await textOf(page, 'drill-vertex-count')} ` +
          `flow=${await page.getByTestId('drill-tool').getAttribute('data-flow')} ` +
          `guide="${await textOf(page, 'drill-guide')}"`,
      );
      await shot(page, 'a-09-drill-region');

      const drillConfirm = page.getByTestId('drill-confirm');
      record('drill-confirm-enabled', String(await drillConfirm.isEnabled()));
      await drillConfirm.click();
      await page.waitForTimeout(400);
      const propsUp = (await page.getByTestId('drill-props').count()) > 0;
      record(
        'drill-props',
        `drill-props mounted=${propsUp} flow=${await page
          .getByTestId('drill-tool')
          .getAttribute('data-flow')} guide="${await textOf(page, 'drill-guide')}"`,
      );
      const nameInput = page.getByTestId('add-name');
      if (await nameInput.isVisible().catch(() => false)) {
        await nameInput.fill('穴あけ新地物');
      }
      await shot(page, 'a-10-drill-props');

      await page.getByTestId('add-save').click();
      await page.waitForTimeout(700);
      if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
        record('drill-conflict', 'drill save surfaced the conflict modal');
        await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      }
      const rejected = await textOf(page, 'drill-rejected');
      if (rejected !== '') record('drill-rejected', rejected);
      const newActive = await activeFeature(page);
      const listAfter = await featureListCount(page);
      record(
        'drill-result',
        `active-feature "${faceId}" -> "${newActive}" (${newActive === faceId ? 'UNCHANGED' : 'new feature selected'}); ` +
          `feature-list ${listBefore} -> ${listAfter}; drawn-features=${await drawnFeatureCount(page)}; ` +
          `message="${await textOf(page, 'drill-message')}"`,
      );
      await showListTab(page);
      await page.waitForTimeout(300);
      const rows = page.locator('[data-testid^="feature-list-item-"]');
      const labels: string[] = [];
      for (let i = 0; i < (await rows.count()); i += 1) {
        labels.push(((await rows.nth(i).textContent()) ?? '').trim().replace(/\s+/g, ' '));
      }
      record('drill-list-rows', JSON.stringify(labels));
      await shot(page, 'a-11-drill-after');

      console.log(`VISUALA_SUMMARY_A4: ${JSON.stringify(notes)}`);
    } finally {
      await app.close();
    }
  });

  test('A5 ナイフ分割で共有頂点を作り、編集モードで琥珀色ハンドルを撮る', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const box = (await page.getByTestId('map-input-layer').boundingBox())!;
      // 切り口の両端が地図の中に入る大きさにする。
      const half = fitHalf(box, 100, {
        avoidTopChrome: true,
        pierceExtra: 40,
        min: 55,
        name: 'knife-face',
      });
      const scene = placeSquareScene(box, {
        fx: 0.5,
        fy: 0.45,
        half,
        pierce: half + 40,
        avoidTopChrome: true,
        name: 'knife-face',
      });
      const { cx, cy, cutTopY, cutBottomY } = scene;
      const faceId = await commitFaceAt(page, squareCorners(cx, cy, half));
      record('knife-face-committed', `faceId="${faceId}"`);
      const listBefore = await featureListCount(page);

      // 縦にまっすぐ切ると片が 2 つでき、新しい境界の頂点は両方の片が参照する共有頂点になる。
      const cutX = cx - 30;
      const armed = await armEditTool(page, 'knife');
      record('knife-armed', `tool-edit.knife pressed=${armed}`);
      await expect(page.getByTestId('knife-input-layer')).toBeVisible();
      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
      assertClickable(
        box,
        [
          [cutX, cutTopY],
          [cutX, cutBottomY],
        ],
        { avoidTopChrome: true, name: 'knife-cut' },
      );
      await page.mouse.click(cutX, cutTopY);
      await page.mouse.click(cutX, cutBottomY);
      record('knife-cut', `cut-count=${await textOf(page, 'knife-cut-count')} cutX=${cutX}`);
      await shot(page, 'a-12-knife-cut');

      await page.getByTestId('knife-confirm-cut').click();
      await page.waitForTimeout(400);
      const knifeRejected = await textOf(page, 'knife-rejected');
      if (knifeRejected !== '') record('knife-rejected', knifeRejected);
      const modal = page.getByTestId('knife-inheritor-modal-root');
      if (await modal.isVisible().catch(() => false)) {
        await page.getByTestId('knife-choose-0').click();
        await page.getByTestId('knife-confirm-inheritor').click();
        await expect(page.getByTestId('add-property-form')).toBeVisible();
        await page.getByTestId('add-save').click();
        await page.waitForTimeout(700);
      } else {
        record('knife-modal-missing', 'knife-inheritor-modal-root never appeared');
      }
      const listAfter = await featureListCount(page);
      record('knife-split', `feature-list ${listBefore} -> ${listAfter}`);

      await armEditTool(page, 'select');
      await page.mouse.click(cutX - 50, cy); // the LEFT piece body
      await page.waitForTimeout(400);
      record(
        'shared-vertex-selection',
        `active-feature="${await activeFeature(page)}" handles=${await handleCount(page)}`,
      );
      await shot(page, 'a-13-shared-vertex-full');

      const topCut: readonly [number, number] = [cutX, cy - half];
      const bottomCut: readonly [number, number] = [cutX, cy + half];
      const cornerRef: readonly [number, number] = [cx - half, cy - half];
      record('pixel-top-cut-vertex', await sampleHandleColors(page, topCut[0], topCut[1], 14));
      record(
        'pixel-bottom-cut-vertex',
        await sampleHandleColors(page, bottomCut[0], bottomCut[1], 14),
      );
      record(
        'pixel-plain-corner-vertex',
        await sampleHandleColors(page, cornerRef[0], cornerRef[1], 14),
      );
      // 切り口の共有頂点と、ふつうの角の頂点を 1 枚に収める。
      await shotClip(page, 'a-14-shared-vertex-closeup', {
        x: Math.round(cx - half - 40),
        y: Math.round(cy - half - 35),
        width: Math.round(half + 30 + 80),
        height: 90,
      });

      console.log(`VISUALA_SUMMARY_A5: ${JSON.stringify(notes)}`);
    } finally {
      await app.close();
    }
  });

  test('A6 頂点ハンドルの接写ペア: 選択前 / 選択後 (同一ビューポート)', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const box = (await page.getByTestId('map-input-layer').boundingBox())!;
      const half = 120;
      const scene = placeSquareScene(box, {
        fx: 0.5,
        fy: 0.45,
        half,
        avoidTopChrome: true,
        name: 'zoom-face',
      });
      const { cx, cy } = scene;
      const faceId = await commitFaceAt(page, squareCorners(cx, cy, half));
      record('zoom-face-committed', `faceId="${faceId}"`);

      const armed = await armEditTool(page, 'vertex');
      record('vertex-tool-armed', `tool-edit.vertex pressed=${armed}`);
      await page.mouse.click(cx, cy); // 面を選ぶ
      await page.waitForTimeout(300);
      record(
        'zoom-selected-feature',
        `active-feature="${await activeFeature(page)}" handles=${await handleCount(page)}`,
      );

      // カーソルの下の世界座標は動かないので、頂点の印は画面の同じ位置に残る。印は画面上の大きさが変わらない。
      const vx = cx - half;
      const vy = cy - half;
      const zoomBefore = await page.getByTestId('map-input-layer').getAttribute('data-zoom');
      await page.mouse.move(vx, vy);
      for (let i = 0; i < 4; i += 1) {
        await page.mouse.wheel(0, -240);
        await page.waitForTimeout(150);
      }
      await page.waitForTimeout(400);
      const zoomAfter = await page.getByTestId('map-input-layer').getAttribute('data-zoom');
      record('zoom', `data-zoom ${zoomBefore} -> ${zoomAfter}`);
      const handlesZoomed = await handleCount(page);
      record('zoom-handles', `handle primitives after zoom=${handlesZoomed}`);

      const clip = { x: Math.round(vx - 90), y: Math.round(vy - 70), width: 180, height: 140 };
      const beforeBuf = await shotClip(page, 'a-15-vertexsel-before-closeup', clip);
      await shot(page, 'a-16-vertexsel-before-full');
      record(
        'vertex-before',
        `active-vertex="${await activeVertex(page)}" handles=${await handleCount(page)}`,
      );
      record('pixel-before', await sampleHandleColors(page, vx, vy, 14));

      await page.mouse.click(vx, vy);
      await page.waitForTimeout(400);
      const selectedVertex = await activeVertex(page);
      record(
        'vertex-after',
        `active-vertex="${selectedVertex}" (${selectedVertex === '' ? 'NOT SELECTED' : 'selected'}) ` +
          `handles=${await handleCount(page)}`,
      );
      record('pixel-after', await sampleHandleColors(page, vx, vy, 14));
      const afterBuf = await shotClip(page, 'a-17-vertexsel-after-closeup', clip);
      await shot(page, 'a-18-vertexsel-after-full');

      if (beforeBuf !== null && afterBuf !== null) {
        record(
          'closeup-pair-diff',
          `before/after close-up PNG bytes ${beforeBuf.equals(afterBuf) ? 'IDENTICAL (no visual change on vertex selection)' : 'DIFFER'} ` +
            `(${beforeBuf.length} vs ${afterBuf.length})`,
        );
      }

      console.log(`VISUALA_SUMMARY_A6: ${JSON.stringify(notes)}`);
    } finally {
      await app.close();
    }
  });

  // 集約表示のままナイフで下位領域の位置をクリックしたとき、対象と強調がクリックした場所の末端地物になることを、id と
  // 画素の両方で見る。対象と強調の決め方が食い違うと、別の場所が光るか、どこも光らない。
  test('A7 集約表示(N=0)でナイフが子をクリック → クリックした場所の形が強調される', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await waitForE2EHook(page);
      const box = (await page.getByTestId('map-input-layer').boundingBox())!;
      record('a7-map-box', JSON.stringify(box));
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;

      // 右の面の上位領域に左の面を選ぶと、左の面は集約地物になり、元の範囲は直轄領になる。
      const half = 70;
      const pcx = cx - 200;
      const ccx = cx + 150;
      const square = (sx: number, sy: number): ReadonlyArray<readonly [number, number]> => [
        [sx - half, sy - half],
        [sx + half, sy - half],
        [sx + half, sy + half],
        [sx - half, sy + half],
      ];
      const parentCorners = square(pcx, cy);
      const childCorners = square(ccx, cy);
      assertClickable(box, [...parentCorners, ...childCorners, [pcx, cy], [ccx, cy]], {
        avoidTopChrome: true,
        name: 'a7-hierarchy',
      });

      const parentId = await commitFace(page, parentCorners);
      // index 0 は上位領域なし、1 が左の面。
      const childId = await commitFace(page, childCorners, { parentIndex: 1 });
      record('a7-hierarchy', `parentId="${parentId}" childId="${childId}"`);
      expect(childId).not.toBe('');
      expect(childId).not.toBe(parentId);

      // 選んでいる地物と、その上位領域までは必ず描かれるので、選択を外してから数える。
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-feature')).toHaveText('');

      await openDepthOptions(page);
      await expect(page.getByTestId('global-depth-readout')).toContainText('深さ: 0');
      const drawnAtZero = await drawnFeatureIds(page);
      await page.getByRole('button', { name: '深さを上げる' }).click();
      await expect(page.getByTestId('global-depth-readout')).toContainText('深さ: 1');
      const drawnAtOne = await drawnFeatureIds(page);
      await page.getByRole('button', { name: '深さを下げる' }).click();
      await expect(page.getByTestId('global-depth-readout')).toContainText('深さ: 0');
      await page.keyboard.press('Escape');
      record(
        'a7-aggregation',
        `N=0 drawn=${JSON.stringify(drawnAtZero)} / N=1 drawn=${JSON.stringify(drawnAtOne)}`,
      );
      // 深さ 0 では下位領域が畳まれ、右の面そのものは描かれない。
      expect(drawnAtOne.length).toBeGreaterThan(drawnAtZero.length);
      expect(drawnAtZero).not.toContain(childId);
      expect(drawnAtOne).toContain(childId);

      // 強調が無い状態の値を取っておく。
      const armed = await armEditTool(page, 'knife');
      record('a7-knife-armed', `tool-edit.knife pressed=${armed}`);
      expect(armed).toBe(true);
      await expect(page.getByTestId('knife-input-layer')).toBeVisible();
      expect(await knifeFlow(page)).toBe('selecting-target');
      await page.waitForTimeout(300);
      await shot(page, 'a-19-agg-knife-armed');
      const probeSize = 70;
      const childBefore = await probeAmber(page, ccx, cy, probeSize);
      const parentBefore = await probeAmber(page, pcx, cy, probeSize);
      record('a7-baseline', `child=${childBefore.toFixed(2)} parent=${parentBefore.toFixed(2)}`);

      await page.mouse.click(ccx, cy);
      await page.waitForTimeout(400);
      const flowAfter = await knifeFlow(page);
      const acquired = await activeFeature(page);
      record(
        'a7-target',
        `flow=${flowAfter} active-feature="${acquired}" message="${await textOf(page, 'knife-message')}"`,
      );
      expect(await textOf(page, 'knife-message')).toBe('');
      expect(flowAfter).toBe('drawing-cut');
      expect(acquired).toBe(childId);

      await page.waitForTimeout(300);
      await shot(page, 'a-20-agg-knife-target');
      const childAfter = await probeAmber(page, ccx, cy, probeSize);
      const parentAfter = await probeAmber(page, pcx, cy, probeSize);
      const dChild = childAfter - childBefore;
      const dParent = parentAfter - parentBefore;
      record(
        'a7-emphasis-pixels',
        `Δamber(child clicked)=${dChild.toFixed(2)} Δamber(parent 直轄領)=${dParent.toFixed(2)} ` +
          `(child ${childBefore.toFixed(2)}→${childAfter.toFixed(2)}, ` +
          `parent ${parentBefore.toFixed(2)}→${parentAfter.toFixed(2)})`,
      );
      expect(dChild, 'the CLICKED child shape must gain the amber 対象面強調').toBeGreaterThan(20);
      expect(dParent, 'the parent 直轄領 must NOT be emphasized instead').toBeLessThan(8);
      expect(dChild - dParent).toBeGreaterThan(20);

      await shotClip(page, 'a-21-agg-knife-child-closeup', clipAround(ccx, cy, 200));
      await shotClip(page, 'a-22-agg-knife-parent-closeup', clipAround(pcx, cy, 200));

      console.log(`VISUALA_SUMMARY_A7: ${JSON.stringify(notes)}`);
    } finally {
      await app.close();
    }
  });

  // 強調の形を選んだ時点で固定すると、時刻を動かしたときに、強調されている形と実際に切られる形が食い違う。0 年に
  // 四角、3000 年に左へ突き出した形を作り、3000 年でだけ内側になる点に強調が付くことを画素で見る。
  test('A8 ナイフ対象取得後にタイムラインをスクラブすると強調が現在時刻の形へ追随する', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await waitForE2EHook(page);
      const box = (await page.getByTestId('map-input-layer').boundingBox())!;
      const half = 80;
      const scene = placeSquareScene(box, {
        fx: 0.62,
        fy: 0.5,
        half,
        avoidTopChrome: true,
        name: 'a8-face',
      });
      const { cx, cy } = scene;
      const corners: ReadonlyArray<readonly [number, number]> = squareCorners(cx, cy, half);
      // 3000 年の形は、左上の角を左へ 140px 引いたもの。probeIn は突き出した部分の中（0 年の四角の外）、反対側の点は
      // どちらの年でも外。
      const dragTo: readonly [number, number] = [cx - half - 140, cy - half];
      const probeIn: readonly [number, number] = [cx - 140, cy - 40];
      const probeOut: readonly [number, number] = [cx + 140, cy - 40];
      assertClickable(box, [...corners, dragTo, probeIn, probeOut, [cx, cy]], {
        avoidTopChrome: true,
        name: 'a8-scene',
      });

      const faceId = await commitFace(page, corners);
      record('a8-face', `faceId="${faceId}"`);
      await jumpToYear(page, 0);

      await jumpToYear(page, 3000);
      await armVertexTool(page);
      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
      await expect.poll(async () => (await vertexHandlePositions(page)).length).toBeGreaterThanOrEqual(4);
      const tlWorld = await screenToWorld(page, cx - half, cy - half);
      const [sx, sy] = [cx - half, cy - half];
      const [dx, dy] = dragTo;
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      for (let i = 1; i <= 6; i += 1) {
        await page.mouse.move(sx + ((dx - sx) * i) / 6, sy + ((dy - sy) * i) / 6);
      }
      await page.mouse.up();
      await page.waitForTimeout(500);
      const atThreeThousand = await vertexHandlePositions(page);
      const stillAtOrigin = (
        handles: readonly { readonly lon: number; readonly lat: number }[],
      ): boolean =>
        // 記録される頂点は丸めの単位（1e-7 度）に揃うが、画面から計算した tlWorld は揃っていない。単位より広く、
        // ドラッグの距離よりずっと狭い幅で比べる。
        handles.some(
          (h) =>
            Math.abs(h.lon - tlWorld!.lon) < 1e-6 && Math.abs(h.lat - tlWorld!.lat) < 1e-6,
        );
      record(
        'a8-anchor-3000',
        `handles=${atThreeThousand.length} originalTopLeftStillPresent=${stillAtOrigin(atThreeThousand)}`,
      );
      expect(stillAtOrigin(atThreeThousand), '年3000 の錨で左上頂点が動いていること').toBe(false);
      await shot(page, 'a-23-time-shape-3000');

      // 0 年へ戻すと元の四角へ戻る（形が年で違うことの確認）。
      await jumpToYear(page, 0);
      await page.waitForTimeout(400);
      const atZero = await vertexHandlePositions(page);
      record(
        'a8-anchor-0',
        `handles=${atZero.length} originalTopLeftStillPresent=${stillAtOrigin(atZero)}`,
      );
      expect(stillAtOrigin(atZero), '年0 の錨は元の四角のままであること').toBe(true);
      await shot(page, 'a-24-time-shape-0');

      const armed = await armEditTool(page, 'knife');
      expect(armed).toBe(true);
      await expect(page.getByTestId('knife-input-layer')).toBeVisible();
      expect(await knifeFlow(page)).toBe('selecting-target');
      await page.waitForTimeout(300);
      const size = 40;
      const inBefore0 = await probeAmber(page, probeIn[0], probeIn[1], size);
      const bodyBefore0 = await probeAmber(page, cx, cy, 60);

      await page.mouse.click(cx, cy);
      await page.waitForTimeout(400);
      expect(await knifeFlow(page)).toBe('drawing-cut');
      expect(await activeFeature(page)).toBe(faceId);
      await page.waitForTimeout(300);
      await shot(page, 'a-25-knife-target-year0');
      const inAfter0 = await probeAmber(page, probeIn[0], probeIn[1], size);
      const bodyAfter0 = await probeAmber(page, cx, cy, 60);
      record(
        'a8-year0-emphasis',
        `Δamber(body)=${(bodyAfter0 - bodyBefore0).toFixed(2)} ` +
          `Δamber(spike probe, OUTSIDE the year-0 shape)=${(inAfter0 - inBefore0).toFixed(2)}`,
      );
      expect(bodyAfter0 - bodyBefore0, '年0 の本体は強調される').toBeGreaterThan(20);
      expect(
        inAfter0 - inBefore0,
        '年0 では spike 位置は形の外なので強調されない',
      ).toBeLessThan(8);

      await jumpToYear(page, 3000);
      await page.waitForTimeout(500);
      record(
        'a8-after-scrub',
        `flow=${await knifeFlow(page)} active-feature="${await activeFeature(page)}" ` +
          `message="${await textOf(page, 'knife-message')}"`,
      );
      expect(await knifeFlow(page)).toBe('drawing-cut');
      expect(await textOf(page, 'knife-message')).toBe('');
      await shot(page, 'a-26-knife-target-year3000');
      const inEmph3000 = await probeAmber(page, probeIn[0], probeIn[1], size);
      const outEmph3000 = await probeAmber(page, probeOut[0], probeOut[1], size);

      // 同じ年と同じカメラで、強調だけを外した画面と比べる。
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      const reArmed = await armEditTool(page, 'knife');
      expect(reArmed, 'Escape 後に同じボタンで再アームできること (W3-B)').toBe(true);
      await expect(page.getByTestId('knife-input-layer')).toBeVisible();
      expect(await knifeFlow(page)).toBe('selecting-target');
      await page.waitForTimeout(400);
      await shot(page, 'a-27-knife-noemphasis-year3000');
      const inPlain3000 = await probeAmber(page, probeIn[0], probeIn[1], size);
      const outPlain3000 = await probeAmber(page, probeOut[0], probeOut[1], size);

      const dIn = inEmph3000 - inPlain3000;
      const dOut = outEmph3000 - outPlain3000;
      record(
        'a8-year3000-emphasis',
        `Δamber(spike probe, INSIDE the year-3000 shape)=${dIn.toFixed(2)} ` +
          `Δamber(mirror probe, outside at BOTH times)=${dOut.toFixed(2)}`,
      );
      expect(dIn, '年3000 では spike 位置が強調される = 強調が現在時刻の形へ追随した').toBeGreaterThan(20);
      expect(dOut, '両時刻で形の外の対照点は強調されない').toBeLessThan(8);
      expect(dIn - dOut).toBeGreaterThan(20);

      console.log(`VISUALA_SUMMARY_A8: ${JSON.stringify(notes)}`);
    } finally {
      await app.close();
    }
  });

  // 隠れた地物はナイフの対象にならず、対象にしたあとで描かれなくなったら、強調が消えて対象の選択へ戻る。
  test('A9 非表示になった対象はナイフから消え、対象選択へ戻る (KNIFE_TARGET_GONE)', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await waitForE2EHook(page);
      const box = (await page.getByTestId('map-input-layer').boundingBox())!;
      const half = 90;
      const scene = placeSquareScene(box, {
        fx: 0.5,
        fy: 0.45,
        half,
        avoidTopChrome: true,
        name: 'a9-face',
      });
      const { cx, cy } = scene;
      // (4) で一覧から選ぶ相手。
      const otherHalf = 40;
      const otherX = cx - half - 120;
      const otherId = await commitFace(page, [
        [otherX - otherHalf, cy - otherHalf],
        [otherX + otherHalf, cy - otherHalf],
        [otherX + otherHalf, cy + otherHalf],
        [otherX - otherHalf, cy + otherHalf],
      ]);
      const faceId = await commitFace(page, squareCorners(cx, cy, half));
      record('a9-face', `faceId="${faceId}"`);
      const faceCorners = [...(await committedVertices(page, faceId)).values()];
      const faceCenter = {
        lon: faceCorners.reduce((sum, v) => sum + v.lon, 0) / faceCorners.length,
        lat: faceCorners.reduce((sum, v) => sum + v.lat, 0) / faceCorners.length,
      };
      const drawnWithFace = await drawnFeatureIds(page);
      expect(drawnWithFace).toContain(faceId);

      // --- (1) 隠した地物は、ナイフの対象にならない ---
      await enterEditMode(page);
      await page.mouse.click(cx, cy, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await expect(menu).toBeVisible();
      const hideItem = menu.locator('[data-item-kind="hideFeature"]');
      await expect(hideItem).toHaveText('この地物を非表示');
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
      await shot(page, 'a-28-contextmenu-hide');
      await hideItem.click();
      await expect(menu).toHaveCount(0);
      // 選んでいる地物は隠しても描かれるので、選択を外してからナイフを選ぶ。
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
      await expect.poll(async () => drawnFeatureIds(page)).toContain(faceId);
      await page.mouse.click(box.x + box.width - 30, cy); // 空き地を押す
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await expect.poll(async () => drawnFeatureIds(page)).not.toContain(faceId);

      const armed = await armEditTool(page, 'knife');
      expect(armed).toBe(true);
      await expect(page.getByTestId('knife-input-layer')).toBeVisible();
      await page.mouse.click(cx, cy);
      await page.waitForTimeout(400);
      record(
        'a9-hidden-not-targetable',
        `flow=${await knifeFlow(page)} active-feature="${await activeFeature(page)}"`,
      );
      expect(await knifeFlow(page)).toBe('selecting-target');
      expect(await activeFeature(page)).toBe('');
      await shot(page, 'a-29-knife-hidden-untargetable');

      await openDisplayFilter(page);
      await page.getByTestId('display-filter-show-all').click();
      await expect.poll(async () => drawnFeatureIds(page)).toContain(faceId);
      await page.waitForTimeout(300);

      const bodyBefore = await probeAmber(page, cx, cy, 80);
      await page.mouse.click(cx, cy);
      await page.waitForTimeout(400);
      expect(await knifeFlow(page)).toBe('drawing-cut');
      expect(await activeFeature(page)).toBe(faceId);
      await page.waitForTimeout(300);
      await shot(page, 'a-30-knife-target-visible');
      const bodyEmphasized = await probeAmber(page, cx, cy, 80);
      record(
        'a9-emphasis-on',
        `Δamber(target)=${(bodyEmphasized - bodyBefore).toFixed(2)}`,
      );
      expect(bodyEmphasized - bodyBefore).toBeGreaterThan(20);

      // --- (2) 下書き中でも右クリックのメニューは開き、下書きは壊れない ---
      await page.mouse.click(cx, cy, { button: 'right' });
      await expect(menu).toBeVisible();
      record(
        'a9-contextmenu-open-during-draft',
        `right-click during the knife draft opened the menu; ` +
          `flow=${await knifeFlow(page)} active-feature="${await activeFeature(page)}"`,
      );
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      expect(await knifeFlow(page)).toBe('drawing-cut');
      expect(await activeFeature(page)).toBe(faceId);

      // --- (3) 対象にしたあとで隠しても、選んでいるあいだは描かれるので対象のまま ---
      // 上の右クリックで表示のパネルが閉じているので、開き直す。
      await openDisplayFilter(page);
      const areaToggle = page.getByTestId('display-filter-kind-area');
      await expect(areaToggle).toBeChecked();
      await areaToggle.uncheck();
      await page.waitForTimeout(600);
      record(
        'a9-hidden-while-selected',
        `flow=${await knifeFlow(page)} active="${await activeFeature(page)}"`,
      );
      expect(await knifeFlow(page)).toBe('drawing-cut');
      expect(await activeFeature(page)).toBe(faceId);
      expect(await drawnFeatureIds(page)).toContain(faceId);

      // --- (4) 選択が移って描かれなくなると、対象の選択へ戻って理由を言う ---
      // この Escape は、開いている表示のパネルが受ける。
      await page.keyboard.press('Escape');
      await expect(page.getByTestId(`feature-list-item-${otherId}`)).toBeVisible();
      await page.getByTestId(`feature-list-item-${otherId}`).click();
      await page.waitForTimeout(600);
      const gone = await textOf(page, 'knife-message');
      record(
        'a9-target-gone',
        `flow=${await knifeFlow(page)} message="${gone}" ` +
          `toolbar aria-pressed=${await page.getByTestId('tool-edit.knife').getAttribute('aria-pressed')}`,
      );
      await shot(page, 'a-31-knife-target-gone');
      expect(await knifeFlow(page)).toBe('selecting-target');
      expect(gone).toContain('表示されなくなった');
      expect(gone).toContain('対象選択に戻りました');
      await expect(page.getByTestId('statusbar-result')).toContainText(APP_STRINGS.toolTargetReleasedHidden);
      expect(await drawnFeatureIds(page)).not.toContain(faceId);
      await expect(page.getByTestId('tool-edit.knife')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('knife-input-layer')).toBeVisible();
      // 一覧で選ぶと視点がそちらへ移るので、面が画面に入るまで縮小して、今の位置で測る。
      const mapBox = (await page.getByTestId('map-input-layer').boundingBox())!;
      let faceNow = await worldToClient(page, faceCenter);
      const inMap = (p: { x: number; y: number }): boolean =>
        p.x - 40 > mapBox.x &&
        p.x + 40 < mapBox.x + mapBox.width &&
        p.y - 40 > mapBox.y &&
        p.y + 40 < mapBox.y + mapBox.height;
      await page.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
      for (let i = 0; i < 20 && !inMap(faceNow); i += 1) {
        await page.mouse.wheel(0, 240);
        await page.waitForTimeout(50);
        faceNow = await worldToClient(page, faceCenter);
      }
      expect(inMap(faceNow)).toBe(true);
      const bodyAfterGone = await probeAmber(page, faceNow.x, faceNow.y, 80);
      record(
        'a9-emphasis-off',
        `amber target ${bodyEmphasized.toFixed(2)} → ${bodyAfterGone.toFixed(2)} ` +
          `(baseline ${bodyBefore.toFixed(2)})`,
      );
      expect(
        bodyEmphasized - bodyAfterGone,
        '対象が消えたら琥珀の強調も消える',
      ).toBeGreaterThan(20);

      // 描かれるようになっても対象は自動では戻らず、クリックで選び直す。
      await openDisplayFilter(page);
      await areaToggle.check();
      await page.waitForTimeout(500);
      expect(await knifeFlow(page)).toBe('selecting-target');
      await page.keyboard.press('Escape');
      const faceAgain = await worldToClient(page, faceCenter);
      await page.mouse.click(faceAgain.x, faceAgain.y);
      await page.waitForTimeout(400);
      record('a9-reacquire', `flow=${await knifeFlow(page)} active="${await activeFeature(page)}"`);
      expect(await knifeFlow(page)).toBe('drawing-cut');
      expect(await activeFeature(page)).toBe(faceId);
      await shot(page, 'a-32-knife-reacquired');

      console.log(`VISUALA_SUMMARY_A9: ${JSON.stringify(notes)}`);
    } finally {
      await app.close();
    }
  });

  // 輪郭のツールは A1 で確かめている。
  test('A10 結合・所属変更・ナイフ・穴あけ: キャンセル後に同じボタンで再アームできる', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await waitForE2EHook(page);
      const box = (await page.getByTestId('map-input-layer').boundingBox())!;
      const half = 90;
      const scene = placeSquareScene(box, {
        fx: 0.5,
        fy: 0.45,
        half,
        avoidTopChrome: true,
        name: 'a10-face',
      });
      const { cx, cy } = scene;
      await commitFace(page, squareCorners(cx, cy, half));
      await enterEditMode(page);

      await assertCancelReArms(page, 'merge', 'merge-tool', 'merge-cancel');
      await shot(page, 'a-33-merge-rearm');
      await assertCancelReArms(page, 'reparent', 'reparent-tool', 'reparent-cancel');
      await shot(page, 'a-34-reparent-rearm');
      // 対象を選ぶ段階ではキャンセルのボタンが出ないので、Escape だけ。
      await assertCancelReArms(page, 'knife', 'knife-tool', null);
      await assertCancelReArms(page, 'drill', 'drill-tool', null);
      await shot(page, 'a-35-drill-rearm');

      console.log(`VISUALA_SUMMARY_A10: ${JSON.stringify(notes)}`);
    } finally {
      await app.close();
    }
  });
});
