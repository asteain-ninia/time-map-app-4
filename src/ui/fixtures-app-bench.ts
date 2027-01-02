// App を丸ごと描く検査台。道具・ダイアログ・取り消し・ファイルの受け渡しを、画面と同じ配線で確かめる。
//
// 店は App の中で作られるので、検査のファイルが `vi.mock('./state/store')` で生成口を包んで控え、ここへ渡す（控える部品は
// `fixtures-store-capture.ts`、手本は `app-dialog-state.test.tsx`）。操作は画面と同じ入口（ボタン・打鍵・地図の押下）から行う。jsdom はダイアログの覆いも
// 部品の大きさも持たない ―― 覆いの後ろのボタンも押せてしまうので、画面で押せる操作かどうかは検査を書く側が見る。

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { expect, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import type { Feature } from '../domain/feature';
import type { DomainProject } from '../domain/persistence/index';
import { checkConsistency, serialize } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear, type TimePoint } from '../domain/time/time-point';
import { FakeContext2D } from '../render/fake-canvas';
import {
  DEFAULT_APP_PREFS,
  type BackupCount,
  type BackupListing,
  type LoadResponse,
  type SaveResponse,
  type TimeMapApi,
} from '../shell/ipc/contract';

import { App } from './App';
import { buildEmptyProject } from './file-ops/save-context';
import { PROPERTY_STRINGS } from './property/messages';
import { MENU_ITEM_LABELS } from './shell/strings';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';

/**
 * 地物に名前を付ける（`leafTile`・`aggregate` の名前は内部 id なので、画面に表示される名前を確認する検査で
 * 使う）。
 */
export function withName<F extends Feature>(feature: F, name: string): F {
  return { ...feature, attributes: { ...feature.attributes, name } };
}

const MAP_BOX = { width: 800, height: 600 } as const;

/** 地図の canvas に描画の口と大きさ、ポインタの捕捉を設定する（jsdom はこれらを実装していない）。 */
export function stubAppCanvas(): void {
  Object.assign(HTMLElement.prototype, {
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    hasPointerCapture: () => true,
  });
  // 時間軸の錨の列など、FakeContext2D が実装していない描画の命令は何もしない関数で処理する。
  const ctx = new Proxy(new FakeContext2D(), {
    get: (target, key) => (key in target ? (Reflect.get(target, key) as unknown) : () => ({ width: 0 })),
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ctx as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: MAP_BOX.width,
        bottom: MAP_BOX.height,
        ...MAP_BOX,
        toJSON: () => ({}),
      }) as DOMRect,
  );
}

/** 次の「開く」が返す書類を入れ替えられる、主プロセスの代わり。 */
export interface AppBenchApi {
  readonly api: TimeMapApi;
  next: () => Promise<LoadResponse>;
}

export function loadedResponse(project: DomainProject): LoadResponse {
  return {
    ok: true,
    path: '/tmp/bench.gimoza',
    manifest: serialize(project),
    baseMapImage: new Uint8Array(),
  };
}

export function installBenchApi(): AppBenchApi {
  const bench: { next: () => Promise<LoadResponse>; api: TimeMapApi } = {
    next: async () => ({ ok: false, reason: 'cancelled' }),
    api: {
      save: async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/bench.gimoza' }),
      saveAs: async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/bench.gimoza' }),
      load: () => bench.next(),
      loadDropped: () => bench.next(),
      pathForDroppedFile: (file) => (file as { path?: string }).path ?? '',
      onAutoSaveTick: () => () => {},
      readAppPrefs: async () => ({ ...DEFAULT_APP_PREFS, showFirstRunGuide: false }),
      writeAppPrefs: async () => ({ ok: true as const, prefs: DEFAULT_APP_PREFS }),
      listBackups: async (): Promise<BackupListing> => ({ basis: 'none' }),
      openBackup: async (): Promise<LoadResponse> => ({ ok: false, reason: 'cancelled' }),
      countBackupFeatures: async (): Promise<number | null> => null,
      endBackupChoice: async () => {},
      countBackups: async (): Promise<BackupCount> => ({ basis: 'none' }),
      forgetSaveTarget: async () => {},
      onCloseRequest: () => () => {},
      appendLog: async () => {},
      openImage: async () => ({ ok: false, reason: 'cancelled' }),
      commitLoadedPath: async () => true,
    },
  };
  (globalThis as { timeMapApi?: TimeMapApi }).timeMapApi = bench.api;
  return bench;
}

export interface AppBench {
  readonly store: StoreApi<SessionStore<DomainProject>>;
  readonly api: AppBenchApi;
  readonly open: (project: DomainProject) => Promise<void>;
  readonly flush: () => Promise<void>;
  readonly key: (key: string, init?: KeyboardEventInit) => Promise<void>;
  readonly click: (testId: string) => Promise<void>;
  /** 地図の上の道具の入力層を、地理座標で押す。`init` で修飾キーを足せる。 */
  readonly tap: (layerTestId: string, lon: number, lat: number, init?: { readonly shiftKey?: boolean }) => Promise<void>;
  /** 地図上のツールの入力層で、ポインタを地理座標へ移動する（クリックはしない）。再描画が終わるまで待つ。 */
  readonly hover: (layerTestId: string, lon: number, lat: number) => Promise<void>;
  /** 地図の上を、地理座標で引く（頂点・動かすの道具）。 */
  readonly drag: (from: readonly [number, number], to: readonly [number, number]) => Promise<void>;
  /** 地図の上の入力層を、地理座標で右クリックする。 */
  readonly rightClick: (layerTestId: string, lon: number, lat: number) => Promise<void>;
  readonly moveTo: (year: number) => Promise<void>;
  /** .gimoza をウィンドウへ落とす。 */
  readonly drop: (project: DomainProject) => Promise<void>;
  readonly has: (testId: string) => boolean;
  readonly text: (testId: string) => string;
}

/** 検査ごとに描画フレームの待ち方を選べる。既定の検査台の待ち方は変えない。 */
export interface AppBenchTiming {
  readonly waitForHover?: () => Promise<void>;
  /**
   * 既定では、操作の後に `aria-busy="true"` の表示が消えるまで待つ（下の `flush`）。進行処理の進め
   * 方を検査側で差し替え、進行中の表示そのものを確認する検査だけが `false` を指定する。
   */
  readonly waitForCommit?: boolean;
}

/** App を描いて、書類を 1 つ開くまでを行う。`latestStore` は検査が控えた店を返す。 */
export async function mountApp(
  latestStore: () => StoreApi<SessionStore<DomainProject>>,
  project: DomainProject,
  prepareApi?: (bench: AppBenchApi) => void,
  timing?: AppBenchTiming,
): Promise<AppBench> {
  stubAppCanvas();
  const api = installBenchApi();
  prepareApi?.(api);
  render(createElement(App));
  const flush = async (): Promise<void> => {
    await act(async () => {
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });
    // 確定処理は 1 フレーム遅れて実行される（`useDeferredCommit`）か、120ms を超えると区切って
    // 画面の描画へ制御を譲る（`runProcessSteps`）。どちらも上の待機処理では完了しないため、押した
    // 直後に記録を読む検査は、負荷で実時間が延びた回だけ未完了の記録を読んで失敗する（B640）。
    // そのため進行中の表示（`aria-busy="true"`）が消えるまで待つ。時間の上限は、表示が
    // 消えないままの検査をここで止めないためのもので、上限を超えたらそのまま返す（判定は検査側の
    // 期待値に委ねる）。
    if (timing?.waitForCommit === false) return;
    for (let i = 0; i < 600; i += 1) {
      if (document.querySelector('[aria-busy="true"]') === null) return;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 16));
      });
    }
  };
  await flush();
  const key = async (k: string, init: KeyboardEventInit = {}): Promise<void> => {
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...init });
    });
    await flush();
  };
  const open = async (p: DomainProject): Promise<void> => {
    api.next = async () => loadedResponse(p);
    await key('o', { ctrlKey: true, code: 'KeyO' });
  };
  await open(project);
  const click = async (testId: string): Promise<void> => {
    act(() => {
      fireEvent.click(screen.getByTestId(testId));
    });
    await flush();
  };
  const tap = async (
    layerTestId: string,
    lon: number,
    lat: number,
    init: { readonly shiftKey?: boolean } = {},
  ): Promise<void> => {
    const at = clientOf(lon, lat);
    const layer = screen.getByTestId(layerTestId);
    act(() => {
      fireEvent.pointerDown(layer, { button: 0, buttons: 1, pointerId: 1, ...at, ...init });
    });
    act(() => {
      fireEvent.pointerUp(layer, { button: 0, pointerId: 1, ...at, ...init });
    });
    await flush();
  };
  const hover = async (layerTestId: string, lon: number, lat: number): Promise<void> => {
    act(() => {
      fireEvent.pointerMove(screen.getByTestId(layerTestId), { pointerId: 1, ...clientOf(lon, lat) });
    });
    // ポインタの移動も地図の描き直しも、次の描画フレームまでまとめられる。
    if (timing?.waitForHover !== undefined) {
      await timing.waitForHover();
    } else {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 60));
      });
    }
  };
  const drag = async (
    from: readonly [number, number],
    to: readonly [number, number],
  ): Promise<void> => {
    const layer = screen.getByTestId('map-input-layer');
    act(() => {
      fireEvent.pointerDown(layer, { button: 0, buttons: 1, pointerId: 1, ...clientOf(...from) });
    });
    for (let i = 1; i <= 4; i += 1) {
      const at = clientOf(from[0] + ((to[0] - from[0]) * i) / 4, from[1] + ((to[1] - from[1]) * i) / 4);
      act(() => {
        fireEvent.pointerMove(layer, { buttons: 1, pointerId: 1, ...at });
      });
    }
    act(() => {
      fireEvent.pointerUp(layer, { button: 0, pointerId: 1, ...clientOf(...to) });
    });
    await flush();
  };
  const rightClick = async (layerTestId: string, lon: number, lat: number): Promise<void> => {
    const at = clientOf(lon, lat);
    const layer = screen.getByTestId(layerTestId);
    act(() => {
      fireEvent.pointerDown(layer, { button: 2, buttons: 2, pointerId: 1, ...at });
    });
    act(() => {
      fireEvent.pointerUp(layer, { button: 2, pointerId: 1, ...at });
    });
    await flush();
  };
  const store = latestStore();
  const moveTo = async (year: number): Promise<void> => {
    act(() => store.getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump));
    await flush();
  };
  const drop = async (p: DomainProject): Promise<void> => {
    api.next = async () => loadedResponse(p);
    const file = new File(['x'], 'bench.gimoza');
    Object.defineProperty(file, 'path', { value: 'C:/bench.gimoza' });
    act(() => {
      fireEvent.drop(screen.getByTestId('app-shell'), { dataTransfer: { files: [file], types: ['Files'] } });
    });
    await flush();
  };
  return {
    store,
    api,
    open,
    flush,
    key,
    click,
    tap,
    hover,
    drag,
    rightClick,
    moveTo,
    drop,
    has: (testId) => screen.queryByTestId(testId) !== null,
    text: (testId) => screen.queryByTestId(testId)?.textContent ?? '',
  };
}

/** 地理座標 → 画面の位置。レンダラの逆変換は経度・緯度ごとに 1 次なので、2 点から求める。 */
export function clientOf(lon: number, lat: number): { readonly clientX: number; readonly clientY: number } {
  const hook = (window as unknown as {
    readonly __E2E__: {
      readonly screenToWorld: (x: number, y: number) => { readonly lon: number; readonly lat: number };
    };
  }).__E2E__;
  const origin = hook.screenToWorld(0, 0);
  const right = hook.screenToWorld(100, 0);
  const down = hook.screenToWorld(0, 100);
  return {
    clientX: ((lon - origin.lon) * 100) / (right.lon - origin.lon),
    clientY: ((lat - origin.lat) * 100) / (down.lat - origin.lat),
  };
}

/** メニューを開き、命令の番号で項目を押す。 */
export async function runMenuCommand(app: AppBench, menu: string, command: string): Promise<void> {
  await app.click(`menu-${menu}`);
  const item = screen.getByTestId(`menu-items-${menu}`).querySelector(`[data-command="${command}"]`);
  if (item === null) throw new Error(`${command} が無い`);
  act(() => {
    fireEvent.click(item);
  });
  await app.flush();
}

/** メニューを開き、画面の文言で項目を探し、押せることを確かめて押す。 */
export async function runLabeledMenuCommand(
  app: AppBench,
  menu: 'edit' | 'file',
  command: keyof typeof MENU_ITEM_LABELS,
): Promise<void> {
  await app.click(`menu-${menu}`);
  const item = screen
    .getAllByRole('menuitem')
    .find((e) => e.textContent?.startsWith(MENU_ITEM_LABELS[command]));
  expect(item, command).toBeDefined();
  expect(item, command).not.toBeDisabled();
  act(() => {
    fireEvent.click(item!);
  });
  await app.flush();
}

export async function typeInto(app: AppBench, testId: string, value: string): Promise<void> {
  act(() => {
    fireEvent.change(screen.getByTestId(testId), { target: { value } });
  });
  await app.flush();
}

/** 押せるようになるのを待って押す。 */
export async function clickWhenEnabled(app: AppBench, testId: string): Promise<void> {
  await waitFor(() => expect(screen.getByTestId(testId)).not.toBeDisabled());
  await app.click(testId);
}

/** 入力欄から焦点を外して、Ctrl+Z か Ctrl+Y を打つ（欄の中では欄の取り消しになる）。 */
export async function historyKey(app: AppBench, key: 'z' | 'y'): Promise<void> {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key(key, { ctrlKey: true, code: key === 'z' ? 'KeyZ' : 'KeyY' });
}

/** 年月日のある時点へ移動する（年だけなら `AppBench.moveTo`）。 */
export async function moveToTime(app: AppBench, time: TimePoint): Promise<void> {
  act(() => app.store.getState().setCurrentTime(time, TIME_CHANGE_SOURCE.NumericJump));
  await app.flush();
}

/** 右サイドバーの名前の欄（追加の道具の名前の欄は別）。 */
export function propertyNameInput(): HTMLElement {
  const found = screen
    .getAllByLabelText(PROPERTY_STRINGS.nameLabel)
    .find((element) => element.getAttribute('data-testid') !== 'add-name');
  if (found === undefined) throw new Error('右サイドバーに名前の欄が無い');
  return found;
}

/** 開くときの検査が、不整合もお知らせも出さない。 */
export function expectConsistent(root: DomainProject): void {
  const checked = checkConsistency(root, getCalendar('gregorian'));
  expect(checked.inconsistencies).toEqual([]);
  expect(checked.notices ?? []).toEqual([]);
}

/** 不整合が無く、元に戻すと `start` に、やり直すと元の形に戻り、開き直しても変わらない。 */
export async function expectKept(app: AppBench, start: DomainProject): Promise<void> {
  const current = (): DomainProject => app.store.getState().domain;
  expectConsistent(current());
  const after = serialize(current());
  await historyKey(app, 'z');
  expect(serialize(current())).toEqual(serialize(start));
  await historyKey(app, 'y');
  expect(serialize(current())).toEqual(after);
  await app.click('tool-edit.select');
  const edited = current();
  await app.open(edited);
  await app.click('unsaved-discard');
  expect(current()).not.toBe(edited);
  expect(app.has('repair-dialog')).toBe(false);
  expect(serialize(current())).toEqual(after);
}

/** 差し替えた予約を、確定が終わるまで 1 つずつ進める。 */
export async function drainQueue(app: AppBench, queued: (() => void)[]): Promise<void> {
  for (let pass = 0; queued.length > 0 && pass < 200; pass += 1) {
    act(() => queued.shift()!());
    await app.flush();
  }
  expect(queued).toHaveLength(0);
}

/** 右クリックのメニューから、文言で項目を選ぶ。 */
export async function chooseContextMenu(app: AppBench, label: string): Promise<void> {
  const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent === label);
  expect(item, label).toBeDefined();
  act(() => {
    fireEvent.click(item!);
  });
  await app.flush();
}

/** 地物の一覧の行を右クリックする。 */
export async function openLedgerRowMenu(app: AppBench, id: string): Promise<void> {
  act(() => {
    fireEvent.contextMenu(screen.getByTestId(`ledger-row-${id}`));
  });
  await app.flush();
}

/** 歴史 `histories` だけの書類を `year` 年の閲覧モードで開く。 */
export async function mountInViewMode(
  histories: DomainProject['histories'],
  year: number,
  latestStore: Parameters<typeof mountApp>[0],
): Promise<AppBench> {
  // 名前欄への焦点移動が呼ぶ（jsdom には無い）。
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(latestStore, { ...buildEmptyProject(), histories });
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}
