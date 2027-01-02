---
paths:
  - "src/domain/persistence/**"
  - "src/shell/**"
  - "src/domain/geo/**"
  - "src/ui/state/**"
  - "src/ui/settings/**"
  - "src/ui/file-ops/**"
---

# 保存・読み込み・本体プロセスの教訓

番号は変えない。コードや文書が「開発ガイド §5.N」として参照している。

文言の表の規則は `lessons-ui.md` の §5.99 を見る（中核と本体プロセスの表も対象。`○○-messages.ts` と `○○-strings.ts` は何も読み込まない）。

### 5.22 確定まで共有データを破壊的に更新しない
- 正しい道: 検証用の仮データで成功を確認してから共有キャッシュ/共有データへ反映し、失敗時は追加した要素をすべてロールバックする。永続化は一時ファイルに書いてから置き換え、バックアップは新しい写しが確定してから古いものを削除する。
- 誤った道の兆候: 確認ダイアログの前に中身を変えている（やめても元に戻らない）。先に古いものを削除してから新しいものを作っている。永続化の失敗でキャッシュが不整合な状態になる。
- 確かめ方: `src/shell/io/atomic.test.ts`、`src/shell/io/backup.test.ts`、`src/domain/basemap/format.test.ts`、`e2e/delete-confirm.spec.ts`（やめたら 1 件も削除されない）。

### 5.31 永続化の読み書き・検証・移行・往復テストを同期する
- 正しい道: 読み（deserialize）・書き（serialize）・検証（validation）・往復テストは同じ変更単位で同期する。外部入力は `parseManifest` の境界を通す。移行の分岐はまだ無く、版の合わないファイルは拒否する（`schema.ts`、`boundary.ts`）ので、移行を追加するならこれも同じ単位に入れる。
- 誤った道の兆候: 片側だけ変えた「保存はできるが次に開けない」経路。型チェックでも実行時テストでも検出されない。フィールドを optional 化・撤去・固定値化するのに再保存往復テストが無い。
- 確かめ方: `src/domain/persistence/round-trip.test.ts`、`src/domain/persistence/schema.test.ts`、`src/domain/persistence/pre-save.test.ts`、`src/domain/persistence/lint-boundary.test.ts`、`eslint.config.js` の `persistenceBoundary`（`deserialize` の直接 import 禁止）。

### 5.33 層をまたぐ API 契約は両側テストで固定する
- 正しい道: 呼び出し側・公開側・受信側のチャネル名/関数名は、共有型（`src/shell/ipc/contract.ts`）・型付きラッパー・両側の単体テストで固定する。API 名変更時は全層とテストを同じ変更単位で更新し、旧名が残っていないか検索する。
- 誤った道の兆候: チャネル名や関数名を各層に文字列で書いている（文字列の偶然一致）。除外リストをテストに直書きしている（契約 1 か所で宣言する）。
- 確かめ方: `src/shell/preload/preload.test.ts`、`src/shell/ipc/e2e-harness.test.ts`、`src/render/map-renderer.contract.test.ts`、`src/domain/selection/contracts.test.ts`。

### 5.36 プロジェクト設定とアプリ全体設定の境界を先に定義する
- 正しい道: プロジェクト固有設定とアプリ全体設定の境界を先に定義し、保存先と反映先を一貫させる。新規プロジェクト開始時は、表示中データに加えて、保存先パス・メタデータ・バックアップ対象も同じ新規開始の処理で初期化する（`FileOpsController.tsx` の `initialiseNewProject`。保存先の文脈は `buildNewProjectContext`）。未保存のフラグは保存文脈に入れずストア（`projectDirty`）が保持し、読み込み・新規作成の反映（`reflectLoadedProject`）で表示中データの差し替えと同じ書き込みで更新する（通常は下ろす。世代から開いて修復した中身はどのファイルにも無いため立てる）。第 3 の区分「セッション限りの見え方」も用意する。`gridVisibleOverride` のようにセッション用の上書きを別に持ち（`null` = 上書きなし）、参照する際は「上書きがあればそれ、無ければ設定」とする。上書きを書き込む経路は保存も未保存フラグの変更も行わないため、権限の判定は不要である。
- 誤った道の兆候: 「保存したい既定値」と「いまだけ変えたい見え方」が同じ 1 つの鍵に同居している。グリッドの ON/OFF を押すだけで未保存の印が立つ。これに表示専用の制限を掛けると、起動直後は常に読むだけなので、開いて眺めるだけの人が一度もグリッドを非表示にできない。直し方は制限をゆるめることではなく、置き場を分けることである。
- 確かめ方: 設定の鍵を 1 つずつ「これを変えたら保存ファイルが変わるべきか」「読むだけの人が変えたいか」の 2 問で分類し、両方 yes なら鍵を 2 つに割る（「見え方かどうか」だけで分類すると取り違える）。`src/ui/shell/view-only-gate.test.tsx`、`src/ui/map/GridToggleControl.test.tsx`、`src/ui/file-ops/save-context.test.ts`、`src/ui/settings/SettingsDialog.test.tsx`。

### 5.43 粗い点列化を入れる前に、粗さに関係なく成り立たせるべき不変条件を洗い出す
- 正しい道: 点列を粗くする変更では、まず「隣接する 2 点のあいだに暗黙に期待されている上限」（距離・角度・経度差）を列挙し、粗くした後もその上限を保つ処理を同じ変更単位に入れる。例: 普通の輪は 1 辺で経度 180 度以上を渡る形をそのまま記録できない（技術方針 §6.8）ので、書き出す側で中間点を追加する。
- 誤った道の兆候: 間引き・直線の端点だけの採用が「それ自体は正しい改善」として入り、密なサンプリングが偶然満たしていた前提を確かめていない（南緯 90 度を横断する辺は等長サンプリングで何千点にも刻まれて成立していた）。合成した小さな入力だけで往復を確かめている（長い辺が生まれず素通りする）。
- 確かめ方: 保存・読込の往復と整合性チェックを、粗い点列を生む実データに対して実行する。経度差の検査・分割は `src/domain/geo/long-edge.ts` に集約する（`long-edge.test.ts` の `subdivideLongEdges`、`shape-draft.test.ts`）。書き出し側の分割は `../derle-map-visualizer/gimoza.js`。

### 5.48 実データの正準ファイルをアプリで直接開かない — 検証は一時コピーで行う
- 正しい道: 実データを載せる検証（E2E・手動・調査スクリプトを問わず）は、必ず一時ディレクトリへコピーしてから開く。E2E は `launchAppWithProject` にコピーのパスを渡す。
- 誤った道の兆候: `derle-import/*.gimoza` をそのまま開く手順（アプリは読み込みが確定した通常のファイルを保存先にするので、保存・自動保存・修復の適用が正準ファイルを上書きしうる）。正準ファイルの隣に `*.gimoza.bak.*` が新しく作成されている。
- 確かめ方: `e2e/real-data.spec.ts`・`e2e/real-data-anchor.spec.ts` が正準ファイルのサイズと更新時刻の不変を確かめる（実データが無ければ skip）。`scripts/measure-snap-tolerance.ts` は derle-import の直接指定を例外で拒否する。`CLAUDE.md` にも同じ規則がある。

### 5.66 オフスクリーンで描いていても、`show()` を呼べばウィンドウは前面に出る
- 正しい道: オフスクリーンにする条件とウィンドウを表示する条件を同じ 1 つの述語から導く（`src/shell/main/headless-window.ts` の `isHeadlessRun` と `windowRevealAction`。フラグは `E2E_TEST`／`SMOKE_TEST`／`E2E_OFFSCREEN`）。`show: false` のまま維持すれば前面に出ない。
- 誤った道の兆候: 起動モードのフラグで描画方法だけを分岐させ、`ready-to-show` → `show()` を無条件に呼んでいる（OS のフォーカスまで奪うため、E2E の複数起動が利用者の PC 作業を妨げた）。「テストが成功しているから問題ない」と判断している（占有の副作用はテストの成否に現れない）。音・通知・タスクバー表示・最前面固定・スクリーンセーバ抑止のような「テストのときだけ静かにする」設定も同じ型である。
- 確かめ方: `src/shell/main/headless-window.test.ts`（表示とオフスクリーンが食い違わないこと）。占有の実測は、`scripts/measure-foreground.ps1`（`GetForegroundWindow` → `GetWindowThreadProcessId` を読む）をテストと並行して実行し、前面が electron に変わった回数を数える（前面へ出ないこと）。

### 5.82 「この PC の覚え書き」は書類の中に置かない ―― 置き場を分けたら、画面へも映す
- 正しい道: 「今後表示しない」の類はアプリ側の保存先（`userData` の JSON ファイル 1 つ。`src/shell/io/app-prefs.ts`）へ保存し、画面の設定欄にも反映する。反映する際は、「利用者が変更した」のか「読み込みで既定へ戻った」のかを `lastSettingsChange` で区別する（`src/ui/state/store.ts`・`src/ui/settings/app-settings-sync.ts`）。
- 誤った道の兆候: 書類（プロジェクトファイル）の設定にだけ書き込む（起動直後の新規の書類では保存先が無く、押しても次の起動で再び表示される）。設定欄は「表示する」なのに表示されない。書類を開くたびに覚え書きが元へ戻る。
- 確かめ方: アプリを 2 回起動する E2E（1 回目で押して閉じ、2 回目で表示されないことを確認する）。`e2e/inc6-rail.spec.ts`、`src/shell/io/app-prefs.test.ts`。
