'use client';
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Line, LineChart, ReferenceArea, Tooltip, XAxis, YAxis } from 'recharts';
import { EU, T, getProfile, roomSuffix, twinName } from '@/lib/terms';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { ChartContainer, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { WidgetSpec } from '@/lib/types';
import { useTheme } from './ThemeToggle';

// 차트 색 (테마별). SVG 속성에는 CSS 변수가 안정적으로 먹지 않아 값으로 둔다. 다크 = IT관 HUD, 라이트 = 같은 구조 밝은 버전
const PALETTE = {
  dark: {
    series: ['#00F5FF', '#F7EF4A', '#F472B6', '#EC8A30', '#C4B5FD', '#94A3B8'], expected: '#94A3B8',
    grid: 'rgba(148,163,184,0.18)', ink: '#E5E7EB', sub: '#94A3B8', alert: '#FF2E63', hlFill: 'rgba(255,46,99,0.16)', labelBg: '#0B1220', soft: '#F7C24A', softFill: 'rgba(247,194,74,0.14)',
    cursor: 'rgba(148,163,184,0.12)', muted: '#475569', mapBg: '#05090F',
  },
  light: {
    series: ['#0E7490', '#2563EB', '#7C3AED', '#A65A00', '#B83280', '#455A74'], expected: '#64748B',
    grid: '#E2E8F0', ink: '#0F172A', sub: '#475569', alert: '#BE123C', hlFill: '#FDE2E7', labelBg: '#FFFFFF', soft: '#B45309', softFill: '#FEF3C7',
    cursor: '#EEF2F7', muted: '#A9B6C4', mapBg: '#F8FAFC',
  },
} as const;
export function usePalette() {
  return PALETTE[useTheme()];
}
export const SERIES = PALETTE.light.series;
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

/** 의미에 따른 증감 색: 사용량 증가 = 나쁨(빨강), 감소 = 좋음(파랑), 유동인구 등은 중립 */
export function deltaTone(delta: number, context: string): 'bad' | 'good' | 'neutral' {
  if (/승하차|유동|학기 대비|방학\(|명/.test(context)) return 'neutral';
  if (Math.abs(delta) < 0.05) return 'neutral';
  return delta > 0 ? 'bad' : 'good';
}

/** 기준선(예상·직전 기간)은 회색 점선 — 선의 '의미'로 스타일을 정한다 */
const isBaseline = (name: string) => /예상|직전/.test(name);

/** 데이터 키에 공백·점이 있어도 CSS 변수와 Recharts가 안전하게 다루도록 s0, s1… 로 바꾼다 */
function toRows(w: WidgetSpec, xKey: string, ys: string[]) {
  return w.data.map((d) => {
    const row: Record<string, unknown> = { x: String(d[xKey] ?? '') };
    ys.forEach((y, i) => {
      row[`s${i}`] = d[y] === null || d[y] === undefined ? null : Number(d[y]);
    });
    return row;
  });
}
const toConfig = (ys: string[], colors: string[]): ChartConfig =>
  Object.fromEntries(ys.map((y, i) => [`s${i}`, { label: y, color: colors[i] }]));

/** 범례(선 모양 포함)와 단위 표시. Recharts 범례 대신 직접 그려 점선·색을 의미대로 맞춘다 */
function ChartHead({ w, ys, colors, dashed }: { w: WidgetSpec; ys: string[]; colors: string[]; dashed?: boolean[] }) {
  const showLegend = ys.length > 1;
  if (!showLegend && !w.unit) return null;
  return (
    <div className="mb-1 flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span>{w.unit ? `단위: ${w.unit}` : ''}</span>
      {showLegend && (
        <span className="flex flex-wrap justify-end gap-x-4 gap-y-1">
          {ys.map((y, i) => (
            <span key={y} className="inline-flex items-center gap-1.5">
              <svg width="22" height="8" aria-hidden>
                <line x1="0" y1="4" x2="22" y2="4" stroke={colors[i]} strokeWidth="2.5" strokeDasharray={dashed?.[i] ? '5 3' : undefined} />
              </svg>
              {y}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

/** 툴팁 한 줄: 색 표시 · 이름 · 값 단위 */
const tipFormatter = (unit?: string) => (value: unknown, name: unknown, item: { color?: string; payload?: { fill?: string } }) => (
  <>
    <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: item.payload?.fill ?? item.color }} />
    <span className="flex-1 text-muted-foreground">{String(name)}</span>
    <span className="font-medium text-foreground tabular-nums">{fmt(value)}{unit ? ` ${unit}` : ''}</span>
  </>
);

function KpiWidget({ w }: { w: WidgetSpec }) {
  return (
    <div className="kpis">
      {w.data.map((d, i) => {
        const delta = d.delta_pct as number | null | undefined;
        const ctx = `${w.title} ${d.label ?? ''} ${d.sub ?? ''} ${d.unit ?? ''}`;
        const tone = typeof delta === 'number' ? deltaTone(delta, ctx) : 'neutral';
        if (d.value === null || d.value === undefined) return null; // 값 없는 카드는 만들지 않는다
        return (
          <Card key={i} className="gap-1 rounded-none border-0 bg-muted px-3.5 py-3 shadow-none">
            <div className="text-sm text-muted-foreground">{String(d.label ?? '')}</div>
            <div className="num text-[28px] font-bold leading-snug">
              {fmt(d.value)}
              <small className="ml-1 text-sm font-medium text-muted-foreground">{String(d.unit ?? w.unit ?? '')}</small>
            </div>
            {typeof delta === 'number' ? (
              <div className="flex flex-wrap items-center gap-1.5 text-sm">
                <Badge
                  variant="outline"
                  className={cn(
                    'h-5 bg-card font-semibold tabular-nums',
                    tone === 'bad' && 'border-[var(--bad)] text-[var(--bad)]',
                    tone === 'good' && 'border-[var(--ok)] text-[var(--ok)]',
                    tone === 'neutral' && 'text-muted-foreground',
                  )}
                >
                  {delta > 0 ? '+' : ''}
                  {delta.toFixed(1)}%
                </Badge>
                <span className="text-muted-foreground">{String(d.sub ?? '')}</span>
              </div>
            ) : (
              d.sub ? <div className="text-sm text-muted-foreground">{String(d.sub)}</div> : null
            )}
          </Card>
        );
      })}
    </div>
  );
}

const TIME_KEYS = new Set(['month', 'hour', 'date', 'time', 'period']);
/** 한글(넓은 글자)을 감안한 대략의 문자열 폭(px) */
const textWidth = (s: string) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 13 : 7.5), 0);

export function BarWidget({ w, height }: { w: WidgetSpec; height?: number }) {
  const xKey = w.x || Object.keys(w.data[0] || {})[0];
  const ys = yList(w.y);
  const labels = w.data.map((d) => String(d[xKey] ?? ''));
  // 순위·항목 비교 = 가로 막대 (시간 축은 세로 막대 유지)
  const horizontal = !TIME_KEYS.has(xKey) && w.data.length >= 3;
  const hasTarget = w.data.some((x) => x.is_target);
  const P = usePalette();
  const colors = ys.map((_, i) => P.series[i % P.series.length]);
  const cellColor = (d: Record<string, unknown>, i: number) => {
    if (d.is_target) return P.series[0];
    if (ys.length === 1 && hasTarget) return P.muted;
    if (/\(방학\)/.test(String(d[xKey] ?? ''))) return P.muted;
    return colors[i];
  };
  const h = height ?? (horizontal ? Math.max(180, labels.length * 30 + 40) : 240);
  const yAxisWidth = Math.min(180, Math.max(48, Math.ceil(Math.max(...labels.map(textWidth), 0)) + 12));
  const showEnd = labels.length <= 14;
  return (
    <div>
      <ChartHead w={w} ys={ys} colors={colors} />
      <ChartContainer config={toConfig(ys, colors)} className="aspect-auto w-full" style={{ height: h }}>
        <BarChart
          data={toRows(w, xKey, ys)}
          layout={horizontal ? 'vertical' : 'horizontal'}
          margin={{ top: horizontal ? 0 : 18, right: horizontal ? 56 : 4, left: 0, bottom: 0 }}
          barCategoryGap={horizontal ? '28%' : '20%'}
        >
          <CartesianGrid stroke={P.grid} horizontal={!horizontal} vertical={horizontal} />
          {horizontal ? (
            <>
              <XAxis type="number" tickLine={false} axisLine={false} tick={{ fill: P.sub }} tickFormatter={(v) => fmt(v, 0)} />
              <YAxis type="category" dataKey="x" tickLine={false} axisLine={false} tick={{ fill: P.ink }} width={yAxisWidth} interval={0} />
            </>
          ) : (
            <>
              <XAxis dataKey="x" tickLine={false} axisLine={{ stroke: P.grid }} tick={{ fill: P.sub }} interval="preserveStartEnd" minTickGap={12} />
              <YAxis tickLine={false} axisLine={false} tick={{ fill: P.sub }} width={52} tickFormatter={(v) => fmt(v, 0)} />
            </>
          )}
          <Tooltip cursor={{ fill: P.cursor }} content={<ChartTooltipContent hideIndicator formatter={tipFormatter(w.unit)} />} />
          {ys.map((y, si) => (
            <Bar key={y} dataKey={`s${si}`} name={y} radius={3} maxBarSize={horizontal ? 22 : 36} isAnimationActive={false}>
              {w.data.map((d, i) => <Cell key={i} fill={cellColor(d, si)} />)}
              {showEnd && (
                <LabelList dataKey={`s${si}`} position={horizontal ? 'right' : 'top'} offset={6} fill={P.ink} fontSize={12} fontWeight={500}
                  formatter={(v: unknown) => fmt(v)} />
              )}
            </Bar>
          ))}
        </BarChart>
      </ChartContainer>
    </div>
  );
}

/** highlight 구간 라벨: 패널 바탕 + 이상 색 테두리 */
function HighlightLabel({ viewBox, value, bg, color }: { viewBox?: { x?: number; y?: number; width?: number }; value?: string; bg: string; color: string }) {
  if (!value || !viewBox || viewBox.x === undefined || viewBox.y === undefined) return null;
  const tw = textWidth(value) + 12;
  const bx = Math.min(viewBox.x + 6, viewBox.x + (viewBox.width ?? tw) - tw);
  return (
    <g>
      <rect x={bx} y={viewBox.y + 6} width={tw} height={20} rx={1} fill={bg} stroke={color} />
      <text x={bx + 6} y={viewBox.y + 20} fill={color} fontSize={12} fontWeight={600}>{value}</text>
    </g>
  );
}

/** 값 범위를 1·2·5 단위의 깔끔한 눈금으로 맞춘다 (Recharts 기본 눈금은 데이터 끝값에서 균등 분할이라 2,750 같은 값이 나온다) */
function niceTicks(values: number[], want = 5): number[] | undefined {
  const v = values.filter((x) => Number.isFinite(x));
  if (!v.length) return undefined;
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / want;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const out: number[] = [];
  for (let t = Math.floor(lo / step) * step; t <= Math.ceil(hi / step) * step + step / 1e6; t += step) out.push(Number(t.toFixed(10)));
  return out;
}

export function LineWidget({ w, height = 260 }: { w: WidgetSpec; height?: number }) {
  const xKey = w.x || Object.keys(w.data[0] || {})[0];
  const ys = yList(w.y);
  let ci = 0;
  const P = usePalette();
  const base = ys.map(isBaseline);
  const colors = ys.map((_, i) => (base[i] ? P.expected : P.series[ci++ % P.series.length]));
  const rows = toRows(w, xKey, ys);
  // highlight: from~to 안에 드는 첫·마지막 눈금(문자열 비교)
  const hl = w.highlight;
  const xs = rows.map((r) => String(r.x));
  const hx1 = hl ? xs.find((x) => x >= hl.from) : undefined;
  const hx2 = hl ? [...xs].reverse().find((x) => x <= hl.to) : undefined;
  const ticks = niceTicks(rows.flatMap((r) => ys.map((_, i) => r[`s${i}`] as number)));
  const showHl = !!hl && hx1 !== undefined && hx2 !== undefined && hx1 <= hx2;
  // '이상 구간'만 이상색 + ◆. '예상 초과(급증 아님)'·'분석 기간'은 주황(데이터 척도 계열), ◆ 없음
  const isAnom = hl?.label === '이상 구간';
  return (
    <div>
      <ChartHead w={w} ys={ys} colors={colors} dashed={base} />
      <ChartContainer config={toConfig(ys, colors)} className="aspect-auto w-full" style={{ height }}>
        <LineChart data={rows} margin={{ top: 4, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={P.grid} vertical={false} />
          <XAxis dataKey="x" tickLine={false} axisLine={{ stroke: P.grid }} tick={{ fill: P.sub }} interval="preserveStartEnd" minTickGap={36} />
          <YAxis tickLine={false} axisLine={false} tick={{ fill: P.sub }} width={52} domain={ticks ? [ticks[0], ticks[ticks.length - 1]] : ['auto', 'auto']} ticks={ticks} tickFormatter={(v) => fmt(v, 0)} />
          <Tooltip content={<ChartTooltipContent hideIndicator formatter={tipFormatter(w.unit)} />} />
          {showHl && (
            <ReferenceArea x1={hx1} x2={hx2} fill={isAnom ? P.hlFill : P.softFill} fillOpacity={0.9} stroke="none" ifOverflow="visible"
              label={<HighlightLabel value={hl?.label ? (isAnom ? `◆ ${hl.label}` : hl.label) : undefined} bg={P.labelBg} color={isAnom ? P.alert : P.soft} />} />
          )}
          {ys.map((y, i) => (
            <Line key={y} dataKey={`s${i}`} name={y} type="linear" stroke={colors[i]} strokeWidth={base[i] ? 2 : 2.5}
              strokeDasharray={base[i] ? '6 4' : undefined} dot={false} activeDot={{ r: 4 }} connectNulls={false} isAnimationActive={false} />
          ))}
        </LineChart>
      </ChartContainer>
    </div>
  );
}

/** 표 머리글: 현장 용어(건물 → 동 등)를 반영. 부산대는 COL_KO 그대로 */
export function colLabel(c: string): string {
  const u = T().unit;
  const own: Record<string, string> = { building: u, n: `${u} 수`, building_name: `${u}명`, buildings: `${u} 수`, excess_kwh: `이상일 초과 ${EU()}` };
  return own[c] ?? COL_KO[c] ?? getProfile().meters[c]?.label ?? c;
}

// 표 머리글 한국어 이름 (없으면 원래 열 이름)
export const COL_KO: Record<string, string> = {
  building: '건물', value: '값', use: '용도', cluster: '패턴 묶음', meter: '미터', anomaly_days: '이상 일수',
  max_z: '최대 z', excess_kwh: '이상일 초과 kWh', excess_pct: '예상 대비 %', n: '건물 수', night_ratio: '야간/주간',
  weekend_ratio: '주말/평일', kwh_per_sqm_year: '최근 1년 kWh/m²', desc: '설명', address: '지번', building_name: '건물명',
  stores: '상가 수', main_category: '주 업종', main: '업종', term_kwh: '학기 월평균 kWh', break_kwh: '방학 월평균 kWh',
  break_change_pct: '방학 증감 %', peer_median_pct: '업종 중앙값 %', excess_vs_peers: '이웃 대비 %p',
  store: '상호', subcategory: '업종', floor: '층', rows: '행 수', buildings: '건물 수',
  month: '월', kwh: '사용량 kWh', kwh_per_sqm: 'kWh/m²', code: '번호',
};

const signed = new Set(['break_change_pct', 'peer_median_pct', 'excess_vs_peers', 'excess_pct']);
export function TableWidget({ w, onRow, selected }: { w: WidgetSpec; onRow?: (row: Record<string, unknown>) => void; selected?: string }) {
  const cols = yList(w.y).length ? yList(w.y) : Object.keys(w.data[0] || {});
  const xKey = w.x || cols[0];
  return (
    <div className="table-wrap">
      <Table>
        <TableHeader className="bg-muted [&_tr]:border-0">
          <TableRow className="border-0 hover:bg-transparent">
            {cols.map((c) => (
              <TableHead key={c} className={cn('h-9 px-2.5 text-[13px] font-semibold text-muted-foreground', typeof w.data[0]?.[c] === 'number' && 'text-right')}>
                {colLabel(c)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {w.data.map((row, i) => (
            <TableRow
              key={i}
              data-state={selected && String(row[xKey]) === selected ? 'selected' : undefined}
              className={cn(onRow && 'cursor-pointer')}
              onClick={onRow ? () => onRow(row) : undefined}
            >
              {cols.map((c) => {
                const v = row[c];
                const n = typeof v === 'number';
                const up = n && signed.has(c) && v > 0;
                return (
                  <TableCell key={c} className={cn('px-2.5 py-2', n && 'text-right tabular-nums', up && 'text-[var(--bad)]')}>
                    {up ? '+' : ''}
                    {fmt(v, 1)}
                    {n && c === 'excess_vs_peers' ? '%p' : n && signed.has(c) ? '%' : ''}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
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
  // 좌표가 한 점에 몰려 있으면 이름순 격자로 가상 배치한다 (2D 폴백용)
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
        <rect width="100" height={H} fill="var(--surface-2)" />
        {order.map((d, i) => {
          const [px, py] = pos.get(d) ?? [Number(d.x_pct ?? 50), Number(d.y_pct ?? 50)];
          const x = 2 + px * 0.96;
          const y = (2 + py * 0.96) * (H / 100);
          const level = String(d.level ?? 'normal') as keyof typeof STATUS;
          const isSel = selected && String(d.name) === selected;
          const base = dense ? 0.42 : compact ? 0.9 : 1.1;
          const r = isSel ? base * 2.4 : level === 'alert' ? base * 1.7 : level === 'warn' ? base * 1.3 : base;
          const color = STATUS[level] || STATUS.normal;
          const q = String(d.q ?? d.ask ?? `${d.name} 지난주 왜 많이 썼어?`);
          return (
            <g key={i} className="pt" onClick={onAsk ? () => onAsk(q, d) : undefined} style={{ cursor: onAsk ? 'pointer' : 'default' }}>
              <title>{`${d.name} · ${fmt(d.value, 1)}${d.category ? ' · ' + d.category : ''}`}</title>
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

// IT관 한 층 평면도 (가상). 방 = 0~1 비율 x,y,w,h. 선택 방 = 테두리, 이상 = 빨강
function FloorplanWidget({ w, onAsk }: { w: WidgetSpec; onAsk: (q: string) => void }) {
  const hl = (w.highlight as { room_id?: string } | null)?.room_id;
  const vals = w.data.map((d) => Number(d.value) || 0);
  const max = Math.max(1, ...vals);
  return (
    <div style={{ position: 'relative', width: '100%', aspectRatio: '2.4 / 1', background: 'var(--surface-2)', borderRadius: 0 }}>
      {w.data.map((d) => {
        const id = String(d.room_id);
        const alert = d.level === 'alert';
        const t = (Number(d.value) || 0) / max;
        return (
          <button
            key={id}
            type="button"
            title={`${id} ${d.name ?? ''} · ${d.value ?? '-'} kWh`}
            onClick={() => onAsk(`${twinName()} ${id}${roomSuffix()} 왜 그래?`)}
            style={{
              position: 'absolute', left: `${Number(d.x) * 100}%`, top: `${Number(d.y) * 100}%`,
              width: `${Number(d.w) * 100}%`, height: `${Number(d.h) * 100}%`,
              background: alert ? 'rgba(220,38,38,0.75)' : `rgba(0,91,170,${0.12 + 0.55 * t})`,
              border: id === hl ? '2px solid #f97316' : '1px solid rgba(255,255,255,0.8)',
              fontSize: 10, color: t > 0.5 || alert ? '#fff' : '#111', overflow: 'hidden', padding: 0, cursor: 'pointer',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {id}
          </button>
        );
      })}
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
  else if (w.type === 'floorplan') body = <FloorplanWidget w={w} onAsk={onAsk} />;
  else body = <div className="empty">지원하지 않는 위젯: {String(w.type)}</div>;
  return (
    <div className={`w ${size} ${w.type}`}>
      <h3>{w.title}</h3>
      {body}
      {w.note && <div className="note">{w.note}</div>}
      {w.type === 'campus_map' && !`${w.note ?? ''}${w.title ?? ''}`.includes('가상') && (
        <div className="note">핀 위치는 가상 배치입니다.</div>
      )}
    </div>
  );
}
