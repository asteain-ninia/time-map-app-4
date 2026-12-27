// UI layer (U20 / shell): 「描きかけを捨てますか」の確認板（設計書 §D.4.1 の 3 /
// §B.5 の台帳 #8）。**5 道具と追加の道具が共有する 1 本の器**である。
//
// --- なぜ 1 本にしたか（増分 5 の手直し 2 回目）------------------------------
//
// 1. **旧版は地図セルの覆いの中に、層を持たない普通の子として出ていた。** 同じ覆いには
//    5 道具の入力ブリッジ（`z-index: 1`）が居るので、**板のボタンの上に入力ブリッジが
//    乗った** ―― 実測で、面 3 点の下書き中にナイフへ持ち替えると、板の［続ける］の
//    座標で `elementFromPoint` が `knife-input-layer` を返し、マウスでは押せなかった。
//    板が出ているあいだの地図クリックも切替先の道具に届き、対象を掴んでしまっていた。
//    **本物のモーダル**（最前面の固定層＋背面を覆う板）にすれば、この型の事故は
//    構造的に起こり得ない（教訓 5.14: 重なる UI は入力を受ける層も同時に設計する）。
// 2. **確定できる点数の下書きは 分ける・輪郭・穴あけ にもある**（設計書 §D.4.1 の表の
//    1 行目）。3 通りに書き分けると必ず割れる（N-27 の「確定ボタンが 6 通りに割れた」と
//    同じ形）。器・文言・答え方を 1 か所に置く。
//
// 板の作り（`*-modal-root` / `*-backdrop` / `*-dialog`）は継承先選択（`knife.css`）と
// 所属変更（`reparent.css`）と **同じ作法**である。`data-testid` だけは道具ごとに
// 別名を持つ（T-1: 役割で維持する ―― 「追加の下書きの確認」と「分断線の下書きの確認」は
// 別の役割で、検査はどちらが出ているかを見分けられる必要がある）。

import { useEffect, useRef } from 'react';

import { keepFocusOnBackdropPress, useModalKeydown } from '../a11y/index';
import { isImeComposingKey } from '../ime-composition';
import { DRAFT_DISCARD_STRINGS } from './strings';

/** 何が起きて聞いているか（文言と、Escape の答え方が変わる＝設計書 §D.4.1 の 4）。 */
export const DISCARD_REASON = {
  /** 利用者自身が Escape で「やめる」と言った。 */
  Escape: 'escape',
  /** 年が動いた。 */
  Time: 'time',
  /** 別の地物を選んだ（一覧の行・右クリックの［プロパティを編集］）。 */
  Select: 'select',
  /** 別の道具へ持ち替えようとした。 */
  Tool: 'tool',
  /** 道具の持ち替えとは限らない操作を行おうとした。 */
  Action: 'action',
  /** 鍵を「読むだけ」にしようとした。 */
  Lock: 'lock',
} as const;

export type DiscardReason = (typeof DISCARD_REASON)[keyof typeof DISCARD_REASON];

/**
 * **板が開いているあいだ、道具の打鍵は Escape だけが通る**（手直し 3 回目。設計書 §D.4 の
 * `focusOwner = modal` の行）。
 *
 * **なぜ 1 本の述語なのか**: 旧版は各道具の keydown が **Escape のときだけ**板を見ていて、
 * `Enter` と `Ctrl+Z` は素通りしていた。実測で 4 道具 × 3 理由の 12 通りすべて、板の中の
 * `Ctrl+Z` が道具側で効いて頂点が 1 つ減り（面 3→2・分断線 2→1・輪郭 3→2・穴あけ 3→2）、
 * 面の道具は板の中の `Enter` で形が確定して素性入力へ進んだ。しかも状態行は
 * 「『元に戻す』はいま使えません。確認に答えてから、もう一度押してください。」と言う
 * ―― **画面が嘘をつき、［続ける］を選んでも減った点は戻らない。**
 *
 * 打鍵ごとに `if` を足すと、次に打鍵を増やしたときにまた 1 つ漏れる。**道具の keydown の
 * 入口 1 か所**でこの述語を通し、Escape 以外は全部落とす（Escape の扱いは階段のまま）。
 */
export function confirmBlocksToolKey(open: boolean, key: string): boolean {
  return open && key !== 'Escape';
}

/**
 * 自分の「捨てますか」以外の、鍵盤を持つ板・メニューが開いているか（B403）。
 *
 * 道具は window に自分の打鍵の受け口を張るので、メニューや確認・設定のダイアログが
 * 開いている間も `Ctrl+Z`・`Enter` が背後の道具へ届いていた（大域の打鍵は
 * `focusOwner = modal` で止まるが、道具の側はそれを見ていなかった）。開いている
 * 板・メニューは画面の上に実在するので、入口でその実在を見る ―― 板ごとに
 * 「開いている」を道具へ配線し直すと、板を足すたびに配線漏れが戻る。
 *
 * 自分の板（`draft-discard-dialog`）は除く。その Escape は道具が受けて
 * 「続ける／捨てる」の階段を下りる決まり（{@link confirmBlocksToolKey}）だからである。
 * モーダルでない板（「深さ ▾」「表示 ▾」「吸着 ▾」など）も止める（所有者裁定
 * 2026-12-22）。大域の打鍵は `focusOwner = popover` で既に止まっており、道具の
 * 受け口だけが素通りしていた食い違いを揃える。板は `role="dialog"` の実在で見る
 * （モーダルな `alertdialog` のために `aria-modal="true"` の句も残す）。時刻レールの
 * 束の吹き出しだけ `role="group"` なので、クラスで拾う。閉じた板は `hidden` で
 * DOM に残り、「≫」の溢れ板の中に入る板もあるので、祖先の `hidden` も見る。
 */
function foreignBoardOpen(): boolean {
  if (typeof document === 'undefined') return false;
  const boards = document.querySelectorAll(
    '[aria-modal="true"]:not(.draft-discard-dialog), [role="dialog"], [role="menu"], .rail__bundle',
  );
  return [...boards].some((el) => el.closest('[hidden]') === null);
}

/**
 * 道具の window の keydown が **この打鍵を受けない**とき真（入口 1 か所。教訓 5.75）。
 * 自分の板が開いている（{@link confirmBlocksToolKey}。Escape だけ通す）か、
 * **ほかの板・メニューが開いている**（B403。Escape も含めて全部落とす ――
 * Escape は開いているものだけを閉じる）か、**日本語変換の最中の打鍵**
 * （変換を取り消す Esc・確定する Enter。`src/ui/ime-composition.ts` の判定）。
 * 変換中の Esc を「やめる」と読むと、名前を打ちかけただけで「捨てますか」の板が出る
 * （バグ狩り 2026-11-08 の 1-2）。
 */
export function toolKeyIgnored(open: boolean, e: globalThis.KeyboardEvent): boolean {
  return (
    confirmBlocksToolKey(open, e.key) ||
    foreignBoardOpen() ||
    isImeComposingKey(e, false)
  );
}

/**
 * 名前を入力している局面の Escape で、捨てる前に聞くか（B401）。追加・分ける・穴あけの
 * 3 道具が同じ式を並べていたので 1 本に寄せる（開発ガイド §5.44 の形）。
 *
 * 聞くのは、道具自身の入力に打ちかけがあるとき（名前・種別を打った、継承先を選び直した
 * など。呼び手がまとめて `draftDirty` で渡す。焦点が欄の外へ移っても残っている打ちかけを
 * 見失わないのはこちら）と、焦点のある欄が「打ちかけ無し」を名乗っていないとき
 * （その欄の打ちかけを黙って捨てないための安全側）。欄の外（`inEditable` が偽）では
 * 欄の名乗りを見ない。
 */
export function escapeAsksBeforeDiscard(
  draftDirty: boolean,
  inEditable: boolean,
  focusedPristine: boolean,
): boolean {
  return draftDirty || (inEditable && !focusedPristine);
}

export interface DraftDiscardConfirmProps {
  /** `data-testid` の頭（`<prefix>-confirm` / `-yes` / `-no`）。 */
  readonly idPrefix: string;
  /** 何が起きて聞いているか。 */
  readonly reason: DiscardReason;
  /** 打ちかけの頂点の数（文言に出す）。 */
  readonly vertexCount: number;
  /** 形を確定した後に失うものの文（`DRAFT_DISCARD_STRINGS.held`）。点を打っている間は渡さない。 */
  readonly held?: string | undefined;
  readonly onKeep: () => void;
  readonly onDiscard: () => void;
}

/**
 * 板そのもの。**背面を覆う板を必ず置く** ―― 置かないと、板が出ているあいだの地図
 * クリックが下の入力ブリッジに届く（上の注記 1）。
 */
export function DraftDiscardConfirm(props: DraftDiscardConfirmProps): JSX.Element {
  const { idPrefix, reason, vertexCount, held, onKeep, onDiscard } = props;
  const titleId = `${idPrefix}-confirm-title`;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // 閉じても、フォーカスを元の部品へ戻さない。戻すと、年の欄から表示した確認の後は Enter・Ctrl+Z・ショートカットが
  // 年の欄に取られ、穴・飛び地では Enter が元のボタンや一覧の行をもう一度押す（B773）。
  const onKeyDown = useModalKeydown(dialogRef, onKeep, false, false);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);
  return (
    <div className="draft-discard-modal-root" data-testid={`${idPrefix}-confirm-root`}>
      <div
        className="draft-discard-backdrop"
        data-testid={`${idPrefix}-confirm-backdrop`}
        onPointerDown={keepFocusOnBackdropPress}
      />
      <div
        className="draft-discard-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={`${idPrefix}-confirm`}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={(e) => {
          // Esc はツールが受ける。確認を表示した理由で答えが変わるため（{@link DISCARD_REASON}）。
          if (e.key !== 'Escape') onKeyDown(e);
        }}
      >
        <h3 className="draft-discard-dialog__title" id={titleId}>
          {DRAFT_DISCARD_STRINGS.title}
        </h3>
        <p className="draft-discard-dialog__body">
          {DRAFT_DISCARD_STRINGS.message(vertexCount, reason, held)}
        </p>
        <div className="draft-discard-dialog__footer">
          <button type="button" data-testid={`${idPrefix}-no`} onClick={onKeep}>
            {DRAFT_DISCARD_STRINGS.no}
          </button>
          <button type="button" data-testid={`${idPrefix}-yes`} onClick={onDiscard}>
            {DRAFT_DISCARD_STRINGS.yes}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 見張り（`useDraftSwitchGuard`）の結果のうち、板を出すのに要る分。 */
export interface DraftGuardBoard {
  readonly pending: DiscardReason | null;
  readonly vertexCount: number;
  readonly keep: () => void;
  readonly discard: () => void;
}

/**
 * 見張りを使う道具の確認の板。聞いているあいだだけ出す。
 * **器は本物のモーダル**なので、この板が出ているあいだ地図の入力ブリッジは
 * 背面の覆いに遮られる（K-2 / 教訓 5.14）。id の頭は道具ごとに変えない
 * （テストと E2E がその名前で板を指している）。
 */
export function DraftGuardConfirm(props: {
  readonly idPrefix: string;
  readonly guard: DraftGuardBoard;
  readonly held?: string | undefined;
}): JSX.Element | null {
  const { guard } = props;
  if (guard.pending === null) return null;
  return (
    <DraftDiscardConfirm
      idPrefix={props.idPrefix}
      reason={guard.pending}
      vertexCount={guard.vertexCount}
      held={props.held}
      onKeep={guard.keep}
      onDiscard={guard.discard}
    />
  );
}
