// UI layer (U20 / shell): Japanese UI text, centralised (FR-115, 技術方針 5.5).
//
// All user-visible shell text lives here as plain constants. There is NO i18n
// abstraction layer (技術方針 5.5「i18n 抽象なし方針」): the constants are
// gathered in one module so a future localisation unit (FR-7.2) has a single
// place to fork. UI components and the menu/tool/shortcut definitions reference
// these constants by key; no component hardcodes a literal string inline
// (教訓 5.19: 分岐識別子・表示文言は定数を経由する).

import { FEATURE_NAME_TEXT } from '../strings';

/** 文の終わりの句点（状態行で文を続けるときに、連結する 1 か所で揃える）。 */
export const SENTENCE_END = '。';

/** B39: 上位領域をその場で整えられなかった追加の 1 文（直接の確定と、板を通った確定で同じ文）。 */
const ADD_PARENT_NOT_SETTLED =
  '地物を追加しました。上位領域の形を更新できなかったため、上位領域に形が残ったまま下位領域が存在しています。次にファイルを開くときに、修復方法を確認します。';

/** 面情報が吸着して既存の頂点を共有した確定の、結果の文の添え書き（地物の追加と、穴・飛び地の追加が同じ文を使う）。 */
const sharedVerticesNote = (count: number): string =>
  `（既存の頂点 ${String(count)} 個を共有し、境界を接続しました）`;

/**
 * App-level / window title strings. アプリの正式名称は **gimoza**（`time-map-app-4` は
 * 開発時のコードネームで、利用者には見せない — 現状.md B3）。
 *
 * ⚠️ 実際のウィンドウタイトルは `src/ui/index.html` の `<title>` が決める（BrowserWindow に
 * `title` オプションを渡していないため、ページのタイトルがそのまま出る）。この定数を変えても
 * ウィンドウタイトルは動かないので、名前を変えるときは index.html も一緒に直すこと。
 */
export const APP_STRINGS = {
  /**
   * B39: 面の中に下位領域を描いたのに、上位領域をその場で集約地物 ＋ 直轄領に整えられなかったとき
   * （形が解けない・面積が保てない）。何が起きたか → 次に何が起きるか（設計書 §H.5）。
   */
  addParentNotSettled: ADD_PARENT_NOT_SETTLED,
  /**
   * 重なりの板を通った追加で、上位領域を整えられなかったとき。板の「◯◯の重なりを解消しました（年）」の
   * 後ろに、文を区切ってつなぐ。
   */
  resolvedThenAddParentNotSettled: (resolved: string): string =>
    `${resolved}${SENTENCE_END}${ADD_PARENT_NOT_SETTLED}`,
  /**
   * 増分 3: 吸着して既存の頂点を共有したときの「直前の結果」（設計書 §H.5）。
   * 「地物を追加した」だけでは、**境界がつながったのかどうか**が読み取れない。
   */
  addedWithSharedVertices: (count: number): string => `地物を追加しました${sharedVerticesNote(count)}`,
  /** B665: 左右の端まで描いた面を、一周の輪郭に書き直したこと。追加の結果の文の後ろに続ける。 */
  addedEndsJoined: '地図の左右の端がつながるため、一周の輪郭にしました',
  /** 線情報の追加で、別の線情報の頂点を共有したとき。線情報に境界は無いので、頂点を共有したことだけを言う。 */
  lineAddedWithSharedVertices: (count: number): string =>
    `地物を追加しました（既存の頂点 ${String(count)} 個を共有しました）`,
  /**
   * B671: 穴・飛び地の追加で、配置した頂点が既存の頂点へ吸着して共有頂点になったときの「直前の結果」。
   * 地物の追加と同じ添え書きを使う。
   */
  ringAddedWithSharedVertices: (count: number): string => `穴・飛び地を追加しました${sharedVerticesNote(count)}`,
  /**
   * B669: 穴・飛び地の追加・削除は、より新しい年の歴史の錨へは反映しない。`copyButton` は、反映するときに使う
   * ボタンの名前（`ANCHOR_EDIT_STRINGS.openButton`）。
   */
  ringEditNotInNewer: (at: string, first: string, count: number, copyButton: string): string =>
    `${at}の穴・飛び地の変更は、${first}以降の記録 ${String(count)} 件には反映していません。反映するには、その歴史の錨で［${copyButton}］を使用します。`,
  /**
   * 増分 3 の手直し A1: 共有した頂点を動かすと、**次にその頂点が本当に動く記録まで**
   * 前へ引き継ぐ。何年の記録に効いたかを言わないと、利用者は「この年しか直っていない」と
   * 思い込む（設計書 §H.5 は結果を過去形で言い切り、副次的な結果を丸括弧で添える書式）。
   */
  vertexCarriedForward: (from: string, to: string, count: number): string =>
    `${from}の頂点の移動を、${to}以降の記録 ${String(count)} 件にも反映しました`,
  /**
   * 増分 3 の手直し A5: 1 回の移動で経度を半周以上動かした（技術方針 §6.8 / N-51）。
   * 追加の道具が断るのと同じ規則を、編集にも効かせたときの文。
   */
  editRefusedLongDrag:
    '1 辺が経度 180 度以上になる移動は保存できません。移動距離を小さくしてください。',
  /** 増分 3 の手直し A6: 緯度 ±90 度の外（北極の上・南極の下）には場所が無い。 */
  editRefusedOutsideWorld:
    '世界の外には配置できません（北緯 90 度より上、南緯 90 度より下）。地図内に移動してください。',
  /**
   * 辺の中点を引いて離したのに、頂点が足されなかった（離した位置が押した位置と同じ）とき（バグ狩り
   * 2026-11-08 の 2 回目 1-7）。共有していない隣の辺に阻まれると押した位置へ戻されるので、黙らずに言う
   * （共有している辺は隣の側へも引き出せる。B71）。
   */
  edgeAddNotPlaced:
    '離した位置が押した位置と同じため、辺に頂点を追加しませんでした。共有していない隣接する地物の内側へはドラッグできないため、方向を変えてください。',
  /**
   * 同じく、辺の持ち主が線のとき（B174）。線は面と重なってよく（FR-29）、「隣の地物の中へは引けない」の
   * 話が無いので、理由だけを言う。上の面用の文の「足す」は文言の総点検で扱う。
   */
  edgeAddNotPlacedLine: '離した位置が押した位置と同じため、辺に頂点を追加しませんでした。',
  shortcutBusy: (label: string): string =>
    `「${label}」は現在使用できません。表示中の確認画面に回答してから、もう一度実行してください。`,
  /**
   * 「◯◯ ▾」の板が開いているあいだの断り（増分 5 の手直し A4）。
   * **止めている理由が違えば、次の一手も違う** ―― 確認は「答える」、板は「閉じる」である。
   */
  shortcutBusyPopover: (label: string): string =>
    `「${label}」は現在使用できません。開いているメニューやパネルを Esc キーで閉じてから、もう一度実行してください。`,
  /**
   * 道具の作業中（点を打っている・対象を掴んでいる）の断り（B141）。道具が自分で受けない打鍵
   * （分けるの線を引いている最中の U など）は、以前は黙って止まっていた。
   */
  shortcutBusyTool: (label: string): string =>
    `「${label}」は現在使用できません。ツールの作業中です。確定するか Esc キーで中止してから、もう一度実行してください。`,
  /**
   * つまみに焦点があるあいだの断り。止めるのは決まりどおりで、
   * 出口は Escape で焦点を外すこと（つまみからは Escape で抜けられる）。
   */
  shortcutBusySlider: (label: string): string =>
    `「${label}」は現在使用できません。スライダーを操作中です。Esc キーで操作を終えてから、もう一度実行してください。`,
  mapAriaLabel: '地図領域',
  /**
   * 「必ず描く」が働いたときの知らせ（増分 4 / 設計書 §D.6 の規則 2・§H.5）。
   * **黙って特別扱いしない** ―― 旧版は「一覧から選ぶとカメラは飛ぶのに地図には
   * 何も描かれない」が何も言わずに起きていた（C10）。
   */
  forcedDraw: (name: string, depth: number | null): string =>
    depth === null
      ? `${name}は現在の表示条件の対象外ですが、選択中のみ地図に表示しています。`
      : `${name}は深さ ${String(depth)} にあります。深さを変更せずに確認できるよう、選択中のみ地図に表示しています。`,
  /** 深さで開いている集約地物を選んだときの知らせ（B333）。 */
  forcedOutline: (name: string): string =>
    `${name}は下位領域を表示中のため、選択中は枠線のみ表示します。`,
  /**
   * **表示条件で隠している**地物を一覧などから選んだときの知らせ（2026-09-06、2 回目の
   * 手直し。R1d の D-6）。
   *
   * 旧版は隠れた行を選ぶと **視点も動かず状態行も黙った**まま、地図には §D.6 規則①の
   * 「必ず描く」で当人だけが描かれていた ―― 描いてあるのに、どこに描いたかを教えない。
   * 深さで畳まれた（隠してはいない）ときとは理由が違うので、{@link forcedDraw} とは
   * 別の文にする。
   */
  hiddenButDrawn: (name: string): string =>
    `${name}は現在の表示条件で非表示になっていますが、選択中のみ地図に表示しています。`,
  sidebarAriaLabel: '右サイドバー',
  /** 右パネルの 2 区画の仕切り（増分 4。掴んで上下に動かせる）。 */
  sidebarSplitterAriaLabel: '地物一覧と「選んだ地物」の境界',
  toolbarAriaLabel: 'ツールバー',
  menubarAriaLabel: 'メニューバー',
  statusbarAriaLabel: 'ステータスバー',
  /** 集約地物の下に下位領域が 1 つも無かった（増分 7 の中身 3）。 */
  markSubtreeEmpty: 'この地物には、表示中の年に下位領域が存在しません。',
  /** 集約地物の全下位領域へ印を付けた（増分 7 の中身 3）。 */
  markSubtreeDone: (count: number): string => `下位領域 ${String(count)} 件にチェックを入れました。`,
  /** 時刻を動かしてその年に居なくなった印を外した（Fable #5 / 決定 (10)）。 */
  /** ［動かす］で集約地物を引いたのに、その年に下位領域が 1 つも居ないとき。 */
  moveAggregateNoLeaves: 'この集約地物には、表示中の年に移動できる下位領域が存在しないため、変更は記録されていません。',
  /** ［動かす］で集約地物を引いたのに、下位領域の頂点が全部、外の地物と共有しているとき。 */
  moveAggregateAllFixed:
    'この集約地物の頂点はすべてこの集約地物の外にある地物と共有しているため、移動できません。変更は記録されていません。',
  /** ［動かす］で集約地物を動かしたとき（動かした数と、動かさなかった共有頂点の数）。 */
  moveAggregateDone: (leafCount: number, fixedCount: number): string =>
    `下位領域 ${String(leafCount)} 件を移動しました。この集約地物の外にある地物と共有している頂点 ${String(fixedCount)} 個は移動していません。`,
  /** 集約地物を動かした確定で、重なりの解決が下位領域を削ったとき。 */
  moveAggregateTrimmed: (leafCount: number): string =>
    `重なりの解決により、下位領域 ${String(leafCount)} 件の重なった部分を取り除きました。`,
  /** 文の続きに置く形（{@link vertexCarriedForward} に句点を足す）。 */
  vertexCarriedForwardSentence: (from: string, to: string, count: number): string =>
    `${from}の頂点の移動を、${to}以降の記録 ${String(count)} 件にも反映しました。`,
  /**
   * 形が残る頂点の削除が、より新しい年の歴史の錨にも効いたとき（B654。{@link vertexCarriedForward} と同じ形）。
   * 言わないと、利用者は見ている年の形だけが変わったと思い込む。
   */
  vertexDeleteCarriedForward: (from: string, to: string, count: number): string =>
    `${from}の頂点の削除を、${to}以降の記録 ${String(count)} 件にも反映しました`,
  /** 文の続きに置く形（{@link vertexDeleteCarriedForward} に句点を足す。重なりの解決の文の前に置く）。 */
  vertexDeleteCarriedForwardSentence: (from: string, to: string, count: number): string =>
    `${from}の頂点の削除を、${to}以降の記録 ${String(count)} 件にも反映しました。`,
  /** 辺への頂点の追加が、より新しい年の歴史の錨にも効いたとき（{@link vertexCarriedForward} と同じ形）。 */
  vertexAddCarriedForward: (from: string, to: string, count: number): string =>
    `${from}の頂点の追加を、${to}以降の記録 ${String(count)} 件にも反映しました`,
  /** 文の続きに置く形（{@link vertexAddCarriedForward} に句点を足す）。 */
  vertexAddCarriedForwardSentence: (from: string, to: string, count: number): string =>
    `${from}の頂点の追加を、${to}以降の記録 ${String(count)} 件にも反映しました。`,
  /** 頂点や面を引いている最中に、年を動かす操作が来たとき（押した年に記録するので効かない）。 */
  dragHoldsTime: 'ドラッグ中は年を移動できません。操作を終えてから年を移動してください。',
  /** 再生中に頂点や面を引き始めたとき。 */
  dragStoppedPlayback: 'ドラッグ操作のため、再生を停止しました。',
  /** 引いている最中に、設定の表示年の範囲で年が補正されたとき。 */
  dragCancelledByRange: (year: string): string =>
    `表示年の範囲に合わせて ${year} へ移動したため、ドラッグ操作をキャンセルしました。変更は記録されていません。`,
  /** 引いている最中に、ファイルを開いた・新規にしたとき。 */
  dragCancelledByProject: '前のプロジェクトを閉じたため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** 引いている最中に、ファイルの読み込みを始めたとき。 */
  dragCancelledByLoadStart: 'ファイルを開くため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** ファイルの読み込みが動いている間に、書類を変える操作が来たとき（反映で消えるので断る）。 */
  editRefusedDuringLoad:
    'ファイルの読み込み中のため、変更できません。変更は記録されていません。読み込み完了後にやり直してください。',
  /** 引いている最中に、取り消しなどで書類の中身が変わったとき。 */
  dragCancelledByDocument: 'プロジェクトの内容が変更されたため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** 引いている最中に、確認の板・設定の板・メニューが開いたとき（覆いの裏で離されても記録しない）。 */
  dragCancelledByBoard: 'パネルやメニューが開いたため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** 引いている最中に、窓の焦点が外れた・窓が隠れたとき。 */
  dragCancelledByWindowLeft: 'ウィンドウからフォーカスが外れたため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** ボタンを離した知らせが届かないまま、離したあとの移動や次の押下が来たとき。 */
  dragCancelledByLostRelease:
    'マウスボタンを離した操作を検出できなかったため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** 道具が掴んでいた面がいまの年に居なくなり、手放したとき（B112）。 */
  toolTargetGoneByTime: '対象にしていた面は表示中の年に存在しないため、対象から外しました。',
  /** 所属変更のツールが対象にしていた地物が表示中の年に存在しなくなり、対象から外したとき（B651）。面とは限らない。 */
  toolFeatureTargetGoneByTime: '対象にしていた地物は表示中の年に存在しないため、対象から外しました。',
  /** 道具が掴んでいた面が隠れて描かれなくなり、手放したとき（面は居る。B134）。 */
  toolTargetReleasedHidden: '対象にしていた面は非表示になったため、対象から外しました。',
  markDroppedByTime: (count: number): string =>
    `表示中の年に存在しない ${String(count)} 件のチェックを解除しました。`,
  /**
   * 年を動かして、選んでいる地物がその年に存在しない（B26。選択は保つ）。地物には「居る／居ない」を
   * 使わず「存在しません」と言う（所有者の指摘）。移動の知らせの後ろへ続ける。
   */
  selectionAbsentAtYear: (name: string | null, year: string): string =>
    name === null
      ? `選択中の地物は${year}には存在しません（選択状態は維持しています）。`
      : `選択中の「${name}」は${year}には存在しません（選択状態は維持しています）。`,
  /**
   * 上の文を、結合の前と後に同じ名前の地物があり、表示中の年にもう片方が存在するときに言う形（B778）。`side` は選択中の
   * 地物が結合でできた（`result`）か、結合の元になった（`source`）か。窓の幅が 1280px でも「存在しません」まで見えるように、
   * 結合の年は後ろに書く。
   */
  selectionAbsentMerged: (name: string, side: 'result' | 'source', year: string, mergedYear: string): string =>
    `選択中の結合${side === 'result' ? '後' : '前'}の「${name}」は${year}には存在しません（${mergedYear}に結合。選択状態は維持しています）。`,
  /** 選んだまま存在しない年で削除を押したとき（B26）。 */
  deleteRefusedAbsent: (name: string | null, year: string): string =>
    name === null
      ? `選択中の地物は${year}には存在しないため、削除できません。存在する年へ移動してから削除してください。`
      : `「${name}」は${year}には存在しないため、削除できません。存在する年へ移動してから削除してください。`,
  /**
   * 3 つ以上の面情報が集まる点の頂点の削除を断る（B-2 の仮決定 28）。選んだ面情報には辺の途中の点でも、ほかの面情報には角。
   */
  vertexDeleteRefusedJunction: (year: string): string =>
    `選択した頂点は、${year}にほかの面情報の角にもなっているため、削除できません。この面情報からだけ削除すると、境界が共有頂点でつながらなくなります。`,
  /** B483 / FR-32: 共有する2頂点を同じ輪・線が引いているときの断り。 */
  vertexShareRefusedSameRing: (name: string | null): string =>
    `${FEATURE_NAME_TEXT.quoted(name ?? '')}の同じリング内の2点が同じ頂点になるため、吸着できません。別の位置へ移動してください。`,
  vertexShareRefusedSameLine: (name: string | null): string =>
    `${FEATURE_NAME_TEXT.quoted(name ?? '')}の同じ線上の2点が同じ頂点になるため、吸着できません。別の位置へ移動してください。`,
  /**
   * Escape で道具を降りても、一覧の印は残る（司令塔の決定 (6)。印は一覧のもの）。残って
   * いることと外し方を言う（設計適合 指摘 1）。
   */
  marksStayAfterEscape: (count: number): string =>
    `対象のチェック ${String(count)} 件は一覧に残っています。解除するには、一覧の［対象のチェックをすべて解除］を押してください。`,
} as const;

/** Top-level menu titles (ファイル・編集・表示・ツール・ヘルプ, FR-111). */
export const MENU_TITLES = {
  file: 'ファイル',
  edit: '編集',
  view: '表示',
  tools: 'ツール',
  help: 'ヘルプ',
} as const;

/** Menu item labels, keyed by command id (see commands.ts). */
export const MENU_ITEM_LABELS = {
  'file.new': '新規作成',
  'file.open': '開く',
  'file.openBackup': 'バックアップから開く',
  'file.save': '保存',
  'file.saveAs': '名前を付けて保存',
  'edit.undo': '元に戻す',
  'edit.redo': 'やり直し',
  'edit.delete': '削除',
  'edit.deselect': '選択解除',
  'edit.createAnchorHere': 'この年に歴史の錨を作成',
  'edit.anchorItems': '歴史の錨にほかの錨の項目を写す',
  // 増分 5 の手直し E1: モードの 3 ボタンが鍵 1 個になったので、**同じ働きの 3 つの
  // 名前を 1 つにする**（鍵のボタン・メニュー・右クリック）。右クリックの
  // `map/MapContextMenu.tsx` は元からこの写像表を引いているので、置き場は 1 本のまま。
  'view.toggleViewMode': '閲覧のみ ⇄ 編集可能',
  'view.focusMenuBar': 'メニューバーへ移動',
  'view.zoomIn': '拡大',
  'view.zoomOut': '縮小',
  'view.fitAll': '全体表示',
  'view.fitSelection': '選択中の地物を中央に表示',
  'view.toggleGrid': 'グリッド表示切替',
  'view.depthDown': '深さを下げる',
  'view.depthUp': '深さを上げる',
  // 時間の 11 コマンド（増分 6 / 設計書 §I.2 の「時間」の群）。
  'time.stepBack1': '1年前へ',
  'time.stepForward1': '1年後へ',
  'time.stepBack10': '10年前へ',
  'time.stepForward10': '10年後へ',
  'time.stepBack100': '100年前へ',
  'time.stepForward100': '100年後へ',
  'time.prevAnchor': '前の歴史の錨へ',
  'time.nextAnchor': '次の歴史の錨へ',
  'time.focusYear': '年を入力して移動',
  'time.togglePlay': '再生／一時停止',
  'time.back': '直前に表示していた年へ戻る',
  'tools.select': '選択',
  'tools.vertex': '頂点',
  'tools.addFace': '面を描く',
  'tools.addLine': '線を描く',
  'tools.addPoint': '点を配置',
  'tools.ring': '穴・飛び地',
  'tools.knife': '分割',
  'tools.drill': '穴あけ',
  'tools.reparent': '所属を変更',
  'tools.merge': '結合',
  'tools.survey': '測量',
  'tools.settings': '設定',
  // 増分 4 の手直し F3: 行き先が「一覧の絞り込み欄」になったので、名前も実態に合わせる。
  'tools.search': '一覧で絞り込む',
  'tools.jump': '検索して移動',
  'list.bundlePrev': '作業リストの前の地物へ',
  'list.bundleNext': '作業リストの次の地物へ',
  'list.rename': '一覧で名前を変更',
  'help.about': 'バージョン情報',
  'help.shortcuts': 'ショートカット一覧',
  'help.diagnostics': '診断情報',
} as const;

// `MODE_LABELS`（追加モード／編集モード／表示専用）は増分 5 の手直し E1 で **消した**。
// モードの 3 ボタンは鍵 1 個（下の {@link LOCK_LABELS}）に置き換わったので、この 3 語は
// 画面のどこからも参照されていなかった ―― 画面に出ない文言を定数表へ残すと、次に読む
// 人が「まだそういうボタンがある」と読んでしまう。

/**
 * 編集ロック（閲覧のみ ⇄ 編集可能）の文言（増分 5b / 設計書 §C.1 の 4 / §H.1）。
 *
 * **2 状態とも同じ字数**にしてある ―― 押すたびに幅が変われば、その隣の道具の位置が
 * ずれる（K-3 が守りたいのと同じ話が、レールの中でも起きる）。
 * 「表示専用」という内部寄りの言い方はやめ、**利用者が読む言葉**にした（§H.1）。
 */
export const LOCK_LABELS = {
  /** 鍵が閉じている（＝読むだけ）ときにボタンへ出る文字。押すと開く。 */
  locked: '🔒 閲覧のみ',
  /** 鍵が開いている（＝直せる）ときにボタンへ出る文字。押すと閉じる。 */
  unlocked: '🔓 編集可能',
  // 鍵にはツールチップも `title` も付けない（設計書 §H.2 / HB-16: ホバーの泡が押下を邪魔していた）。
} as const;

/**
 * 道具の名前（レールの 88px に収める短い形。設計書 §C.3 の図と同じ）。
 *
 * **オプションバーの「道具名 112px」の欄はもう少し長い形を使う**（`EDIT_TOOL_STRINGS` と
 * `ADD_STRINGS.toolName*`）。設計書も §C.3（レール）は「▱ 面」、§C.4（帯）は
 * 「▱ 面を描く」と書き分けている ―― 幅が違うので同じ文字列は使えない。**語幹は必ず
 * 揃える**こと（「面」「線」「点」「穴・飛び地」「分割」「穴あけ」「所属」「結ぶ」）。
 */
export const TOOL_LABELS = {
  // 描く（内部の mode がここで add になる）
  'add.point': '· 点',
  'add.line': '╱ 線',
  'add.area': '▱ 面',
  // 選ぶ・形を変える・関係を変える
  'edit.select': '✦ 選択',
  'edit.vertex': '◇ 頂点',
  'edit.move': '✥ 移動',
  'edit.knife': '✂ 分割',
  'edit.reparent': '⇄ 所属',
  'edit.merge': '∪ 結合',
  'edit.ring': '◎ 穴・飛び地',
  'edit.drill': '⊙ 穴あけ',
} as const;

/** Sidebar section titles (FR-111). HB6: the former 地物一覧 / 錨一覧 tabs are unified
 * into ONE「一覧」tab with a 現在時刻 / 通史 mode toggle (ユーザー GO 済) — so the sidebar
 * is now「一覧」+「プロパティ」の2タブ構成. The two list modes (現在時刻=現在の年に存在
 * する地物 = 旧地物一覧, 通史=全時刻の錨 = 旧錨一覧) live inside the one list panel. */
export const SIDEBAR_SECTION_TITLES = {
  // 増分 4: 画面の第一表記を設計書 §H.1 に合わせた（台帳 → 地物一覧、素性欄 → 選んだ地物）。
  // 排他タブをやめて上下 2 区画を同時に出すので、見出しは「いま何の区画か」を言い切る。
  list: '地物一覧',
  properties: '選んだ地物',
} as const;

/**
 * 状態行の文言（設計書 §C.8 / §H.6 の 5 枠）。**枠の幅は固定で、中身が空でも枠は残る**
 * ので、「出すものが無い」ときの文字もここに置く（空文字にすると枠が消えたように見える）。
 */
export const STATUS_STRINGS = {
  /** 何も渡されていない状態行の既定（スロット未結線のときだけ出る）。 */
  ready: '準備完了',
  /** 地図の外にカーソルがあるとき（設計書 §H.6 の表）。 */
  coordsAway: '—',
  /** 直前の結果がまだ無いとき。 */
  noResult: '（操作なし）',
  dismissResult: 'この結果を閉じる',
  /** 元に戻す枠。操作名が取れるときは「元に戻せます: ◯◯（Ctrl+Z）」まで出す。 */
  undoUnavailable: '元に戻す: 不可',
  undoLocked: '元に戻す: 閲覧のみ',
  historyViewOnly: '現在は「閲覧のみ」です。元に戻す・やり直すには編集ロックを解除してください。',
  /** 読むだけでも、戻す物・やり直す物が無ければ鍵の案内はしない。 */
  undoNothing: '元に戻せる操作はありません。',
  redoNothing: 'やり直せる操作はありません。',
  /** 測量の線の［戻す］が見えている間のやり直し。［戻す］と取り違えないよう分けて言う。 */
  redoViewOnlyWithSurveyRestore:
    'やり直すには編集ロックを解除してください。測量の線だけは、横の［戻す］で戻せます。',
  /** 読むだけのときに編集の打鍵（Delete・F2・Shift+F など）を断る文。 */
  viewOnlyRefusal: '現在は「閲覧のみ」です。編集するには編集ロックを解除してください。',
  undoAvailable: '元に戻す: 可 Ctrl+Z',
  undoAvailablePrefix: '元に戻せます: ',
  undoShortcutSuffix: '（Ctrl+Z）',
  /** 最終保存枠。 */
  lastSavedPrefix: '最終保存 ',
  neverSaved: '未保存',
  /**
   * 最終保存枠の断り書き（A4-a）。自動保存は上書きする先を利用者が一度確認するまで
   * 本体ファイルに書かない。**書いていないことを黙っていると**「5 分ごとに保存されて
   * いるはず」という誤解のまま作業が進むので、短く出す（詳しい説明は title 属性）。
   */
  autoSaveHold: '（自動保存は待機中）',
  autoSaveHoldDetail: '自動保存は、上書き先のファイルを確認した後に開始されます。',
  /**
   * 最終保存枠の断り書き（B201）。直前の自動保存が書けなかった。理由の文は title 属性に添える。
   * 次に書けたときに消える。
   */
  autoSaveFailed: '（自動保存できませんでした）',
} as const;

/**
 * アプリバーの素性表示（設計書 §H.6）: 世界名・ファイル名・未保存の印。
 * どのファイルを開いているのかが **常に見える** ようにするためのもので、
 * 「保存したつもりが別のファイルだった」型の事故を構造的に減らす。
 */
export const APP_IDENTITY_STRINGS = {
  ariaLabel: '開いているプロジェクトとファイル',
  /** 保存先が決まっていない新規。 */
  unsavedNew: '（新規・未保存）',
  /**
   * 読み込みは成功したのに、保存先を確定する通信に失敗したとき。**「（新規・未保存）」と
   * 出してはいけない** — 読み込んだはずのファイルが無かったことにされたように見える。
   * 次の 保存 は「名前を付けて保存」になる（行き先を改めて聞く）。
   */
  destinationUndetermined: '保存先: 未確定',
  /** 未保存の印の読み上げ名（見た目は ● の 1 文字）。 */
  dirtyTitle: '未保存の変更があります',
} as const;

/**
 * オプションバー（設計書 §C.4）の既定文言。道具が何も押し込んでいないときに出る。
 * 「（未選択）」は対象欄 240px が 0 件でも枠を保つための文字（K-3）。確定欄は
 * 文字を置かず、空の 176px として残す（設計書 §B.4）。
 */
export const OPTION_BAR_STRINGS = {
  ariaLabel: 'オプションバー',
  defaultToolName: '✦ 選択',
  noTarget: '（未選択）',
  // 「台帳」は内部語。画面の第一表記は「地物一覧」（設計書 §H.1）。
  defaultNextStep: '地図または地物一覧から選択',
  noSettings: '（設定なし）',
  /**
   * 設定欄の「入り切らないぶん」の畳み（設計書 §B.4。増分 5 の手直し D2）。
   * **記号は §B.4 の表記そのまま**で、記号だけでは読み上げられないので読み上げ名を別に持つ。
   */
  overflowLabel: '≫',
  overflowAriaLabel: 'その他の設定',
  overflowPanelAriaLabel: 'その他の設定',
} as const;

/**
 * 「描きかけを捨てますか」の確認板の文言（設計書 §D.4.1 の 3）。
 *
 * **道具ごとに書き分けない。** 確定できる点数まで来ている下書きを捨てる前の確認は、
 * 面・線・点（追加）でも 分ける・輪郭・穴あけ（点列を打つ 3 道具）でも同じ問いなので、
 * 文言も器も 1 本にする（道具ごとに書くと必ず割れる＝N-27 の「確定ボタンが 6 通りに
 * 割れた」と同じ形）。
 *
 * `reason` は **何が起きて聞いているか**。§D.4.1 の 4 が言うとおり、Escape の答え方も
 * ここで分かれる（外で起きたことなら「このままにする」、利用者自身の Escape なら「破棄する」）。
 */
export const DRAFT_DISCARD_STRINGS = {
  title: '未確定の変更を破棄しますか',
  /**
   * 板の本文。`n` は打ちかけの頂点の数。`held` は、形を確定した後に失うものの文（下の `held`。B774）で、
   * あるときは頂点の数の代わりに言う。
   *
   * **`n` が 0 のときは頂点の話をしない。** ナイフ・穴あけの素性入力のように、
   * 失われるのが「打った頂点」ではなく「打ちかけの入力」である局面があるためで、
   * 数えられないものを数字で語らない（教訓 5.18: 0 は真の値なので枝を分ける）。
   */
  message: (
    n: number,
    reason: 'escape' | 'time' | 'select' | 'tool' | 'action' | 'lock',
    held = '',
  ): string => {
    const head =
      held !== '' ? held : n > 0 ? `作成中の頂点が ${String(n)} 個あります。` : '入力中の内容があります。';
    switch (reason) {
      case 'time':
        return `${head}表示中の年を変更すると破棄されます（配置した頂点は表示中の年のものです）。破棄しますか？`;
      case 'select':
        return `${head}別の地物を選択すると破棄されます。破棄しますか？`;
      case 'tool':
        return `${head}別のツールに切り替えると破棄されます。破棄しますか？`;
      case 'action':
        return `${head}この操作を行うには、未確定の変更を破棄する必要があります。破棄しますか？`;
      case 'lock':
        return `${head}編集ロックをかけて「閲覧のみ」にすると破棄されます。破棄しますか？`;
      case 'escape':
        return `${head}破棄しますか？`;
    }
  },
  /** 形を確定した後に失うもの。`shape` は下の 4 つのどれか、`typed` は名前か種別を入力したか、`name` は入力した名前。 */
  held: (shape: string, typed: boolean, name: string): string =>
    `${shape}${typed ? `と、入力中の内容${name === '' ? '' : `（名前「${name}」）`}` : ''}があります。`,
  heldShape: (n: number): string => `作成中の形（頂点 ${String(n)} 個）`,
  heldPoint: '作成中の点',
  heldCut: (n: number): string => `作成中の分断線（頂点 ${String(n)} 個）`,
  heldRegion: (n: number): string => `くり抜く形（頂点 ${String(n)} 個）`,
  yes: '破棄する',
  no: '続ける',
  /** 捨てたことの報せ（状態行の「直前の結果」）。 */
  discarded: (n: number): string => `作成中の頂点 ${String(n)} 個を破棄しました`,
  /** 移動の知らせの後ろへ続けるときの形（次の文と続けて読めるよう句点で閉じる）。 */
  trailer: (what: string): string => `${what}。`,
  /** 確定のあとの局面で捨てたものの報せ（頂点の数では言えない。B112）。 */
  discardedCut: '作成中の分断線を破棄しました',
  discardedCutAndTyped: '作成中の分断線と入力中の内容を破棄しました',
  discardedRegion: 'くり抜く形を破棄しました',
  discardedRegionAndTyped: 'くり抜く形と入力中の内容を破棄しました',
  discardedShape: '作成中の形を破棄しました',
  discardedShapeAndTyped: '作成中の形と入力中の内容を破棄しました',
  /** 設定で表示年の範囲を変えて、いまの年が範囲の外へ出たとき（聞かずに捨てる。B112）。 */
  rangeClampedDiscarded: (year: string, what: string): string =>
    `表示年の範囲に合わせて ${year} へ移動したため、${what}。`,
  /** ファイルを開いた・新規にしたとき（聞かずに捨てる。B112）。 */
  projectSwitchedDiscarded: (what: string): string => `前のプロジェクトを閉じたため、${what}。`,
  /** 設定を開いたまま書類が替わり、プロジェクト設定の打ちかけを捨てたとき（B215。上の文の `what`）。 */
  discardedSettings: '設定画面で入力中だったプロジェクト設定を破棄しました',
} as const;

/**
 * 編集モードの 8 つの道具の文言（オプションバーの道具名 112px と 対象欄 240px）。
 *
 * **書き方は追加の道具に揃えた**（`ui/add/strings.ts` の `toolNameFace: '▱ 面を描く'`）:
 * 記号 1 文字 ＋ 半角空白 ＋ 短い動詞句。12px の文字なので全角 4 文字＋記号でも
 * 112px（＝全角 9 文字ぶん）に収まる。語そのものは設計書 §C.4 の表の呼び名を使う
 * （「選択」「頂点」「分割」「所属」「結ぶ」「穴・飛び地」「穴あけ」。「分割」は 2026-11-03、「穴・飛び地」は 2026-11-08 の所有者の裁定で寄せた）。表に載っていない
 * 「地物移動」だけは、同じ調子で「動かす」と名付けた。
 *
 * **文言はここに置き、ToolId との対応表は `tools.ts` に置く**。`tools.ts` は道具の
 * 語彙（`TOOL_ID`）とモードごとの顔ぶれを持つ単一の場所なので、道具を足したときに
 * 名前の付け忘れがコンパイルエラーになる（`ui/property/messages.ts` が
 * `PROPERTY_STRINGS` と `FEATURE_KIND_JA` を分けているのと同じ形）。
 */
export const EDIT_TOOL_STRINGS = {
  /**
   * 「選択」は帯の既定の道具名と同じ語である（道具を持っていないときの帯は
   * 「選択」を出す）。**同じ文言を 2 か所に書かない**ため定数を参照する（教訓 5.29）。
   */
  select: OPTION_BAR_STRINGS.defaultToolName,
  vertex: '◇ 頂点',
  move: '✥ 移動',
  knife: '✂ 分割',
  reparent: '⇄ 所属',
  merge: '∪ 結合',
  ring: '◎ 穴・飛び地',
  drill: '⊙ 穴あけ',

  /** ［移動］で地物を選んだ後の案内（B594）。 */
  nextStepMove: '地物をドラッグして移動します',
  /** ［頂点］で面情報・線情報を選んだ後の案内。 */
  nextStepVertex: '頂点をドラッグすると移動し、辺の中点をドラッグすると頂点を追加します',
  /** ［頂点］で点情報を選んだ後の案内（辺が無い）。 */
  nextStepVertexPoint: '点をドラッグして移動します',
  /** ［頂点］で集約地物を選んだ後の案内（自身の頂点を持たない）。 */
  nextStepVertexAggregate: '集約地物には頂点がありません。末端地物を選択してください',

  /**
   * 対象欄（240px）。設計書 §C.4 の例「アアウェン州（面・州）」の書式 ―― 名前のうしろに
   * 丸括弧で種類を添える。種類の日本語は素性欄と同じ `featureKindJaLabel` から取る
   * （面＝末端地物／線＝線情報／点＝点情報／集約＝集約地物。写像表を新しく作ると
   * 同じ値の呼び名が画面の 2 か所で割れる＝教訓 5.29）。
   */
  target: (name: string, kind: string): string => `${name}（${kind}）`,
  /**
   * 選んだまま、その年には存在しない地物の対象欄（B26 / バグ狩り 1-4）。状態行・右の欄が
   * 「選んだままです」と言っているのに、ここだけ「（未選択）」と言わない。
   */
  targetAbsent: (name: string | null): string =>
    name === null ? '（この年には存在しません）' : `${name}（この年には存在しません）`,
  /**
   * 種別ラベル（FR-40。「州」「島国」など利用者が付ける自由な語）が付いているときは
   * 設計書の例どおり「・」で足す。付いていない地物のほうが多いので、上の 2 項目版と
   * 分けてある（空の「・」が残らない）。
   */
  targetWithKindLabel: (name: string, kind: string, kindLabel: string): string =>
    `${name}（${kind}・${kindLabel}）`,
  /**
   * **複数を相手にする道具**（結ぶ）の対象欄。1 件目の説明のうしろに、残りが何件あるかを
   * 添える（「アアウェン州（末端地物・州） ほか 2 件」）。何件選んだのかが読めないと、
   * 結合してから「1 つ入れ忘れていた」に気づくことになる。
   *
   * 1 件のときはこれを使わず名前だけを出す ―― 「ほか 0 件」は読み手を戸惑わせる
   * （教訓 5.18: 空の枝は文言のほうで畳む）。
   */
  targetWithMore: (first: string, rest: number): string =>
    `${first} ほか ${String(rest)} 件`,
} as const;

/**
 * 右パネルの中身が使う文言。
 *
 * **増分 4 で大半がここから消えた。** 一覧の文言（空状態・見出し・絞り込み・件数・
 * モードの名前・通史の行）は、一覧そのものが `ui/discovery` へ移ったので
 * `LEDGER_STRINGS` が持つ（画面に出ない文言を定数表へ残さない）。
 * ここに残るのは、素性欄まわりで **shell 側が出す** 2 つだけである。
 */
export const SIDEBAR_CONTENT_STRINGS = {
  /** 一覧のその場編集が対象を解決できないとき（G-23 の共通枠へ出す）。 */
  quickEditNoTarget: (at: string): string =>
    `${at}にはその地物が存在しないため編集できません。存在する年へ移動してください。`,
  /** 一覧のその場編集が、その年には保存できないとき。 */
  quickEditNotSavable: (thisTime: string): string => `${thisTime}には保存できません。`,
} as const;

/**
 * Display-control text (階層深度の集約表示・個別フォーカス, FR-42 / FR-43 / U34).
 * All Japanese, centralised here (FR-115); no inline literals (教訓 5.19).
 */
export const DISPLAY_CONTROL_STRINGS = {
  // 用語は設計書 §H.1 に合わせる（2026-09-05、増分 4 の手直し F3）:
  // 階層深度 → 深さ／個別フォーカス・深掘り → 上位領域と下位領域だけを表示／
  // 縦方向領域 → 出さない。**内部語をそのまま画面へ出さない**（U-1 / N-30）。
  /** Global depth slider label (FR-42). */
  globalDepthLabel: '深さ',
  /** Hint shown beside the global depth slider. */
  globalDepthHint: '指定した深さまでを個別に表示し、それより下位は上位領域にまとめて表示します',
  /** Individual focus toggle / section label (FR-43). */
  focusLabel: '上位・下位領域のみ表示',
  /** Per-focus depth slider label (FR-43). */
  focusDepthLabel: 'この地物の深さ',
  /** Emphasis toggle label (FR-43 / FR-82). */
  emphasizeLabel: '強調',
  /** Clear-focus action label (教訓 5.2). */
  clearFocusLabel: '解除',
  /** 「解除」の吹き出し（BH1-18）。何をやめるのかを言う。 */
  clearFocusHint: '上位領域と下位領域のみの表示を解除し、全体の深さ表示に戻します',
  /**
   * 深掘り button placeholder while NOTHING is selected (第6工程 B2). The focus group
   * is ALWAYS rendered at a constant width — controls disable, never disappear — so
   * the 上部バー's occupied width cannot depend on the selection (a selection-driven
   * re-wrap of the menu-bar row used to shift the whole map cell 28px).
   */
  focusNoTargetLabel: '地物の選択が必要です',
  /** Title/hint for the disabled 深掘り button (why it is disabled). */
  focusNoTargetHint: '地物を選択すると、その上位領域と下位領域だけを別の深さで表示できます',
  /** 選んだ地物が、いま見ている年に存在しないとき（名前の代わりに言う。1-9）。 */
  focusAbsentLabel: (thisTime: string): string => `選択中の地物は${thisTime}に存在しません`,
  focusAbsentHint: (thisTime: string): string =>
    `選択中の地物は${thisTime}に存在しないため、上位領域と下位領域のみの表示はできません。地物が存在する年へ移動してください`,
  /** 深さの ＋ / − ボタンの読み上げ名（画面には記号しか出ない）。 */
  globalDepthDownLabel: '深さを下げる',
  globalDepthUpLabel: '深さを上げる',
  /**
   * オプションバーの設定欄に出す「深さ ▾」ポップオーバーのアンカーの文字（増分 5a）。
   * ▾ は器（`shell/OptionPopover`）が付けるので、ここには含めない。
   */
  depthMenuLabel: '深さ',
} as const;

/** Tooltip text (操作ガイド, FR-112 / FR-115), keyed by command/tool id. */
export const TOOLTIPS: Readonly<Record<string, string>> = {
  'file.new': '新しいプロジェクトを作成します',
  'file.open': 'プロジェクトファイルを開きます',
  'file.openBackup': '保存のたびに残るバックアップから選択して開きます（元のファイルは上書きしません）',
  'file.save': '現在のプロジェクトを保存します',
  'file.saveAs': '名前を付けて保存します',
  'edit.undo': '直前の操作を取り消します',
  'edit.redo': '取り消した操作をやり直します',
  'edit.delete': '選択中の地物を削除します',
  'edit.deselect': '地物と頂点の選択を解除します',
  // 増分 5 の手直し E1: 「閲覧専用」は鍵の語ではない。鍵の {@link LOCK_LABELS} と
  // 同じ言い方に揃える（メニューは押す前の静的な説明なので、
  // 2 状態のどちらか一方ではなく、鍵が何を分けているかを言う）。
  'view.toggleViewMode':
    '閲覧のみと編集可能を切り替えます（閲覧のみの間は、地物やプロジェクトの設定を変更できません。閲覧・選択・年の移動はできます）',
  'view.focusMenuBar':
    'メニューバーにフォーカスします（矢印キーで選択し、Esc キーか F10 キーで元の場所へ戻ります）',
  'view.zoomIn': '地図を拡大します',
  'view.zoomOut': '地図を縮小します',
  'view.fitAll': '表示中の年に存在するすべての地物が収まる範囲を表示します',
  'view.fitSelection': '選択中の地物の全体が収まる範囲を表示します',
  'view.toggleGrid': 'グリッドの表示を切り替えます（保存される設定は変更されません）',
  'view.depthDown': '個別に表示する階層を 1 つ減らし、それより下位は上位領域にまとめて表示します',
  'view.depthUp': '個別に表示する階層を 1 つ増やし、より下位の領域まで表示します',
  // 時間の 11 コマンド（増分 6）。**ラベルの写しにしない** ―― 何が起きるかを言う。
  'time.stepBack1': '表示中の年を 1 年前へ移動します',
  'time.stepForward1': '表示中の年を 1 年後へ移動します',
  'time.stepBack10': '表示中の年を 10 年前へ移動します',
  'time.stepForward10': '表示中の年を 10 年後へ移動します',
  'time.stepBack100': '表示中の年を 100 年前へ移動します',
  'time.stepForward100': '表示中の年を 100 年後へ移動します',
  'time.prevAnchor': '選択中の地物について、表示中の年より古い歴史の錨がある年へ移動します',
  'time.nextAnchor': '選択中の地物について、表示中の年より新しい歴史の錨がある年へ移動します',
  'time.focusYear': '時間軸の年入力欄にフォーカスします（年を数字で入力して Enter キーで移動）',
  'time.togglePlay': '時間軸の自動再生を開始／一時停止します',
  'time.back': '直前に表示していた年へ戻ります',
  'tools.settings': 'プロジェクト設定を開きます',
  'tools.search': '地物一覧の絞り込み欄へ移動します（名前・種別で絞り込めます）',
  // **説明文の無かった項目**（2026-09-06、2 回目の手直し）。`MenuBar` は
  // `TOOLTIPS[id] ?? it.label` なので、無い項目はラベルがそのまま吹き出しになり、
  // 「説明が無い」ことに気づけない（見た目は破綻しない）。増分 2〜4 で足した 6 件。
  'tools.jump': '地物名・年・コマンドを 1 つの入力欄から検索して移動します',
  'list.bundlePrev':
    '作業リストの中で、1 つ前の地物を選択します（編集済みのものはスキップします）',
  'list.bundleNext':
    '作業リストの中で、次の地物を選択します（編集済みのものはスキップします）',
  'list.rename': '選択中の地物の名前を、地物一覧の行内で変更します',
  'tools.select': '選択ツールに切り替えます（地図をクリックして地物を選択します）',
  'tools.vertex': '頂点ツールに切り替えます（頂点や辺を選択して移動します。頂点の追加・削除もできます）',
  'tools.addFace': '面ツールに切り替えます（地図をクリックして頂点を配置します）',
  'tools.addLine': '線ツールに切り替えます（地図をクリックして頂点を配置します）',
  'tools.addPoint': '点ツールに切り替えます（地図をクリックして点を配置します）',
  'tools.ring': '穴・飛び地ツールに切り替えます（面に穴や飛び地を追加・削除します）',
  'tools.knife': '分割ツールに切り替えます（分断線を描いて地物を分割します）',
  'tools.drill': '末端地物に穴をあけ、その領域を新しい地物にするツールに切り替えます',
  'tools.reparent': '地物の所属（上位領域）を変更するツールに切り替えます',
  'tools.merge': '複数の地物を 1 つに結合するツールに切り替えます',
  'tools.survey':
    '距離を測ります（地図上で 2 点をクリックします）。もう一度押すと測量を終了します。閲覧のみの状態でも使えます',
  'edit.createAnchorHere':
    '表示中の年に、選択中の地物の歴史の錨を作成します（この年から形や名前を変更できます）',
  'edit.anchorItems':
    '選択中の地物の歴史の錨に、1 つ古い錨か 1 つ新しい錨の名前・形などを項目ごとに写します',
  'help.about': 'アプリの情報を表示します',
  'help.shortcuts': 'キーボードショートカットの一覧を表示します',
  'help.diagnostics': 'エラーログとアプリ概要の診断情報を表示します',
  // 道具の吹き出しは **レールのラベル（{@link TOOL_LABELS}）と語幹を揃える**
  // （増分 5 の手直し E2）。旧版はレールが「分ける」「結ぶ」「穴あけ」なのに吹き出しが
  // 「分割します」「結合します」「くり抜いて」で、同じ道具が 2 通りの名前で呼ばれていた。
  // 「領土リング」は §H.1 の第一表記「穴・飛び地」へ。**「末端地物」は別件（`docs/現状.md`
  // B54）で増分 8E 送りなので、ここでは触らない**。
  'add.point': '地図をクリックして点を配置します',
  'add.line': '地図をクリックして線を描きます',
  'add.area': '地図をクリックして面を描きます',
  'edit.select': '地物を選択します（移動するには［移動］を使います）',
  'edit.vertex': '頂点と辺を選択して移動します（追加・削除もできます）',
  'edit.move': '地物全体を移動します',
  'edit.knife': '地物を分割します（分断線を描きます）',
  'edit.reparent': '地物の所属（上位領域）を変更します',
  'edit.merge': '複数の地物を 1 つに結合します',
  'edit.ring': '面に穴や飛び地を追加・削除します',
  'edit.drill': '末端地物に穴をあけ、その領域を新しい地物にします',
  // HB-16: the mode-toggle tooltips (mode.add / mode.edit) were removed — the
  // left toolbar's mode buttons no longer render a Tooltip (ユーザー決定 2026-06-21).
} as const;

/**
 * バージョン情報 (HB-9 / FR-111 ヘルプ). The version VALUE is injected at build time
 * (`__APP_VERSION__` from package.json) — only the static labels live here (FR-115;
 * no inline literals, 教訓 5.19).
 */
export const ABOUT_STRINGS = {
  title: 'バージョン情報',
  appName: 'gimoza',
  versionLabel: 'バージョン',
  description: '時系列地図アプリケーション（オフライン完結）。',
  close: '閉じる',
} as const;

/**
 * ショートカット一覧 (HB-9 / FR-111 ヘルプ). The actual key labels are derived from
 * the SAME STANDARD_MENUS accelerators via formatShortcut (§4 単一の真実源) — this
 * holds only the static chrome text (FR-115).
 */
export const SHORTCUTS_STRINGS = {
  title: 'ショートカット一覧',
  commandColumn: '操作',
  keyColumn: 'ショートカット',
  empty: 'ショートカットはありません。',
  /** 同じ操作のキーが 2 つ以上あるときのつなぎ。 */
  keySeparator: ' または ',
  /** キーの無いツールの、キーの欄。 */
  noToolKey: 'なし（ツールバーで選択）',
  close: '閉じる',
} as const;

/**
 * 初回起動のガイド 4 枚（FR-118 / 設計書 §H.3 の 1〜4。増分 6）。
 *
 * **器は共有の `GuidePanel`**（重なり解決の使い方と同じ形）。中身の 4 行はどれも
 * **画面上の実物を名指しする** ―― 「時間の軸」「鍵」「右の上／右の下」「歴史の錨」。
 * 名指しのない手引きは、読んでも次の一手にならない。
 *
 * 4 枚目が **裁定 2(b) の逃げ道の説明**である（§O の B-22:「逃げ道は、説明されなければ
 * 使われない」）。
 */
export const FIRST_RUN_GUIDE = {
  heading: 'この画面の使い方',
  steps: [
    '年を移動しながら国境の歴史を作成するアプリです。画面下の時間軸で年を変更します。',
    '「閲覧のみ」では記録を変更できません（閲覧や年の移動はできます）。右上の編集ロックを「編集可能」にすると編集できます。操作を誤った場合は、ステータスバーの［元に戻す］または Ctrl+Z で取り消せます。',
    '右サイドバーの上段で地物を探し、下段の「選んだ地物」で編集します。［保存］は下段のいちばん下にあります。',
    '「歴史の錨」は、名前や形が変わった年の記録です（任意の目印を置くしおりではありません）。時間軸の歴史の錨の印を押すとその年に移動します。印が濃く高い箇所には複数の記録が集まっており、押すと拡大して表示されます。[ と ] で前後の記録へ移動できます。',
  ] as readonly string[],
  dismiss: '今後表示しない',
  close: '閉じる',
} as const;

/** 2026-10 に部品の中の直書きを集めたもの（板の閉じる・メニューバー・ツールバー・ファイル名の代わり）。 */
export const SHELL_TEXT = {
  /** 動かせる板の［×］の読み上げ名（`DraggablePanel.tsx`）。 */
  panelCloseAriaLabel: '閉じる',
  toolSelectAriaLabel: 'ツール選択',
  inspectGroupAriaLabel: '調べる',
  /** 道具のまとまりの名前（`tools.ts` の `TOOL_GROUPS`）。 */
  toolGroupSelect: '選択',
  toolGroupDraw: '描画',
  toolGroupShape: '形の編集',
  toolGroupRelate: '関係の変更',
  /** 道具ボタンの吹き出しに打鍵を併記する形（設計書 §I.2）。 */
  toolKeyHint: (tip: string, keyLabel: string): string => `${tip}（${keyLabel}）`,
  /**
   * 「閲覧のみ」で灰色になっているツール・メニュー項目の吹き出し（B588）。1 行目に使えない理由と使う方法、
   * 2 行目に元の説明を出す。ツールバーとメニューが同じこの 1 本を引く。
   */
  viewOnlyHint: (tip: string): string =>
    `現在は「閲覧のみ」のため使えません。編集ロックを解除すると使えます。\n${tip}`,
  /** ファイル名の代わりに出す文字（`status-format.ts`）。 */
  unsavedNewProject: '（新規・未保存）',
  destinationUndetermined: '保存先: 未確定',
  restoredFileLabel: (sourceName: string, savedAt: string): string =>
    `${sourceName}（${savedAt} の世代から復旧・保存先は未確定）`,
} as const;

/** 確認中に編集の状況が変わり、保留した操作を取り消した。 */
export const DEFERRED_INTENT_CHANGED = '確認中に編集状態が変わったため、操作を実行しませんでした。もう一度やり直してください。';

/** 確定処理の段の表示。分母があるのは実際に列挙できる区間又は解消する重なりだけ。 */
export const PROCESS_PROGRESS_STRINGS = {
  prepare: '編集内容を作成しています…',
  time: '記録の年代を確認しています…',
  constraints: '編集の制約を確認しています…',
  scope: '対象の地物を絞り込んでいます',
  shapes: '地物の形を生成しています',
  compare: '確定済みの重なりと比較しています',
  overlaps: '重なりを確認しています',
  detect: (action: string): string => `${action}…`,
  /** `pairs` は、その断面で重なりを調べる地物の組の番号と数。 */
  slice: (action: string, current: number, total: number, pairs?: { readonly current: number; readonly total: number }): string =>
    `${action}（断面 ${current}/${total}${pairs === undefined ? '' : `、${pairs.current}/${pairs.total}組`}）…`,
  trim: (round: number, current: number, total: number): string => `重なりを解消しています（${round}巡目 ${current}/${total}件）…`,
  finalCheck: '確定する形の整合性を確認しています…',
  command: '記録の準備をしています…',
  staleSave: '保存中に編集内容などが変わったため、保存しませんでした。もう一度保存してください。',
  staleEdit: '変更を計算している間に編集内容などが変わったため、記録しませんでした。もう一度やり直してください。',
  /** 面と頂点の移動・頂点の削除・存続期間の編集の計算を Esc か［キャンセル］でやめたとき。 */
  cancelledEdit: '計算を中止しました。変更は記録されていません。',
  /** 面と頂点の移動・頂点の削除・存続期間の編集の計算の間に、ほかの操作が来たとき。 */
  busyEdit: '変更の計算中は操作できません。計算が終わるまで待つか、Esc キーで中止してください。',
  staleResolve: '途中で編集内容などが変わったため、記録しませんでした。［キャンセル］で閉じてから、もう一度やり直してください。',
} as const;
