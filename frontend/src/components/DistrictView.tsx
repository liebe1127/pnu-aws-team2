'use client';

import { useMemo, useState } from 'react';
import type { AskResponse } from '@/lib/types';
import { BarWidget, CampusMap, fmt, LineWidget, TableWidget } from './Widget';
import { TraceTimeline } from './EvidencePanel';
import { IconBolt, IconStore, IconTrain, IconWarn } from './Icons';

type Row = Record<string, unknown>;

/** 상권 탭 첫 화면 (시안 mock-A-district): 결론 → KPI 3묶음 → 실좌표 지도 2/3 + 선택 건물 1/3 → 표 */
export default function DistrictView({ res, onAsk }: { res: AskResponse; onAsk: (q: string) => void }) {
  const ws = res.widgets;
  const kpi = ws.find((w) => w.type === 'kpi');
  const map = ws.find((w) => w.type === 'campus_map');
  const table = ws.find((w) => w.type === 'table');
  const footfallLine = ws.find((w) => w.type === 'line');
  const monthly = ws.find((w) => w.type === 'bar' && w.x === 'month');
  const cats = ws.find((w) => w.type === 'bar' && w.x === 'category');
  const k = (label: RegExp) => kpi?.data.find((d) => label.test(String(d.label)));
  const stores = k(/^상가$/);
  const term = k(/^학기/);
  const brk = k(/^방학/);
  const analysed = k(/분석 건물/);
  const median = k(/전기\(중앙값\)/);
  const rows = (table?.data || []) as Row[];
  const [sel, setSel] = useState<string | null>(null);
  const cur = useMemo(() => rows.find((r) => r.address === sel) || rows[0], [rows, sel]);
  const headline = (res.answer || '').split(/(?<=요\.|다\.)\s/)[0];
  const maxKwh = cur ? Math.max(Number(cur.term_kwh) || 0, Number(cur.break_kwh) || 0, 1) : 1;
  const suspects = new Set(rows.map((r) => String(r.address)));

  return (
    <div className="district">
      <header className="hero-head">
        <h1>{headline || '부산대 정문 상권'}</h1>
        <p className="sub">
          같은 업종 이웃보다 방학 증가폭이 큰 건물을 먼저 점검하세요.
          <span className="badge warn"><IconWarn size={14} /> 대기전력 의심 · 원인 확정 아님</span>
        </p>
      </header>

      <section className="kpi-strip" aria-label="핵심 숫자">
        <div className="kg">
          <p className="kl"><IconStore /> 장전동 상가</p>
          <p className="kv">{fmt(stores?.value)}<small>곳</small></p>
          <p className="muted small">{String(stores?.sub ?? '')}</p>
        </div>
        <div className="kg">
          <p className="kl"><IconTrain /> 부산대역 평일 하루 승하차</p>
          <div className="pair">
            <div><span className="tag">학기</span><p className="kv">{fmt(term?.value)}<small>명</small></p></div>
            <div><span className="tag">방학</span><p className="kv">{fmt(brk?.value)}<small>명</small></p></div>
            {typeof brk?.delta_pct === 'number' && <span className="delta neutral chipish">{(brk.delta_pct as number).toFixed(1)}%</span>}
          </div>
        </div>
        <div className="kg">
          <p className="kl"><IconBolt /> 전기 분석 대상</p>
          <p className="kv">{fmt(analysed?.value)}<small>개 건물</small></p>
          <p className="muted small">
            월별 6개월 이상 · 방학 전기 중앙값 {typeof median?.value === 'number' ? `${(median.value as number) > 0 ? '+' : ''}${fmt(median.value)}%` : '—'}
          </p>
        </div>
      </section>

      <section className="map-row">
        {map && (
          <div className="card map-card">
            <header className="card-head">
              <h2>상권 위치와 점검 후보</h2>
              <span className="muted small">실제 위경도 · 점 {map.data.length}개 지번</span>
            </header>
            <CampusMap
              w={map}
              aspect={62}
              selected={cur ? String(cur.address) : undefined}
              onAsk={(q, row) => (suspects.has(String(row.name)) ? setSel(String(row.name)) : onAsk(q))}
            />
            <div className="legend">
              <span className="st normal"><i />일반 상가</span>
              <span className="st warn"><i />상가 밀집 상위 10%</span>
              <span className="st alert"><i />대기전력 의심</span>
            </div>
          </div>
        )}
        {cur && (
          <div className="card detail">
            <h2>{String(cur.address)}</h2>
            <p className="muted">{String(cur.main)} · 상가 {fmt(cur.stores)}곳</p>
            <p className="big-delta bad">
              +{fmt(cur.excess_vs_peers)}%p<small>같은 업종 이웃보다 높은 방학 증가폭</small>
            </p>
            <div className="hbars" aria-label="월평균 전기 사용량">
              {[['학기', cur.term_kwh, 'term'], ['방학', cur.break_kwh, 'break']].map(([l, v, c]) => (
                <div className="hb" key={String(l)}>
                  <span>{String(l)}</span>
                  <div className="track"><div className={`fill ${c}`} style={{ width: `${(Number(v) / maxKwh) * 100}%` }} /></div>
                  <b>{fmt(v)} kWh</b>
                </div>
              ))}
              <p className="muted small">월평균 전기 사용량 (2024-08~2026-07 월별 자료)</p>
            </div>
            <div className="split">
              <div><span>건물 방학 증감</span><b className="bad">+{fmt(cur.break_change_pct)}%</b></div>
              <div><span>업종 중앙값</span><b>+{fmt(cur.peer_median_pct)}%</b></div>
            </div>
            <p className="note-box"><IconWarn size={15} /> 방학은 냉난방 성수기와 겹칩니다. 현장 운전 일정 확인이 필요합니다.</p>
            <div className="chips">
              <button className="chip" onClick={() => onAsk(`${cur.address} 상가 구성 알려줘`)}>이 건물 상가 구성</button>
              <button className="chip" onClick={() => onAsk('부산대역 유동인구 학기랑 방학 비교해 줘')}>유동인구 비교</button>
            </div>
          </div>
        )}
      </section>

      {table && (
        <section className="card">
          <header className="card-head"><h2>먼저 살펴볼 건물</h2><span className="muted small">행을 누르면 지도·상세가 바뀝니다</span></header>
          <TableWidget
            w={{ ...table, data: rows.slice(0, 6), y: ['address', 'main', 'stores', 'break_change_pct', 'peer_median_pct', 'excess_vs_peers'] }}
            onRow={(r) => setSel(String(r.address))}
            selected={cur ? String(cur.address) : undefined}
          />
        </section>
      )}

      <section className="grid two">
        {footfallLine && (
          <div className="w md line"><h3>{footfallLine.title}</h3><LineWidget w={footfallLine} height={230} /></div>
        )}
        {monthly && (
          <div className="w md bar"><h3>{monthly.title}</h3><BarWidget w={monthly} height={230} /><div className="note">회색 = 방학 달</div></div>
        )}
        {cats && (
          <div className="w md bar"><h3>{cats.title}</h3><BarWidget w={cats} /></div>
        )}
        <div className="w md panel-like">
          <h3>AI가 한 일</h3>
          <TraceTimeline res={res} label="상권 브리핑" />
        </div>
      </section>
    </div>
  );
}
