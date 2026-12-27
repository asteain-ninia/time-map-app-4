// UI 層（U40 の配線）。右クリックのコンテキストメニューを表示する React コンポーネントである。
// bughunt2 で見つかった FR-96 の右クリックメニュー未結線の根本修正。
// onMapMount 内のディスパッチャから React の描画経路外（技術方針 2.3）で呼ばれる
// {@link createLiveContextMenuPort} と、メニュー UI をつなぐ。
// 開く要求を React の状態として保持し、ref 経由で命令側のコードに安定した `open` コールバックを
// 渡す。描画時は現在のレジストリとセッションモードに結びつける。
// 描画経路は 2 つある（App 非接触フェーズのため props を追加する形で対応している）。
// - 動的経路（`composeFor` を渡した場合）: FR-96 の本結線。
//   開くときに要求に対応する U36 の {@link ContextMenuModel} を組み立て、各項目（削除、
//   プロパティ編集、分割、所属変更、結合、共有解除。結合はグレー表示）をそれぞれの enabled と
//   disableReason（FR-115）付きで描画する。クリック時は `onSelectItem` から `dispatchMenuItem` を
//   呼び出す。末尾の表示操作コマンド（表示専用モード切替）は、メニューバーと同じレジストリの可否
//   判定を通して実行できる（教訓 5.13）。NO_MENU（表示専用モードや操作対象なし）のときはドメイン
//   項目が無く、表示操作の項目だけを出してメニューを開く。
// - 従来経路（`composeFor` を渡さない場合。現在の App は `composeFor` を渡すので動的経路を使う）:
//   既存の 2 項目の静的 {@link ContextMenu} をそのまま描画する。
//   `composeFor` と `onSelectItem` を渡さない呼び出し側では、動作は従来と同じになる。
// シェルに関する注記（段階 1、設計のみ報告）: 理想的にはシェルの `ContextMenu` の項目モデルを
// command と action の判別可能な共用体へ拡張し、1 つの閉じる処理で両方を扱う。
// その変更はシェル担当の範囲であり、`src/ui/shell/**` は編集しない。
// それまでは暫定的に、動的経路が独自のリストを描画し、同じ閉じる処理（Escape キーと外側での
// pointerdown）をここに持つ。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { useStore } from 'zustand';

import { useRestoreFocusOnClose } from '../a11y/index';

import { ContextMenu, type ContextMenuItem } from '../shell/ContextMenu';
import { useMenuInWindow } from '../shell/useMenuInWindow';
import { COMMAND_ID, type CommandRegistry } from '../shell/commands';
import { resolveCommandEnabled } from '../shell/permissions';
import { MENU_ITEM_LABELS } from '../shell/strings';
import type { OptionBarCommitButton, OptionBarStore } from '../shell/option-bar';
import {
  NO_MENU,
  disableReasonMessage,
  type ContextMenuModel,
  type MenuItemKind,
  type NoMenu,
} from '../../domain/context-menu/index';
import type { EditMode } from '../state/session';
import type { createSessionStore } from '../state/store';
import type { ContextMenuRequest } from './live-context-menu-port';

/**
 * 「この線を消す」の 1 項目（増分 8C、設計書 §E.1 V15）。
 * 測量 1 回分に対応し、削除されるのは正距円筒の線と大円の線の 2 本セットである。
 * 表示文字列は呼び出し側（`ui/survey/survey-menu.ts`）が生成する。
 */
export interface SurveyLineMenuEntry {
  readonly lineId: number;
  readonly label: string;
}

/**
 * 命令側のポートが呼び出す opener。コンポジションルートが ref 内に保持し、初回描画時にこの
 * コンポーネントの `open` 関数を割り当てる。カメラ入力のブリッジ（App.tsx の `cameraInputRef`）と
 * 同じ遅延バインディングの仕組みである。
 */
export interface ContextMenuOpener {
  open: (request: ContextMenuRequest) => void;
}

/** 右クリックの要求から U36 のモデルを組み立てる関数。実行時の参照は App が渡す。 */
export type ComposeContextMenuFor = (request: ContextMenuRequest) => ContextMenuModel | NoMenu;

/** 選択されたドメイン項目をホスト側の処理へ振り分ける関数。振り分け処理は App が渡す。 */
export type OnSelectMenuItem = (itemKind: MenuItemKind, model: ContextMenuModel) => void;

export interface MapContextMenuProps<S> {
  readonly store: ReturnType<typeof createSessionStore<S>>;
  readonly registry: CommandRegistry;
  /**
   * このコンポーネントの `open` コールバックをコンポジションルートに登録する関数。
   * 実稼働のポートが読む opener ref に代入される。アンマウント時に登録を解除する関数を返し、
   * 破棄後に古い setter が呼ばれないようにする（教訓 5.2 全経路で破棄）。
   */
  readonly bindOpener: (opener: ContextMenuOpener | null) => void;
  /**
   * 動的経路（FR-96 の本結線）で使う関数。指定すると要求ごとにメニューを組み立て、
   * ドメイン項目を描画して実行する。省略すると従来の静的描画になる。
   */
  readonly composeFor?: ComposeContextMenuFor;
  /**
   * 動的経路で使うコールバック。選択された項目と凍結されたモデルを引数に呼ばれ、
   * 処理の振り分けを行う。
   */
  readonly onSelectItem?: OnSelectMenuItem;
  /**
   * Codex F1a への対応。メニュー開閉時の抑止通知コールバックであり、ツールコントローラーの
   * `onDrawingChange` と同じ形をとる。メニューが開いている間は `true`、閉じたときまたはアンマウント
   * 時は `false` を通知する（教訓 5.2 全経路で破棄）。App はこの値を `shortcutsSuspended` に論理
   * 和で統合するため、メニュー表示中はグローバルなショートカット処理が停止する。
   * 抑止しないと、メニューを開いたまま Ctrl+Z を押したときに、凍結モデルが指している対象自体が
   * 削除されうる（古い `EditProperties` の再現経路）。メニュー自身の Escape キー処理はキャプチャ
   * フェーズで動き抑止フラグに依存しないため、「Escape はメニューを閉じるだけ」という動作は
   * 保たれる。
   */
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  /**
   * ツールの作業中に表示する項目（設計書 §I.3 の「（下書き中なら）ここで確定・取り消し」。
   * 増分 5 からの引き継ぎ）。
   *
   * 中身はオプションバーの確定欄そのものを読む。手順のある 5 ツールと追加の 3 ツールは、
   * 自身の［○○を確定］と［キャンセル］をそこへ登録している。
   * 複製を作らずそのまま表示するため、ツールを追加しても右クリックメニュー側を修正する必要がない
   * （教訓 5.29 / 5.44）。作成中の形が無いときは確定欄が空のため、項目も表示されない。
   *
   * 「この点を消す」は表示しない（実装者の判断。配下 README の B-3 に記載）。
   * ［1 つ戻す］は確定欄ではなく設定欄に差し込まれた `ReactNode` であり、複製できないためである。
   * この操作は作成中の形を持っている間は `Ctrl+Z` で実行できる（設計書 §D.4.1 の `tool-drawing` の
   * 行）ので、キーボード操作の無い確定や取り消しとは事情が異なる。
   */
  readonly optionBar?: OptionBarStore | undefined;
  /**
   * 測量の線に関する項目を返す関数（増分 8C、設計書 §E.1 V15）。
   * 右クリックが測量の線に当たったとき（要求の `surveyLineIds` が空でないとき）だけ呼び出す。
   * 返った項目は開いた瞬間に凍結して先頭に並べる。ほかの項目モデルと同じルールで、
   * 開いたあとに線が増減しても並びは変わらない。当たった線が 2 本以上ある場合は測量ごとに 1
   * 項目ずつ並べ、1 つに絞らない。
   *
   * 省略した場合は従来どおり測量の線の項目を出さない。地物の項目と違い、「読むだけ」でも表示する
   * （測量は編集ではない。設計書 §C.3）。
   *
   * 要求が線に当たっているときは、この関数が渡されていてもいなくても、地物の項目（`composeFor`）は
   * 組み立てない（増分 8C の修正）。
   */
  readonly surveyItemsFor?: ((lineIds: readonly number[]) => readonly SurveyLineMenuEntry[]) | undefined;
  /**
   * 「この線を消す」を押したときに呼ぶ関数。凍結した id を渡し、すでに存在しない id であれば
   * 呼び出し先が何もしない。
   */
  readonly onRemoveSurveyLine?: ((lineId: number) => void) | undefined;
}

/** 測量の線の項目が無いときに使う空配列。参照の同一性を保つために定義する。 */
const NO_SURVEY_ITEMS: readonly SurveyLineMenuEntry[] = [];

/**
 * 地図の右クリックで使う従来の項目セット（削除と表示専用モード切替）。メニューバーと同じコマンド ID
 * とラベルを再利用する（正本、教訓 5.19）。`composeFor` が省略されたときだけ使う。
 */
const MAP_MENU_ITEMS: readonly ContextMenuItem[] = [
  { commandId: COMMAND_ID.EditDelete, label: MENU_ITEM_LABELS[COMMAND_ID.EditDelete] },
  {
    commandId: COMMAND_ID.ViewToggleViewMode,
    label: MENU_ITEM_LABELS[COMMAND_ID.ViewToggleViewMode],
  },
];

/**
 * オプションバーが渡されていないときの購読解除関数。`useSyncExternalStore` が関数を要求するために
 * 定義する。
 */
const NO_OPTION_BAR_UNSUBSCRIBE = (): void => {
  /* オプションバーが無ければツールの作業中項目も無いため、何もしない。 */
};
/** オプションバーが無いときの確定欄。参照の同一性を保つための空配列。 */
const NO_COMMIT_BUTTONS: readonly OptionBarCommitButton[] = [];

/** 開いているメニュー 1 回分の情報。要求と、開いた瞬間に凍結した組み立て済みモデルを持つ。 */
interface MenuEntry {
  readonly request: ContextMenuRequest;
  /**
   * 組み立て済みのモデル、または `null`。`null` は従来の静的描画（`composeFor` が未指定）、
   * または動的な NO_MENU（`composeFor` はあるが操作可能な項目がない状態）を表す。
   * 描画時は `composeFor` の有無で両者を区別する。動的な NO_MENU でもメニューは開く。
   * 表示操作コマンド（表示専用モード切替）を使える状態に保ち、表示専用モードからの右クリックで
   * 編集へ戻れるようにするためである。これは常にメニューを開く従来動作と一致する。
   */
  readonly model: ContextMenuModel | null;
  /** 開いた瞬間に凍結した「この線を消す」の項目（増分 8C）。線に当たっていなければ空配列になる。 */
  readonly surveyItems: readonly SurveyLineMenuEntry[];
}

export function MapContextMenu<S>(props: MapContextMenuProps<S>): JSX.Element | null {
  const { store, registry, bindOpener, composeFor, onSelectItem, onOpenChange } = props;
  const optionBar = props.optionBar;
  const surveyItemsFor = props.surveyItemsFor;
  const onRemoveSurveyLine = props.onRemoveSurveyLine;
  const mode = useStore(store, (s) => s.mode);
  const [entry, setEntry] = useState<MenuEntry | null>(null);

  // Codex F1a への対応。メニューの開閉状態を上位へ通知する（ツールコントローラーの
  // `onDrawingChange` と同じ形）。クリーンアップで閉じたときとアンマウント時の両方でフラグを
  // 解除し、破棄後にグローバルのディスパッチャが抑止されたままにならないようにする（教訓 5.2）。
  const menuOpen = entry !== null;
  useLayoutEffect(() => {
    if (onOpenChange === undefined) return;
    onOpenChange(menuOpen);
    return () => onOpenChange(false);
  }, [menuOpen, onOpenChange]);

  const open = useCallback(
    (req: ContextMenuRequest): void => {
      if (composeFor === undefined) {
        setEntry({ request: req, model: null, surveyItems: NO_SURVEY_ITEMS }); // 従来の静的描画。
        return;
      }
      // 増分 8C。測量の線に当たっていれば、その項目も同時に凍結する。
      const lineIds = req.surveyLineIds ?? [];
      // メニューを開いた瞬間にモデルを凍結し、その後のストア更新で内容が変わらないようにする（実行
      // 時の `findItem` と enabled による検査が二重目の防御。dispatch.ts）。
      // NO_MENU の場合も `model: null` としてメニューを開き、末尾の表示操作コマンドを出す（項目
      // 5）。
      //
      // 測量の線に当たった右クリックでは地物のモデルを組み立てない（増分 8C の修正、反証 #1）。
      // 線に当たった場合は地物を選択状態にしないため、モデルを組むと右クリックした対象ではなく現在
      // 選択中の別地物を操作する項目が出てしまう。表示するのは線の項目、ツール作業中の項目、
      // 表示操作の項目だけにする。
      const composed = lineIds.length === 0 ? composeFor(req) : NO_MENU;
      const surveyItems =
        lineIds.length === 0 || surveyItemsFor === undefined
          ? NO_SURVEY_ITEMS
          : surveyItemsFor(lineIds);
      setEntry({
        request: req,
        model: composed.kind === 'menu' ? composed : null,
        surveyItems,
      });
    },
    [composeFor, surveyItemsFor],
  );

  // 安定した opener をコンポジションルートに渡す。実稼働のポートは ref 経由でこれを参照する。
  // アンマウント時に解除し、命令側から破棄済みの setter が呼ばれないようにする。
  const opener = useMemo<ContextMenuOpener>(() => ({ open }), [open]);
  useEffect(() => {
    bindOpener(opener);
    return () => bindOpener(null);
  }, [bindOpener, opener]);

  // 安定した閉じるコールバック（FR-96 結線バグ修正）。動的メニューの閉じる処理は `onClose` を
  // 依存関係にして window のリスナーを登録する。インライン関数にすると、親の再描画ごとに参照が
  // 変わる。その状態で、メニューを閉じる keydown が同時にグローバルショートカット（Escape から
  // `EditDeselect`、`clearSelection`）を起こして App を再描画すると、React のクリーンアップが
  // イベント配信の途中で keydown リスナーを外して再登録する。配信中に外されたリスナーは
  // 発火しないため、メニューが閉じずに残っていた（実機 e2e で検出）。`useCallback` で参照を固定し、
  // メニューを開くたびに 1 回だけ登録されるようにする（教訓 5.2 全経路で破棄。ただしイベント
  // 配信中は解除しない）。
  const onClose = useCallback((): void => setEntry(null), []);

  // 別のファイルを開いたときや新規作成したときはメニューを閉じる。
  // 項目の対象は開いた瞬間に凍結した前のファイル内の地物なので、メニューを残すと新しく開いた
  // ファイルの同じ id の地物に（「読むだけ」のままでも）操作が効いてしまう。
  // ファイルのドロップ操作はメニューの上でも機能する。
  const loadNonce = useStore(store, (s) => s.projectLoadNonce);
  useEffect(() => setEntry(null), [loadNonce]);

  if (entry === null) return null;

  // 従来の静的経路（`composeFor` が未指定）。既存の描画をそのまま使う。
  if (composeFor === undefined) {
    return (
      <ContextMenu
        x={entry.request.clientX}
        y={entry.request.clientY}
        items={MAP_MENU_ITEMS}
        registry={registry}
        mode={mode}
        onClose={onClose}
      />
    );
  }

  // 動的経路。組み立てたドメイン項目（NO_MENU のときは空）と末尾の表示操作コマンドを描画する。
  return (
    <DynamicContextMenu
      request={entry.request}
      model={entry.model}
      registry={registry}
      mode={mode}
      onClose={onClose}
      onSelectItem={onSelectItem}
      optionBar={optionBar}
      surveyItems={entry.surveyItems}
      onRemoveSurveyLine={onRemoveSurveyLine}
    />
  );
}

interface DynamicContextMenuProps {
  readonly request: ContextMenuRequest;
  /** 組み立て済みのモデル。NO_MENU のときは `null` で、末尾の表示操作コマンドだけを表示する。 */
  readonly model: ContextMenuModel | null;
  readonly registry: CommandRegistry;
  readonly mode: EditMode;
  readonly onClose: () => void;
  readonly onSelectItem: OnSelectMenuItem | undefined;
  /** ツールの作業中項目の取得元（オプションバーの確定欄）。 */
  readonly optionBar: OptionBarStore | undefined;
  /** 凍結した「この線を消す」の項目（増分 8C）。 */
  readonly surveyItems: readonly SurveyLineMenuEntry[];
  readonly onRemoveSurveyLine: ((lineId: number) => void) | undefined;
}

/**
 * 動的経路（`composeFor` 指定時）のメニュー描画。シェルの `ContextMenu` と同じく Escape キーや
 * 遅延登録した外側 pointerdown で閉じ、位置調整も同様に行う。組み立てた U36 の各項目を操作
 * ボタンとして描画する（有効・無効と FR-115 の無効理由ツールチップを含む）。末尾には、
 * メニューバーと同じ `resolveCommandEnabled` で可否判定した表示専用モード切替の表示操作コマンドを
 * 並べる（教訓 5.13）。段階 1 でシェルの `ContextMenu` の項目種別に統合するまでの暫定実装である。
 */
function DynamicContextMenu(props: DynamicContextMenuProps): JSX.Element {
  const { request, model, registry, mode, onClose, onSelectItem } = props;
  const { surveyItems, onRemoveSurveyLine } = props;
  const placed = useMenuInWindow(request.clientX, request.clientY);
  // メニューを開いたらフォーカスをメニューへ移し、閉じたら開き元へ戻す（バグ狩り 3 回目 1-7 / 1-8
  // の手順）。行の Shift+F10 で開いたときにフォーカスが一覧に残ると、矢印キーで背後の一覧が
  // 動いてしまう。
  const { publishOpener } = useRestoreFocusOnClose(request.returnFocusToOpener === true, placed.ref);
  useEffect(() => {
    placed.ref.current?.focus();
  }, [placed.ref]);
  // ツールの作業中に表示する項目（増分 5 からの引き継ぎ、設計書 §I.3）。
  // オプションバーの確定欄をそのまま項目にする。メニューを開いても中身が空になる状況を減らし、
  // 項目の複製も作らない。
  const optionBar = props.optionBar;
  const toolCommit = useSyncExternalStore(
    (onChange) => (optionBar === undefined ? NO_OPTION_BAR_UNSUBSCRIBE : optionBar.subscribe(onChange)),
    () => optionBar?.get().commit ?? NO_COMMIT_BUTTONS,
    () => optionBar?.get().commit ?? NO_COMMIT_BUTTONS,
  );

  // B709: 確定が押せないとき、道具が帯で既に知らせている案内をメニューにも出す。
  const toolNextStep = useSyncExternalStore(
    (onChange) => (optionBar === undefined ? NO_OPTION_BAR_UNSUBSCRIBE : optionBar.subscribe(onChange)),
    () => optionBar?.get().nextStep ?? null,
    () => optionBar?.get().nextStep ?? null,
  );

  // 閉じる契機は `ContextMenu.tsx` と同じ（Escape キーと遅延登録した外側 pointerdown）。
  //
  // Escape キーは window のキャプチャフェーズで受け取り、伝播を止める。
  // メニューが開いている間は Escape キーでメニューを閉じるだけで、選択解除は行わない。
  // 止めないと、window のバブルフェーズで動くグローバルショートカット（`useShortcuts`）が同じ押下で
  // `EditDeselect` を実行し、右クリックで選択したばかりの地物を解除してしまう（段階 7 優先規則の
  // キーボード版。最も手前の UI がキーを扱う。教訓 5.13）。
  // キャプチャはバブルより先に実行されるため、登録順に関係なく優先順位が保たれる。
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    const onDown = (): void => onClose();
    window.addEventListener('keydown', onKey, true);
    const t = setTimeout(() => window.addEventListener('pointerdown', onDown), 0);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown);
      clearTimeout(t);
    };
  }, [onClose]);

  /**
   * 項目を選んだときに通す共通処理。項目が確認ダイアログを開くと、その更新でこのメニューが閉じ、
   * ダイアログを閉じた後のフォーカス復帰先が失われる。メニューが消える前に開き元を保存し、
   * ダイアログを閉じたら一覧へフォーカスが戻るようにする（B477）。
   * 保存した情報は 1 秒で失効するため、項目の処理（削除件数の集計など）が終わってから保存する。
   * 地図上の右クリックは開き元を記録しないため保存は発生せず、地図の単一キー操作は従来どおり効く。
   */
  const choose = (run: () => void): void => {
    run();
    publishOpener();
    onClose();
  };

  /**
   * どの状態で右クリックしても実行できる表示操作の項目（増分 5 の修正 E3、バグ狩り #20。
   * 設計書 §I.3 の原則①「いつでも開ける ―― 中身が変わるだけ」）。
   *
   * 旧版はここに表示専用モードの切り替え 1 個しか置いていなかったため、地物を選んでいない場所や作図
   * 中に右クリックすると項目が 1 個だけのメニューが表示されていた。
   * 開いても中身が無いのでは、「開ける」とは言えない。地物に依存しない表示操作（全体表示・拡大・
   * 縮小）は常に意味があるため、常に並べる。各コマンドの可否はメニューバーと同じ
   * `resolveCommandEnabled` で判定する（教訓 5.13）。
   */
  const viewAxisCommands = [
    COMMAND_ID.ViewFitAll,
    COMMAND_ID.ViewZoomIn,
    COMMAND_ID.ViewZoomOut,
    COMMAND_ID.ViewToggleViewMode,
  ] as const;

  return (
    <ul
      role="menu"
      className="context-menu"
      data-testid="context-menu"
      ref={placed.ref}
      tabIndex={-1}
      style={placed.style}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const items = Array.from(
          e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])'),
        );
        const at = items.indexOf(document.activeElement as HTMLElement);
        switch (e.key) {
          case 'ArrowDown':
            e.preventDefault();
            e.stopPropagation();
            items[at < 0 ? 0 : (at + 1) % items.length]?.focus();
            return;
          case 'ArrowUp':
            e.preventDefault();
            e.stopPropagation();
            items[at <= 0 ? items.length - 1 : at - 1]?.focus();
            return;
          case 'Home':
            e.preventDefault();
            items[0]?.focus();
            return;
          case 'End':
            e.preventDefault();
            items[items.length - 1]?.focus();
            return;
          case 'Tab':
            e.preventDefault();
            onClose();
            return;
          default:
            return;
        }
      }}
    >
      {/* 増分 8C（設計書 §E.1 V15）。右クリックが測量の線に当たったときの「この線を消す」項目。
          線は地物より手前に描画されておりクリック対象そのものに対する操作であるため、
          先頭に置く。当たった線が 2 本以上ある場合は測量ごとに 1 項目ずつ並べる。
          線に当たったときは地物の項目は組み立てない（`open` を参照。`model` は `null`）。 */}
      {surveyItems.map((item) => (
        <li key={`survey-${String(item.lineId)}`} role="none">
          <button
            type="button"
            role="menuitem"
            className="context-menu__item"
            data-testid="context-menu-item"
            data-survey-line-id={item.lineId}
            onClick={() => {
              choose(() => onRemoveSurveyLine?.(item.lineId));
            }}
          >
            {item.label}
          </button>
        </li>
      ))}
      {/* ツールが作成中の形を持っているときに表示する確定・取り消し項目。
          その状態でいちばん近い次の操作であるため、先頭に置く。 */}
      {toolCommit.map((button) => (
        <li key={`tool-${button.id}`} role="none">
          <button
            type="button"
            role="menuitem"
            className="context-menu__item"
            data-testid="context-menu-item"
            data-tool-commit={button.id}
            disabled={button.disabled === true}
            aria-disabled={button.disabled === true}
            title={button.disabled === true ? toolNextStep ?? undefined : undefined}
            onClick={() => {
              if (button.disabled === true) return;
              choose(button.onClick);
            }}
          >
            {button.label}
          </button>
        </li>
      ))}
      {(model?.items ?? []).map((item) => {
        const disabledTitle = item.enabled ? undefined : disableReasonMessage(item.disableReason, model?.monthDay);
        return (
          <li key={item.kind} role="none">
            <button
              type="button"
              role="menuitem"
              className="context-menu__item"
              data-testid="context-menu-item"
              data-item-kind={item.kind}
              disabled={!item.enabled}
              aria-disabled={!item.enabled}
              title={disabledTitle}
              onClick={() => {
                if (!item.enabled || model === null) return;
                choose(() => onSelectItem?.(item.kind, model));
              }}
            >
              {item.label}
            </button>
          </li>
        );
      })}
      {/* 表示操作の項目は状態によらず並べる（教訓 5.13 の可否判定は通す）。 */}
      {viewAxisCommands.map((commandId) => {
        const enabled = resolveCommandEnabled(commandId, {
          runnable: registry.isRunnable(commandId),
          mode,
        });
        return (
          <li key={commandId} role="none">
            <button
              type="button"
              role="menuitem"
              className="context-menu__item"
              data-testid="context-menu-item"
              data-command={commandId}
              disabled={!enabled}
              aria-disabled={!enabled}
              onClick={() => {
                if (!enabled) return;
                choose(() => registry.dispatch(commandId));
              }}
            >
              {MENU_ITEM_LABELS[commandId]}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
