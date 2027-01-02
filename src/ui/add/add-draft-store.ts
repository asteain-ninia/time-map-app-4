// 形を確定した後の入力待ちを、ツールから右サイドバーへ渡す。
//
// ツールは地図の側に、入力欄は右サイドバーにある。親の状態に持たせると、点を打つたびに画面全体が
// 描き直されるので、入力欄だけがここを購読する。入力中の名前や種別は、フォームが持つ。

import type { AddToolKind, ParentCandidate } from '../../domain/add/index';
import { timePointKey } from '../../domain/anchor-id';
import type { NewFeatureProperties } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

/**
 * 入力した名前・種別。保存が重なりで中断され、点を打つ段階へ戻るときにツールが保持し、もう
 * 一度確定したら再設定する。
 */
export interface TypedFields {
  readonly name: string;
  readonly kindLabel: string;
}

/** 保存に渡された値から、持ち越す名前・種別を取る。 */
export function typedFieldsOf(properties: NewFeatureProperties): TypedFields {
  return { name: properties.attributes.name, kindLabel: properties.kindLabel ?? '' };
}

/** 持ち越した名前・種別を、欄の最初の中身にする（持ち越していなければ何も入れない）。 */
export function initialFieldsOf(
  carried: TypedFields | null,
): Pick<AddDraftPrompt, 'initialName' | 'initialKindLabel'> {
  return carried === null ? {} : { initialName: carried.name, initialKindLabel: carried.kindLabel };
}

/** 形を確定し、名前などの入力を待っている状態。 */
export interface AddDraftPrompt {
  /** 確定した地物の種類。面のときだけ上位領域を聞く。 */
  readonly tool: AddToolKind;
  /** 上位領域の候補（面のときだけ）。離れた面も選べるように、絞らない。 */
  readonly parentCandidates: readonly ParentCandidate[];
  /** 上位領域の既定。描いた形を丸ごと含む面のうち、いちばん内側のもの。無ければ null。 */
  readonly defaultParentId: FeatureId | null;
  /** いま見ている時点。表示用の開始年の既定になる。 */
  readonly currentTime: TimePoint;
  /**
   * 上位領域の欄を表示するか。省略すると、面のときだけ表示する。分割と穴あけでできる面は、元の
   * 地物の上位領域を引き継ぐため表示しない。
   */
  readonly showParent?: boolean;
  /**
   * 名前・種別の欄の初期値。点を打つ段階へ戻ってからもう一度確定したときに、前の入力を再設定する。
   */
  readonly initialName?: string;
  readonly initialKindLabel?: string;
  /** 親領域を選ぶ（null ＝ 親なし／最上位）。 */
  readonly onChooseParent: (featureId: FeatureId | null) => void;
  /** ［保存］を押した。 */
  readonly onSave: (properties: NewFeatureProperties) => void;
  /** 追加をやめる。 */
  readonly onCancel: () => void;
  /** 保存中に［保存］に出す文。省略か null なら、保存中ではない。 */
  readonly busyLabel?: string | null;
  readonly busy?: boolean;
  /** 欄の先頭に出す 1 文（分割の、どの番号の面に付ける名前か）。 */
  readonly note?: string | null;
  /**
   * 名前か種別に入力があるかどうかが変わったときに呼ぶ。ツールは、Escape でキャンセルする前に
   * 確認するかどうかをこれで決める。フォーカスの位置で判断すると、欄から抜けた後に確認せず
   * 破棄してしまう。
   */
  readonly onDirtyChange?: (dirty: boolean) => void;
}

export type AddDraftListener = (prompt: AddDraftPrompt | null) => void;

/** 入力待ちを 1 つだけ持つ。 */
export class AddDraftStore {
  private prompt: AddDraftPrompt | null = null;
  private readonly listeners = new Set<AddDraftListener>();

  private fieldsIdentity = {};
  /** 名前の入力欄の現在の値。値が変わるたびに記録するだけで、購読者には通知しない。 */
  private name = '';
  private inputChanged = false;
  readonly inputModified = (modified: boolean): void => { this.inputChanged = modified; };
  hasModifiedInput(): boolean { return this.prompt !== null && this.inputChanged; }
  readonly fieldsChanged = (name: string): void => {
    this.fieldsIdentity = {};
    this.name = name;
  };

  /** 名前の欄に入力されている名前（前後の空白は除く。未入力なら空文字）。破棄の確認の文に使う。 */
  typedName(): string {
    return this.name.trim();
  }

  readReplacementFields(): object | null {
    return this.prompt === null ? null : this.fieldsIdentity;
  }

  get(): AddDraftPrompt | null {
    return this.prompt;
  }

  subscribe(listener: AddDraftListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 入力待ちを差し替える（`null` で消す）。中身が同じなら知らせない。 */
  set(next: AddDraftPrompt | null): void {
    if (samePrompt(this.prompt, next)) return;
    this.prompt = next;
    for (const l of this.listeners) l(this.prompt);
  }
}

function samePrompt(a: AddDraftPrompt | null, b: AddDraftPrompt | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.tool === b.tool &&
    a.showParent === b.showParent &&
    timePointKey(a.currentTime) === timePointKey(b.currentTime) &&
    a.defaultParentId === b.defaultParentId &&
    (a.initialName ?? '') === (b.initialName ?? '') &&
    (a.initialKindLabel ?? '') === (b.initialKindLabel ?? '') &&
    a.parentCandidates === b.parentCandidates &&
    a.onChooseParent === b.onChooseParent &&
    a.onSave === b.onSave &&
    a.onCancel === b.onCancel &&
    (a.busyLabel ?? null) === (b.busyLabel ?? null) &&
    (a.busy ?? false) === (b.busy ?? false) &&
    (a.note ?? null) === (b.note ?? null) &&
    a.onDirtyChange === b.onDirtyChange
  );
}
