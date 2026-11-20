'use client';

import type { AskResponse, WidgetSpec } from '@/lib/types';
import { CampusMap } from './Widget';

const STEP_KO: Record<string, string> = {
  understand: '질문 이해',
  tool: '데이터 조회',
  sql: 'SQL 조회',
  layout: '위젯 배치',
  compose: '답변 작성',
};

const INTENT_KO: Record<string, string> = {
  ranking: '순위', trend: '추이', compare_period: '기간 비교', anomalies: '이상 목록', explain: '원인 조사', similar: '유사 건물',
  clusters: '패턴 분류', saving: '절감 추정', campus: '캠퍼스 상태', overview: '데이터 통합', sql: '자유 SQL', chat: '안내',
  district: '상권', footfall: '유동인구', district_energy: '상권 전력',
};

/** 질문 이해 결과(JSON 문자열)는 '의도 · 도구 · 대상'으로 줄여 보여 준다. 원문은 title에. */
function summarize(step: string, s: string): string {
  if (step !== 'understand') return s.length > 90 ? `${s.slice(0, 90)}…` : s;
  const intent = s.match(/intent=(\w+)/)?.[1];
  const tools = Array.from(s.matchAll(/"tool":\s*"(\w+)"/g)).map((m) => INTENT_KO[m[1]] || m[1]);
  const bld = Array.from(s.matchAll(/education_([A-Za-z]+)/g)).map((m) => m[1]);
  const site = s.match(/"site":\s*"(\w+)"/)?.[1];
  if (!intent) return s.length > 90 ? `${s.slice(0, 90)}…` : s;
  return [`의도 ${INTENT_KO[intent] || intent}`, tools.length ? `도구 ${Array.from(new Set(tools)).join('·')}` : '',
    bld.length ? `대상 ${Array.from(new Set(bld)).join(', ')}` : '', site ? `캠퍼스 ${site}` : ''].filter(Boolean).join(' · ');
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

/** 오른쪽 근거 패널 (교체하기 쉽게 하나로 묶음) */
export default function EvidencePanel({
  res,
  traceLabel,
  mapWidget,
  selected,
  onPick,
}: {
  res: AskResponse | null;
  traceLabel?: string;
  mapWidget?: WidgetSpec | null;
  selected?: string;
  onPick?: (name: string) => void;
}) {
  const counts = { alert: 0, warn: 0, normal: 0 } as Record<string, number>;
  (mapWidget?.data || []).forEach((d) => {
    counts[String(d.level || 'normal')] = (counts[String(d.level || 'normal')] || 0) + 1;
  });
  return (
    <aside className="evidence" aria-label="근거">
      <section className="panel">
        <h2>AI가 한 일</h2>
        <TraceTimeline res={res} label={traceLabel} />
      </section>
      {mapWidget && (
        <section className="panel">
          <h2>캠퍼스 전체 상태</h2>
          <div className="status-counts">
            <span className="st alert"><i aria-hidden />이상 <b>{counts.alert}</b></span>
            <span className="st warn"><i aria-hidden />주의 <b>{counts.warn}</b></span>
            <span className="st normal"><i aria-hidden />정상 <b>{counts.normal}</b></span>
          </div>
          <CampusMap w={mapWidget} compact aspect={80} selected={selected} onAsk={onPick ? (_q, row) => onPick(String(row.name)) : undefined} />
          <p className="muted small">가상 배치 · 실제 지도 아님 · 점을 누르면 그 건물을 조사</p>
        </section>
      )}
    </aside>
  );
}
