// 実データの探索（inc2〜7）が見つけた事象の集め方。

export interface Finding {
  readonly tag: string;
  readonly detail: string;
}

export function makeRecorder(): { record: (tag: string, detail: string) => void; findings: Finding[] } {
  const findings: Finding[] = [];
  return { record: (tag, detail) => findings.push({ tag, detail }), findings };
}

/** [異常] の行だけを取り出し、既知の一覧（前方一致）に無いものを返す。 */
export function unexpectedAnomalies(observations: readonly string[], known: readonly string[]): readonly string[] {
  return observations.filter((o) => o.startsWith('[異常]') && !known.some((k) => o.startsWith(k)));
}
