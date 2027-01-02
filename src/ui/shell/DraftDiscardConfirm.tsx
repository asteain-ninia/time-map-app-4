// 作図中の内容を捨てるかを聞く確認ダイアログ。下書きを持つツールが共通で使う。
//
// 背面を覆うモーダルにする。地図の上に重ねるだけだと、ツールの入力層がボタンの上に来て押せない。

import { useEffect, useRef } from 'react';

import { keepFocusOnBackdropPress, useModalKeydown } from '../a11y/index';
import { isImeComposingKey } from '../ime-composition';
import { DRAFT_DISCARD_STRINGS } from './strings';

/** 何が起きて聞いているか。文言と Escape の答え方が変わる。 */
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

/** 確認ダイアログが開いている間に、ツールへ通さないキーか。通すのは Escape だけ。 */
export function confirmBlocksToolKey(open: boolean, key: string): boolean {
  return open && key !== 'Escape';
}

/**
 * ほかのダイアログ・パネル・メニューが開いているか。
 *
 * ツールは window でキーを受けるので、止めないと、開いていても Ctrl+Z や Enter が届く。
 * 開いているものを 1 つずつツールへ渡すと増やすたびに漏れるので、画面にある要素を調べる。
 *
 * 自分の確認（`draft-discard-dialog`）は除く。`role="dialog"` で探し、モーダルな
 * `alertdialog`のために `aria-modal="true"` も、`role="group"` の時刻の吹き出しのためにクラスも
 * 見る。閉じたものは `hidden` で DOM に残るので、祖先の `hidden` も見る。
 */
function foreignBoardOpen(): boolean {
  if (typeof document === 'undefined') return false;
  const boards = document.querySelectorAll(
    '[aria-modal="true"]:not(.draft-discard-dialog), [role="dialog"], [role="menu"], .rail__bundle',
  );
  return [...boards].some((el) => el.closest('[hidden]') === null);
}

/**
 * ツールの window の keydown が、このキーを受けないとき真。
 * - 自分の確認が開いている（Escape だけ通す）。
 * - ほかのダイアログやメニューが開いている（Escape も通さない）。
 * - 日本語変換の最中。変換を取り消す Escape で確認が出ないようにする。
 */
export function toolKeyIgnored(open: boolean, e: globalThis.KeyboardEvent): boolean {
  return (
    confirmBlocksToolKey(open, e.key) ||
    foreignBoardOpen() ||
    isImeComposingKey(e, false)
  );
}

/**
 * 名前を入力しているときの Escape で、捨てる前に聞くか。
 *
 * 未確定の入力があるとき（`draftDirty`。フォーカスが欄の外でも見る）か、フォーカスのある欄が
 * 「未確定の入力は無い」と示していないときに聞く。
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
  /** この確認自身が Escape を受ける場合。通常の道具の確認は道具が受ける。 */
  readonly handlesEscape?: boolean;
  readonly onKeep: () => void;
  readonly onDiscard: () => void;
}

export function DraftDiscardConfirm(props: DraftDiscardConfirmProps): JSX.Element {
  const { idPrefix, reason, vertexCount, held, onKeep, onDiscard } = props;
  const titleId = `${idPrefix}-confirm-title`;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // 閉じてもフォーカスを元の要素へ戻さない。戻すと、年の欄や元のボタンが Enter や Ctrl+Z を受け
  // 取ってしまう。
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
          // Escape はツールが受ける。確認を出した理由で答えが変わるため（{@link DISCARD_REASON}）。
          if (props.handlesEscape === true || e.key !== 'Escape') onKeyDown(e);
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

/** `useDraftSwitchGuard` の結果のうち、確認ダイアログに要るもの。 */
export interface DraftGuardBoard {
  readonly pending: DiscardReason | null;
  readonly vertexCount: number;
  readonly keep: () => void;
  readonly discard: () => void;
}

/** ツールの確認ダイアログ。確認している間だけ出す。 */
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
