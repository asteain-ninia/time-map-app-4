// B660: 普通の輪と記録されたまま、極を囲んで世界を一周する輪を、開いた後に地物の名前と年つきで 1 回知らせる。読み込みは止めず、記録は変えない。
import { expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { history } from '../../domain/deletion/fixtures';
import { createLeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { serialize, type DomainProject } from '../../domain/persistence';
import { createShape, createTerritoryRing, type PoleSide } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex } from '../../domain/vertex';
import { buildFileCommandPorts, type FileOpsHost } from './bridge';
import { dropLoadCommand, openBackupCommand, openCommand } from './file-commands';
import { REPAIR_STRINGS } from './strings';

type Points = readonly (readonly [number, number])[];
const CIRCLING: Points = [[-150, -70], [-90, -65], [-30, -72], [30, -68], [90, -75], [150, -66]];
const FOLD: Points = [[0, 0], [20, 0], [20, 2], [20, 19], [20, 18], [20, 20], [0, 20]];
const SQUARE: Points = [[40, 0], [60, 0], [60, 20], [40, 20]];

function entry(id: string, name: string, year: number, points: Points, circlingSide?: PoleSide) {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`${id}:${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 1),
    createColorInfo(true, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id), undefined, circlingSide)]),
  );
  return history(id, [{ year, features: [feature], vertices }]);
}

function setup(histories: DomainProject['histories']) {
  const project: DomainProject = { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
  const order: string[] = [];
  const load = async (path: string) => ({ ok: true as const, path, manifest: serialize(project), baseMapImage: new Uint8Array() });
  const reflectProject = vi.fn((p: DomainProject, path: string) => {
    expect(p.histories).toEqual(project.histories);
    order.push(`reflect:${path}`);
  });
  const reportWorldCirclingRings = vi.fn(() => order.push('circling'));
  const reportBrokenTerritoryRings = vi.fn((n: number) => order.push(`broken:${String(n)}`));
  const promptRepair = vi.fn(async () => null);
  const host = {
    api: {
      save: vi.fn(async () => ({ ok: true as const, path: 'cur.gimoza' })),
      saveAs: vi.fn(async () => ({ ok: true as const, path: 'cur.gimoza' })),
      load: () => load('open.gimoza'),
      loadDropped: (p: string) => load(p),
      listBackups: async () => ({ basis: 'file', sourceName: 'a.gimoza', entries: [] }),
      openBackup: (id: string) => load(`backup/${id}`),
      endBackupChoice: async () => undefined,
    },
    buildSaveRequest: () => ({ manifest: serialize(project), baseMapImage: new Uint8Array() }),
    needsSaveAs: () => false, onSaved: () => undefined, isDirty: () => false,
    promptUnsaved: async () => 'discard' as const, promptRepair, reflectProject,
    reportWorldCirclingRings, reportBrokenTerritoryRings,
    notify: vi.fn(), saveWithOverwriteConfirm: async () => ({ kind: 'cancelled' as const }), calendar: CAL,
  } as unknown as FileOpsHost;
  return { host, order, promptRepair, reportWorldCirclingRings, reportBrokenTerritoryRings };
}

it.each(['menu', 'drop', 'backup'] as const)('%s: 反映のあとに 1 回、地物の名前と年を渡す。修復の確認は出さない', async (route) => {
  const { host, order, promptRepair, reportWorldCirclingRings, reportBrokenTerritoryRings } = setup([
    entry('A', '南極大陸', 1900, CIRCLING),
    entry('S', '四角', 1000, SQUARE),
  ]);
  const ports = buildFileCommandPorts(host);
  const path = route === 'menu' ? 'open.gimoza' : route === 'drop' ? 'drop.gimoza' : 'backup/g1';
  if (route === 'menu') await openCommand(ports);
  if (route === 'drop') await dropLoadCommand(ports, path);
  if (route === 'backup') await openBackupCommand(ports, async () => 'g1');
  expect(order).toEqual([`reflect:${path}`, 'circling']);
  expect(promptRepair).not.toHaveBeenCalled();
  expect(reportBrokenTerritoryRings).not.toHaveBeenCalled();
  expect(reportWorldCirclingRings).toHaveBeenCalledOnce();
  expect(reportWorldCirclingRings).toHaveBeenCalledWith([{ featureName: '南極大陸', at: timePointYear(1900) }]);
});

it('壊れた領土の輪郭とは別々に数えて知らせる', async () => {
  const { host, reportWorldCirclingRings, reportBrokenTerritoryRings } = setup([
    entry('A', '南極大陸', 1900, CIRCLING),
    entry('B', '折り返し', 1000, FOLD),
  ]);
  await openCommand(buildFileCommandPorts(host));
  expect(reportBrokenTerritoryRings).toHaveBeenCalledWith(1);
  expect(reportWorldCirclingRings).toHaveBeenCalledWith([{ featureName: '南極大陸', at: timePointYear(1900) }]);
});

it('一周する輪が無いか、一周と記録されていれば知らせない', async () => {
  const { host, reportWorldCirclingRings } = setup([
    entry('S', '四角', 1000, SQUARE),
    entry('A', '南極大陸', 1900, CIRCLING, 'south'),
  ]);
  await openCommand(buildFileCommandPorts(host));
  expect(reportWorldCirclingRings).not.toHaveBeenCalled();
});

it('知らせの文は、件数と、地物の名前と年を言う。4 件目からは件数にまとめる', () => {
  const shape = (name: string, year: string) => REPAIR_STRINGS.worldCirclingRingShape(name, year);
  expect(REPAIR_STRINGS.worldCirclingRings([shape('南極大陸', '1900年')])).toBe(
    '世界を一周する領土の輪郭 1 件をそのまま残しました（「南極大陸」の1900年の形）。塗りと面積を正しく表示できないため、面のツールで描き直してください。極を含む面は、地図の上下端まで広げずに、世界を一周する輪郭のまま描けます。',
  );
  expect(REPAIR_STRINGS.worldCirclingRings([shape('甲', '1年'), shape('乙', '2年'), shape('', '3年'), shape('丁', '4年'), shape('戊', '5年')])).toBe(
    '世界を一周する領土の輪郭 5 件をそのまま残しました（「甲」の1年の形、「乙」の2年の形、名前のない地物の3年の形、ほか 2 件）。塗りと面積を正しく表示できないため、面のツールで描き直してください。極を含む面は、地図の上下端まで広げずに、世界を一周する輪郭のまま描けます。',
  );
});
