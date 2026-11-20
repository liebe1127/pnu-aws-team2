/** 건물 상태 → 3D 색. 정상 = 회색, 주의 = 노랑. (외부 import 없음) */
export type Level = 'normal' | 'warn';

export const LEVEL_COLOR: Record<Level, string> = {
  normal: '#A7B0BC',
  warn: '#FFC21A',
};
export const LEVEL_LABEL: Record<Level, string> = { normal: '정상', warn: '주의' };
export const SELECTED_COLOR = '#172B4D';

/** API 값 → Level. 이번 범위에는 이상(alert) 단계가 없어서 alert 가 와도 주의로 본다. */
export function levelOf(v: unknown): Level {
  return v === 'warn' || v === 'alert' ? 'warn' : 'normal';
}

export const colorOf = (v: unknown): string => LEVEL_COLOR[levelOf(v)];
