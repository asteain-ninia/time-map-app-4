// メインプロセスの応答 `LoadResponse` を、読み込みの流れが使う {@link LoadTransport} に直す。
//
// - 開けたとき: 検査済みの `manifest` を `ParseResult` に包む。
// - 開けなかったとき: `invalid` は、理由の分かる `parse` を持ったまま渡す。版が違う・中身が
//   正しくない、などを言い分けるため。

import { PARSE_OUTCOME } from '../../domain/persistence/index';
import type { LoadResponse } from '../../shell/ipc/contract';

import { LOAD_TRANSPORT_REASON, type LoadTransport } from './load-flow';

/**
 * {@link LoadResponse} を {@link LoadTransport} に直す。理由の種類が増えると、ここで型検査が
 * 止まる。
 */
export function loadTransportFrom(response: LoadResponse): LoadTransport {
  if (response.ok) {
    // `manifest` はメインプロセスが検査済み。
    return {
      ok: true,
      path: response.path,
      parse: { outcome: PARSE_OUTCOME.Ok, manifest: response.manifest },
    };
  }

  if (response.reason === 'cancelled') return { ok: false, reason: LOAD_TRANSPORT_REASON.Cancelled };

  const file = response.file === undefined ? {} : { file: response.file };
  switch (response.reason) {
    case 'read-failed':
      return {
        ok: false,
        reason: LOAD_TRANSPORT_REASON.ReadFailed,
        message: response.message,
        ...file,
      };
    case 'corrupt':
      return {
        ok: false,
        reason: LOAD_TRANSPORT_REASON.Corrupt,
        message: response.message,
        ...file,
      };
    case 'invalid':
      // `parse` が無ければ、中身が正しくないものとして断る。
      return {
        ok: false,
        reason: LOAD_TRANSPORT_REASON.Invalid,
        message: response.message,
        ...file,
        parse:
          response.parse ??
          {
            outcome: PARSE_OUTCOME.Invalid,
            issues: [],
            message: response.message,
          },
      };
  }
}
