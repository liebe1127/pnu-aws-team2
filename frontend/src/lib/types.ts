export type WidgetType = 'kpi' | 'bar' | 'line' | 'table' | 'campus_map' | 'floorplan';

export interface Highlight {
  from: string;
  to: string;
  label?: string;
}

export interface WidgetSpec {
  id: string;
  type: WidgetType;
  title: string;
  size?: 'sm' | 'md' | 'lg';
  order?: number;
  x?: string;
  y?: string | string[];
  unit?: string;
  data: Record<string, unknown>[];
  highlight?: Highlight | null;
  note?: string | null;
}

export interface TraceStep {
  step: string;
  tool: string;
  input: string;
  output_summary: string;
  ms?: number;
}

export interface AskResponse {
  answer: string;
  widgets: WidgetSpec[];
  trace: TraceStep[];
  intent?: string;
  suggestions?: string[];
  pin_suggestion?: { question: string } | null;
  /** 배포 때 미리 계산한 답이면 true. trace의 ms는 그때 실행 시간 */
  precomputed?: boolean;
  /** Bedrock Guardrail이 막은 질문. 이 질문·답은 대화 이력에 넣지 않는다(뒤 질문까지 막히지 않게) */
  blocked?: boolean;
  /** 3D 카메라 이동 대상(도구 결과에서 만든다). IT관 호실 질문이면 room_id·floor */
  focus?: { room_id?: string; floor?: number; date?: string; building_code?: string } | null;
  error?: string;
}

/** POST /ask context: 화면이 지금 보고 있는 것 (api-contract). 질문에 대상이 없을 때만 그 건물로 해석된다 */
export interface AskContext {
  building_code: string;
}

export interface HistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

/** 부산대 장전캠퍼스 건물. building_code = 캠퍼스 지도의 번호 (예: "102", "405", "410-1") */
export interface BuildingMeta {
  building_code?: string;
  building_id?: string; // 과도기: 백엔드가 building_code 대신 building_id 에 지도 번호를 담아도 받는다
  name: string;
  use?: string; // 소속 단과대·용도 (pnu_buildings.cnu_group)
  sqm: number;
  cluster?: string;
  floors_above?: number | null; // 지상 층수
  floors_below?: number | null; // 지하 층수
}

import type { Profile } from './terms';

/** GET /datasets 한 줄 */
export interface DatasetInfo { id: string; name: string; domain: string }

/** GET /campus/series: 캠퍼스 지도 시간 막대. pct[code][i] = 그 기간 예상 대비 %, baseline_pct[i] = 그 기간 건물 중앙값 */
export interface CampusSeries {
  meter: string; label: string; unit: 'month' | 'week' | 'day'; today: string;
  periods: { start: string; end: string }[];
  baseline_pct: (number | null)[];
  pct: Record<string, (number | null)[]>;
}

export interface MetaResponse {
  profile?: Partial<Profile>; // 현장 프로필(용어·미터·확인 항목). 없으면 화면이 부산대 기본값
  name?: string;
  today: string;
  campus?: string;
  period: [string, string];
  meters?: string[]; // 지금은 ['electricity'] 하나. 가스·수도가 오면 늘어난다
  /** 미터 체크박스용: primary = 브리핑 기준 미터, reliability 'reference' = 예상 모델 신뢰 낮음(참고용) */
  meters_info?: { key: string; label: string; unit: string; primary: boolean; reliability: 'normal' | 'reference' }[];
  buildings: BuildingMeta[];
  data_quality?: Record<string, number | Record<string, number>>;
  has_weather?: boolean; // 기온 데이터가 있는 데이터셋인지
  expected_basis?: string; // 예상 사용량 보정 기준 문구 (예: '학사일정(주말·휴일·방학)')
  error?: string;
}

export interface Dashboard {
  dashboardId: string;
  name: string;
  questions: string[];
  createdAt?: number; // epoch 초
}
