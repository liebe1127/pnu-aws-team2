'use client';

import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  type Plugin,
} from 'chart.js';
import { Bar, Line } from 'react-chartjs-2';
import type { Highlight, WidgetSpec } from '@/lib/types';

ChartJS.register(CategoryScale, LinearScale, BarElement, LineElement, PointElement, Tooltip, Legend, Filler);
ChartJS.defaults.color = '#526174';
ChartJS.defaults.borderColor = '#E5EAF0';
ChartJS.defaults.font.family = "'Noto Sans KR', system-ui, sans-serif";
ChartJS.defaults.font.size = 13;

// 디자인 토큰 (docs/design/brief.md 추천안 A)
export const SERIES = ['#007F7B', '#2563EB', '#7C3AED', '#A65A00', '#B83280', '#455A74'];
export const EXPECTED = '#69788C';
export const STATUS = { normal: '#237A50', warn: '#8A5700', alert: '#B42318' } as const;

export function fmt(v: unknown, digits = 1): string {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '—';
    if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString('ko-KR');
    if (Number.isInteger(v)) return String(v);
    return v.toFixed(Math.abs(v) < 10 ? Math.max(digits, 2) : digits);
  }
  if (v === null || v === undefined || v === '') return '—';
  return String(v);
}

export const yList = (y: WidgetSpec['y']): string[] => (Array.isArray(y) ? y : y ? [y] : []);

/** 기준선(예상·직전 기간)은 회색 점선 — 선의 '의미'로 스타일을 정한다 */
const isBaseline = (name: string) => /예상|직전/.test(name);

// line 차트 highlight 구간: 옅은 빨강 + 텍스트 라벨
const highlightPlugin: Plugin<'line'> = {
  id: 'team2Highlight',
  beforeDatasetsDraw(chart, _args, opts) {
    const h = (opts as { range?: Highlight | null }).range;
    if (!h) return;
    const labels = chart.data.labels as string[];
    const i0 = labels.findIndex((l) => String(l) >= h.from);
    let i1 = -1;
    labels.forEach((l, i) => {
      if (String(l) <= h.to) i1 = i;
    });
    if (i0 < 0 || i1 < i0) return;
    const x = chart.scales.x;
    const area = chart.chartArea;
    const step = labels.length > 1 ? (x.getPixelForValue(1) - x.getPixelForValue(0)) / 2 : 10;
    const left = Math.max(area.left, x.getPixelForValue(i0) - step);
    const right = Math.min(area.right, x.getPixelForValue(i1) + step);
    const ctx = chart.ctx;
    ctx.save();
    ctx.fillStyle = 'rgba(253, 236, 234, 0.9)';
    ctx.fillRect(left, area.top, right - left, area.bottom - area.top);
    if (h.label) {
      ctx.font = "600 12px 'Noto Sans KR', sans-serif";
      const tw = ctx.measureText(h.label).width;
      const bx = Math.min(left + 6, area.right - tw - 14);
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = STATUS.alert;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, area.top + 6, tw + 12, 20, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = STATUS.alert;
      ctx.fillText(h.label, bx + 6, area.top + 20);
    }
    ctx.restore();
  },
};

// 막대 끝 값 표시
const endValuePlugin: Plugin<'bar'> = {
  id: 'team2EndValue',
  afterDatasetsDraw(chart, _args, opts) {
    const o = opts as { unit?: string; enabled?: boolean };
    if (!o.enabled) return;
    const ctx = chart.ctx;
    const horizontal = chart.options.indexAxis === 'y';
    chart.data.datasets.forEach((ds, di) => {
      const meta = chart.getDatasetMeta(di);
      meta.data.forEach((el, i) => {
        const v = ds.data[i] as number;
        if (v === null || v === undefined) return;
        const p = el.getProps(['x', 'y', 'base'], true) as { x: number; y: number; base: number };
        ctx.save();
        ctx.font = "500 12px 'Noto Sans KR', sans-serif";
        ctx.fillStyle = '#172B4D';
        ctx.textBaseline = 'middle';
        const label = `${fmt(v)}${o.unit && o.unit !== '명' ? '' : ''}`;
        if (horizontal) {
          ctx.textAlign = v >= 0 ? 'left' : 'right';
          ctx.fillText(label, p.x + (v >= 0 ? 6 : -6), p.y);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(label, p.x, p.y - 10);
        }
        ctx.restore();
      });
    });
  },
};

/** 의미에 따른 증감 색: 사용량 증가 = 나쁨(빨강), 감소 = 좋음(초록), 유동인구 등은 중립 */
export function deltaTone(delta: number, context: string): 'bad' | 'good' | 'neutral' {
  if (/승하차|유동|학기 대비|방학\(|명/.test(context)) return 'neutral';
  if (Math.abs(delta) < 0.05) return 'neutral';
  return delta > 0 ? 'bad' : 'good';
}

function KpiWidget({ w }: { w: WidgetSpec }) {
  return (
    <div className="kpis">
      {w.data.map((d, i) => {
        const delta = d.delta_pct as number | null | undefined;
        const ctx = `${w.title} ${d.label ?? ''} ${d.sub ?? ''} ${d.unit ?? ''}`;
        const tone = typeof delta === 'number' ? deltaTone(delta, ctx) : 'neutral';
        if (d.value === null || d.value === undefined) return null; // 값 없는 카드는 만들지 않는다
        return (
          <div className="kpi" key={i}>
            <div className="label">{String(d.label ?? '')}</div>
            <div className="value">
              {fmt(d.value)}
              <small>{String(d.unit ?? w.unit ?? '')}</small>
            </div>
            {typeof delta === 'number' ? (
              <div className={`delta ${tone}`}>
                {delta > 0 ? '+' : ''}
                {delta.toFixed(1)}% <span>{String(d.sub ?? '')}</span>
              </div>
            ) : (
              d.sub ? <div className="delta neutral"><span>{String(d.sub)}</span></div> : null
            )}
          </div>
        );
      })}
    </div>
  );
}

const TIME_KEYS = new Set(['month', 'hour', 'date', 'time', 'period']);

export function BarWidget({ w, height }: { w: WidgetSpec; height?: number }) {
  const xKey = w.x || Object.keys(w.data[0] || {})[0];
  const ys = yList(w.y);
  const labels = w.data.map((d) => String(d[xKey] ?? ''));
  // 순위·항목 비교 = 가로 막대 (시간 축은 세로 막대 유지)
  const horizontal = !TIME_KEYS.has(xKey) && w.data.length >= 3;
  const data = {
    labels,
    datasets: ys.map((y, i) => ({
      label: y,
      data: w.data.map((d) => (d[y] === null || d[y] === undefined ? null : Number(d[y]))),
      backgroundColor: w.data.map((d) => {
        if (d.is_target) return SERIES[0];
        if (ys.length === 1 && w.data.some((x) => x.is_target)) return '#B8C4D2';
        if (/\(방학\)/.test(String(d[xKey] ?? ''))) return '#9AA7B8';
        return SERIES[i % SERIES.length];
      }),
      borderRadius: 3,
      maxBarThickness: horizontal ? 22 : 36,
    })),
  };
  const h = height ?? (horizontal ? Math.max(180, labels.length * 30 + 40) : 240);
  return (
    <div className="chart-box" style={{ height: h }}>
      <Bar
        data={data}
        plugins={[endValuePlugin]}
        options={{
          indexAxis: horizontal ? 'y' : 'x',
          responsive: true,
          maintainAspectRatio: false,
          layout: { padding: { right: horizontal ? 56 : 0, top: horizontal ? 0 : 18 } },
          plugins: {
            legend: { display: ys.length > 1 },
            tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(horizontal ? c.parsed.x : c.parsed.y)} ${w.unit ?? ''}` } },
            // @ts-expect-error custom plugin options
            team2EndValue: { enabled: labels.length <= 14, unit: w.unit },
          },
          scales: horizontal
            ? { x: { beginAtZero: true, grid: { color: '#E5EAF0' }, title: { display: !!w.unit, text: w.unit } }, y: { grid: { display: false } } }
            : { y: { beginAtZero: true, grid: { color: '#E5EAF0' }, title: { display: !!w.unit, text: w.unit } }, x: { grid: { display: false } } },
        }}
      />
    </div>
  );
}

export function LineWidget({ w, height = 260 }: { w: WidgetSpec; height?: number }) {
  const xKey = w.x || Object.keys(w.data[0] || {})[0];
  const ys = yList(w.y);
  let ci = 0;
  const data = {
    labels: w.data.map((d) => String(d[xKey] ?? '')),
    datasets: ys.map((y) => {
      const base = isBaseline(y);
      const color = base ? EXPECTED : SERIES[ci++ % SERIES.length];
      return {
        label: y,
        data: w.data.map((d) => (d[y] === null || d[y] === undefined ? null : Number(d[y]))),
        borderColor: color,
        backgroundColor: color,
        borderDash: base ? [6, 4] : undefined,
        borderWidth: base ? 2 : 2.5,
        pointRadius: 0,
        pointHoverRadius: 4,
        tension: 0,
        spanGaps: false,
      };
    }),
  };
  return (
    <div className="chart-box" style={{ height }}>
      <Line
        data={data}
        plugins={[highlightPlugin]}
        options={{
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: ys.length > 1, position: 'top', align: 'end', labels: { usePointStyle: true, pointStyle: 'line', boxWidth: 28 } },
            tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.parsed.y)} ${w.unit ?? ''}` } },
            // @ts-expect-error custom plugin options
            team2Highlight: { range: w.highlight ?? null },
          },
          scales: {
            x: { ticks: { maxTicksLimit: 8, maxRotation: 0 }, grid: { display: false } },
            y: { grid: { color: '#E5EAF0' }, title: { display: !!w.unit, text: w.unit } },
          },
        }}
      />
    </div>
  );
}

// 표 머리글 한국어 이름 (없으면 원래 열 이름)
export const COL_KO: Record<string, string> = {
  building: '건물', value: '값', use: '용도', cluster: '패턴 묶음', meter: '미터', anomaly_days: '이상 일수',
  max_z: '최대 z', excess_kwh: '초과 kWh', excess_pct: '예상 대비 %', n: '건물 수', night_ratio: '야간/주간',
  weekend_ratio: '주말/평일', kwh_per_sqm_2017: '2017 kWh/m²', desc: '설명', address: '지번', building_name: '건물명',
  stores: '상가 수', main_category: '주 업종', main: '업종', term_kwh: '학기 월평균 kWh', break_kwh: '방학 월평균 kWh',
  break_change_pct: '방학 증감 %', peer_median_pct: '업종 중앙값 %', excess_vs_peers: '이웃 대비 %p',
  store: '상호', subcategory: '업종', floor: '층', rows: '행 수', buildings: '건물 수', site: '캠퍼스',
};

const signed = new Set(['break_change_pct', 'peer_median_pct', 'excess_vs_peers', 'excess_pct']);

export function TableWidget({ w, onRow, selected }: { w: WidgetSpec; onRow?: (row: Record<string, unknown>) => void; selected?: string }) {
  const cols = yList(w.y).length ? yList(w.y) : Object.keys(w.data[0] || {});
  const xKey = w.x || cols[0];
  return (
    <div className="table-wrap">
      <table className="t">
        <thead>
          <tr>{cols.map((c) => <th key={c} className={typeof w.data[0]?.[c] === 'number' ? 'num' : ''}>{COL_KO[c] ?? c}</th>)}</tr>
        </thead>
        <tbody>
          {w.data.map((row, i) => (
            <tr
              key={i}
              className={`${onRow ? 'clickable' : ''} ${selected && String(row[xKey]) === selected ? 'sel' : ''}`}
              onClick={onRow ? () => onRow(row) : undefined}
            >
              {cols.map((c) => {
                const v = row[c];
                const n = typeof v === 'number';
                const cls = n ? `num ${(c === 'break_change_pct' || c === 'excess_vs_peers' || c === 'excess_pct') && v > 0 ? 'pos' : ''}` : '';
                return (
                  <td key={c} className={cls}>
                    {n && signed.has(c) && v > 0 ? '+' : ''}
                    {fmt(v, 1)}
                    {n && c === 'excess_vs_peers' ? '%p' : n && signed.has(c) ? '%' : ''}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 점 지도. dense(점 많음) = 작은 점, compact = 근거 패널용 미니 지도 */
/**
 * 가상 배치 좌표 정리. 좌표가 한 점(범위 < 2%p)이면 이름순 격자, 좁은 영역(< 60%p)에 몰려 있으면
 * 그 영역을 지도 전체로 늘린다. 이미 넓게 퍼져 있으면 빈 Map(원래 좌표 사용).
 */
function virtualLayout(data: Record<string, unknown>[]): Map<Record<string, unknown>, [number, number]> {
  const out = new Map<Record<string, unknown>, [number, number]>();
  if (data.length < 2) return out;
  const xs = data.map((d) => Number(d.x_pct ?? 50));
  const ys = data.map((d) => Number(d.y_pct ?? 50));
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const spread = Math.max(x1 - x0, y1 - y0);
  if (spread >= 60) return out;
  if (spread < 2) {
    const sorted = [...data].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const cols = Math.ceil(Math.sqrt(sorted.length * 1.6));
    const rows = Math.max(Math.ceil(sorted.length / cols), 1);
    sorted.forEach((d, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      out.set(d, [4 + (c + 0.5) * (92 / cols), 6 + (r + 0.5) * (88 / rows)]);
    });
    return out;
  }
  const sx = x1 - x0 || 1;
  const sy = y1 - y0 || 1;
  data.forEach((d, i) => out.set(d, [6 + ((xs[i] - x0) / sx) * 88, 8 + ((ys[i] - y0) / sy) * 84]));
  return out;
}

export function CampusMap({
  w,
  onAsk,
  selected,
  compact = false,
  aspect = 56.25,
}: {
  w: WidgetSpec;
  onAsk?: (q: string, row: Record<string, unknown>) => void;
  selected?: string;
  compact?: boolean;
  aspect?: number;
}) {
  const dense = w.data.length > 80;
  // 좌표가 한 점에 몰려 있으면(BDG2는 site당 좌표 하나) 이름순 격자로 가상 배치한다
  const pos = virtualLayout(w.data);
  const tops = [...w.data]
    .filter((d) => d.level === 'alert')
    .sort((a, b) => Number(b.value ?? 0) - Number(a.value ?? 0))
    .slice(0, compact ? 0 : 3)
    .map((d) => String(d.name));
  const labelled = new Set<string>([...tops, ...(selected ? [selected] : [])]);
  const order = [...w.data].sort((a, b) => rank(a) - rank(b) || (String(a.name) === selected ? 1 : 0));
  const H = aspect;
  return (
    <div className={`map ${compact ? 'compact' : ''}`}>
      <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" role="img" aria-label={w.title}>
        <rect width="100" height={H} fill="#F8FAFC" />
        {order.map((d, i) => {
          const [px, py] = pos.get(d) ?? [Number(d.x_pct ?? 50), Number(d.y_pct ?? 50)];
          const x = 2 + px * 0.96;
          const y = (2 + py * 0.96) * (H / 100);
          const level = String(d.level ?? 'normal') as keyof typeof STATUS;
          const isSel = selected && String(d.name) === selected;
          const base = dense ? 0.42 : compact ? 0.9 : 1.1;
          const r = isSel ? base * 2.4 : level === 'alert' ? base * 1.7 : level === 'warn' ? base * 1.3 : base;
          const color = STATUS[level] || STATUS.normal;
          const q = String(d.ask ?? `${d.name} 지난주 왜 많이 썼어?`);
          return (
            <g key={i} className="pt" onClick={onAsk ? () => onAsk(q, d) : undefined} style={{ cursor: onAsk ? 'pointer' : 'default' }}>
              <title>{`${d.name} · ${fmt(d.value, 1)}${d.category ? ' · ' + d.category : ''}${d.meter ? ' · ' + d.meter : ''}`}</title>
              {(level === 'alert' || isSel) && (
                <circle cx={x} cy={y} r={r + (dense ? 0.7 : 1)} fill="none" stroke={isSel ? '#172B4D' : color} strokeWidth={dense ? 0.22 : 0.3} />
              )}
              {level === 'warn' && !isSel ? (
                <path d={`M${x} ${y - r * 1.2} L${x + r * 1.1} ${y + r * 0.8} L${x - r * 1.1} ${y + r * 0.8} Z`} fill={color} />
              ) : (
                <circle cx={x} cy={y} r={r} fill={isSel ? STATUS.alert : color} opacity={level === 'normal' && !isSel ? (dense ? 0.5 : 0.75) : 1} />
              )}
            </g>
          );
        })}
      </svg>
      {/* 라벨은 SVG 비율 왜곡을 피하려 HTML로 */}
      {order
        .filter((d) => labelled.has(String(d.name)))
        .map((d) => (
          <span
            key={`l-${d.name}`}
            className={`map-label ${String(d.name) === selected ? 'sel' : ''}`}
            style={{ left: `${2 + (pos.get(d)?.[0] ?? Number(d.x_pct ?? 50)) * 0.96}%`, top: `${2 + (pos.get(d)?.[1] ?? Number(d.y_pct ?? 50)) * 0.96}%` }}
          >
            {String(d.name)}
          </span>
        ))}
    </div>
  );
}

function rank(d: Record<string, unknown>) {
  return d.level === 'alert' ? 2 : d.level === 'warn' ? 1 : 0;
}

export default function Widget({ w, onAsk }: { w: WidgetSpec; onAsk: (q: string) => void }) {
  const size = w.size || (w.type === 'kpi' ? 'lg' : 'md');
  let body: React.ReactNode;
  if (!w.data || w.data.length === 0) body = <div className="empty">데이터 없음</div>;
  else if (w.type === 'kpi') body = <KpiWidget w={w} />;
  else if (w.type === 'bar') body = <BarWidget w={w} />;
  else if (w.type === 'line') body = <LineWidget w={w} />;
  else if (w.type === 'table') body = <TableWidget w={w} />;
  else if (w.type === 'campus_map') body = <CampusMap w={w} onAsk={(q) => onAsk(q)} />;
  else body = <div className="empty">지원하지 않는 위젯: {String(w.type)}</div>;
  return (
    <div className={`w ${size} ${w.type}`}>
      <h3>{w.title}</h3>
      {body}
      {w.note && <div className="note">{w.note}</div>}
      {w.type === 'campus_map' && !`${w.note ?? ''}${w.title ?? ''}`.includes('가상') && (
        <div className="note">핀 위치는 가상 배치입니다 (BDG2에는 캠퍼스당 좌표 하나뿐).</div>
      )}
    </div>
  );
}
