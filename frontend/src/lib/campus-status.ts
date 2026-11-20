/** 건물 상태 → 3D 색. 정상 = 연초록, 주의 = 주황 (초록→노랑→빨강 척도와 같은 계열), 미조회 = 옅은 회색(점선). (외부 import 없음) */
export type Level = 'normal' | 'warn' | 'unknown';

export const LEVEL_COLOR: Record<Level, string> = {
  normal: '#A8F04C',
  warn: '#EC8A30',
  unknown: '#E3E7ED',
};
export const LEVEL_LABEL: Record<Level, string> = { normal: '정상', warn: '주의', unknown: '미조회' };
export const SELECTED_COLOR = '#172B4D';

/** API 값 → Level. alert 는 주의로 본다. 값이 없거나 모르는 값이면 '미조회'(정상으로 세지 않는다). */
export function levelOf(v: unknown): Level {
  if (v === 'warn' || v === 'alert') return 'warn';
  if (v === 'normal') return 'normal';
  return 'unknown';
}

export const colorOf = (v: unknown): string => LEVEL_COLOR[levelOf(v)];

/** 데이터 색 = 초록 → 노랑 → 빨강 (사용자 지정 그라데이션). 지도·증감 표시가 같은 척도를 쓴다 */
export const HEAT_STOPS = ['#7CF24E', '#A8F04C', '#F7EF4A', '#EC8A30', '#E03A22'];
export const HEAT_GRADIENT = `linear-gradient(to right, ${HEAT_STOPS.join(', ')})`;
/** 예상 대비 % 척도: −15% 이하 = 초록, 약 +8% = 노랑, +30% 이상 = 빨강.
 *  (건물 대부분이 −15~+15%라 예전 −10~+50%에서는 거의 다 같은 초록이었다) */
export const PCT_RANGE: [number, number] = [-15, 30];

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
export function heatColor(t: number): string {
  const x = Math.min(1, Math.max(0, t)) * (HEAT_STOPS.length - 1);
  const i = Math.min(HEAT_STOPS.length - 2, Math.floor(x));
  const [a, b] = [hex(HEAT_STOPS[i]), hex(HEAT_STOPS[i + 1])];
  return `#${a.map((v, k) => Math.round(v + (b[k] - v) * (x - i)).toString(16).padStart(2, '0')).join('')}`;
}
export const pctColor = (pct: number): string => heatColor((pct - PCT_RANGE[0]) / (PCT_RANGE[1] - PCT_RANGE[0]));
