/** API 전환기에도 캠퍼스 번호를 문자열로 유지한다(410-1 같은 번호 포함). */
export function buildingCode(building: { building_code?: string; building_id?: string }): string {
  return String(building.building_code || building.building_id || '');
}

/** 날짜 입력·AI focus 모두 실제 날짜와 조회 가능한 기간으로 제한한다. */
export function boundedDate(value: string, min: string, max: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  return value < min ? min : value > max ? max : value;
}

export function moveHour(current: number, delta: number, hours: number): number {
  return Math.max(0, Math.min(hours - 1, current + delta));
}
