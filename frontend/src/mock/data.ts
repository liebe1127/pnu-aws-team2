import type { AskResponse, Dashboard, MetaResponse, WidgetSpec } from '@/lib/types';
import raw from './pnu-buildings.json';

/**
 * 부산대 장전캠퍼스 mock (가상 데이터).
 * pnu-buildings.json = pnu_건물별 데이터_20261120 의 pnu_buildings + pnu_monthly (64개 건물, 2026-01 ~ 2026-10).
 * 단위 kWh, 전기 단일 미터. 기대 사용량은 데이터에 없어서 mock 은 "앞뒤 달 평균"으로 대신한다.
 */
interface Row {
  code: string;
  name: string;
  sqm: number;
  group: string;
  below: number | null;
  above: number | null;
  built: number | null;
  monthly: number[];
}
const MONTHS: string[] = raw.months;
const ROWS: Row[] = raw.buildings as Row[];
/** 이 비율 이상(이웃 달 평균 대비)이면 '주의'. 실제 기준은 데이터 담당(C)이 정한다. */
const WARN_RATIO = 1.4;

const monthNo = (m: string) => `${Number(m.slice(5))}월`;
const monthEnd = (m: string) => {
  const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5)), 0).getDate();
  return `${m}-${String(d).padStart(2, '0')}`;
};
const won = (n: number) => Math.round(n);

/** 건물의 가장 두드러진 달: 앞뒤 달 평균 대비 비율이 가장 큰 달 (양 끝 달은 제외) */
function peak(r: Row) {
  let best = { i: 1, ratio: 0, expected: 0, excess: 0 };
  for (let i = 1; i < r.monthly.length - 1; i++) {
    const expected = (r.monthly[i - 1] + r.monthly[i + 1]) / 2;
    const ratio = r.monthly[i] / expected;
    if (ratio > best.ratio) best = { i, ratio, expected, excess: r.monthly[i] - expected };
  }
  return best;
}

export const meta: MetaResponse = {
  today: '2026-10-31',
  campus: '부산대 장전캠퍼스',
  period: ['2026-01-01', '2026-10-31'],
  meters: ['electricity'],
  buildings: ROWS.map((r) => ({
    building_code: r.code,
    name: r.name,
    use: r.group,
    sqm: r.sqm,
    floors_above: r.above,
    floors_below: r.below,
  })),
  data_quality: { rows: 466944, buildings: ROWS.length },
};

const peaks = new Map(ROWS.map((r) => [r.code, peak(r)]));
const warnRows = ROWS.filter((r) => (peaks.get(r.code)?.ratio ?? 0) >= WARN_RATIO).sort(
  (a, b) => (peaks.get(b.code)?.excess ?? 0) - (peaks.get(a.code)?.excess ?? 0),
);
const LAST = MONTHS.length - 1;

const mapData = ROWS.map((r) => {
  const p = peaks.get(r.code)!;
  return {
    building_code: r.code,
    name: r.name,
    value: Number(((p.ratio - 1) * 100).toFixed(1)), // 앞뒤 달 평균 대비 최대 증가율 %
    kwh: r.monthly[LAST],
    level: p.ratio >= WARN_RATIO ? 'warn' : 'normal',
  };
});

function monthlyLine(r: Row, title: string): WidgetSpec {
  const p = peaks.get(r.code)!;
  return {
    id: 'm-line',
    type: 'line',
    title,
    size: 'lg',
    order: 3,
    x: 'month',
    y: ['실제', '예상'],
    unit: 'kWh',
    data: MONTHS.map((m, i) => {
      const exp = i > 0 && i < LAST ? (r.monthly[i - 1] + r.monthly[i + 1]) / 2 : r.monthly[i];
      return { month: m, 실제: won(r.monthly[i]), 예상: won(exp) };
    }),
    highlight: { from: MONTHS[p.i], to: MONTHS[p.i], label: '이상 구간' },
  };
}

const top = warnRows[0] ?? ROWS[0];

export const briefing: AskResponse = {
  answer:
    `오늘 볼 이상 ${warnRows.length}건입니다. ` +
    warnRows
      .map((r, i) => {
        const p = peaks.get(r.code)!;
        return `${'①②③④⑤'[i]} ${r.name}: ${monthNo(MONTHS[p.i])} 전기 사용량이 앞뒤 달 평균보다 ${Math.round((p.ratio - 1) * 100)}% 많았습니다(약 +${won(p.excess).toLocaleString('ko-KR')} kWh).`;
      })
      .join(' '),
  intent: 'briefing',
  widgets: [
    {
      id: 'b1',
      type: 'kpi',
      title: '이상 요약',
      size: 'lg',
      order: 1,
      data: [
        ...warnRows.map((r) => {
          const p = peaks.get(r.code)!;
          return {
            label: `${r.name} ${monthNo(MONTHS[p.i])}`,
            value: won(r.monthly[p.i]),
            unit: 'kWh',
            delta_pct: Number(((p.ratio - 1) * 100).toFixed(1)),
            sub: '앞뒤 달 평균 대비',
          };
        }),
        {
          label: '분석 기간 전체',
          value: won(ROWS.reduce((s, r) => s + r.monthly.reduce((a, b) => a + b, 0), 0)),
          unit: 'kWh',
          delta_pct: null,
          sub: `분석 기간 ${meta.period[0]} ~ ${meta.period[1]}`,
        },
      ],
    },
    { id: 'b2', type: 'campus_map', title: '캠퍼스 전체 상태', size: 'lg', order: 2, data: mapData },
    {
      id: 'b2b',
      type: 'bar',
      title: '예상보다 더 쓴 양',
      size: 'md',
      order: 2,
      x: 'label',
      y: 'excess_kwh',
      unit: 'kWh',
      data: warnRows.map((r) => {
        const p = peaks.get(r.code)!;
        return { label: r.name, code: r.code, month: MONTHS[p.i], excess_kwh: won(p.excess) };
      }),
    },
    monthlyLine(top, `${top.name} 월별 전기 사용량: 실제 vs 예상`),
  ],
  trace: [
    { step: 'briefing', tool: 'detect_anomaly', input: `campus=부산대 장전, period=${meta.period.join('~')}`, output_summary: `주의 건물 ${warnRows.length}개`, ms: 220 },
    { step: 'compose', tool: 'llm', input: 'anomaly summary', output_summary: '답변 생성', ms: 900 },
  ],
  suggestions: [`${top.name} 왜 많이 썼어?`, '최근 달 전기 사용량 Top 5 건물', `${top.name}이랑 비슷한 건물 비교해 줘`],
  pin_suggestion: null,
};

function explain(r: Row): AskResponse {
  const p = peaks.get(r.code)!;
  const m = MONTHS[p.i];
  const pct = (p.ratio - 1) * 100;
  return {
    answer:
      `${r.name}의 ${monthNo(m)} 전기 사용량은 ${won(r.monthly[p.i]).toLocaleString('ko-KR')} kWh로, 앞뒤 달 평균(${won(p.expected).toLocaleString('ko-KR')} kWh)보다 ${pct.toFixed(0)}% 많았습니다. ` +
      `설비 데이터가 없어 원인은 확정할 수 없습니다. 같은 달에 비슷한 건물도 늘었는지 비교해 보세요. (기준: 앞뒤 달 평균)`,
    intent: 'explain',
    widgets: [
      {
        id: 'e1',
        type: 'kpi',
        title: `${r.name} ${monthNo(m)} 전기 (${m}-01 ~ ${monthEnd(m)})`,
        size: 'lg',
        order: 1,
        data: [
          { label: '실제 사용량', value: won(r.monthly[p.i]), unit: 'kWh', delta_pct: Number(pct.toFixed(1)), sub: '앞뒤 달 평균 대비' },
          { label: '예상 사용량', value: won(p.expected), unit: 'kWh', delta_pct: null, sub: '앞뒤 달 평균' },
        ],
      },
      monthlyLine(r, `${r.name} 월별 전기 사용량: 실제 vs 예상`),
      {
        id: 'e3',
        type: 'table',
        title: '월별 상세',
        size: 'md',
        order: 4,
        y: ['month', 'kwh', 'kwh_per_sqm'],
        data: MONTHS.map((mm, i) => ({ month: mm, kwh: won(r.monthly[i]), kwh_per_sqm: Number((r.monthly[i] / r.sqm).toFixed(1)) })),
      },
    ],
    trace: [
      { step: 'understand', tool: 'llm', input: `${r.name} 왜 많이 썼어?`, output_summary: `intent=explain, building=${r.code}`, ms: 640 },
      {
        step: 'sql',
        tool: 'monthly_usage',
        input: `SELECT month, kwh FROM pnu_monthly WHERE building_code='${r.code}' ORDER BY month LIMIT 12`,
        output_summary: `${MONTHS.length} rows`,
        ms: 85,
      },
      { step: 'compose', tool: 'llm', input: 'monthly rows', output_summary: '답변 생성', ms: 820 },
    ],
    suggestions: [`${r.name}이랑 비슷한 건물 비교해 줘`, '최근 달 전기 사용량 Top 5 건물'],
    pin_suggestion: null,
  };
}

const sorted5 = [...ROWS].sort((a, b) => b.monthly[LAST] - a.monthly[LAST]).slice(0, 5);
const top5: AskResponse = {
  answer: `${monthNo(MONTHS[LAST])} 전기 사용량 1위는 ${sorted5[0].name}(${won(sorted5[0].monthly[LAST]).toLocaleString('ko-KR')} kWh)입니다.`,
  intent: 'ranking',
  widgets: [
    {
      id: 'r1',
      type: 'bar',
      title: `${monthNo(MONTHS[LAST])} 전기 사용량 Top 5`,
      size: 'md',
      order: 1,
      x: 'building',
      y: 'kwh',
      unit: 'kWh',
      data: sorted5.map((r) => ({ building: r.name, kwh: won(r.monthly[LAST]) })),
    },
    {
      id: 'r2',
      type: 'table',
      title: '상세',
      size: 'md',
      order: 2,
      y: ['building', 'kwh', 'kwh_per_sqm'],
      data: sorted5.map((r) => ({ building: r.name, kwh: won(r.monthly[LAST]), kwh_per_sqm: Number((r.monthly[LAST] / r.sqm).toFixed(1)) })),
    },
  ],
  trace: [
    { step: 'understand', tool: 'llm', input: '최근 달 전기 사용량 Top 5 건물', output_summary: 'intent=ranking, period=last_month', ms: 640 },
    {
      step: 'sql',
      tool: 'top_buildings',
      input: `SELECT building_code, SUM(kwh) AS kwh FROM pnu_monthly WHERE month='${MONTHS[LAST]}' GROUP BY 1 ORDER BY 2 DESC LIMIT 5`,
      output_summary: '5 rows',
      ms: 85,
    },
    { step: 'compose', tool: 'llm', input: '5 rows', output_summary: '답변 생성', ms: 820 },
  ],
  suggestions: [`${top.name} 왜 많이 썼어?`, '면적당으로 다시 보여줘'],
  pin_suggestion: null,
};

/** 질문에서 건물 찾기: 이름(긴 것 먼저) → 번호 */
function findBuilding(q: string): Row | undefined {
  const byName = [...ROWS].sort((a, b) => b.name.length - a.name.length).find((r) => q.includes(r.name));
  if (byName) return byName;
  const code = q.match(/\b(\d{3}(?:-\d)?)\b/)?.[1];
  return code ? ROWS.find((r) => r.code === code) : undefined;
}

let askCount = 0;
export function askMock(question: string): AskResponse {
  askCount++;
  const base = /왜|이상|원인/.test(question) ? explain(findBuilding(question) ?? top) : top5;
  return { ...base, pin_suggestion: askCount >= 3 ? { question } : null };
}

export const dashboards = new Map<string, Dashboard[]>([
  ['u1', [{ dashboardId: 'd1', name: '월요일 아침 점검', questions: ['최근 달 전기 사용량 Top 5 건물', `${top.name} 왜 많이 썼어?`], createdAt: 1763604000 }]],
]);

/** 현장 목록(mock). '?dataset=farm-demo'로 축사 용어 프로필을 시험한다 */
export const datasets = [
  { id: 'pnu', name: '부산대 장전캠퍼스', domain: 'campus' },
  { id: 'farm-demo', name: '○○ 축사 (시험용 가짜 프로필)', domain: 'livestock' },
];

export function metaFor(ds: string): MetaResponse {
  if (ds !== 'farm-demo') return meta;
  return {
    ...meta,
    profile: {
      id: 'farm-demo', name: '○○ 축사 (시험용)', domain: 'livestock',
      terms: { site: '농장', unit: '동', subunit: '칸', schedule: '사육 일정', occupied: '입식' },
      meters: { electricity: { label: '전기', unit: 'kWh' }, water: { label: '물', unit: 'm³' } },
      checks: ['환기팬·보온등 가동 기록', '급수 누수'],
      data_label: '시험용 가짜 프로필',
    },
  };
}
