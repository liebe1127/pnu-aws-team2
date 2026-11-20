'use client';
// IT관 패널 조각: 구 3D 창(ItgwanApp)과 v2 지도 안 자세히 보기(ItgwanDetail)가 함께 쓴다. 숫자는 받은 데이터 그대로.
import type { Floor, Usage } from './data';
import { NON_METERED } from './data';
import { buildingAt, floorDay } from './analysis';
import { C, heatColor, type Mode } from './tokens';
import { rangeMonths, type TwinRoomDetail } from './twin';
import { DEFAULT_DATASET, currentDataset } from '@/lib/dataset';
import { dataKind, PU, T } from '@/lib/terms';

const fmt = (v: number, d = 0) => v.toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d });
const pctTxt = (v: number | null | undefined) => { if (v == null) return '–'; const r = Math.round(v); return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${fmt(Math.abs(r))}%`; };
const fmtDay = (s: string) => (s ? `${s.slice(5, 7)}.${s.slice(8, 10)}` : '');

/** 계측 블록: 그날 IT관 24시간 합계 kW 미니 꺾은선(있는 usage 데이터만, 새 API 없음). 지금 시각 = 점 */
export function DaySpark({ usage, day, hour }: { usage: Usage; day: number; hour: number }) {
  const kws = Array.from({ length: 24 }, (_, h) => buildingAt(usage, Math.min(usage.hours - 1, day * 24 + h)));
  const hi = Math.max(1e-6, ...kws), lo = Math.min(...kws);
  const X = (h: number) => 2 + (h * 236) / 23;
  const Y = (v: number) => 34 - ((v - lo) / Math.max(1e-6, hi - lo)) * 30;
  const cur = hour - day * 24;
  return (
    <svg className="itg-spark" viewBox="0 0 240 38" role="img" aria-label={`그날 24시간 ${currentDataset() === DEFAULT_DATASET ? 'IT관' : T().unit} 전력: ${fmt(lo)}~${fmt(hi)} ${PU()}`}>
      <path d={kws.map((v, h) => `${h ? 'L' : 'M'}${X(h).toFixed(1)},${Y(v).toFixed(1)}`).join('')} fill="none" style={{ stroke: 'var(--hud-accent)' }} strokeWidth={1.6} />
      {cur >= 0 && cur < 24 && <circle cx={X(cur)} cy={Y(kws[cur])} r={3} style={{ fill: 'var(--hud-mark)' }} />}
    </svg>
  );
}

/** /twin/room 상세: KPI 4개 + 24시간 실제(실선)·평소(점선) + 이 달 맥락 */
export function RoomDetail({ d, hour, note, facts = true }: { d: TwinRoomDetail; hour: number; note?: string; facts?: boolean }) {
  const s = d.summary;
  const m = d.month;
  const max = Math.max(1e-6, ...d.hourly.flatMap((x) => [x.kwh, x.usual_kwh]));
  const X = (h: number) => 30 + h * (206 / 23); // 왼쪽 26px = Y축 눈금
  const Y = (v: number) => 112 - (v / max) * 102; // 높이 120 (발표 화면에서 읽히게)
  const line = (k: 'kwh' | 'usual_kwh') => d.hourly.map((x, i) => `${i ? 'L' : 'M'}${X(x.hour).toFixed(1)},${Y(x[k]).toFixed(1)}`).join('');
  const mMax = m ? Math.max(m.kwh, m.term_max_kwh, m.peers_median_kwh, 1e-6) : 1;
  const mon = (v: string | number) => `${Number(String(v).slice(-2))}월`;
  return (
    <>
      <svg className="itg-line" viewBox="0 0 240 120" role="img" aria-label="24시간 실제와 평소">
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1={28} x2={238} y1={Y(max * t)} y2={Y(max * t)} style={{ stroke: 'var(--hud-sub)' }} strokeOpacity={0.25} />
            <text x={25} y={Y(max * t) + 3} textAnchor="end" fontSize={9} style={{ fill: 'var(--hud-sub)' }}>{fmt(max * t, max < 10 ? 1 : 0)}</text>
          </g>
        ))}
        <line x1={X(hour)} x2={X(hour)} y1={4} y2={114} style={{ stroke: 'var(--hud-mark)' }} strokeOpacity={0.7} />
        <path d={line('usual_kwh')} fill="none" style={{ stroke: 'var(--hud-sub)' }} strokeWidth={1.2} strokeDasharray="3 3" />
        <path d={line('kwh')} fill="none" style={{ stroke: 'var(--hud-accent)' }} strokeWidth={1.8} />
      </svg>
      <div className="itg-bars-x" style={{ paddingLeft: '12.5%' }}><span>0시</span><span>6</span><span>12</span><span>18</span><span>23시</span></div>
      <div className="itg-line-key"><i className="solid" />실제 <i className="dash" />평소 · {fmtDay(d.date)} kWh/시간</div>
      {m && (
        <div className="itg-month">
          {[
            { k: `${mon(m.month)} 전체`, v: m.kwh, hot: true },
            { k: `학기 최고 달 (${mon(m.term_max_month)})`, v: m.term_max_kwh },
            { k: `같은 용도 중앙값`, v: m.peers_median_kwh },
          ].map((r) => (
            <div key={r.k} className="row">
              <span>{r.k}</span>
              <i style={{ width: `${(r.v / mMax) * 100}%`, background: r.hot && note ? C.alert : 'var(--hud-accent)', opacity: r.hot ? 1 : 0.7 }} />
              <b>{fmt(r.v)} kWh</b>
            </div>
          ))}
        </div>
      )}
      {facts && <details className="itg-more-facts">
        <summary>수치·근거 자세히</summary>
        <div className="itg-kpi4">
          <div><span>하루 합계 ({fmtDay(d.date)})</span><b>{fmt(s.day_kwh, 1)}<i>kWh</i></b></div>
          <div><span>평소 대비</span><b className={(s.vs_usual_pct ?? 0) > 20 ? 'up' : ''}>{pctTxt(s.vs_usual_pct)}</b><small>평소 {fmt(s.usual_kwh, 1)} kWh</small></div>
          {m && <div><span>{mon(m.month)} 전체 vs 학기 최고 달</span><b className={m.vs_term_max_pct > 0 ? 'up' : ''}>{pctTxt(m.vs_term_max_pct)}</b><small>{mon(m.month)} vs {mon(m.term_max_month)}</small></div>}
          <div><span>{T().occupied} 시간</span><b>{fmt(s.class_hours ?? 0)}<i>시간</i></b><small>{[s.term, s.day_type].filter(Boolean).join(' · ')}{m ? ` · 이 달 ${fmt(m.class_hours)}시간` : ''}</small></div>
        </div>
        {note && <p className="itg-warn">{note}</p>}
        <small className="itg-area">{d.label ?? dataKind()} · {rangeMonths()} 사후 분석{m?.peers_use ? ` · 같은 용도 = ${m.peers_use} ${m.peers_n ?? ''}곳` : ''}</small>
      </details>}
    </>
  );
}

export function LevelMap({ floors, usage, day, hour, norm, alert, sel, onPick, mode = 'dark' }: {
  floors: Floor[]; usage: Usage; day: number; hour: number; norm: number; alert: Set<string>; sel: number | null; onPick: (l: number) => void; mode?: Mode;
}) {
  const totals = floors.map((f) => floorDay(usage, f, day));
  const max = Math.max(1, ...totals);
  return (
    <div className="itg-levels">
      {[...floors].reverse().map((f) => {
        const i = floors.indexOf(f);
        const rooms = f.rooms.filter((r) => !NON_METERED.includes(r.type) && r.type !== 'EV' && r.type !== '화장실');
        return (
          <button key={f.level} className={`row ${sel === f.level ? 'on' : ''}`} aria-pressed={sel === f.level} onClick={() => onPick(f.level)}>
            <span className="lv">{f.label}</span>
            <span className="cells">
              {rooms.slice(0, 22).map((r) => (
                <i key={r.id} style={{ background: alert.has(r.id) ? C.alert : heatColor((usage.rooms[r.id]?.[hour] ?? 0) / norm, mode) }} title={`${r.label} ${r.name}`} />
              ))}
            </span>
            <span className="bar"><i style={{ width: `${(totals[i] / max) * 100}%` }} /></span>
            <span className="num">{Math.round(totals[i]).toLocaleString()}</span>
          </button>
        );
      })}
    </div>
  );
}
