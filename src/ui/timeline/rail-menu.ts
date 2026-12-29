// UI layer (U21 / 時刻レール): **レールの右クリックの中身**（設計書 §I.3 の「時刻レールの
// 錨の印」「時刻レールの空白」。増分 7 の申し送り §10 の 1 つ目）。
//
// **中身の操作はどれも既存の経路を呼ぶだけ**で、新しい操作は作らない（依頼書の条件）:
//   - 移動 … レールの `jumpTo`（クリックと同じ 1 本）
//   - 開始年を変える … 素性欄の錨表の「存続期間」の欄を開いて開始の欄へ焦点を置く
//   - ほかの錨から項目を写す … 素性欄の錨表のボタンと同じ確認の画面（`property/useAnchorEdit.ts`）
//   - 消す … 素性欄の錨表と同じ影響の板 → 同じ `buildDeleteAnchorIntent`
//   - この年に歴史の錨を作成 … 錨の作成を要求し、確認が済んでからその年へ移動
//   - 左端にする … レールの横スクロール（Shift＋ホイールと同じ `scrollByPixels`）
//   - 全体表示 … 操作列の［全体］と同じ `fitAll`
//
//   - ○年に終わったことにする … 素性欄のボタン・地図の右クリックと同じ「この年に終わったことに
//     する」の経路（影響の板・確定・取り消し 1 回）を、**その錨の年**で呼ぶ
//
// 最後の項目は設計書 §I.3 が「この錨から後を切る」と呼んでいたもの（B66）。何を切るのかは
// 2026-11-03 に所有者が「その錨の年で地物を終わらせる」と裁定した。項目名は既存の文言の
// 言い方（「1200年に終わったことにする」）に揃える。既存の経路が断る形（集約地物の下位領域、
// その錨の年に地物が現れたばかりで何も残らない）は、押す前に理由つきで灰色にする。
//
// 組み立ては純粋で、可否と理由をここ 1 か所で決める（出す=起きる、教訓 5.6）。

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
      /** その錨の時点（「1200年」。月日つきの錨は「1200年6月1日」）。終わらせる項目の名前に入れる。 */
      readonly endLabel: string;
      /**
       * その錨の年で終わらせるのを、既存の「終わったことにする」が断る理由（断らないなら null）。
       * 判定は合成ルートが確定と同じ関数で出す（ここで条件を写さない＝教訓 5.44）。
       */
      readonly endRefusal: string | null;
    }
  | {
      readonly kind: 'empty';
      readonly editable: boolean;
      /** 地物を選んでいるか。 */
      readonly hasSelection: boolean;
      /** 押した年に、選んでいる地物の錨が既にあるか。 */
      readonly anchorAtYear: boolean;
      /** 実際の錨作成が断る理由。選択・既存錨の既存文言はここより優先する。 */
      readonly createRefusal?: string | null;
      /** 表示範囲を、幅を保ったまま右へ動かせるか。 */
      readonly canScrollRight: boolean;
    };

function item(id: RailMenuItemId, label: string, reason: string | null): RailMenuItem {
  return { id, label, enabled: reason === null, reason };
}

export function composeRailMenu(input: RailMenuInput): readonly RailMenuItem[] {
  if (input.kind === 'anchor') {
    // 直す 4 項目の可否は同じ順で見る: 読むだけ → 項目ごとの理由（最後の 1 本・終わらせられない）。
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
        // **素性欄のボタンと同じ文**（`PROPERTY_STRINGS.endHereLabel`）を引く ―― 同じ操作を
        // 別の言い方で呼ぶと、別の操作に見える。文言の表は何も読み込まない決まりなので、
        // 表どうしをつながず、ここで素性欄の表から引く。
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
