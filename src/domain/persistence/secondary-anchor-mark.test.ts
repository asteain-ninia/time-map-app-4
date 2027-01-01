// 二次錨の印（`AnchorEntry.secondary`）の保存・読み込み・等しさ（B1520）。
// 印は二次錨のときだけ `secondary: true` と書き、歴史の錨には欄ごと書かない。欄の無い記録は歴史の錨として読む。

import { describe, expect, it } from 'vitest';

import { withEntrySecondary, type AnchorEntry } from '../anchor-series';
import { savedContentHash } from '../../test-support/saved-content-hash';
import { PARSE_OUTCOME, parseManifest } from './boundary';
import { richValidProject } from './fixtures';
import { deserialize, manifestToProject, projectsEqual, serialize, type DomainProject } from './serialize';

/** `historyIndex` 番目の系列の `entryIndex` 番目の記録だけを `change` で替えたプロジェクト。 */
function withEntry(project: DomainProject, historyIndex: number, entryIndex: number, change: (entry: AnchorEntry) => AnchorEntry): DomainProject {
  return {
    ...project,
    histories: project.histories.map((h, i) => i !== historyIndex ? h : {
      featureId: h.featureId,
      series: { entries: h.series.entries.map((e, k) => (k === entryIndex ? change(e) : e)) },
    }),
  };
}
const marked = (): DomainProject => withEntry(richValidProject(), 0, 1, (e) => withEntrySecondary(e, true));
const marks = (project: DomainProject): boolean[][] => project.histories.map((h) => h.series.entries.map((e) => e.secondary));
/** 保存した文字列を読み直した値。 */
const saved = (project: DomainProject): unknown => JSON.parse(JSON.stringify(serialize(project)));
type SavedEntry = Record<string, unknown>;
const savedEntries = (manifest: unknown): SavedEntry[][] =>
  (manifest as { histories: { entries: SavedEntry[] }[] }).histories.map((h) => h.entries);
/** 保存した値の、最初の系列の 2 本目の記録に欄を足して読む。 */
function readWith(extra: Record<string, unknown>): ReturnType<typeof parseManifest> {
  const manifest = saved(richValidProject());
  Object.assign(savedEntries(manifest)[0]![1]!, extra);
  return parseManifest(manifest);
}

describe('二次錨の印の保存と読み込み', () => {
  it('見本には、記録が 2 本ある系列がある', () => {
    expect(richValidProject().histories[0]!.series.entries.length).toBeGreaterThanOrEqual(2);
    expect(marks(richValidProject()).flat()).not.toContain(true);
  });

  it('二次錨の記録だけに secondary: true を書き、読み直すと同じ記録に印が残る', () => {
    const project = marked();
    const manifest = saved(project);
    expect(savedEntries(manifest).map((entries) => entries.map((e) => e['secondary']))).toEqual(
      marks(project).map((row) => row.map((m) => (m ? true : undefined))),
    );
    const parsed = parseManifest(manifest);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(JSON.stringify(parsed));
    const reopened = manifestToProject(parsed.manifest);
    expect(marks(reopened)).toEqual(marks(project));
    expect(marks(reopened).flat().filter(Boolean)).toHaveLength(1);
    expect(projectsEqual(reopened, project)).toBe(true);
    expect(projectsEqual(deserialize(serialize(project)), project)).toBe(true);
  });

  it('二次錨の無いプロジェクトの保存内容には、欄が出ない', () => {
    expect(JSON.stringify(serialize(richValidProject()))).not.toContain('secondary');
  });

  it('欄の無い記録は、歴史の錨として読む', () => {
    const parsed = parseManifest(saved(richValidProject()));
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(JSON.stringify(parsed));
    expect(marks(manifestToProject(parsed.manifest)).flat()).not.toContain(true);
  });

  it.each([
    ['偽', { secondary: false }],
    ['数', { secondary: 1 }],
    ['文字列', { secondary: 'true' }],
    ['null', { secondary: null }],
    ['知らない欄', { secondery: true }],
  ])('印の欄が %s の保存内容は断る', (_name, extra) => {
    expect(readWith(extra).outcome).toBe(PARSE_OUTCOME.Invalid);
  });

  it('正しい印の欄は受け取る（断る検査が、欄を足しただけで落ちていないこと）', () => {
    expect(readWith({ secondary: true }).outcome).toBe(PARSE_OUTCOME.Ok);
  });
});

describe('印だけが違う記録は、同じとみなさない', () => {
  it('projectsEqual と保存内容の照合値が、印の違いを見る', () => {
    const [plain, other] = [richValidProject(), marked()];
    expect(projectsEqual(plain, other)).toBe(false);
    expect(projectsEqual(other, plain)).toBe(false);
    expect(projectsEqual(other, marked())).toBe(true);
    expect(savedContentHash(other)).not.toBe(savedContentHash(plain));
    expect(savedContentHash(other)).toBe(savedContentHash(marked()));
  });
});
