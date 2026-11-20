// 3D 캠퍼스 맵 순수 로직 검사. 실행: node --test scripts/check-campus.test.mjs  (Node 22.6+ 의 타입 제거 기능 사용)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LAYOUT, placeAll, placeBuilding, missingLayoutCodes, FLOOR_H, MAX_FLOORS } from '../src/lib/campus-layout.ts';
import { colorOf, levelOf, LEVEL_COLOR } from '../src/lib/campus-status.ts';

const raw = JSON.parse(readFileSync(new URL('../src/mock/pnu-buildings.json', import.meta.url), 'utf8'));
const buildings = raw.buildings.map((b) => ({ building_code: b.code, sqm: b.sqm, floors_above: b.above }));

test('데이터의 건물이 64개다', () => {
  assert.equal(buildings.length, 64);
});

test('배치표 코드 집합 = 데이터 건물 코드 집합', () => {
  const data = new Set(buildings.map((b) => b.building_code));
  const layout = new Set(Object.keys(LAYOUT));
  assert.deepEqual(missingLayoutCodes(buildings), [], '배치표에 없는 건물');
  assert.deepEqual([...layout].filter((c) => !data.has(c)), [], '데이터에 없는 배치표 항목');
});

test('모든 건물의 배치가 유효하다', () => {
  const ps = placeAll(buildings);
  assert.equal(ps.length, 64);
  for (const p of ps) {
    for (const k of ['x', 'z', 'w', 'd', 'h']) assert.ok(Number.isFinite(p[k]), `${p.code}.${k}`);
    assert.ok(p.w > 0 && p.d > 0 && p.h > 0, p.code);
    assert.ok(p.floors >= 1 && p.floors <= MAX_FLOORS, p.code);
  }
});

test('높이 = 지상 층수 × 층 높이, 층수 정보가 없으면 기본 4층', () => {
  const it = placeBuilding({ building_code: '102', sqm: 13161, floors_above: 10 });
  assert.ok(Math.abs(it.h - 10 * FLOOR_H) < 1e-9);
  const none = placeBuilding({ building_code: '605', sqm: 1477, floors_above: null });
  assert.ok(Math.abs(none.h - 4 * FLOOR_H) < 1e-9);
  assert.equal(placeBuilding({ building_code: '999', sqm: 1, floors_above: 1 }), null);
});

test('상태 색: 정상 = 회색, 주의 = 노랑', () => {
  assert.equal(colorOf('normal'), LEVEL_COLOR.normal);
  assert.equal(colorOf('warn'), LEVEL_COLOR.warn);
  assert.equal(colorOf(undefined), LEVEL_COLOR.unknown); // 값 없음 = 미조회(정상으로 세지 않음)
  assert.equal(levelOf('alert'), 'warn');
  assert.notEqual(LEVEL_COLOR.normal, LEVEL_COLOR.warn);
});
