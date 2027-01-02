// E2E の共通の手順。ビルド済みのアプリの起動と、画面の導線（面を描く・ツールを選ぶなど）をここだけに書き、
// 導線が変わったときに直す場所を 1 か所にする。spec は座標・上位領域・名前だけを渡す。
//
// 内部の `mode` はツールから導出される:
//     mode = 鍵が閉じている ? 'view' : （面／線／点のツール）? 'add' : 'edit'

import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from 'playwright';
import { expect } from '@playwright/test';

// ツールの一覧は実装から取得する。spec に手動で列挙すると、ツールを追加したときに検査対象が漏れたまま
// テストが成功してしまう。
import { ALL_TOOLS } from '../src/ui/shell/tools';
import type { E2eHarnessActions, LoadProjectOutcome } from '../src/ui/e2e/harness';
import type { LeafReport, LeafReportQuery } from '../src/ui/e2e/leaf-report';
import type { ProjectStats } from '../src/ui/e2e/project-stats';
import type {
  AnchorLaneLabelSnapshot,
  AnchorLaneStats,
  RailViewSnapshot,
} from '../src/ui/e2e/rail-observation';
import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';
import { launchKeyOf, launchMode, launchShared } from './shared-launch';
import type { ControlMetrics, HeadingMetrics } from './control-metrics';

// 判定は単体テストで確かめるため `./control-metrics` に分けてある。
export { controlProblems, MIN_CONTRAST } from './control-metrics';
export type { ControlMetrics } from './control-metrics';
export type { LoadProjectOutcome } from '../src/ui/e2e/harness';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 隔離した userData ディレクトリ（ワーカープロセスごとに 1 つ）。
 *
 * `--user-data-dir` を渡さないと、E2E は利用者が実際に使っているアプリと同じ userData を使う。設定・診断ログ・
 * キャッシュを本番の置き場所に書き込むうえ、利用者が同時にアプリを起動すると GPU シェーダーキャッシュを
 * 奪い合って起動時エラー（`Gpu Cache Creation failed` など）が出る。
 *
 * ワーカープロセスごとに 1 つにするのは、同じワーカーの中で再起動するテスト（保存 → 再起動 → 読込）が
 * 前の起動の userData を引き継げるようにするため。
 */
const userDataDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-userdata-'));
process.on('exit', () => {
  try {
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // 後始末の失敗はテスト結果に影響させない (一時ディレクトリは OS が回収する)。
  }
});

export interface LaunchedApp {
  readonly app: ElectronApplication;
  readonly page: Page;
}

export interface LaunchOptions {
  /** Electron へ追加で渡す起動引数。起動時にしか効かない条件（表示倍率など）を試すために使う。 */
  readonly extraArgs?: readonly string[];
  /** 子プロセスに追加する環境変数。起動時にしか読まれないもの（`E2E_SAVE_AS_PATH` など）を渡すために使う。 */
  readonly extraEnv?: Readonly<Record<string, string>>;
  /** 初回起動のガイドを閉じない。ガイドそのものを確認するテストで使う。 */
  readonly keepFirstRunGuide?: boolean;
  /**
   * 前の起動で動かした右サイドバーの境界の位置を残す。既定では起動の前に消す。境界を動かした検査の後に
   * 同じワーカーで動く検査が、違う高さの画面で始まらないようにするため。
   */
  readonly keepSidebarSplit?: boolean;
}

function forgetSidebarSplit(): void {
  const path = join(userDataDir, 'app-prefs.json');
  if (!existsSync(path)) return;
  // eslint-disable-next-line no-restricted-syntax -- アプリが書いた設定ファイル（JSON）で、ソースや CSS ではない。
  const prefs = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  delete prefs['sidebarListHeight'];
  writeFileSync(path, JSON.stringify(prefs));
}

/** ビルド済みのアプリを画面に出さずに（`E2E_TEST=1`）起動し、最初のウィンドウが使えるようになってから返す。 */
export async function launchApp(options: LaunchOptions = {}): Promise<LaunchedApp> {
  // 初回起動のガイドは既定の設定では起動するたびに出るので、ここで閉じる。spec ごとに閉じる形だと、閉じ忘れた
  // spec で操作がガイドに遮られる。「今後表示しない」ではなく「閉じる」を押すのは、設定を書き換えると設定を
  // 確認する検査に影響するため。起動の使い回しは E2E_LAUNCH_MODE を指定したときだけ行う
  // （e2e/shared-launch.ts）。
  const childEnv = childEnvFor(options);
  if (launchMode() === 'fresh') {
    const launched = await startElectron(options, childEnv);
    if (options.keepFirstRunGuide !== true) await dismissFirstRunGuide(launched.page);
    return launched;
  }
  return launchShared({
    start: () => startElectron(options, childEnv),
    waitForShell,
    settleFirstRun: async (page) => {
      if (options.keepFirstRunGuide !== true) await dismissFirstRunGuide(page);
    },
    userDataDir,
    launchKey: launchKeyOf(options.extraArgs ?? [], childEnv),
  });
}

async function waitForShell(page: Page): Promise<void> {
  // 一連の実行の最初の起動は、V8 の準備とバンドルの解析のために waitForSelector の既定の 30 秒を超えることがある。
  // そこで、テスト 1 本の上限（playwright.config.ts の timeout）から起動のぶんを引いた長さを明示する。
  await page.waitForSelector('[data-testid="app-shell"]', {
    state: 'attached',
    timeout: 45_000,
  });
}

function childEnvFor(options: LaunchOptions): Record<string, string> {
  // Electron は ELECTRON_RUN_AS_NODE が空文字でも指定ありとみなし、main の `require('electron')` がアプリではなく
  // パスの文字列を返す。空にするのではなく、キーごと消す必要がある。
  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) childEnv[key] = value;
  }
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  childEnv['E2E_TEST'] = '1';
  for (const [key, value] of Object.entries(options.extraEnv ?? {})) childEnv[key] = value;
  return childEnv;
}

async function startElectron(options: LaunchOptions, childEnv: Record<string, string>): Promise<LaunchedApp> {
  if (options.keepSidebarSplit !== true) forgetSidebarSplit();
  const app = await electron.launch({
    args: [
      '.',
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu',
      '--no-sandbox',
      '--disable-software-rasterizer',
      ...(options.extraArgs ?? []),
    ],
    cwd: projectRoot,
    env: childEnv,
  });
  const page = await app.firstWindow();
  await waitForShell(page);
  settleBeforeInput(page);
  return { app, page };
}

/** 前の操作の描き直しが済むのを待つ。画面が閉じる途中などで待てなくても、そのまま先へ進む。 */
export async function settleRender(page: Page): Promise<void> {
  await page
    .evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => { setTimeout(done, 0); }); }))
    .catch(() => undefined);
}

/**
 * マウスとキーを押す前に、前の操作の描き直しが済むのを待つようにする。
 *
 * Electron 45（Chromium 156）は、クリックや打鍵の後、次の画面が出るまでほかの仕事を後回しにする（Chromium の
 * `DeferRendererTasksAfterInput`）。React の描き直し（`MessageChannel`）も後回しになり、次の入力のほうが先に届く。
 * 検査は数ミリ秒の間隔で押すので、ツールのボタンの直後に地図を押すと、前のツールがそのクリックを受け取る。
 * 人の操作の間隔では起きない。
 */
function settleBeforeInput(page: Page): void {
  const settle = (): Promise<void> => settleRender(page);
  const { mouse, keyboard } = page;
  const mouseClick = mouse.click.bind(mouse);
  const mouseDoubleClick = mouse.dblclick.bind(mouse);
  const mouseDown = mouse.down.bind(mouse);
  const keyPress = keyboard.press.bind(keyboard);
  const keyDown = keyboard.down.bind(keyboard);
  mouse.click = async (...args) => { await settle(); await mouseClick(...args); };
  mouse.dblclick = async (...args) => { await settle(); await mouseDoubleClick(...args); };
  mouse.down = async (...args) => { await settle(); await mouseDown(...args); };
  keyboard.press = async (...args) => { await settle(); await keyPress(...args); };
  keyboard.down = async (...args) => { await settle(); await keyDown(...args); };
}

/**
 * ウィンドウの表示領域の大きさを変え、レイアウトが落ち着くまで待つ。画面の倍率によっては、丸めで
 * 1px ずれる（1366 を指定して 1367 になる）。
 */
export async function resizeWindow(
  app: ElectronApplication,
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
    .poll(() =>
      page.evaluate(
        (size) => Math.max(Math.abs(window.innerWidth - size.width), Math.abs(window.innerHeight - size.height)),
        { width, height },
      ),
    )
    .toBeLessThanOrEqual(1);
  await page.waitForTimeout(250);
}

/**
 * 初回起動のガイドを閉じる。画面を読み込んだ直後に 1 回だけ呼ぶ。ガイド自身を見る spec は先に読むこと。
 *
 * ガイドを出すかどうかは、アプリ側の設定（userData の JSON）を画面が読み終えてから決まる。
 * だから、出るかどうかを同じ設定に聞く。出す設定なら、出るまで待って閉じる（時間切れで先へ進まない。
 * 読み終わりが遅れると、後から出たガイドが［保存］を覆って押下を受け取る）。出さない設定なら何もしない。
 */
export async function dismissFirstRunGuide(page: Page): Promise<void> {
  const shows = await page.evaluate(async () => {
    const api = (window as unknown as { timeMapApi: { readAppPrefs: () => Promise<{ showFirstRunGuide: boolean }> } })
      .timeMapApi;
    return (await api.readAppPrefs()).showFirstRunGuide;
  });
  if (!shows) return;
  const close = page.getByTestId('first-run-guide-close');
  // 上限は検査 1 本の時間切れに任せる。
  await close.waitFor({ state: 'visible' });
  await close.click();
  await expect(page.getByTestId('first-run-guide')).toHaveCount(0);
}

/**
 * 地物の削除の確認ダイアログが出ていたら「削除」を押す。Delete キー・右クリックの「削除」・右
 * サイドバーのボタンのどれも同じ確認画面を通る。頂点の削除の確認は別の画面なので、
 * {@link confirmVertexDelete} で処理する。
 */
export async function confirmDeleteIfAsked(page: Page): Promise<void> {
  const impact = page.getByTestId('delete-impact-confirm');
  await settleRender(page);
  if ((await impact.count()) > 0) {
    await impact.first().click();
    await expect(page.getByTestId('delete-impact')).toHaveCount(0);
    return;
  }
  const confirm = page.getByRole('button', { name: '削除を確定' });
  if ((await confirm.count()) === 0) return;
  await confirm.first().click();
  await expect(confirm).toHaveCount(0);
}

/** 下書きを破棄するかの確認が出ていないことを、少し待ってから確かめる（遅れて開くものも検出する）。 */
export async function expectNoBoard(page: Page): Promise<void> {
  await page.waitForTimeout(400);
  await expect(page.locator('[data-testid$="-draft-discard-confirm"]')).toHaveCount(0);
}

/** 入力欄から焦点を外し、地図に鍵盤が届く状態にして押す。 */
export async function pressOnMap(page: Page, chord: string): Promise<void> {
  await page.getByTestId('statusbar-result').click();
  await expect(page.getByTestId('app-focus-owner')).toHaveText('map');
  await page.keyboard.press(chord);
}

/**
 * 描画領域の大きさを変えて、レイアウトが落ち着くまで待つ。実際のウィンドウの大きさは変えない（変えるのは
 * `resizeWindow`）。
 */
export async function resizeViewport(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(150);
}

export async function confirmVertexDelete(page: Page): Promise<void> {
  const impact = page.getByTestId('vertex-delete-impact');
  await expect(impact).toBeVisible();
  await page.getByTestId('vertex-delete-impact-confirm').click();
  await expect(impact).toHaveCount(0);
}

/** オプションバーの「深さ ▾」を開く。既に開いていれば何もしない。 */
export async function openDepthOptions(page: Page): Promise<void> {
  const button = page.getByTestId('option-depth-button');
  await expect(button).toBeVisible();
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click();
  }
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

/** オプションバーの「表示 ▾」を開く。既に開いていれば何もしない。 */
export async function openDisplayFilter(page: Page): Promise<void> {
  if ((await page.getByTestId('option-display-panel').getAttribute('hidden')) !== null) {
    await page.getByTestId('option-display-button').click();
  }
  await expect(page.getByTestId('display-filter')).toBeVisible();
}

/** 測量の「座標 ▾」（度分秒・十進の読み取りと表示形式の切替）を開く。既に開いていれば何もしない。 */
export async function openSurveyCoords(page: Page): Promise<void> {
  const button = page.getByTestId('survey-coords-button');
  await expect(button).toBeVisible();
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click();
  }
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

/** 追加の 3 ツール。追加モードに居るかは、この 3 つの押下で決まる。 */
const ADD_TOOL_TESTIDS = ['tool-add.area', 'tool-add.line', 'tool-add.point'] as const;

async function isLocked(page: Page): Promise<boolean> {
  const lock = page.getByTestId('mode-view');
  await expect(lock).toBeVisible();
  return (await lock.getAttribute('aria-pressed')) === 'true';
}

/** 鍵を開ける。既に開いていれば何もしない。 */
export async function leaveViewMode(page: Page): Promise<void> {
  if (!(await isLocked(page))) return;
  await page.getByTestId('mode-view').click();
  await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'false');
}

/**
 * 追加モードに入る（編集のロックを解除して面のツールを選ぶ）。既にいずれかの追加ツールを
 * 選んでいれば何もしない（押し直すと下書きが捨てられる）。
 */
export async function enterAddMode(page: Page): Promise<void> {
  await leaveViewMode(page);
  for (const id of ADD_TOOL_TESTIDS) {
    if ((await page.getByTestId(id).getAttribute('aria-pressed')) === 'true') return;
  }
  const area = page.getByTestId('tool-add.area');
  await expect(area).toBeEnabled();
  await area.click();
  await expect(area).toHaveAttribute('aria-pressed', 'true');
}

/** 編集モードに入る（鍵を開けて、追加のツールを選んでいれば「選択」へ戻す）。 */
export async function enterEditMode(page: Page): Promise<void> {
  await leaveViewMode(page);
  for (const id of ADD_TOOL_TESTIDS) {
    if ((await page.getByTestId(id).getAttribute('aria-pressed')) === 'true') {
      await page.getByTestId('tool-edit.select').click();
      break;
    }
  }
  await expect(page.getByTestId('app-mode')).toHaveText('edit');
}

/** 地物を選択していない状態にする（ツールは［✦ 選択］になる）。 */
export async function clearSelection(page: Page): Promise<void> {
  await enterEditMode(page);
  const select = page.getByTestId('tool-edit.select');
  if ((await select.getAttribute('aria-pressed')) !== 'true') await select.click();
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  const active = page.getByTestId('app-active-feature');
  if ((await active.textContent()) !== '') {
    await page.getByTestId('menu-edit').click();
    await page.getByTestId('menu-items-edit').locator('[data-command="edit.deselect"]').click();
  }
  await expect(active).toHaveText('');
}

/** 選択している国を、選んだ時に最初の対象にするツール。 */
export const TOOLS_TAKING_SELECTION: readonly string[] = ['edit.knife', 'edit.reparent', 'edit.merge'];

/**
 * 地物を選択していない状態から編集のツールを選ぶ。面を確定した直後はその面が選択されたままなので、
 * **地図をクリックして対象を選ぶ検査**は、これで始める。
 */
export async function armToolUnselected(page: Page, tool: string): Promise<void> {
  await clearSelection(page);
  const button = page.getByTestId(`tool-${tool}`);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

/**
 * 選択してある面を、選んだばかりのツールの対象にする。分割・所属・結合はツールを選んだ時に対象になっているので
 * 何もしない。穴・飛び地と穴あけは、面の中 (`x`, `y`) をクリックする。
 */
export async function targetSelectedFace(page: Page, tool: string, x: number, y: number): Promise<void> {
  if (!TOOLS_TAKING_SELECTION.includes(tool)) await page.mouse.click(x, y);
}

/**
 * 「頂点」ツールを選ぶ（「選択」では頂点を選択できない）。編集がロックされていれば解除する。ツールを替えても
 * 地物の選択は残るので、地物を選ぶ前でも後でも呼べる。
 */
export async function armVertexTool(page: Page): Promise<void> {
  await leaveViewMode(page);
  const tool = page.getByTestId('tool-edit.vertex');
  if ((await tool.getAttribute('aria-pressed')) !== 'true') await tool.click();
  await expect(tool).toHaveAttribute('aria-pressed', 'true');
}

/**
 * 編集モードを終了する（＝閲覧モードへ戻る）。追加/ナイフの入力レイヤー（地図領域全面の透明な層）が
 * 外れるのを可能な範囲で待つ。残っていると以降のタイムラインやツールバーのクリックを奪うため、
 * 待ちきれなくても失敗にはせず、外れたかどうかを返す（探索用の spec は
 * {@link returnToViewModeRecording} で記録する）。
 */
export async function returnToViewMode(page: Page): Promise<boolean> {
  const lock = page.getByTestId('mode-view');
  if ((await lock.getAttribute('aria-pressed')) !== 'true') {
    await lock.click().catch(() => undefined);
    // 確定できる点数まで入力した下書きがあると、破棄するかの確認が表示され、答えるまで編集は
    // ロックされない。
    await answerDraftDiscardIfAsked(page, 'yes');
  }
  return page
    .getByTestId('add-input-layer')
    .waitFor({ state: 'detached', timeout: 4000 })
    .then(
      () => true,
      () => false,
    );
}

/** 探索用の spec が、見つけた異常を記録するためのコールバック型。種類と詳細を受け取り、例外を投げない。 */
export type RecordFinding = (kind: string, detail: string) => void;

/** {@link returnToViewMode} と同じ。入力層が外れないときは、異常として書き留めて続ける。 */
export async function returnToViewModeRecording(page: Page, record: RecordFinding): Promise<void> {
  if (await returnToViewMode(page)) return;
  record('overlay-stuck', 'add-input-layer still attached after returning to View');
}

/**
 * 下書きを破棄するかの確認が出ていたら答える。確認は追加・分割・輪郭・穴あけの 4 ツールが同じ部品
 * （`shell/DraftDiscardConfirm`）で出すので、`data-testid` の末尾で判定する。ツールごとに
 * 分岐すると、ツールを追加したときにここへの追加漏れが起きる。
 */
export async function answerDraftDiscardIfAsked(
  page: Page,
  answer: 'yes' | 'no',
): Promise<boolean> {
  const button = page.locator(`[data-testid$="-draft-discard-${answer}"]`);
  // ツールのボタンを押した直後は、確認の画面がまだ描かれていない。ここで「出ていない」と読むと、後から出た画面が
  // 次のクリックを遮る。
  await settleRender(page);
  if ((await button.count()) === 0) return false;
  await button.first().click();
  await expect(page.locator('[data-testid$="-draft-discard-confirm"]')).toHaveCount(0);
  return true;
}

/** 画面座標 (px)。`page.mouse.click` に渡す値。 */
export type ScreenPoint = readonly [number, number];

export async function addInputLayerBox(
  page: Page,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const addLayer = page.getByTestId('add-input-layer');
  await expect(addLayer).toBeVisible();
  const box = await addLayer.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** 中心 (cx, cy) と半径 half (px) の正方形の 4 隅 (左上から時計回り)。 */
export function squareCorners(cx: number, cy: number, half: number): readonly ScreenPoint[] {
  return rectCorners(cx, cy, half, half);
}

/** 正方形 a の右の 2 頂点から 2px ずらした点（吸着して共有頂点になる）と、同じ幅の右端からなる、右隣の面の 4 隅。 */
export function snappedRightCorners(a: readonly ScreenPoint[]): readonly ScreenPoint[] {
  const [[left], [right, top], [, bottom]] = a as readonly [ScreenPoint, ScreenPoint, ScreenPoint];
  const width = right - left;
  return [
    [right + 2, top + 2],
    [right + width, top],
    [right + width, bottom],
    [right + 2, bottom - 2],
  ];
}

/** 中心 (cx, cy)・半幅 hw・半高 hh (px) の長方形の 4 隅 (左上から時計回り)。 */
export function rectCorners(cx: number, cy: number, hw: number, hh: number): readonly ScreenPoint[] {
  return [
    [cx - hw, cy - hh],
    [cx + hw, cy - hh],
    [cx + hw, cy + hh],
    [cx - hw, cy + hh],
  ];
}

/**
 * 追加モードに入り、面ツール（tool-add.area）を **新しい描画セッションで** 選択する。ツールボタンは
 * トグルなので、前の確定後にまだ押されたままなら一度解除してから押し直す（押されたまま続けると前の
 * 下書きを引き継ぐ）。入力レイヤーが表示されるまで待ってから戻る。
 */
export async function armAddAreaTool(page: Page): Promise<void> {
  await enterAddMode(page);
  const areaTool = page.getByTestId('tool-add.area');
  await expect(areaTool).toBeVisible();
  if ((await areaTool.getAttribute('aria-pressed')) === 'true') {
    await areaTool.click(); // 前のセッションを捨てる
    // 確定をやめて作成中に戻った面が残っていると、破棄するかの確認が画面を覆う。
    await answerDraftDiscardIfAsked(page, 'yes');
  }
  await areaTool.click();
  await expect(areaTool).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('add-input-layer')).toBeVisible();
  // ボタンが押された見た目と入力レイヤーは、描き始めの準備が済む前（data-phase が idle の間）にも
  // 表示される。その間のカーソル移動は受け取られず、もう一度動かすまで吸着の予告が表示されない。
  await expect(page.getByTestId('add-tool')).toHaveAttribute('data-phase', 'drawing');
}

/**
 * 選択済みの追加ツールの入力レイヤーへ、頂点を 1 つずつ実際のクリックで置く。レイヤーが表示される前の
 * クリックは失われるので、先に表示を確かめる。
 */
export async function placeVertices(page: Page, points: ReadonlyArray<ScreenPoint>): Promise<void> {
  await expect(page.getByTestId('add-input-layer')).toBeVisible();
  for (const [px, py] of points) await page.mouse.click(px, py);
}

export interface DrawFaceOptions {
  /**
   * 頂点を置いたあと、頂点数の表示（add-vertex-count）が一致することを確かめる（既定 true）。クリックが
   * 1 つ抜けても「完了」は押せて形だけが変わるので、ここで失敗させる。
   */
  readonly assertVertexCount?: boolean;
  /** 上位領域の選択欄（add-parent）で選ぶ項目の index。 */
  readonly parentIndex?: number;
  readonly name?: string;
  /** 保存後、選択が新しい地物へ切り替わるのを待つ（既定 true）。 */
  readonly waitForSelection?: boolean;
}

/**
 * 選択済みの面ツールへ頂点を配置し、完了 → (上位領域・名前) → 保存 まで実行する。返り値は確定した
 * 地物の id（`waitForSelection: false` のときは ''）。面ツールは呼び出し側が {@link armAddAreaTool}
 * で事前に選択しておく（描画途中で再度選択すると下書きがリセットされるため、ここでは選択しない）。
 */
export async function drawFace(
  page: Page,
  corners: ReadonlyArray<ScreenPoint>,
  opts: DrawFaceOptions = {},
): Promise<string> {
  await placeVertices(page, corners);
  if (opts.assertVertexCount ?? true) {
    await expect(page.getByTestId('add-vertex-count')).toHaveText(String(corners.length));
  }
  const complete = page.getByTestId('add-complete');
  await expect(complete).toBeEnabled();
  await complete.click();
  if (opts.parentIndex !== undefined) {
    const parentSelect = page.getByTestId('add-parent');
    await expect(parentSelect).toBeVisible();
    await parentSelect.selectOption({ index: opts.parentIndex });
  }
  if (opts.name !== undefined) {
    await page.getByTestId('add-name').fill(opts.name);
  }
  await page.getByTestId('add-save').click();
  if (!(opts.waitForSelection ?? true)) return '';
  // 保存は 1 フレーム遅れて実行される。押した直後は前の選択が残っているので、入力欄が閉じる（保存が終わる）のを
  // 待ってから読み取る。
  await expect(page.getByTestId('add-property-form')).toHaveCount(0);
  const activeFeature = page.getByTestId('app-active-feature');
  await expect(activeFeature).toHaveText(/\S/);
  return ((await activeFeature.textContent()) ?? '').trim();
}

/** 追加モードに入るところから保存までを通して、面を 1 つ確定する。返り値は確定した地物の id。 */
export async function commitFace(
  page: Page,
  corners: ReadonlyArray<ScreenPoint>,
  opts: DrawFaceOptions = {},
): Promise<string> {
  await armAddAreaTool(page);
  return drawFace(page, corners, opts);
}

/** 中心 (cx, cy)・半径 half (px) の正方形の面を 1 つ確定する。返り値は地物 id。 */
export async function commitSquareFace(
  page: Page,
  cx: number,
  cy: number,
  half: number,
  opts: DrawFaceOptions = {},
): Promise<string> {
  return commitFace(page, squareCorners(cx, cy, half), opts);
}

/** 面を 1 つ確定しようとした結果（確定した・拒否された・重なり解決が必要になった）。 */
export type FaceOutcome = 'committed' | 'rejected' | 'conflict';

/**
 * 正方形の面を 1 つ確定する。うまくいかない所は異常として書き留め、結果を返す（探索用）。
 * 上位領域は、候補の最後（いちばん新しく足した地物）を選べる。
 */
export async function tryCommitSquareFace(
  page: Page,
  record: RecordFinding,
  cx: number,
  cy: number,
  half: number,
  opts?: { readonly chooseLastParent?: boolean; readonly name?: string },
): Promise<FaceOutcome> {
  await armAddAreaTool(page);
  const activeFeature = page.getByTestId('app-active-feature');
  const previousActive = ((await activeFeature.textContent()) ?? '').trim();
  const message = page.getByTestId('add-message');
  const readMessage = async (): Promise<string> => (await message.allTextContents()).join(' ').trim();
  const corners = squareCorners(cx, cy, half);
  const vertexCount = page.getByTestId('add-vertex-count');
  let lostClick = false;
  for (const [index, [x, y]] of corners.entries()) {
    await page.mouse.click(x, y);
    const count = ((await vertexCount.textContent()) ?? '').trim();
    if (count !== String(index + 1)) {
      lostClick = true;
      record('add-vertex-drop', `${opts?.name ?? 'square'} corner ${index + 1} (${x},${y}): expected ${index + 1} vertices, got ${count}; message="${await readMessage()}"`);
    }
  }
  const complete = page.getByTestId('add-complete');
  if (lostClick || !(await complete.isEnabled().catch(() => false))) {
    record('add-complete-disabled', `${opts?.name ?? 'square'} at (${Math.round(cx)},${Math.round(cy)}); message="${await readMessage()}"; aborting this add`);
    const cancel = page.getByTestId('add-cancel');
    if (await cancel.isVisible()) await cancel.click();
    return 'rejected';
  }
  await complete.click();
  const form = page.getByTestId('add-property-form');
  const rejected = page.getByTestId('add-rejected');
  // 形の検証で通らなかった場合は Drawing に留まり、add-message に理由を表示する。
  // プロパティフォームに進んだか、理由を表示して止まったかの結果を待つ。
  await expect.poll(async () => (await form.isVisible()) ||
    (await rejected.isVisible()) ||
    ((await page.getByTestId('add-input-layer').isVisible()) && (await readMessage()) !== ''),
  { message: `${opts?.name ?? 'square'}: complete did not open the form or report a refusal`, timeout: 8000 }).toBe(true);
  if (!(await form.isVisible())) {
    record('add-rejected', `${opts?.name ?? 'square'} rejected at complete: ${await readMessage()}`);
    if (await rejected.isVisible()) await page.getByTestId('add-rejected-dismiss').click();
    else await page.getByTestId('add-cancel').click();
    return 'rejected';
  }
  if (opts?.chooseLastParent) {
    const parent = page.getByTestId('add-parent');
    if ((await parent.count()) > 0) {
      const optionVals = await parent.locator('option').evaluateAll((els) =>
        (els as HTMLOptionElement[]).map((o) => o.value).filter((v) => v !== ''),
      );
      const last = optionVals[optionVals.length - 1];
      if (last !== undefined) {
        await parent.selectOption(last).catch(() => undefined);
      } else {
        record('add-parent-no-option', 'add-parent had no selectable (non-root) option');
      }
    } else {
      record('add-parent-missing', 'add-parent select not present for a face add');
    }
  }
  if (opts?.name !== undefined) {
    await page.getByTestId('add-name').fill(opts.name).catch(() => undefined);
  }
  await page.getByTestId('add-save').click();
  // 保存は次のフレームで実行される。固定の待ち時間や前の選択を成功の根拠にしない。
  await expect(form).toHaveCount(0, { timeout: 8000 });
  if (await page.getByTestId('conflict-modal-root').isVisible()) return 'conflict';
  if (await rejected.isVisible()) {
    record('add-rejected', `${opts?.name ?? 'square'} rejected at save: ${await readMessage()}`);
    await page.getByTestId('add-rejected-dismiss').click();
    return 'rejected';
  }
  await expect.poll(async () => {
    const id = ((await activeFeature.textContent()) ?? '').trim();
    return id !== '' && id !== previousActive;
  }, { message: `${opts?.name ?? 'square'}: save did not select a new feature`, timeout: 6000 }).toBe(true);
  return 'committed';
}

/**
 * 正方形の面を 1 つ確定する。失敗した箇所は異常として記録して続ける（探索用）。重なりの解決を
 * 求められたときの処理は、呼び出し側が渡す。
 */
export async function commitSquareFaceRecording(
  page: Page,
  record: RecordFinding,
  cx: number,
  cy: number,
  half: number,
  parentIndex: number | undefined,
  closeConflictIfOpen: (page: Page) => Promise<unknown>,
): Promise<void> {
  await armAddAreaTool(page);
  await placeVertices(page, squareCorners(cx, cy, half));
  const vc = page.getByTestId('add-vertex-count');
  const vcText = (await vc.textContent())?.trim();
  if (vcText !== '4') record('add-vertex-drop', `expected 4 vertices, got ${vcText}`);
  const complete = page.getByTestId('add-complete');
  await expect(complete).toBeEnabled();
  await complete.click();
  if (parentIndex !== undefined) {
    const parentSel = page.getByTestId('add-parent');
    if ((await parentSel.count()) > 0) {
      try {
        await parentSel.selectOption({ index: parentIndex });
      } catch (e) {
        record('parent-select-fail', String(e));
      }
    }
  }
  if ((await page.getByTestId('add-rejected').count()) > 0) {
    const m = ((await page.getByTestId('add-rejected').textContent()) ?? '').trim();
    record('add-rejected', `add rejected before save: ${m}`);
  }
  await page.getByTestId('add-save').click();
  // 保存は 1 フレーム遅れて実行される。入力欄が閉じる（確定したか、重なりの解決で止まった）のを待ってから、
  // ダイアログの有無を確認する。
  await page
    .getByTestId('add-property-form')
    .waitFor({ state: 'detached', timeout: 8000 })
    .catch(() => record('add-form-stuck', 'property form still open after save'));
  await closeConflictIfOpen(page);
  try {
    await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/, { timeout: 8000 });
  } catch {
    record('add-no-selection', 'active-feature empty after add commit');
  }
}

/**
 * 見た目の探索で面を保存し、選択の印を読み取る。古い visual A/B と同じく、入力欄が閉じることや
 * 重なりのダイアログを待たず、選択が空のままなら記録して続ける。確定を厳密に確認する手順とは
 * 混ぜない。
 */
export async function commitVisualFaceRecording(
  page: Page,
  record: RecordFinding,
  corners: ReadonlyArray<ScreenPoint>,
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

export interface CommittedFace {
  /** 確定した地物の id。 */
  readonly faceId: string;
  /** 面の中心（画面座標）。 */
  readonly cx: number;
  readonly cy: number;
  /** 打った 4 隅（画面座標）。 */
  readonly corners: readonly ScreenPoint[];
}

/** 既定の正方形の半径 (px)。 */
export const DEFAULT_FACE_HALF = 120;

/**
 * 確定した正方形の面と重ならない、次の正方形の中心の x を返す。他の末端地物の内部には頂点を置けず、重ねると
 * 「完了」を押せないまま終わる。左右に並べるのは、地図が縦に狭いため。
 *
 * @param half 直前の面の半径（px）
 * @param nextHalf 次の面の半径（px）
 * @param gap 面と面のあいだの隙間（px）
 */
export function besideSquareX(
  cx: number,
  half: number,
  nextHalf: number = half,
  gap = 16,
): number {
  return cx + half + gap + nextHalf;
}

/** 入力層の中央に、既定の大きさの正方形の面を 1 つ確定する。 */
export async function commitOneFace(page: Page): Promise<CommittedFace> {
  await armAddAreaTool(page);
  const b = await addInputLayerBox(page);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const corners = squareCorners(cx, cy, DEFAULT_FACE_HALF);
  const faceId = await drawFace(page, corners);
  return { faceId, cx, cy, corners };
}

/** 部品の文字。部品が画面に無ければ、待たずに空文字を返す。 */
export async function textOf(page: Page, testId: string): Promise<string> {
  const target = page.getByTestId(testId);
  if ((await target.count()) === 0) return '';
  return ((await target.first().textContent()) ?? '').trim();
}

export async function activeVertex(page: Page): Promise<string> {
  return ((await page.getByTestId('app-active-vertex').textContent()) ?? '').trim();
}

export async function activeFeature(page: Page): Promise<string> {
  return ((await page.getByTestId('app-active-feature').textContent()) ?? '').trim();
}

/** 右サイドバーに出ている、歴史の錨の行数。 */
export async function anchorRowCount(page: Page): Promise<number> {
  return page.locator('[data-testid^="anchor-row-"]').count();
}

/** 存続期間の終わりの欄の部品（錨 id は作られるので、前と後ろで合わせる）。 */
export function endField(panel: Locator, suffix: string): Locator {
  return panel.locator(`[data-testid^="anchor-interval-end-"][data-testid$="-${suffix}"]`).first();
}

export interface EdgeBox {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export function boxOf(locator: Locator): Promise<EdgeBox> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  });
}

/** 要素の中央で、いちばん手前にあるのがその要素（かその中身）か。 */
export function frontAtCenter(locator: Locator): Promise<boolean> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
}

/** アプリバーのメニューを開き、`commandId` の項目が押せることを確かめて押す。 */
export async function clickMenuCommand(page: Page, menu: string, commandId: string): Promise<void> {
  await page.getByTestId(`menu-${menu}`).click();
  const item = page.getByTestId(`menu-items-${menu}`).locator(`[data-command="${commandId}"]`);
  await expect(item).toBeVisible();
  await expect(item).toBeEnabled();
  await item.click();
}

/** ツール メニューから設定を開く。 */
export async function openSettings(page: Page): Promise<void> {
  await clickMenuCommand(page, 'tools', 'tools.settings');
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
}

/**
 * 設定でプロジェクト名を変えて、未保存の変更を作る。面を描き足す形にすると、開いたファイルの面と重なって
 * 重なり解決のダイアログが出ることがある。開いた直後は鍵が閉じているので、先に開ける。
 */
export async function renameProject(page: Page, name: string): Promise<void> {
  await enterEditMode(page);
  await openSettings(page);
  await page.getByLabel(PROJECT_FIELD_STRINGS.projectName).fill(name);
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
  await expect(page.getByTestId('app-identity-dirty')).toHaveCount(1);
}

/** 窓を閉じる（× / Alt+F4 と同じ経路）。 */
export async function requestClose(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
}

/** 測量モードに入る（アプリバーの入口を押し、入力層が出るまで待つ）。 */
export async function enableSurvey(page: Page): Promise<void> {
  const toggle = page.getByTestId('survey-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('survey-input-layer')).toBeVisible();
}

/** 画面の (sx, sy) から (tx, ty) へ、`steps` 回に分けて引く（本物のドラッグ）。 */
export async function dragPointer(
  page: Page,
  [sx, sy]: ScreenPoint,
  [tx, ty]: ScreenPoint,
  steps: number,
): Promise<void> {
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(tx, ty, { steps });
  await page.mouse.up();
}

export async function drag8(page: Page, from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) {
    await page.mouse.move(from.x + (dx * i) / 8, from.y + (dy * i) / 8);
    await page.waitForTimeout(40);
  }
  await page.mouse.up();
}

/**
 * `target` を、スクロール枠の中に丸ごと収まって前面に出る位置まで動かす。端に半分かかっているだけだと、
 * Playwright がクリックの直前に自動で位置を動かし、ここで決めた位置が変わる。
 */
async function bringToFront(target: Locator): Promise<void> {
  await target.evaluate((el) => {
    let container: HTMLElement | null = el.parentElement;
    while (container !== null && container.scrollHeight <= container.clientHeight) {
      container = container.parentElement;
    }
    if (container === null) {
      el.scrollIntoView({ block: 'center' });
      return;
    }
    const good = (): boolean => {
      const box = container!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) return false;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit !== null && (hit === el || el.contains(hit));
    };
    const before = container.scrollTop;
    const max = container.scrollHeight - container.clientHeight;
    for (let t = 0; t <= max; t += 4) {
      container.scrollTop = t;
      if (good()) return;
    }
    container.scrollTop = before;
  });
}

/**
 * 右サイドバーの中の部品を、本文の枠の中に丸ごと入って前面に出る位置まで動かしてから押す。
 *
 * 右サイドバーは「見出し／本文／保存列」の 3 段で、本文だけがスクロールする。ウィンドウが低いと本文は数十 px まで
 * 縮み、Playwright の「見えるところまで動かす」と右サイドバーのスクロールが押し合うことがあるので、位置を先に
 * 決め、押せなければやり直す。
 *
 * `force` では押さない。覆われたまま押すと、本当に届かない不具合を検査が通してしまう。
 */
export async function clickSidebarInFront(target: Locator): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await bringToFront(target);
    try {
      await target.click({ timeout: 3_000 });
      return;
    } catch {
      // 次の回で位置合わせからやり直す。
    }
  }
  await bringToFront(target);
  await target.click();
}

/**
 * 右サイドバーの折りたたまれた節（見た目・歴史の錨・詳細文書・詳しい属性）を開く。既に開いていれば何もしない。
 */
export async function openPropertySection(page: Page, testId: string): Promise<void> {
  const section = page.getByTestId(testId);
  const open = await section.evaluate((el) => (el as HTMLDetailsElement).open);
  if (open) return;
  // 位置を計算して 1 回寄せるだけでは足りない:
  //   1. 見出しと保存列の高さは中身で変わり、そのぶん本文の高さが変わる。
  //   2. 右サイドバーは対象が変わるとスクロールを先頭へ戻すので、寄せた直後に打ち消されうる。
  // だから、前面に出るまで動かして押すのを数回くり返す。
  const summary = section.locator('summary').first();
  let clicked = false;
  for (let attempt = 0; attempt < 3 && !clicked; attempt += 1) {
    await bringToFront(summary);
    try {
      await summary.click({ timeout: 3_000 });
      clicked = true;
    } catch {
      // 次の回で位置合わせからやり直す。
    }
  }
  if (!clicked) {
    // Playwright がクリックの直前に自動でスクロールするため、ここでの位置合わせと競合して押せないことがある。
    // これはテストの都合であり、不具合ではない。どのスクロール位置でも前面に出ない場合は本物の不具合なので、
    // ここで見分ける。
    const probe = await summary.evaluate((el) => {
      let container: HTMLElement | null = el.parentElement;
      while (container !== null && container.scrollHeight <= container.clientHeight) {
        container = container.parentElement;
      }
      if (container === null) return { reachable: true, detail: '(器が無い)' };
      const before = container.scrollTop;
      const max = container.scrollHeight - container.clientHeight;
      let found = false;
      const blockers = new Set<string>();
      for (let t = 0; t <= max && !found; t += 4) {
        container.scrollTop = t;
        const box = container.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        if (r.top < box.top || r.bottom > box.bottom) continue;
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        found = hit !== null && (hit === el || el.contains(hit));
        if (!found && hit !== null) {
          blockers.add(hit.getAttribute('data-testid') ?? String(hit.className));
        }
      }
      const head = document.querySelector('[data-testid="property-panel-head"]');
      const bar = document.querySelector('[data-testid="property-save-bar"]');
      container.scrollTop = Math.floor(max / 2);
      const h = head?.getBoundingClientRect();
      const b = bar?.getBoundingClientRect();
      const detail = `器 ${String(Math.round(container.clientHeight))}px / 見出し ${String(
        h === undefined ? -1 : Math.round(h.height),
      )}px / 保存列 ${String(b === undefined ? -1 : Math.round(b.height))}px / 空き帯 ${String(
        h === undefined || b === undefined ? -1 : Math.round(b.top - h.bottom),
      )}px / 見出しの高さ ${String(Math.round(el.getBoundingClientRect().height))}px / 覆っていたもの ${[
        ...blockers,
      ].join(', ')}`;
      container.scrollTop = before;
      return { reachable: found, detail };
    });
    expect(
      probe.reachable,
      `節「${testId}」の見出しが、どのスクロール位置でも前面に出てこない（教訓 5.61）: ${probe.detail}`,
    ).toBe(true);
    // 押せる位置があることは確かめたので、DOM の click で開く。
    await summary.evaluate((el) => {
      (el as HTMLElement).click();
    });
  }
  await expect(section).toHaveJSProperty('open', true);
}

/** 現在時刻を指定の年へ飛ばす。月日は未指定のままにする（年ちょうどでないと保存できない）。 */
export async function jumpToYear(page: Page, year: number): Promise<void> {
  await requestYear(page, year);
  await expect(page.getByTestId('timeline-current')).toHaveText(
    year < 0 ? `紀元前${String(-year)}年` : `${String(year)}年`,
  );
}

/**
 * 年の移動を要求するだけで、移動したことは確かめない。下書きがあると破棄の確認ダイアログが出て、応答するまで
 * 年は移動しないので、そのような場面ではこちらを使う（`jumpToYear` は必ず失敗する）。
 */
export async function requestYear(page: Page, year: number): Promise<void> {
  await jumpControls(page).year.fill(String(year));
  await jumpControls(page).go.click();
}

/** 直接ジャンプの年入力欄とボタン。長押しのテストがボタンへイベントを直接送るので、要素そのものを返す。 */
export function jumpControls(page: Page): { readonly year: Locator; readonly go: Locator } {
  return {
    // 完全一致にしないと、未指定のトグル（「直接ジャンプ 月 未指定」等）も拾う。
    year: page.getByLabel('直接ジャンプ 年', { exact: true }),
    go: page.getByRole('button', { name: 'ジャンプ', exact: true }),
  };
}

/** `window.__E2E__`（E2E_TEST=1 のときだけある）が現れるのを待ってから、操作を呼ぶ。 */
async function callHarness<K extends keyof E2eHarnessActions>(
  page: Page,
  name: K,
  ...args: Parameters<E2eHarnessActions[K]>
): Promise<Awaited<ReturnType<E2eHarnessActions[K]>>> {
  type Host = { __E2E__?: Record<string, ((...args: readonly unknown[]) => unknown) | undefined> };
  try {
    await page.waitForFunction(
      (key) => typeof (globalThis as Host).__E2E__?.[key] === 'function',
      name,
      { timeout: 15_000 },
    );
  } catch (cause) {
    throw new Error(`window.__E2E__.${name} が無い (E2E_TEST=1 で起動したか)`, { cause });
  }
  return page.evaluate(
    ([key, values]) => (globalThis as Host).__E2E__![key]!(...values),
    [name, args] as const,
  ) as Promise<Awaited<ReturnType<E2eHarnessActions[K]>>>;
}

/**
 * 絶対パスの .gimoza を、メニューの「開く」と同じ流れ（未保存の確認 → 読込 → 修復の判定 → 反映 → 保存先に
 * する）で読み込み、終わるのを待って結果を返す。ネイティブのダイアログは開かない
 * （仕組みは src/shell/ipc/e2e-harness.ts）。
 *
 * ⚠️ 実データの正本（derle-import/*.gimoza）を直接開かないこと。アプリは開いたファイルを保存先にするので、
 * テスト中の保存や自動保存で正本を上書きしうる。必ず一時ディレクトリへコピーしてから渡す。
 */
export async function loadProject(page: Page, projectPath: string): Promise<LoadProjectOutcome> {
  return callHarness(page, 'loadProject', projectPath);
}

/** いま開いているプロジェクトの規模。頂点数は画面に出ないので、実データの規模を確かめるときに使う。 */
export async function projectStats(page: Page): Promise<ProjectStats> {
  return callHarness(page, 'getProjectStats');
}

/**
 * 表示中の年の末端地物を id か名前で選び、内容をドメインの値で読み取る。件数やダイアログの文などの表示には
 * 頼らない。
 */
export async function leafReport(page: Page, query: LeafReportQuery): Promise<LeafReport> {
  return callHarness(page, 'getLeafReport', query);
}

/**
 * アプリを起動し、指定の .gimoza（絶対パス）を読み込んだ状態で返す。'loaded' 以外は失敗にする。修復ダイアログが
 * 出るファイルは、`launchApp` + `loadProject` を直接使う。
 */
export async function launchAppWithProject(projectPath: string): Promise<LaunchedApp> {
  const launched = await launchApp();
  const outcome = await loadProject(launched.page, projectPath);
  expect(outcome, `実データの読み込み結果 (${projectPath})`).toBe('loaded');
  return launched;
}

/**
 * 地物一覧に出ている件数（絞り込み中は一致した数）。一覧は仮想スクロールで、DOM には見えている行と前後 2 行しか
 * 無いので、行を数えずに `unified-list-count` の表示から読む。
 */
export async function listedFeatureCount(page: Page): Promise<number> {
  if ((await page.getByTestId('unified-list-empty').count()) > 0) return 0;
  const text = (await page.getByTestId('unified-list-count').textContent()) ?? '';
  const m = /^(?:(\d+)\s*\/\s*)?(\d+)件$/.exec(text.trim());
  if (m === null) throw new Error(`一覧の件数表示が読めない: ${JSON.stringify(text)}`);
  return Number(m[1] ?? m[2]);
}

/** 輪郭（穴・飛び地）を消す確認が出ていたら、そのまま確定する。 */
export async function confirmRingDeleteIfAsked(page: Page): Promise<void> {
  const confirm = page.getByTestId('ring-delete-impact-confirm');
  await settleRender(page);
  if ((await confirm.count()) === 0) return;
  await confirm.first().click();
  await expect(page.getByTestId('ring-delete-impact')).toHaveCount(0);
}

/**
 * 所属変更のダイアログが出ていたら、そのまま確定する。地図で選んだ新しい上位領域が「既存から選ぶ」の初期値に
 * なっている。戻り値は、ダイアログが出ていたか。
 */
export async function confirmReparentDialogIfOpen(page: Page): Promise<boolean> {
  const dialog = page.getByTestId('reparent-options-dialog');
  await settleRender(page);
  if ((await dialog.count()) === 0) return false;
  const confirm = page.getByTestId('reparent-options-confirm');
  if (await confirm.isEnabled().catch(() => false)) {
    await confirm.click().catch(() => undefined);
  } else {
    // 確定できない（相手が選ばれていない等）ときは、閉じて元の画面へ戻す。
    await page.getByTestId('reparent-options-cancel').click().catch(() => undefined);
  }
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  return true;
}

/** `count` 件の合成地物を、通常の読み込みと同じ処理で読み込む。 */
export async function loadSyntheticProject(page: Page, count: number): Promise<void> {
  await callHarness(page, 'loadSyntheticProject', count);
}

/** 1 段に並ぶツールの `data-testid`。「測る」（`survey-toggle`）は鍵が閉じていても使えるので含めない。 */
export const ALL_TOOL_TESTIDS: readonly string[] = ALL_TOOLS.map((t) => `tool-${t}`);

/**
 * 1 地物が `count` 個の歴史の錨を持つ合成データを読み込む。`asAggregateChild`（既定 true）なら、その
 * 地物を集約地物の下位領域にする（下位領域も集約地物も自分の系列を持つ）。
 */
export async function loadSyntheticAnchors(
  page: Page,
  count: number,
  options?: {
    readonly asAggregateChild?: boolean;
    /** 先頭の何個を、同じ年の別の月へ置くか。 */
    readonly withinOneYear?: number;
  },
): Promise<void> {
  await callHarness(page, 'loadSyntheticAnchors', count, options);
}

/** 時刻レールの観測（`window.__E2E__.getAnchorLaneStats`）。 */
export async function railLaneStats(page: Page): Promise<AnchorLaneStats> {
  return page.evaluate(() => {
    const e2e = (globalThis as { __E2E__?: { getAnchorLaneStats?: () => AnchorLaneStats } })
      .__E2E__;
    if (e2e?.getAnchorLaneStats === undefined) {
      throw new Error('window.__E2E__.getAnchorLaneStats が無い');
    }
    return e2e.getAnchorLaneStats();
  });
}

export async function railView(page: Page): Promise<RailViewSnapshot> {
  return page.evaluate(() => {
    const e2e = (globalThis as { __E2E__?: { getRailView?: () => RailViewSnapshot } }).__E2E__;
    if (e2e?.getRailView === undefined) throw new Error('window.__E2E__.getRailView が無い');
    return e2e.getRailView();
  });
}

export async function currentYear(page: Page): Promise<number> {
  return (await railView(page)).currentYear;
}

/** 年 → 錨レーンの画素位置。表示範囲の線形写像なので、暦の端数で数 px ずれる。 */
export async function yearToLanePx(page: Page, year: number): Promise<number> {
  const v = await railView(page);
  return ((year - v.minYear) / (v.maxYear - v.minYear)) * v.pixelLength;
}

/** 錨レーンに描いた名前（`window.__E2E__.getAnchorLaneLabels`）。 */
export async function railLaneLabels(page: Page): Promise<readonly AnchorLaneLabelSnapshot[]> {
  return page.evaluate(() => {
    const e2e = (globalThis as { __E2E__?: { getAnchorLaneLabels?: () => readonly AnchorLaneLabelSnapshot[] } })
      .__E2E__;
    if (e2e?.getAnchorLaneLabels === undefined) {
      throw new Error('window.__E2E__.getAnchorLaneLabels が無い');
    }
    return e2e.getAnchorLaneLabels();
  });
}

export async function railMarkPositions(page: Page): Promise<readonly number[]> {
  return page.evaluate(() => {
    const e2e = (globalThis as { __E2E__?: { getAnchorMarkPositions?: () => number[] } })
      .__E2E__;
    if (e2e?.getAnchorMarkPositions === undefined) {
      throw new Error('window.__E2E__.getAnchorMarkPositions が無い');
    }
    return e2e.getAnchorMarkPositions();
  });
}

/**
 * 地図の中に常に配置されている部品。地図上の点が入力層に届くことを確認するチェックで、覆ってもよい要素として
 * 使う。チェック側に一覧を直接書くと、部品を追加したときにチェックだけが古いまま通過してしまう。
 */
export const MAP_CELL_PARTS: readonly string[] = [
  'map-zoom-in',
  'map-zoom-out',
  'map-fit-all',
  'map-scale-bar',
];

/**
 * 集約地物 1 件と、その下位領域 `childCount` 件の合成データを読み込む。どれも自分の系列を持ち、歴史の錨は `years`
 * の年に並ぶ。`leafParentFrom` を渡すと、その年から `years[0]` まで、集約地物は下位領域を持ったまま 1 枚の
 * 面になる。
 */
export async function loadSyntheticNested(
  page: Page,
  childCount: number,
  years?: readonly number[],
  options?: { readonly leafParentFrom?: number },
): Promise<void> {
  await callHarness(page, 'loadSyntheticNested', childCount, years, options);
}

/** 集約地物を［動かす］で引く検査の合成データを載せる（`buildSyntheticAggregateMoveProject`）。 */
export async function loadSyntheticAggregateMove(page: Page): Promise<void> {
  await callHarness(page, 'loadSyntheticAggregateMove');
}

/** 世界座標（経緯度）。 */
export interface WorldPos {
  readonly lon: number;
  readonly lat: number;
}

/** 最後に描いたフレームの頂点の印の世界座標（`__E2E__.getVertexHandlePositions`）。 */
export async function vertexHandlePositions(page: Page): Promise<WorldPos[]> {
  return page.evaluate(() => {
    const e2e = (window as unknown as {
      __E2E__?: { getVertexHandlePositions: () => { lon: number; lat: number }[] };
    }).__E2E__;
    return e2e === undefined ? [] : e2e.getVertexHandlePositions();
  });
}

/** 表示中の年の確定済みの地物 `featureId` が参照している頂点（id → 座標）。頂点の印には id が無い。 */
export async function committedVertices(
  page: Page,
  featureId: string,
): Promise<Map<string, WorldPos>> {
  const rows = await page.evaluate((id) => {
    const e2e = (window as unknown as {
      __E2E__?: {
        getCommittedVertices: (f: string) => { id: string; lon: number; lat: number }[];
      };
    }).__E2E__;
    return e2e === undefined ? [] : e2e.getCommittedVertices(id);
  }, featureId);
  return new Map(rows.map((r) => [r.id, { lon: r.lon, lat: r.lat }]));
}

/** いま選んでいる頂点の id の全部。並びは問わないので整列して返す。 */
export async function selectedVertexIds(page: Page): Promise<string[]> {
  const ids = await page.evaluate(() => {
    const e2e = (window as unknown as {
      __E2E__?: { getSelectedVertexIds: () => string[] };
    }).__E2E__;
    return e2e === undefined ? [] : e2e.getSelectedVertexIds();
  });
  return [...ids].sort();
}

/** `before` の頂点のうち、`after` で座標が変わった・引かれなくなったものの id（整列）。 */
export function changedVertexIds(
  before: ReadonlyMap<string, WorldPos>,
  after: ReadonlyMap<string, WorldPos>,
): string[] {
  const out: string[] = [];
  for (const [id, p] of before) {
    const q = after.get(id);
    if (q === undefined || q.lon !== p.lon || q.lat !== p.lat) out.push(id);
  }
  return out.sort();
}

/** 地図に描いている 1 つの面の形（`__E2E__.getDrawnFeatureShapes` の値の 1 つ）: 片 → 環 → [経度, 緯度]。 */
type DrawnPieces = readonly (readonly (readonly number[])[])[][];

/** 描いた座標を同じ点とみなす許容誤差（度）。描画時の経度の補正で、丸めの単位（1e-7 度）より小さい誤差が出る。 */
const DRAWN_EPS = 1e-6;

function sameDrawnPoint(p: readonly number[], q: readonly number[]): boolean {
  return Math.abs(p[0]! - q[0]!) <= DRAWN_EPS && Math.abs(p[1]! - q[1]!) <= DRAWN_EPS;
}

/** 点 `p` が辺 a→b の途中（両端を除く）に乗っているか。 */
function onDrawnEdge(p: readonly number[], a: readonly number[], b: readonly number[]): boolean {
  const dx = b[0]! - a[0]!;
  const dy = b[1]! - a[1]!;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return false;
  const t = ((p[0]! - a[0]!) * dx + (p[1]! - a[1]!) * dy) / len2;
  const x = a[0]! + dx * t - p[0]!;
  const y = a[1]! + dy * t - p[1]!;
  return t > 0 && t < 1 && Math.hypot(x, y) <= DRAWN_EPS;
}

/**
 * 環 `after` が、環 `before` の頂点を同じ順序ですべて残し、間に辺の途中の点だけを追加した形なら、追加した点を
 * 返す。そうでなければ、相違点を説明する文字列を返す。
 */
function midEdgeAdditions(
  before: readonly (readonly number[])[],
  after: readonly (readonly number[])[],
): readonly (readonly number[])[] | string {
  const start = after.findIndex((p) => sameDrawnPoint(p, before[0]!));
  if (start < 0) return `前の頂点 ${JSON.stringify(before[0])} が無い`;
  const added: (readonly number[])[] = [];
  const between: (readonly number[])[] = [];
  let i = 0;
  for (let k = 1; k <= after.length; k += 1) {
    const p = after[(start + k) % after.length]!;
    const j = (i + 1) % before.length;
    if (!sameDrawnPoint(p, before[j]!)) {
      between.push(p);
      continue;
    }
    for (const q of between) {
      if (!onDrawnEdge(q, before[i]!, before[j]!)) {
        return `足した点 ${JSON.stringify(q)} が前の辺 ${JSON.stringify([before[i], before[j]])} の上に無い`;
      }
    }
    added.push(...between);
    between.length = 0;
    i = j;
  }
  return i === 0 && between.length === 0 ? added : '前の頂点が同じ巡りで残っていない';
}

/**
 * 重なりの解決で残した面（優先した面）の形を確かめる。残した面は削られないが、削った面の新しい角が残した面の
 * 辺の途中に乗ると、その辺にも同じ頂点が入って共有頂点になる。見ること:
 *   - 片と環の数は前と同じで、前の頂点が同じ巡りで全部残る（輪郭は変わらない）
 *   - 増えた点はどれも、挟む前の 2 頂点の辺の途中に乗り、全部で `addedCount` 個
 *   - 増えた点は、残した面と削った面（`adjustedId`）が同じ id で参照する（座標が同じだけの別の頂点ではない）
 */
export async function expectKeptWithSharedCorners(
  page: Page,
  kept: { readonly id: string; readonly before: DrawnPieces; readonly after: DrawnPieces },
  adjustedId: string,
  addedCount: number,
): Promise<void> {
  expect(kept.after.length, '残した面の片の数').toBe(kept.before.length);
  const added: (readonly number[])[] = [];
  kept.before.forEach((rings, piece) => {
    expect(kept.after[piece]!.length, `残した面の片 ${String(piece)} の環の数`).toBe(rings.length);
    rings.forEach((ring, r) => {
      const got = midEdgeAdditions(ring, kept.after[piece]![r]!);
      if (typeof got === 'string') throw new Error(`残した面の片 ${String(piece)} の環 ${String(r)}: ${got}`);
      added.push(...got);
    });
  });
  expect(added, '残した面の辺に入った共有頂点の数').toHaveLength(addedCount);
  const keptVertices = [...(await committedVertices(page, kept.id))];
  const adjustedVertices = await committedVertices(page, adjustedId);
  for (const p of added) {
    const ids = keptVertices
      .filter(([, w]) => sameDrawnPoint([w.lon, w.lat], p))
      .map(([id]) => id);
    expect(ids, `残した面が ${JSON.stringify(p)} に引く頂点`).toHaveLength(1);
    expect(adjustedVertices.has(ids[0]!), `削った面も ${ids[0]!} を引く（共有頂点）`).toBe(true);
  }
}

export function centroidOf(points: readonly WorldPos[]): WorldPos {
  return {
    lon: points.reduce((s, p) => s + p.lon, 0) / points.length,
    lat: points.reduce((s, p) => s + p.lat, 0) / points.length,
  };
}

/** いま描いているカメラ（地図の入力層の `data-zoom` / `data-pan-x` / `data-pan-y`）。 */
export async function liveCamera(
  page: Page,
): Promise<{ zoom: number; centerLon: number; centerLat: number }> {
  const layer = page.getByTestId('map-input-layer');
  return {
    zoom: Number((await layer.getAttribute('data-zoom')) ?? '0'),
    centerLon: Number((await layer.getAttribute('data-pan-x')) ?? '0'),
    centerLat: Number((await layer.getAttribute('data-pan-y')) ?? '0'),
  };
}

/** 世界座標 → 窓の座標（描画と同じ式。`render/vtransform.ts` の `worldToScreen`）。 */
export async function worldToClient(page: Page, world: WorldPos): Promise<{ x: number; y: number }> {
  const cam = await liveCamera(page);
  const box = (await page.getByTestId('map-input-layer').boundingBox())!;
  return {
    x: box.x + box.width / 2 + (world.lon - cam.centerLon) * cam.zoom,
    y: box.y + box.height / 2 - (world.lat - cam.centerLat) * cam.zoom,
  };
}

export type LonLat = readonly [lon: number, lat: number];

export async function clickWorld(
  page: Page,
  [lon, lat]: LonLat,
  button: 'left' | 'right' = 'left',
): Promise<void> {
  const at = await worldToClient(page, { lon, lat });
  await page.mouse.click(at.x, at.y, { button });
}

/**
 * 頂点の候補一覧を出し、押した座標を返す。一辺 0.05° の小さな四角を載せて視点を合わせる。ズームの上限でも四角は
 * 数 px なので、真ん中を押せば 4 隅が全部掴める距離に入る。
 */
export async function openVertexCandidatesOnTinySquare(
  page: Page,
): Promise<{ x: number; y: number }> {
  await loadSyntheticProject(page, 1);
  await armVertexTool(page);
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill('合成地物0000');
  await page.getByTestId('feature-list-item-syn-0000').click();
  await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0000');
  await expect.poll(async () => (await vertexHandlePositions(page)).length).toBe(4);
  const at = await worldToClient(page, centroidOf(await vertexHandlePositions(page)));
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('vertex-candidates')).toBeVisible();
  return at;
}

/**
 * 保存前の確認を開く。1 枚の面のまま下位領域を持つ地物は、画面の編集では作れない（確定処理が集約地物と直轄領に
 * 作り替える）ので、合成データで直接読み込んでから Ctrl+S を押す。確認は保存先を決める前に出るため、保存先の
 * 差し替えは要らない。
 */
export async function openPreSaveBoard(page: Page): Promise<void> {
  await loadSyntheticNested(page, 2, [1000], { leafParentFrom: 900 });
  await enterEditMode(page);
  await jumpToYear(page, 900);
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('ledger-scroller').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('pre-save-dialog')).toBeVisible();
}

/** いま見えている操作部品と見出しの寸法と配色を測る。 */
export async function readControlMetrics(
  page: Page,
): Promise<{ controls: ControlMetrics[]; headings: HeadingMetrics[] }> {
  return page.evaluate(() => {
    const round = (n: number): number => Math.round(n * 10) / 10;
    const textLines = (el: Element): number => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = Array.from(range.getClientRects())
        .filter((r) => r.width > 0 && r.height > 0)
        .sort((a, b) => a.top - b.top);
      let lines = 0;
      let bottom = Number.NEGATIVE_INFINITY;
      for (const r of rects) {
        // 上の行の下端より下から始まるものだけを新しい行と数える（2px は字の高さの違いの遊び）
        if (r.top >= bottom - 2) {
          lines += 1;
          bottom = r.bottom;
        } else {
          bottom = Math.max(bottom, r.bottom);
        }
      }
      return lines;
    };
    type Rgba = readonly [number, number, number, number];
    const parseColor = (text: string): Rgba => {
      const parts = /rgba?\(([^)]+)\)/.exec(text)?.[1]?.split(/[,\s/]+/).filter(Boolean).map(Number) ?? [];
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? (parts.length === 0 ? 0 : 1)];
    };
    const over = (top: Rgba, under: Rgba): Rgba => {
      const a = top[3];
      return [
        top[0] * a + under[0] * (1 - a),
        top[1] * a + under[1] * (1 - a),
        top[2] * a + under[2] * (1 - a),
        1,
      ];
    };
    const luminance = (c: Rgba): number => {
      const channel = (v: number): number => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
    };
    /** 要素の文字と背景が画面上でどの色になるかを、ルート要素から順に透明度と `opacity` を合成して計算する。 */
    const contrastOf = (el: Element): number => {
      const chain: Element[] = [];
      for (let n: Element | null = el; n !== null; n = n.parentElement) chain.unshift(n);
      const backdrops: Rgba[] = [];
      let paint: Rgba = [255, 255, 255, 1];
      for (const node of chain) {
        backdrops.push(paint);
        paint = over(parseColor(getComputedStyle(node).backgroundColor), paint);
      }
      const toScreen = (color: Rgba): Rgba => {
        let c = color;
        for (let i = chain.length - 1; i >= 0; i -= 1) {
          const element = chain[i] as Element;
          const o = Number(getComputedStyle(element).opacity);
          c = over([c[0], c[1], c[2], o], backdrops[i] as Rgba);
        }
        return c;
      };
      const fg = toScreen(over(parseColor(getComputedStyle(el).color), paint));
      const bg = toScreen(paint);
      const a = luminance(fg);
      const b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    /** 内部に文字を持つ要素ごとのコントラスト比のうち、最も低い値。入力欄は自身の値を使う。 */
    const lowestContrast = (el: HTMLElement): number | null => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'select' || tag === 'textarea' || tag === 'input') {
        const type = el.getAttribute('type');
        if (type === 'checkbox' || type === 'radio' || type === 'range' || type === 'color') return null;
        return contrastOf(el);
      }
      let lowest: number | null = null;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if ((node.textContent ?? '').trim() === '') continue;
        const parent = node.parentElement;
        if (parent === null || parent.closest('[hidden]') !== null) continue;
        if (parent.getBoundingClientRect().width === 0) continue;
        const value = contrastOf(parent);
        if (lowest === null || value < lowest) lowest = value;
      }
      return lowest;
    };
    const opacityOf = (el: Element): number => {
      let o = 1;
      for (let n: Element | null = el; n !== null; n = n.parentElement) {
        o *= Number(getComputedStyle(n).opacity);
      }
      return o;
    };
    // 縦にスクロールできる欄の中でも、横にはみ出せば届かないので、向きを分けて確認する。
    const inScroller = (el: Element): { x: boolean; y: boolean } => {
      let x = false;
      let y = false;
      for (let n = el.parentElement; n !== null && !(x && y); n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (!y && (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && n.scrollHeight > n.clientHeight + 1) y = true;
        if (!x && (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && n.scrollWidth > n.clientWidth + 1) x = true;
      }
      return { x, y };
    };
    const controls: ControlMetrics[] = [];
    for (const el of Array.from(
      document.querySelectorAll<HTMLElement>(
        'button,select,input,textarea,summary,[role="button"],[role="tab"],[role="menuitem"]',
      ),
    )) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden') continue;
      const scroller = inScroller(el);
      controls.push({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type'),
        testid: el.getAttribute('data-testid'),
        cls: typeof el.className === 'string' ? el.className : '',
        text: (el.innerText ?? '').trim().slice(0, 40),
        w: round(rect.width),
        h: round(rect.height),
        lines: textLines(el),
        clipped: el.scrollWidth > el.clientWidth + 1,
        fontSize: cs.fontSize,
        border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
        // 四隅で見る。対のボタンは内側の角だけを 0 にして、つなげて見せる。
        radius: cs.borderRadius,
        bg: cs.backgroundColor,
        color: cs.color,
        whiteSpace: cs.whiteSpace,
        offscreenX: rect.right > window.innerWidth + 1 || rect.left < -1,
        offscreenY: rect.bottom > window.innerHeight + 1 || rect.top < -1,
        inScrollerX: scroller.x,
        inScrollerY: scroller.y,
        disabled: (el as HTMLButtonElement).disabled === true,
        pressed: el.getAttribute('aria-pressed') === 'true',
        opacity: Math.round(opacityOf(el) * 100) / 100,
        contrast: ((value: number | null): number | null =>
          value === null ? null : Math.floor(value * 10) / 10)(lowestContrast(el)),
      });
    }
    const headings: HeadingMetrics[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'))) {
      const rect = el.getBoundingClientRect();
      if (rect.height === 0) continue;
      const cs = getComputedStyle(el);
      headings.push({
        tag: el.tagName.toLowerCase(),
        text: (el.innerText ?? '').trim().slice(0, 30),
        h: round(rect.height),
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        margin: cs.margin,
      });
    }
    return { controls, headings };
  });
}

/**
 * 現在表示されている操作部品を **全部無効にしたとき** の測定（測定後はすぐ元に戻す）。各部品のクラスの色が基本の
 * 無効時の配色を上書きしていないかを、その場面では無効にできない部品も含めて確認する。
 */
export async function readControlMetricsAllDisabled(page: Page): Promise<ControlMetrics[]> {
  const MARK = 'data-probe-disabled';
  await page.evaluate((mark) => {
    for (const el of Array.from(document.querySelectorAll<HTMLButtonElement>('button,select,input,textarea'))) {
      if (!el.disabled) {
        el.setAttribute(mark, '');
        el.disabled = true;
      }
    }
  }, MARK);
  try {
    return (await readControlMetrics(page)).controls;
  } finally {
    await page.evaluate((mark) => {
      for (const el of Array.from(document.querySelectorAll<HTMLButtonElement>(`[${mark}]`))) {
        el.removeAttribute(mark);
        el.disabled = false;
      }
    }, MARK);
  }
}


/** 取りやめると下書きが残り、改めて承認したときだけプロジェクトが切り替わることを確かめる。 */
export async function confirmDraftProjectSwitch(
  page: Page,
  request: () => Promise<unknown>,
  countId: string,
  points: number,
): Promise<unknown> {
  const dialog = page.getByTestId('unsaved-dialog');
  const count = page.getByTestId(countId);
  const cancelled = request();
  await expect(dialog).toBeVisible();
  await expect(count).toHaveText(String(points));
  await page.getByTestId('unsaved-cancel').click();
  const outcome = await cancelled;
  if (typeof outcome === 'string') expect(outcome).toBe('not-loaded');
  await expect(dialog).toBeHidden();
  await expect(count).toHaveText(String(points));

  const approved = request();
  await expect(dialog).toBeVisible();
  await expect(count).toHaveText(String(points));
  await page.getByTestId('unsaved-discard').click();
  const loaded = await approved;
  await expect(dialog).toBeHidden();
  return loaded;
}

/**
 * 右サイドバーの入力を破棄する前の確認が画面を覆っていて、背後の部品を押せないことを確かめる。Playwright の `click`
 * は部品が押せるようになるまで待ってタイムアウトするので、部品の中心で最前面にある要素で判定する。
 */
export async function expectCoveredByDraftConfirm(page: Page, behindTestId: string): Promise<void> {
  await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
  const top = await page.evaluate((testId) => {
    const behind = document.querySelector(`[data-testid="${testId}"]`);
    const cover = document.querySelector('[data-testid="draft-discard-confirm-root"]');
    if (behind === null || cover === null) return 'missing';
    const box = behind.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && cover.contains(hit) ? 'covered' : (hit?.getAttribute('data-testid') ?? hit?.tagName ?? 'none');
  }, behindTestId);
  expect(top, `${behindTestId} が確認に覆われている`).toBe('covered');
}
