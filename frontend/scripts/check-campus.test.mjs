// 최신 캠퍼스 → IT관 경로 회귀 검사. node scripts/check-campus.test.mjs
// Node 22.15+/24: 이미 설치된 TypeScript로 TSX를 읽는다. 브라우저 검증을 대체하지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/')) specifier = new URL(`../src/${specifier.slice(2)}`, import.meta.url).href;
    if ((specifier.startsWith('.') || specifier.startsWith('file:')) && !/\.[a-z]+$/i.test(specifier)) {
      const url = new URL(specifier, context.parentURL);
      for (const ext of ['.ts', '.tsx']) if (existsSync(fileURLToPath(`${url}${ext}`))) return next(`${url}${ext}`, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (/\.tsx?$/.test(url) && !url.includes('/node_modules/')) {
      return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
      }).outputText };
    }
    return next(url, context);
  },
});
const { buildingCode, boundedDate, moveHour } = await import('../src/lib/navigation.ts');
const { loadFloors, mockUsage } = await import('../src/itgwan/data.ts');
const { weekSpan, hourIndex } = await import('../src/itgwan/twin.ts');
const { maxRoomKw, indexRooms } = await import('../src/itgwan/analysis.ts');
const { colorOf, levelOf, LEVEL_COLOR, pctColor } = await import('../src/lib/campus-status.ts');
const { default: CampusPlan } = await import('../src/itgwan/CampusPlan.tsx');
const { default: Plan2D } = await import('../src/itgwan/Plan2D.tsx');
const { renderToStaticMarkup } = await import('react-dom/server');
const readJSON = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const raw = readJSON('../src/mock/pnu-buildings.json');
const campus = readJSON('../public/itgwan/campus.json');
const anomalyFile = readJSON('../public/itgwan/anomalies.json');
const oldFetch = globalThis.fetch;
let floors;
try {
  globalThis.fetch = async () => new Response(JSON.stringify(readJSON('../public/itgwan/floorplan.json')));
  ({ floors } = await loadFloors());
} finally { globalThis.fetch = oldFetch; }
const usage = mockUsage(floors);
const status = { data: new Set(raw.buildings.map((b) => String(b.code))), alerts: new Map() };
function nodes(node, match) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap((x) => nodes(x, match));
  return [...(match(node) ? [node] : []), ...nodes(node.props?.children, match)];
}

test('실제 캠퍼스 자료: 64개 데이터 건물 번호 중 IT관 102가 지도에 있다', () => {
  assert.equal(raw.buildings.length, 64);
  assert.equal(new Set(raw.buildings.map((b) => b.code)).size, 64);
  assert.ok(campus.buildings.some((b) => b.code === '102'));
  for (const b of campus.buildings) {
    assert.ok(b.poly.length >= 3);
    assert.ok(b.poly.every((p) => p.every(Number.isFinite)));
  }
});

test('새/구 API 번호 모두 캠퍼스 클릭에 쓰고 누락은 선택 가능 목록에서 제외한다', () => {
  assert.equal(buildingCode({ building_code: '410-1', building_id: 'old' }), '410-1');
  assert.equal(buildingCode({ building_id: '102' }), '102');
  assert.equal(buildingCode({}), '');
  const keys = [{ building_code: '102' }, { building_id: '607' }, {}].map(buildingCode).filter(Boolean);
  assert.deepEqual(keys, ['102', '607']);
});

test('도면의 310호는 3층에 하나이며 저장된 이상 후보들이 도면에 연결된다', () => {
  const rooms = [...indexRooms(floors).values()];
  const target = rooms.filter((x) => x.room.label === '310');
  assert.equal(target.length, 1);
  assert.equal(target[0].floor, 3);
  for (const a of anomalyFile.anomalies) assert.ok(rooms.some((x) => x.room.label === String(a.room_id) && x.floor === a.floor), a.room_id);
});

test('날짜 범위 밖은 경계로, 존재하지 않는 날짜는 거절한다', () => {
  const bounds = ['2026-01-01', '2026-10-31'];
  assert.equal(boundedDate('2025-12-22', ...bounds), bounds[0]);
  assert.equal(boundedDate('2026-11-01', ...bounds), bounds[1]);
  assert.equal(boundedDate('2026-08-27', ...bounds), '2026-08-27');
  for (const value of ['', '2026-02-30', '2026-13-01', '2026-8-1']) assert.equal(boundedDate(value, ...bounds), null);
});

test('첫 주/마지막 주도 유효한 날짜·시간으로 잘라 비교한다', () => {
  assert.deepEqual(weekSpan('2026-01-01'), { start: '2026-01-01', days: 4 });
  assert.deepEqual(weekSpan('2026-10-31'), { start: '2026-10-26', days: 6 });
  assert.equal(hourIndex(new Date(2026, 7, 24), '2026-08-27', 14), 86);
  assert.equal(moveHour(0, -1, 168), 0);
  assert.equal(moveHour(167, 1, 168), 167);
  assert.equal(moveHour(86, -1, 168), 85);
  assert.equal(moveHour(86, 1, 168), 87);
});

test('절대 사용량 색 상한은 현재 조회 주 전체로 계산하며 양수다', () => {
  const ceiling = maxRoomKw(usage);
  assert.ok(Number.isFinite(ceiling) && ceiling > 0);
  assert.equal(maxRoomKw(usage), ceiling);
  assert.equal(pctColor(-100), pctColor(-10));
  assert.equal(pctColor(100), pctColor(50));
  assert.notEqual(pctColor(-10), pctColor(50));
});

test('판정 누락은 정상이 아니고 alert는 주의로 묶는다', () => {
  assert.equal(colorOf('normal'), LEVEL_COLOR.normal);
  assert.equal(colorOf('warn'), LEVEL_COLOR.warn);
  assert.equal(colorOf(undefined), LEVEL_COLOR.unknown);
  assert.equal(levelOf('alert'), 'warn');
  assert.notEqual(LEVEL_COLOR.normal, LEVEL_COLOR.warn);
});

test('2D 캠퍼스: 데이터 없는 건물은 버튼·포인터가 아니고 IT관은 키보드로 열린다', () => {
  let picked;
  const tree = CampusPlan({ campus, status, onPick: (b) => { picked = b.code; } });
  const polygons = nodes(tree, (x) => x.type === 'polygon');
  assert.equal(polygons.length, campus.buildings.length);
  polygons.forEach((p, i) => {
    const b = campus.buildings[i];
    const enabled = b.code === '102' || status.data.has(b.code);
    assert.equal(p.props.tabIndex, enabled ? 0 : undefined);
    assert.equal(p.props.style.cursor, enabled ? 'pointer' : 'default');
    if (!enabled) { picked = null; p.props.onClick(); assert.equal(picked, null); }
  });
  const it = polygons[campus.buildings.findIndex((b) => b.code === '102')];
  for (const key of ['Enter', ' ']) {
    picked = null;
    let prevented = false;
    it.props.onKeyDown({ key, preventDefault() { prevented = true; } });
    assert.equal(picked, '102'); assert.ok(prevented);
  }
  assert.match(renderToStaticMarkup(tree), /IT관 진입/);
});

test('2D 호실: Enter/Space·클릭으로 310 선택, 빈 공간 클릭은 해제', () => {
  let picked = null, cleared = false, stopped = false;
  const tree = Plan2D({ floors, usage, hour: 14, norm: maxRoomKw(usage), level: 3, selected: '310', alerts: new Set(), marked: new Set(['310']),
    onPick: (id) => { picked = id; }, onClearSelection: () => { cleared = true; } });
  const room = nodes(tree, (x) => x.props?.role === 'button' && x.props?.['aria-label']?.startsWith('310 '))[0];
  assert.ok(room); assert.equal(room.props['aria-pressed'], true);
  for (const key of ['Enter', ' ']) {
    picked = null;
    room.props.onKeyDown({ key, preventDefault() {} }); assert.equal(picked, '310');
  }
  room.props.onClick({ stopPropagation() { stopped = true; } });
  assert.ok(stopped); assert.equal(cleared, false);
  nodes(tree, (x) => x.type === 'svg')[0].props.onClick(); assert.equal(cleared, true);
  assert.match(renderToStaticMarkup(tree), /310/);
});
