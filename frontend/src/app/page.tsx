'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import AnswerBlock, { type Entry } from '@/components/AnswerBlock';
import * as api from '@/lib/api';
import type { Dashboard, HistoryItem, MetaResponse } from '@/lib/types';

const USERS = ['u1', 'u2', 'u3'];
const STAGES = ['질문 분석 중…', '데이터 조회 중…', '위젯 배치 중…', '답변 작성 중…'];

export default function Home() {
  const [userId, setUserId] = useState('u1');
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [sessionQs, setSessionQs] = useState<string[]>([]);
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [openDash, setOpenDash] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [dashName, setDashName] = useState('');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<HistoryItem[]>([]);
  historyRef.current = history;

  const showError = useCallback((e: unknown) => {
    setToast(e instanceof Error ? e.message : String(e));
    setTimeout(() => setToast(null), 5000);
  }, []);

  useEffect(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem('team2.userId') : null;
    if (saved) setUserId(saved);
  }, []);

  useEffect(() => {
    api.getMeta().then(setMeta).catch(showError);
  }, [showError]);

  const refreshDashboards = useCallback(
    (uid: string) => api.listDashboards(uid).then(setDashboards).catch(showError),
    [showError],
  );

  useEffect(() => {
    localStorage.setItem('team2.userId', userId);
    setEntries([]);
    setHistory([]);
    setSessionQs([]);
    setOpenDash(null);
    refreshDashboards(userId);
    setBusy(true);
    api
      .getBriefing(userId)
      .then((res) => setEntries([{ id: 'briefing', question: '오늘 볼 이상', res, kind: 'briefing' }]))
      .catch(showError)
      .finally(() => setBusy(false));
  }, [userId, refreshDashboards, showError]);

  useEffect(() => {
    if (!busy) return;
    setStage(0);
    const t = setInterval(() => setStage((s) => Math.min(s + 1, STAGES.length - 1)), 1800);
    return () => clearInterval(t);
  }, [busy]);

  useEffect(() => {
    if (entries.length > 1 || (busy && entries.length > 0)) bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [entries.length, busy]);

  const runAsk = useCallback(
    async (q: string, opts: { record?: boolean } = {}) => {
      const question = q.trim();
      if (!question) return;
      setBusy(true);
      try {
        const res = await api.ask(question, userId, historyRef.current);
        setEntries((prev) => [...prev, { id: `${Date.now()}-${Math.random()}`, question, res, kind: 'ask' }]);
        setHistory((h) => [...h, { role: 'user' as const, content: question }, { role: 'assistant' as const, content: res.answer }].slice(-6));
        if (opts.record !== false) setSessionQs((qs) => (qs.includes(question) ? qs : [...qs, question]));
      } catch (e) {
        showError(e);
      } finally {
        setBusy(false);
      }
    },
    [userId, showError],
  );

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const q = input;
    setInput('');
    runAsk(q);
  };

  const onSave = async () => {
    const name = dashName.trim() || `내 대시보드 ${dashboards.length + 1}`;
    if (sessionQs.length === 0) {
      showError(new Error('저장할 질문이 없습니다. 먼저 질문해 주세요.'));
      return;
    }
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
    setEntries([]);
    setHistory([]);
    setBusy(true);
    // 저장된 질문은 서로 독립이므로 동시에 보내고, 도착하는 대로 저장 순서에 맞춰 보여 준다.
    const slots: (Entry | null)[] = d.questions.map(() => null);
    await Promise.all(
      d.questions.map(async (q, i) => {
        try {
          const res = await api.ask(q, userId, []);
          slots[i] = { id: `${Date.now()}-${i}`, question: q, res, kind: 'ask' };
          setEntries(slots.filter((x): x is Entry => x !== null));
        } catch (e) {
          showError(e);
        }
      }),
    );
    setBusy(false);
  };
  const onDelete = async (d: Dashboard) => {
    try {
      await api.deleteDashboard(userId, d.dashboardId);
      refreshDashboards(userId);
    } catch (e) {
      showError(e);
    }
  };

  return (
    <>
      <header className="topbar">
        <h1>캠퍼스 에너지 AI 대시보드</h1>
        <span className="meta">
          {meta ? (
            <>
              기준일 <b>{meta.today}</b> · 캠퍼스(site) <b>{meta.site}</b> · 건물 <b>{meta.buildings.length}</b>개 · 미터{' '}
              <b>{meta.meters.join(', ')}</b>
            </>
          ) : (
            '메타 정보 불러오는 중…'
          )}
        </span>
        {api.MOCK && <span className="meta" style={{ color: 'var(--warn)' }}>MOCK</span>}
        <span className="spacer" />
        <label className="meta">
          사용자{' '}
          <select value={userId} onChange={(e) => setUserId(e.target.value)}>
            {USERS.map((u) => (
              <option key={u} value={u}>{u}</option>
            ))}
          </select>
        </label>
      </header>

      <div className="layout">
        <main className="main">
          {openDash && (
            <p className="section-title">
              대시보드 「{openDash}」 — 저장된 질문을 지금 데이터로 다시 실행한 결과
              <button className="btn ghost small" style={{ marginLeft: 10 }} onClick={() => setOpenDash(null)}>
                닫기
              </button>
            </p>
          )}
          {entries.map((en) => (
            <AnswerBlock key={en.id} entry={en} onAsk={(q) => !busy && runAsk(q)} onPin={onPin} />
          ))}
          {busy && (
            <div className="loading">
              <span className="spinner" /> {STAGES[stage]}
            </div>
          )}
          {!busy && entries.length === 0 && <div className="empty">질문을 입력해 보세요. 예: 지난주 전기 사용량 Top 5 건물</div>}
          <div ref={bottomRef} />
        </main>

        <aside className="side">
          <p className="section-title">내 대시보드</p>
          <div className="save">
            <input placeholder="대시보드 이름" value={dashName} onChange={(e) => setDashName(e.target.value)} />
            <button className="btn small" onClick={onSave} disabled={sessionQs.length === 0}>
              현재 질문 저장
            </button>
          </div>
          {sessionQs.length > 0 ? (
            <ol className="session-qs">{sessionQs.map((q) => <li key={q}>{q}</li>)}</ol>
          ) : (
            <p className="hint">이번에 물은 질문들이 저장됩니다. 열면 최신 데이터로 다시 실행해요.</p>
          )}
          <ul className="dash-list">
            {dashboards.length === 0 && <li className="qs">저장된 대시보드가 없습니다.</li>}
            {dashboards.map((d) => (
              <li key={d.dashboardId}>
                <div>
                  <div className="name" onClick={() => onOpen(d)}>{d.name}</div>
                  <div className="qs">질문 {d.questions.length}개</div>
                </div>
                <button className="btn ghost small" onClick={() => onDelete(d)} aria-label={`${d.name} 삭제`}>
                  삭제
                </button>
              </li>
            ))}
          </ul>

          {meta?.data_quality && (
            <>
              <p className="section-title">데이터 통합 현황</p>
              <div className="dq">
                <div>기간 <b>{meta.period.join(' ~ ')}</b></div>
                {Object.entries(meta.data_quality).map(([k, v]) => (
                  <div key={k}>
                    {DQ_LABEL[k] || k} <b>{typeof v === 'number' ? v.toLocaleString('ko-KR') : String(v)}</b>
                  </div>
                ))}
              </div>
            </>
          )}
        </aside>
      </div>

      <div className="composer">
        <form onSubmit={onSubmit}>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="에너지 데이터에 대해 물어보세요 (예: Luke관 지난주 왜 많이 썼어?)"
            aria-label="질문 입력"
          />
          <button className="btn" type="submit" disabled={busy || !input.trim()}>
            질문
          </button>
        </form>
      </div>

      {toast && <div className="toast" role="alert">{toast}</div>}
    </>
  );
}

const DQ_LABEL: Record<string, string> = {
  rows: '통합 행 수',
  buildings: '건물 수',
  missing_raw: '원본 결측',
  missing_filled: '결측 보간',
  outliers_spike: '급등값 표시',
  outliers_zero_run: '연속 0 구간 표시',
};
