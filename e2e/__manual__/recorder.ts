// 利用者向けマニュアルの動画を録る共通の入口（`npm run e2e:manual`。playwright の project `manual`）。
//
// **動画は、本物のアプリを本物の入力で操作した録画だけ**（所有者の指示）。作り物の絵・切り貼り・
// 早回しはしない。そのために 1 本のシナリオを 3 段に分ける:
//
//   1. 準備 `prepare(page)` … 録画の前。見本のデータを載せる、年を合わせる、のような下ごしらえ。
//      ここだけは `page.evaluate` や E2E の投入口（`window.__E2E__`）を使ってよい。
//   2. 操作 `act(ctx)` … **録画の区間**。マウスとキーの実入力だけで操作する（`ctx.page.mouse`・
//      `ctx.page.keyboard`・ロケータの `click`/`fill`/`press`、下の `ctx.click`/`ctx.drag`/`ctx.type`）。
//      `ctx.page` は見張りつきの写しで、`evaluate` の類・ページの差し替え・CDP の口を呼ぶと
//      その場で例外になる（{@link FORBIDDEN_IN_ACT}）。読むだけの確かめ（`expect(...).toHaveText`、
//      `boundingBox`、`getAttribute`）は使ってよい。
//   3. 検査 `verify(page)` … 録画を止めた後。結果を確かめる（`evaluate` も使ってよい）。
//      **検査が落ちた回は動画を出さない**（一時の置き場ごと捨て、前回の同じ名前の動画も消す）。
//
// 保存の行き先: `E2E_SAVE_AS_PATH` は起動のときにしか読まれないので、`recordScenario` が起動の前に一時の
// 置き場（{@link ScenarioFiles}）を作り、「名前を付けて保存」の行き先を `savedPath` へ向けて起動する。
// 置き場は `prepare` と `verify` に渡る。見本のファイルを作って開く準備と、保存したファイルの確かめは
// `sample.ts` の部品を使う（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り方（2026-12-10 に 3 通りを実測して選んだ。`docs/` には書いていない）:
//   - Playwright の `page.screencast.start({ path, size })`（1.61 で確かめた）。中身は Chromium の画面の流し取り
//     （CDP の `Page.startScreencast`）で、窓を出さない画面外描き（`E2E_TEST=1` の `offscreen`）のままコマが届く。
//     届くのは画面が変わったときだけで、動いている間は 1 秒あたり 50 コマ前後。Playwright が 25 コマ/秒の
//     VP8 の webm に詰め直す（同梱の ffmpeg。新しい依存は要らない）。1280×800 で 1 分あたり 6 MB ほど。
//   - 起動時の `recordVideo` でも録れるが、起動の白い画面と準備の区間まで入る。区間だけを録れるこちらを採った。
//   - 表示倍率は `--force-device-scale-factor=1` で 1 に固定する。PC の倍率（この PC は 125%）のままだと
//     1600×1000 で描いたものを 1280×800 に縮めて録ることになり、文字がにじむ。
//   - OS のマウスのポインタは画面外描きには映らないので、録画の間だけページに輪（{@link POINTER_RING_SCRIPT}）を
//     重ねる。`pointer-events: none` で、`elementFromPoint` にも当たらない（アプリの入力を邪魔しない）。
//
// 人が目で追える速さ: `ctx.click`・`ctx.drag` はポインタを 16ms ごとに少しずつ動かし（`page.mouse.move` の
// `steps` は待ちを挟まないので一瞬で終わる）、押す前・離した後に短く止まる。文字は 1 文字ずつ打つ。
// 待ちを足したいときは `ctx.pause(ms)`。
//
// 押す先が窓の外にあるとき、`ctx.click` は**自分では巻かずに止まる**（Playwright の
// `scrollIntoViewIfNeeded` は入力なしに画面が跳ぶので使わない）。欄の中で下にある物は、先に
// `ctx.scrollUntilVisible(物, 巻く欄)` でホイールを回して見せてから押す。窓の中でも巻く欄の外に隠れている物は
// 見分けられない（押すと隠している物に当たる）ので、右の欄の中の物は先に scrollUntilVisible を通す。
//
// 動画の記録: 通った回だけ、動画の横に `<名前>.json`（{@link RecordingLog}）を書く。録画したコミット（と、
// コミットしていない変更があったかの印）・録画した日時・区間の操作ごとの時刻（録画の頭からの秒）。操作には
// `ctx.click(物, { label: '1993 年へ' })` のように短い名前を付けられ、見本のページと操作の章の手順の時刻はここから取る
// （サイトの組み立て `manual/tools/site/build.ts` が、ページの手順が指す名前の操作の時刻を引く。ページが指している
// 名前を変える・消す・同じ名前の回数を変えると、組み立てが止まるので、ページの手順も一緒に直す）。
// 操作の無い場面（姿を見せて待つ所）は `ctx.mark('名前')` で時刻に名前を付ける。2026-12-10 に、記録の
// 時刻と動画のコマ（確認の板が閉じたコマ）を突き合わせ、0.3 秒の内で合うことを確かめた。

import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test, type Locator, type Page } from '@playwright/test';

import { launchApp, worldToClient, type WorldPos } from '../helpers';
import { scrollTargetIntoView, type ScrollVisibility } from './scroll-target';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 動画の置き場（`.gitignore` 済み。動画はコミットしない）。`MANUAL_VIDEO_DIR` で変えられる。 */
export const MANUAL_VIDEO_DIR = resolve(process.env['MANUAL_VIDEO_DIR'] ?? join(projectRoot, 'manual', 'dist', 'videos'));

/**
 * 操作の章の静止画の保存先（`.gitignore` 済み）。`MANUAL_STILL_DIR` で変更できる。動画を録れない操作
 * （OS のウィンドウを通る操作）のセクションに、実際の画面を写した静止画を添える。
 */
export const MANUAL_STILL_DIR = resolve(process.env['MANUAL_STILL_DIR'] ?? join(projectRoot, 'manual', 'dist', 'stills'));

/** 録る大きさ（アプリの既定の窓の大きさ。`src/shell/main/index.ts` の `createWindow`）。 */
export const VIDEO_SIZE = { width: 1280, height: 800 } as const;

/** 録画の区間で `ctx.page` から呼べないもの。状態を裏口から変えるか、ページの外へ抜ける口。 */
export const FORBIDDEN_IN_ACT: ReadonlySet<string> = new Set([
  // ページの中で任意の JS を走らせる
  'evaluate',
  'evaluateHandle',
  'evaluateAll',
  '$eval',
  '$$eval',
  'waitForFunction',
  'addInitScript',
  'addScriptTag',
  'addStyleTag',
  'exposeFunction',
  'exposeBinding',
  // 人の入力ではない合図・差し替え
  'dispatchEvent',
  'setInputFiles',
  'setContent',
  'goto',
  'reload',
  'goBack',
  'goForward',
  'route',
  'routeFromHAR',
  'setViewportSize',
  // 見張りの外の口（生のページ・フレーム・要素の取っ手・CDP）へ抜ける
  'context',
  'mainFrame',
  'frames',
  'frame',
  'page',
  'elementHandle',
  'elementHandles',
  '$',
  '$$',
  'screencast',
]);

/** 見張りつきの写しを作る。ロケータを返す呼び出しは、返ったロケータも見張る。 */
function guarded<T extends object>(target: T, label: string): T {
  return new Proxy(target, {
    get(obj, prop) {
      if (typeof prop === 'string' && FORBIDDEN_IN_ACT.has(prop)) {
        return () => {
          throw new Error(
            `録画の区間では ${label}.${prop} を使わない（マウスとキーの実入力だけで操作する。` +
              `状態を整えるのは prepare、確かめるのは verify で行う）`,
          );
        };
      }
      const value: unknown = Reflect.get(obj, prop, obj);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result: unknown = (value as (...a: unknown[]) => unknown).apply(obj, args);
        return isLocatorLike(result) ? guarded(result, 'locator') : result;
      };
    },
  });
}

/** ロケータ（と FrameLocator）か。どちらも `getByTestId` を持つ。 */
function isLocatorLike(value: unknown): value is object {
  return typeof value === 'object' && value !== null && typeof (value as { getByTestId?: unknown }).getByTestId === 'function';
}

/**
 * ポインタの位置を示す輪。録画中だけページに重ねる（OS のポインタはオフスクリーン描画に映らない）。
 * `pointer-events: none` なので `elementFromPoint` にもクリックにも影響しない。押している間は内側が
 * 塗りつぶされる。ウィンドウの capture フェーズで監視するだけで、`preventDefault`・`stopPropagation`
 * はしない。
 */
export const POINTER_RING_SCRIPT = `(() => {
  if (document.getElementById('manual-pointer-ring')) return;
  const ring = document.createElement('div');
  ring.id = 'manual-pointer-ring';
  ring.setAttribute('aria-hidden', 'true');
  Object.assign(ring.style, {
    position: 'fixed', left: '0px', top: '0px', width: '22px', height: '22px', margin: '-11px 0 0 -11px',
    boxSizing: 'border-box', borderRadius: '50%', border: '3px solid rgba(230,60,0,0.95)',
    boxShadow: '0 0 0 2px rgba(255,255,255,0.9)', background: 'transparent',
    pointerEvents: 'none', zIndex: '2147483647', display: 'none',
  });
  const at = (e) => {
    ring.style.display = 'block';
    ring.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)';
  };
  addEventListener('pointermove', at, { capture: true, passive: true });
  addEventListener('pointerdown', (e) => { at(e); ring.style.background = 'rgba(230,60,0,0.55)'; }, { capture: true, passive: true });
  addEventListener('pointerup', (e) => { at(e); ring.style.background = 'transparent'; }, { capture: true, passive: true });
  document.documentElement.appendChild(ring);
})()`;

/** 動かす速さの既定（ミリ秒）。 */
const PACE = {
  /** ポインタを動かす 1 歩の間隔。60 コマ/秒の 1 コマぶん。 */
  stepMs: 16,
  /** 押す場所まで動かす時間。 */
  moveMs: 600,
  /** 押す前に止まる時間（どこを押すかを見せる）。 */
  hoverMs: 150,
  /** 押している時間（輪の色が変わるのを見せる）。 */
  pressMs: 120,
  /** 押した後に止まる時間（画面の変化を見せる）。 */
  afterMs: 500,
  /** ドラッグで引く時間。 */
  dragMs: 1500,
  /** 1 文字を打つ間隔。 */
  typeDelayMs: 150,
} as const;

/** 画面の 1 点（窓の座標）。 */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** 押す先。ロケータならその真ん中、点ならそこ。 */
export type Target = Locator | Point;

/**
 * 区間の操作に付ける指定。`label` は動画の記録（`<名前>.json` の `operations`）に残る短い名前で、
 * ページの手順がこの名前で操作を参照し、サイトのビルドがその時刻を引く。
 */
export interface StepOptions {
  readonly label?: string;
}

/** 録画の区間（`act`）に渡すもの。実入力だけで操作する口しか無い。 */
export interface ScenarioContext {
  /** 見張りつきのページ。`mouse`・`keyboard`・ロケータの操作と、読むだけの確かめに使う。 */
  readonly page: Page;
  /** ポインタを `to` まで人の速さで動かす。 */
  glide(to: Target, options?: StepOptions & { readonly ms?: number }): Promise<void>;
  /** 動かして、止まって、押して離す。 */
  click(target: Target, options?: StepOptions & { readonly ms?: number }): Promise<void>;
  /** `from` で押し、`to` まで引いて離す（頂点を引く・面を動かす・年を引く）。 */
  drag(from: Target, to: Target, options?: StepOptions & { readonly ms?: number }): Promise<void>;
  /** 欄を押して、中身を全部選び、1 文字ずつ打つ。 */
  type(field: Locator, text: string, options?: StepOptions & { readonly delayMs?: number }): Promise<void>;
  /** キーを 1 つ押す（`Escape`・`Control+z` など。Playwright の `keyboard.press` の書き方）。 */
  press(key: string, options?: StepOptions): Promise<void>;
  /**
   * `target` が `within`（スクロール可能な領域）の中に収まって見えるまで、`within` の上でホイールを
   * 回す。既に見えていれば何もしない。見えたらクリックできるので、続けて `click` する。visibility
   * は通常 'whole'（全体）。'fit-or-center' は全体が収まらない長い入力欄に限り、実際にクリックする
   * 中心が領域内に見えれば止める。どちらの指定でも、全体が収まる要素は全体を表示する。
   */
  scrollUntilVisible(target: Locator, within: Locator, options?: StepOptions & { readonly visibility?: ScrollVisibility }): Promise<void>;
  /** 地図の経緯度 → 窓の座標（地図の部品の属性を読むだけ。`e2e/helpers.ts` の `worldToClient`）。 */
  mapPoint(world: WorldPos): Promise<Point>;
  /** ただ待つ（画面の変化を見せる）。 */
  pause(ms: number): Promise<void>;
  /** 操作を伴わない場面（「1992 年の姿を見せる」など）に、いまの時刻で名前を付ける。 */
  mark(label: string): void;
}

/** 動画の記録の、操作 1 つぶん。`seconds` は録画の頭からの秒（操作を始めた時刻。0.1 秒刻み）。 */
export interface RecordedOperation {
  readonly seconds: number;
  readonly op: 'glide' | 'click' | 'drag' | 'type' | 'press' | 'scroll' | 'mark';
  readonly label?: string;
}

/** 動画の横に書く記録（`<名前>.json`）。 */
export interface RecordingLog {
  /** 動画のファイルの名前。 */
  readonly video: string;
  /** 録画したコミット（`git rev-parse --short HEAD`）。 */
  readonly commit: string;
  /** 作業ツリーにコミットしていない変更があったか。 */
  readonly dirty: boolean;
  /** 録画を始めた日時（手元の時計。`2026-12-10T22:18:05+09:00` の形）。 */
  readonly recordedAt: string;
  /** 動画の長さ（秒。録画の頭から止めるまで）。 */
  readonly seconds: number;
  readonly operations: readonly RecordedOperation[];
}

/**
 * 一時フォルダを作る親フォルダ。**利用者の名前を含まない場所**にする。保存の確認（［上書き保存の確認］）は保存先の
 * フルパスを画面に表示するので、OS の一時フォルダ（Windows では `C:\Users\<利用者>\AppData\Local\Temp`）の下だと、
 * 利用者のフォルダ名が動画に映る（2026-12-11 の操作の章の保存の録画で、短い名前 `ASTEAI~1` が映った）。既定は
 * Windows では `C:\gimoza-sample`、ほかでは OS の一時フォルダ（macOS は名前の無いランダムな場所、Linux は
 * `/tmp`）。`MANUAL_WORK_ROOT` で変更できる。
 */
export function manualWorkRoot(): string {
  return resolve(process.env['MANUAL_WORK_ROOT'] ?? (process.platform === 'win32' ? 'C:\\gimoza-sample' : tmpdir()));
}

/**
 * 録画の 1 回分の一時フォルダを作る（{@link manualWorkRoot} の下）。親に利用者のフォルダ名が含まれていれば、
 * 作らずに停止する（動画に映さないため）。親フォルダを作れないときは `MANUAL_WORK_ROOT` で別の場所を指定する。
 */
export function makeScenarioWorkDir(): string {
  const root = manualWorkRoot();
  const user = basename(homedir()).toLowerCase();
  if (user !== '' && root.toLowerCase().split(/[\\/]/).includes(user)) {
    throw new Error(`一時の置き場の親 ${root} に利用者のフォルダの名前が入っている（保存の確認に映る）。MANUAL_WORK_ROOT で別の場所を指す`);
  }
  if (process.platform === 'win32' && root.toLowerCase().includes('~')) {
    throw new Error(`一時の置き場の親 ${root} が短い名前（~ を含む）になっている。MANUAL_WORK_ROOT で別の場所を指す`);
  }
  try {
    mkdirSync(root, { recursive: true });
  } catch (error) {
    throw new Error(`一時の置き場の親 ${root} を作れない（MANUAL_WORK_ROOT で別の場所を指す）: ${String(error)}`);
  }
  return mkdtempSync(join(root, 'gimoza-manual-'));
}

/** 録画の 1 回ぶんの一時の置き場。起動の前に作り、終わったら置き場ごと消す。 */
export interface ScenarioFiles {
  /** 一時の置き場（作業コピーの外。{@link manualWorkRoot} の下）。見本のファイルもここに作る。 */
  readonly workDir: string;
  /** 「名前を付けて保存」の行き先（`E2E_SAVE_AS_PATH`）。画面の題に名前が出る。 */
  readonly savedPath: string;
}

/** 1 本のシナリオ。 */
export interface Scenario {
  /**
   * 「名前を付けて保存」で書き出すファイル名（画面のタイトルと状態行に表示されるので、読む人に伝わる
   * 名前にする）。既定は `<動画の名前>-saved.gimoza`。
   */
  readonly savedFileName?: string;
  /** 録画の前の準備。`evaluate` や E2E の投入口を使ってよい。 */
  readonly prepare?: (page: Page, files: ScenarioFiles) => Promise<void>;
  /** 録画の区間。実入力だけ（ファイルの頭の注釈）。 */
  readonly act: (ctx: ScenarioContext) => Promise<void>;
  /** 録画の後の検査。落ちたら動画を出さない。 */
  readonly verify: (page: Page, files: ScenarioFiles) => Promise<void>;
  /**
   * すべて成功して動画を書き出した後に呼ぶ。見本の前後のファイルを `manual/out/` へコピーするのに
   * 使う（`sample.ts` の `publishSampleFiles`）。失敗した回は呼ばない。
   */
  readonly publish?: (files: ScenarioFiles) => void;
}

/**
 * マニュアルの動画を 1 本録画する test を作る。spec ファイルの先頭で呼ぶ。成功した回だけ
 * `MANUAL_VIDEO_DIR/<name>.webm` を書き出す。`MANUAL_STILLS=1` なら 2 秒おきの静止画
 * （`<name>-stills/`）も書き出す（確認用）。
 */
export function recordScenario(name: string, scenario: Scenario): void {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`動画の名前は英小文字・数字・ハイフンだけにする: ${name}`);
  test(name, async () => {
    const finalPath = join(MANUAL_VIDEO_DIR, `${name}.webm`);
    const stillsDir = join(MANUAL_VIDEO_DIR, `${name}-stills`);
    const logPath = join(MANUAL_VIDEO_DIR, `${name}.json`);
    // 落ちた回に前回の動画が残って「通った」ように見えないよう、先に消す。
    rmSync(finalPath, { force: true });
    rmSync(stillsDir, { recursive: true, force: true });
    rmSync(logPath, { force: true });
    const revision = gitRevision();
    const work = makeScenarioWorkDir();
    const files: ScenarioFiles = { workDir: work, savedPath: join(work, scenario.savedFileName ?? `${name}-saved.gimoza`) };
    const recorded = join(work, `${name}.webm`);
    const { app, page } = await launchApp({
      extraArgs: ['--force-device-scale-factor=1'],
      extraEnv: { E2E_SAVE_AS_PATH: files.savedPath },
    });
    try {
      await scenario.prepare?.(page, files);
      await page.evaluate(POINTER_RING_SCRIPT);
      const operations: RecordedOperation[] = [];
      let startedAt = Date.now();
      const ctx = contextFor(page, (op, label) => {
        const seconds = Math.round((Date.now() - startedAt) / 100) / 10;
        operations.push(label === undefined ? { seconds, op } : { seconds, op, label });
      });
      // 録画の最初のコマから輪が見えるよう、地図の真ん中に置いてから始める。
      const map = await page.getByTestId('map-input-layer').boundingBox();
      if (map !== null) await jump(page, { x: map.x + map.width / 2, y: map.y + map.height / 2 });
      const recordedAt = new Date();
      await page.screencast.start({ path: recorded, size: VIDEO_SIZE });
      startedAt = Date.now();
      let stoppedAt = startedAt;
      try {
        await page.waitForTimeout(500);
        await scenario.act(ctx);
        await page.waitForTimeout(800);
      } finally {
        stoppedAt = Date.now();
        await page.screencast.stop();
      }
      await scenario.verify(page, files);
      // ここまで全部通ったときだけ書き出す（静止画も一時の置き場で作ってから写す）。
      const workStills = join(work, 'stills');
      if (process.env['MANUAL_STILLS'] === '1') writeStills(recorded, workStills);
      mkdirSync(MANUAL_VIDEO_DIR, { recursive: true });
      copyFileSync(recorded, finalPath);
      const log: RecordingLog = {
        video: basename(finalPath),
        ...revision,
        recordedAt: localDateTime(recordedAt),
        seconds: Math.round((stoppedAt - startedAt) / 100) / 10,
        operations,
      };
      writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`);
      if (existsSync(workStills)) cpSync(workStills, stillsDir, { recursive: true });
      scenario.publish?.(files);
    } finally {
      await app.close();
      rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
}

/** 録画したコミット。作業ツリーにコミットしていない変更があれば `dirty`（動画と見本のページの版の食い違いを見つける）。 */
function gitRevision(): { readonly commit: string; readonly dirty: boolean } {
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8' }).trim();
  return { commit: git('rev-parse', '--short', 'HEAD'), dirty: git('status', '--porcelain') !== '' };
}

/** 手元の時計の日時（`toISOString` は UTC なので、時差を付けて書く）。 */
function localDateTime(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return (
    `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}` +
    `${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`
  );
}

/** いまのポインタの位置（`page.mouse` は位置を教えないので、ここで覚える）。 */
const pointerAt = new WeakMap<Page, Point>();

async function jump(page: Page, to: Point): Promise<void> {
  await page.mouse.move(to.x, to.y);
  pointerAt.set(page, to);
}

async function resolvePoint(target: Target): Promise<Point> {
  if (!isLocatorLike(target)) return target as Point;
  const locator = target as Locator;
  // スクロールして表示することはしない（入力なしに画面が移動する）。見えていなければ止まって、
  // スクロール方法を案内する。
  const box = await locator.boundingBox();
  if (box === null) throw new Error('押す先が画面に無い');
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  if (center.x < 0 || center.y < 0 || center.x > VIDEO_SIZE.width || center.y > VIDEO_SIZE.height) {
    throw new Error(
      `押す先が窓の外にある（${String(Math.round(center.x))}, ${String(Math.round(center.y))}）。` +
        '先に ctx.scrollUntilVisible で欄を巻いて見せる',
    );
  }
  return center;
}

/** ホイールの 1 回ぶん（画素）と、回す間隔。1 回で少しずつ動くのを見せる。 */
const WHEEL = { deltaPx: 60, gapMs: 120, maxTurns: 60, marginPx: 4 } as const;

async function scrollUntilVisible(
  page: Page, target: Locator, within: Locator, visibility: ScrollVisibility = 'whole',
): Promise<void> {
  await scrollTargetIntoView({
    readBoxes: async () => {
      const area = await within.boundingBox();
      const box = await target.boundingBox();
      if (area === null || box === null) throw new Error('巻く欄か、見せる物が画面に無い');
      return { area, target: box };
    },
    move: async point => {
      await glideTo(page, point, PACE.moveMs);
      await page.waitForTimeout(PACE.hoverMs);
    },
    wheel: delta => page.mouse.wheel(0, delta),
    pause: () => page.waitForTimeout(WHEEL.gapMs),
  }, { viewport: VIDEO_SIZE, visibility, ...WHEEL });
}

async function glideTo(page: Page, to: Point, ms: number): Promise<void> {
  const from = pointerAt.get(page) ?? to;
  // 位置はステップ数ではなく経過時間で決める。1 ステップは「`mouse.move` の往復＋待ち」で、往復の
  // 分だけステップ数で割る形だと指定の倍ほどに延びた（2026-12-10 の実測: 2 秒の指定で 4.4 秒）。
  const started = Date.now();
  for (;;) {
    const t = ms <= 0 ? 1 : Math.min(1, (Date.now() - started) / ms);
    // 動き出しと止まり際をゆっくりにする（人の手の動き）。
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    await page.mouse.move(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e);
    if (t >= 1) break;
    await page.waitForTimeout(PACE.stepMs);
  }
  pointerAt.set(page, to);
}

function contextFor(page: Page, log: (op: RecordedOperation['op'], label: string | undefined) => void): ScenarioContext {
  return {
    page: guarded(page, 'page'),
    glide: async (to, options) => {
      log('glide', options?.label);
      await glideTo(page, await resolvePoint(to), options?.ms ?? PACE.moveMs);
    },
    click: async (target, options) => {
      log('click', options?.label);
      await glideTo(page, await resolvePoint(target), options?.ms ?? PACE.moveMs);
      await page.waitForTimeout(PACE.hoverMs);
      await page.mouse.down();
      await page.waitForTimeout(PACE.pressMs);
      await page.mouse.up();
      await page.waitForTimeout(PACE.afterMs);
    },
    drag: async (from, to, options) => {
      log('drag', options?.label);
      await glideTo(page, await resolvePoint(from), PACE.moveMs);
      await page.waitForTimeout(PACE.hoverMs);
      await page.mouse.down();
      await page.waitForTimeout(PACE.hoverMs);
      await glideTo(page, await resolvePoint(to), options?.ms ?? PACE.dragMs);
      await page.waitForTimeout(PACE.hoverMs);
      await page.mouse.up();
      await page.waitForTimeout(PACE.afterMs);
    },
    type: async (field, text, options) => {
      log('type', options?.label);
      const at = await resolvePoint(field);
      await glideTo(page, at, PACE.moveMs);
      await page.waitForTimeout(PACE.hoverMs);
      await page.mouse.click(at.x, at.y);
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(text, { delay: options?.delayMs ?? PACE.typeDelayMs });
      // 押した所が欄でなかった（欄が巻く欄の外に隠れていた）ときに、ここで気づく。
      await expect(field, '打った文字が欄に入ったか（欄が隠れていれば ctx.scrollUntilVisible で先に見せる）').toHaveValue(text);
      await page.waitForTimeout(PACE.afterMs);
    },
    press: async (key, options) => {
      log('press', options?.label);
      await page.keyboard.press(key);
      await page.waitForTimeout(PACE.afterMs);
    },
    scrollUntilVisible: async (target, within, options) => {
      log('scroll', options?.label);
      await scrollUntilVisible(page, target, within, options?.visibility);
    },
    mapPoint: (world) => worldToClient(page, world),
    pause: (ms) => page.waitForTimeout(ms),
    mark: (label) => {
      log('mark', label);
    },
  };
}

/**
 * Playwright が録画に使う同梱の ffmpeg（`npx playwright install ffmpeg` で入る。新しい依存ではない）の候補。置き
 * 場は Playwright の既定（`PLAYWRIGHT_BROWSERS_PATH` かユーザーごとの `ms-playwright`）で、新しいバージョン順。
 * バージョンによって対応するデコーダーが違う（2026-12-10 の実測: 1011 は VP8 を読めるが、1013 は VP9 だけで VP8 を
 * 読めない）ので、どれか 1 つに決め打ちせず、上から試す。
 */
function bundledFfmpegCandidates(): string[] {
  const root =
    process.env['PLAYWRIGHT_BROWSERS_PATH'] ??
    (process.platform === 'win32'
      ? join(process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Caches', 'ms-playwright')
        : join(homedir(), '.cache', 'ms-playwright'));
  const exe = process.platform === 'win32' ? 'ffmpeg-win64.exe' : process.platform === 'darwin' ? 'ffmpeg-mac' : 'ffmpeg-linux';
  const dirs = existsSync(root)
    ? readdirSync(root)
        .filter((d) => /^ffmpeg-\d+$/.test(d))
        .sort((a, b) => Number(b.slice(7)) - Number(a.slice(7)))
    : [];
  return dirs.map((d) => join(root, d, exe)).filter((path) => existsSync(path));
}

/** 動画から 2 秒おきに静止画を抜く（見直し用。同梱の ffmpeg は fps フィルタを持たないので出力の `-r` で間引く）。 */
function writeStills(video: string, dir: string): void {
  const candidates = bundledFfmpegCandidates();
  const failures: string[] = [];
  for (const ffmpeg of candidates) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    try {
      execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-r', '0.5', join(dir, '%03d.png')], {
        stdio: 'pipe',
      });
      return;
    } catch (error) {
      failures.push(`${ffmpeg}: ${String((error as { stderr?: unknown }).stderr ?? error)}`);
    }
  }
  throw new Error(
    candidates.length === 0
      ? 'Playwright の ffmpeg が見つからない（npx playwright install ffmpeg）'
      : `静止画を抜けなかった:\n${failures.join('\n')}`,
  );
}
