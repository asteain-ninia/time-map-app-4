// U15: 読み込みアダプター。`.gimoza` のバイト列を読み取り、展開したうえで必ず Zod 解析の
// 境界を通して型付きの結果を返す（R8 / FR-104 / FR-116 / 受け入れ基準5）。
//
// ファイルのバイト列からドメイン用の manifest を作る唯一の経路であり、検証を省けない。
// `readTmap` が生の manifest を抽出した後、U14 の `parseManifest`（唯一の Zod 境界）に渡す。
// 未検証の manifest を呼び出し側へ返す公開関数はない。壊れた ZIP、必須エントリの欠落、
// バージョン不一致、スキーマ不一致はすべて、日本語メッセージを添えた `LoadResponse` の拒否として
// 返す（拒否理由は通知と戻り値の両方で返す、教訓 5.26）。これらの想定内の経路では例外を投げない。
//
// バイト列を受け取って動作する純粋関数であり、Electron に依存しない（受け入れ基準7）。
// バイト列を得るダイアログ表示やファイル読み込みは IPC ハンドラ側で行い、この関数にはバイト列と解決
// 済みパスだけを渡す。

import {
  isParsed,
  parseManifest,
  PARSE_OUTCOME,
} from '../../domain/persistence/boundary';
import type { LoadResponse } from '../ipc/contract';
import { readTmap } from './tmap';
import { SHELL_IO_STRINGS } from './strings';

/**
 * `.gimoza` のバイト列をデコードして検証し、{@link LoadResponse} を返す。処理順は以下のとおり。
 * - 1. `readTmap` で展開・抽出する。破損、必須エントリ欠落、サイズ超過の場合は拒否する。
 * - 2. `parseManifest`（Zod 境界）で検証する。バージョン不一致またはスキーマ不一致の場合は
 *   拒否する。移行は行わない（仕様 §やらないこと）。
 * - 3. 成功時は型付きの manifest とベースマップ画像を返す。
 */
export function loadTmapBytes(path: string, bytes: Uint8Array): LoadResponse {
  const extracted = readTmap(bytes);
  if (!extracted.ok) {
    // ファイルが大きすぎるだけのときは破損扱いにしない。メインプロセスで読み込み前にサイズで
    // 拒否するときと同じ理由を返す。
    const reason = extracted.reason === 'too-large' ? 'read-failed' : 'corrupt';
    return { ok: false, reason, message: extracted.message };
  }

  const parsed = parseManifest(extracted.contents.manifest);
  if (!isParsed(parsed)) {
    // 成功以外の解析結果をすべて `invalid` の拒否に変換する。
    // UI がバージョン不整合とスキーマ不整合を区別できるよう、構造化された ParseResult と境界層が
    // 返した日本語メッセージを保持する。
    const message =
      parsed.outcome === PARSE_OUTCOME.VersionMissing ||
      parsed.outcome === PARSE_OUTCOME.VersionIncompatible ||
      parsed.outcome === PARSE_OUTCOME.Invalid
        ? parsed.message
        : SHELL_IO_STRINGS.readFailed;
    return { ok: false, reason: 'invalid', message, parse: parsed };
  }

  return {
    ok: true,
    path,
    manifest: parsed.manifest,
    baseMapImage: extracted.contents.baseMapImage,
  };
}
