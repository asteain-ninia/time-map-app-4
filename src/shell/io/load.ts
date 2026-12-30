// `.gimoza` のバイト列を読み、中身を検査して返す。読み込みは、どれもここを通る。検査していない
// 中身を返す関数は無い。
//
// 壊れたファイル・版の違い・正しくない中身は、例外にせず、理由と日本語の文を付けて返す。

import {
  isParsed,
  parseManifest,
  PARSE_OUTCOME,
} from '../../domain/persistence/boundary';
import type { LoadResponse } from '../ipc/contract';
import { readTmap } from './tmap';
import { SHELL_IO_STRINGS } from './strings';

/**
 * バイト列を読む。
 * 1. `readTmap` で ZIP から取り出す。
 * 2. `parseManifest` で検査する。古い版の変換はしない。
 * 3. 中身と背景地図の画像を返す。
 */
export function loadTmapBytes(path: string, bytes: Uint8Array): LoadResponse {
  const extracted = readTmap(bytes);
  if (!extracted.ok) {
    // 大きすぎるだけのファイルは、破損扱いにはしない。読む前にサイズ上限で拒否するときと同じ
    // 理由にする。
    const reason = extracted.reason === 'too-large' ? 'read-failed' : 'corrupt';
    return { ok: false, reason, message: extracted.message };
  }

  const parsed = parseManifest(extracted.contents.manifest);
  if (!isParsed(parsed)) {
    // 検査に通らなければ `invalid` にする。版の違いと正しくない中身を画面で区別して表示できるよう、
    // 検査の結果も渡す。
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
