// IT관 트윈 API(LLM 없음) — 이상 목록·방 상세. 숫자는 전부 백엔드가 계산한 값을 그대로 쓴다.
import { apiGet } from './data';
import { setProfile, type Profile } from '@/lib/terms';

/** 데이터 기간. 값은 /meta의 period로 바꾼다(loadRange). 아래 기본값은 /meta를 못 읽을 때만 쓴다 */
export const RANGE = { min: '2026-01-01', max: '2026-10-31' };
const YMD = /^\d{4}-\d{2}-\d{2}$/;
let rangeLoad: Promise<void> | null = null;
/** 화면 문구용 기간(예: '1~10월') */
export const rangeMonths = () => `${Number(RANGE.min.slice(5, 7))}~${Number(RANGE.max.slice(5, 7))}월`;
/** /meta period → RANGE (한 번만 부른다). 실패하면 기본값 유지 */
export function loadRange(): Promise<void> {
  rangeLoad ??= apiGet<{ period?: [string, string]; profile?: Partial<Profile> }>('/meta').then((m) => {
    setProfile(m.profile); // 현장 프로필(용어) — 없으면 부산대 기본값
    const [a, b] = m.period ?? [];
    if (a && b && YMD.test(a) && YMD.test(b) && a <= b) { RANGE.min = a; RANGE.max = b; }
  }).catch(() => undefined);
  return rangeLoad;
}

export interface TwinAnomaly {
  room_id: string; floor: number; name: string; use: string; month: string; title: string; story: string;
  metric: string; value: number; baseline: number; pct: number; injected?: boolean; start: string; end: string;
  /** 여러 방이 함께 이상인 묶음(예: 층 공조 새벽 가동)이면 그 방들. room_id = 대표 방 */
  rooms?: string[];
  /** 3D를 열 때 볼 시각(예: 새벽 묶음 = 2시). 없으면 14시 */
  hour?: number;
}
export interface TwinRoomDetail {
  room_id: string; name: string; use: string; floor: number; virtual: boolean; label?: string; date: string;
  summary: { day_kwh: number; usual_kwh: number; vs_usual_pct: number | null; class_hours: number | null; day_type?: string; term?: string };
  hourly: { hour: number; kwh: number; usual_kwh: number }[];
  month?: {
    month: string | number; term?: string; kwh: number; class_hours: number; term_max_month: string | number; term_max_kwh: number;
    vs_term_max_pct: number; peers_use?: string; peers_n?: number; peers_median_kwh: number;
  } | null;
}

export const fetchAnomalies = () => apiGet<TwinAnomaly[]>('/twin/anomalies');
export const fetchRoom = (roomId: string, date: string) =>
  apiGet<TwinRoomDetail>(`/twin/room?room_id=${encodeURIComponent(roomId)}&date=${date}`);

// ---- 날짜(로컬 자정 기준) ----
export const parseYmd = (s: string) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const addDays = (s: string, n: number) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const diffDays = (a: string, b: string) => Math.round((parseYmd(b).getTime() - parseYmd(a).getTime()) / 864e5);
export const mondayOf = (s: string) => addDays(s, -((parseYmd(s).getDay() + 6) % 7));
const clamp = (s: string) => (s < RANGE.min ? RANGE.min : s > RANGE.max ? RANGE.max : s);

/** 날짜가 속한 주(월~일)를 데이터 기간 안으로 자른 요청 범위 */
export function weekSpan(date: string) {
  const mon = mondayOf(clamp(date));
  const start = mon < RANGE.min ? RANGE.min : mon;
  const days = Math.min(7 - diffDays(mon, start), diffDays(start, RANGE.max) + 1);
  return { start, days };
}
/** 주 시작일 기준으로 date의 h시가 몇 번째 시간인지 */
export const hourIndex = (start: Date, date: string, h: number) => diffDays(ymd(start), date) * 24 + h;

/** /ask 답변 = "결론\n- 근거\n- 근거\n(기준: …)" (api-contract) → 결론·요점·기준 */
export interface Answer { head: string; points: string[]; basis: string | null; offline?: boolean }
export function splitAnswer(text: string): Answer {
  const m = text.match(/\s*\(기준:\s*([^)]*)\)\s*$/);
  const body = m ? text.slice(0, m.index) : text;
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
  const isPoint = (l: string) => /^[-·•]\s/.test(l);
  return { head: lines.filter((l) => !isPoint(l)).join(' '), points: lines.filter(isPoint).map((l) => l.replace(/^[-·•]\s*/, '')), basis: m ? m[1].trim() : null };
}
