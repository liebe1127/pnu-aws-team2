import type { AskResponse, Dashboard, MetaResponse } from '@/lib/types';

const names = ['Luke', 'Joni', 'Mary', 'Cecil', 'Hilton', 'Kyle', 'Reina', 'Delia', 'Juan', 'Elena', 'Bernice', 'Greg'];

export const meta: MetaResponse = {
  today: '2017-12-15',
  site: 'Bull',
  default_site: 'Bull',
  sites: [{ site: 'Bull', buildings: 63 }, { site: 'Fox', buildings: 63 }, { site: 'Rat', buildings: 111 }],
  period: ['2016-01-01', '2017-12-31'],
  meters: ['electricity', 'steam', 'chilledwater'],
  buildings: names.map((n, i) => ({
    building_id: `Bull_education_${n}`,
    name: n,
    use: i % 3 === 0 ? 'College Laboratory' : 'College Classroom',
    sqm: 2000 + i * 830,
    cluster: i % 3 === 0 ? '연구동형(야간 부하)' : '주간 강의형',
    x_pct: 10 + (i % 4) * 25,
    y_pct: 15 + Math.floor(i / 4) * 30,
  })),
  data_quality: { rows: 18912432, buildings: 591, missing_raw: 1358988, missing_filled: 125563, outliers_spike: 92560, outliers_zero_run: 0 },
};

function dailySeries() {
  const out: Record<string, unknown>[] = [];
  for (let d = 1; d <= 14; d++) {
    const day = `2017-12-${String(d).padStart(2, '0')}`;
    const expected = 3200 + Math.sin(d / 2) * 250;
    const actual = d >= 4 && d <= 10 ? expected * 1.32 : expected * (0.97 + (d % 3) * 0.02);
    out.push({ date: day, 실제: Math.round(actual), 예상: Math.round(expected) });
  }
  return out;
}

const mapData = meta.buildings.map((b, i) => ({
  building_id: b.building_id,
  name: b.name,
  x_pct: b.x_pct,
  y_pct: b.y_pct,
  value: [3.4, 0.2, -0.5, 2.1, 0.8, -1.1, 0.1, 1.6, 0.3, -0.2, 0.9, 0.4][i],
  level: i === 0 ? 'alert' : i === 3 || i === 7 ? 'warn' : 'normal',
}));

export const briefing: AskResponse = {
  answer:
    '오늘 볼 이상 3건입니다. ① Luke관: 지난주 전기 사용량이 기온을 감안한 예상보다 +32% 많았고, 야간 기본 부하가 평소의 1.6배였습니다. ② Cecil관: 증기 사용량이 예상 대비 +21%. ③ Delia관: 주말 사용량이 평일과 비슷합니다(주말/평일 0.94).',
  intent: 'briefing',
  widgets: [
    {
      id: 'b1',
      type: 'kpi',
      title: '이상 요약',
      size: 'lg',
      order: 1,
      data: [
        { label: 'Luke관 전기', value: 30410, unit: 'kWh', delta_pct: 32.1, sub: '예상 대비' },
        { label: 'Cecil관 증기', value: 18220, unit: 'kWh', delta_pct: 21.4, sub: '예상 대비' },
        { label: 'Delia관 주말/평일', value: 0.94, unit: '배', delta_pct: 41.0, sub: '묶음 평균 대비' },
        { label: '추정 초과 비용', value: 1240000, unit: '원', delta_pct: null, sub: '3개 건물 합계' },
      ],
    },
    { id: 'b2', type: 'campus_map', title: '캠퍼스 이상 지도 (기온 보정 잔차)', size: 'md', order: 2, data: mapData, note: '핀 위치는 가상 배치입니다.' },
    {
      id: 'b2b',
      type: 'bar',
      title: '예상보다 더 쓴 양 (이상일 합계)',
      size: 'md',
      order: 2,
      x: 'label',
      y: 'excess_kwh',
      unit: 'kWh',
      data: [
        { label: 'Luke·전기', excess_kwh: 7360 },
        { label: 'Cecil·증기(난방)', excess_kwh: 3210 },
        { label: 'Delia·전기', excess_kwh: 1980 },
      ],
    },
    {
      id: 'b3',
      type: 'line',
      title: 'Luke관 일별 전기 사용량: 실제 vs 예상',
      size: 'md',
      order: 3,
      x: 'date',
      y: ['실제', '예상'],
      unit: 'kWh',
      data: dailySeries(),
      highlight: { from: '2017-12-04', to: '2017-12-10', label: '이상 구간' },
    },
  ],
  trace: [
    { step: 'briefing', tool: 'detect_anomaly', input: 'site=Bull, week=2017-12-04~2017-12-10', output_summary: '이상 건물 5개 → 상위 3개', ms: 220 },
    { step: 'compose', tool: 'llm', input: 'anomaly summary', output_summary: '답변 생성', ms: 900 },
  ],
  suggestions: ['Luke관 지난주 왜 많이 썼어?', 'Luke관이랑 비슷한 건물 비교해 줘', '지난주 전기 사용량 Top 5 건물'],
  pin_suggestion: null,
};

const top5: AskResponse = {
  answer: '지난주(12/4~12/10) 전기 사용량 1위는 Luke관(30,410 kWh)입니다. 2위 Hilton관보다 18% 많습니다.',
  intent: 'ranking',
  widgets: [
    {
      id: 'r1',
      type: 'bar',
      title: '지난주 전기 사용량 Top 5',
      size: 'md',
      order: 1,
      x: 'building',
      y: 'kwh',
      unit: 'kWh',
      data: [
        { building: 'Luke', kwh: 30410 },
        { building: 'Hilton', kwh: 25780 },
        { building: 'Bernice', kwh: 22100 },
        { building: 'Juan', kwh: 19840 },
        { building: 'Kyle', kwh: 17320 },
      ],
    },
    {
      id: 'r2',
      type: 'table',
      title: '상세',
      size: 'md',
      order: 2,
      y: ['building', 'kwh', 'kwh_per_sqm', 'won'],
      data: [
        { building: 'Luke', kwh: 30410, kwh_per_sqm: 15.2, won: 3801250 },
        { building: 'Hilton', kwh: 25780, kwh_per_sqm: 4.3, won: 3222500 },
        { building: 'Bernice', kwh: 22100, kwh_per_sqm: 2.4, won: 2762500 },
        { building: 'Juan', kwh: 19840, kwh_per_sqm: 2.6, won: 2480000 },
        { building: 'Kyle', kwh: 17320, kwh_per_sqm: 2.9, won: 2165000 },
      ],
    },
  ],
  trace: [
    { step: 'classify', tool: 'llm', input: '지난주 전기 사용량 Top 5 건물', output_summary: 'intent=ranking, meter=electricity, period=last_week', ms: 640 },
    {
      step: 'query',
      tool: 'top_buildings',
      input: "SELECT building, SUM(kwh) AS kwh FROM energy_daily WHERE meter='electricity' AND date BETWEEN '2017-12-04' AND '2017-12-10' GROUP BY 1 ORDER BY 2 DESC LIMIT 5",
      output_summary: '5 rows',
      ms: 85,
    },
    { step: 'plan_widgets', tool: 'rules', input: 'ranking', output_summary: 'bar + table', ms: 2 },
    { step: 'compose', tool: 'llm', input: '5 rows', output_summary: '답변 생성', ms: 820 },
  ],
  suggestions: ['Luke관 지난주 왜 많이 썼어?', '면적당으로 다시 보여줘'],
  pin_suggestion: null,
};

let askCount = 0;
export function askMock(question: string): AskResponse {
  askCount++;
  const base = /왜|이상|원인/.test(question) ? { ...briefing, intent: 'explain' } : top5;
  return {
    ...base,
    answer: base.answer,
    pin_suggestion: askCount >= 3 ? { question } : null,
  };
}

export const dashboards = new Map<string, Dashboard[]>([
  ['u1', [{ dashboardId: 'd1', name: '월요일 아침 점검', questions: ['지난주 전기 사용량 Top 5 건물', 'Luke관 지난주 왜 많이 썼어?'], createdAt: 1763604000 }]],
]);
