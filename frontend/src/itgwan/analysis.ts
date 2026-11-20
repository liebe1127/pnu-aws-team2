// 데이터에서 계산하는 값만(문장에 쓰는 숫자 전부 여기서 나온다). 이상은 하드코딩하지 않고 '같은 유형 방 대비'로 찾는다.
import type { Floor, Room, RoomType, Usage } from './data';
import { NON_METERED } from './data';

export interface RoomInfo { room: Room; floor: number; label: string }
export interface Anomaly {
  key: string; kind: 'night' | 'weekend' | 'usual'; floor: number; rooms: string[];
  title: string; detail: string; pct: number; extraKwh: number; hour: number; // hour = 타임라인에서 보여 줄 대표 시각
}

export function indexRooms(floors: Floor[]): Map<string, RoomInfo> {
  const m = new Map<string, RoomInfo>();
  floors.forEach((f) => f.rooms.forEach((r) => m.set(r.id, { room: r, floor: f.level, label: f.label })));
  return m;
}

const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

export function dayOf(u: Usage, k: number) { return Math.floor(k / 24); }
export function hourOf(k: number) { return k % 24; }
export function dateAt(u: Usage, k: number) { return new Date(u.start.getTime() + k * 3600e3); }

export function buildingAt(u: Usage, k: number) {
  return sum(Object.values(u.rooms).map((a) => a[k] || 0));
}
export function dayTotal(u: Usage, id: string, day: number) {
  return sum((u.rooms[id] || []).slice(day * 24, day * 24 + 24));
}
export function buildingDay(u: Usage, day: number) {
  return sum(Object.keys(u.rooms).map((id) => dayTotal(u, id, day)));
}
export function peakHour(u: Usage, day: number) {
  let best = 0, bk = day * 24;
  for (let k = day * 24; k < day * 24 + 24; k++) { const v = buildingAt(u, k); if (v > best) { best = v; bk = k; } }
  return { k: bk, kw: best };
}
export function floorAt(u: Usage, f: Floor, k: number) {
  return sum(f.rooms.map((r) => u.rooms[r.id]?.[k] || 0));
}
export function floorDay(u: Usage, f: Floor, day: number) {
  return sum(f.rooms.map((r) => dayTotal(u, r.id, day)));
}
export function maxRoomKw(u: Usage) {
  // 색 정규화용: 방별 kW/m²가 아니라 kW 그대로, 상위 2%를 1로
  const all = Object.values(u.rooms).flat().filter((v) => v > 0).sort((a, b) => a - b);
  return all[Math.floor(all.length * 0.98)] || 1;
}

/** 서버(/twin)가 준 '자기 평소 대비' 이상 → 화면 형식. 이 주 내내 진행 중으로 본다. */
export function fromServer(floors: Floor[], u: Usage): Anomaly[] {
  const idx = indexRooms(floors);
  return (u.anomalies || []).filter((a) => idx.has(a.room_id)).map((a) => {
    const f = idx.get(a.room_id)!;
    const mo = Number(a.month.slice(5));
    return {
      key: `usual-${a.room_id}`, kind: 'usual' as const, floor: f.floor, rooms: [a.room_id], pct: a.pct, extraKwh: a.extra_kwh,
      title: `${f.room.label} ${f.room.name} · 방학 사용 +${a.pct}%`,
      detail: `수업이 없는 ${mo}월인데 ${a.kwh.toLocaleString()} kWh — 학기 중 최대 달(${a.term_max_kwh.toLocaleString()} kWh)보다 많고, 냉난방 계절 효과(×${a.season_factor})를 빼도 +${a.pct}% · 초과 ${a.extra_kwh.toLocaleString()} kWh`,
      hour: 3 * 24 + 3, // 목 03시: 방학 새벽에도 켜져 있는 모습
    };
  });
}

/** 같은 유형 방들의 중앙값 대비 '야간(0~6시)'·'주말 낮(9~18시)' 사용이 유난히 큰 방 → 층·유형별로 묶는다. */
export function findAnomalies(floors: Floor[], u: Usage): Anomaly[] {
  const idx = indexRooms(floors);
  const ids = Object.keys(u.rooms).filter((id) => idx.has(id) && !NON_METERED.includes(idx.get(id)!.room.type));
  // 비교 그룹 = 유형 × 수업 시간표 여부(시간표가 있는 방은 밤·주말에 원래 비어 있어 따로 본다)
  const byType = new Map<string, string[]>();
  ids.forEach((id) => { const r = idx.get(id)!.room; const k = `${r.type}|${r.timetable}`; byType.set(k, [...(byType.get(k) || []), id]); });
  const days = Math.floor(u.hours / 24);
  const night = (id: string) => { let s = 0; for (let d = 0; d < days; d++) for (let h = 0; h < 6; h++) s += u.rooms[id][d * 24 + h] || 0; return s; };
  const weekend = (id: string) => { let s = 0; for (let d = 5; d < Math.min(7, days); d++) for (let h = 9; h < 18; h++) s += u.rooms[id][d * 24 + h] || 0; return s; };
  const area = (id: string) => { const r = idx.get(id)!.room; return r.w * r.h; };
  const hits: { id: string; kind: 'night' | 'weekend'; pct: number; extra: number }[] = [];
  for (const [key, list] of byType) {
    const type = key.split('|')[0] as RoomType;
    if (type === '기계·설비' || type === 'EV' || type === '화장실' || list.length < 3) continue; // 상시 설비·비교 대상 부족 제외
    for (const [kind, fn] of [['night', night], ['weekend', weekend]] as const) {
      const dens = list.map((id) => fn(id) / area(id));
      const med = median(dens);
      list.forEach((id, i) => {
        const pct = med > 0 ? (dens[i] / med - 1) * 100 : 0;
        const extra = fn(id) - med * area(id);
        if (pct > 150 && extra > 8) hits.push({ id, kind, pct, extra });
      });
    }
  }
  const groups = new Map<string, typeof hits>();
  hits.forEach((h) => { const k = `${h.kind}-${idx.get(h.id)!.floor}`; groups.set(k, [...(groups.get(k) || []), h]); });
  const out: Anomaly[] = [];
  for (const [key, g] of groups) {
    g.sort((a, b) => b.extra - a.extra);
    const f = idx.get(g[0].id)!;
    const names = g.map((h) => idx.get(h.id)!.room.label).join('·');
    const kindKo = g[0].kind === 'night' ? '야간' : '주말';
    const pct = Math.round(Math.max(...g.map((h) => h.pct)));
    const extra = Math.round(sum(g.map((h) => h.extra)));
    out.push({
      key, kind: g[0].kind, floor: f.floor, rooms: g.map((h) => h.id), pct, extraKwh: extra,
      title: `${names} ${g.length > 1 ? f.room.type : f.room.name} · ${kindKo} +${pct}%`,
      detail: g[0].kind === 'night'
        ? `0~6시 사용이 같은 유형 방 중앙값의 ${Math.round(pct / 100 + 1)}배 — 장비·조명 미차단 의심, 주간 초과 ${extra.toLocaleString()} kWh`
        : `토·일 9~18시 사용이 같은 유형 방 중앙값의 ${Math.round(pct / 100 + 1)}배 — 수업 없는 날 공조 가동 의심, 초과 ${extra.toLocaleString()} kWh`,
      hour: g[0].kind === 'night' ? 3 * 24 + 3 : 5 * 24 + 14, // 목 03시 / 토 14시
    });
  }
  return out.sort((a, b) => b.extraKwh - a.extraKwh);
}

export function topRoom(floors: Floor[], u: Usage, day: number) {
  const idx = indexRooms(floors);
  let best = { id: '', kwh: 0 };
  for (const id of Object.keys(u.rooms)) {
    const t = idx.get(id)?.room.type;
    if (!t || t === '기계·설비' || t === 'EV') continue; // 설비 제외한 '사람이 쓰는 방'
    const v = dayTotal(u, id, day);
    if (v > best.kwh) best = { id, kwh: v };
  }
  return best;
}

/** 방 하루 사용을 '평소(같은 요일 제외 나머지 평일 평균)'와 비교 */
export function vsUsual(u: Usage, id: string, day: number) {
  const days = Math.floor(u.hours / 24);
  const others = Array.from({ length: days }, (_, d) => d).filter((d) => d !== day && (day < 5 ? d < 5 : d >= 5));
  const usual = others.length ? sum(others.map((d) => dayTotal(u, id, d))) / others.length : 0;
  const today = dayTotal(u, id, day);
  return { today, usual, pct: usual > 0 ? (today / usual - 1) * 100 : 0 };
}

export const DOW = ['월', '화', '수', '목', '금', '토', '일'];

/** 같은 유형 방들의 면적당 하루 사용량 중앙값 대비 */
export function vsType(floors: Floor[], u: Usage, id: string, day: number) {
  const idx = indexRooms(floors);
  const me = idx.get(id);
  if (!me) return null;
  const peers = [...idx.values()].filter((x) => x.room.type === me.room.type && x.room.timetable === me.room.timetable && u.rooms[x.room.id]);
  const dens = peers.map((x) => dayTotal(u, x.room.id, day) / (x.room.w * x.room.h));
  const med = median(dens);
  const mine = dayTotal(u, id, day) / (me.room.w * me.room.h);
  return { pct: med > 0 ? (mine / med - 1) * 100 : 0, n: peers.length, type: me.room.type };
}

/** 이 시각에 실제로 진행 중인 이상의 방들(야간 = 0~6시, 주말 = 토·일 9~18시). 그 외 시각엔 위치만 흐리게 알린다. */
export function activeAlertRooms(anomalies: Anomaly[], k: number): Set<string> {
  const h = k % 24;
  const d = Math.floor(k / 24) % 7;
  const out = new Set<string>();
  for (const a of anomalies) {
    const on = a.kind === 'usual' ? true : a.kind === 'night' ? h < 6 : d >= 5 && h >= 9 && h < 18;
    if (on) a.rooms.forEach((r) => out.add(r));
  }
  return out;
}
