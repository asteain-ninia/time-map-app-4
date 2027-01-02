// 右クリックメニュー（FR-96）。地図の側から開く要求を受け、開いた瞬間の対象で
// 項目（{@link ContextMenuModel}）を組み立てて並べる。操作できる地物が無いときも、表示の操作だけを
// 出して開く。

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
 * 「この線を消す」の 1 項目。計測 1 回分（正距円筒の線と大円の線の 2 本）に当たる。文言は
 * `ui/survey/survey-menu.ts` が作成する。
 */
export interface SurveyLineMenuEntry {
  readonly lineId: number;
  readonly label: string;
}

/** 地図の側が呼ぶ、メニューを開く入口。最初の描画のときに `open` を入れる。 */
export interface ContextMenuOpener {
  open: (request: ContextMenuRequest) => void;
}

/** 右クリックの要求から項目を組み立てる関数。 */
export type ComposeContextMenuFor = (request: ContextMenuRequest) => ContextMenuModel | NoMenu;

/** 選択されたドメイン項目をホスト側の処理へ振り分ける関数。振り分け処理は App が渡す。 */
export type OnSelectMenuItem = (itemKind: MenuItemKind, model: ContextMenuModel) => void;

export interface MapContextMenuProps<S> {
  readonly store: ReturnType<typeof createSessionStore<S>>;
  readonly registry: CommandRegistry;
  /** `open` を登録する関数。アンマウントのときは null を渡して外す（教訓 5.2）。 */
  readonly bindOpener: (opener: ContextMenuOpener | null) => void;
  /** 要求ごとにドメイン項目を組み立てる関数（FR-96）。 */
  readonly composeFor: ComposeContextMenuFor;
  /** 選択された項目と固定されたモデルを引数に呼ばれ、処理の振り分けを行う。 */
  readonly onSelectItem: OnSelectMenuItem;
  /**
   * 開閉の通知。アンマウントのときも `false` を必ず渡す（教訓 5.2）。開いている間は、
   * App が全体のショートカットを止める。止めないと、Ctrl+Z で項目の対象が消えうる。
   */
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  /**
   * ツールの作業中に出す項目。オプションバーの確定の欄（［○○を確定］と
   * ［キャンセル］）をそのまま並べる。［1 つ戻す］は設定欄の `ReactNode` で写せないので出さない
   * （`Ctrl+Z` で同じことができる）。
   */
  readonly optionBar?: OptionBarStore | undefined;
  /**
   * 計測の線の項目を返す関数。右クリックが線に当たったとき（`surveyLineIds` が空でないとき）だけ
   * 呼ぶ。2 本以上に当たれば、計測ごとに 1 項目ずつ並べる。計測は編集ではないので、閲覧のみでも
   * 出す。線に当たったときは、地物の項目（`composeFor`）は組み立てない。
   */
  readonly surveyItemsFor?: ((lineIds: readonly number[]) => readonly SurveyLineMenuEntry[]) | undefined;
  /** 「この線を消す」を押したときに呼ぶ。もう無い id なら何も起きない。 */
  readonly onRemoveSurveyLine?: ((lineId: number) => void) | undefined;
}

/** 測量の線の項目が無いときに使う空配列。参照の同一性を保つために定義する。 */
const NO_SURVEY_ITEMS: readonly SurveyLineMenuEntry[] = [];

/** オプションバーが渡されていないときの購読解除（`useSyncExternalStore` が関数を要求する）。 */
const NO_OPTION_BAR_UNSUBSCRIBE = (): void => {
  /* オプションバーが無ければツールの作業中項目も無いため、何もしない。 */
};
/** オプションバーが無いときの確定欄。参照の同一性を保つための空配列。 */
const NO_COMMIT_BUTTONS: readonly OptionBarCommitButton[] = [];

/** 開いているメニュー 1 回分の情報。要求と、開いた時点で固定した組み立て済みモデルを持つ。 */
interface MenuEntry {
  readonly request: ContextMenuRequest;
  /** 項目のモデル。`null` は操作できる地物が無いことを表し、表示の操作だけを出す。 */
  readonly model: ContextMenuModel | null;
  /** 開いた時点で固定した「この線を消す」の項目。線に当たっていなければ空配列になる。 */
  readonly surveyItems: readonly SurveyLineMenuEntry[];
}

export function MapContextMenu<S>(props: MapContextMenuProps<S>): JSX.Element | null {
  const { store, registry, bindOpener, composeFor, onSelectItem, onOpenChange } = props;
  const optionBar = props.optionBar;
  const surveyItemsFor = props.surveyItemsFor;
  const onRemoveSurveyLine = props.onRemoveSurveyLine;
  const mode = useStore(store, (s) => s.mode);
  const [entry, setEntry] = useState<MenuEntry | null>(null);

  // 開閉を知らせる。閉じたときもアンマウントのときも必ず解除し、ショートカットが
  // 止まったままにならないようにする。
  const menuOpen = entry !== null;
  useLayoutEffect(() => {
    if (onOpenChange === undefined) return;
    onOpenChange(menuOpen);
    return () => onOpenChange(false);
  }, [menuOpen, onOpenChange]);

  const open = useCallback(
    (req: ContextMenuRequest): void => {
      const lineIds = req.surveyLineIds ?? [];
      // 開いた瞬間のモデルを固定し、後の更新で内容を変えない（実行時にも dispatch.ts が確認する）。
      // 計測の線に当たったときは地物のモデルを組み立てない。線では地物を選択しないので、組み
      // 立てると、いま選択中の別の地物の項目が出てしまう。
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

  // 地図の側が ref 越しに呼ぶので、参照を固定する。
  const opener = useMemo<ContextMenuOpener>(() => ({ open }), [open]);
  useEffect(() => {
    bindOpener(opener);
    return () => bindOpener(null);
  }, [bindOpener, opener]);

  // 参照を固定する。描画のたびに変わると、閉じるキーの処理の途中で React がリスナーを付け直し、
  // 外されたリスナーが動かず、メニューが閉じない。
  const onClose = useCallback((): void => setEntry(null), []);

  // ファイルを開き直したときや、元に戻す・やり直すで実際に記録が変わったときは閉じる。開いた時点で
  // 固定した項目を、変更後の記録に対して使わないようにするため。
  const loadNonce = useStore(store, (s) => s.projectLoadNonce);
  const historyNonce = useStore(store, (s) => s.undoRedoNonce);
  useLayoutEffect(() => setEntry(null), [loadNonce, historyNonce]);

  if (entry === null) return null;

  // 組み立てたドメイン項目（NO_MENU のときは空）と末尾の表示操作コマンドを描画する。
  return (
    <OpenContextMenu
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

interface OpenContextMenuProps {
  readonly request: ContextMenuRequest;
  readonly model: ContextMenuModel | null;
  readonly registry: CommandRegistry;
  readonly mode: EditMode;
  readonly onClose: () => void;
  readonly onSelectItem: OnSelectMenuItem;
  /** ツールの作業中項目の取得元（オプションバーの確定欄）。 */
  readonly optionBar: OptionBarStore | undefined;
  /** 凍結した「この線を消す」の項目。 */
  readonly surveyItems: readonly SurveyLineMenuEntry[];
  readonly onRemoveSurveyLine: ((lineId: number) => void) | undefined;
}

function OpenContextMenu(props: OpenContextMenuProps): JSX.Element {
  const { request, model, registry, mode, onClose, onSelectItem } = props;
  const { surveyItems, onRemoveSurveyLine } = props;
  const placed = useMenuInWindow(request.clientX, request.clientY);
  // 開いたらフォーカスをメニューへ移し、閉じたら開き元へ戻す。移さないと、一覧から Shift+F10 で
  // 開いたときに、矢印キーで背後の一覧が動く。
  const { publishOpener } = useRestoreFocusOnClose(request.returnFocusToOpener === true, placed.ref);
  useEffect(() => {
    placed.ref.current?.focus();
  }, [placed.ref]);
  // ツールの作業中に出す項目。オプションバーの確定の欄をそのまま使う。
  const optionBar = props.optionBar;
  const toolCommit = useSyncExternalStore(
    (onChange) => (optionBar === undefined ? NO_OPTION_BAR_UNSUBSCRIBE : optionBar.subscribe(onChange)),
    () => optionBar?.get().commit ?? NO_COMMIT_BUTTONS,
    () => optionBar?.get().commit ?? NO_COMMIT_BUTTONS,
  );

  // 確定が押せないとき、帯に既に表示しているツールの案内をメニューにも出す。
  const toolNextStep = useSyncExternalStore(
    (onChange) => (optionBar === undefined ? NO_OPTION_BAR_UNSUBSCRIBE : optionBar.subscribe(onChange)),
    () => optionBar?.get().nextStep ?? null,
    () => optionBar?.get().nextStep ?? null,
  );

  // Escape キーと、外側を押したときに閉じる。
  //
  // Escape は window のキャプチャの段階で受け取り、伝播を止める。止めないと、全体のショートカットが
  // 同じ押下で選択を解除する（教訓 5.13）。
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
   * 項目を選んだときの共通の処理。項目が確認のダイアログを開くとメニューが先に消えるので、開き元を
   * 先に保存し、ダイアログを閉じたときに一覧へフォーカスを戻せるようにする。保存した情報は 1 秒で
   * 無効になるので、項目の処理（削除の件数の集計など）の後に行う。
   */
  const choose = (run: () => void): void => {
    run();
    publishOpener();
    onClose();
  };

  /**
   * どこを右クリックしても使える表示操作。有効かどうかは、メニューバーと同じ
   * `resolveCommandEnabled` で決める。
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
      {/* 計測の線は地物より手前に描かれているので、項目も先頭に置く。 */}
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
      {/* 作成中の形があるときの確定と取り消し。いちばん近い次の操作なので先頭に置く。 */}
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
                choose(() => onSelectItem(item.kind, model));
              }}
            >
              {item.label}
            </button>
          </li>
        );
      })}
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
