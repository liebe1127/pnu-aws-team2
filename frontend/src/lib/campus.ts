/** 캠퍼스·미터 상수. 가스·수도 데이터가 오면 METERS 에 항목만 추가한다. */
export const CAMPUS_NAME = '부산대 장전캠퍼스';

export const METERS = {
  electricity: { label: '전기', unit: 'kWh' },
} as const;

export type MeterKey = keyof typeof METERS;
export const DEFAULT_METER: MeterKey = 'electricity';

export const meterLabel = (m: string = DEFAULT_METER): string => (METERS as Record<string, { label: string }>)[m]?.label ?? m;
