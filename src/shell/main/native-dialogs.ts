// OS のファイルを選ぶ画面。Electron の実物は `main/index.ts` が渡す。
//
// 親のウィンドウを必ず渡す。渡さないと、画面を開いたまま地図を操作でき、
// 読み込みが終わったときにその編集が消える。
//
// E2E では画面を出さず、環境変数で渡されたパスを返す。本番ではどちらも null。

import { SHELL_MAIN_STRINGS } from './strings';

/** {@link createNativeDialogs} の結果。 */
export interface NativeDialogs {
  showSaveDialog: (defaultPath?: string) => Promise<string | undefined>;
  showOpenDialog: () => Promise<string | undefined>;
  showOpenImageDialog: () => Promise<string | undefined>;
}

interface FileFilter {
  readonly name: string;
  readonly extensions: string[];
}

export interface OpenDialogRequest {
  readonly properties: ['openFile'];
  readonly filters: FileFilter[];
  readonly defaultPath?: string;
}

export interface SaveDialogRequest {
  readonly filters: FileFilter[];
  readonly defaultPath?: string;
}

/**
 * Electron の `dialog` のうち、使う部分。`owner` が `undefined` なのは、ウィンドウが
 * 1 つも無いときだけ。
 */
export interface NativeDialogPort<W> {
  showOpenDialog(
    owner: W | undefined,
    request: OpenDialogRequest,
  ): Promise<{ readonly canceled: boolean; readonly filePaths: readonly string[] }>;
  showSaveDialog(
    owner: W | undefined,
    request: SaveDialogRequest,
  ): Promise<{ readonly canceled: boolean; readonly filePath?: string }>;
}

export interface NativeDialogOptions<W> {
  readonly port: NativeDialogPort<W>;
  /** ダイアログを開く時点で親として扱うウィンドウを返す関数。 */
  readonly owner: () => W | undefined;
  readonly platform: NodeJS.Platform;
  readonly e2eSaveAsPath: string | null;
  readonly e2eOpenPath: string | null;
}

const PROJECT_FILTERS: FileFilter[] = [{ name: 'gimoza', extensions: ['gimoza'] }];
// 地図画像の差し替え用フィルタ。レンダラー側の検査で許可する形式だけを含める。
const IMAGE_FILTERS: FileFilter[] = [{ name: SHELL_MAIN_STRINGS.imageFilterName, extensions: ['png', 'jpg', 'jpeg'] }];

/**
 * 前に使ったフォルダを開かせるための `defaultPath`。
 *
 * Electron 43 からは、何も渡さないと毎回ダウンロードのフォルダが開く。Windows では、
 * 絶対パスでない値を渡すと、OS が前に使ったフォルダを開く。ほかの OS では扱いが違うので
 * 渡さない。
 */
function rememberedFolder(platform: NodeJS.Platform): { readonly defaultPath?: string } {
  return platform === 'win32' ? { defaultPath: '.' } : {};
}

export function createNativeDialogs<W>(options: NativeDialogOptions<W>): NativeDialogs {
  const { port, owner, platform, e2eSaveAsPath, e2eOpenPath } = options;
  const pickOne = async (filters: FileFilter[]): Promise<string | undefined> => {
    const result = await port.showOpenDialog(owner(), {
      properties: ['openFile'],
      filters,
      ...rememberedFolder(platform),
    });
    return result.canceled ? undefined : result.filePaths[0];
  };
  return {
    showSaveDialog: async (defaultPath) => {
      if (e2eSaveAsPath !== null) return e2eSaveAsPath;
      // 世代から復元したあとは、元の保存ファイルを既定のファイル名にする（V14 の規則 ②）。
      const result = await port.showSaveDialog(owner(), {
        filters: PROJECT_FILTERS,
        ...(defaultPath === undefined ? rememberedFolder(platform) : { defaultPath }),
      });
      return result.canceled ? undefined : result.filePath;
    },
    showOpenDialog: async () => {
      if (e2eOpenPath !== null) return e2eOpenPath;
      return pickOne(PROJECT_FILTERS);
    },
    showOpenImageDialog: () => pickOne(IMAGE_FILTERS),
  };
}
