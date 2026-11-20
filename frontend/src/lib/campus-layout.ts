/**
 * 3D 캠퍼스 맵 건물 배치 (순수 함수·상수만. 외부 import 없음)
 *
 * 좌표 = `장전캠 지도_라벨.png`(1696×1590) 안의 번호 원 중심 픽셀 (u 오른쪽, v 아래).
 * 실제 건물 좌표가 아니라 그림 위에서 눈으로 잡은 값이므로 어긋나면 이 표만 고치면 된다.
 * 키 = building_code (pnu_buildings.building_code, 지도의 번호).
 */
export const LABEL_W = 1696;
export const LABEL_H = 1590;
/** 월드 1칸 = 라벨 이미지 10px */
export const PX_PER_UNIT = 10;
export const GROUND_W = LABEL_W / PX_PER_UNIT;
export const GROUND_D = LABEL_H / PX_PER_UNIT;

/** 번호 원은 건물 몸통 위쪽에 찍혀 있어서, 상자는 이만큼(px) 아래에 놓는다 */
const BASE_DY = 16;
/** 연면적 → 바닥 면적 → 한 변(m) → 이미지 px */
const PX_PER_M = 2.4;
const SIDE_MIN = 26;
const SIDE_MAX = 140;
export const FLOOR_H = 0.32; // 한 층 높이 (월드 단위)
export const DEFAULT_FLOORS = 4; // 층수 정보가 없을 때
export const MAX_FLOORS = 12;

export const LAYOUT: Record<string, [number, number]> = {
  '102': [597, 1283], '103': [655, 1313], '105': [704, 1283], '107': [1006, 1197], '108': [1090, 1257],
  '201': [582, 1137], '205': [918, 990], '206': [845, 1021], '207': [1004, 1017], '208': [1072, 1027],
  '209': [1498, 981], '210': [1472, 841], '211': [1567, 825],
  '303': [322, 957], '306': [658, 917], '307': [692, 821], '308': [914, 837], '309': [894, 773],
  '310': [1028, 895], '311': [1154, 877], '312': [1108, 805], '313': [1236, 835], '314': [1226, 775], '315': [1348, 781],
  '401': [328, 821], '405': [560, 815], '406': [554, 751], '407': [496, 731], '408': [440, 695],
  '410': [614, 675], '410-1': [652, 716], '414': [764, 619], '416': [1040, 687], '417': [936, 629],
  '418': [956, 567], '420': [1208, 669], '421': [1208, 547], '422': [1378, 593],
  '501': [394, 605], '503': [354, 555], '506': [472, 593], '507': [536, 595], '508': [456, 519],
  '511': [854, 463], '514': [1106, 423], '515': [688, 511], '516': [972, 411],
  '601': [334, 493], '602': [488, 449], '603': [550, 425], '605': [754, 421], '606': [722, 361],
  '607': [870, 320], '608': [962, 293], '609': [1076, 305],
  '701': [126, 321], '703': [416, 319], '703-1': [452, 352], '704': [288, 377], '705': [252, 257],
  '706': [308, 229], '707': [542, 281], '708': [674, 247], '709': [786, 247],
};

/** 모양이 눈에 띄게 긴 건물만 [가로, 세로] px 로 직접 지정 */
export const SIZE_OVERRIDE: Record<string, [number, number]> = {
  '306': [240, 70],
};

export interface BuildingLike {
  building_code: string;
  sqm: number;
  floors_above?: number | null;
}

export interface Placement {
  code: string;
  x: number; // 월드 좌표 (오른쪽 +)
  z: number; // 월드 좌표 (아래쪽 +, 지도 북쪽이 -z)
  w: number; // 가로
  d: number; // 세로(깊이)
  h: number; // 높이
  floors: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 한 건물의 상자 크기·위치. 배치표에 없는 건물이면 null */
export function placeBuilding(b: BuildingLike): Placement | null {
  const pos = LAYOUT[b.building_code];
  if (!pos) return null;
  const floors = clamp(b.floors_above && b.floors_above > 0 ? b.floors_above : DEFAULT_FLOORS, 1, MAX_FLOORS);
  const ov = SIZE_OVERRIDE[b.building_code];
  let wpx: number;
  let dpx: number;
  if (ov) {
    [wpx, dpx] = ov;
  } else {
    const footprint = Math.max(b.sqm, 1) / (b.floors_above && b.floors_above > 0 ? b.floors_above : DEFAULT_FLOORS);
    const side = clamp(Math.sqrt(footprint) * PX_PER_M, SIDE_MIN, SIDE_MAX);
    wpx = side * 1.15;
    dpx = side / 1.15;
  }
  return {
    code: b.building_code,
    x: (pos[0] - LABEL_W / 2) / PX_PER_UNIT,
    z: (pos[1] + BASE_DY - LABEL_H / 2) / PX_PER_UNIT,
    w: wpx / PX_PER_UNIT,
    d: dpx / PX_PER_UNIT,
    h: floors * FLOOR_H,
    floors,
  };
}

export function placeAll(buildings: BuildingLike[]): Placement[] {
  return buildings.map(placeBuilding).filter((p): p is Placement => p !== null);
}

/** 배치표에 없는 건물 코드 (화면에서 빠진다) */
export function missingLayoutCodes(buildings: BuildingLike[]): string[] {
  return buildings.map((b) => b.building_code).filter((c) => !(c in LAYOUT));
}
