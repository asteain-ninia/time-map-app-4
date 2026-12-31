// シェルの寸法・ツールとキーボードの受け渡し・地図の入力層を、実際にレイアウトした画面で確かめる。jsdom は
// レイアウトを計算せず `getBoundingClientRect()` が常に 0 なので、単体テストに書くと中身によらず緑になる
// （教訓 5.49）。CSS の宣言そのものは `src/ui/shell/shell-layout.test.ts` が見る。

import { test, expect, type ElectronApplication, type Page } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { REPARENT_STRINGS } from '../src/ui/reparent/strings';

import { openSettingsAndReplace, stubImagePicker, writePng } from './basemap-image-helpers';
import {
  armVertexTool,
  ALL_TOOL_TESTIDS,
  DEFAULT_FACE_HALF,
  MAP_CELL_PARTS,
  clickClearOfStickyBars,
  enterEditMode,
  jumpToYear,
  loadSyntheticNested,
  openPropertySection,
  addInputLayerBox,
  answerDraftDiscardIfAsked,
  armAddAreaTool,
  commitOneFace,
  drawFace,
  launchApp,
  leaveViewMode,
  openDepthOptions,
  openSurveyCoords,
  openVertexCandidatesOnTinySquare,
  placeVertices,
  returnToViewMode,
  squareCorners,
  openPreSaveBoard,
  armToolUnselected,
} from './helpers';
import { createScratchDirs } from './scratch-dirs';
import { DRAFT_DISCARD_STRINGS } from '../src/ui/shell/strings';
import { worldBand } from './__bughunt__/scene-layout';

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function rectOf(page: Page, testId: string): Promise<Rect> {
  const box = await page.getByTestId(testId).boundingBox();
  expect(box, `${testId} の矩形が取れない`).not.toBeNull();
  const b = box!;
  return { x: b.x, y: b.y, width: b.width, height: b.height };
}

interface Camera {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

/**
 * この地図が何回目のマウントかの印（`onMapMount` のたびに 1 つ増える）。カメラの値は地図の外に保存されていて、
 * 地図が作り直されても同じ値に戻るので、カメラを比べるだけでは作り直しに気づけない。
 */
async function readMountId(page: Page): Promise<string> {
  const cell = page.getByTestId('map-canvas-mount');
  await expect(cell).toHaveAttribute('data-mount-id', /.+/);
  return (await cell.getAttribute('data-mount-id')) ?? '';
}

async function readCamera(page: Page): Promise<Camera> {
  const layer = page.getByTestId('map-input-layer');
  await expect(layer).toHaveAttribute('data-zoom', /.+/);
  return {
    zoom: Number(await layer.getAttribute('data-zoom')),
    panX: Number(await layer.getAttribute('data-pan-x')),
    panY: Number(await layer.getAttribute('data-pan-y')),
  };
}

/** 要素が自分の器から横にあふれているか（`overflow: hidden` でも scrollWidth は伸びる）。 */
async function overflowsHorizontally(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el === null) throw new Error(`要素が無い: ${sel}`);
    return el.scrollWidth - el.clientWidth;
  }, selector);
}

test.describe('増分 5a — 固定行のシェル（地図セルは窓の大きさだけで動く）', () => {
  test('窓幅を 1600 → 1280 → 1024 → 800 と変えても、地図セルの上端 y が変わらない', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('map-area')).toBeVisible();

      const tops: { width: number; top: number }[] = [];
      for (const width of [1600, 1280, 1024, 800]) {
        await page.setViewportSize({ width, height: 800 });
        // 固定の待ち時間は環境によって結果がばらつくので、同じ値が 2 回続くまで待つ。
        let last = -1;
        await expect
          .poll(async () => {
            const now = (await rectOf(page, 'map-area')).y;
            const stable = now === last;
            last = now;
            return stable;
          })
          .toBe(true);
        tops.push({ width, top: (await rectOf(page, 'map-area')).y });
      }

      const first = tops[0]!;
      for (const t of tops) {
        expect(
          t.top,
          `窓幅 ${t.width} で地図の上端が動いた（${first.top} → ${t.top}）`,
        ).toBe(first.top);
      }
      // 32 と 40 は `shell.css` の `--shell-appbar-h` / `--shell-optionbar-h` が決める仕様の数字なので直書きする。実寸から
      // 組み立てると、両方いっしょにずれたときに緑のまま通る。数字を変えるときは CSS と一緒に直す。
      const appBar = await rectOf(page, 'app-shell-identity');
      expect(appBar.height).toBeLessThanOrEqual(32);
      const optionBar = await rectOf(page, 'option-bar');
      expect(optionBar.height).toBe(40);
      expect(first.top).toBe(32 + 40);
    } finally {
      await app.close();
    }
  });

  test('アプリバーの中身がどれだけ増えても、行は 32px のままで地図は動かない', async () => {
    // 上の検査は、中身が少なければ折り返す作りでも通る。わざと中身を増やして、段が増えないことを見る。
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('map-area')).toBeVisible();
      const before = await rectOf(page, 'map-area');

      await page.evaluate(() => {
        const bar = document.querySelector('.app-shell__topbar');
        if (bar === null) throw new Error('.app-shell__topbar が無い');
        const probe = document.createElement('div');
        probe.id = 'inc5-appbar-probe';
        probe.textContent = 'ながい中身'.repeat(60);
        probe.style.whiteSpace = 'nowrap';
        probe.style.flex = '0 0 auto';
        bar.appendChild(probe);
      });
      await page.waitForTimeout(200);

      expect(await rectOf(page, 'map-area'), 'アプリバーの中身が増えて地図が動いた').toEqual(
        before,
      );

      const style = await page.evaluate(() => {
        const el = document.querySelector('.app-shell__menubar');
        if (el === null) throw new Error('.app-shell__menubar が無い');
        const cs = getComputedStyle(el);
        return { height: cs.height, flexWrap: cs.flexWrap, overflow: cs.overflowX };
      });
      expect(style.height).toBe('32px');
      expect(style.flexWrap).toBe('nowrap');
      expect(style.overflow).toBe('hidden');

      await page.evaluate(() => {
        document.getElementById('inc5-appbar-probe')?.remove();
      });
    } finally {
      await app.close();
    }
  });

  test('窓幅 800px で、アプリバー・オプションバー・時刻レールが横にあふれない', async () => {
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width: 800, height: 600 });
      await expect(page.getByTestId('map-area')).toBeVisible();
      await page.waitForTimeout(200);

      for (const selector of [
        '.app-shell__menubar',
        '.option-bar',
        '.app-shell__timeline',
        '.statusbar',
      ]) {
        const over = await overflowsHorizontally(page, selector);
        expect(over, `${selector} が横に ${over}px あふれている`).toBeLessThanOrEqual(1);
      }

      // 折りたたんでも、中心経度の表示と ◀▶ は残る。
      await expect(page.getByTestId('center-lon-readout')).toBeVisible();
      await expect(page.getByRole('button', { name: '右へシフト' })).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('帯の中身・右パネルの幅・窓の大きさを変えても、地図は再マウントされない（結合点 #2）', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('map-area')).toBeVisible();
      const initial = await readCamera(page);
      const mountId = await readMountId(page);
      expect(mountId, '地図のマウントの印が空').not.toBe('');

      // 既定ではないズームと位置へ動かす。
      const map = await rectOf(page, 'map-area');
      const cx = map.x + map.width / 2;
      const cy = map.y + map.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -480);
      await expect
        .poll(async () => (await readCamera(page)).zoom)
        .toBeGreaterThan(initial.zoom);
      await page.mouse.move(cx, cy);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(cx - 160, cy - 60, { steps: 8 });
      await page.mouse.up({ button: 'middle' });
      await expect
        .poll(async () => (await readCamera(page)).panX)
        .not.toBe(initial.panX);

      const moved = await readCamera(page);
      // 既定へ戻って偶然同じ値になるのを除くため、起動時の値と違うことを確かめておく。
      expect(moved.zoom).not.toBe(initial.zoom);
      expect(moved.panX).not.toBe(initial.panX);

      // 帯の中身を変える。
      await page.getByTestId('survey-toggle').click();
      await expect(page.getByTestId('survey-readout')).toBeVisible();
      expect(await readCamera(page), '測量の帯で地図が作り直された').toEqual(moved);
      expect(await readMountId(page), '測量の帯で地図が作り直された（印）').toBe(mountId);
      await page.getByTestId('survey-toggle').click();
      await openDepthOptions(page);
      expect(await readCamera(page), '深さ ▾ で地図が作り直された').toEqual(moved);
      expect(await readMountId(page), '深さ ▾ で地図が作り直された（印）').toBe(mountId);
      await page.keyboard.press('Escape');

      // 右サイドバーの中身を変える。
      await page.getByTestId('sidebar-tab-properties').click();
      expect(await readCamera(page), '右パネルの切替で地図が作り直された').toEqual(moved);
      expect(await readMountId(page), '右パネルの切替で地図が作り直された（印）').toBe(mountId);

      // ウィンドウの大きさを変える。
      await page.setViewportSize({ width: 1024, height: 700 });
      await page.waitForTimeout(300);
      const afterResize = await readCamera(page);
      expect(afterResize.zoom, '窓を変えたらズームが既定へ戻った').toBe(moved.zoom);
      expect(afterResize.panX, '窓を変えたら位置が既定へ戻った').toBe(moved.panX);
      expect(afterResize.panY, '窓を変えたら位置が既定へ戻った').toBe(moved.panY);
      expect(await readMountId(page), '窓を変えたら地図が作り直された（印）').toBe(mountId);
    } finally {
      await app.close();
    }
  });
});

test.describe('増分 5b — 鍵と道具の 1 段', () => {
  test('道具を押すだけで面が描ける（「追加モードに入る」の 1 手が要らない）', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-mode')).toHaveText('view');
      await page.getByTestId('mode-view').click();
      await expect(page.getByTestId('app-mode')).toHaveText('edit');

      await page.getByTestId('tool-add.area').click();
      await expect(page.getByTestId('app-mode')).toHaveText('add');
      await expect(page.getByTestId('add-input-layer')).toBeVisible();

      await page.getByTestId('tool-edit.knife').click();
      await expect(page.getByTestId('app-mode')).toHaveText('edit');

      await page.getByTestId('tool-edit.select').click();
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.select');
      await expect(page.getByTestId('app-mode')).toHaveText('edit');
      await expect(page.getByTestId('tool-edit.select')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    } finally {
      await app.close();
    }
  });

  test('鍵を閉じると app-mode が view になり、道具が 1 つ残らず押せなくなる（K-6）', async () => {
    const { app, page } = await launchApp();
    try {
      await leaveViewMode(page);
      const tools = page.locator('[data-testid="toolbar-tools"] button[data-tool]');
      const count = await tools.count();
      // 0 だと以下の検査が空回りする。
      expect(count).toBeGreaterThanOrEqual(11);
      for (let i = 0; i < count; i += 1) await expect(tools.nth(i)).toBeEnabled();

      await page.getByTestId('mode-view').click();
      await expect(page.getByTestId('app-mode')).toHaveText('view');
      for (let i = 0; i < count; i += 1) await expect(tools.nth(i)).toBeDisabled();
      // 測量は編集ではないので、鍵が閉じていても押せる。
      await expect(page.getByTestId('survey-toggle')).toBeEnabled();
    } finally {
      await app.close();
    }
  });

  test('読むだけでも地図クリックで選べて、Escape で外せる（裁定 N-4(A)）', async () => {
    // 鍵が閉じていても選べて読めるが、直せない。選ぶ手だけで外す手が無いと行き止まりになるので、Escape も通す。
    const { app, page } = await launchApp();
    try {
      const { cx, cy, faceId } = await commitOneFace(page);
      expect(faceId).not.toBe('');

      await returnToViewMode(page);
      await expect(page.getByTestId('app-mode')).toHaveText('view');

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-feature')).toHaveText('');

      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

      await page.keyboard.press('Delete');
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

      // 左ドラッグはパンのまま。
      const layer = page.getByTestId('map-input-layer');
      const beforeX = Number(await layer.getAttribute('data-pan-x'));
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx - 120, cy, { steps: 6 });
      await page.mouse.up();
      await expect
        .poll(async () => Number(await layer.getAttribute('data-pan-x')))
        .not.toBe(beforeX);
    } finally {
      await app.close();
    }
  });
});

test.describe('増分 5c — 選択を捨てない・鍵盤の持ち主・Esc の階段', () => {
  test('道具を持ち替えても選択が空にならない（docs/現状.md B28 の解消）', async () => {
    const { app, page } = await launchApp();
    try {
      const { faceId } = await commitOneFace(page);
      expect(faceId).not.toBe('');
      const active = page.getByTestId('app-active-feature');
      await expect(active).toHaveText(faceId);

      // 追加のツールへ替えると内部の `mode` も変わるので、編集のツールだけでなく全部を回す。
      for (const tool of [...ALL_TOOL_TESTIDS, 'tool-edit.select']) {
        await page.getByTestId(tool).click();
        await expect(active, `${tool} を構えたら選択が消えた`).toHaveText(faceId);
        // ここで Escape を挟まない。Escape は選択を外すので、ツールの切り替えで消えたのと区別できなくなる。
      }
    } finally {
      await app.close();
    }
  });

  test('Esc は 1 段ずつ戻り、連打すれば必ず素の状態になる（設計書 §D.4）', async () => {
    const { app, page } = await launchApp();
    try {
      const { faceId, cx, cy } = await commitOneFace(page);
      const active = page.getByTestId('app-active-feature');
      const activeTool = page.getByTestId('app-active-tool');

      await page.getByTestId('tool-edit.vertex').click();
      await expect(activeTool).toHaveText('edit.vertex');
      await page.mouse.click(cx, cy);
      await expect(active).toHaveText(faceId);

      // 頂点を選んでいなければ、最初に地物の選択が外れる。
      await page.keyboard.press('Escape');
      await expect(active).toHaveText('');
      await page.keyboard.press('Escape');
      await expect(activeTool).toHaveText('');
      await expect(page.getByTestId('tool-edit.select')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(active).toHaveText('');
      await expect(activeTool).toHaveText('');
    } finally {
      await app.close();
    }
  });

  test('所属変更を確定した直後の Ctrl+Z が効く（道具を外さずに）', async () => {
    // ツールを選んだままでも、下書きが空ならキーボードは地図が受けるので、確定直後の Ctrl+Z が効く。
    const { app, page } = await launchApp();
    try {
      const box = await (async () => {
        await armAddAreaTool(page);
        return addInputLayerBox(page);
      })();
      // セルの上下には世界の外があるので、固定の割合でセルを割ると北緯 90 度より上に出て置けない。
      const band = worldBand(box);
      const bandW = band.right - band.left;
      const bandH = band.bottom - band.top;
      const half = Math.round(Math.min(bandW, bandH) * 0.12);
      // 重ねると所属変更の確定で重なりの解決のダイアログが開き、キーボードはダイアログが受ける。ここで見たいのは
      // ダイアログが無いときの Ctrl+Z なので、3 つとも離して置く。
      const left = { x: band.left + bandW * 0.22, y: band.top + bandH * 0.62 };
      const right = { x: band.left + bandW * 0.78, y: band.top + bandH * 0.62 };
      const top = { x: band.left + bandW * 0.5, y: band.top + bandH * 0.22 };

      await drawFace(page, squareCorners(left.x, left.y, half), { name: 'A' });
      await armAddAreaTool(page);
      await drawFace(page, squareCorners(right.x, right.y, half), { name: 'B' });
      await armAddAreaTool(page);
      await drawFace(page, squareCorners(top.x, top.y, half), { name: 'C' });

      await page.getByTestId('tool-edit.reparent').click();
      await expect(page.getByTestId('reparent-input-layer')).toBeVisible();
      // 確定した直後の C が選択されているので、C が対象になっている。
      await expect(page.getByTestId('reparent-target')).not.toHaveText('');
      await page.mouse.click(right.x, right.y); // 新しい上位領域 = B
      const confirm = page.getByTestId('reparent-confirm');
      await expect(confirm).toBeEnabled();
      await confirm.click();
      // 地図で選んだ B が「既存から選ぶ」の初期値になっている。
      await expect(page.getByTestId('reparent-options-dialog')).toBeVisible();
      await page.getByTestId('reparent-options-confirm').click();
      await expect(page.getByTestId('reparent-options-dialog')).toHaveCount(0);

      await expect(page.getByTestId('app-focus-owner')).toHaveText('map');
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
    } finally {
      await app.close();
    }
  });
});

/**
 * 地図を 5×5 の格子で走査して、各点で入力を受ける要素の名前を返す。閉じたパネルが左上に残って下のクリックを奪う
 * 不具合（教訓 5.56）は閉じた状態でしか見つからず、開いたパネルが何を覆うかは開いた状態でしか分からないので、
 * 両方の状態で走査する。
 */
async function scanMapGrid(page: Page): Promise<string[]> {
  const b = (await page.getByTestId('map-input-layer').boundingBox())!;
  const out: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    for (let j = 0; j < 5; j += 1) {
      const x = b.x + (b.width * (i + 0.5)) / 5;
      const y = b.y + (b.height * (j + 0.5)) / 5;
      out.push(
        await page.evaluate(
          ({ px, py }) => {
            const el = document.elementFromPoint(px, py);
            if (el === null) return 'null';
            // `alertdialog` も数えないと、ダイアログの中の点が中の要素の testid で返り、地図に届いた点と紛れる。
            const panel = el.closest('[role="dialog"], [role="alertdialog"]');
            if (panel !== null) return `popover:${panel.getAttribute('data-testid') ?? '?'}`;
            return el.getAttribute('data-testid') ?? el.className.toString();
          },
          { px: x, py: y },
        ),
      );
    }
  }
  return out;
}

/**
 * 走査の結果が「地図へ届いている」と言えるかを確かめる:
 *   - どの点も、入力層・開いているダイアログやパネル・常設の部品（`MAP_CELL_PARTS`）のどれかへ届く
 *   - 常設の部品が覆う点は `covered` に名指しで書く（省略すると 1 点も覆わない）。数の余裕で見ると、地図の隅を覆う
 *     部品が増えても緑のままになる
 *   - ダイアログやパネルが開いていても、入力層へ届く点が 1 つ以上残る
 */
function expectMapReachable(
  hits: readonly string[],
  options: {
    readonly primary?: string;
    readonly extra?: readonly string[];
    /** 実際に点を覆う常設の部品。`extra`（いま開いているもの）は何点覆っても構わないので、ここには数えない。 */
    readonly covered?: readonly string[];
  } = {},
): void {
  const primary = options.primary ?? 'map-input-layer';
  const extra = options.extra ?? [];
  const allowed = new Set([primary, ...MAP_CELL_PARTS, ...extra]);
  for (const hit of hits) {
    expect(allowed.has(hit), `地図の点が ${hit} に奪われた`).toBe(true);
  }
  const covered = hits.filter((h) => h !== primary);
  const permanent = covered.filter((h) => !extra.includes(h));
  expect(
    [...new Set(permanent)].sort(),
    `常設の部品が覆った先: ${permanent.join(' / ') || '（なし）'}`,
  ).toEqual([...new Set(options.covered ?? [])].sort());
  if (covered.length > 0 && extra.length > 0) {
    expect(hits.filter((h) => h === primary).length).toBeGreaterThan(0);
  }
}

test.describe('増分 5d — 確定の列はオプションバーへ（地図に押せる部品を置かない）', () => {
  test('手順のある道具の確定・やめる・1 つ戻すが、すべてオプションバーに出る（U-10 / E-2）', async () => {
    const { app, page } = await launchApp();
    try {
      await commitOneFace(page);
      const optionBar = page.getByTestId('option-bar');
      const commitSlot = page.getByTestId('option-bar-commit');

      await page.getByTestId('tool-edit.knife').click();
      await expect(page.getByTestId('knife-confirm-cut')).toBeVisible();
      await expect(commitSlot).toContainText('分断線を確定');
      await expect(optionBar).toContainText('1 つ戻す');
      await expect(page.getByTestId('map-area')).not.toContainText('分断線を確定');
      await page.keyboard.press('Escape');

      for (const [tool, testId] of [
        ['tool-edit.reparent', 'reparent-confirm'],
        ['tool-edit.merge', 'merge-confirm'],
        ['tool-edit.ring', 'ring-edit-confirm'],
        ['tool-edit.drill', 'drill-confirm'],
      ] as const) {
        await page.getByTestId(tool).click();
        const button = page.getByTestId(testId);
        await expect(button, `${tool} の確定が帯に出ていない`).toBeVisible();
        await expect(
          commitSlot.getByTestId(testId),
          `${tool} の確定が確定欄の中に無い`,
        ).toHaveCount(1);
        await page.keyboard.press('Escape');
      }
    } finally {
      await app.close();
    }
  });

  /** ツールごとの入力層。`arm` はそのツールを選ぶ手順。 */
  const INPUT_BRIDGES: readonly {
    readonly ledger: string;
    readonly layer: string;
    readonly arm: (page: Page) => Promise<void>;
  }[] = [
    { ledger: '#1 面', layer: 'add-input-layer', arm: (p) => p.getByTestId('tool-add.area').click() },
    { ledger: '#1 線', layer: 'add-input-layer', arm: (p) => p.getByTestId('tool-add.line').click() },
    { ledger: '#1 点', layer: 'add-input-layer', arm: (p) => p.getByTestId('tool-add.point').click() },
    { ledger: '#1 分ける', layer: 'knife-input-layer', arm: (p) => p.getByTestId('tool-edit.knife').click() },
    { ledger: '#1 結ぶ', layer: 'merge-input-layer', arm: (p) => p.getByTestId('tool-edit.merge').click() },
    { ledger: '#1 所属', layer: 'reparent-input-layer', arm: (p) => p.getByTestId('tool-edit.reparent').click() },
    { ledger: '#1 輪郭', layer: 'ring-edit-input-layer', arm: (p) => p.getByTestId('tool-edit.ring').click() },
    { ledger: '#1 穴あけ', layer: 'drill-input-layer', arm: (p) => p.getByTestId('tool-edit.drill').click() },
    { ledger: '#1 測る', layer: 'survey-input-layer', arm: (p) => p.getByTestId('survey-toggle').click() },
  ];

  test('K-2: 台帳 #1 の入力ブリッジは、どれを構えても地図の 25 点をそのブリッジ 1 枚が受ける', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('map-area')).toBeVisible();
      expectMapReachable(await scanMapGrid(page));

      await leaveViewMode(page);
      for (const bridge of INPUT_BRIDGES) {
        await bridge.arm(page);
        await expect(page.getByTestId(bridge.layer)).toBeVisible();
        const hits = new Set(await scanMapGrid(page));
        expect(hits, `${bridge.ledger} を構えたら地図の当たりが奪われた`).toEqual(
          new Set([bridge.layer]),
        );
        // 測量は Escape では終わらないので、ボタンをもう一度押して戻す。
        if (bridge.layer === 'survey-input-layer') {
          await page.getByTestId('survey-toggle').click();
        } else {
          await page.keyboard.press('Escape');
        }
      }

      await page.getByTestId('tool-edit.select').click();
      expectMapReachable(await scanMapGrid(page));
    } finally {
      await app.close();
    }
  });

  test('K-2: 台帳のポップオーバー 4 枚は、開いていても閉じていても地図の当たりを奪わない', async () => {
    // 閉じたパネルが残る不具合（教訓 5.56）は閉じた状態でしか見つからないので、開閉の両方を走査する。
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('map-area')).toBeVisible();
      expectMapReachable(await scanMapGrid(page));

      // 深さ ▾
      await openDepthOptions(page);
      expectMapReachable(await scanMapGrid(page), {
        extra: ['popover:option-depth-panel'],
      });
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('option-depth-panel')).toBeHidden();
      expectMapReachable(await scanMapGrid(page));

      // 表示 ▾
      await page.getByTestId('option-display-button').click();
      await expect(page.getByTestId('option-display-panel')).toBeVisible();
      expectMapReachable(await scanMapGrid(page), {
        extra: ['popover:option-display-panel'],
      });
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('option-display-panel')).toBeHidden();
      expectMapReachable(await scanMapGrid(page));

      // 吸着 ▾（追加のツールを選んでから出る。地図は追加の入力層が受ける）
      await leaveViewMode(page);
      await page.getByTestId('tool-add.area').click();
      await page.getByTestId('option-snap-button').click();
      await expect(page.getByTestId('option-snap-panel')).toBeVisible();
      expectMapReachable(await scanMapGrid(page), {
        primary: 'add-input-layer',
        extra: ['popover:option-snap-panel'],
      });
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('option-snap-panel')).toBeHidden();
      expectMapReachable(await scanMapGrid(page), { primary: 'add-input-layer' });
      await page.keyboard.press('Escape');

      // 座標 ▾（測量を始めてから出る）
      await page.getByTestId('survey-toggle').click();
      await openSurveyCoords(page);
      expectMapReachable(await scanMapGrid(page), {
        primary: 'survey-input-layer',
        extra: ['popover:survey-coords-panel'],
      });
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('survey-coords-panel')).toBeHidden();
      expectMapReachable(await scanMapGrid(page), { primary: 'survey-input-layer' });
    } finally {
      await app.close();
    }
  });

  test('K-2: 台帳 #8 の「捨てますか」の板は本物のモーダルで、答えるまで背後へ抜けない', async () => {
    // 確認は背面を覆うモーダルなので、出ているあいだは 25 点すべてがモーダルに当たり、答えたら地図へ戻る。背面の
    // 覆いが無いと、ツールの入力層がダイアログの上に乗って［続ける］を押せなくなる。
    const { app, page } = await launchApp();
    try {
      await armAddAreaTool(page);
      const box = await addInputLayerBox(page);
      // 確定できる点数（面は 3 点）まで置くだけで確定しない。そのうえでツールを替えると確認が出る。
      await placeVertices(
        page,
        squareCorners(box.x + box.width / 2, box.y + box.height / 2, 60),
      );
      await page.getByTestId('tool-edit.select').click();
      await expect(page.getByTestId('add-draft-discard-confirm')).toBeVisible();

      for (const hit of await scanMapGrid(page)) {
        expect(
          ['add-draft-discard-confirm-backdrop', 'popover:add-draft-discard-confirm'],
          `板が出ているのに ${hit} へ抜けた`,
        ).toContain(hit);
      }
      await page.getByTestId('add-draft-discard-yes').click();
      await expect(page.getByTestId('add-draft-discard-confirm')).toHaveCount(0);
      expectMapReachable(await scanMapGrid(page));
    } finally {
      await app.close();
    }
  });

  // 本物のモーダル（背面の覆い＋`role="alertdialog"` / `"dialog"`）。出ているあいだは地図の 25 点すべてを受け止め、
  // 閉じたら 1 点も残らない。
  const imageDirs = createScratchDirs('tmap-e2e-k2-aspect-');
  test.afterEach(imageDirs.removeAll);

  const IMPACT_BOARDS: readonly {
    readonly ledger: string;
    readonly backdrop: string;
    readonly dialog: string;
    /**
     * 表示されたことを確認する要素（省略時は `dialog`）。`role="dialog"` のルート要素が大きさを持たないもの
     * （ファイル操作。中身は `DraggablePanel`）では、中身の testid を渡す。
     */
    readonly shown?: string;
    /** `app` は main 側の差し替えが要るもの（画像の選択）だけが使う。 */
    readonly open: (page: Page, app: ElectronApplication) => Promise<void>;
    readonly close: (page: Page) => Promise<void>;
  }[] = [
    {
      ledger: '#20 所属変更の 3 択',
      backdrop: 'reparent-options-backdrop',
      dialog: 'reparent-options-dialog',
      open: async (page) => {
        await commitOneFace(page);
        await enterEditMode(page);
        await page.getByTestId('tool-edit.reparent').click();
        await page.getByTestId('reparent-confirm-none').click();
      },
      close: (page) => page.getByTestId('reparent-options-cancel').click(),
    },
    {
      ledger: '#21 地物の削除の影響',
      backdrop: 'delete-impact-backdrop',
      dialog: 'delete-impact',
      open: async (page) => {
        const { faceId } = await commitOneFace(page);
        await enterEditMode(page);
        await page.getByTestId('sidebar-tab-list').click();
        await page.getByTestId(`feature-list-item-${faceId}`).click({ button: 'right' });
        await page.locator('[data-item-kind="delete"]').click();
      },
      close: (page) => page.getByTestId('delete-impact-cancel').click(),
    },
    {
      ledger: '#22 錨の削除の影響',
      backdrop: 'anchor-delete-impact-backdrop',
      dialog: 'anchor-delete-impact',
      open: async (page) => {
        await loadSyntheticNested(page, 2, [1000, 1200]);
        await enterEditMode(page);
        await jumpToYear(page, 1200);
        await page.getByTestId('sidebar-tab-list').click();
        await page.getByTestId('unified-list-filter').fill('合成の連邦');
        await page.getByTestId('feature-list-item-syn-nest-parent').click();
        await page.getByTestId('sidebar-tab-properties').click();
        await openPropertySection(page, 'anchor-section');
        await clickClearOfStickyBars(page.getByTestId('anchor-interval-summary-syn-nest-a-1200'));
        await clickClearOfStickyBars(page.getByTestId('anchor-interval-delete-syn-nest-a-1200'));
      },
      close: (page) => page.getByTestId('anchor-delete-impact-cancel').click(),
    },
    {
      ledger: '#23 輪郭の削除の影響',
      backdrop: 'ring-delete-impact-backdrop',
      dialog: 'ring-delete-impact',
      open: async (page) => {
        const { cx, cy } = await commitOneFace(page);
        await enterEditMode(page);
        await page.getByTestId('tool-edit.ring').click();
        const r = DEFAULT_FACE_HALF / 3;
        await page.mouse.click(cx, cy);
        await page.mouse.click(cx - r, cy - r);
        await page.mouse.click(cx + r, cy - r);
        await page.mouse.click(cx, cy + r);
        await page.getByTestId('ring-edit-confirm').click();
        await page.getByTestId('ring-edit-submode').click();
        await page.mouse.click(cx + DEFAULT_FACE_HALF * 0.7, cy);
        await page.mouse.click(cx, cy - r / 2);
      },
      close: (page) => page.getByTestId('ring-delete-impact-cancel').click(),
    },
    {
      ledger: '#24 頂点の削除の影響',
      backdrop: 'vertex-delete-impact-backdrop',
      dialog: 'vertex-delete-impact',
      open: async (page) => {
        const { corners } = await commitOneFace(page);
        await armVertexTool(page);
        const [vx, vy] = corners[0]!;
        await page.mouse.click(vx, vy, { button: 'right' });
        await page.locator('[data-item-kind="deleteVertex"]').click();
      },
      close: (page) => page.getByTestId('vertex-delete-impact-cancel').click(),
    },
    {
      ledger: '#25 種別ラベルを一括設定',
      backdrop: 'bulk-kind-backdrop',
      dialog: 'bulk-kind-dialog',
      open: async (page) => {
        const { faceId } = await commitOneFace(page);
        await enterEditMode(page);
        await page.getByTestId('sidebar-tab-list').click();
        await page.getByTestId(`ledger-mark-${faceId}`).check();
        await page.getByTestId(`feature-list-item-${faceId}`).click({ button: 'right' });
        await page.locator('[data-item-kind="bulkKindLabel"]').click();
      },
      close: (page) => page.getByTestId('bulk-kind-cancel').click(),
    },
    {
      ledger: '#26 集約地物を終わらせる前の影響',
      backdrop: 'end-here-impact-backdrop',
      dialog: 'end-here-impact',
      open: async (page) => {
        await loadSyntheticNested(page, 2, [1000]);
        await enterEditMode(page);
        await jumpToYear(page, 1500);
        await page.getByTestId('sidebar-tab-list').click();
        await page.getByTestId('unified-list-filter').fill('合成の連邦');
        await page.getByTestId('feature-list-item-syn-nest-parent').click();
        await page.getByTestId('sidebar-tab-properties').click();
        await page.getByTestId('end-here').click();
      },
      close: (page) => page.getByTestId('end-here-impact-cancel').click(),
    },
    // ファイル操作のダイアログなので、覆いは `file-ops-backdrop`、`role="dialog"` はルート要素の `pre-save-modal-root`。
    {
      ledger: '#27 保存の前の確認',
      backdrop: 'file-ops-backdrop',
      dialog: 'pre-save-modal-root',
      shown: 'pre-save-dialog',
      open: (page) => openPreSaveBoard(page),
      close: (page) => page.getByTestId('pre-save-cancel').click(),
    },
    // 設定ダイアログの上に出るので、閉じるときは設定ダイアログも閉じる。
    {
      ledger: '#30 背景地図の縦横比',
      backdrop: 'basemap-aspect-backdrop',
      dialog: 'basemap-aspect-dialog',
      open: async (page, app) => {
        await stubImagePicker(app, await writePng(page, imageDirs.make(), 300, 200));
        await openSettingsAndReplace(page);
      },
      close: async (page) => {
        await page.getByTestId('basemap-aspect-cancel').click();
        await page.getByTestId('settings-cancel').click();
        await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
      },
    },
    {
      ledger: '#31 右サイドバーの入力を捨てる前の確認',
      backdrop: 'draft-discard-confirm-backdrop',
      dialog: 'draft-discard-confirm',
      open: async (page) => {
        const { faceId } = await commitOneFace(page);
        await enterEditMode(page);
        await page.getByTestId('sidebar-tab-list').click();
        await page.getByTestId(`feature-list-item-${faceId}`).click();
        await page.getByTestId('sidebar-tab-properties').click();
        await page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel).fill('入力中');
        await page.getByTestId('menu-edit').click();
        await page.getByTestId('menu-items-edit').locator('[data-command="edit.deselect"]').click();
      },
      close: (page) => page.getByTestId('draft-discard-confirm-cancel').click(),
    },
  ];

  for (const board of IMPACT_BOARDS) {
    test(`K-2: 台帳 ${board.ledger} の板は本物のモーダルで、閉じたら居座らない`, async () => {
      const { app, page } = await launchApp();
      try {
        await board.open(page, app);
        await expect(page.getByTestId(board.shown ?? board.dialog)).toBeVisible();
        for (const hit of await scanMapGrid(page)) {
          expect(
            [board.backdrop, `popover:${board.dialog}`],
            `板が出ているのに ${hit} へ抜けた`,
          ).toContain(hit);
        }
        await board.close(page);
        await expect(page.getByTestId(board.dialog)).toHaveCount(0);
        for (const hit of await scanMapGrid(page)) {
          expect([board.backdrop, `popover:${board.dialog}`], `閉じた板が ${hit} に居座った`).not.toContain(
            hit,
          );
        }
      } finally {
        await app.close();
      }
    });
  }

  test('K-2: 台帳 #12 の頂点の候補一覧は、出ていても地図の他所の押下が入力層に届き、閉じたら居座らない', async () => {
    // 候補一覧は一時的なポップアップなので、覆ってよいのは一覧の矩形だけ。
    const { app, page } = await launchApp();
    try {
      const at = await openVertexCandidatesOnTinySquare(page);
      const hits = await scanMapGrid(page);
      expectMapReachable(hits, { extra: ['popover:vertex-candidates'] });
      const b = (await page.getByTestId('map-input-layer').boundingBox())!;
      const elsewhere = { x: b.x + b.width * 0.1, y: b.y + b.height * 0.9 };
      expect(Math.hypot(elsewhere.x - at.x, elsewhere.y - at.y)).toBeGreaterThan(100);
      await page.mouse.click(elsewhere.x, elsewhere.y);
      await expect(page.getByTestId('vertex-candidates')).toHaveCount(0);
      expectMapReachable(await scanMapGrid(page));
      await page.mouse.click(at.x, at.y);
      await expect(page.getByTestId('vertex-candidates')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('vertex-candidates')).toHaveCount(0);
      expectMapReachable(await scanMapGrid(page));
    } finally {
      await app.close();
    }
  });

  test('K-2: 初回起動のガイドが出ていても、地図の 25 点はすべて地図へ届く', async () => {
    // ガイドは地図の外に置くものなので、出ていても地図を 1 点も覆わない。
    const { app, page } = await launchApp({ keepFirstRunGuide: true });
    try {
      await expect(page.getByTestId('first-run-guide')).toBeVisible();
      expectMapReachable(await scanMapGrid(page));
    } finally {
      await app.close();
    }
  });
});

/** 要素の中身が縦にあふれている量（`overflow-y: auto` なら、正のとき縦スクロールバーが出る）。 */
async function verticalOverflow(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el === null) throw new Error(`要素が無い: ${sel}`);
    return el.scrollHeight - el.clientHeight;
  }, selector);
}

/** 縦スクロールバーが実際に占めている幅（外寸 − 内寸 − 枠線）。 */
async function scrollbarWidth(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!(el instanceof HTMLElement)) throw new Error(`要素が無い: ${sel}`);
    const cs = getComputedStyle(el);
    const border = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    return el.offsetWidth - el.clientWidth - border;
  }, selector);
}

/** オプションバーの設定欄の左右の端と、そこからはみ出した部品（出ていない部品は数えない）。 */
async function settingsOverflow(page: Page): Promise<{
  readonly frame: { readonly left: number; readonly right: number };
  readonly escapees: readonly { readonly id: string; readonly left: number; readonly right: number }[];
}> {
  return page.getByTestId('option-bar-settings').evaluate((box) => {
    const frame = box.getBoundingClientRect();
    const escapees = Array.from(box.querySelectorAll('[data-testid]'))
      .map((el) => ({ id: el.getAttribute('data-testid') ?? '?', r: el.getBoundingClientRect() }))
      .filter(({ r }) => (r.width !== 0 || r.height !== 0) && (r.left < frame.left - 1 || r.right > frame.right + 1))
      .map(({ id, r }) => ({ id, left: Math.round(r.left), right: Math.round(r.right) }));
    return { frame: { left: Math.round(frame.left), right: Math.round(frame.right) }, escapees };
  });
}

/** ウィンドウの大きさを変えたあと、対象の矩形が落ち着く（同じ値が 2 回続く）まで待つ。 */
async function settleLayout(page: Page, testId: string): Promise<void> {
  let last = '';
  await expect
    .poll(async () => {
      const box = await page.getByTestId(testId).boundingBox();
      const now = box === null ? '' : `${box.x},${box.y},${box.width},${box.height}`;
      const stable = now !== '' && now === last;
      last = now;
      return stable;
    })
    .toBe(true);
}

test.describe('手直し D1 — 鍵はアプリバー右端の 96px 枠', () => {
  test('鍵はアプリバーの中の 96px 枠に居て、2 状態とも文字が切れない', async () => {
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(page.getByTestId('mode-view')).toBeVisible();
      await settleLayout(page, 'app-shell-lock');

      const placement = await page.getByTestId('mode-view').evaluate((el) => ({
        parent: el.parentElement?.getAttribute('data-testid') ?? '',
        inAppBar: el.closest('.app-shell__menubar') !== null,
        inRail: el.closest('[data-testid="toolbar"]') !== null,
      }));
      expect(placement.parent).toBe('app-shell-lock');
      expect(placement.inAppBar, '鍵がアプリバーの外に居る').toBe(true);
      expect(placement.inRail, '鍵がまだ左のレールに居る').toBe(false);

      const bar = await page.locator('.app-shell__menubar').boundingBox();
      expect(bar).not.toBeNull();
      const frameBefore = await rectOf(page, 'app-shell-lock');
      expect(
        Math.abs(frameBefore.x + frameBefore.width - (bar!.x + bar!.width)),
        '鍵がアプリバーの右端に付いていない',
      ).toBeLessThanOrEqual(1);

      for (const expectedMode of ['view', 'edit'] as const) {
        await expect(page.getByTestId('app-mode')).toHaveText(expectedMode);
        const frame = await rectOf(page, 'app-shell-lock');
        expect(frame.width, `${expectedMode} で鍵の枠が 96px でない`).toBe(96);
        const clip = await page
          .getByTestId('mode-view')
          .evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
        expect(
          clip.scroll,
          `${expectedMode} で鍵の文字が切れている（${clip.scroll} > ${clip.client}）`,
        ).toBeLessThanOrEqual(clip.client);
        if (expectedMode === 'view') await page.getByTestId('mode-view').click();
      }
    } finally {
      await app.close();
    }
  });
});

test.describe('手直し D2 — 左のレールは縦に収まり、文字も切れない', () => {
  test('1280×800 でも 1366×768 でも、レールに縦スクロールバーが出ない', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('toolbar')).toBeVisible();
      for (const [width, height] of [
        [1280, 800],
        [1366, 768],
      ] as const) {
        await page.setViewportSize({ width, height });
        await settleLayout(page, 'toolbar');

        const over = await verticalOverflow(page, '.app-shell__toolbar');
        expect(
          over,
          `${width}×${height} でレールが縦に ${over}px あふれている`,
        ).toBeLessThanOrEqual(1);
        // あふれの実害は、スクロールバーが出てツールの幅がさらに狭まること。
        const bar = await scrollbarWidth(page, '.app-shell__toolbar');
        expect(
          bar,
          `${width}×${height} でレールに縦スクロールバーが出ている（${bar}px）`,
        ).toBeLessThanOrEqual(1);
      }
    } finally {
      await app.close();
    }
  });

  test('レールには道具 12 個だけが並び、どれも文字が切れない', async () => {
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(page.getByTestId('toolbar')).toBeVisible();
      await settleLayout(page, 'toolbar');

      const report = await page.evaluate(() => {
        const rail = document.querySelector('[data-testid="toolbar"]');
        if (rail === null) throw new Error('レールが無い');
        const buttons = Array.from(rail.querySelectorAll('button'));
        return {
          ids: buttons.map((b) => b.getAttribute('data-testid') ?? '?'),
          clipped: buttons
            .filter((b) => b.scrollWidth > b.clientWidth)
            .map((b) => ({
              id: b.getAttribute('data-testid') ?? '?',
              text: (b.textContent ?? '').trim(),
              scroll: b.scrollWidth,
              client: b.clientWidth,
            })),
        };
      });

      // ツール 11 個（ALL_TOOLS）＋「測る」1 個。鍵はアプリバーにある。
      expect(report.ids, `レールのボタン: ${report.ids.join(' / ')}`).toHaveLength(12);
      expect(report.ids).not.toContain('mode-view');
      expect(report.ids).toContain('survey-toggle');
      expect(
        report.clipped,
        `文字が切れている道具: ${JSON.stringify(report.clipped)}`,
      ).toEqual([]);
    } finally {
      await app.close();
    }
  });
});

test.describe('手直し D3 — 設定欄の畳み「≫」', () => {
  test('どの窓幅でも設定欄の部品は枠に収まり、「表示 ▾」に必ず手が届く', async () => {
    // `scrollWidth` には、左へはみ出す部品と、自分の中で切られて縮む部品が出ないので、部品ごとの矩形を枠と比べる
    // （教訓 5.74）。
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('option-bar-settings')).toBeVisible();

      for (const width of [800, 960, 1120, 1280, 1920]) {
        await page.setViewportSize({ width, height: 800 });
        await settleLayout(page, 'option-bar-settings');

        const report = await settingsOverflow(page);
        expect(
          report.escapees,
          `窓幅 ${width} で設定欄（${report.frame.left}〜${report.frame.right}）から` +
            `はみ出した部品: ${JSON.stringify(report.escapees)}`,
        ).toEqual([]);

        // 「表示 ▾」には必ず手が届く（帯に出ているか、「≫」を開けば出る）。
        const display = page.getByTestId('option-display-button');
        const overflow = page.getByTestId('option-bar-overflow');
        let openedOverflow = false;
        if (!(await display.isVisible())) {
          await expect(
            overflow,
            `窓幅 ${width} で「表示 ▾」が帯から消えたのに「≫」が出ていない`,
          ).toBeVisible();
          await overflow.click();
          await expect(page.getByTestId('option-bar-overflow-panel')).toBeVisible();
          openedOverflow = true;
        }
        await expect(display, `窓幅 ${width} で「表示 ▾」に手が届かない`).toBeVisible();
        await expect(display).toBeEnabled();

        await display.click();
        await expect(page.getByTestId('option-display-panel')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('option-display-panel')).toBeHidden();
        if (openedOverflow) {
          await page.keyboard.press('Escape');
          await expect(page.getByTestId('option-bar-overflow-panel')).toBeHidden();
        }
      }
    } finally {
      await app.close();
    }
  });

  test('K-2: 「≫」は開いていても閉じていても地図の当たりを奪わない', async () => {
    // 閉じているのにパネルが左上に残る不具合は閉じた状態でしか見つからないので、開閉の両方を走査する。
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width: 800, height: 600 });
      await expect(page.getByTestId('map-area')).toBeVisible();
      await settleLayout(page, 'option-bar-settings');

      const overflow = page.getByTestId('option-bar-overflow');
      if ((await overflow.count()) === 0) {
        // 折りたたむ必要が無ければ、パネルが無いことだけを確かめて終える。
        await expect(page.getByTestId('option-bar-overflow-panel')).toHaveCount(0);
        return;
      }

      // 800×600 では地図が小さく、走査の点が右下のズームと全体表示に当たる。
      const zoomParts = ['map-zoom-in', 'map-fit-all'];
      expectMapReachable(await scanMapGrid(page), { covered: zoomParts });

      await overflow.click();
      await expect(page.getByTestId('option-bar-overflow-panel')).toBeVisible();
      expectMapReachable(await scanMapGrid(page), {
        extra: ['popover:option-bar-overflow-panel'],
        covered: zoomParts,
      });

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('option-bar-overflow-panel')).toBeHidden();
      expectMapReachable(await scanMapGrid(page), { covered: zoomParts });
    } finally {
      await app.close();
    }
  });
});

// Escape で 1 段ずつ戻る動きは、ツールのリスナーと全体のリスナーが 1 つのキー入力を分け合う結果である。単体テスト
// ではツール側しか動かないので、ここで通して確かめる。

test.describe('増分 5 の手直し B1 — Esc の階段は 1 回で 1 段だけ下りる', () => {
  test('分ける: 点列 → 対象 → 地物 → 道具、の順に 1 段ずつ戻る', async () => {
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);

      await page.getByTestId('tool-edit.knife').click();
      await expect(page.getByTestId('knife-input-layer')).toBeVisible();
      // 確定した面が選択されているので、ツールを選んだ時に対象になっている。
      await expect(page.getByTestId('knife-tool')).toHaveAttribute('data-flow', 'drawing-cut');
      await page.mouse.click(cx - 200, cy);
      await page.mouse.click(cx + 200, cy);
      await expect(page.getByTestId('knife-cut-count')).toHaveText('2');

      // 点列だけが消える。分断線 2 点は確定できる点数なので 1 度聞かれる。もう一度の Escape は「破棄する」になる。
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('knife-draft-discard-confirm')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('knife-draft-discard-confirm')).toHaveCount(0);
      await expect(page.getByTestId('knife-cut-count')).toHaveText('0');
      await expect(page.getByTestId('knife-tool')).toHaveAttribute('data-flow', 'drawing-cut');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.knife');

      // 対象だけが外れ、元からの選択とツールは残る。
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('knife-tool')).toHaveAttribute(
        'data-flow',
        'selecting-target',
      );
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.knife');
      await expect(page.getByTestId('app-active-feature')).not.toHaveText('');

      // ツールは何もせず、全体の Escape が地物の選択を外す。
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.knife');

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-tool')).toHaveText('');
      await expect(page.getByTestId('knife-tool')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test('結ぶ: 元からの選択は、対象を外す Escape で巻き添えにならない', async () => {
    // 結合のツールは `activeFeature` を書き換えないので、取りやめのときに選択を消してはいけない。
    const { app, page } = await launchApp();
    try {
      // 他の面の内側には頂点を置けないので、離して 2 つ描く。固定 px ではウィンドウの大きさで位置がずれるので、
      // 入力層の実寸から計算する。
      await armAddAreaTool(page);
      const box = await addInputLayerBox(page);
      const half = Math.round(Math.min(box.width, box.height) * 0.14);
      const leftX = box.x + box.width * 0.28;
      const rightX = box.x + box.width * 0.72;
      const midY = box.y + box.height * 0.5;
      const firstId = await drawFace(page, squareCorners(leftX, midY, half), { name: 'A' });
      await armAddAreaTool(page);
      await drawFace(page, squareCorners(rightX, midY, half), { name: 'B' });

      await page.getByTestId('tool-edit.select').click();
      await page.mouse.click(leftX, midY);
      await expect(page.getByTestId('app-active-feature')).toHaveText(firstId);

      // 結合を選ぶと 1 つ目の面が最初の対象になる。2 つ目の面を足しても、選択は書き換わらない。
      await page.getByTestId('tool-edit.merge').click();
      await expect(page.getByTestId('merge-input-layer')).toBeVisible();
      await expect(page.getByTestId('merge-target-count')).toHaveText('1');
      await page.mouse.click(rightX, midY);
      await expect(page.getByTestId('merge-target-count')).toHaveText('2');
      await expect(page.getByTestId('app-active-feature')).toHaveText(firstId);

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('merge-target-count')).toHaveText('0');
      await expect(page.getByTestId('app-active-feature')).toHaveText(firstId);
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.merge');

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.merge');

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-tool')).toHaveText('');
    } finally {
      await app.close();
    }
  });
});

test.describe('増分 5 の手直し B3 — 案内・断り・対象欄はオプションバーが出す', () => {
  test('所属変更: 案内の文は地図に描かれず、帯の「次の一手」に出る', async () => {
    // 案内の文はオプションバーに出す。地図の側にも出すと、同じ文が二重に見える。
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      await armToolUnselected(page, 'edit.reparent');
      await expect(page.getByTestId('reparent-input-layer')).toBeVisible();

      await expect(page.getByTestId('reparent-guide')).toBeHidden();
      await expect(page.getByTestId('option-bar-next-step')).toHaveText(REPARENT_STRINGS.guidePickTarget);

      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('option-bar-stage')).toHaveText('手順 2/3');
      await expect(page.getByTestId('option-bar-target')).toContainText('→ 上位領域: ?');
    } finally {
      await app.close();
    }
  });

  test('分割: 選択している面が対象になり、もう一度クリックしても外れない。［選択を解除］で選び直せる（B590）', async () => {
    const { app, page } = await launchApp();
    try {
      const { faceId, cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.select').click();
      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

      await page.getByTestId('tool-edit.knife').click();
      const stage = page.getByTestId('option-bar-stage');
      const target = page.getByTestId('option-bar-target');
      await expect(stage).toHaveText('手順 2/4');
      await expect(target).not.toContainText('未選択');

      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('knife-point-count')).toHaveText('1');
      await expect(stage).toHaveText('手順 2/4');

      await page.getByTestId('knife-clear').click();
      await expect(stage).toHaveText('手順 1/4');
      await expect(target).toContainText('未選択');
      await page.mouse.click(cx, cy);
      await expect(stage).toHaveText('手順 2/4');
    } finally {
      await app.close();
    }
  });
});

test.describe('増分 5 の手直し B4 — 最上位へは、何が起きるかを見せてから確定する', () => {
  test('［最上位へ（所属を外す）］は押した瞬間には確定せず、確認の板を出す', async () => {
    // ［最上位へ］は、「独立」が選ばれた状態でダイアログを開く。描いただけの面にはもともと所属が無いので、所属しなく
    // なるとは言わない（`reparent-detach-confirm` は所属のある地物のときだけ出る。inc7-structure が確かめる）。
    const { app, page } = await launchApp();
    try {
      await commitOneFace(page);
      await page.getByTestId('tool-edit.reparent').click();
      await expect(page.getByTestId('reparent-target')).not.toHaveText('');

      const detach = page.getByTestId('reparent-confirm-none');
      await expect(detach).toBeEnabled();
      await detach.click();

      const dialog = page.getByTestId('reparent-options-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute('role', 'dialog');
      await expect(dialog).toHaveAttribute('aria-modal', 'true');
      await expect(page.getByTestId('reparent-parent-none')).toBeChecked();
      await expect(page.getByTestId('reparent-preview')).toContainText(
        '1 件をどこにも所属しない状態（最上位）にします。',
      );
      await expect(page.getByTestId('reparent-detach-confirm')).toHaveCount(0);
      // キーボードはダイアログが受ける（背後で保存や削除が走らない）。
      await expect(page.getByTestId('app-focus-owner')).toHaveText('modal');

      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('reparent-target')).not.toHaveText('');
      await expect(page.getByTestId('app-focus-owner')).not.toHaveText('modal');
    } finally {
      await app.close();
    }
  });
});

// 続けて分割できるように、確定してもツールは残り、次の対象を待つ。
test(
  '増分 5 の手直し B2 — 分けるを確定しても道具は残る',
  async () => {
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.knife').click();
      await page.mouse.click(cx - 200, cy);
      await page.mouse.click(cx + 200, cy);
      await page.getByTestId('knife-confirm-cut').click();
      await page.getByTestId('knife-confirm-inheritor').click();
      await page.getByTestId('add-save').click();

      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.knife');
      await expect(page.getByTestId('knife-tool')).toHaveAttribute(
        'data-flow',
        'selecting-target',
      );
      await expect(page.getByTestId('app-focus-owner')).toHaveText('map');
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
    } finally {
      await app.close();
    }
  },
);

// 地図の中央にダイアログを出すと、いま切った／くり抜いた形を覆って、見ながら名前を入れられない。右サイドバーなら
// 覆わない。要素が実際に見えているかは jsdom では測れないので、地図の中に見える `*-props` が無いことをここで見る。
test.describe('司令塔の決定 (5) — 切った側・穴あけの新地物の素性は右パネルで入れる', () => {
  test('分ける: 継承先を決めたあと、新しい地物の素性は右パネルで入れる', async () => {
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.knife').click();
      await page.mouse.click(cx - 200, cy); // 面の外
      await page.mouse.click(cx + 200, cy); // 面の外（貫く）
      await page.getByTestId('knife-confirm-cut').click();
      await page.getByTestId('knife-confirm-inheritor').click();

      // 地図の中に残っているのは、`hidden` の観測用の要素だけ。
      const mapProps = page.getByTestId('map-area').getByTestId('knife-props');
      await expect(mapProps).toHaveCount(1);
      await expect(mapProps).toBeHidden();

      const form = page.getByTestId('sidebar').getByTestId('add-property-form');
      await expect(form).toBeVisible();
      // 上位領域は元の面から継ぐので、欄を出すと選んでも反映されない。
      await expect(page.getByTestId('add-parent')).toHaveCount(0);
      // 保存は右サイドバーが持つので、オプションバーは［キャンセル］だけ。
      await expect(page.getByTestId('knife-cancel')).toBeVisible();

      await page.getByTestId('add-name').fill('切り分けた側');
      await page.getByTestId('add-save').click();
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      await expect(page.getByTestId('knife-tool')).toHaveAttribute(
        'data-flow',
        'selecting-target',
      );
    } finally {
      await app.close();
    }
  });

  test('穴あけ: くり抜く形を確定したあと、新しい地物の素性は右パネルで入れる', async () => {
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.drill').click();
      await page.mouse.click(cx, cy); // 対象を選ぶ（頂点は置かれない）
      // くり抜く形（面は半径 120px なので、完全に内側）。
      await page.mouse.click(cx - 40, cy - 40);
      await page.mouse.click(cx + 40, cy - 40);
      await page.mouse.click(cx, cy + 40);
      await page.getByTestId('drill-confirm').click();

      const mapProps = page.getByTestId('map-area').getByTestId('drill-props');
      await expect(mapProps).toHaveCount(1);
      await expect(mapProps).toBeHidden();

      const form = page.getByTestId('sidebar').getByTestId('add-property-form');
      await expect(form).toBeVisible();
      await expect(page.getByTestId('add-parent')).toHaveCount(0);
      // ［1 つ戻す］が残っていると、確定済みの形から頂点が気づかないうちに 1 つ減る。
      await expect(page.getByTestId('drill-cancel')).toBeVisible();
      await expect(page.getByTestId('drill-confirm')).toHaveCount(0);
      await expect(page.getByTestId('drill-undo')).toHaveCount(0);

      await page.getByTestId('add-name').fill('くり抜いた中身');
      await page.getByTestId('add-save').click();
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      await expect(page.getByTestId('drill-tool')).toHaveAttribute(
        'data-flow',
        'selecting-target',
      );
    } finally {
      await app.close();
    }
  });
});

async function topmostTestIdAt(page: Page, x: number, y: number): Promise<string> {
  return page.evaluate(
    ({ px, py }) => {
      const el = document.elementFromPoint(px, py);
      if (el === null) return 'null';
      const named = el.closest('[data-testid]');
      return named?.getAttribute('data-testid') ?? el.className.toString();
    },
    { px: x, py: y },
  );
}

async function topmostTestIdOver(page: Page, testId: string): Promise<string> {
  const box = await page.getByTestId(testId).boundingBox();
  expect(box, `${testId} の矩形が取れない`).not.toBeNull();
  const b = box!;
  return topmostTestIdAt(page, b.x + b.width / 2, b.y + b.height / 2);
}

test.describe('手直し 2 回目 (1) — 捨てる前の確認は本物のモーダル', () => {
  test('確定できる下書き中にナイフへ持ち替えても、板をマウスで押せて、地図はナイフに届かない', async () => {
    const { app, page } = await launchApp();
    try {
      await armAddAreaTool(page);
      const box = await addInputLayerBox(page);
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await placeVertices(page, squareCorners(cx, cy, 60));
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');

      await page.getByTestId('tool-edit.knife').click();
      const confirm = page.getByTestId('add-draft-discard-confirm');
      await expect(confirm).toBeVisible();

      await expect(
        page.getByTestId('app-active-tool'),
        '板が出ているのに切替先が構えられている',
      ).toHaveText('add.area');
      await expect(page.getByTestId('knife-input-layer')).toHaveCount(0);
      await expect(page.getByTestId('tool-edit.knife')).toHaveAttribute('aria-pressed', 'false');

      expect(
        await topmostTestIdOver(page, 'add-draft-discard-no'),
        '［続ける］の上に別の層が乗っている',
      ).toBe('add-draft-discard-no');
      expect(await topmostTestIdOver(page, 'add-draft-discard-yes')).toBe('add-draft-discard-yes');

      for (const hit of await scanMapGrid(page)) {
        expect(
          ['add-draft-discard-confirm-backdrop', 'popover:add-draft-discard-confirm'],
          `板が出ているのに ${hit} へ抜けた`,
        ).toContain(hit);
      }

      // `force` を使わずに押せる。
      await page.getByTestId('add-draft-discard-no').click();
      await expect(confirm).toHaveCount(0);
      await expect(page.getByTestId('app-active-tool')).toHaveText('add.area');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');

      await page.getByTestId('tool-edit.knife').click();
      await expect(confirm).toBeVisible();
      await page.getByTestId('add-draft-discard-yes').click();
      await expect(confirm).toHaveCount(0);
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.knife');
      await expect(page.getByTestId('knife-input-layer')).toBeVisible();
      expectMapReachable(await scanMapGrid(page), { primary: 'knife-input-layer' });
    } finally {
      await app.close();
    }
  });

  test('鍵を閉じる経路でも、答えるまで「読むだけ」にならない', async () => {
    // 先に鍵が閉じると、読むだけなのに下書きが残る状態ができ、確認なしで閲覧へ抜けられてしまう。
    const { app, page } = await launchApp();
    try {
      await armAddAreaTool(page);
      const box = await addInputLayerBox(page);
      await placeVertices(
        page,
        squareCorners(box.x + box.width / 2, box.y + box.height / 2, 60),
      );
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');

      await page.getByTestId('mode-view').click();
      const confirm = page.getByTestId('add-draft-discard-confirm');
      await expect(confirm).toBeVisible();
      await expect(page.getByTestId('app-mode')).toHaveText('add');
      await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'false');

      await page.getByTestId('add-draft-discard-no').click();
      await expect(confirm).toHaveCount(0);
      await expect(page.getByTestId('app-mode')).toHaveText('add');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');

      await page.getByTestId('mode-view').click();
      await expect(confirm).toBeVisible();
      await page.getByTestId('add-draft-discard-yes').click();
      await expect(confirm).toHaveCount(0);
      await expect(page.getByTestId('app-mode')).toHaveText('view');
    } finally {
      await app.close();
    }
  });
});

test.describe('手直し 2 回目 (2) — 右パネルの素性入力でも Escape が効く', () => {
  test('分ける: 空欄なら 1 回で対象を離し、打ちかけがあれば 1 度聞く', async () => {
    // 名前欄に焦点があるあいだも、Escape をツールが受ける。
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.knife').click();
      await page.mouse.click(cx - 200, cy);
      await page.mouse.click(cx + 200, cy);
      await page.getByTestId('knife-confirm-cut').click();
      await page.getByTestId('knife-confirm-inheritor').click();
      await expect(page.getByTestId('add-name')).toBeVisible();

      // 空欄なら 1 回でやめる。ツールは残る。
      await page.getByTestId('add-name').focus();
      await expect(page.getByTestId('app-focus-owner')).toHaveText('text');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      await expect(page.getByTestId('knife-tool')).toHaveAttribute(
        'data-flow',
        'selecting-target',
      );
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.knife');

      // 入力の途中なら 1 度聞く。
      await page.mouse.click(cx, cy);
      await page.mouse.click(cx - 200, cy + 40);
      await page.mouse.click(cx + 200, cy + 40);
      await page.getByTestId('knife-confirm-cut').click();
      await page.getByTestId('knife-confirm-inheritor').click();
      await page.getByTestId('add-name').fill('打ちかけ');
      await page.keyboard.press('Escape');
      const confirm = page.getByTestId('knife-draft-discard-confirm');
      await expect(confirm).toBeVisible();
      await page.getByTestId('knife-draft-discard-no').click();
      await expect(confirm).toHaveCount(0);
      await expect(page.getByTestId('add-name')).toHaveValue('打ちかけ');

      // 確認が出ているときの Escape は「破棄する」になる。
      await page.getByTestId('add-name').focus();
      await page.keyboard.press('Escape');
      await expect(confirm).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(confirm).toHaveCount(0);
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      await expect(page.getByTestId('knife-tool')).toHaveAttribute(
        'data-flow',
        'selecting-target',
      );
    } finally {
      await app.close();
    }
  });

  test('穴あけ: 空欄なら 1 回で対象を離し、打ちかけがあれば 1 度聞く', async () => {
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.drill').click();
      await page.mouse.click(cx, cy);
      await page.mouse.click(cx - 40, cy - 40);
      await page.mouse.click(cx + 40, cy - 40);
      await page.mouse.click(cx, cy + 40);
      await page.getByTestId('drill-confirm').click();
      await expect(page.getByTestId('add-name')).toBeVisible();

      await page.getByTestId('add-name').focus();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      await expect(page.getByTestId('drill-tool')).toHaveAttribute(
        'data-flow',
        'selecting-target',
      );
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.drill');

      await page.mouse.click(cx, cy);
      await page.mouse.click(cx - 40, cy - 40);
      await page.mouse.click(cx + 40, cy - 40);
      await page.mouse.click(cx, cy + 40);
      await page.getByTestId('drill-confirm').click();
      await page.getByTestId('add-name').fill('打ちかけ');
      await page.keyboard.press('Escape');
      const confirm = page.getByTestId('drill-draft-discard-confirm');
      await expect(confirm).toBeVisible();
      await page.getByTestId('drill-draft-discard-no').click();
      await expect(confirm).toHaveCount(0);
      await expect(page.getByTestId('add-name')).toHaveValue('打ちかけ');

      await page.getByTestId('add-name').focus();
      await page.keyboard.press('Escape');
      await expect(confirm).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(confirm).toHaveCount(0);
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
});

test.describe('手直し 2 回目 (3) — 手順のある道具から降りても帯が踏み消されない', () => {
  test('5 道具 × 選択・頂点・動かす・測る の 20 通りで、対象欄と帯が残る', async () => {
    // ツールの後片付けは 1 コミット遅れて走るので、替えた先のツールが先に書いた対象名や帯を消しうる。
    const { app, page } = await launchApp();
    try {
      const { faceId, cx, cy } = await commitOneFace(page);
      const stepTools = [
        'edit.knife',
        'edit.merge',
        'edit.reparent',
        'edit.ring',
        'edit.drill',
      ] as const;
      const plainTools = ['edit.select', 'edit.vertex', 'edit.move'] as const;

      for (const from of stepTools) {
        for (const to of [...plainTools, 'survey'] as const) {
          await page.getByTestId('tool-edit.select').click();
          await page.mouse.click(cx, cy);
          await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

          await page.getByTestId(`tool-${from}`).click();
          await expect(page.getByTestId('app-active-tool')).toHaveText(from);

          if (to === 'survey') {
            await page.getByTestId('survey-toggle').click();
            await expect(
              page.getByTestId('option-bar-tool'),
              `${from} → 測る で道具名が踏み消された`,
            ).toHaveText('📏 測量');
            await expect(
              page.getByTestId('option-bar-target'),
              `${from} → 測る で対象欄が踏み消された`,
            ).not.toHaveText('（未選択）');
            await expect(
              page.getByTestId('option-bar-commit'),
              `${from} → 測る で確定欄が踏み消された`,
            ).toContainText('測量を終了');
            await page.getByTestId('survey-toggle').click();
          } else {
            await page.getByTestId(`tool-${to}`).click();
            await expect(page.getByTestId('app-active-tool')).toHaveText(to);
            await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
            await expect(
              page.getByTestId('option-bar-target'),
              `${from} → ${to} で対象欄が「（未選択）」で固まった`,
            ).not.toHaveText('（未選択）');
          }
        }
      }
    } finally {
      await app.close();
    }
  });
});

test.describe('手直し 2 回目 (4) — 道具を構えても「≫」が設定欄からこぼれない', () => {
  test('面・分ける・測る を構えた 1024〜1280px で「≫」が設定欄の中に完全に見える', async () => {
    // 設定欄に割り当てる幅の計算が実際の幅とずれると、右端の「≫」が欄の外へ出て、`overflow: hidden` で見えないまま
    // 格子・深さに手が届かなくなる。
    const { app, page } = await launchApp();
    try {
      await leaveViewMode(page);
      for (const arm of ['add.area', 'edit.knife', 'survey'] as const) {
        if (arm === 'survey') await page.getByTestId('survey-toggle').click();
        else await page.getByTestId(`tool-${arm}`).click();

        for (const width of [1024, 1060, 1120, 1200, 1280]) {
          await page.setViewportSize({ width, height: 800 });
          await settleLayout(page, 'option-bar-settings');

          const report = await settingsOverflow(page);
          expect(
            report.escapees,
            `${arm} を構えた窓幅 ${width} で設定欄（${report.frame.left}〜` +
              `${report.frame.right}）からはみ出した部品: ${JSON.stringify(report.escapees)}`,
          ).toEqual([]);

          const overflow = page.getByTestId('option-bar-overflow');
          if ((await overflow.count()) === 0) continue;
          expect(
            await topmostTestIdOver(page, 'option-bar-overflow'),
            `${arm} / ${width}px で「≫」が別の層に覆われている`,
          ).toBe('option-bar-overflow');
          await overflow.click();
          await expect(page.getByTestId('option-bar-overflow-panel')).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(page.getByTestId('option-bar-overflow-panel')).toBeHidden();
        }

        await page.setViewportSize({ width: 1280, height: 800 });
        if (arm === 'survey') await page.getByTestId('survey-toggle').click();
        else await page.getByTestId('tool-edit.select').click();
      }
    } finally {
      await app.close();
    }
  });
});

test.describe('手直し 2 回目 (5) — 対象を離しても元の選択は残り、確定できる点列は聞いてから捨てる', () => {
  test('分ける・輪郭・穴あけ: 対象を離しても、道具の外で選んでいた地物は選ばれたまま', async () => {
    const { app, page } = await launchApp();
    try {
      // 他の面の内側には頂点を置けないので、離して 2 つ描く。
      await armAddAreaTool(page);
      const box = await addInputLayerBox(page);
      const half = Math.round(Math.min(box.width, box.height) * 0.14);
      const leftX = box.x + box.width * 0.28;
      const rightX = box.x + box.width * 0.72;
      const midY = box.y + box.height * 0.5;
      const firstId = await drawFace(page, squareCorners(leftX, midY, half), { name: 'X' });
      await armAddAreaTool(page);
      await drawFace(page, squareCorners(rightX, midY, half), { name: 'Y' });

      for (const tool of ['edit.knife', 'edit.ring', 'edit.drill'] as const) {
        await page.getByTestId('tool-edit.select').click();
        await page.mouse.click(leftX, midY);
        await expect(page.getByTestId('app-active-feature')).toHaveText(firstId);

        // 穴・飛び地と穴あけは、別の面 Y をクリックして対象にする（Y が選択される）。分割は、選択している X がそのまま
        // 対象になる。
        await page.getByTestId(`tool-${tool}`).click();
        if (tool === 'edit.knife') {
          await expect(page.getByTestId('knife-tool')).toHaveAttribute('data-flow', 'drawing-cut');
        } else {
          await page.mouse.click(rightX, midY);
          await expect(page.getByTestId('app-active-feature')).not.toHaveText(firstId);
        }

        await page.keyboard.press('Escape');
        await expect(
          page.getByTestId('app-active-feature'),
          `${tool} が対象を離したときに元からの選択を捨てた`,
        ).toHaveText(firstId);
        await expect(page.getByTestId('app-active-tool')).toHaveText(tool);
      }
    } finally {
      await app.close();
    }
  });

  test('輪郭 4 点・穴あけ 4 点: 持ち替えでも鍵でも Escape でも、確認なしには捨てない', async () => {
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);

      for (const tool of ['edit.ring', 'edit.drill'] as const) {
        const prefix = tool === 'edit.ring' ? 'ring-edit-draft-discard' : 'drill-draft-discard';
        const countId = tool === 'edit.ring' ? 'ring-edit-vertex-count' : 'drill-vertex-count';
        await page.getByTestId(`tool-${tool}`).click();
        await page.mouse.click(cx, cy);
        // 面の内側に 4 点（確定できる点数を超える）。
        await page.mouse.click(cx - 40, cy - 40);
        await page.mouse.click(cx + 40, cy - 40);
        await page.mouse.click(cx + 40, cy + 40);
        await page.mouse.click(cx - 40, cy + 40);
        await expect(page.getByTestId(countId)).toHaveText('4');

        const confirm = page.getByTestId(`${prefix}-confirm`);

        await page.getByTestId('tool-edit.select').click();
        await expect(confirm, `${tool} の 4 点が確認なしで捨てられた`).toBeVisible();
        await expect(page.getByTestId('app-active-tool')).toHaveText(tool);
        await page.getByTestId(`${prefix}-no`).click();
        await expect(confirm).toHaveCount(0);
        await expect(page.getByTestId(countId)).toHaveText('4');

        await page.getByTestId('mode-view').click();
        await expect(confirm).toBeVisible();
        await expect(page.getByTestId('app-mode')).toHaveText('edit');
        await page.getByTestId(`${prefix}-no`).click();
        await expect(confirm).toHaveCount(0);
        await expect(page.getByTestId(countId)).toHaveText('4');

        await page.keyboard.press('Escape');
        await expect(confirm).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(confirm).toHaveCount(0);
        await expect(page.getByTestId(countId)).toHaveText('0');

        for (let i = 0; i < 6; i += 1) await page.keyboard.press('Escape');
        await expect(page.getByTestId('app-active-tool')).toHaveText('');
      }
    } finally {
      await app.close();
    }
  });
});

/** 下書きを破棄するかの確認の、ツールごとの `data-testid` の頭。 */
const DISCARD_PREFIX: Readonly<Record<string, string>> = {
  'add.area': 'add-draft-discard',
  'edit.knife': 'knife-draft-discard',
  'edit.ring': 'ring-edit-draft-discard',
  'edit.drill': 'drill-draft-discard',
};

const DRAFT_COUNT_ID: Readonly<Record<string, string>> = {
  'add.area': 'add-vertex-count',
  'edit.knife': 'knife-cut-count',
  'edit.ring': 'ring-edit-vertex-count',
  'edit.drill': 'drill-vertex-count',
};

/**
 * 確定できる点数まで打った下書きを作り、打てた点の数を返す。座標は `commitOneFace` が作った面の中心から決める
 * （固定 px ではウィンドウの大きさでずれる）。
 */
async function armWithCommittableDraft(
  page: Page,
  tool: string,
  cx: number,
  cy: number,
): Promise<string> {
  if (tool === 'add.area') {
    await armAddAreaTool(page);
    const box = await addInputLayerBox(page);
    await placeVertices(
      page,
      squareCorners(box.x + box.width * 0.78, box.y + box.height * 0.28, 40),
    );
  } else {
    await armToolUnselected(page, tool);
    await page.mouse.click(cx, cy);
    if (tool === 'edit.knife') {
      await page.mouse.click(cx - 200, cy);
      await page.mouse.click(cx + 200, cy);
    } else {
      await page.mouse.click(cx - 40, cy - 40);
      await page.mouse.click(cx + 40, cy - 40);
      await page.mouse.click(cx, cy + 40);
    }
  }
  const count = page.getByTestId(DRAFT_COUNT_ID[tool]!);
  await expect(count).not.toHaveText('0');
  return (await count.textContent()) ?? '';
}

test.describe('手直し 3 回目 (1) — 板が出ているあいだ、道具の打鍵は Escape だけが通る', () => {
  test('4 道具 × 持ち替え・鍵 で、板の中の Ctrl+Z / Enter / Delete が下書きに届かない', async () => {
    // 確認が出ているあいだにツールがキーを受けると、Ctrl+Z で点が減り、［続ける］でも戻らない。
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      for (const tool of ['add.area', 'edit.knife', 'edit.ring', 'edit.drill'] as const) {
        for (const reason of ['tool', 'lock'] as const) {
          await page.getByTestId('tool-edit.select').click();
          await answerDraftDiscardIfAsked(page, 'yes');
          const before = await armWithCommittableDraft(page, tool, cx, cy);

          if (reason === 'tool') await page.getByTestId('tool-edit.move').click();
          else await page.getByTestId('mode-view').click();

          const prefix = DISCARD_PREFIX[tool]!;
          const confirm = page.getByTestId(`${prefix}-confirm`);
          await expect(confirm, `${tool} / ${reason} で板が出ない`).toBeVisible();

          for (const key of ['Control+z', 'Enter', 'Delete', 'Backspace']) {
            await page.keyboard.press(key);
            await expect(
              page.getByTestId(DRAFT_COUNT_ID[tool]!),
              `${tool} / ${reason} で板の中の ${key} が下書きに届いた`,
            ).toHaveText(before);
            await expect(confirm, `${tool} / ${reason} の ${key} で板が閉じた`).toBeVisible();
            // 面のツールは Enter で形が確定して、名前の入力へ進みうる。
            await expect(page.getByTestId('add-property-form')).toHaveCount(0);
          }

          await page.getByTestId(`${prefix}-no`).click();
          await expect(confirm).toHaveCount(0);
          await expect(page.getByTestId(DRAFT_COUNT_ID[tool]!)).toHaveText(before);
        }
      }
    } finally {
      await app.close();
    }
  });
});

test.describe('手直し 3 回目 (2) — ［続ける］の後も板の中も、帯は元の道具のもの', () => {
  test('分ける・輪郭・穴あけ × 選ぶ・鍵 で、対象欄・次の一手・確定欄が戻る', async () => {
    // 確認を出すときに元のツールへ戻しても、その間に帯の中身が書き換えられると、元のツールは自分の状態が変わって
    // いないので書き直さず、対象欄が「（未選択）」のまま残る。
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      const target = page.getByTestId('option-bar-target');
      const nextStep = page.getByTestId('option-bar-next-step');
      const commit = page.getByTestId('option-bar-commit');

      for (const tool of ['edit.knife', 'edit.ring', 'edit.drill'] as const) {
        for (const reason of ['tool', 'lock'] as const) {
          await page.getByTestId('tool-edit.select').click();
          await answerDraftDiscardIfAsked(page, 'yes');
          await armWithCommittableDraft(page, tool, cx, cy);

          const beforeTarget = (await target.textContent()) ?? '';
          const beforeNext = (await nextStep.textContent()) ?? '';
          const beforeCommit = (await commit.textContent()) ?? '';
          expect(beforeTarget, `${tool} の対象欄が最初から空`).not.toBe('（未選択）');

          if (reason === 'tool') await page.getByTestId('tool-edit.select').click();
          else await page.getByTestId('mode-view').click();

          const prefix = DISCARD_PREFIX[tool]!;
          await expect(page.getByTestId(`${prefix}-confirm`)).toBeVisible();

          await expect(target, `${tool} / ${reason}: 板中の対象欄が選ぶのもの`).toHaveText(
            beforeTarget,
          );
          await expect(nextStep, `${tool} / ${reason}: 板中の次の一手が選ぶのもの`).toHaveText(
            beforeNext,
          );
          await expect(commit, `${tool} / ${reason}: 板中の確定欄が選ぶのもの`).toHaveText(
            beforeCommit,
          );

          await page.getByTestId(`${prefix}-no`).click();
          await expect(page.getByTestId(`${prefix}-confirm`)).toHaveCount(0);
          await expect(target, `${tool} / ${reason}: ［続ける］の後に対象欄が戻らない`).toHaveText(
            beforeTarget,
          );
          await expect(nextStep).toHaveText(beforeNext);
          await expect(commit).toHaveText(beforeCommit);
          await expect(page.getByTestId('app-active-tool')).toHaveText(tool);
        }
      }
    } finally {
      await app.close();
    }
  });
});

test.describe('手直し 3 回目 (3)(4) — 素性入力の局面は、聞き方も文も道具で揃う', () => {
  test('穴あけも素性入力中の持ち替えで聞く（ナイフと同じ。B406）', async () => {
    // 名前が空でも、ツールを替えると確定した形を失うので、破棄する前に確認する。
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      for (const tool of ['edit.knife', 'edit.drill'] as const) {
        await page.getByTestId('tool-edit.select').click();
        await answerDraftDiscardIfAsked(page, 'yes');
        await armToolUnselected(page, tool);
        await page.mouse.click(cx, cy);
        if (tool === 'edit.knife') {
          await page.mouse.click(cx - 200, cy);
          await page.mouse.click(cx + 200, cy);
          await page.getByTestId('knife-confirm-cut').click();
          await page.getByTestId('knife-confirm-inheritor').click();
        } else {
          await page.mouse.click(cx - 40, cy - 40);
          await page.mouse.click(cx + 40, cy - 40);
          await page.mouse.click(cx, cy + 40);
          await page.getByTestId('drill-confirm').click();
        }
        await expect(page.getByTestId('add-name')).toBeVisible();

        const prefix = DISCARD_PREFIX[tool]!;
        await page.getByTestId('tool-edit.select').click();
        await expect(
          page.getByTestId(`${prefix}-confirm`),
          `${tool} が素性入力中の持ち替えで聞かない`,
        ).toBeVisible();
        await expect(page.getByTestId('add-property-form')).toBeVisible();
        await page.getByTestId(`${prefix}-no`).click();
        await expect(page.getByTestId(`${prefix}-confirm`)).toHaveCount(0);
        await expect(page.getByTestId('add-name')).toBeVisible();
        await expect(page.getByTestId('app-active-tool')).toHaveText(tool);
        await page.getByTestId('tool-edit.select').click();
        await expect(page.getByTestId(`${prefix}-confirm`)).toBeVisible();
        await page.getByTestId(`${prefix}-yes`).click();
        await expect(page.getByTestId(`${prefix}-confirm`)).toHaveCount(0);
        await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      }
    } finally {
      await app.close();
    }
  });

  test('素性入力中の Escape で出る板の文は、分けると穴あけで同じ形で、失うものを両方言う', async () => {
    // 失われるのは描いた線・形と入力した名前の両方なので、どちらも書く。違うのは、描いたものの呼び名だけ。
    const { app, page } = await launchApp();
    try {
      const { cx, cy } = await commitOneFace(page);
      const messages: string[] = [];
      for (const tool of ['edit.knife', 'edit.drill'] as const) {
        await page.getByTestId('tool-edit.select').click();
        await answerDraftDiscardIfAsked(page, 'yes');
        await armToolUnselected(page, tool);
        await page.mouse.click(cx, cy);
        if (tool === 'edit.knife') {
          await page.mouse.click(cx - 200, cy);
          await page.mouse.click(cx + 200, cy);
          await page.getByTestId('knife-confirm-cut').click();
          await page.getByTestId('knife-confirm-inheritor').click();
        } else {
          await page.mouse.click(cx - 40, cy - 40);
          await page.mouse.click(cx + 40, cy - 40);
          await page.mouse.click(cx, cy + 40);
          await page.getByTestId('drill-confirm').click();
        }
        await page.getByTestId('add-name').fill('打ちかけ');
        await page.keyboard.press('Escape');
        const confirm = page.getByTestId(`${DISCARD_PREFIX[tool]!}-confirm`);
        await expect(confirm).toBeVisible();
        messages.push(((await confirm.textContent()) ?? '').trim());
        await page.getByTestId(`${DISCARD_PREFIX[tool]!}-yes`).click();
        await expect(confirm).toHaveCount(0);
      }
      expect(messages[0]).toContain(
        DRAFT_DISCARD_STRINGS.message(0, 'escape', DRAFT_DISCARD_STRINGS.held(DRAFT_DISCARD_STRINGS.heldCut(2), true, '打ちかけ')),
      );
      expect(messages[1]).toContain(
        DRAFT_DISCARD_STRINGS.message(0, 'escape', DRAFT_DISCARD_STRINGS.held(DRAFT_DISCARD_STRINGS.heldRegion(3), true, '打ちかけ')),
      );
    } finally {
      await app.close();
    }
  });
});
