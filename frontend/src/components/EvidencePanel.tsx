'use client';

import type { AskResponse } from '@/lib/types';

const STEP_KO: Record<string, string> = {
  understand: '질문 이해',
  tool: '데이터 조회',
  sql: 'SQL 조회',
  layout: '위젯 배치',
  compose: '답변 작성',
};

const INTENT_KO: Record<string, string> = {
  briefing: '자동 브리핑', ranking: '순위', trend: '추이', compare_period: '기간 비교', anomalies: '이상 징후', explain: '원인 분석',
  similar: '유사 건물', clusters: '패턴 분류', saving: '절감', campus: '캠퍼스 지도', overview: '데이터 현황',
  sql: '자유 조회', chat: '안내',
};

/** 질문 이해 결과(JSON 문자열)는 '의도 · 도구 · 대상'으로 줄여 보여 준다. 원문은 title에. */
function summarize(step: string, s: string): string {
  if (step !== 'understand') return s.length > 90 ? `${s.slice(0, 90)}…` : s;
  const intent = s.match(/intent=(\w+)/)?.[1];
  const tools = Array.from(s.matchAll(/"tool":\s*"(\w+)"/g)).map((m) => INTENT_KO[m[1]] || m[1]);
  const bld = Array.from(s.matchAll(/building=(\d{3}(?:-\d)?)/g)).map((m) => m[1]);
  if (!intent) return s.length > 90 ? `${s.slice(0, 90)}…` : s;
  return [`의도 ${INTENT_KO[intent] || intent}`, tools.length ? `도구 ${Array.from(new Set(tools)).join('·')}` : '',
    bld.length ? `대상 ${Array.from(new Set(bld)).join(', ')}` : ''].filter(Boolean).join(' · ');
}

/** "AI가 한 일": 응답의 trace(실제 실행 기록)만 그린다. 만들어 낸 단계·시간은 넣지 않는다. */
export function TraceTimeline({ res, label }: { res: AskResponse | null; label?: string }) {
  const trace = res?.trace || [];
  if (!res || trace.length === 0) return <p className="muted small">아직 실행 기록이 없습니다.</p>;
  const total = trace.reduce((s, t) => s + (t.ms || 0), 0);
  return (
    <div className="trace">
      <p className="muted small">
        {label ? `${label} · ` : ''}
        {trace.length}단계 · {total ? `${(total / 1000).toFixed(1)}초` : '—'}
      </p>
      <ol className="timeline">
        {trace.map((t, i) => {
          const isSql = /\b(SELECT|WITH)\b/i.test(t.input || '');
          const failed = /오류|실패/.test(t.output_summary || '');
          return (
            <li key={i} className={failed ? 'fail' : 'done'}>
              <span className="dot" aria-hidden>
                {failed ? (
                  <svg viewBox="0 0 16 16" width="12" height="12"><path d="M8 3v6M8 12v1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
                ) : (
                  <svg viewBox="0 0 16 16" width="12" height="12"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                )}
              </span>
              <div className="body">
                <div className="head">
                  <b>{STEP_KO[t.step] || t.step}</b>
                  <span className="tool">{t.tool}</span>
                  <span className="ms">{t.ms !== undefined ? `${t.ms.toLocaleString('ko-KR')}ms` : '—'}</span>
                </div>
                <div className="sum" title={t.output_summary}>{summarize(t.step, t.output_summary)}</div>
                {isSql ? (
                  <details>
                    <summary>SQL 보기</summary>
                    <pre>{t.input}</pre>
                  </details>
                ) : (
                  t.input && t.step === 'understand' && <div className="sum muted">질문: {t.input}</div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** 오른쪽 근거 패널: AI가 한 일(실행 기록). 캠퍼스 상태 지도는 본문 상단의 3D 지도가 맡는다. */
export default function EvidencePanel({ res, traceLabel }: { res: AskResponse | null; traceLabel?: string }) {
  return (
    <aside className="evidence" aria-label="근거">
      <section className="panel">
        <h2>AI가 한 일</h2>
        <TraceTimeline res={res} label={traceLabel} />
      </section>
    </aside>
  );
}
