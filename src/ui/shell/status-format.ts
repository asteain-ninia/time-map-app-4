// ステータスバーとウィンドウタイトルの文を作る。

import { SHELL_TEXT } from './strings';
import { groupIntegerDigits } from '../number-format';

/** ファイルの絶対パスから、画面に出す名前（拡張子込み）を取り出す。 */
export function fileNameOf(savePath: string | null): string | null {
  if (savePath === null) return null;
  const normalized = savePath.replace(/\\/g, '/');
  const last = normalized.slice(normalized.lastIndexOf('/') + 1);
  return last.length > 0 ? last : null;
}

/** アプリの名前。`src/ui/index.html` の `<title>` と同じにする。 */
export const APP_NAME = 'gimoza';

/** 保存先が決まっていない新規プロジェクトの、ファイル名の代わりに出す文字。 */
export const UNSAVED_NEW_PROJECT = SHELL_TEXT.unsavedNewProject;

/** 読み込みは成功したが、保存先を確定できなかったときに、ファイル名の代わりに出す文。 */
export const DESTINATION_UNDETERMINED = SHELL_TEXT.destinationUndetermined;

/** 未保存の印。 */
export const DIRTY_MARK = '●';

/** 世代から開いたときの「何の、いつの世代か」。 */
export interface RestoredFromLabel {
  /** 元の保存ファイルの名前（拡張子込み）。 */
  readonly sourceName: string;
  /** その世代を保存した時刻（epoch ms。実時間）。 */
  readonly savedAtMs: number;
}

/** 世代から開いて、まだ保存していないときに、ファイル名の代わりに出す文。日時は保存した実際の時刻。 */
export function restoredFileLabel(restored: RestoredFromLabel): string {
  return SHELL_TEXT.restoredFileLabel(restored.sourceName, formatDateMinute(restored.savedAtMs));
}

export interface WindowTitleInput {
  /** 世界名（プロジェクト名）。空なら段ごと出さない。 */
  readonly worldName: string;
  /** 保存先のファイル名（拡張子込み）。null なら「（新規・未保存）」。 */
  readonly fileName: string | null;
  readonly dirty: boolean;
  /** 保存先を取り下げた状態か（読み込みは成功したが宛先の確定に失敗した）。 */
  readonly destinationRetracted?: boolean;
  /** 世代から開いて、まだ保存していないとき。 */
  readonly restoredFrom?: RestoredFromLabel | null;
}

/** ファイル名の欄の文。優先順は、保存先の名前 → 世代から復旧 → 保存先が未確定 → 新規。 */
export function fileSlotText(input: {
  readonly fileName: string | null;
  readonly destinationRetracted?: boolean;
  readonly restoredFrom?: RestoredFromLabel | null;
}): string {
  if (input.fileName !== null) return input.fileName;
  if (input.restoredFrom !== undefined && input.restoredFrom !== null) {
    return restoredFileLabel(input.restoredFrom);
  }
  return input.destinationRetracted === true ? DESTINATION_UNDETERMINED : UNSAVED_NEW_PROJECT;
}

/** ウィンドウタイトル。例「gimoza — デーレ界 — derle-world.gimoza ●」。世界の名前が空なら省く。 */
export function buildWindowTitle(input: WindowTitleInput): string {
  const parts: string[] = [APP_NAME];
  const world = input.worldName.trim();
  if (world.length > 0) parts.push(world);
  parts.push(fileSlotText(input));
  const base = parts.join(' — ');
  return input.dirty ? `${base} ${DIRTY_MARK}` : base;
}

/**
 * 1 CSS ピクセルの物理的な長さ（m）。縮尺 1:N の N は、地図上の 1 ピクセルが表す距離をこれで割っ
 * た値で、devicePixelRatio は掛けない。画面の実寸とは一致しないが、桁を読むには足りる
 * （`docs/技術方針.md`）。
 */
export const METRES_PER_CSS_PX = 0.0254 / 96;

/** 縮尺の分母 N（赤道での値）。`zoom` の単位は「CSS ピクセル / 度」。計算できなければ null。 */
export function scaleDenominator(zoomPxPerDeg: number, equatorLengthKm: number): number | null {
  if (!Number.isFinite(zoomPxPerDeg) || zoomPxPerDeg <= 0) return null;
  if (!Number.isFinite(equatorLengthKm) || equatorLengthKm <= 0) return null;
  const metresPerDegree = (equatorLengthKm * 1000) / 360;
  const metresPerPixel = metresPerDegree / zoomPxPerDeg;
  const denominator = metresPerPixel / METRES_PER_CSS_PX;
  return Number.isFinite(denominator) && denominator > 0 ? denominator : null;
}

/** 縮尺の表示。有効数字 3 桁に丸める（「1:169,000,000」）。null なら「—」。 */
export function formatScale(denominator: number | null): string {
  if (denominator === null) return '—';
  const rounded = roundToSignificant(denominator, 3);
  return `1:${groupIntegerDigits(rounded)}`;
}

function roundToSignificant(value: number, digits: number): number {
  return Number(value.toPrecision(digits));
}

/** 「最終保存 14:03」の時刻部分。24 時制・0 埋め（ロケールに依らない）。 */
export function formatClock(epochMs: number): string {
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** 「2026-10-03 14:03」の形。読めなければ「—」。 */
export function formatDateMinute(epochMs: number): string {
  const full = formatTimestamp(epochMs);
  return full === UNKNOWN_TIME ? full : full.slice(0, 16);
}

/** 日時が読めないとき（NaN 等）に出す文字。`formatScale` の「—」と揃える。 */
export const UNKNOWN_TIME = '—';

/**
 * 「2026-09-04 14:03:07」の形。
 *
 * `toLocaleString` は使わない。OS の地域と暦の設定で、和暦など違う文字になる。
 */
export function formatTimestamp(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return UNKNOWN_TIME;
  const yyyy = String(d.getFullYear()).padStart(4, '0');
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd} ${formatClock(epochMs)}:${ss}`;
}
