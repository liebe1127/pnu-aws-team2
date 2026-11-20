/** 현장 프로필 — 화면 용어·미터·확인 항목을 한 곳에서. 백엔드 GET /meta 의 profile, 없으면 부산대 기본값(지금 화면과 같은 문구).
 *  화면 코드는 용어를 직접 쓰지 말고 T().site / T().unit … 을 쓴다. */
import { useEffect, useState } from 'react';
import { DEFAULT_DATASET, currentDataset } from './dataset';

export interface ProfileTerms {
  site: string; // 캠퍼스 · 농장 · 공장
  unit: string; // 건물 · 동 · 온실
  subunit: string; // 호실 · 칸 · 구역
  schedule: string; // 학사일정 · 사육 일정 · 작기
  occupied: string; // 수업 · 입식 · 재배
}
export interface MeterDef { label: string; unit: string }
export interface Profile {
  id: string;
  name: string;
  domain: string; // campus | smartfarm | livestock | factory
  terms: ProfileTerms;
  meters: Record<string, MeterDef>;
  checks: string[];
  data_label?: string;
}

export const PNU_PROFILE: Profile = {
  id: DEFAULT_DATASET,
  name: '부산대 장전캠퍼스',
  domain: 'campus',
  terms: { site: '캠퍼스', unit: '건물', subunit: '호실', schedule: '학사일정', occupied: '수업' },
  meters: {
    electricity: { label: '전기', unit: 'kWh' },
    gas: { label: '가스', unit: 'kWh' },
    steam: { label: '증기', unit: 'kWh' },
    chilledwater: { label: '냉수', unit: 'kWh' },
    hotwater: { label: '온수', unit: 'kWh' },
  },
  checks: ['해당 기간 설비·운영 기록'],
};

let current: Profile = PNU_PROFILE;
const subs = new Set<(p: Profile) => void>();

/** 백엔드 profile을 기본값 위에 덮는다(빠진 칸은 기본값). 다른 데이터셋인데 profile이 없으면 중립 용어 */
export function setProfile(p: Partial<Profile> | null | undefined, ds = currentDataset()): Profile {
  const base: Profile = ds === DEFAULT_DATASET ? PNU_PROFILE
    : { ...PNU_PROFILE, id: ds, name: ds, domain: 'generic',
      terms: { site: '현장', unit: '동', subunit: '구역', schedule: '운영 일정', occupied: '가동' }, checks: ['해당 기간 설비·운영 기록'] };
  current = {
    ...base, ...(p || {}),
    terms: { ...base.terms, ...(p?.terms || {}) },
    meters: { ...base.meters, ...(p?.meters || {}) },
    checks: p?.checks?.length ? p.checks : base.checks,
  } as Profile;
  subs.forEach((f) => f(current));
  return current;
}

export const getProfile = (): Profile => current;
/** 용어 바로 쓰기: T().unit */
export const T = (): ProfileTerms => current.terms;

export const meterDef = (key: string): MeterDef => current.meters[key] ?? { label: key, unit: 'kWh' };

/** 3D 트윈 대상 이름: 부산대는 'IT관', 다른 현장은 단위(동·온실) */
export const twinName = (): string => (current.id === DEFAULT_DATASET ? 'IT관' : current.terms.unit);
/** 방 번호 뒤 글자: 부산대 '호'(310호), 다른 현장은 없음 */
export const roomSuffix = (): string => (current.id === DEFAULT_DATASET ? '호' : '');
/** 건물 번호 뒤 글자: 부산대 '동'(405동), 다른 현장은 없음 */
export const unitSuffix = (): string => (current.id === DEFAULT_DATASET ? '동' : '');

/** 답변 카드·근거 패널의 의도 이름(현장 용어 반영). 부산대는 기존 문구와 같다 */
export function intentLabels(): Record<string, string> {
  const t = current.terms;
  const tw = twinName();
  return {
    briefing: '자동 브리핑', ranking: '순위', trend: '추이', compare_period: '기간 비교', anomalies: '이상 징후', explain: '원인 분석',
    similar: `유사 ${t.unit}`, clusters: '패턴 분류', saving: '절감', campus: `${t.site} 상태`, overview: '데이터 현황',
    room: `${tw} ${t.subunit}`, twin_overview: `${tw} 이상`, room_ranking: `${tw} ${t.subunit} 순위`, sql: '자유 조회', chat: '안내',
  };
}

/** React: 프로필이 바뀌면 다시 그린다 */
export function useProfile(): Profile {
  const [p, setP] = useState<Profile>(current);
  useEffect(() => {
    setP(current);
    subs.add(setP);
    return () => { subs.delete(setP); };
  }, []);
  return p;
}
