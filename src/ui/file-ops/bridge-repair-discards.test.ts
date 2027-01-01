// 修復の結果の知らせ（`reportRepairOutcome`。直した件数・捨てた記録の件数・そのまま残した件数）が、
// **本物の `buildFileCommandPorts` を通って宿主まで届く**ことを固定する（統合ブランチの継ぎ目の検証 2-1）。
//
// 本体（増分 7）では口が宿主（`FileOpsController`）と `FileCommandPorts` にだけあり、間の
// `FileOpsHost` の型と `buildFileCommandPorts` の写しに無かったので、知らせは一度も出ていなかった。
// `file-commands.test.ts` などは `FileCommandPorts` を直接組んで口を差すので、間の写しの漏れは
// 見えない。ここでは宿主の模型を `buildFileCommandPorts` に渡し、本物の `dropLoadCommand`・
// `openBackupCommand` を通す。形は「同じ年で中身が食い違う」（`repair-orphan-materialize.test.ts`）
// と同じで、既定の修復（各地物に自分の年表を作って残す）が古い記録を 1 件捨てる。

import { describe, expect, it, vi } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { withAttributes } from '../../domain/feature';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { serialize, type DomainProject } from '../../domain/persistence/index';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { buildFileCommandPorts, type FileOpsHost } from './bridge';
import { dropLoadCommand, openBackupCommand } from './file-commands';
import { buildRepairRows, defaultRepairChoices } from './repair-flow';
import { REPAIR_STRINGS, type RepairSummary } from './strings';

const CAL = getCalendar('gregorian');

/** 既定の修復で「捨てた記録 1 件」になる形。 */
function brokenProject(): DomainProject {
  const c1000 = leafTile('c', 0, 0, 10, 10, 'O');
  const d1000 = leafTile('d', 10, 0, 10, 10, 'O');
  const c1200 = leafTile('c', 0, 0, 10, 10);
  const own = withAttributes(c1200.feature, createBasicAttributes('別の名前', 0, 1));
  const histories: FeatureHistory[] = [
    {
      featureId: fid('O'),
      series: {
        entries: [
          {
            anchor: anchorOf('O-1000', [c1000.feature, d1000.feature], [
              ...c1000.vertices,
              ...d1000.vertices,
            ]),
            start: timePointYear(1000),
            end: null,
            secondary: false,
          },
        ],
      },
    },
    {
      featureId: fid('c'),
      series: {
        entries: [
          { anchor: anchorOf('c-1200', [own], c1200.vertices), start: timePointYear(1200), end: null, secondary: false },
        ],
      },
    },
  ];
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}

function okLoad(project: DomainProject, path: string) {
  return {
    ok: true as const,
    path,
    manifest: serialize(project),
    baseMapImage: new Uint8Array(),
  };
}

function makeHost() {
  const order: string[] = [];
  const reportRepairOutcome = vi.fn((summary: RepairSummary) => {
    order.push(`repaired:${String(summary.repaired)}:${String(summary.discarded)}:${String(summary.kept)}`);
  });
  const reflectProject = vi.fn((_p: DomainProject, path: string, info?: { repaired: boolean }) => {
    order.push(`reflect:${path}:${String(info?.repaired)}`);
  });
  const api = {
    save: vi.fn(async () => ({ ok: true as const, path: 'cur.gimoza' })),
    saveAs: vi.fn(async () => ({ ok: true as const, path: 'cur.gimoza' })),
    load: vi.fn(async () => okLoad(brokenProject(), 'a.gimoza')),
    loadDropped: vi.fn(async (p: string) => okLoad(brokenProject(), p)),
    listBackups: vi.fn(async () => ({ basis: 'file', sourceName: 'a.gimoza', entries: [] })),
    openBackup: vi.fn(async (id: string) => okLoad(brokenProject(), `backup/${id}`)),
    endBackupChoice: vi.fn(async () => undefined),
  };
  const host = {
    api,
    buildSaveRequest: () => ({
      manifest: serialize(brokenProject()),
      baseMapImage: new Uint8Array(),
    }),
    needsSaveAs: () => false,
    onSaved: () => undefined,
    isDirty: () => false,
    promptUnsaved: async () => 'discard' as const,
    // 修復ダイアログは各行の先頭（既定）を選んだ状態から始まる（増分 8D）。そのまま押す。
    promptRepair: async (report: Parameters<FileOpsHost['promptRepair']>[0]) =>
      defaultRepairChoices(buildRepairRows(report)),
    reflectProject,
    notify: () => undefined,
    reportRepairOutcome,
    saveWithOverwriteConfirm: async () => ({ kind: 'cancelled' as const }),
    calendar: CAL,
  } as unknown as FileOpsHost;
  return { host, order, reportRepairOutcome };
}

describe('修復の結果の件数は、buildFileCommandPorts を通って宿主へ届く', () => {
  it('D&D で開いて既定の修復が 1 件直して 1 件捨てたら、反映のあとで 1 回だけ知らせる', async () => {
    const { host, order, reportRepairOutcome } = makeHost();
    await dropLoadCommand(buildFileCommandPorts(host), 'a.gimoza');
    expect(reportRepairOutcome).toHaveBeenCalledTimes(1);
    expect(reportRepairOutcome).toHaveBeenCalledWith({ repaired: 1, discarded: 1, kept: 0 });
    // 反映が状態行を消すので、知らせは反映のあと。
    expect(order).toEqual(['reflect:a.gimoza:true', 'repaired:1:1:0']);
  });

  it('「バックアップから開く」で壊れた世代を開いても同じく知らせる', async () => {
    const { host, order, reportRepairOutcome } = makeHost();
    await openBackupCommand(buildFileCommandPorts(host), async () => 'g1');
    expect(reportRepairOutcome).toHaveBeenCalledWith({ repaired: 1, discarded: 1, kept: 0 });
    expect(order).toEqual(['reflect:backup/g1:true', 'repaired:1:1:0']);
  });

  it('宿主が口を持たなければ、ports にも口を作らない（省略できる口のまま）', () => {
    const { host } = makeHost();
    const { reportRepairOutcome: _omit, ...rest } = host as FileOpsHost & {
      reportRepairOutcome?: unknown;
    };
    void _omit;
    expect('reportRepairOutcome' in buildFileCommandPorts(rest as FileOpsHost)).toBe(false);
  });
});

describe('修復して読み込んだ後の文（B470）', () => {
  it('修復した件数・捨てた件数・残した件数を、ある分だけ言う', () => {
    const loaded = REPAIR_STRINGS.loaded;
    expect(loaded({ repaired: 3, discarded: 0, kept: 0 })).toBe('不整合 3 件を修復して読み込みました。');
    expect(loaded({ repaired: 0, discarded: 0, kept: 2 })).toMatch(/^読み込みました。変更せずに残した記録 2 件は、/);
    expect(loaded({ repaired: 2, discarded: 1, kept: 1 })).toMatch(
      /^不整合 2 件を修復して読み込みました。同じ年に別の記録があった古い記録 1 件は、.*変更せずに残した記録 1 件は、/,
    );
  });
});
