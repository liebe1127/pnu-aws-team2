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
ChartJS.defaults.color = '#8a96a3';
ChartJS.defaults.borderColor = '#2a333d';
ChartJS.defaults.font.family = "'Noto Sans KR', system-ui, sans-serif";

const SERIES = ['#3fb8c9', '#8a96a3', '#e0a43b', '#4fb477', '#b98ad6'];

function fmt(v: unknown, digits = 1): string {
  if (typeof v === 'number') {
    if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString('ko-KR');
    if (Number.isInteger(v)) return String(v);
    return v.toFixed(Math.abs(v) < 10 ? Math.max(digits, 2) : digits);
  }
  if (v === null || v === undefined) return '-';
  return String(v);
}

const yList = (y: WidgetSpec['y']): string[] => (Array.isArray(y) ? y : y ? [y] : []);

// line 차트에서 highlight 구간을 음영으로 그리는 플러그인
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
    ctx.fillStyle = 'rgba(229, 83, 75, 0.14)';
    ctx.fillRect(left, area.top, right - left, area.bottom - area.top);
    if (h.label) {
      ctx.fillStyle = '#e5534b';
      ctx.font = "12px 'Noto Sans KR', sans-serif";
      ctx.fillText(h.label, left + 4, area.bottom - 6);
    }
    ctx.restore();
  },
};

function KpiWidget({ w }: { w: WidgetSpec }) {
  return (
    <div className="kpis">
      {w.data.map((d, i) => {
        const delta = d.delta_pct as number | null | undefined;
        return (
          <div className="kpi" key={i}>
            <div className="label">{String(d.label ?? '')}</div>
            <div className="value">
              {fmt(d.value)}
              <small>{String(d.unit ?? w.unit ?? '')}</small>
            </div>
            {typeof delta === 'number' ? (
              <div className={`delta ${delta >= 0 ? 'up' : 'down'}`}>
                {delta >= 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(1)}% {String(d.sub ?? '')}
              </div>
            ) : (
              <div className="delta" style={{ color: 'var(--muted)' }}>{String(d.sub ?? '')}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function BarWidget({ w }: { w: WidgetSpec }) {
  const xKey = w.x || Object.keys(w.data[0] || {})[0];
  const ys = yList(w.y);
  const data = {
    labels: w.data.map((d) => String(d[xKey] ?? '')),
    datasets: ys.map((y, i) => ({
      label: y,
      data: w.data.map((d) => Number(d[y] ?? 0)),
      backgroundColor: SERIES[i % SERIES.length],
      borderRadius: 3,
    })),
  };
  return (
    <div className="chart-box">
      <Bar
        data={data}
        options={{
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: ys.length > 1 },
            tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.parsed.y)} ${w.unit ?? ''}` } },
          },
          scales: { y: { beginAtZero: true, title: { display: !!w.unit, text: w.unit } } },
        }}
      />
    </div>
  );
}

function LineWidget({ w }: { w: WidgetSpec }) {
  const xKey = w.x || Object.keys(w.data[0] || {})[0];
  const ys = yList(w.y);
  const data = {
    labels: w.data.map((d) => String(d[xKey] ?? '')),
    datasets: ys.map((y, i) => ({
      label: y,
      data: w.data.map((d) => (d[y] === null || d[y] === undefined ? null : Number(d[y]))),
      borderColor: SERIES[i % SERIES.length],
      backgroundColor: SERIES[i % SERIES.length],
      borderDash: i === 1 ? [5, 4] : undefined,
      pointRadius: w.data.length > 40 ? 0 : 2,
      borderWidth: 2,
      tension: 0.25,
    })),
  };
  return (
    <div className="chart-box">
      <Line
        data={data}
        plugins={[highlightPlugin]}
        options={{
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: ys.length > 1, labels: { usePointStyle: true, pointStyle: 'line' } },
            tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.parsed.y)} ${w.unit ?? ''}` } },
            // @ts-expect-error custom plugin options
            team2Highlight: { range: w.highlight ?? null },
          },
          scales: {
            x: { ticks: { maxTicksLimit: 10 } },
            y: { title: { display: !!w.unit, text: w.unit } },
          },
        }}
      />
    </div>
  );
}

// 표 머리글 한국어 이름 (없으면 원래 열 이름)
const COL_KO: Record<string, string> = {
  building: '건물', value: '값', use: '용도', cluster: '패턴 묶음', meter: '미터', anomaly_days: '이상 일수',
  max_z: '최대 z', excess_kwh: '초과 kWh', excess_pct: '예상 대비 %', n: '건물 수', night_ratio: '야간/주간',
  weekend_ratio: '주말/평일', kwh_per_sqm_2017: '2017 kWh/m²', desc: '설명', address: '지번', building_name: '건물명',
  stores: '상가 수', main_category: '주 업종', main: '주 업종', term_kwh: '학기 월평균 kWh', break_kwh: '방학 월평균 kWh',
  break_change_pct: '방학 증감 %', peer_median_pct: '같은 업종 중앙값 %', excess_vs_peers: '이웃 대비 %p',
  store: '상호', subcategory: '업종', floor: '층', rows: '행 수', buildings: '건물 수',
};

function TableWidget({ w }: { w: WidgetSpec }) {
  const cols = yList(w.y).length ? yList(w.y) : Object.keys(w.data[0] || {});
  return (
    <div className="table-wrap">
      <table className="t">
        <thead>
          <tr>{cols.map((c) => <th key={c}>{COL_KO[c] ?? c}</th>)}</tr>
        </thead>
        <tbody>
          {w.data.map((row, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c} className={typeof row[c] === 'number' ? 'num' : ''}>{fmt(row[c], 2)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const LEVEL_COLOR: Record<string, string> = { normal: '#4fb477', warn: '#e0a43b', alert: '#e5534b' };

function CampusMapWidget({ w, onAsk }: { w: WidgetSpec; onAsk: (q: string) => void }) {
  return (
    <div className="map">
      <svg viewBox="0 0 100 56.25" preserveAspectRatio="none" role="img" aria-label={w.title}>
        <defs>
          <pattern id="g" width="10" height="10" patternUnits="userSpaceOnUse">
            <path d="M10 0H0V10" fill="none" stroke="#2a333d" strokeWidth="0.15" />
          </pattern>
        </defs>
        <rect width="100" height="56.25" fill="url(#g)" />
        {(() => {
          // 점이 많으면(실제 상권 지도) 작은 점 + 상위 이상 지점만 이름 표시
          const dense = w.data.length > 80;
          const labelled = new Set(
            dense
              ? [...w.data].filter((d) => d.level === 'alert').sort((a, b) => Number(b.value ?? 0) - Number(a.value ?? 0)).slice(0, 8).map((d) => d.name)
              : w.data.map((d) => d.name)
          );
          const order = [...w.data].sort((a, b) => (a.level === 'alert' ? 1 : 0) - (b.level === 'alert' ? 1 : 0));
          return order.map((d, i) => {
            const x = Number(d.x_pct ?? 50);
            const y = (Number(d.y_pct ?? 50) / 100) * 56.25;
            const level = String(d.level ?? 'normal');
            const r = dense ? (level === 'alert' ? 1.0 : level === 'warn' ? 0.6 : 0.35) : level === 'alert' ? 2.2 : level === 'warn' ? 1.8 : 1.4;
            const ask = String(d.ask ?? `${d.name} 지난주 왜 많이 썼어?`);
            return (
              <g key={i} style={{ cursor: 'pointer' }} onClick={() => onAsk(ask)}>
                <title>{`${d.name} · ${fmt(d.value, 2)}${d.category ? ' · ' + d.category : ''}${d.meter ? ' · ' + d.meter : ''}`}</title>
                {level === 'alert' && !dense && <circle cx={x} cy={y} r={r + 1.4} fill="none" stroke={LEVEL_COLOR.alert} strokeWidth="0.3" opacity="0.6" />}
                <circle cx={x} cy={y} r={r} fill={LEVEL_COLOR[level] || LEVEL_COLOR.normal} opacity={dense && level === 'normal' ? 0.55 : 1} />
                {labelled.has(d.name) && (
                  <text x={x} y={y + r + (dense ? 1.6 : 2.4)} fontSize={dense ? 1.3 : 1.9} fill="#c7d2dc" textAnchor="middle">{String(d.name ?? '')}</text>
                )}
              </g>
            );
          });
        })()}
      </svg>
    </div>
  );
}

export default function Widget({ w, onAsk }: { w: WidgetSpec; onAsk: (q: string) => void }) {
  const size = w.size || (w.type === 'kpi' ? 'lg' : 'md');
  let body: React.ReactNode;
  if (!w.data || w.data.length === 0) body = <div className="empty">데이터 없음</div>;
  else if (w.type === 'kpi') body = <KpiWidget w={w} />;
  else if (w.type === 'bar') body = <BarWidget w={w} />;
  else if (w.type === 'line') body = <LineWidget w={w} />;
  else if (w.type === 'table') body = <TableWidget w={w} />;
  else if (w.type === 'campus_map') body = <CampusMapWidget w={w} onAsk={onAsk} />;
  else body = <div className="empty">지원하지 않는 위젯: {String(w.type)}</div>;
  return (
    <div className={`w ${size}`}>
      <h3>{w.title}</h3>
      {body}
      {w.note && <div className="note">{w.note}</div>}
    </div>
  );
}
