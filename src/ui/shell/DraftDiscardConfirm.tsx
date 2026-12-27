// UI 層（U20 / shell）: 「描きかけを捨てますか」の確認の板（設計書 §D.4.1 の 3）。下書きを持つ道具が全部これを使う。
//
// - 最前面の固定層と、背面を覆う板を持つモーダルにする。地図の上にただ重ねると、道具の入力を受ける層が板のボタンの上に
//   来て、マウスで押せなくなり、地図のクリックも道具に届く（教訓 5.14）。
// - 確定できる点数の下書きは、分割・輪郭・穴あけにもある（設計書 §D.4.1）。文言と答え方がずれないよう、1 か所に置く。
//
// `data-testid` は道具ごとに違う名前にする。どの下書きの確認が出ているかを、検査が見分けられるようにする。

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
 * 板が開いている間に、道具へ通さない打鍵か。通すのは Escape だけである（設計書 §D.4 の `focusOwner = modal` の行）。
 *
 * 打鍵ごとに調べず、道具の keydown の入口でこれを通す。打鍵ごとに書くと漏れが出て、板の中の Ctrl+Z で頂点が減ったり、
 * Enter で形が確定したりする。
 */
export function confirmBlocksToolKey(open: boolean, key: string): boolean {
  return open && key !== 'Escape';
}

/**
 * 自分の「捨てますか」のほかに、キーボードを受け取る板やメニューが開いているか（B403）。
 *
 * 道具は window で打鍵を受けるので、何もしないと、メニューやダイアログが開いていても `Ctrl+Z`・`Enter` が届く。板ごとに
 * 「開いている」を道具へ渡すと、板を足すたびに漏れるので、画面にある板を調べる。
 *
 * 自分の板（`draft-discard-dialog`）は除く。その Escape は道具が受ける（{@link confirmBlocksToolKey}）。モーダルでない板
 * （「深さ ▾」「表示 ▾」「吸着 ▾」など）のときも止める（所有者裁定 2026-12-22）。板は `role="dialog"` で見つける
 * （モーダルな `alertdialog` のために `aria-modal="true"` も見る）。時刻レールの束の吹き出しだけ `role="group"` なので、
 * クラスで拾う。閉じた板は `hidden` で DOM に残り、「≫」の板の中に入る板もあるので、祖先の `hidden` も見る。
 */
function foreignBoardOpen(): boolean {
  if (typeof document === 'undefined') return false;
  const boards = document.querySelectorAll(
    '[aria-modal="true"]:not(.draft-discard-dialog), [role="dialog"], [role="menu"], .rail__bundle',
  );
  return [...boards].some((el) => el.closest('[hidden]') === null);
}

/**
 * 道具の window の keydown が、この打鍵を受けないとき真（教訓 5.75）。次のどれかである。
 * - 自分の板が開いている（{@link confirmBlocksToolKey}。Escape だけ通す）。
 * - ほかの板・メニューが開いている（B403。Escape も通さない。Escape は、開いているものだけを閉じる）。
 * - 日本語変換の最中（`src/ui/ime-composition.ts`）。変換を取り消す Esc を「やめる」と読むと、名前を打ちかけただけで
 *   「捨てますか」の板が出る。
 */
export function toolKeyIgnored(open: boolean, e: globalThis.KeyboardEvent): boolean {
  return (
    confirmBlocksToolKey(open, e.key) ||
    foreignBoardOpen() ||
    isImeComposingKey(e, false)
  );
}

/**
 * 名前を入力しているときの Escape で、捨てる前に聞くか（B401）。追加・分割・穴あけの道具が使う（開発ガイド §5.44）。
 *
 * 道具の入力に打ちかけがあるとき（`draftDirty`。焦点が欄の外へ移っていても見落とさない）か、焦点のある欄が「打ちかけ
 * 無し」を名乗っていないときに聞く。焦点が欄の外（`inEditable` が偽）なら、欄の名乗りは見ない。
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
 * ダイアログ本体。**背面を覆うオーバーレイを必ず置く** ―― 置かないと、ダイアログが表示されている
 * 間の地図クリックが下の入力ブリッジに届く（上の注記 1）。
 */
export function DraftDiscardConfirm(props: DraftDiscardConfirmProps): JSX.Element {
  const { idPrefix, reason, vertexCount, held, onKeep, onDiscard } = props;
  const titleId = `${idPrefix}-confirm-title`;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // 閉じても、フォーカスを元の要素へ戻さない。戻すと、年の欄から表示した確認の後は Enter・Ctrl+Z・ショートカットが
  // 年の欄で処理され、穴・飛び地では Enter が元のボタンや一覧の行をもう一度押してしまう（B773）。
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
 * ツールの確認ダイアログ。確認している間だけ表示する。モーダルなので、表示中は地図の入力を受け付けない（教訓 5.14）。
 * `idPrefix` は、テストと E2E でダイアログを識別する名前になる。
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
