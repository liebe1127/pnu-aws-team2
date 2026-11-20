import { getProfile } from './terms';
/** 캠퍼스·미터 상수. 가스·수도 데이터가 오면 METERS 에 항목만 추가한다. */
export const CAMPUS_NAME = '부산대 장전캠퍼스';

export const METERS = {
  electricity: { label: '전기', unit: 'kWh' },
} as const;

export type MeterKey = keyof typeof METERS;
export const DEFAULT_METER: MeterKey = 'electricity';

/** 미터 표시 이름: 현장 프로필(물 m³ 등) → 기본 목록 → 키 그대로 */
export const meterLabel = (m: string = DEFAULT_METER): string => getProfile().meters[m]?.label ?? (METERS as Record<string, { label: string }>)[m]?.label ?? m;

/** 건물 번호(지도의 번호). building_code 가 없으면 building_id 를 쓴다. */
export const codeOf = (b: { building_code?: unknown; building_id?: unknown }): string => String(b.building_code ?? b.building_id ?? '');
