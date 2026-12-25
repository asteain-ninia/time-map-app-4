// 右サイドバーの「輪郭」の行（FR-07。世界を一周する輪郭の状態・［反対側にする］・［一周の輪郭に変換］）の文言。
// 土地の側の呼び方とボタンの文は、面の追加（`add/strings.ts`）と同じものを使う。

import type { PoleSide } from '../../domain/ring';
import { ADD_STRINGS, poleSideName } from '../add/strings';

/** 「輪郭」の行のボタンの操作。値は {@link OUTLINE_STRINGS} のボタンの文の鍵。 */
export const OUTLINE_EDIT = { Convert: 'convert', Flip: 'flip' } as const;
export type OutlineEdit = (typeof OUTLINE_EDIT)[keyof typeof OUTLINE_EDIT];

export const OUTLINE_STRINGS = {
  label: '輪郭',
  /** 地図の端まで下ろした形。 */
  mapFrame: 'ふつうの輪郭',
  convert: '一周の輪郭に変換',
  flip: ADD_STRINGS.flipCirclingSide,
  circling: ADD_STRINGS.circlingState,
  /** 北極側と南極側に 1 つずつ領土を持つ面。 */
  circlingBothSides: '一周（北極側と南極側が土地）',
  circlingWithHoles: (count: number): string => `一周・穴 ${String(count)} つ`,
  converted: (at: string): string => `${at}の形を一周の輪郭に変換しました`,
  flipped: (at: string, side: PoleSide): string => `${at}の土地を${poleSideName(side)}にしました`,
  /** より新しい年の歴史の錨は変わらないこと。`button` は、その年でも使うボタンの文。 */
  notInNewer: (first: string, count: number, button: string): string =>
    `${first}以降の記録 ${String(count)} 件の輪郭は変わっていません。変えるには、その年に移動して［${button}］を押してください`,
  sentenceEnd: '。',
} as const;
