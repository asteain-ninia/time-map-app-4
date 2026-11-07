// UI layer (U20 / shell): アプリバーの素性表示（設計書 §H.6）。
//
// **どのファイルを開いているのか、未保存かどうかが常に見える**ようにする。これまでは
// どちらも画面のどこにも出ていなかった（未保存の表示は診断ダイアログの中だけ）のに、
// Ctrl+S は確認なく読み込み元を上書きしていた（V12）。フル版と間引き版の実データを
// 取り違える事故はここから起きる。
//
// ウィンドウタイトルにも同じ 3 つを出す（`status-format.ts` の buildWindowTitle）。
// 画面の中と外で同じことを言うのは重複ではない — タスクバーやウィンドウ一覧から選ぶときは
// タイトルしか見えず、作業中は画面しか見ていないからである。
//
// §7.4-2 が非目標としているのは「**メインマップ上への**常時表示」だけなので、アプリバーの
// 行とウィンドウタイトルは要件の文言に触れずに済む（AUDIT-DROPPED-REQUIREMENTS 自身が
// 推奨している置き場所）。

import { DIRTY_MARK, restoredFileLabel, type RestoredFromLabel } from './status-format';
import { APP_IDENTITY_STRINGS } from './strings';

export interface AppIdentityProps {
  /** 世界名（プロジェクト名）。空なら段ごと出さない。 */
  readonly worldName: string;
  /** 保存先のファイル名（拡張子込み）。null なら「（未保存の新規）」。 */
  readonly fileName: string | null;
  readonly dirty: boolean;
  /**
   * 保存先を **取り下げた** 状態か。読み込みは成功したのに保存先の確定に失敗したときだけ
   * 真になる。このとき「（未保存の新規）」と出すと、読み込んだはずのファイルが無かった
   * ことにされたように見えるので、「保存先: 未確定」と出す。
   */
  readonly destinationRetracted?: boolean;
  /**
   * 世代から開いて、まだどこにも保存していないとき（増分 8D / 設計書 §E.1 の V14 の規則 ①）。
   * ファイル名の代わりに「〈元の名前〉（…の世代から復旧・保存先は未確定）」と出す。
   */
  readonly restoredFrom?: RestoredFromLabel | null;
}

export function AppIdentity(props: AppIdentityProps): JSX.Element {
  const world = props.worldName.trim();
  const restored = props.restoredFrom ?? null;
  const fileText =
    props.fileName ??
    (restored !== null
      ? restoredFileLabel(restored)
      : props.destinationRetracted === true
        ? APP_IDENTITY_STRINGS.destinationUndetermined
        : APP_IDENTITY_STRINGS.unsavedNew);
  return (
    <div
      className="app-identity"
      aria-label={APP_IDENTITY_STRINGS.ariaLabel}
      data-testid="app-identity"
    >
      {world.length > 0 && (
        <span className="app-identity__world" data-testid="app-identity-world" title={world}>
          {world}
        </span>
      )}
      <span
        className="app-identity__file"
        data-testid="app-identity-file"
        title={fileText}
        data-restored={props.fileName === null && restored !== null ? 'true' : undefined}
      >
        {fileText}
      </span>
      {/* 未保存の印。**枠は常に確保し、印だけを出し入れする**（B1）。以前は要素ごと
          出し入れしていたので、印が付いた瞬間に素性表示の占有幅が広がり、上部バーの
          折り返し段数が 1 つ増えて **地図が 34px 飛んだ**（窓幅 1340 / 1500 で実測）。
          K-3 は「帯の中身が変わっても地図がずれない」なので、幅そのものを中身から
          切り離す。読み上げと E2E から見えなくするため、印が無いときは
          `aria-hidden` と `data-dirty="false"` を付ける（要素は在るが「無い」と読む）。 */}
      <span
        className="app-identity__dirty"
        data-testid="app-identity-dirty-slot"
        data-dirty={props.dirty ? 'true' : 'false'}
        {...(props.dirty
          ? { title: APP_IDENTITY_STRINGS.dirtyTitle, 'aria-label': APP_IDENTITY_STRINGS.dirtyTitle }
          : { 'aria-hidden': true })}
      >
        {props.dirty && (
          <span data-testid="app-identity-dirty">{DIRTY_MARK}</span>
        )}
      </span>
    </div>
  );
}
