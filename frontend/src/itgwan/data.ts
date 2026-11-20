// IT관 평면·전력 데이터. 화면은 loadFloors()·loadRoomUsage() 두 개만 쓴다.
// 팀 데이터로 바꿀 때: NEXT_PUBLIC_ITGWAN_DATA_URL 에 JSON을 두면 가상 데이터 대신 읽는다.
//   형식 A: {"start":"2026-11-16T00:00","hours":168,"rooms":{"903":[kWh×hours], ...}}
//   형식 B: [{"room_id":"903","timestamp":"2026-11-16 00:00","kwh":1.2}, ...]  (CSV를 그대로 JSON으로 바꾼 것)

export type RoomType =
  | '연구실' | '교수연구실' | '강의실' | '세미나실' | '실습실' | '라운지' | '사무'
  | '화장실' | 'EV' | '계단' | '기계·설비' | '기타' | '복도' | '외부';

export interface Room {
  id: string; // 내부 키(층마다 겹치는 '남화장실' 등은 '4F 남화장실'로)
  label: string; // 화면 표시용 room_id
  name: string; type: RoomType; use: string; timetable: boolean;
  x: number; y: number; w: number; h: number; // 화면 좌표: x 0~100, y 0~40 (1 단위 = 0.7 m 가정)
}
export interface Floor {
  level: number; label: string; source?: string;
  outline: number[][]; outline2?: number[][];
  rooms: Room[]; corridors: Room[];
}
export interface FloorsFile { meta: Record<string, unknown>; floors: Floor[] }
export interface Usage { start: Date; hours: number; rooms: Record<string, number[]>; source: '가상' | '팀 데이터'; label?: string }

import { DEFAULT_DATASET, currentDataset, siteAsset, withDatasetQuery } from '@/lib/dataset';

// 정본: public/itgwan/floorplan.json (사용자 제공, 층별 비상대피도를 읽은 비율 좌표 0~1)
// 축척 가정: 건물 길이(가로) 약 70 m → x 0~100, 층 깊이 = 70 m ÷ aspect → y 단위로 환산해 0~40 상자 가운데에 놓는다.
// (층마다 외곽 상자 기준이라 층 사이 정렬은 '동·서 끝선을 맞춘다'는 가정)
export const TOWER_FROM = 5; // 5층부터 타워
export const TOWER_W = 78; // 타워 폭(포디엄 100 대비, 정면 사진 비율 추정)
const USE_TYPE: Record<string, RoomType> = {
  연구실: '연구실', 교수연구실: '교수연구실', 강의실: '강의실', 세미나실: '세미나실', 실습실: '실습실',
  공용: '라운지', 사무실: '사무', 화장실: '화장실', 설비: '기계·설비', 코어: 'EV', 외부: '외부',
};
interface RawRoom { room_id: string | number; floor: number; name: string; use: string; x: number; y: number; w: number; h: number; in_timetable: boolean | string }
interface RawFile { building: string; source: string; coords: string; notes: string[]; floors: { floor: number; aspect: number; rooms: RawRoom[] }[] }

/** 부산대 IT관만의 모양 가정(타워 폭·지하 기계실 추정)을 쓰는가. 다른 현장은 도면 그대로 */
const isPnu = () => currentDataset() === DEFAULT_DATASET;

/** 3D 높이의 기준 층: 부산대 = 1층(지하 B1 = 0), 다른 현장 = 도면의 최저층(도면이 '3층'만 있어도 땅에 붙는다) */
let LEVEL_BASE = 1;
export const levelBase = (): number => LEVEL_BASE;

export async function loadFloors(): Promise<FloorsFile> {
  // 데이터셋별 도면: pnu = /itgwan/floorplan.json, 다른 현장 = /sites/<id>/floorplan.json (온보딩이 도면 사진에서 만든 같은 형식)
  const r = await fetch(siteAsset('floorplan.json'));
  if (!r.ok) throw new Error(`floorplan.json ${r.status}`);
  const raw: RawFile = await r.json();
  const ids = raw.floors.flatMap((f) => f.rooms.map((x) => String(x.room_id)));
  const dup = new Set(ids.filter((v, i) => ids.indexOf(v) !== i));
  const floors: Floor[] = raw.floors.map((f) => {
    // 외관 사진(정면): 5~10층 타워는 1~4층 포디엄보다 좁다(정면 폭의 약 78%, 가운데) → 타워 층은 폭 78로 둔다
    const W = isPnu() && f.floor >= TOWER_FROM ? TOWER_W : 100;
    const x0 = (100 - W) / 2;
    const D = Math.min(40, W / f.aspect); // 층 깊이(화면 단위)
    const y0 = (40 - D) / 2;
    const rooms: Room[] = f.rooms.map((x) => {
      const rid = String(x.room_id);
      return {
        id: dup.has(rid) ? `${f.floor}F ${rid}` : rid, label: rid, name: x.name, use: x.use,
        type: USE_TYPE[x.use] ?? '기타', timetable: x.in_timetable === true || x.in_timetable === 'True',
        x: x0 + x.x * W, y: y0 + x.y * D, w: x.w * W, h: x.h * D,
      };
    });
    return { level: f.floor, label: `${f.floor}F`, outline: [[x0, y0], [x0 + W, y0], [x0 + W, y0 + D], [x0, y0 + D]], rooms, corridors: [] };
  });
  // 지하1층: 도면 없음 → 1층 상자 크기의 기계실 하나(추정)
  const f1 = isPnu() ? floors.find((f) => f.level === 1) : undefined;
  if (f1) {
    const [[, y0], , [, y1]] = f1.outline;
    floors.unshift({ level: 0, label: 'B1', source: '추정', outline: f1.outline, corridors: [], rooms: [
      { id: 'B1-MECH', label: 'B1', name: '기계실(도면 없음·추정)', type: '기계·설비', use: '설비', timetable: false, x: 0, y: y0, w: 100, h: y1 - y0 }] });
  }
  LEVEL_BASE = isPnu() ? 1 : Math.min(...floors.map((f) => f.level), 1e9) || 1;
  return { meta: { building: raw.building, source: raw.source, coords: raw.coords, notes: raw.notes, scale: isPnu() ? '건물 길이 70 m 가정' : '도면 비율 그대로' }, floors };
}

export const NON_METERED: RoomType[] = ['복도', '외부', '계단'];
export const AREA_M2 = (r: Room) => r.w * r.h * 0.7 * 0.7; // 1 단위 = 0.7 m 가정

export async function loadRoomUsage(floors: Floor[]): Promise<Usage> {
  const url = process.env.NEXT_PUBLIC_ITGWAN_DATA_URL;
  if (url) {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`데이터 ${r.status}`);
    const j = await r.json();
    return Array.isArray(j) ? fromRows(j) : fromWeek(j);
  }
  return mockUsage(floors);
}

/** 백엔드 주소: NEXT_PUBLIC_API_URL, 없으면 NEXT_PUBLIC_ITGWAN_DATA_URL 의 '/twin?…' 앞부분 */
export const API_BASE = (process.env.NEXT_PUBLIC_API_URL || (process.env.NEXT_PUBLIC_ITGWAN_DATA_URL || '').replace(/twin\?.*$/, '') || 'http://127.0.0.1:8000').replace(/\/$/, '');

/** API GET(시간 제한 6초 → 실패하면 화면은 오프라인 가상으로 폴백) */
export async function apiGet<T>(path: string, ms = 6000): Promise<T> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`${API_BASE}${withDatasetQuery(path)}`, { signal: ctl.signal });
    if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}`);
    return (await r.json()) as T;
  } finally {
    clearTimeout(t);
  }
}

type WeekJson = { start: string; hours: number; rooms: Record<string, number[]>; source?: string };
const fromWeek = (j: WeekJson): Usage => ({ start: new Date(j.start), hours: j.hours, rooms: j.rooms, source: '팀 데이터', label: j.source });

/** GET /twin?start=&days= — 주 이동·이상 클릭·질문 focus 때 그 주를 다시 읽는다 */
export async function loadWeek(start: string, days = 7): Promise<Usage> {
  return fromWeek(await apiGet<WeekJson>(`/twin?start=${start}&days=${days}`, 15000));
}

function fromRows(rows: { room_id: string | number; timestamp: string; kwh: number }[]): Usage {
  const ts = rows.map((r) => new Date(String(r.timestamp).replace(' ', 'T')).getTime());
  const t0 = Math.min(...ts);
  const start = new Date(t0);
  const hours = Math.round((Math.max(...ts) - t0) / 3600e3) + 1;
  const rooms: Record<string, number[]> = {};
  rows.forEach((r, i) => {
    const id = String(r.room_id);
    const k = Math.round((ts[i] - t0) / 3600e3);
    (rooms[id] ||= new Array(hours).fill(0))[k] += Number(r.kwh) || 0;
  });
  return { start, hours, rooms, source: '팀 데이터' };
}

// ---------------- 가상 데이터(결정적) ----------------
// 2026-11-16(월) 00시부터 7일 × 24시간. 유형별 kW/m² 패턴 + 잡음 + 이상 시나리오 2개.
export const MOCK_START = new Date('2026-11-16T00:00:00');
export const SCENARIOS = {
  night: { room: '903', note: '전력시스템 연구실 장비가 밤새 꺼지지 않음(0~6시)' },
  weekend: { rooms: ['405', '406'], note: '토·일 학부강의실 냉난방 가동(수업 없음)' },
};

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function hash(s: string) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

function profile(type: RoomType, id: string, dow: number, hour: number, r: () => number): number {
  const wk = dow < 5; // 월~금
  const day = hour >= 9 && hour < 18;
  switch (type) {
    case '강의실': {
      const cls = wk && day && hour !== 12 && (hash(id + dow + hour) % 10) < 7;
      return cls ? 0.034 : 0.0025;
    }
    case '실습실': return wk && hour >= 9 && hour < 21 ? 0.045 : 0.006;
    case '연구실': return wk ? (hour >= 9 && hour < 23 ? 0.03 : 0.008) : (hour >= 11 && hour < 19 ? 0.014 : 0.007);
    case '교수연구실': return wk && hour >= 9 && hour < 19 ? (hash(id + dow) % 5 ? 0.026 : 0.004) : 0.003;
    case '세미나실': return wk && day && (hash(id + dow + hour) % 6) === 0 ? 0.04 : 0.002;
    case '라운지': return hour >= 8 && hour < 22 ? (wk ? 0.016 : 0.008) : 0.004;
    case '사무': return wk && day ? 0.02 : 0.003;
    case '기계·설비': return id === '105' ? 0.32 : id === '102' ? 0.16 : id === 'B1-MECH' ? 0.012 : 0.05; // B1은 도면 없는 추정 → 낮게
    case '화장실': return hour >= 7 && hour < 23 ? 0.012 : 0.004;
    case 'EV': return hour >= 7 && hour < 23 ? 0.09 * (wk ? 1 : 0.4) : 0.015;
    case '기타': return 0.003;
    default: return 0;
  }
  void r;
}

export function mockUsage(floors: Floor[]): Usage {
  const hours = 168;
  const rooms: Record<string, number[]> = {};
  for (const f of floors) {
    for (const room of f.rooms) {
      if (NON_METERED.includes(room.type)) continue;
      const r = rng(hash(room.id));
      const area = AREA_M2(room);
      const arr: number[] = [];
      for (let k = 0; k < hours; k++) {
        const dow = Math.floor(k / 24);
        const hour = k % 24;
        // 수업 시간표가 있는 방(in_timetable): 원래 유형 패턴 위에 수업 시간 부하를 더한다(강의실은 수업 패턴 그대로)
        const base = profile(room.type, room.id, dow, hour, r);
        const cls = room.timetable && room.type !== '강의실' && room.type !== '기계·설비' ? profile('강의실', room.id, dow, hour, r) : 0;
        let kw = Math.max(base, cls) * area;
        // 이상 ① 903 야간 장비 미차단: 0~6시 낮 수준 이상으로 계속 사용
        if (room.id === SCENARIOS.night.room && hour < 6) kw = 0.07 * area;
        // 이상 ② 405·406 주말 냉난방: 토·일 9~18시 수업 없이 공조 가동
        if (SCENARIOS.weekend.rooms.includes(room.id) && dow >= 5 && hour >= 9 && hour < 18) kw = 0.03 * area;
        arr.push(Math.round(kw * (0.92 + 0.16 * r()) * 100) / 100);
      }
      rooms[room.id] = arr;
    }
  }
  return { start: MOCK_START, hours, rooms, source: '가상' };
}
