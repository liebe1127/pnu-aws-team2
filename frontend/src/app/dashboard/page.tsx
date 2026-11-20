'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AnswerCard, { type Entry } from '@/components/AnswerCard';
import EvidencePanel from '@/components/EvidencePanel';
import { IconBoard, IconBookmark, IconBrief, IconDb, IconInfo, IconSearch, IconTrash } from '@/components/Icons';
import { fmt } from '@/components/Widget';
import { pctColor } from '@/lib/campus-status';
import * as api from '@/lib/api';
import { CAMPUS_NAME, DEFAULT_METER, meterLabel } from '@/lib/campus';
import type { AskResponse, Dashboard, HistoryItem, MetaResponse, WidgetSpec } from '@/lib/types';


const USERS = ['u1', 'u2', 'u3'];
// 데이터 품질 키 → 한국어 (A: 86a6bd4, data/meta.json 의 data_quality 키)
const DQ_LABEL: Record<string, string> = {
  rows: '통합 행 수',
  buildings: '건물 수',
  missing_raw: '원본 결측',
  missing_filled: '결측 보간',
  outliers_spike: '급등값 표시',
  outliers_zero_run: '연속 0 구간 표시',
};
interface Candidate {
  name: string;
  code: string;
  month: string;
  excess: number;
}

export default function Home() {
  const [userId, setUserId] = useState('u1');

  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [brief, setBrief] = useState<AskResponse | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [sessionQs, setSessionQs] = useState<string[]>([]);
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [openDash, setOpenDash] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [dashName, setDashName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [metaError, setMetaError] = useState(false);
  const [briefError, setBriefError] = useState(false);
  const [failedQuestion, setFailedQuestion] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [dqOpen, setDqOpen] = useState(false);
  const resultRef = useRef<HTMLDivElement>(null);
  const [resultNotice, setResultNotice] = useState('');
  const mainRef = useRef<HTMLDivElement>(null);
  const histRef = useRef(history);
  histRef.current = history;
  const busyRef = useRef(false);

  const showError = useCallback((e: unknown) => {
    setToast(e instanceof Error ? e.message : String(e));
    setTimeout(() => setToast(null), 6000);
  }, []);

  // 사용자 복원
  useEffect(() => {
    const saved = localStorage.getItem('team2.userId');
    if (saved) setUserId(saved);
  }, []);

  const refreshDashboards = useCallback(
    (uid: string) => api.listDashboards(uid).then(setDashboards).catch(showError),
    [showError],
  );
  useEffect(() => {
    localStorage.setItem('team2.userId', userId);
    refreshDashboards(userId);
  }, [userId, refreshDashboards]);

  // 경과 시간 (실제 경과만 표시)
  useEffect(() => {
    if (!busy) return;
    const t0 = Date.now();
    setElapsed(0);
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => clearInterval(t);
  }, [busy]);

  const run = useCallback(
    async (label: string, fn: () => Promise<void>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(label);
      try {
        await fn();
      } catch (e) {
        showError(e);
        throw e;
      } finally {
        busyRef.current = false;
        setBusy(null);
      }
    },
    [showError],
  );

  const runAsk = useCallback(
    async (q: string, opts: { record?: boolean; reveal?: boolean } = {}) => {
      const question = q.trim();
      if (!question || busyRef.current) return false;
      let ok = false;
      setFailedQuestion(null);
      setResultNotice('');
      await run(`「${question}」 AI 응답 대기`, async () => {
        const res = await api.ask(question, userId, histRef.current);
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setEntries((prev) => [{ id, question, res }, ...prev]);
        setHistory((h) =>
          [...h, { role: 'user' as const, content: question }, { role: 'assistant' as const, content: res.answer }].slice(-6),
        );
        setSelectedId(id);
        setResultNotice('분석이 완료되었습니다.');
        if (opts.reveal !== false) requestAnimationFrame(() => resultRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
        if (opts.record !== false) setSessionQs((qs) => (qs.includes(question) ? qs : [...qs, question]));
        ok = true;
      }).catch(() => setFailedQuestion(question));
      return ok;
    },
    [userId, run],
  );

  const retryMeta = () => {
    setMetaError(false);
    void api.getMeta().then(setMeta).catch((e) => { setMetaError(true); showError(e); });
  };
  const retryBriefing = () => {
    setBriefError(false);
    retryMeta();
    void run('브리핑 준비 중', async () => {
      setBrief(await api.getBriefing(userId));
    }).catch(() => setBriefError(true));
  };

  // 처음 열 때: 메타 + 브리핑, 첫 후보 자동 조사
  useEffect(() => {
    let alive = true;
    api.getMeta().then((m) => {
      if (alive) setMeta(m);
    }).catch((e) => { if (alive) { setMetaError(true); showError(e); } });
    run('브리핑 준비 중', async () => {
      const b = await api.getBriefing(userId);
      if (alive) setBrief(b);
    }).catch(() => { if (alive) setBriefError(true); });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const candidates: Candidate[] = useMemo(() => {
    const bar = brief?.widgets.find((w) => w.type === 'bar' && w.y === 'excess_kwh');
    return (bar?.data || []).slice(0, 3).map((d) => ({
      name: String(d.label),
      code: String(d.code ?? ''),
      month: String(d.month ?? ''),
      excess: Number(d.excess_kwh),
    }));
  }, [brief]);
  const campusMap: WidgetSpec | null = useMemo(() => brief?.widgets.find((w) => w.type === 'campus_map') || null, [brief]);
  const period = useMemo(() => {
    const [a, b] = meta?.period ?? [];
    const m = a && b ? `${a}~${b}`.match(/(\d{4})-(\d{2})-(\d{2})~(\d{4})-(\d{2})-(\d{2})/) : null;
    return m ? `${m[2]}.${m[3]}–${m[5]}.${m[6]}` : '';
  }, [meta]);
  // 브리핑이 실제로 본 기간(백엔드 KPI 카드의 sub 에 "YYYY-MM-DD ~ YYYY-MM-DD"로 온다)
  const briefPeriod = useMemo(() => {
    const k = brief?.widgets.find((w) => w.type === 'kpi');
    const m = String(k?.data?.[0]?.sub ?? '').match(/\d{4}-(\d{2})-(\d{2})\s*~\s*\d{4}-(\d{2})-(\d{2})/);
    return m ? `${m[1]}.${m[2]}–${m[3]}.${m[4]}` : '';
  }, [brief]);

  const pick = useCallback(
    (name: string, reveal = true) => {
      if (busyRef.current) return;
      setPicked(name);
      // 브리핑이 지난주가 아닌 기간(예: 5월)을 봤으면 백엔드 추천 질문에 그 기간이 붙어 있다 → 같은 기간으로 조사
      const q = brief?.suggestions?.find((s) => s.startsWith(`${name} `) && s.endsWith('왜 많이 썼어?')) ?? `${name} 왜 많이 썼어?`;
      const found = entries.find((e) => e.question === q);
      if (found) {
        // 이미 조사한 후보: 그 카드를 맨 위로
        setEntries((prev) => [found, ...prev.filter((e) => e.id !== found.id)]);
        setSelectedId(found.id);
        requestAnimationFrame(() => resultRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
        return;
      }
      runAsk(q, { record: false, reveal });
    },
    [entries, runAsk, brief],
  );

  // 캠퍼스 지도(첫 화면)에서 건물을 눌러 들어오면 ?q=질문 → 브리핑과 함께 그 질문을 바로 조사
  const urlQ = useMemo(() => (typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('q')?.trim() ?? ''), []);
  // 요청은 한 번에 하나(run)라서, 브리핑이 끝난(성공·실패) 뒤에 실행한다
  const urlQDone = useRef(false);
  useEffect(() => {
    if (!urlQ || urlQDone.current || !(brief || briefError)) return;
    urlQDone.current = true;
    const m = urlQ.match(/^(.+?) 왜 많이 썼어\?$/);
    if (m) setPicked(m[1]);
    // 새로고침 때 같은 질문이 다시 돌지 않게 주소에서 q 제거
    window.history.replaceState(null, '', window.location.pathname);
    const t = setTimeout(() => runAsk(urlQ), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brief, briefError]);

  // 브리핑이 오면 1순위 후보를 바로 조사 (지도에서 고른 건물이 있으면 그 조사를 우선)
  useEffect(() => {
    if (!(brief && candidates[0] && entries.length === 0 && !picked && !urlQ)) return;
    const t = setTimeout(() => pick(candidates[0].name, false), 0); // 브리핑 요청이 끝난 뒤 실행
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brief]);

  const scrollToBriefing = () => {
    const main = mainRef.current;
    if (!main) return;
    if (main.scrollHeight > main.clientHeight && getComputedStyle(main).overflowY !== 'visible') {
      main.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      main.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !input.trim()) return;
    const q = input;
    const ok = await runAsk(q);
    if (ok) setInput((current) => current === q ? '' : current); // 분석 중 작성한 다음 질문은 보존
  };

  const onSave = async () => {
    const name = dashName.trim() || `내 대시보드 ${dashboards.length + 1}`;
    if (sessionQs.length === 0) return showError(new Error('저장할 질문이 없습니다. 먼저 질문해 주세요.'));
    try {
      await api.saveDashboard(userId, name, sessionQs);
      setDashName('');
      refreshDashboards(userId);
    } catch (e) {
      showError(e);
    }
  };
  const onPin = async (q: string) => {
    try {
      await api.saveDashboard(userId, `고정: ${q.slice(0, 20)}`, [q]);
      refreshDashboards(userId);
    } catch (e) {
      showError(e);
    }
  };
  const onOpen = async (d: Dashboard) => {
    if (busyRef.current) return;
    setOpenDash(d.name);
    // "왜 많이 썼어?"처럼 앞 질문에 기대는 후속 질문이 있어 저장 순서대로 대화 이력을 이어 보낸다
    // (동시 실행(7dff8cf)은 빠르지만 후속 질문의 맥락을 잃는다 — 검수 지적)
    await run(`대시보드 「${d.name}」 다시 조회 중`, async () => {
      const slots: (Entry | null)[] = d.questions.map(() => null);
      const base = `${Date.now()}`;
      const hist: HistoryItem[] = [];
      for (const [i, q] of d.questions.entries()) {
        try {
          const res = await api.ask(q, userId, hist.slice(-6));
          slots[i] = { id: `${base}-${i}`, question: q, res };
          hist.push({ role: 'user', content: q }, { role: 'assistant', content: res.answer });
          setEntries(slots.filter((x): x is Entry => x !== null));
        } catch (e) {
          showError(e);
        }
      }
      const first = slots.find((x): x is Entry => x !== null);
      if (first) setSelectedId(first.id);
    }).catch(() => {});
  };
  const onDelete = async (d: Dashboard) => {
    try {
      await api.deleteDashboard(userId, d.dashboardId);
      refreshDashboards(userId);
    } catch (e) {
      showError(e);
    }
  };

  const list = entries;
  const selected = list.find((e) => e.id === selectedId) || list[0] || null;
  const dq = meta?.data_quality || {};


  const campus = meta?.campus || meta?.name || CAMPUS_NAME;
  const context = picked ? `${picked} · ${meterLabel(DEFAULT_METER)}${period ? ` · ${period}` : ''}` : campus;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">캠퍼스 에너지</div>
        <a className="brand-link" href="../" title="부산대 캠퍼스 지도 → IT관(102동) 호실 단위 3D">← 캠퍼스 지도</a>
        <a className="brand-link" href="../?room=310#it">IT관 310호 찾기 →</a>
        {meta && (
          <span className="site-pick">
            <span>{campus}</span>
            <span>· 기준일 {meta.today.replace(/-/g, '.')}</span>
          </span>
        )}
        <span className="spacer" />
        {api.MOCK && <span className="badge warn">시연 데이터</span>}
        <label className="user-pick">
          <span className="sr">사용자</span>
          <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="사용자">
            {USERS.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </label>
      </header>

      <aside className="nav" aria-label="탐색">
        <button className="nav-item on" onClick={scrollToBriefing}>
          <IconBrief /> 오늘의 브리핑
        </button>
        <a className="nav-item" href="#saved"><IconBoard /> 내 대시보드</a>
        <hr />
        <p className="nav-title" id="saved">저장한 분석</p>
        <ul className="saved">
          {dashboards.length === 0 && <li className="muted small">저장한 분석이 없습니다</li>}
          {dashboards.map((d) => (
            <li key={d.dashboardId}>
              <button className="link" onClick={() => onOpen(d)} title={`질문 ${d.questions.length}개를 지금 데이터로 다시 실행`}>
                <IconBookmark size={16} /> <span>{d.name}</span>
              </button>
              <button className="icon-btn" onClick={() => onDelete(d)} aria-label={`${d.name} 삭제`}><IconTrash size={15} /></button>
            </li>
          ))}
        </ul>
        <div className="save">
          <input placeholder="대시보드 이름" value={dashName} onChange={(e) => setDashName(e.target.value)} aria-label="대시보드 이름" />
          <button className="btn small" onClick={onSave} disabled={sessionQs.length === 0}>
            현재 질문 {sessionQs.length}개 저장
          </button>
          <p className="muted small">열면 저장된 질문을 지금 데이터로 다시 조회합니다.</p>
        </div>
        <hr />
        <div className="dq">
          <button className="nav-title row" onClick={() => setDqOpen((v) => !v)} aria-expanded={dqOpen}>
            데이터 통합 현황 <IconInfo size={16} />
          </button>
          <p className="small">
            {fmt(dq.rows)}행 · {fmt(dq.buildings)}개 건물
          </p>
          {dqOpen && (
            <dl className="small">
              <dt>기간</dt><dd>{meta?.period?.join(' ~ ')}</dd>

              {Object.entries(DQ_LABEL).map(([k, label]) =>
                dq[k] === undefined ? null : (
                  <Fragment key={k}>
                    <dt>{label}</dt><dd>{fmt(dq[k] as number)}{k === 'rows' || k === 'buildings' ? '' : '건'}</dd>
                  </Fragment>
                ),
              )}

            </dl>
          )}
        </div>
      </aside>

      <main className="main campus" ref={mainRef}>
        {openDash && (
          <p className="banner">
            대시보드 「{openDash}」의 질문을 지금 데이터로 다시 실행했습니다.
            <button className="link" onClick={() => setOpenDash(null)}>닫기</button>
          </p>
        )}
        <>
            <section className="map-hero brief-hero card" aria-label="오늘의 브리핑: 우선 조사 건물과 주의 건물">
              <WatchList rows={campusMap?.data ?? []} picked={picked} busy={!!busy} loading={!brief && !briefError} failed={briefError} onPick={pick} />
              <div className="side">
                <header>
                  <h1>{!brief ? '캠퍼스 사용량 브리핑' : candidates.length === 0 ? '우선 조사 대상 없음' : `우선 조사 ${candidates.length}곳`}</h1>
                  <span className="muted small" style={{ display: 'block' }}>
                    {briefPeriod ? `${briefPeriod} · ` : ''}기온·학사일정 보정 예상보다 많이 쓴 건물
                  </span>
                  {period && <span className="brief-period">가상 데이터 · {period}</span>}
                </header>
                {brief ? (
                  <>
                    {candidates[0] && (
                      <div className="callout">
                        <IconInfo size={22} />
                        <div>
                          <span className="callout-label">먼저 확인할 건물</span>
                          <b>{candidates[0].name}</b>
                          {/* 브리핑 첫 줄(기간·건수)은 제목과 겹치므로 첫 근거 줄만 */}
                          <p title={brief.answer}>{(brief.answer.split('\n').find((l) => /^[-·•]\s/.test(l.trim())) || brief.answer.split('\n')[0]).replace(/^\s*[-·•]\s*/, '')}</p>
                        </div>
                      </div>
                    )}
                    <p className="muted small" title="지도 '주의'는 약한 이상까지 포함한 더 넓은 기준이라 우선 조사 수와 다를 수 있습니다">
                      전체 {meta?.buildings.length ?? '—'}개 건물 · 오른쪽 '주의 건물'은 더 넓은 기준이라 수가 다를 수 있습니다
                    </p>
                    <div className="cands" aria-label="우선 조사 건물">
                      {candidates.map((c, i) => (
                        <button
                          key={c.code || c.name}
                          className={`cand ${picked === c.name ? 'on' : ''}`}
                          onClick={() => pick(c.name)}
                          disabled={!!busy}
                          aria-pressed={picked === c.name}
                        >
                          <span className="n">{String(i + 1).padStart(2, '0')}</span>
                          <span className="nm">{c.name}{c.month ? ` · ${Number(c.month.slice(5))}월` : ''}</span>
                          <span className="v">+{fmt(c.excess)} kWh</span>
                        </button>
                      ))}
                      {candidates.length === 0 && <p className="muted">분석 기간에 뚜렷한 이상이 없습니다.</p>}
                    </div>
                    <p className="muted small">수치 = 이상일에 보정 예상보다 더 쓴 양</p>
                  </>
                ) : (
                  briefError ? (
                    <div className="load-error" role="alert">
                      <b>브리핑을 불러오지 못했습니다.</b>
                      <p>연결을 확인한 뒤 다시 시도해 주세요.</p>
                      <button className="btn outline small" onClick={retryBriefing} disabled={!!busy}>다시 불러오기</button>
                    </div>
                  ) : <div className="skeleton" role="status" aria-busy="true"><span className="skeleton-line" /><span className="skeleton-line short" />브리핑을 준비하고 있습니다…</div>
                )}
              </div>
            </section>
            {busy && <div className="loading" role="status"><span className="spinner" /><span>{busy} · {elapsed}초{elapsed >= 8 && <small>처음 연결할 때는 서버 준비와 AI 분석에 시간이 걸릴 수 있습니다.</small>}</span></div>}
            {failedQuestion && !busy && <div className="load-error retry-question" role="alert"><div><b>분석 응답을 받지 못했습니다.</b><p>{failedQuestion}</p></div><button className="btn outline small" onClick={() => runAsk(failedQuestion)}>다시 분석</button></div>}
            <div ref={resultRef} className="analysis-results" aria-label="분석 결과" aria-busy={!!busy}>
            {resultNotice && <p className="muted small" role="status">{resultNotice}</p>}
            {list.map((en) => (
              <AnswerCard
                key={en.id}
                entry={en}
                busy={!!busy}
                onAsk={(q) => runAsk(q)}
                onPin={onPin}
                selected={selected?.id === en.id}
                onSelect={() => setSelectedId(en.id)}
              />
            ))}
            </div>
          </>

        <form className="composer" onSubmit={onSubmit}>
          <span className="ctx" title={context}>자유 질문 · {context}</span>
          <label className="field">
            <IconSearch />
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={`${picked || '건물'} 사용이 왜 늘었어?`}
              onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); }}
              aria-label="질문 입력"
            />
          </label>
          <button className="btn primary" type="submit" disabled={!!busy || !input.trim()}>{busy ? '분석 중…' : '질문하기'}</button>
        </form>
      </main>

      {(
        <EvidencePanel
          res={selected?.res || brief}
          traceLabel={selected ? selected.question : '브리핑'}
        />
      )}

      {toast && <div className="toast" role="alert">{toast}</div>}
    </div>
  );
}

/** 주의 건물 목록(지도 대신): 브리핑 campus_map 행 중 주의·이상, 예상 대비 % 큰 순. 색 칩 = 초록→노랑→빨강 척도 */
function WatchList({ rows, picked, busy, loading, failed, onPick }: {
  rows: Record<string, unknown>[]; picked: string | null; busy: boolean; loading: boolean; failed: boolean; onPick: (name: string) => void;
}) {
  const list = rows
    .filter((r) => r.level === 'warn' || r.level === 'alert')
    .map((r) => ({ name: String(r.name), code: String(r.building_code ?? r.building_id ?? ''), pct: typeof r.value === 'number' ? r.value : null, alert: r.level === 'alert' }))
    .sort((a, b) => (b.pct ?? -1e9) - (a.pct ?? -1e9));
  const normal = rows.filter((r) => r.level === 'normal').length;
  return (
    <div className="watch" aria-label="주의 건물">
      <header>
        <h2>주의 건물 {rows.length > 0 && <><b>{list.length}</b>곳</>}</h2>
        {rows.length > 0 && <span className="muted small">정상 {normal}곳 · 색 = 보정 예상 대비 사용량</span>}
      </header>
      {loading ? (
        <div className="skeleton" role="status" aria-busy="true"><span className="skeleton-line" /><span className="skeleton-line short" /></div>
      ) : rows.length === 0 ? (
        <p className="muted">{failed ? '브리핑을 다시 불러오면 주의 건물을 확인할 수 있습니다.' : '이번 응답에 건물별 판정이 없습니다. 건물 이름으로 질문해 주세요.'}</p>
      ) : list.length === 0 ? (
        <p className="muted">이번 기간 주의 단계 건물이 없습니다.</p>
      ) : (
        <ul>
          {list.map((b) => (
            <li key={b.code || b.name}>
              <button className={`watch-row ${picked === b.name ? 'on' : ''}`} onClick={() => onPick(b.name)} disabled={busy} aria-pressed={picked === b.name}
                title="누르면 원인 조사">
                <i style={{ background: b.pct !== null ? pctColor(b.pct) : 'var(--line)' }} aria-hidden />
                <span className="code">{b.code}</span>
                <span className="nm">{b.name}</span>
                <span className="v">{b.pct !== null ? `${b.pct > 0 ? '+' : ''}${b.pct.toFixed(1)}%` : '—'}</span>
                {b.alert && <span className="tag">이상</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
