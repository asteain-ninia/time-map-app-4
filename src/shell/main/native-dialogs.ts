// メインプロセスのファイルダイアログをまとめたモジュール。Electron を import しない。
// 実物の接続は合成ルートで行う（開発ガイド §5.41）。
//
// 親ウィンドウは必ず渡す（`docs/実装済み.md` の B120）。渡さないとダイアログがウィンドウと無関係に
// 開き、開いたまま地図を操作できる状態になる。読み込み中の編集内容が反映時に消える原因の 1
// つである。親ウィンドウを渡せば OS のモーダルダイアログになる。
//
// E2E では実際のダイアログを表示せず、環境変数で指定したパスを先に返す。
// この値は合成ルートが `E2E_TEST=1` のときだけ渡し、本番では両方とも null である。

/**
 * {@link createNativeDialogs} が返す 3 つのメソッド。`ipc-handlers` の `dialog` と同じ型である。
 */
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
 * Electron の `dialog` のうち利用するメソッド。`owner` が `undefined` になるのはウィンドウが 1 つも
 * 無いときだけである。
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
// FR-04: 地図画像の差し替え用フィルタ。レンダラー側の検査で許可する形式だけを含める。
const IMAGE_FILTERS: FileFilter[] = [{ name: 'image', extensions: ['png', 'jpg', 'jpeg'] }];

/**
 * 開く場所を指定しないとき、前に使ったフォルダを OS に選ばせるための `defaultPath`。
 *
 * Electron 43 から、`defaultPath` を渡さないと毎回ダウンロードのフォルダが開く。Windows では絶対パスで
 * ない値を渡すと、Electron はフォルダを指定せず、OS が前に使ったフォルダを開く（起動し直しても残る）。
 * ほかの OS では相対パスの扱いが違うので渡さない。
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
      // 増分 8D: 世代から復元したあとは、元の保存ファイルを既定のファイル名にする（V14 の規則 ②）。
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
