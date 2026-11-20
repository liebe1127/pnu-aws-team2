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
  error?: string;
}

export interface HistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface BuildingMeta {
  building_id: string;
  name: string;
  use: string;
  sqm: number;
  cluster?: string;
  x_pct?: number;
  y_pct?: number;
}

export interface SiteInfo {
  site: string;
  buildings: number;
  meters?: string[];
  region?: string;
}

export interface MetaResponse {
  name?: string;
  today: string;
  site: string;
  default_site?: string;
  sites?: (SiteInfo | string)[]; // 백엔드는 객체 배열, 옛 meta.json 은 문자열 배열
  period: [string, string];
  meters: string[];
  buildings: BuildingMeta[];
  data_quality?: Record<string, number | Record<string, number>>;
  error?: string;
}

export interface Dashboard {
  dashboardId: string;
  name: string;
  questions: string[];
  createdAt?: number; // epoch 초
}
