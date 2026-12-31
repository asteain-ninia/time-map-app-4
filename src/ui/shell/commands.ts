// コマンドの id と登録先。メニュー・ツールバー・ショートカットは、すべてコマンドを通して動く。
// 登録されていないコマンドは実行できない。

export const COMMAND_ID = {
  FileNew: 'file.new',
  FileOpen: 'file.open',
  /** バックアップから開く。選んだ世代を、保存先を決めずに開く。 */
  FileOpenBackup: 'file.openBackup',
  FileSave: 'file.save',
  FileSaveAs: 'file.saveAs',
  EditUndo: 'edit.undo',
  EditRedo: 'edit.redo',
  EditDelete: 'edit.delete',
  /** 地物と頂点の選択を外す。 */
  EditDeselect: 'edit.deselect',
  /** この年に歴史の錨を作成。［保存］は値が同じだと何もしないので、別のコマンドにしている。 */
  EditCreateAnchorHere: 'edit.createAnchorHere',
  /** 表示中の時点に効いている、選択中の地物の歴史の錨に、隣の錨の項目を写す（錨編集）。 */
  EditAnchorItems: 'edit.anchorItems',
  ViewToggleViewMode: 'view.toggleViewMode',
  /** メニューバーへフォーカスを移す（F10）。 */
  ViewFocusMenuBar: 'view.focusMenuBar',
  ViewZoomIn: 'view.zoomIn',
  ViewZoomOut: 'view.zoomOut',
  /** 現在時刻の地物が全部入るように視点を合わせる。地物が無ければ既定の視点（FR-11）に戻る。 */
  ViewFitAll: 'view.fitAll',
  /** 選択中の地物を中央に出す・グリッド・深さ。処理は `useMapDisplayCommands`。 */
  ViewFitSelection: 'view.fitSelection',
  ViewToggleGrid: 'view.toggleGrid',
  ViewDepthDown: 'view.depthDown',
  ViewDepthUp: 'view.depthUp',
  /** 時間を動かすコマンド。編集ではないので、閲覧モードでも使える。 */
  TimeStepBack1: 'time.stepBack1',
  TimeStepForward1: 'time.stepForward1',
  TimeStepBack10: 'time.stepBack10',
  TimeStepForward10: 'time.stepForward10',
  TimeStepBack100: 'time.stepBack100',
  TimeStepForward100: 'time.stepForward100',
  /** 選択中の地物の、前と次の歴史の錨へ。 */
  TimePrevAnchor: 'time.prevAnchor',
  TimeNextAnchor: 'time.nextAnchor',
  /** レールの年入力欄へ焦点を入れる（V11 の「狙った年へ 1 手」）。 */
  TimeFocusYear: 'time.focusYear',
  TimeTogglePlay: 'time.togglePlay',
  /** 直前にいた年へ戻る（走査で迷子にならない）。 */
  TimeBack: 'time.back',
  /** 面のツール。`F` は `view.fitSelection` が使うので `Shift+F` にしている。 */
  ToolsAddFace: 'tools.addFace',
  /** ツールの単一キー。対応は `tools.ts` の `TOOL_KEY_COMMANDS`。 */
  ToolsSelect: 'tools.select',
  ToolsVertex: 'tools.vertex',
  ToolsAddLine: 'tools.addLine',
  ToolsAddPoint: 'tools.addPoint',
  ToolsRing: 'tools.ring',
  ToolsKnife: 'tools.knife',
  ToolsDrill: 'tools.drill',
  ToolsReparent: 'tools.reparent',
  ToolsMerge: 'tools.merge',
  /** 測量の開始と終了。編集ではないので、閲覧モードでも使える。 */
  ToolsSurvey: 'tools.survey',
  ToolsSettings: 'tools.settings',
  /** 地物一覧の絞り込み欄へフォーカスを移す。 */
  ToolsSearch: 'tools.search',
  /** 検索して移動（Ctrl+P）。 */
  ToolsJump: 'tools.jump',
  /** 一覧の行でその場改名する（F2）。 */
  ListRename: 'list.rename',
  HelpAbout: 'help.about',
  HelpShortcuts: 'help.shortcuts',
  HelpDiagnostics: 'help.diagnostics',
} as const;

export type CommandId = (typeof COMMAND_ID)[keyof typeof COMMAND_ID];

/** 断った理由の種類。 */
export const COMMAND_REFUSAL = {
  /** 登録されているが、いまの状態では動かせない（`canRun` が偽）。 */
  NotRunnable: 'notRunnable',
  /** 「読むだけ」なので編集経路が閉じている。 */
  ViewOnly: 'viewOnly',
} as const;

export type CommandRefusal = (typeof COMMAND_REFUSAL)[keyof typeof COMMAND_REFUSAL];

export interface CommandHandler {
  readonly run: () => void;
  /** いま実行できるか。省略すると、登録されていれば実行できる。 */
  readonly canRun?: () => boolean;
  /** 選択の種類などで変わる、実際の操作の説明。メニューの吹き出しに使う。 */
  readonly guideHint?: () => string | undefined;
  /** 項目を無効にした特別な理由。メニューの吹き出しに使う。 */
  readonly unavailableHint?: () => string | undefined;
  /**
   * 実行を拒否したときに呼ばれる。ショートカットには無効状態の表示が無いため、理由を知らせるために
   * 使う。可否はここでは判断しない。
   */
  readonly onRefused?: (reason: CommandRefusal) => void;
}

/** コマンドの登録先。メニューもショートカットもここに可否を聞く。 */
export class CommandRegistry {
  private readonly handlers = new Map<CommandId, CommandHandler>();
  private dispatchGate: ((id: CommandId) => boolean) | null = null;

  /**
   * 実行の直前に行う検査を登録する（真を返すと実行しない）。読み込み中に編集を拒否するために使う。
   * 拒否の理由は検査側が表示する。戻り値の関数で登録を解除する。
   */
  setDispatchGate(gate: (id: CommandId) => boolean): () => void {
    this.dispatchGate = gate;
    return () => {
      if (this.dispatchGate === gate) this.dispatchGate = null;
    };
  }

  register(id: CommandId, handler: CommandHandler): void {
    this.handlers.set(id, handler);
  }

  unregister(id: CommandId): void {
    this.handlers.delete(id);
  }

  /**
   * 登録されていて、`canRun` も通るか。閲覧モードかどうかは見ない（`resolveCommandEnabled` が
   * 見る）。
   */
  isRunnable(id: CommandId): boolean {
    const handler = this.handlers.get(id);
    if (handler === undefined) return false;
    return handler.canRun === undefined || handler.canRun();
  }

  /** 項目の現在の操作説明を取る。 */
  guideHintOf(id: CommandId): string | undefined {
    return this.handlers.get(id)?.guideHint?.();
  }

  /** 項目が使えない特別な理由を取る。 */
  unavailableHintOf(id: CommandId): string | undefined {
    return this.handlers.get(id)?.unavailableHint?.();
  }

  /** 実行したら true。未登録や実行できないときは何もせず false。 */
  dispatch(id: CommandId): boolean {
    const handler = this.handlers.get(id);
    if (handler === undefined) return false;
    if (this.dispatchGate?.(id) === true) return false;
    if (handler.canRun !== undefined && !handler.canRun()) {
      handler.onRefused?.(COMMAND_REFUSAL.NotRunnable);
      return false;
    }
    handler.run();
    return true;
  }

  /**
   * 断ったことをコマンドの持ち主へ伝える。ショートカットは `dispatch` の前に
   * 断られることがあるので、別の経路にしている。
   */
  reportRefusal(id: CommandId, reason: CommandRefusal): void {
    this.handlers.get(id)?.onRefused?.(reason);
  }
}
