// UI（地図）: Canvas の再合成が必要になるセッション状態の変更対象を定義する。
//
// このファイルがある理由（教訓 5.35 / 5.7: 結線漏れの再発防止）。
// Canvas は React の描画経路の外でセッションストアを購読し（技術方針 2.3 / 2.5）、
// 描画のたびにホスト側のゲッター（`committedFeatures` / `editHandles` / `gridStyle` など）を
// 読み直す。そのため購読処理には、変化したら次のフレームの見た目が変わる状態値の監視対象が
// 必要になる。以前は構成ルート内に `let prevX` の変数を手作業で並べていたため、
// ゲッターが実際に読む値と 2 回食い違った。
//
// - FR-13 グリッド（spacing / color / opacity / visible）は `gridStyle` が読んでいたのに
//   監視されておらず、他の入力が動くまでパネルでの変更が画面に出なかった。
// - FR-80/82 頂点選択（`selection.vertexIds` / `transient`）は `editHandles` が読んでいたのに
//   監視されていなかった。頂点を選択しても `activeFeature` は変わらない（U22 リデューサーの
//   `HIT_KIND.Vertex` 分岐は意図的に変更せず、FR-82 には独立した「頂点選択コンテキスト地物」
//   状態がある）。そのため既にアクティブな地物の上では監視値がすべて同じままになり、
//   早期リターンして再描画されず、他の入力が動くまで選択リングが表示されなかった。
//
// 変数を足すのではなく、監視対象を 1 つの純粋関数にまとめて単体テストで検証する構造にした。
// 規約は「ホスト側のゲッターが読む値はすべてここに含める」の 1 点である。
// 構成ルートのマウントには実物の Canvas が必要なため、純粋関数にしておくことで初めて回帰テストが
// 可能になる。
//
// 比較規則は参照の同一性（`===`）である。ストアは各スライスを丸ごと差し替えて内部を直接
// 書き換えないため（`state/store.ts` の参照安定性に関する注釈を参照）、参照の一致は値の一致を
// 意味する。スカラー値は値で比較する。値は同じで参照だけが新しいスライスでは、
// 冪等な再合成が 1 回余計に走るだけで、描画が抜けることはない。
//
// 純粋性: 読み取りのみを行い、呼び出しごとに新しい配列を 1 つ割り当てる。

/** 監視に必要な U22 選択状態の値（構造的スライス。教訓 5.34 契約越し）。 */
export interface RedrawWatchSelection {
  readonly activeFeature: unknown;
  readonly vertexIds: unknown;
  readonly vertexOwner: unknown;
  readonly transient: unknown;
}

/**
 * Canvas の再描画判定が参照するセッション状態のスライス。
 * ストア全体無しでテストでき、無関係な状態に暗黙に依存しないよう構造的スライスにしている
 * （教訓 5.34）。このモジュールは値を比較するだけで解釈しないため、意図的に `unknown`
 * 型にしている。
 */
export interface RedrawWatchInput {
  readonly domain: unknown;
  readonly currentTime: unknown;
  /**
   * U22 の選択状態全体（FR-79 / FR-80 / FR-82）。`activeFeature` だけでなく丸ごと監視する。
   * `editHandles` は頂点集合・所有者・一時状態を読んでおり、これらはアクティブ地物が変わらなくても
   * 変化するためである。全体を監視しておけば、将来ほかの選択フィールドを読むゲッターを追加しても
   * 安全である。
   */
  readonly selection: RedrawWatchSelection;
  /** `selection.activeFeature` の写し。複数のゲッターが参照するため明示的に残している。 */
  readonly activeFeature: unknown;
  readonly mode: unknown;
  /** HB3-6/18: 専用オーバーレイ系ツール中は編集ハンドルを描かないため、ツールも監視する。 */
  readonly activeTool: unknown;
  readonly displayControl: unknown;
  /** FR-13 / K-6: グリッド表示のセッション限り上書き。上部バーのトグルが書き込む。 */
  readonly gridVisibleOverride: unknown;
  /** 増分 8E（G-12）: 赤道・0 度・180 度の強調表示。`gridStyle` が読む。 */
  readonly gridEmphasisVisible: unknown;
  /** FR-113 表示フィルタ（種別 / 深度 / 個別非表示 / 不透明度）。 */
  readonly filter: unknown;
  readonly projectSettings: {
    readonly areaLabelOccupancyThreshold: unknown;
    readonly gridSpacingDeg: unknown;
    readonly gridColor: unknown;
    readonly gridOpacity: unknown;
    readonly gridVisible: unknown;
  };
  readonly appSettings: {
    /**
     * FR-110 表示上限。`editHandles` がハンドル処理全体の実行可否をこの値で判定する（即時反映）。
     */
    readonly vertexMarkerCap: unknown;
    /** 面情報の名前を土地の形に合わせて大きく描くか（FR-86 / FR-110）。 */
    readonly fitNamesToArea: unknown;
  };
}

/**
 * ある状態に対する監視対象値の配列を固定順で返す。再合成が必要かどうかは、2 つの配列を
 * {@link redrawWatchChanged} で比較して判定する。
 *
 * 不変条件（このモジュールが守る規約）: Canvas のホスト側ゲッターが読む値はすべてこの配列に含める。
 * ここに追加せずにゲッターからの読み取りだけを増やすと、利用者の変更が画面に反映されない FR-13 /
 * FR-80 と同じ種類の不具合が再発する。
 */
export function redrawWatch(s: RedrawWatchInput): readonly unknown[] {
  return [
    s.domain,
    s.currentTime,
    s.selection,
    s.activeFeature,
    s.mode,
    s.activeTool,
    s.displayControl,
    s.gridVisibleOverride,
    s.gridEmphasisVisible,
    s.filter,
    s.projectSettings.areaLabelOccupancyThreshold,
    s.projectSettings.gridSpacingDeg,
    s.projectSettings.gridColor,
    s.projectSettings.gridOpacity,
    s.projectSettings.gridVisible,
    s.appSettings.vertexMarkerCap,
    s.appSettings.fitNamesToArea,
  ];
}

/**
 * いずれかの監視値が同一性比較（`!==`）で変化していれば `true` を返す。
 * 次の再合成結果が変わり得るため、再描画を予約する必要がある。
 * 両方の配列は {@link redrawWatch} が返すため常に同じ固定長である。
 * 長さが食い違った場合は先頭部分だけを比較せず、変化ありとして扱う（教訓 5.18: 値の欠落で異常
 * 終了させない）。
 */
export function redrawWatchChanged(
  prev: readonly unknown[],
  next: readonly unknown[],
): boolean {
  if (prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}
