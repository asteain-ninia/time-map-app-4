// 鍵盤の持ち主（`focusOwner`）の導出と、そこから決まる「何が通るか」（設計書 §D.1 / §D.4）。
//
// 11 項目を手で OR した 1 つの真偽値にすると、**項目を足すたびに 3 か所を同時に
// 直す必要があり、直し漏らすと穴が空く**（道具を選んだだけで Ctrl+Z・Delete・Escape・
// 右クリックが全部止まる）。ここで固定するのは 2 つ:
//   1. **順序**（いちばん前にあるものが持つ）。同時に開いていても迷わない。
//   2. **持ち主ごとの可否の表**。特に「右クリックはダイアログのときだけ止まる」。

import { describe, expect, it } from 'vitest';

import { COMMAND_ID } from './commands';
import { DRAFTING_TOOL, type ToolKeyStroke } from './tool-keys';

/** 打鍵の形（Ctrl は ctrl が真のとき）。 */
const key = (k: string, ctrl = false, shift = false): ToolKeyStroke => ({
  key: k,
  ctrlKey: ctrl,
  metaKey: false,
  shiftKey: shift,
  altKey: false,
});

import {
  FOCUS_OWNER,
  deriveFocusOwner,
  SHORTCUT_REFUSAL,
  explainsRefusal,
  promotesOnContextMenu,
  shortcutRefusalOf,
  suspendsContextMenu,
  suspendsShortcuts,
  type FocusOwner,
} from './focus-owner';

const NOTHING = {
  modalOpen: false,
  popoverOpen: false,
  textFocused: false,
  toolDrawing: false,
} as const;

describe('鍵盤の持ち主の導出（設計書 §D.1）', () => {
  it('何も開いていなければ地図が持つ', () => {
    expect(deriveFocusOwner(NOTHING)).toBe(FOCUS_OWNER.Map);
  });

  it('地図が載る前は none（map と区別する）', () => {
    expect(deriveFocusOwner({ ...NOTHING, mapReady: false })).toBe(FOCUS_OWNER.None);
  });

  it('いちばん前にあるものが持つ（同時に開いていても迷わない）', () => {
    // 全部開いている → モーダル。順序は明示した優先順位で決める（条件を書いた順に
    // 依存させると、同時に開いたときに持ち主が読み取れなくなる）。
    const all = {
      modalOpen: true,
      popoverOpen: true,
      textFocused: true,
      toolDrawing: true,
    };
    expect(deriveFocusOwner(all)).toBe(FOCUS_OWNER.Modal);
    expect(deriveFocusOwner({ ...all, modalOpen: false })).toBe(FOCUS_OWNER.Popover);
    expect(deriveFocusOwner({ ...all, modalOpen: false, popoverOpen: false })).toBe(
      FOCUS_OWNER.Text,
    );
    expect(
      deriveFocusOwner({
        ...all,
        modalOpen: false,
        popoverOpen: false,
        textFocused: false,
      }),
    ).toBe(FOCUS_OWNER.ToolDrawing);
  });
});

describe('持ち主ごとに何が通るか（設計書 §D.4 の表）', () => {
  const ALL_OWNERS: readonly FocusOwner[] = [
    FOCUS_OWNER.Modal,
    FOCUS_OWNER.Popover,
    FOCUS_OWNER.Text,
    FOCUS_OWNER.ToolDrawing,
    FOCUS_OWNER.Map,
    FOCUS_OWNER.None,
  ];

  it('大域の打鍵はモーダル・ポップオーバー・下書きのときだけ降りる', () => {
    expect(suspendsShortcuts(FOCUS_OWNER.Modal)).toBe(true);
    expect(suspendsShortcuts(FOCUS_OWNER.Popover)).toBe(true);
    expect(suspendsShortcuts(FOCUS_OWNER.ToolDrawing)).toBe(true);
    // 文字入力は `focus-guard` が担当する（ここで二重に止めると、入力途中の文字がない欄で Ctrl+Z を
    // 通す緩和が効かなくなる）。
    expect(suspendsShortcuts(FOCUS_OWNER.Text)).toBe(false);
    expect(suspendsShortcuts(FOCUS_OWNER.Map)).toBe(false);
    expect(suspendsShortcuts(FOCUS_OWNER.None)).toBe(false);
  });

  it('**右クリックはダイアログのときだけ止まる**（道具を持っていても開ける）', () => {
    // 設計書 §I.3 の原則①。キーボード入力と同じ真偽値を使い回すと、ツール選択中は右
    // クリックが効かなくなる。
    for (const owner of ALL_OWNERS) {
      expect(suspendsContextMenu(owner), owner).toBe(owner === FOCUS_OWNER.Modal);
    }
  });

  it('断り文を出すのはダイアログ・板・道具の下書きのとき', () => {
    // ポップオーバーも断り文の対象にする。対象にしないと、開いたまま Delete / Ctrl+S を押しても
    // 止まるだけで理由が出ず、「押しても何も起きない」ように見える。B141: 道具の下書きも
    // 対象にする。対象にしないと、分けるの線を引いている最中の U が理由を出さずに止まる。
    for (const owner of ALL_OWNERS) {
      expect(explainsRefusal(owner), owner).toBe(
        owner === FOCUS_OWNER.Modal ||
          owner === FOCUS_OWNER.Popover ||
          owner === FOCUS_OWNER.ToolDrawing,
      );
    }
  });

  it('B141: 道具の下書き中は、道具が受けない打鍵（U・Delete）にだけ断りを出す', () => {
    const tool = FOCUS_OWNER.ToolDrawing;
    const knife = [DRAFTING_TOOL.Knife];
    expect(shortcutRefusalOf(tool, COMMAND_ID.ToolsSurvey, key('u'), knife)).toBe(SHORTCUT_REFUSAL.Tool);
    expect(shortcutRefusalOf(tool, COMMAND_ID.EditDelete, key('Delete'), knife)).toBe(SHORTCUT_REFUSAL.Tool);
    // 道具が自分で受け付けて実際に効いているキー入力に「使えません」と表示すると誤りになる。
    expect(shortcutRefusalOf(tool, COMMAND_ID.EditDeselect, key('Escape'), knife)).toBeNull();
    expect(shortcutRefusalOf(tool, COMMAND_ID.EditUndo, key('z', true), knife)).toBeNull();
  });

  it('B141 の手直し: 道具が受けるかは打鍵の組み合わせで決める（分けるは Ctrl+Z だけを受ける）', () => {
    const tool = FOCUS_OWNER.ToolDrawing;
    const knife = [DRAFTING_TOOL.Knife];
    // やり直し（Ctrl+Y・Ctrl+Shift+Z）はどの道具も受けない（`isToolUndoKey`）。断らないと
    // Ctrl+Y が黙って何も起きないように見える。断る。
    expect(shortcutRefusalOf(tool, COMMAND_ID.EditRedo, key('Z', true, true), knife)).toBe(SHORTCUT_REFUSAL.Tool);
    expect(shortcutRefusalOf(tool, COMMAND_ID.EditRedo, key('y', true), knife)).toBe(SHORTCUT_REFUSAL.Tool);
    // 測るは点を戻さないので、測っている最中の Ctrl+Z も断る。
    expect(
      shortcutRefusalOf(tool, COMMAND_ID.EditUndo, key('z', true), [DRAFTING_TOOL.Survey]),
    ).toBe(SHORTCUT_REFUSAL.Tool);
  });

  it('断りの種類は持ち主で決まり、Escape はどの持ち主でも黙る', () => {
    expect(shortcutRefusalOf(FOCUS_OWNER.Modal, COMMAND_ID.EditUndo)).toBe(SHORTCUT_REFUSAL.Modal);
    expect(shortcutRefusalOf(FOCUS_OWNER.Popover, COMMAND_ID.EditUndo)).toBe(SHORTCUT_REFUSAL.Popover);
    for (const owner of ALL_OWNERS) {
      expect(shortcutRefusalOf(owner, COMMAND_ID.EditDeselect), owner).toBeNull();
    }
    for (const owner of [FOCUS_OWNER.Map, FOCUS_OWNER.Text, FOCUS_OWNER.None]) {
      expect(shortcutRefusalOf(owner, COMMAND_ID.ToolsSurvey), owner).toBeNull();
    }
  });

  it('**下書きを持っているあいだは右クリックが選択を昇格させない**（増分 5 の手直し A1）', () => {
    // メニューは開く（`suspendsContextMenu` は modal のときだけ真）が、昇格はしない。昇格すると、
    // それを監視している追加の道具が下書きを破棄し、視点まで移動してしまう。
    expect(promotesOnContextMenu({ toolDrawing: true })).toBe(false);
    expect(promotesOnContextMenu({ toolDrawing: false })).toBe(true);
  });

  it('素性を打っている最中でも「下書きを持っている」は隠れない（畳む前の値で判定する）', () => {
    // 集約後の持ち主は `text`（文字入力が最優先）になるので、持ち主の値で判定すると昇格が
    // 通ってしまう。元の入力値を見れば状況に左右されない。
    const enteringProperties = { ...NOTHING, textFocused: true, toolDrawing: true };
    expect(deriveFocusOwner(enteringProperties)).toBe(FOCUS_OWNER.Text);
    expect(promotesOnContextMenu(enteringProperties)).toBe(false);
  });

  it('地図が載る前は `none`（載ったら `map`）', () => {
    // 6 値のうち `none` は「まだ誰も持っていない」。渡さなければ既定は `map` のまま。
    expect(deriveFocusOwner({ ...NOTHING, mapReady: false })).toBe(FOCUS_OWNER.None);
    expect(deriveFocusOwner({ ...NOTHING, mapReady: true })).toBe(FOCUS_OWNER.Map);
    expect(deriveFocusOwner(NOTHING)).toBe(FOCUS_OWNER.Map);
    // 前に居るものがあれば、地図が載っていなくてもそちらが持つ。
    expect(deriveFocusOwner({ ...NOTHING, mapReady: false, modalOpen: true })).toBe(
      FOCUS_OWNER.Modal,
    );
  });

  it('確定した直後は地図が持つ ＝ Ctrl+Z が必ず効く（設計書 §D.4）', () => {
    // 確定すると下書きは空になり、パネルも閉じる。**「道具を構えたまま」でも持ち主は地図に戻る**
    // のがこの設計の要点であり、「道具を構えている」だけで判定すると戻らない。
    const afterCommit = { ...NOTHING, toolDrawing: false };
    expect(deriveFocusOwner(afterCommit)).toBe(FOCUS_OWNER.Map);
    expect(suspendsShortcuts(deriveFocusOwner(afterCommit))).toBe(false);
  });
});
