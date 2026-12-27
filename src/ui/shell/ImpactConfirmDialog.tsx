// UI layer (U20 / shell): **消す前に何が起きるかを見せる、方針中立の器**
//（設計書 §A.3 / §N-3 / 増分 7 の中身 6・7）。
//
// **これが直すもの**: 消す操作の確認は「よろしいですか？」しか言わなかった。所有者の
// 裁定は「削除＝その地物の錨をすべて削除し、子は最上位へ昇格。**消す前に影響を見せる**」
// なので、何が一緒に消えて、誰がどこへ移るのかを **文で**出してから確定する。
//
// **方針中立**（設計書 §A.3 の「UI 契約」）: この器は数え上げた結果を並べるだけで、
// 「掃除して消す」「参照があれば断る」のどちらの方針かを知らない。断る方針に転んだら
// {@link ImpactConfirmDialogProps.blockedReason} を渡せば、実行ボタンが灰色になって
// 理由が脇に出る ―― **画面を作り直さずに済む。**
//
// **同じ器を 4 か所で使う**（N-05 の 3 件がまとめて片付く。増分 7 の中身 7）:
//   地物をすべての年から削除／錨を消す／輪郭（穴・飛び地）を消す／複数の頂点を消す。
// とくに「最後の外周を消すと面ごと消える」は、この器の一覧に **事前の文**として出す。

import { useCallback, useEffect, useRef, useState } from 'react';

import { keepFocusOnBackdropPress, useKeepFocusInModal, useModalKeydown, useModalRegistration } from '../a11y/index';

/** 影響の一覧の 1 群（見出しと、その中の行）。行が 0 本なら群ごと出さない。 */
export interface ImpactGroup {
  readonly testId: string;
  readonly heading: string;
  readonly lines: readonly string[];
}

/** 板の中で 1 つ選ばせる選択肢（ラジオ群）。選んだ値は確定のときに渡る。 */
export interface ImpactChoice {
  readonly heading: string;
  readonly options: readonly {
    readonly value: string;
    readonly label: string;
    /**
     * この選択肢を選んだときの影響の一覧。指定されていればダイアログの `groups` の代わりに表示する
     * （選択によって影響が変わる場合。終わりを外す確認の所属の選択など）。
     */
    readonly groups?: readonly ImpactGroup[];
    /**
     * この選択肢を選んだときだけ実行できない理由。ダイアログの `blockedReason` より優先する（`null`
     * は「この選択肢では実行できる」）。
     */
    readonly blockedReason?: string | null;
  }[];
  /** 最初に選ばれている値。無ければ先頭の選択肢。 */
  readonly defaultValue?: string;
}

export interface ImpactConfirmDialogProps {
  /** `data-testid` の前置き（呼び出し側ごとに違う）。 */
  readonly testIdPrefix: string;
  /** 板の見出し（「『デーレ共和国』を全部の年から消します」）。 */
  readonly title: string;
  /** 見出しの下に出す説明の文（影響の一覧を持たない確認が使う）。 */
  readonly message?: string;
  /** 影響の一覧。 */
  readonly groups: readonly ImpactGroup[];
  /**
   * 実行できない理由（あれば実行ボタンを無効にして脇に出す）。`null` なら実行できる。
   * **方針が「参照があれば断る」へ転んだときの受け口**でもある（設計書 §A.3 の 3）。
   */
  readonly blockedReason?: string | null;
  /** 実行ボタンの文言（何が起きるかを言い切る）。 */
  readonly confirmLabel: string;
  /** 取りやめの文言。 */
  readonly cancelLabel: string;
  /**
   * 取りやめを選べない理由（あれば取りやめボタンを無効にして隣に表示し、Esc キーでも取りやめ
   * 扱いにしない）。取りやめが「元の状態へ戻る」で、その戻り先が無くなっているときに使う。実行は
   * 選べる。
   */
  readonly cancelBlockedReason?: string | null;
  /** 脇に出す注記（「※ Ctrl+Z で戻せます」）。 */
  readonly note?: string | null;
  /** 任意の選択肢（ラジオ群）。無ければ確定／取消の 2 択だけ。 */
  readonly choices?: ImpactChoice;
  /** 確定。選択肢があれば選んだ値を渡す（要らない呼び手は引数を無視できる）。 */
  readonly onConfirm: (choice?: string) => void;
  readonly onCancel: () => void;
  /**
   * ダイアログの表示状態を通知するコールバック（司令塔の決定 (13)）。ホストはこれを
   * `toolModalChange('<名前>')` へ接続する。渡さないと **背後で Ctrl+Z / Delete が走る**。
   */
  readonly onModalChange?: (open: boolean) => void;
}

export function ImpactConfirmDialog(props: ImpactConfirmDialogProps): JSX.Element {
  const {
    testIdPrefix,
    title,
    message,
    groups,
    blockedReason = null,
    confirmLabel,
    cancelLabel,
    cancelBlockedReason = null,
    note = null,
    choices,
    onConfirm,
    onCancel,
    onModalChange,
  } = props;
  const [choice, setChoice] = useState<string | undefined>(
    choices?.defaultValue ?? choices?.options[0]?.value,
  );
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // 出ている間は自分で名乗る（決定 (13)。名乗り忘れを構造的に無くす）。
  useModalRegistration(onModalChange, true);

  const cancel = useCallback(() => {
    if (cancelBlockedReason === null) onCancel();
  }, [onCancel, cancelBlockedReason]);
  // Esc で閉じ、Tab は板の中を回る（背面へ抜けない）。ほかの板と同じ共有の罠。
  const onKeyDown = useModalKeydown(dialogRef, cancel);
  // 表示中に理由が付くと、フォーカスのあるボタンが押せなくなることがある。
  useKeepFocusInModal(dialogRef);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  // 選んでいる選択肢が自分の一覧・実行できない理由を持てば、そちらを出す。
  const selectedOption = choices?.options.find((option) => option.value === choice);
  const shownGroups = selectedOption?.groups ?? groups;
  const shownBlockedReason =
    selectedOption !== undefined && 'blockedReason' in selectedOption
      ? (selectedOption.blockedReason ?? null)
      : blockedReason;
  const shown = shownGroups.filter((g) => g.lines.length > 0);

  return (
    <div className="impact-confirm-root" data-testid={`${testIdPrefix}-root`}>
      {/* 背面を覆って入力を止める（教訓 5.14）。 */}
      <div
        className="impact-confirm-backdrop"
        data-testid={`${testIdPrefix}-backdrop`}
        aria-hidden="true"
        onPointerDownCapture={(e) => {
          e.stopPropagation();
          keepFocusOnBackdropPress(e);
        }}
        onClickCapture={(e) => e.stopPropagation()}
      />
      <div
        className="impact-confirm-dialog"
        data-testid={testIdPrefix}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <h3 className="impact-confirm-dialog__title" data-testid={`${testIdPrefix}-title`}>
          {title}
        </h3>
        {message !== undefined && (
          <p className="impact-confirm-dialog__message" data-testid={`${testIdPrefix}-message`}>
            {message}
          </p>
        )}

        {shown.map((group) => (
          <section
            key={group.testId}
            className="impact-confirm-dialog__group"
            data-testid={`${testIdPrefix}-${group.testId}`}
          >
            <h4 className="impact-confirm-dialog__heading">{group.heading}</h4>
            <ul className="impact-confirm-dialog__lines">
              {group.lines.map((line, i) => (
                <li key={`${String(i)}-${line}`}>{line}</li>
              ))}
            </ul>
          </section>
        ))}

        {choices !== undefined && choices.options.length > 0 && (
          <section
            className="impact-confirm-dialog__group"
            data-testid={`${testIdPrefix}-choices`}
          >
            <h4 className="impact-confirm-dialog__heading">{choices.heading}</h4>
            {choices.options.map((option) => (
              <label key={option.value} className="impact-confirm-dialog__choice">
                <input
                  type="radio"
                  name={`${testIdPrefix}-choice`}
                  value={option.value}
                  data-testid={`${testIdPrefix}-choice-${option.value}`}
                  checked={choice === option.value}
                  onChange={() => setChoice(option.value)}
                />
                {option.label}
              </label>
            ))}
          </section>
        )}

        {shownBlockedReason !== null && (
          <p
            className="impact-confirm-dialog__blocked"
            role="alert"
            data-testid={`${testIdPrefix}-blocked`}
          >
            {shownBlockedReason}
          </p>
        )}

        {cancelBlockedReason !== null && (
          <p
            className="impact-confirm-dialog__blocked"
            data-testid={`${testIdPrefix}-cancel-blocked`}
          >
            {cancelBlockedReason}
          </p>
        )}

        <div className="impact-confirm-dialog__footer">
          <button
            type="button"
            className="impact-confirm-dialog__cancel"
            data-testid={`${testIdPrefix}-cancel`}
            disabled={cancelBlockedReason !== null}
            title={cancelBlockedReason ?? undefined}
            onClick={cancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className="impact-confirm-dialog__confirm"
            data-testid={`${testIdPrefix}-confirm`}
            disabled={shownBlockedReason !== null}
            onClick={() => onConfirm(choice)}
          >
            {confirmLabel}
          </button>
        </div>
        {note !== null && (
          <p className="impact-confirm-dialog__note" data-testid={`${testIdPrefix}-note`}>
            {note}
          </p>
        )}
      </div>
    </div>
  );
}
