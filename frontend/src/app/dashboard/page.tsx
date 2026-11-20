'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import AnswerCard, { periodWord, type Entry } from '@/components/AnswerCard';
import BuildingCard, { type CardBuilding } from '@/components/BuildingCard';
import { notSavable, scopedQuestion } from '@/lib/humanize';
import { IconBookmark, IconBrief, IconSearch, IconTrash } from '@/components/Icons';
import ThemeToggle from '@/components/ThemeToggle';
import { BatteryLogo, IntroSplash } from '@/components/Brand';
import MeterToggle from '@/components/MeterToggle';
import { fmt } from '@/components/Widget';
import { HEAT_GRADIENT, pctColor, PCT_RANGE } from '@/lib/campus-status';
import * as api from '@/lib/api';
import { DEFAULT_DATASET, useDatasetId, withDatasetHref } from '@/lib/dataset';
import { dataKind, dataLabel, EU, T, useProfile } from '@/lib/terms';
import type { DatasetInfo } from '@/lib/types';
import { CAMPUS_NAME, codeOf, has3D } from '@/lib/campus';
import type { AskContext, AskResponse, Dashboard, HistoryItem, MetaResponse } from '@/lib/types';

// 캠퍼스 3D 지도 창(three.js) — 브라우저에서만
const CampusMapPane = dynamic(() => import('@/components/CampusMapPane'), {
  ssr: false,
  loading: () => <section className="campus-pane"><div className="campus-pane-msg" role="status">캠퍼스 지도를 불러오는 중…</div></section>,
});
// 건물 3D 모델(도면이 있는 건물만, 지금 IT관). 건물 카드 [3D 모델]로 열리는 화면 전체 창 — 별도 페이지 없음
const ItgwanApp = dynamic(() => import('@/itgwan/ItgwanApp'), {
  ssr: false,
  loading: () => <div className="itg-root"><div className="itg-loading" role="status"><b>IT관 3D를 준비하고 있습니다</b></div></div>,
});
const USERS = ['u1', 'u2', 'u3'];
const FALLBACK_BASIS = '학사일정(주말·휴일·방학)';

interface Candidate {
  name: string;
  code: string;
  month: string;
  excess: number;
  /** 백엔드가 만든 질문(기간 포함). 화면이 직접 만들다 기간을 빠뜨리지 않게 그대로 쓴다 */
  q: string;
}

/** 저장본 다시 열기 결과 */
interface Reopen {
  name: string;
  total: number;
  failed: string[];
}

/** "제2공학관(재료관) 5월 왜 많이 썼어?" → 건물 이름 */
/** 현장 선택(스마트팜 등) — 발표 범위가 부산대라 보류(2026-11-21). 주소 ?dataset= 로는 계속 열린다 */
const SHOW_SITES = false;

const targetOf = (q: string) => q.match(/^(.+?)(?:\s+\d{1,2}월|\s+최근 30일)?\s+(?:전기\s+)?왜 많이 썼어\?$/)?.[1] ?? null;

export default function DashboardPage() {
  const [userId, setUserId] = useState('u1');
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  // 현장 프로필(용어)과 현장 목록 — 프로필은 getMeta()가 채운다. 현장이 하나면 선택 칸을 숨긴다
  const prof = useProfile();
  const TM = prof.terms;
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const datasetId = useDatasetId();
  useEffect(() => { api.listDatasets().then(setDatasets).catch(() => setDatasets([])); }, []);
  const metaRef = useRef<MetaResponse | null>(null);
  metaRef.current = meta;
  const [brief, setBrief] = useState<AskResponse | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [card, setCard] = useState<CardBuilding | null>(null); // 지도에서 누른 건물(간략 카드)
  const [view3d, setView3d] = useState<string | null>(null); // 3D 모델로 연 건물 번호
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [sessionQs, setSessionQs] = useState<string[]>([]);
  const [savedQs, setSavedQs] = useState<string[]>([]);
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [reopen, setReopen] = useState<Reopen | null>(null);
  const [input, setInput] = useState('');
  const [dashName, setDashName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [briefError, setBriefError] = useState(false);
  const [failedQuestion, setFailedQuestion] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [toast, setToast] = useState<{ text: string; ok?: boolean } | null>(null);
  const [dqOpen, setDqOpen] = useState(false);
  const mainRef = useRef<HTMLDivElement>(null);
  const histRef = useRef(history);
  histRef.current = history;
  const busyRef = useRef(false);

  const say = useCallback((text: string, ok = false) => {
    setToast({ text, ok });
    setTimeout(() => setToast(null), ok ? 2500 : 6000);
  }, []);
  const showError = useCallback((e: unknown) => say(e instanceof Error ? e.message : String(e)), [say]);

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

  /**
   * 모든 자연어 질문이 지나가는 하나뿐인 함수(대시보드 입력창·결과 카드 후속 질문·건물 카드·저장본·3D 보기).
   * 질문 → 결과 카드(맨 위). 같은 사용자·같은 대화 이력으로 /ask를 부르고, 화면 맥락은 context로만 붙인다.
   * 반환 = 응답(실패하거나 다른 분석 중이면 null)
   */
  const runAsk = useCallback(
    async (q: string, context?: AskContext): Promise<AskResponse | null> => {
      const question = q.trim();
      if (!question || busyRef.current) return null;
      let out: AskResponse | null = null;
      setFailedQuestion(null);
      await run(`「${question}」 AI 분석 중`, async () => {
        const res = await api.ask(question, userId, histRef.current, context);
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setEntries((prev) => [{ id, question, res }, ...prev]);
        // 차단된 질문은 이력에 넣지 않는다(가드레일이 이력까지 검사해 뒤의 정상 질문도 막힌다)
        if (!res.blocked) setHistory((h) => [...h, { role: 'user' as const, content: question }, { role: 'assistant' as const, content: res.answer }].slice(-6));
        setSelectedId(id);
        // 저장 대상 = 대상·기간을 붙인 문장(같은 후속 질문 '비슷한 건물이랑 비교해 줘'가 대상별로 따로 남게), 안내·차단 답은 제외
        if (!notSavable(res)) {
          const sq = scopedQuestion(question, res, metaRef.current?.buildings ?? []).q;
          setSessionQs((qs) => (qs.includes(sq) ? qs : [...qs, sq]));
        }
        const t = targetOf(question);
        if (t) setPicked(t);
        mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        out = res;
      }).catch(() => setFailedQuestion(question));
      return out;
    },
    [userId, run],
  );

  const loadBriefing = useCallback(() => {
    setBriefError(false);
    api.getMeta().then(setMeta).catch(showError);
    return run('브리핑 준비 중', async () => setBrief(await api.getBriefing(userId))).catch(() => setBriefError(true));
  }, [run, userId, showError]);

  useEffect(() => {
    void loadBriefing();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 미터 체크박스가 바뀌면 브리핑(지도·후보)을 다시 받고, 열려 있던 조사 카드는 비워 새 미터로 다시 조사하게 한다
  useEffect(() => {
    const on = () => {
      setEntries([]);
      setSelectedId(null);
      setPicked(null);
      void loadBriefing();
    };
    window.addEventListener('meterchange', on);
    return () => window.removeEventListener('meterchange', on);
  }, [loadBriefing]);

  const candidates: Candidate[] = useMemo(() => {
    const bar = brief?.widgets.find((w) => w.type === 'bar' && w.y === 'excess_kwh');
    return (bar?.data || []).slice(0, 3).map((d) => ({
      name: String(d.label), code: String(d.code ?? ''), month: String(d.month ?? ''), excess: Number(d.excess_kwh),
      q: typeof d.q === 'string' ? d.q.trim() : '',
    }));
  }, [brief]);
  const campusRows = useMemo(() => brief?.widgets.find((w) => w.type === 'campus_map')?.data ?? [], [brief]);
  // 사용량 데이터가 있는 건물 번호(지도에서 누를 수 있는 건물)
  const dataCodes = useMemo(() => new Set((meta?.buildings ?? []).map((b) => String((b as { building_code?: string; building_id?: string }).building_code ?? (b as { building_id?: string }).building_id ?? '')).filter(Boolean)), [meta]);
  /** 브리핑이 본 기간: KPI sub 의 "YYYY-MM-DD ~ YYYY-MM-DD" */
  const briefPeriod = useMemo(() => {
    const k = brief?.widgets.find((w) => w.type === 'kpi');
    const m = String(k?.data?.[0]?.sub ?? '').match(/(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/);
    return m ? periodWord(m[1], m[2]) : '';
  }, [brief]);
  const basisLabel = meta?.expected_basis || FALLBACK_BASIS;

  // 순서: 추천 질문(배포 때 미리 답해 둔 문장과 같음) → 후보 행의 q(기간 포함) → 건물 이름만.
  // 예전에는 추천 질문이 없으면 기간 없는 "<건물> 왜 많이 썼어?"를 보내 브리핑 기간이 아닌 기간을 조사했다.
  const questionFor = useCallback(
    (name: string) => {
      const c = candidates.find((x) => x.name === name);
      if (c?.q) return c.q; // 브리핑 후보: 백엔드 질문 그대로(예: '제2공학관(재료관) 5월 왜 많이 썼어?')
      // 주의 목록(같은 브리핑 기간): 1순위 질문의 기간 말을 붙인다
      const span = candidates[0]?.q.match(/\s(\d{1,2}월|최근 30일) 왜 많이 썼어\?$/)?.[1];
      const rowQ = campusRows.find((r) => String(r.name) === name)?.q; // 지도 주의 건물: 브리핑이 준 질문(기간 포함)
      if (typeof rowQ === 'string' && rowQ.trim()) return rowQ.trim();
      return brief?.suggestions?.find((s) => s.startsWith(`${name} `) && s.endsWith('왜 많이 썼어?'))
        ?? `${name}${span ? ` ${span}` : ''} 왜 많이 썼어?`;
    },
    [brief, candidates, campusRows],
  );
  const pick = useCallback(
    (name: string) => {
      if (busyRef.current) return;
      setPicked(name);
      const q = questionFor(name);
      const found = entries.find((e) => e.question === q);
      if (found) {
        setSelectedId(found.id);
        mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      void runAsk(q);
    },
    [entries, runAsk, questionFor],
  );

  /** 주소의 일부 파라미터만 바꾼다(null = 지움). 새로고침·공유해도 같은 카드·3D가 열리게 */
  const setUrl = (kv: Record<string, string | null>) => {
    const u = new URL(window.location.href);
    for (const [k, v] of Object.entries(kv)) {
      if (v === null) u.searchParams.delete(k);
      else u.searchParams.set(k, v);
    }
    window.history.replaceState(null, '', `${u.pathname}${u.search}`);
  };
  const openCard = useCallback((name: string, code: string) => {
    setCard({ name, code });
    setUrl({ building: code || null, view: null, room: null });
  }, []);
  const closeCard = () => { setCard(null); setUrl({ building: null, view: null, room: null }); };
  const open3D = (code: string) => {
    if (!has3D(code)) return;
    setView3d(code);
    setUrl({ building: code, view: '3d' });
  };
  const close3D = () => { setView3d(null); setUrl({ view: null, room: null }); };
  // 주소로 바로 열기: ?building=405 → 카드, ?building=102&view=3d(&room=310) → IT관 3D (예전 /itgwan 주소도 여기로 온다)
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const code = sp.get('building')?.trim();
    if (!code) return;
    setCard((c) => c ?? { code, name: code });
    if (sp.get('view') === '3d' && has3D(code)) setView3d(code);
  }, []);
  // 카드 이름: 주소로 열어 번호만 있으면 /meta가 오면 건물 이름으로
  useEffect(() => {
    if (!card || card.name !== card.code || !meta) return;
    const m = meta.buildings.find((x) => codeOf(x) === card.code);
    if (m) setCard({ code: card.code, name: m.name });
  }, [meta, card]);

  // 캠퍼스 지도에서 건물을 눌러 들어오면 ?q=질문 → 브리핑이 끝난 뒤 그 질문을 조사
  const urlQ = useMemo(() => (typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('q')?.trim() ?? ''), []);
  const urlQDone = useRef(false);
  useEffect(() => {
    // 다른 조사가 돌고 있으면 끝날 때까지 기다린다(그때 부르면 runAsk가 거절해 질문이 사라진다)
    if (!urlQ || urlQDone.current || !(brief || briefError) || busy) return;
    const t = setTimeout(() => {
      if (busyRef.current) return; // 다음 busy 변화 때 다시 시도
      urlQDone.current = true;
      setUrl({ q: null });
      void runAsk(urlQ);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brief, briefError, busy]);

  // 브리핑이 오면 1순위 후보를 바로 조사
  useEffect(() => {
    if (!(brief && candidates[0] && entries.length === 0 && !picked && !urlQ)) return;
    const t = setTimeout(() => pick(candidates[0].name), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brief]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !input.trim()) return;
    const q = input;
    const res = await runAsk(q);
    if (res) setInput((cur) => (cur === q ? '' : cur));
  };

  const onSaveSession = async () => {
    const name = dashName.trim() || `내 분석 ${dashboards.length + 1}`;
    if (sessionQs.length === 0) return;
    try {
      await api.saveDashboard(userId, name, sessionQs);
      setDashName('');
      setSavedQs((s) => [...new Set([...s, ...sessionQs])]);
      refreshDashboards(userId);
      say(`「${name}」 저장 (질문 ${sessionQs.length}개)`, true);
    } catch (e) {
      showError(e);
    }
  };
  /** 결과 카드의 '이 조사 저장': 그 질문 하나만, 대상·기간을 붙여 저장(다시 열 때 이력이 없어도 같은 대상·기간) */
  const onSaveEntry = async (en: Entry, fallbackName: string) => {
    const { q, label } = scopedQuestion(en.question, en.res, meta?.buildings ?? []);
    const name = label || fallbackName;
    const qs = [q];
    try {
      await api.saveDashboard(userId, name, qs);
      setSavedQs((s) => [...new Set([...s, en.question, q])]);
      refreshDashboards(userId);
      say(`「${name}」 저장`, true);
    } catch (e) {
      showError(e);
    }
  };
  /** 저장본 다시 열기: 저장 순서대로 대화 이력을 이어 보내고(후속 질문 맥락), 끝나면 그 이력을 이어 쓴다 */
  const onOpen = async (d: Dashboard) => {
    if (busyRef.current) return;
    await run(`「${d.name}」 다시 조회 중`, async () => {
      const got: Entry[] = [];
      const failed: string[] = [];
      const hist: HistoryItem[] = [];
      const base = `${Date.now()}`;
      for (const [i, q] of d.questions.entries()) {
        try {
          const res = await api.ask(q, userId, hist.slice(-6));
          got.unshift({ id: `${base}-${i}`, question: q, res });
          if (!res.blocked) hist.push({ role: 'user', content: q }, { role: 'assistant', content: res.answer });
          setEntries([...got]);
        } catch {
          failed.push(q);
        }
      }
      setHistory(hist.slice(-6));
      setSessionQs(d.questions.filter((q) => !failed.includes(q)));
      setSavedQs((s) => [...new Set([...s, ...d.questions])]);
      const t = d.questions.map(targetOf).find(Boolean);
      if (t) setPicked(t);
      if (got[0]) setSelectedId(got[0].id);
      setReopen({ name: d.name, total: d.questions.length, failed });
    }).catch(() => {});
  };
  const retryFailed = async () => {
    if (!reopen) return;
    const left: string[] = [];
    for (const q of reopen.failed) if (!(await runAsk(q))) left.push(q);
    setReopen({ ...reopen, failed: left });
  };
  const onDelete = async (d: Dashboard) => {
    if (!window.confirm(`「${d.name}」을(를) 삭제할까요? (질문 ${d.questions.length}개)`)) return;
    try {
      await api.deleteDashboard(userId, d.dashboardId);
      refreshDashboards(userId);
    } catch (e) {
      showError(e);
    }
  };

  const focus = entries.find((e) => e.id === selectedId) || entries[0] || null;
  const others = entries.filter((e) => e !== focus);
  const dq = meta?.data_quality || {};
  const campus = meta?.campus || meta?.name || CAMPUS_NAME;
  const today = meta?.today?.replace(/-/g, '.') ?? '';
  const pending = !focus && (busy || (!brief && !briefError));

  const isPnu = datasetId === DEFAULT_DATASET;
  return (
    <div className="app hud-app with-map">
      <header className="topbar">
        <a className="brand" href={withDatasetHref(`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/`, datasetId)} title={`첫 화면으로 · ${TM.site} 에너지`}><BatteryLogo size={28} />건전지<small>건강한 전기 지키미</small></a>
        {SHOW_SITES && datasets.length > 1 && (
          <label className="user-pick">
            <span className="sr">현장</span>
            <select value={datasetId} aria-label="현장(데이터셋) 선택"
              onChange={(e) => { const u = new URL(window.location.href); if (e.target.value === DEFAULT_DATASET) u.searchParams.delete('dataset'); else u.searchParams.set('dataset', e.target.value); window.location.assign(u.toString()); }}>
              {datasets.map((d) => <option key={d.id} value={d.id}>{d.name || d.id}</option>)}
            </select>
          </label>
        )}
        {today && <span className="hud-badge">기준일 {today} · 사후 분석</span>}
        <span className="hud-badge mark" title={isPnu ? campus : dataLabel()}>{api.MOCK ? '시연 데이터' : dataKind()}</span>
        {meta?.meters_info && <MeterToggle info={meta.meters_info} />}
        <span className="spacer" />
        <label className="user-pick">
          <span className="sr">사용자</span>
          <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="사용자">
            {USERS.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </label>
        <ThemeToggle />
      </header>

      <aside className="nav" aria-label="탐색">
        <button className="nav-item on" onClick={() => mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}>
          <IconBrief /> 브리핑
        </button>
        <hr />
        <p className="nav-title" id="saved">저장한 분석</p>
        <ul className="saved">
          {dashboards.length === 0 && <li className="muted small">아직 없음</li>}
          {dashboards.map((d) => (
            <li key={d.dashboardId}>
              <button className="link" onClick={() => onOpen(d)} disabled={!!busy} title={`질문 ${d.questions.length}개를 지금 데이터로 다시 조회`}>
                <IconBookmark size={16} /> <span>{d.name}</span>
              </button>
              <button className="icon-btn" onClick={() => onDelete(d)} aria-label={`${d.name} 삭제`}><IconTrash size={15} /></button>
            </li>
          ))}
        </ul>
        <div className="save">
          <input placeholder="이름 (선택)" value={dashName} onChange={(e) => setDashName(e.target.value)} aria-label="저장 이름" />
          <button className="btn outline small" onClick={onSaveSession} disabled={sessionQs.length === 0} title="열면 저장된 질문을 지금 데이터로 다시 조회합니다">
            지금까지 {sessionQs.length}개 저장
          </button>
        </div>
        <hr />
        <button className="nav-title row" onClick={() => setDqOpen((v) => !v)} aria-expanded={dqOpen}>데이터 {dqOpen ? '−' : '+'}</button>
        <p className="dq-line num">{fmt(dq.rows)}행 · {fmt(dq.buildings)}개 {TM.unit}</p>
        {dqOpen && (
          <dl className="small dq">
            <dt>기간</dt><dd>{meta?.period?.join(' ~ ')}</dd>
            <dt>예상 보정</dt><dd>{basisLabel}</dd>
            <dt>기온</dt><dd>{meta?.has_weather === false ? '없음(미반영)' : '반영'}</dd>
          </dl>
        )}
      </aside>

      <div className="map-col">
        <CampusMapPane rows={campusRows} dataCodes={dataCodes} selected={card?.name ?? picked} onPick={openCard} />
        {card && (
          <BuildingCard
            key={card.code || card.name}
            b={card}
            info={meta?.buildings.find((x) => codeOf(x) === card.code)}
            row={campusRows.find((r) => String(r.building_code ?? r.building_id ?? '') === card.code)}
            hasData={!!card.code && dataCodes.has(card.code)}
            busy={!!busy}
            onInvestigate={() => pick(card.name)}
            onOpen3D={() => open3D(card.code)}
            onClose={closeCard}
          />
        )}
      </div>

      <main className="main" ref={mainRef}>
        {reopen && (
          <p className="banner" role="status">
            「{reopen.name}」 {reopen.total}개 중 {reopen.total - reopen.failed.length}개 다시 조회
            {reopen.failed.length > 0 && <span className="fail">· 실패 {reopen.failed.length}개</span>}
            {reopen.failed.length > 0 && <button className="btn outline small" onClick={retryFailed} disabled={!!busy}>실패한 질문 다시</button>}
            <button className="link" onClick={() => setReopen(null)}>닫기</button>
          </p>
        )}

        <div className="focus-row">
          {focus ? (
            <AnswerCard
              key={focus.id}
              entry={focus}
              focus
              busy={!!busy}
              basisLabel={basisLabel}
              onAsk={(q) => runAsk(q)}
              onSave={onSaveEntry}
              saved={savedQs.includes(focus.question)}
            />
          ) : briefError ? (
            <div className="hud-card card load-error" role="alert">
              <b>브리핑을 불러오지 못했습니다.</b>
              <p>처음 연결이면 서버가 깨어나는 중일 수 있습니다.</p>
              <button className="btn outline small" onClick={() => loadBriefing()} disabled={!!busy}>다시 불러오기</button>
            </div>
          ) : (
            <div className="hud-card card focus skeleton" role="status" aria-busy={!!pending}>
              <p className="headline"><b>{candidates[0] ? `${candidates[0].name}${briefPeriod ? ` · ${briefPeriod}` : ''}` : '오늘 볼 이상을 고르는 중'}</b></p>
              <span className="skeleton-line" /><span className="skeleton-line" /><span className="skeleton-line short" />
              {busy ? `${busy} · ${elapsed}초` : '브리핑 준비 중'}
            </div>
          )}
          <WatchList
            candidates={candidates}
            rows={campusRows}
            picked={picked}
            busy={!!busy}
            loading={!brief && !briefError}
            period={briefPeriod}
            basis={basisLabel}
            onPick={pick}
          />
        </div>

        {busy && focus && (
          <div className="loading" role="status" aria-busy="true"><span className="spinner" aria-hidden="true" /><span>{busy} · 분석 중… {elapsed}초{elapsed >= 10 && <small>서버를 깨우는 중일 수 있어요. 조금만 기다려 주세요</small>}</span></div>
        )}
        {failedQuestion && !busy && (
          <div className="load-error retry-question" role="alert">
            <div><b>응답을 받지 못했습니다.</b><p>{failedQuestion}</p></div>
            <button className="btn outline small" onClick={() => runAsk(failedQuestion)}>다시 분석</button>
          </div>
        )}

        {others.length > 0 && <p className="more-title">이전 결과 {others.length}개</p>}
        {others.map((en) => (
          <AnswerCard
            key={en.id}
            entry={en}
            busy={!!busy}
            basisLabel={basisLabel}
            onAsk={(q) => runAsk(q)}
            onSave={onSaveEntry}
            saved={savedQs.includes(en.question)}
            onSelect={() => { setSelectedId(en.id); mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' }); }}
          />
        ))}

        <form className="composer" onSubmit={onSubmit}>
          <span className="ctx">{picked ? `이어서 묻기 · ${picked}` : '자유 질문'}</span>
          <label className="field">
            <IconSearch />
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={picked ? `${picked} 비슷한 ${TM.unit}이랑 비교해 줘` : '지난주 전기 사용량 Top 5'}
              onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); }}
              aria-label="질문 입력"
            />
          </label>
          <button className="btn primary" type="submit" disabled={!!busy || !input.trim()}>{busy ? '분석 중…' : '질문하기'}</button>
        </form>
      </main>

      {toast && <div className={`toast ${toast.ok ? 'ok' : ''}`} role={toast.ok ? 'status' : 'alert'}>{toast.text}</div>}
      {view3d === '102' && (
        // 3D 안의 질문도 같은 runAsk(같은 사용자·이력). 보고 있는 건물은 context로만 알린다
        <ItgwanApp onClose={close3D} onAsk={(q) => runAsk(q, { building_code: view3d })} busy={!!busy} />
      )}
      <IntroSplash />
    </div>
  );
}

/** 오른쪽 목록: 우선 조사(◆, 급증 기준) + 주의 건물. 색 = 보정 예상 대비 % (파랑→노랑→빨강) */
function WatchList({ candidates, rows, picked, busy, loading, period, basis, onPick }: {
  candidates: Candidate[]; rows: Record<string, unknown>[]; picked: string | null; busy: boolean; loading: boolean;
  period: string; basis: string; onPick: (name: string) => void;
}) {
  // 후보 이름은 '인문관·가스'처럼 미터가 붙을 수 있어 지도 행과는 건물 번호로 맞춘다
  const pri = new Set(candidates.map((c) => c.code || c.name));
  const byName = new Map(rows.map((r) => [String(r.name), r]));
  const byCode = new Map(rows.map((r) => [String(r.building_code ?? r.building_id ?? ''), r]));
  const warn = rows
    .filter((r) => (r.level === 'warn' || r.level === 'alert') && !pri.has(String(r.building_code ?? r.building_id ?? r.name)))
    .map((r) => ({ name: String(r.name), code: String(r.building_code ?? r.building_id ?? ''), pct: typeof r.value === 'number' ? r.value : null }));
  const items = [
    ...candidates.map((c) => {
      const r = byCode.get(c.code) ?? byName.get(c.name);
      return { name: c.name, code: c.code || String(r?.building_code ?? ''), pct: typeof r?.value === 'number' ? (r.value as number) : null, pri: true, excess: c.excess };
    }),
    ...warn.sort((a, b) => (b.pct ?? -1e9) - (a.pct ?? -1e9)).map((w) => ({ ...w, pri: false, excess: null as number | null })),
  ];
  return (
    <aside className="watch" aria-label={`우선 조사·주의 ${T().unit}`}>
      <h2>우선 조사 <b className="num">{candidates.length}</b> · 주의 <b className="num">{warn.length}</b></h2>
      <p className="rule">{period ? `${period} · ` : ''}예상({basis} 보정) 대비. ◆ = 직전 4주 대비로도 급증</p>
      {loading ? (
        <div className="skeleton" role="status" aria-busy="true"><span className="skeleton-line" /><span className="skeleton-line short" /></div>
      ) : items.length === 0 ? (
        <p className="muted small">이 기간 뚜렷한 이상 없음</p>
      ) : (
        <ul>
          {items.map((b) => (
            <li key={b.code || b.name}>
              <button className={`watch-row ${picked === b.name ? 'on' : ''}`} onClick={() => onPick(b.name)} disabled={busy} aria-pressed={picked === b.name} title="누르면 원인 조사">
                <i style={{ background: b.pct !== null ? pctColor(b.pct) : 'var(--hud-line)' }} aria-hidden />
                <span className="code">{b.code}</span>
                <span className="nm">{b.name}</span>
                <span className="v">{b.pct !== null ? `${b.pct > 0 ? '+' : ''}${b.pct.toFixed(1)}%` : '—'}</span>
                {b.pri && <span className="pri">◆ 우선 조사{b.excess ? ` · 이상일 초과 ${fmt(b.excess)} ${EU()}` : ''}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="watch-legend" aria-label="색 척도">
        <span className="num">{PCT_RANGE[0]}%</span><em style={{ background: HEAT_GRADIENT }} /><span className="num">+{PCT_RANGE[1]}%</span>
      </div>
    </aside>
  );
}
