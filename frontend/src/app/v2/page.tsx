'use client';
// 디자인 시안 v2 (레퍼런스: 지도 전체 배경 + 어두운 유리 카드 + 라임 강조).
// 배치: 상단 내비(알약) · 제목 + 건물 번호 원 · 왼쪽(현황/선택 건물 통계/브리핑 요약) · 아래 가운데(분석 카드 + 월별 표) · 오른쪽(사용량 분포/건물 비교)
// 데이터·API는 첫 화면(/)과 같다. 괜찮으면 첫 화면으로 바꾼다.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import AnswerCard, { type Entry } from '@/components/AnswerCard';
import { fmt } from '@/components/Widget';
import { pctColor } from '@/lib/campus-status';
import * as api from '@/lib/api';
import type { AskResponse, HistoryItem, MetaResponse } from '@/lib/types';
import './v2.css';

const CampusMapPane = dynamic(() => import('@/components/CampusMapPane'), {
  ssr: false,
  loading: () => <section className="campus-pane bare"><div className="campus-pane-msg" role="status">캠퍼스 지도를 불러오는 중…</div></section>,
});
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

type Row = { building_code?: unknown; name?: unknown; value?: unknown; level?: unknown; cluster?: unknown };
type Meta = MetaResponse & { campus_monthly?: { month: string; kwh: number }[] };
type BMeta = { building_code?: string; building_id?: string; name?: string; use?: string; sqm?: number; floors_above?: number | null };
type Accent = 'auto' | 'sky';
const ACCENTS: { id: Accent; label: string; color?: string }[] = [
  { id: 'auto', label: '기본 (다크 라임 · 라이트 연보라)' },
  { id: 'sky', label: '하늘색', color: '#0ea5e9' },
];
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pct = (v: number | null) => (v === null ? '–' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
const codeOf = (b: BMeta) => String(b.building_code ?? b.building_id ?? '');
const md = (s?: string) => (s ? `${s.slice(5, 7)}.${s.slice(8, 10)}` : '');

/** 레퍼런스의 원형 게이지(라임) */
function Ring({ value, label, sub, tone = 'ok' }: { value: number; label: string; sub: string; tone?: 'ok' | 'warn' | 'alert' }) {
  const r = 20, c = 2 * Math.PI * r;
  return (
    <div className={`v2-ring ${tone}`}>
      <svg viewBox="0 0 52 52" width="52" height="52" aria-hidden="true">
        <circle cx="26" cy="26" r={r} className="track" />
        <circle cx="26" cy="26" r={r} className="bar" strokeDasharray={`${c * Math.max(0.02, Math.min(1, value))} ${c}`} transform="rotate(-90 26 26)" />
        <text x="26" y="30" textAnchor="middle">{label}</text>
      </svg>
      <span>{sub}</span>
    </div>
  );
}

/** 유리 카드: 머리글 오른쪽 − 버튼으로 최소화(머리글만 남음) */
function Card({ id, head, min, onMin, children }: { id: string; head: React.ReactNode; min: boolean; onMin: (id: string) => void; children: React.ReactNode }) {
  return (
    <section className={`v2-card${min ? ' min' : ''}`} data-card={id}>
      <header>{head}<button className="v2-minbtn" onClick={() => onMin(id)} aria-expanded={!min} aria-label={min ? '펼치기' : '최소화'} title={min ? '펼치기' : '최소화'}>{min ? '+' : '−'}</button></header>
      {!min && children}
    </section>
  );
}

export default function V2Page() {
  const [userId] = useState('u1');
  const [meta, setMeta] = useState<Meta | null>(null);
  const [brief, setBrief] = useState<AskResponse | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [detail, setDetail] = useState(false); // 지도 안 IT관 3D 자세히 보기(다른 패널을 숨긴다)
  // 아래 가운데 분석 패널 높이 → --center-h (자세히 보기 버튼을 패널 바로 위에 둔다)
  const root = useRef<HTMLDivElement>(null);
  const center = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = center.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => root.current?.style.setProperty('--center-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, [detail]);
  const [busy, setBusy] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [tab, setTab] = useState<'summary' | 'chart' | 'history'>('summary');
  const [filter, setFilter] = useState<'priority' | 'warn'>('priority');
  const [saved, setSaved] = useState<string[]>([]);
  const [toast, setToast] = useState<{ text: string; ok?: boolean } | null>(null);
  const hist = useRef<HistoryItem[]>([]);
  const busyRef = useRef(false);
  const say = (text: string, ok = false) => { setToast({ text, ok }); setTimeout(() => setToast(null), ok ? 2500 : 5000); };

  // 테마: 다크(기본) / 라이트(연보라·흰색). 밀어서 바꾸는 스위치, 고른 값은 이 화면에만 저장. 지도 장면 색도 같이 바뀐다(data-theme)
  const [mode, setMode] = useState<'dark' | 'light'>('dark');
  useEffect(() => { try { const t = localStorage.getItem('v2.theme'); if (t === 'light' || t === 'dark') setMode(t); } catch { /* 저장 불가 */ } }, []);
  useEffect(() => {
    const el = document.documentElement, prev = el.dataset.theme;
    el.dataset.theme = mode; dispatchEvent(new Event('themechange'));
    try { localStorage.setItem('v2.theme', mode); } catch { /* 저장 불가 */ }
    return () => { if (prev) el.dataset.theme = prev; dispatchEvent(new Event('themechange')); };
  }, [mode]);
  // 색: 기본(다크=라임, 라이트=연보라) 또는 하늘색
  const [accent, setAccent] = useState<Accent>('auto');
  useEffect(() => { try { const a = localStorage.getItem('v2.accent') as Accent | null; if (a && ACCENTS.some((x) => x.id === a)) setAccent(a); } catch { /* 저장 불가 */ } }, []);
  const pickAccent = (a: Accent) => { setAccent(a); try { localStorage.setItem('v2.accent', a); } catch { /* 저장 불가 */ } };
  // 패널 최소화: 카드 id 묶음(헤더만 남김). 이 화면에만 저장
  const [mins, setMins] = useState<string[]>([]);
  useEffect(() => { try { setMins(JSON.parse(localStorage.getItem('v2.min') || '[]')); } catch { /* 저장 불가 */ } }, []);
  const toggleMin = useCallback((id: string) => setMins((m) => {
    const n = m.includes(id) ? m.filter((x) => x !== id) : [...m, id];
    try { localStorage.setItem('v2.min', JSON.stringify(n)); } catch { /* 저장 불가 */ }
    return n;
  }), []);

  const runAsk = useCallback(async (q: string) => {
    const question = q.trim();
    if (!question || busyRef.current) return;
    busyRef.current = true; setBusy(question);
    try {
      const res = await api.ask(question, userId, hist.current);
      setEntries((p) => [{ id: `${Date.now()}`, question, res }, ...p]);
      if (!res.blocked) hist.current = [...hist.current, { role: 'user' as const, content: question }, { role: 'assistant' as const, content: res.answer }].slice(-6);
    } catch (e) { say(e instanceof Error ? e.message : String(e)); } finally { busyRef.current = false; setBusy(null); }
  }, [userId]);

  useEffect(() => {
    api.getMeta().then((m) => setMeta(m as Meta)).catch(() => {});
    api.getBriefing(userId).then(setBrief).catch(() => say('브리핑을 불러오지 못했습니다'));
  }, [userId]);

  const rows: Row[] = useMemo(() => (brief?.widgets.find((w) => w.type === 'campus_map')?.data ?? []) as Row[], [brief]);
  const buildings = useMemo(() => (meta?.buildings ?? []) as BMeta[], [meta]);
  const candidates = useMemo(() => {
    const bar = brief?.widgets.find((w) => w.type === 'bar' && w.y === 'excess_kwh');
    return (bar?.data ?? []).slice(0, 3).map((d) => ({ name: String(d.label), code: String(d.code ?? ''), month: String(d.month ?? ''), q: typeof d.q === 'string' ? d.q : '' }));
  }, [brief]);
  const warn = useMemo(() => rows.filter((r) => r.level === 'warn' || r.level === 'alert').sort((a, b) => (num(b.value) ?? 0) - (num(a.value) ?? 0)), [rows]);
  const dataCodes = useMemo(() => new Set(buildings.map(codeOf).filter(Boolean)), [buildings]);
  const chipList = useMemo(() => {
    const list = filter === 'priority' ? [...candidates.map((c) => ({ name: c.name, code: c.code })), ...warn.map((w) => ({ name: String(w.name), code: String(w.building_code) }))]
      : warn.map((w) => ({ name: String(w.name), code: String(w.building_code) }));
    return list.filter((v, i, a) => a.findIndex((x) => x.code === v.code) === i).slice(0, 9);
  }, [filter, candidates, warn]);

  const pick = useCallback((name: string) => {
    setPicked(name); setTab('summary');
    const c = candidates.find((x) => x.name === name);
    const span = candidates[0]?.q.match(/\s(\d{1,2}월|최근 30일) 왜 많이 썼어\?$/)?.[1];
    void runAsk(c?.q || `${name}${span ? ` ${span}` : ''} 왜 많이 썼어?`);
  }, [candidates, runAsk]);

  // 첫 후보 자동 조사(배포 때 미리 계산된 답이라 바로 뜬다)
  const auto = useRef(false);
  useEffect(() => {
    if (auto.current || !candidates[0]) return;
    auto.current = true; pick(candidates[0].name);
  }, [candidates, pick]);

  const sel = picked ? rows.find((r) => String(r.name) === picked) : undefined;
  const selCode = sel ? String(sel.building_code) : candidates.find((c) => c.name === picked)?.code ?? '';
  const selMeta = buildings.find((b) => codeOf(b) === selCode);
  const selPct = num(sel?.value);
  const total = rows.length || buildings.length;
  const normal = rows.filter((r) => r.level === 'normal').length;
  const monthly = meta?.campus_monthly ?? [];
  const leadMonth = candidates[0]?.month;
  const focus = entries[0];
  const kpis = (focus?.res.widgets.find((w) => w.type === 'kpi')?.data ?? []) as { label?: string; value?: number; unit?: string; sub?: string }[];
  const kpiOf = (re: RegExp) => kpis.find((k) => re.test(String(k.label ?? '')));
  const actual = kpiOf(/실제|사용량/), expected = kpiOf(/예상/);
  const zone = focus?.res.widgets.find((w) => w.type === 'line')?.highlight as { from?: string; to?: string } | null | undefined;
  const head = focus?.res.answer.split('\n')[0] ?? '';
  const ci = chipList.findIndex((c) => c.name === picked);
  const step = (k: number) => { if (chipList.length) pick(chipList[(Math.max(0, ci) + k + chipList.length) % chipList.length].name); };

  // 사용량 분포: 예상 대비 % 구간(10%p) 히스토그램 + 정상/주의 비율
  const vals = rows.map((r) => num(r.value)).filter((v): v is number => v !== null);
  const bins = Array.from({ length: 9 }, (_, i) => -30 + i * 10);
  const hist9 = bins.map((b, i) => vals.filter((v) => (i === 0 ? v < b + 10 : i === bins.length - 1 ? v >= b : v >= b && v < b + 10)).length);
  const selBin = selPct === null ? -1 : bins.findIndex((b, i) => (i === 0 ? selPct < b + 10 : i === bins.length - 1 ? selPct >= b : selPct >= b && selPct < b + 10));
  const hiMax = Math.max(1, ...hist9);
  const low = vals.filter((v) => v < 0).length, high = vals.filter((v) => v >= 20).length;
  // 건물 비교: 같은 용도 건물들의 예상 대비 %
  const uses = useMemo(() => {
    const cnt = new Map<string, number>();
    buildings.forEach((b) => b.use && cnt.set(b.use, (cnt.get(b.use) ?? 0) + 1));
    return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 7).map(([u]) => u);
  }, [buildings]);
  const [useSel, setUseSel] = useState<string | null>(null);
  const curUse = useSel ?? selMeta?.use ?? uses[0];
  const peers = rows.filter((r) => buildings.find((b) => codeOf(b) === String(r.building_code))?.use === curUse && num(r.value) !== null)
    .sort((a, b) => (num(b.value) ?? 0) - (num(a.value) ?? 0));
  const peerVals = peers.map((r) => num(r.value)!).sort((a, b) => a - b);
  const median = peerVals.length ? peerVals[Math.floor(peerVals.length / 2)] : null;
  const rank = peers.findIndex((r) => String(r.building_code) === selCode);
  const maxAbs = Math.max(10, ...peers.map((r) => Math.abs(num(r.value) ?? 0)));

  const onSave = async () => {
    if (!focus) return;
    try { await api.saveDashboard(userId, `고정: ${focus.question.slice(0, 20)}`, [focus.question]); setSaved((s) => [...s, focus.question]); say('저장했습니다', true); } catch (e) { say(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <div ref={root} className={`v2 ${mode}${detail ? ' detail' : ''}`} data-accent={accent}>
      <div className="v2-map">
        <CampusMapPane rows={rows as never} dataCodes={dataCodes} selected={picked} onPick={(name) => pick(name)} bare onDetail={setDetail} />
      </div>
      <div className="v2-shade" aria-hidden="true" />

      {/* 상단 내비 */}
      <header className="v2-nav">
        <a className="v2-brand" href={`${BASE_PATH}/v2/`}><i aria-hidden="true">⚡</i>캠퍼스 에너지</a>
        <nav className="v2-pills" aria-label="화면">
          <a className="on" href={`${BASE_PATH}/v2/`}>개요</a>
          <a href={`${BASE_PATH}/dashboard/`}>분석</a>
          <a href={`${BASE_PATH}/itgwan/`}>IT관 3D</a>
          <a href={`${BASE_PATH}/dashboard/#saved`}>저장</a>
        </nav>
        <span className="v2-spacer" />
        <form className="v2-search" onSubmit={(e) => { e.preventDefault(); if (input.trim()) { setTab('summary'); void runAsk(input); setInput(''); } }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="건물·질문 검색" aria-label="질문"
            onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); }} />
        </form>
        <span className="v2-bell" title={`주의 건물 ${warn.length}곳`} aria-label={`주의 건물 ${warn.length}곳`}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6V11a6 6 0 0 0-5-5.9V4a1 1 0 0 0-2 0v1.1A6 6 0 0 0 6 11v5l-2 2v1h16v-1z" fill="currentColor" /></svg>
          {warn.length > 0 && <b>{warn.length}</b>}
        </span>
        <button className={`v2-switch ${mode}`} role="switch" aria-checked={mode === 'light'} aria-label={mode === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}
          onClick={() => setMode((m) => (m === 'dark' ? 'light' : 'dark'))}>
          <span className="ico moon" aria-hidden="true">☾</span><span className="ico sun" aria-hidden="true">☀</span><i aria-hidden="true" />
        </button>
        <div className="v2-colors" role="radiogroup" aria-label="색">
          {ACCENTS.map((a) => (
            <button key={a.id} role="radio" aria-checked={accent === a.id} className={`dot ${a.id}${accent === a.id ? ' on' : ''}`} title={a.label} aria-label={a.label}
              onClick={() => pickAccent(a.id)} style={a.color ? { background: a.color } : undefined} />
          ))}
        </div>
      </header>

      {/* 제목 + 건물 번호 */}
      <section className="v2-title" aria-live="polite">
        <h1>{picked ?? '부산대 장전캠퍼스'}<small>{selMeta ? `${selCode}동 · ${selMeta.use ?? ''}${selMeta.sqm ? ` · ${fmt(selMeta.sqm)} m²` : ''}` : `건물 ${total}개 · 전기`}</small></h1>
        <div className="v2-chips">
          <button className={filter === 'priority' ? 'pill on' : 'pill'} onClick={() => setFilter('priority')}>우선 조사</button>
          <button className={filter === 'warn' ? 'pill on' : 'pill'} onClick={() => setFilter('warn')}>주의</button>
          {chipList.map((c) => (
            <button key={c.code} className={`num${c.name === picked ? ' on' : ''}`} onClick={() => pick(c.name)} disabled={!!busy} title={c.name}>{c.code}</button>
          ))}
        </div>
      </section>
      <div className="v2-arrows">
        <button onClick={() => step(-1)} aria-label="이전 건물" disabled={!!busy}>‹</button>
        <button onClick={() => step(1)} aria-label="다음 건물" disabled={!!busy}>›</button>
      </div>

      {/* 왼쪽 */}
      <aside className="v2-left">
        <Card id="c1" head={<><b>캠퍼스 현황</b><small>가상 데이터</small></>} min={mins.includes("c1")} onMin={toggleMin}>
          <div className="v2-hero">
            <div><b>{total || '–'}</b><span>건물</span></div>
            <i className="v2-dial" aria-hidden="true">⚡</i>
          </div>
          <p className="v2-note">{meta?.period ? `${md(meta.period[0])}–${md(meta.period[1])} · ${(meta.meters ?? ['electricity']).map((m) => (m === 'gas' ? '가스' : '전기')).join('·')}` : ''}<br />정상 {normal}곳 · 주의 {warn.length}곳 · 우선 조사 {candidates.length}곳</p>
          <div className="v2-tiles">
            <div><small>기준일</small><b>{md(meta?.today) || '–'}</b></div>
            <div><small>데이터</small><b>{meta?.data_quality ? fmt(Number((meta.data_quality as Record<string, unknown>).rows ?? 0)) : '–'}</b></div>
            <div><small>예상 보정</small><b className="sm">{meta?.has_weather ? '기온·학사일정' : '학사일정'}</b></div>
            <div><small>1순위 달</small><b>{leadMonth ? `${Number(leadMonth.slice(5))}월` : '–'}</b></div>
          </div>
        </Card>
        <Card id="c2" head={<><b>{picked ? `${picked.length > 9 ? picked.slice(0, 9) + '…' : picked} 통계` : '선택 건물 통계'}</b></>} min={mins.includes("c2")} onMin={toggleMin}>
          <div className="v2-stat">
            <div><b className="lime">{pct(selPct)}</b><span>예상 대비</span></div>
            <div className="r"><b>{actual?.value != null ? fmt(actual.value) : '–'}<em>{actual?.unit ?? 'kWh'}</em></b><span>실제</span></div>
          </div>
          <div className="v2-tiles">
            <div><small>예상</small><b>{expected?.value != null ? fmt(expected.value) : '–'}</b></div>
            <div><small>상태</small><b>{sel ? (sel.level === 'normal' ? '정상' : '주의') : '–'}</b></div>
            <div><small>이상 구간</small><b className="sm">{zone?.from ? `${md(zone.from)}–${md(zone.to)}` : '없음'}</b></div>
            <div><small>사용 패턴</small><b className="sm">{sel?.cluster ? String(sel.cluster) : '–'}</b></div>
          </div>
        </Card>
        <Card id="c3" head={<><b>브리핑 요약</b><small>{leadMonth ? `${Number(leadMonth.slice(5))}월 기준` : '오늘'}</small></>} min={mins.includes("c3")} onMin={toggleMin}>
          <div className="v2-rings">
            <Ring value={total ? normal / total : 0} label={total ? `${Math.round((normal / total) * 100)}%` : '–'} sub="정상" />
            <Ring value={total ? warn.length / total * 4 : 0} label={String(warn.length)} sub="주의" tone="warn" />
            <Ring value={candidates.length / 3} label={String(candidates.length)} sub="우선 조사" tone="alert" />
          </div>
          <div className="v2-tiles">
            <div><small>1순위</small><b className="sm">{candidates[0]?.name ?? '–'}</b></div>
            <div><small>최고 증가</small><b>{pct(warn[0] ? num(warn[0].value) : null)}</b></div>
          </div>
        </Card>
      </aside>

      {/* 아래 가운데 */}
      <section ref={center} className={`v2-center${mins.includes('center') ? ' min' : ''}`} aria-label="분석">
        <div className="v2-tabs" role="tablist">
          <button className="v2-minbtn" style={{ order: 9, marginLeft: 'auto' }} onClick={() => toggleMin('center')} aria-expanded={!mins.includes('center')}
            aria-label={mins.includes('center') ? '펼치기' : '최소화'} title={mins.includes('center') ? '펼치기' : '최소화'}>{mins.includes('center') ? '+' : '−'}</button>
          {(['summary', 'chart', 'history'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{{ summary: '요약', chart: '그래프', history: '이전 질문' }[t]}</button>
          ))}
        </div>
        {!mins.includes('center') && tab === 'summary' && (
          <>
            <div className="v2-score">
              <div className="v2-score-h"><b>{picked ?? '건물을 고르세요'}</b><span>{leadMonth && candidates.find((c) => c.name === picked) ? `${Number(leadMonth.slice(5))}월 · ` : ''}예상 대비</span></div>
              <div className="v2-score-m">
                <button className="round" onClick={() => step(-1)} aria-label="이전 건물" disabled={!!busy}>−</button>
                <div><b style={{ color: selPct !== null ? pctColor(selPct) : undefined }}>{pct(selPct)}</b><span>{busy ? '분석 중…' : head || '지도에서 건물을 누르세요'}</span></div>
                <button className="round lime" onClick={() => step(1)} aria-label="다음 건물" disabled={!!busy}>+</button>
              </div>
              <div className="v2-score-f">
                <span className="lime">{focus?.res.precomputed ? '미리 계산된 답' : focus ? '실시간 분석' : ''}{zone?.from ? ` · 이상 구간 ${md(zone.from)}–${md(zone.to)}` : ''}</span>
                <button className="v2-save" onClick={onSave} disabled={!focus || saved.includes(focus?.question ?? '')}>{focus && saved.includes(focus.question) ? '저장됨' : '저장'}</button>
              </div>
              <p className="v2-total">캠퍼스 합계 {monthly.length ? fmt(Math.round(monthly.reduce((a, m) => a + m.kwh, 0) / 1000)) : '–'} MWh · 주의 {warn.length}곳</p>
            </div>
            {monthly.length > 0 && (
              <table className="v2-grid" aria-label="캠퍼스 월별 전기 사용량(MWh)">
                <tbody>
                  <tr><th>월</th>{monthly.map((m) => <td key={m.month}>{Number(m.month.slice(5))}</td>)}<td className="sum">합계</td></tr>
                  <tr><th>MWh</th>{monthly.map((m) => <td key={m.month} className={m.month === leadMonth ? 'hit' : ''}>{fmt(Math.round(m.kwh / 1000))}</td>)}<td className="sum">{fmt(Math.round(monthly.reduce((a, m) => a + m.kwh, 0) / 1000))}</td></tr>
                </tbody>
              </table>
            )}
          </>
        )}
        {!mins.includes('center') && tab === 'chart' && <div className="v2-chart">{focus ? <AnswerCard key={focus.id} entry={focus} focus busy={!!busy} onAsk={(q) => { setTab('summary'); void runAsk(q); }} /> : <p className="v2-empty">아직 분석이 없습니다</p>}</div>}
        {!mins.includes('center') && tab === 'history' && (
          <ul className="v2-history">
            {entries.map((e) => <li key={e.id}><button onClick={() => { setEntries((p) => [e, ...p.filter((x) => x.id !== e.id)]); setTab('summary'); }}>{e.question}</button></li>)}
            {!entries.length && <li className="v2-empty">아직 없음</li>}
          </ul>
        )}
      </section>

      {/* 오른쪽 */}
      <aside className="v2-right">
        <Card id="c4" head={<><b>사용량 분포</b><small>{vals.length}개 건물</small></>} min={mins.includes("c4")} onMin={toggleMin}>
          <div className="v2-dist">
            <svg viewBox="0 0 100 100" className="v2-radar" aria-hidden="true">
              {[46, 32, 18].map((r) => <circle key={r} cx="50" cy="50" r={r} />)}
              <line x1="50" y1="4" x2="50" y2="96" /><line x1="4" y1="50" x2="96" y2="50" />
              {rows.map((r, i) => {
                const v = num(r.value); if (v === null) return null;
                const a = (i / Math.max(1, rows.length)) * Math.PI * 2, rad = Math.min(46, 6 + Math.abs(v) * 0.8);
                const on = String(r.building_code) === selCode;
                return <circle key={i} cx={50 + Math.cos(a) * rad} cy={50 + Math.sin(a) * rad} r={on ? 3.2 : 1.6} className={on ? 'on' : v >= 20 ? 'hi' : ''} />;
              })}
            </svg>
            <div className="v2-histo">
              <small>예상 대비 분포</small>
              <div>{hist9.map((h, i) => <i key={i} className={i === selBin ? 'on' : ''} style={{ height: `${(h / hiMax) * 100}%` }} title={`${bins[i]}%~ · ${h}곳`} />)}</div>
            </div>
          </div>
          <div className="v2-seg" aria-hidden="true">
            <i style={{ flex: low }} /><i className="mid" style={{ flex: Math.max(0, vals.length - low - high) }} /><i style={{ flex: high }} />
          </div>
          <div className="v2-seg-l"><span>예상 이하 {vals.length ? Math.round((low / vals.length) * 100) : 0}%</span><span className="lime">비슷 {vals.length ? Math.round(((vals.length - low - high) / vals.length) * 100) : 0}%</span><span>+20% 이상 {high}곳</span></div>
        </Card>
        <Card id="c5" head={<><b>건물 비교</b><small>같은 용도</small></>} min={mins.includes("c5")} onMin={toggleMin}>
          <div className="v2-usepills">
            {uses.map((u) => <button key={u} className={u === curUse ? 'on' : ''} onClick={() => setUseSel(u)}>{u.length > 3 ? u.slice(0, 3) : u}</button>)}
          </div>
          <div className="v2-tiles three">
            <div><small>{curUse === selMeta?.use ? '선택 건물' : curUse}</small><b className="lime">{curUse === selMeta?.use ? pct(selPct) : `${peers.length}곳`}</b></div>
            <div><small>순위</small><b>{rank >= 0 ? `${rank + 1}/${peers.length}` : '–'}</b></div>
            <div><small>중앙값</small><b>{pct(median)}</b></div>
          </div>
          <ul className="v2-bars">
            {peers.slice(0, 7).map((r) => {
              const v = num(r.value)!; const on = String(r.building_code) === selCode;
              return (
                <li key={String(r.building_code)} className={on ? 'on' : ''}>
                  <button onClick={() => pick(String(r.name))} disabled={!!busy}>
                    <span>{String(r.name)}</span><i><b style={{ width: `${(Math.abs(v) / maxAbs) * 100}%` }} /></i><em>{pct(v)}</em>
                  </button>
                </li>
              );
            })}
          </ul>
          {picked && <button className="v2-link" onClick={() => { setTab('summary'); void runAsk(`${picked} 비슷한 건물이랑 비교해 줘`); }} disabled={!!busy}>{picked} 비슷한 건물과 비교 →</button>}
        </Card>
      </aside>
      {toast && <div className={`toast ${toast.ok ? 'ok' : ''}`} role="status">{toast.text}</div>}
    </div>
  );
}
