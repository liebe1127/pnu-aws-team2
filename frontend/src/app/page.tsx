'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AnswerCard, { type Entry } from '@/components/AnswerCard';
import DistrictView from '@/components/DistrictView';
import EvidencePanel from '@/components/EvidencePanel';
import { IconBoard, IconBookmark, IconBrief, IconDb, IconInfo, IconSearch, IconTrash } from '@/components/Icons';
import { fmt } from '@/components/Widget';
import * as api from '@/lib/api';
import type { AskResponse, Dashboard, HistoryItem, MetaResponse, WidgetSpec } from '@/lib/types';

type Tab = 'campus' | 'district';
const USERS = ['u1', 'u2', 'u3'];
const METER_SHORT: Record<string, string> = {
  '냉수(냉방)': '냉수', '증기(난방)': '증기', '온수(난방)': '온수', 전기: '전기', 가스: '가스',
};

interface Candidate {
  name: string;
  meter: string;
  excess: number;
}

export default function Home() {
  const [userId, setUserId] = useState('u1');
  const [tab, setTab] = useState<Tab>('campus');
  const [site, setSite] = useState<string>('');
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [brief, setBrief] = useState<AskResponse | null>(null);
  const [district, setDistrict] = useState<AskResponse | null>(null);
  const [entries, setEntries] = useState<Record<Tab, Entry[]>>({ campus: [], district: [] });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [history, setHistory] = useState<Record<Tab, HistoryItem[]>>({ campus: [], district: [] });
  const [sessionQs, setSessionQs] = useState<string[]>([]);
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [openDash, setOpenDash] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [dashName, setDashName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [dqOpen, setDqOpen] = useState(false);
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
    async (q: string, opts: { tab?: Tab; record?: boolean; candidate?: string } = {}) => {
      const question = q.trim();
      const t = opts.tab ?? tab;
      if (!question) return false;
      let ok = false;
      await run('분석 중', async () => {
        const res = await api.ask(question, userId, histRef.current[t], t === 'campus' ? site || undefined : undefined);
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setEntries((prev) => ({ ...prev, [t]: [{ id, question, res }, ...prev[t]] }));
        setHistory((h) => ({
          ...h,
          [t]: [...h[t], { role: 'user' as const, content: question }, { role: 'assistant' as const, content: res.answer }].slice(-6),
        }));
        setSelectedId(id);
        if (opts.record !== false) setSessionQs((qs) => (qs.includes(question) ? qs : [...qs, question]));
        ok = true;
      }).catch(() => {});
      return ok;
    },
    [tab, userId, site, run],
  );

  // site 바뀌면: 메타 + 브리핑, 첫 후보 자동 조사
  useEffect(() => {
    let alive = true;
    setBrief(null);
    setEntries((p) => ({ ...p, campus: [] }));
    setHistory((h) => ({ ...h, campus: [] }));
    setPicked(null);
    api.getMeta(site || undefined).then((m) => {
      if (!alive) return;
      setMeta(m);
      if (!site && m.site) setSite(m.site);
    }).catch(showError);
    if (!site) return;
    run('브리핑 준비 중', async () => {
      const b = await api.getBriefing(userId, { site });
      if (alive) setBrief(b);
    }).catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [site]);

  const candidates: Candidate[] = useMemo(() => {
    const bar = brief?.widgets.find((w) => w.type === 'bar' && w.y === 'excess_kwh');
    return (bar?.data || []).slice(0, 3).map((d) => {
      const [name, meter] = String(d.label).split('·');
      return { name, meter: meter || '', excess: Number(d.excess_kwh) };
    });
  }, [brief]);
  const campusMap: WidgetSpec | null = useMemo(() => brief?.widgets.find((w) => w.type === 'campus_map') || null, [brief]);
  const period = useMemo(() => {
    const k = brief?.widgets.find((w) => w.type === 'kpi');
    const sub = String(k?.data?.[0]?.sub ?? '');
    const m = sub.match(/(\d{4})-(\d{2})-(\d{2})\s*~\s*(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[2]}.${m[3]}–${m[5]}.${m[6]}` : '';
  }, [brief]);

  const pick = useCallback(
    (name: string) => {
      setPicked(name);
      const q = `${name} 왜 많이 썼어?`;
      const found = entries.campus.find((e) => e.question === q);
      if (found) {
        // 이미 조사한 후보: 그 카드를 맨 위로
        setEntries((prev) => ({ ...prev, campus: [found, ...prev.campus.filter((e) => e.id !== found.id)] }));
        setSelectedId(found.id);
        return;
      }
      runAsk(q, { tab: 'campus', record: false });
    },
    [entries.campus, runAsk],
  );

  // 브리핑이 오면 1순위 후보를 바로 조사
  useEffect(() => {
    if (!(brief && candidates[0] && entries.campus.length === 0 && !picked)) return;
    const t = setTimeout(() => pick(candidates[0].name), 0); // 브리핑 요청이 끝난 뒤 실행
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brief]);

  // 상권 탭은 처음 열 때 한 번 브리핑
  useEffect(() => {
    if (tab !== 'district' || district) return;
    run('상권 브리핑 준비 중', async () => {
      setDistrict(await api.getBriefing(userId, { tab: 'district' }));
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !input.trim()) return;
    const q = input;
    const ok = await runAsk(q);
    if (ok) setInput(''); // 실패하면 질문을 남겨 다시 보낼 수 있게
    mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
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
    if (busy) return;
    setOpenDash(d.name);
    for (const q of d.questions) {
      // eslint-disable-next-line no-await-in-loop
      await runAsk(q, { record: false });
    }
  };
  const onDelete = async (d: Dashboard) => {
    try {
      await api.deleteDashboard(userId, d.dashboardId);
      refreshDashboards(userId);
    } catch (e) {
      showError(e);
    }
  };

  const list = entries[tab];
  const selected = list.find((e) => e.id === selectedId) || list[0] || null;
  const dq = meta?.data_quality || {};
  const siteInfo = meta?.sites?.find((s) => s.site === site);
  const context =
    tab === 'district'
      ? '부산대 정문 상권'
      : picked
        ? `${picked}${candidates.find((c) => c.name === picked) ? ` · ${METER_SHORT[candidates.find((c) => c.name === picked)!.meter] || ''}` : ''}${period ? ` · ${period}` : ''}`
        : `${site} 캠퍼스`;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">캠퍼스 에너지</div>
        <nav className="tabs" role="tablist" aria-label="화면">
          <button role="tab" aria-selected={tab === 'campus'} className={tab === 'campus' ? 'on' : ''} onClick={() => setTab('campus')}>
            캠퍼스
          </button>
          <button role="tab" aria-selected={tab === 'district'} className={tab === 'district' ? 'on' : ''} onClick={() => setTab('district')}>
            부산대 정문 상권
          </button>
        </nav>
        {tab === 'campus' && meta && (
          <label className="site-pick">
            <span>BDG2 ·</span>
            <select value={site} onChange={(e) => setSite(e.target.value)} aria-label="캠퍼스(site) 선택" disabled={!!busy}>
              {(meta.sites || [{ site: meta.site, buildings: meta.buildings.length, meters: [] }]).map((s) => (
                <option key={s.site} value={s.site}>
                  {s.site} ({s.buildings}개)
                </option>
              ))}
            </select>
            <span>· 기준일 {meta.today.replace(/-/g, '.')}</span>
          </label>
        )}
        {tab === 'district' && <span className="site-pick static">장전동 실데이터 · 상가 2026.09 · 승하차 2026.01–09 · 전력 2024.08–2026.07</span>}
        <span className="spacer" />
        {api.MOCK && <span className="badge warn">MOCK</span>}
        <label className="user-pick">
          <span className="sr">사용자</span>
          <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="사용자">
            {USERS.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </label>
      </header>

      <aside className="nav" aria-label="탐색">
        <button className="nav-item on" onClick={() => mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}>
          <IconBrief /> {tab === 'campus' ? '오늘의 브리핑' : '상권 브리핑'}
        </button>
        <a className="nav-item" href="#saved"><IconBoard /> 내 대시보드</a>
        <hr />
        <p className="nav-title" id="saved">저장한 분석</p>
        <ul className="saved">
          {dashboards.length === 0 && <li className="muted small">아직 없습니다</li>}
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
        {tab === 'campus' ? (
          <div className="dq">
            <button className="nav-title row" onClick={() => setDqOpen((v) => !v)} aria-expanded={dqOpen}>
              데이터 통합 현황 <IconInfo size={16} />
            </button>
            <p className="small">
              {fmt(dq.rows)}행 · {fmt(dq.buildings)}개 건물{dq.sites ? ` · ${dq.sites}개 캠퍼스` : ''}
            </p>
            {dqOpen && (
              <dl className="small">
                <dt>기간</dt><dd>{meta?.period?.join(' ~ ')}</dd>
                <dt>이 캠퍼스</dt><dd>{siteInfo ? `${siteInfo.buildings}개 · ${siteInfo.meters.length}개 미터` : '—'}</dd>
                <dt>결측 보간</dt><dd>{fmt(dq.missing_filled)}건</dd>
                <dt>급등 이상값</dt><dd>{fmt(dq.outliers_spike)}건</dd>
                <dt>계량 0 연속</dt><dd>{fmt(dq.outliers_zero_run)}건</dd>
              </dl>
            )}
          </div>
        ) : (
          <div className="dq">
            <p className="nav-title">데이터 출처</p>
            <ul className="sources small">
              <li><b>상가</b> 소상공인 상가(상권)정보 · 2026.09</li>
              <li><b>승하차</b> 부산교통공사 · 2026.01–09</li>
              <li><b>전력</b> 건축HUB 건물에너지 · 월별 2024.08–2026.07</li>
            </ul>
            <p className="muted small">기간·대상이 데이터마다 다릅니다.</p>
          </div>
        )}
      </aside>

      <main className={`main ${tab}`} ref={mainRef}>
        {openDash && (
          <p className="banner">
            대시보드 「{openDash}」의 질문을 지금 데이터로 다시 실행했습니다.
            <button className="link" onClick={() => setOpenDash(null)}>닫기</button>
          </p>
        )}
        {tab === 'campus' ? (
          <>
            <section className="hero card">
              <header className="hero-head row">
                <h1>오늘 볼 이상 {candidates.length || ''}건</h1>
                <span className="muted">
                  BDG2 · {site} · 기준일 {meta?.today.replace(/-/g, '.')}
                  {period && <> <span className="sep">|</span> 분석 기간 {period}</>}
                </span>
              </header>
              {brief ? (
                <>
                  {candidates[0] && (
                    <div className="callout">
                      <IconInfo size={22} />
                      <div>
                        <b>{candidates[0].name} {METER_SHORT[candidates[0].meter] || candidates[0].meter} 사용을 먼저 확인하세요.</b>
                        <p>{brief.answer.split(/(?<=요\.|다\.)\s/)[0]}</p>
                      </div>
                    </div>
                  )}
                  <p className="muted">우선 확인 {candidates.length}건 · 전체 {meta?.buildings.length ?? '—'}개 건물 중</p>
                  <div className="cands" role="list">
                    {candidates.map((c, i) => (
                      <button
                        key={c.name + c.meter}
                        role="listitem"
                        className={`cand ${picked === c.name ? 'on' : ''}`}
                        onClick={() => pick(c.name)}
                        disabled={!!busy}
                        aria-pressed={picked === c.name}
                      >
                        <span className="n">{String(i + 1).padStart(2, '0')}</span>
                        <span className="nm">{c.name} · {METER_SHORT[c.meter] || c.meter}</span>
                        <span className="v">+{fmt(c.excess)} kWh</span>
                      </button>
                    ))}
                    {candidates.length === 0 && <p className="muted">지난주에는 뚜렷한 이상이 없습니다.</p>}
                  </div>
                  <p className="muted small">수치 = 이상으로 표시된 날들의 예상 초과량 합계. 증감률은 조사 카드에서 기간 전체 기준으로 봅니다.</p>
                </>
              ) : (
                <div className="skeleton" aria-busy="true">브리핑을 준비하고 있습니다…</div>
              )}
            </section>
            {busy && <div className="loading" role="status"><span className="spinner" /> {busy} · {elapsed}초</div>}
            {list.map((en) => (
              <AnswerCard
                key={en.id}
                entry={en}
                onAsk={(q) => runAsk(q)}
                onPin={onPin}
                selected={selected?.id === en.id}
                onSelect={() => setSelectedId(en.id)}
              />
            ))}
          </>
        ) : (
          <>
            {busy && <div className="loading" role="status"><span className="spinner" /> {busy} · {elapsed}초</div>}
            {district ? <DistrictView res={district} onAsk={(q) => runAsk(q)} /> : !busy && <div className="skeleton">상권 데이터를 불러오지 못했습니다.</div>}
            {list.map((en) => (
              <AnswerCard key={en.id} entry={en} onAsk={(q) => runAsk(q)} onPin={onPin} selected={selected?.id === en.id} onSelect={() => setSelectedId(en.id)} />
            ))}
          </>
        )}

        <form className="composer" onSubmit={onSubmit}>
          <span className="ctx" title="지금 질문의 맥락">{context}</span>
          <label className="field">
            <IconSearch />
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={tab === 'campus' ? `${picked || '건물'} 사용이 왜 늘었어?` : '방학 중 전력 낭비가 의심되는 건물은?'}
              aria-label="질문 입력"
            />
          </label>
          <button className="btn primary" type="submit" disabled={!!busy || !input.trim()}>질문하기</button>
        </form>
      </main>

      {tab === 'campus' && (
        <EvidencePanel
          res={selected?.res || brief}
          traceLabel={selected ? selected.question : '브리핑'}
          mapWidget={campusMap}
          selected={picked || undefined}
          onPick={(n) => pick(n)}
        />
      )}

      {toast && <div className="toast" role="alert">{toast}</div>}
    </div>
  );
}
