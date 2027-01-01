// 保存先などの状態。新規・読み込み・保存のたびに、丸ごと差し替える（教訓 §5.36）。
// 一部だけを差し替えると、画面のプロジェクトと保存先が食い違う。
//
// 未保存の変更があるかは、ここには持たない。ストアの `projectDirty` だけで見る。

import { PRESET_BASEMAP_ID, FULL_WORLD_META } from '../../domain/basemap/preset';
import type { DomainProject, ProjectSettings } from '../../domain/persistence/index';
import type { RestoredFrom } from '../../shell/ipc/contract';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';
import { toPersistedUiSettings } from './ui-settings-bridge';

/**
 * 保存先などの状態。`savePath` は今の保存先の絶対パスで、未確定なら null。null なら、
 * 保存は名前を付けて保存になる。
 */
export interface SaveContext {
  readonly savePath: string | null;
  /**
   * 保存先を取り下げたか（{@link contextWithoutSaveTarget}）。ファイルは開けたが、保存先の確定に
   * 失敗したときだけ真。新規ではないので、「（新規・未保存）」でなく「保存先: 未確定」と表示する。
   */
  readonly destinationRetracted: boolean;
  /**
   * 世代から開いたときの、元のファイルと世代の日時。このとき `savePath` は null。保存できたら
   * 消える。
   */
  readonly restoredFrom: RestoredFrom | null;
}

/** App へ知らせる、保存の状態。タイトルと状態行が使う。 */
export interface SaveStatus {
  /** いまの保存先の絶対パス。null = 保存先が決まっていない新規。 */
  readonly savePath: string | null;
  /** 最後に保存できた時刻（epoch ms）。null は、開いてからまだ保存していない。 */
  readonly savedAtMs: number | null;
  /**
   * 自動保存を実行できる状態か。保存先が未確定か、この文書をまだ手動で保存できていなければ偽。自動保存は
   * 何もしないので、状態行の「最終保存」の枠に、そのことを表示する。
   */
  readonly autoSaveArmed: boolean;
  /** 保存先を取り下げたか。画面には「保存先: 未確定」と出す。 */
  readonly destinationRetracted: boolean;
  /** 世代から開いて、まだどこにも保存していないとき。null = そうではない。 */
  readonly restoredFrom: RestoredFrom | null;
  /**
   * 直前の自動保存が失敗した理由。成功したか、まだ実行していなければ null。「最終保存」の枠に
   * 表示する。次に保存できたとき（手動保存も含む）と、別の文書へ切り替わったときに消える。
   */
  readonly autoSaveFailure: string | null;
}

/**
 * 上書きの確認から戻ったときに、書き込んでよいかを判定する。確認中にプロジェクトが切り替わると、
 * 確認したファイルとは別のファイルへ書き込んでしまう。確認前の保存先と番号を控えておき、番号が
 * 変わっていたら、保存先が同じときだけ書き込む。
 */
export const SAVE_AFTER_CONFIRM = {
  /** そのまま保存してよい。 */
  Save: 'save',
  /** 利用者がやめた。 */
  Cancel: 'cancel',
  /** 確認の間に保存先が変わった。書かずに中止する。 */
  DestinationChanged: 'destination-changed',
} as const;

export type SaveAfterConfirm = (typeof SAVE_AFTER_CONFIRM)[keyof typeof SAVE_AFTER_CONFIRM];

export function decideSaveAfterConfirm(input: {
  /** 利用者が「上書き保存する」を押したか。 */
  readonly confirmed: boolean;
  /** 確認を出したときの保存先。 */
  readonly pathAtPrompt: string;
  /** 確認を出したときの保存文脈の世代番号。 */
  readonly generationAtPrompt: number;
  /** いまの保存先。 */
  readonly pathNow: string | null;
  /** いまの保存文脈の世代番号。 */
  readonly generationNow: number;
}): SaveAfterConfirm {
  if (!input.confirmed) return SAVE_AFTER_CONFIRM.Cancel;
  // 世代が動いていない = 保存文脈は 1 度も差し替わっていない（＝同じファイル）。
  if (input.generationNow === input.generationAtPrompt) return SAVE_AFTER_CONFIRM.Save;
  // 世代が動いた。行き先が同じなら書いてよい（保存の完了で世代だけが進む経路がある）。
  return input.pathNow === input.pathAtPrompt
    ? SAVE_AFTER_CONFIRM.Save
    : SAVE_AFTER_CONFIRM.DestinationChanged;
}

export function buildNewProjectContext(): SaveContext {
  return {
    savePath: null,
    // 保存先が無いのは「まだ決めていない」からで、取り下げたからではない。
    destinationRetracted: false,
    restoredFrom: null,
  };
}

/** ファイルを開いたときの状態。開いたファイルが保存先になる。 */
export function contextForLoadedFile(args: { readonly path: string }): SaveContext {
  return {
    savePath: args.path,
    destinationRetracted: false,
    restoredFrom: null,
  };
}

/**
 * 世代から開いたときの状態。保存先は確定しない。世代のパスを保存先にすると、次の保存で世代が
 * 上書きされる。メインプロセスの側も、同じように確定しない。
 */
export function contextForRestoredBackup(args: { readonly restoredFrom: RestoredFrom }): SaveContext {
  return {
    savePath: null,
    destinationRetracted: false,
    restoredFrom: args.restoredFrom,
  };
}

/** 保存できた後の状態。書いた先が保存先になる。 */
export function contextAfterSave(context: SaveContext, savedPath: string): SaveContext {
  return {
    ...context,
    savePath: savedPath,
    // 書けたのだから宛先は確定している。
    destinationRetracted: false,
    // 世代から開いたあとでも、書けた先が新しい保存先になる。
    restoredFrom: null,
  };
}

/**
 * 保存先を取り下げた状態。ファイルは開けたが、メインプロセスが保存先を確定できなかったときに使う。
 * 取り下げないと、次の保存で、前のファイルへこのプロジェクトが書き込まれる。
 */
export function contextWithoutSaveTarget(context: SaveContext): SaveContext {
  return { ...context, savePath: null, destinationRetracted: true };
}

/** 保存に、名前を付けて保存が要るか（保存先が未確定か）。 */
export function needsSaveAs(context: SaveContext): boolean {
  return context.savePath === null;
}

/** 新規のプロジェクトの設定。赤道の長さと扁平率の既定は、`DEFAULT_PROJECT_SETTINGS` にある。 */
const NEW_PROJECT_SETTINGS: ProjectSettings = {
  calendarId: 'gregorian',
  gridSpacingDeg: 10,
  snapDistancePx: 50,
  autoColorDefault: true,
};

/** 新規の、空のプロジェクト。地物は無く、背景地図は同梱のもの。呼ぶたびに新しい値を返す。 */
export function buildEmptyProject(): DomainProject {
  return {
    histories: [],
    settings: NEW_PROJECT_SETTINGS,
    baseMap: { source: PRESET_BASEMAP_ID, meta: FULL_WORLD_META },
    // 画面の設定の既定。ストアの既定と同じ。
    uiSettings: toPersistedUiSettings(DEFAULT_PROJECT_SETTINGS),
  };
}
