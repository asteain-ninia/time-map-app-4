// 時間軸の右クリックのメニューの中身。どれも前からある操作を呼ぶ。
//
// 「○年に終わったことにする」は、右サイドバーや地図の右クリックと同じことを、その歴史の錨の年で
// 行う。できないときは、理由を付けて押せなくする。

import { PROPERTY_STRINGS } from '../property/messages';

import { RAIL_STRINGS } from './rail-strings';

export const RAIL_MENU_ITEM = {
  JumpToAnchor: 'jumpToAnchor',
  ChangeAnchorStart: 'changeAnchorStart',
  EditAnchorItems: 'editAnchorItems',
  EndAtAnchor: 'endAtAnchor',
  DeleteAnchor: 'deleteAnchor',
  JumpHere: 'jumpHere',
  CreateAnchorHere: 'createAnchorHere',
  MakeLeftEdge: 'makeLeftEdge',
  FitAll: 'fitAll',
} as const;

export type RailMenuItemId = (typeof RAIL_MENU_ITEM)[keyof typeof RAIL_MENU_ITEM];

export interface RailMenuItem {
  readonly id: RailMenuItemId;
  readonly label: string;
  readonly enabled: boolean;
  /** 押せない理由（押せるなら null）。 */
  readonly reason: string | null;
}

/** 右クリックした場所の種類と、そこで判断に要る事実。 */
export type RailMenuInput =
  | {
      readonly kind: 'anchor';
      /** 直せるか（鍵が開いているか）。 */
      readonly editable: boolean;
      /** 系列の最後の 1 本か。 */
      readonly soleAnchor: boolean;
      /** その歴史の錨の時点（「1200年」「1200年6月1日」）。項目の名前に入れる。 */
      readonly endLabel: string;
      /** その時点で終わらせられない理由（できるなら null）。確定と同じ判定で出す。 */
      readonly endRefusal: string | null;
    }
  | {
      readonly kind: 'empty';
      readonly editable: boolean;
      /** 地物を選んでいるか。 */
      readonly hasSelection: boolean;
      /** 押した年に、選んでいる地物の錨が既にあるか。 */
      readonly anchorAtYear: boolean;
      /** 実際に歴史の錨を作成できない理由。選択・既存錨の既存文言はここより優先する。 */
      readonly createRefusal?: string | null;
      /** 表示範囲を、幅を保ったまま右へ動かせるか。 */
      readonly canScrollRight: boolean;
    };

function item(id: RailMenuItemId, label: string, reason: string | null): RailMenuItem {
  return { id, label, enabled: reason === null, reason };
}

export function composeRailMenu(input: RailMenuInput): readonly RailMenuItem[] {
  if (input.kind === 'anchor') {
    // 編集の項目は、まず閲覧モードかを見て、次に項目ごとの理由を見る。
    const editReason = !input.editable ? RAIL_STRINGS.menuReasonViewOnly : null;
    return [
      item(RAIL_MENU_ITEM.JumpToAnchor, RAIL_STRINGS.menuJumpToAnchor, null),
      item(RAIL_MENU_ITEM.ChangeAnchorStart, RAIL_STRINGS.menuChangeAnchorStart, editReason),
      item(
        RAIL_MENU_ITEM.EditAnchorItems,
        RAIL_STRINGS.menuEditAnchorItems,
        editReason ?? (input.soleAnchor ? RAIL_STRINGS.menuReasonNoOtherAnchor : null),
      ),
      // 削除より上に置く（地図の右クリックと同じ順。「消す」と呼ばれる操作の実体はたいてい終了）。
      item(
        RAIL_MENU_ITEM.EndAtAnchor,
        // 右サイドバーのボタンと同じ文を使う。違う言い方だと、別の操作に見える。
        PROPERTY_STRINGS.endHereLabel(input.endLabel),
        editReason ?? input.endRefusal,
      ),
      item(
        RAIL_MENU_ITEM.DeleteAnchor,
        RAIL_STRINGS.menuDeleteAnchor,
        editReason ?? (input.soleAnchor ? RAIL_STRINGS.menuReasonSoleAnchor : null),
      ),
    ];
  }
  const createReason = !input.editable
    ? RAIL_STRINGS.menuReasonViewOnly
    : !input.hasSelection
      ? RAIL_STRINGS.menuReasonNoSelection
      : input.anchorAtYear
        ? RAIL_STRINGS.menuReasonAnchorExists
        : input.createRefusal ?? null;
  return [
    item(RAIL_MENU_ITEM.JumpHere, RAIL_STRINGS.menuJumpHere, null),
    item(RAIL_MENU_ITEM.CreateAnchorHere, RAIL_STRINGS.menuCreateAnchorHere, createReason),
    item(
      RAIL_MENU_ITEM.MakeLeftEdge,
      RAIL_STRINGS.menuMakeLeftEdge,
      input.canScrollRight ? null : RAIL_STRINGS.menuReasonRightEndShown,
    ),
    item(RAIL_MENU_ITEM.FitAll, RAIL_STRINGS.menuFitAll, null),
  ];
}
