// アプリバーの、開いているファイルと未保存の印の表示。
//
// ウィンドウタイトルにも同じ内容を出す（`status-format.ts` の buildWindowTitle）。タスクバーから
// 選ぶときはタイトルしか見えない。

import { DIRTY_MARK, restoredFileLabel, type RestoredFromLabel } from './status-format';
import { APP_IDENTITY_STRINGS } from './strings';

export interface AppIdentityProps {
  /** 世界名（プロジェクト名）。空なら段ごと出さない。 */
  readonly worldName: string;
  /** 保存先のファイル名（拡張子込み）。null なら「（新規・未保存）」。 */
  readonly fileName: string | null;
  readonly dirty: boolean;
  /**
   * 読み込みは成功したが、保存先を確定できなかった状態。読み込んだファイルが無かったように
   * 見えないよう、「（新規・未保存）」ではなく「保存先: 未確定」と表示する。
   */
  readonly destinationRetracted?: boolean;
  /** 世代から開いて、まだ保存していないとき。 */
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
      {/* 未保存の印。幅は常に確保して印だけを出し入れする。要素ごと出し入れすると幅が変わり、
         上部バーが折り返して地図が動く。 */}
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
