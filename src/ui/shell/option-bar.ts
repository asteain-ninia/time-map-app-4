// オプションバーの中身の置き場。各ツールがここへ中身を渡し、`OptionBar` だけが購読する。
//
// 変化が無いときは同じオブジェクトを返す。毎回新しくすると `useSyncExternalStore` が無限に描き直す。

import type { ReactNode } from 'react';

/** 確定欄（176px）に並ぶボタン 1 個。中身は道具が決める。 */
export interface OptionBarCommitButton {
  /** ツールの中で一意な名前（React の key と、既定の `data-testid` の末尾）。 */
  readonly id: string;
  /** `data-testid` の指定。省略すると `option-bar-commit-<id>`。新しいツールは省略する。 */
  readonly testId?: string;
  /** 画面に出る日本語のラベル（U-8: 見えるラベルを付ける。FR-115）。 */
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  /** 押した後の確定が走っている間は真。画面では `aria-busy` になる。 */
  readonly busy?: boolean;
}

/**
 * 対象欄の中身。`stage` は「手順 1/3」のような段階の表示で、無ければ null。`name` が null なら
 * 「（未選択）」と出る。
 */
export interface OptionBarTarget {
  readonly stage: string | null;
  readonly name: string | null;
}

/** 設定欄に差し込んだ部品。 */
export interface OptionBarSlot {
  readonly id: string;
  readonly node: ReactNode;
}

/** 次の一手の文に添えるボタン。 */
export interface OptionBarAction {
  readonly id: string;
  readonly label: string;
  readonly onClick: () => void;
}

/** オプションバーの表示状態のすべて。 */
export interface OptionBarState {
  /** 道具名（112px）。null なら既定の「選択」。 */
  readonly toolName: string | null;
  readonly target: OptionBarTarget;
  /** 次の一手。null なら {@link idleNextStep}、それも null なら既定の案内。 */
  readonly nextStep: string | null;
  /** {@link nextStep} が断りか。枠に入り切らない断りは、全文を地図の上に出す（`ClippedNotice.tsx`）。 */
  readonly nextStepIsRefusal: boolean;
  /** 断りも知らせも無いときの、ツールの案内。`nextStep` が空に戻ったときに出す。 */
  readonly idleNextStep: string | null;
  /** 次の一手の枠に載せるボタン（0 個でよい）。 */
  readonly nextStepActions: readonly OptionBarAction[];
  readonly commit: readonly OptionBarCommitButton[];
  readonly slots: readonly OptionBarSlot[];
}

const NO_TARGET: OptionBarTarget = { stage: null, name: null };

const EMPTY_STATE: OptionBarState = {
  toolName: null,
  target: NO_TARGET,
  nextStep: null,
  nextStepIsRefusal: false,
  idleNextStep: null,
  nextStepActions: [],
  commit: [],
  slots: [],
};

export type OptionBarListener = (state: OptionBarState) => void;

function slotsEqual(
  a: readonly OptionBarSlot[],
  b: readonly OptionBarSlot[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]?.id !== b[i]?.id || a[i]?.node !== b[i]?.node) return false;
  }
  return true;
}

function actionsEqual(
  a: readonly OptionBarAction[],
  b: readonly OptionBarAction[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]?.id !== b[i]?.id || a[i]?.label !== b[i]?.label || a[i]?.onClick !== b[i]?.onClick) {
      return false;
    }
  }
  return true;
}

function commitEqual(
  a: readonly OptionBarCommitButton[],
  b: readonly OptionBarCommitButton[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    if (
      x.id !== y.id ||
      x.testId !== y.testId ||
      x.label !== y.label ||
      x.onClick !== y.onClick ||
      (x.disabled ?? false) !== (y.disabled ?? false) ||
      (x.busy ?? false) !== (y.busy ?? false)
    ) {
      return false;
    }
  }
  return true;
}

/** オプションバーの中身の置き場。 */
export class OptionBarStore {
  private state: OptionBarState = EMPTY_STATE;
  private readonly listeners = new Set<OptionBarListener>();

  /**
   * いま帯を持っているツール（{@link claim}）。
   *
   *   1. 持てるのは 1 つだけで、持った瞬間に中身は空になる。
   *   2. 手放しは、自分が持っているときだけ効く。古い後片付けが遅れて走ることがあるため。
   *   3. 中身を渡す関数は、持ち主かどうかを調べない。黙って無視すると原因を追えないため。
   */
  private owner: unknown = null;

  /**
   * 帯が持ち直された回数。{@link claim} と {@link reset} で 1 つ増える。
   *
   * 後片付けは遅れて走ることがあり、そのとき次の持ち主の中身を消してしまう。中身を渡したときの
   * 値と比べ、同じときだけ消すために使う。
   */
  private generation = 0;

  /**
   * 持ち主が替わったことの通知先。中身の購読（{@link subscribe}）は、もともと空だと
   * 通知しないので、別に持つ。
   */
  private readonly ownerListeners = new Set<() => void>();

  /**
   * 対象欄を最後に書いたもの。
   *
   * 空に戻すのは、自分が最後に書いたときだけにする。{@link generation} だけでは足りない。
   * 渡し直した側は新しい値を覚えるので、その後片付けが次の持ち主の中身を消してしまう。
   */
  private targetWriter: unknown = null;

  /** 次の一手と確定欄を最後に書き込んだ呼び出し元の識別子（この 2 つは同じ呼び出し側が対で書く）。 */
  private chromeWriter: unknown = null;

  /**
   * 設定欄の部品の、登録ごとの印。取り外しは印が一致するときだけ効く。
   *
   * node が同じかどうかで見分けてはいけない。同じ node で登録し直した後に前の後片付けが走ると、
   * 新しい登録を消してしまう。
   */
  private readonly slotTokens = new Map<string, symbol>();

  /**
   * 設定欄の並び順。id が初めて登録されたときに番号を付け、その順に並べる。
   *
   * 中身を更新すると、React は先に古い登録を外すので、配列の中で差し替える形では末尾へ
   * 回ってしまう。番号は取り外しても残し、{@link reset} でだけ捨てる。
   */
  private readonly slotOrder = new Map<string, number>();

  /** 次に配る並び順キー。単調増加させ、{@link reset} で 0 へ戻す。 */
  private nextSlotOrder = 0;

  /**
   * ツールに属さない部品（表示の設定など）。{@link claim} や {@link reset} では消えない。
   * ツールの部品の後ろに並べる。
   */
  private readonly persistentSlots = new Map<string, ReactNode>();

  /** 常設スロットの並び順（登録した順）。`reset` でも捨てない。 */
  private readonly persistentOrder = new Map<string, number>();

  private nextPersistentOrder = 0;

  /** 常設の部品の、登録ごとの印（`slotTokens` と同じ）。 */
  private readonly persistentTokens = new Map<string, symbol>();

  get(): OptionBarState {
    return this.state;
  }

  /** いまの {@link generation}。中身を渡す直前に取り、後片付けのときの値と同じときだけ空に戻す。 */
  epoch(): number {
    return this.generation;
  }

  /**
   * {@link generation} の変化を購読する。帯が持ち直されると中身は空になるので、渡した側はこれを
   * 見て渡し直す。
   */
  subscribeOwner(listener: () => void): () => void {
    this.ownerListeners.add(listener);
    return () => {
      this.ownerListeners.delete(listener);
    };
  }

  /** 代を 1 つ進めて、押し込む側へ報せる。 */
  private bumpGeneration(): void {
    this.generation += 1;
    for (const l of this.ownerListeners) l();
  }

  /** 購読する。戻り値は解除。（現在値は `get` で取る＝スナップショットは 1 経路。） */
  subscribe(listener: OptionBarListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 道具名（112px の区画）。null で既定へ戻す。 */
  setToolName(toolName: string | null): void {
    if (this.state.toolName === toolName) return;
    this.replace({ toolName });
  }

  /** 対象欄。どちらも null にできる。 */
  setTarget(stage: string | null, name: string | null, writer: unknown = null): void {
    // 値が同じでも書き込んだ呼び出し元を更新する。前に書き込んだ側の後片付けが
    // 効かないようにするため。
    this.targetWriter = writer;
    const current = this.state.target;
    if (current.stage === stage && current.name === name) return;
    this.replace({ target: { stage, name } });
  }

  /** 自分が最後に書いた対象欄だけを空にする。 */
  clearTargetIfMine(writer: unknown): void {
    if (this.targetWriter !== writer) return;
    this.setTarget(null, null);
  }

  /**
   * 次の一手。`actions` は文に添えるボタンで、省略すると前のボタンは消える。`isRefusal` は、文が
   * 拒否の内容であるときに真。
   */
  setNextStep(
    nextStep: string | null,
    actions: readonly OptionBarAction[] = [],
    writer: unknown = null,
    isRefusal = false,
  ): void {
    this.chromeWriter = writer;
    if (
      this.state.nextStep === nextStep &&
      this.state.nextStepIsRefusal === isRefusal &&
      actionsEqual(this.state.nextStepActions, actions)
    ) {
      return;
    }
    this.replace({ nextStep, nextStepIsRefusal: isRefusal, nextStepActions: [...actions] });
  }

  /** 断りも知らせも無いときの案内。null で既定に戻す。 */
  setIdleNextStep(idleNextStep: string | null): void {
    if (this.state.idleNextStep === idleNextStep) return;
    this.replace({ idleNextStep });
  }

  /** 確定欄（176px）のボタン列。空配列で「確定の要らない道具」になる。 */
  setCommit(commit: readonly OptionBarCommitButton[], writer: unknown = null): void {
    this.chromeWriter = writer;
    if (commitEqual(this.state.commit, commit)) return;
    this.replace({ commit: [...commit] });
  }

  /** 自分が最後に書いた、次の一手と確定欄だけを空にする。 */
  clearChromeIfMine(writer: unknown): void {
    if (this.chromeWriter !== writer) return;
    this.setNextStep(null);
    this.setCommit([]);
  }

  /**
   * 設定欄へ部品を差し込む。同じ `id` なら差し替わる。戻り値は取り外しで、この呼び出しの登録が
   * 残っているときだけ効く（{@link slotTokens}）。
   *
   * - 同じ node がすでにあれば何もしない。毎回知らせると、描画中に呼んだときに無限に描き直す。
   * - 帯は `overflow: hidden` なので、はみ出す部品は `position: fixed` にする。
   */
  registerOptionSlot(id: string, node: ReactNode): () => void {
    const token = Symbol(id);
    this.slotTokens.set(id, token);
    if (!this.slotOrder.has(id)) {
      this.slotOrder.set(id, this.nextSlotOrder);
      this.nextSlotOrder += 1;
    }

    const unregister = (): void => {
      // 自分の登録が今も載っているときだけ外す（印の同一性で見る）。
      if (this.slotTokens.get(id) !== token) return;
      this.slotTokens.delete(id);
      // 番号は捨てない。捨てると、中身の更新のたびに部品が末尾へ動く。
      const current = this.state.slots;
      const remaining = current.filter((s) => s.id !== id);
      // reset() 等で既に消えていたら状態は動かさない（同一性を保つ）。
      if (remaining.length === current.length) return;
      this.replace({ slots: remaining });
    };

    const at = this.state.slots.findIndex((s) => s.id === id);
    if (at >= 0 && this.state.slots[at]?.node === node) return unregister;

    const next = [...this.state.slots];
    if (at >= 0) next[at] = { id, node };
    else next.push({ id, node });
    next.sort((a, b) => this.slotOrderOf(a.id) - this.slotOrderOf(b.id));
    this.replace({ slots: next });
    return unregister;
  }

  /** 番号が無い id（常設の部品）は末尾へ回す。 */
  private slotOrderOf(id: string): number {
    return this.slotOrder.get(id) ?? Number.MAX_SAFE_INTEGER;
  }

  /**
   * ツールに属さない部品を差し込む。ツールが替わっても残る。ほかは {@link registerOptionSlot} と
   * 同じ。
   */
  registerPersistentSlot(id: string, node: ReactNode): () => void {
    const token = Symbol(id);
    this.persistentTokens.set(id, token);
    if (!this.persistentOrder.has(id)) {
      this.persistentOrder.set(id, this.nextPersistentOrder);
      this.nextPersistentOrder += 1;
    }
    const unregister = (): void => {
      if (this.persistentTokens.get(id) !== token) return;
      this.persistentTokens.delete(id);
      if (!this.persistentSlots.has(id)) return;
      this.persistentSlots.delete(id);
      this.republishSlots();
    };
    if (this.persistentSlots.get(id) === node) return unregister;
    this.persistentSlots.set(id, node);
    this.republishSlots();
    return unregister;
  }

  /** 公開する `slots` を、ツールの部品 → 常設の部品の順に組み直す。 */
  private republishSlots(): void {
    const persistentIds = new Set(this.persistentSlots.keys());
    const toolSlots = this.state.slots.filter((s) => !persistentIds.has(s.id));
    const persistent = [...this.persistentSlots.entries()]
      .map(([id, node]) => ({ id, node }))
      .sort((a, b) => this.persistentOrderOf(a.id) - this.persistentOrderOf(b.id));
    this.replace({ slots: [...toolSlots, ...persistent] });
  }

  private persistentOrderOf(id: string): number {
    return this.persistentOrder.get(id) ?? Number.MAX_SAFE_INTEGER;
  }

  /**
   * 帯を持つ。持った瞬間に中身は空になる。戻り値は手放す関数で、まだ自分が持っているときだけ効く。
   *
   * @param owner 呼び出しごとに別のもの（`Symbol()` など）を渡す。
   */
  claim(owner: object): () => void {
    this.owner = owner;
    this.reset();
    this.bumpGeneration();
    return () => {
      if (this.owner !== owner) return; // 既に別の道具が持っている ⇒ 何もしない。
      this.owner = null;
      this.reset();
      this.bumpGeneration();
    };
  }

  /** いま誰かが帯を持っているか（検査用。描画には使わない）。 */
  hasOwner(): boolean {
    return this.owner !== null;
  }

  /** 中身をすべて空にする。 */
  reset(): void {
    // 印も消す。残すと、遅れて走った後片付けが自分の登録だと誤る。
    this.targetWriter = null;
    this.chromeWriter = null;
    this.slotTokens.clear();
    // 番号も消す。残すと、次のツールの部品が前のツールの順で並ぶ。
    this.slotOrder.clear();
    this.nextSlotOrder = 0;
    // 常設の部品は残す。
    const persistent = [...this.persistentSlots.entries()]
      .map(([id, node]) => ({ id, node }))
      .sort((a, b) => this.persistentOrderOf(a.id) - this.persistentOrderOf(b.id));
    const next: OptionBarState = { ...EMPTY_STATE, slots: persistent };
    if (
      this.state.toolName === next.toolName &&
      this.state.target === EMPTY_STATE.target &&
      this.state.nextStep === next.nextStep &&
      this.state.idleNextStep === next.idleNextStep &&
      this.state.commit.length === 0 &&
      slotsEqual(this.state.slots, next.slots)
    ) {
      return;
    }
    this.state = next;
    this.emit();
  }

  private replace(patch: Partial<OptionBarState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l(this.state);
  }
}
