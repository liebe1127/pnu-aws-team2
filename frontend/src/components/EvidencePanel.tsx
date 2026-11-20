'use client';

import type { AskResponse } from '@/lib/types';
import { humanize } from '@/lib/humanize';

const STEP_KO: Record<string, string> = {
  understand: '질문 이해',
  tool: '데이터 조회',
  sql: 'SQL 조회',
  layout: '위젯 배치',
  compose: '답변 작성',
};

const INTENT_KO: Record<string, string> = {
  briefing: '자동 브리핑', ranking: '순위', trend: '추이', compare_period: '기간 비교', anomalies: '이상 징후', explain: '원인 분석',
  similar: '유사 건물', clusters: '패턴 분류', saving: '절감', campus: '캠퍼스 상태', overview: '데이터 현황',
  room: 'IT관 호실', twin_overview: 'IT관 이상', room_ranking: 'IT관 호실 순위', sql: '자유 조회', chat: '안내',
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
        {res.precomputed ? '미리 계산된 답 · ' : ''}
        {trace.length}단계 · {total ? `${res.precomputed ? '배포 때 ' : ''}${(total / 1000).toFixed(1)}초` : '—'}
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
                <div className="sum" title={t.output_summary}>{humanize(summarize(t.step, t.output_summary))}</div>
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

const PERIOD_KO: Record<string, string> = {
  yesterday: '어제', today: '오늘', this_week: '이번 주', last_week: '지난주', this_month: '이번 달', last_month: '지난달',
  last_7d: '최근 7일', last_30d: '최근 30일', this_year: '올해',
};

/** 응답(trace·answer·widgets)에 실제로 있는 것만으로 '판단 근거' 4줄을 만든다. 없는 줄은 빼고, 지어내지 않는다. */
function judgment(res: AskResponse) {
  const u = res.trace.find((t) => t.step === 'understand')?.output_summary || '';
  const intent = u.match(/intent=(\w+)/)?.[1];
  const targets = Array.from(new Set(Array.from(u.matchAll(/building=([\w-]+)/g)).map((m) => m[1])));
  const start = u.match(/"start":\s*"(\d{4}-\d{2}-\d{2})"/)?.[1];
  const end = u.match(/"end":\s*"(\d{4}-\d{2}-\d{2})"/)?.[1];
  const pname = u.match(/"period_name":\s*"(\w+)"/)?.[1];
  const room = u.match(/"room_id":\s*"(\w+)"/)?.[1];
  const period = start && end ? `${start} ~ ${end}` : pname ? PERIOD_KO[pname] || pname : '';
  const parse = [intent && `의도 ${INTENT_KO[intent] || intent}`, targets.length ? `대상 ${targets.join(', ')}동` : room ? `대상 IT관 ${room}호` : '',
    period && `기간 ${period}`].filter(Boolean).join(' · ');

  const kpi = res.widgets.find((w) => w.type === 'kpi');
  const exp = kpi?.data.find((d) => String(d.label).startsWith('예상'));
  const basisTail = (res.answer || '').match(/\(기준:\s*([^)]*)\)\s*$/)?.[1];
  const basis = [exp && `${String(exp.label)} ${Number(exp.value).toLocaleString('ko-KR')} ${String(exp.unit ?? '')}`.trim(),
    basisTail].filter(Boolean) as string[];

  const lines = (res.answer || '').replace(/\s*\(기준:[^)]*\)\s*$/, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const head = lines.find((l) => !/^[-·•]\s/.test(l)) || '';
  const points = lines.filter((l) => /^[-·•]\s/.test(l)).map((l) => l.replace(/^[-·•]\s*/, ''));
  const observed = [head, ...points.map((pt) => pt.split(/\s—\s/)[0])].filter(Boolean).slice(0, 3);
  const checks = points.map((pt) => pt.split(/\s—\s/)[1]).filter(Boolean) as string[];
  const h = (xs: string[]) => xs.map(humanize);
  return { parse, basis: h(Array.from(new Set(basis))), observed: h(observed), checks: h(checks) };
}

export function Judgment({ res }: { res: AskResponse }) {
  const j = judgment(res);
  const rows: [string, string[]][] = [
    ['질문 해석', j.parse ? [j.parse] : []],
    ['비교 기준', j.basis],
    ['관측된 차이', j.observed],
    ['확인할 것', j.checks.length ? j.checks : ['설비·운영 기록 확인 (설비 데이터가 없어 원인은 후보)']],
  ];
  return (
    <ol className="judgment">
      {rows.filter(([, v]) => v.length).map(([k, v]) => (
        <li key={k}>
          <b>{k}</b>
          {v.map((x) => <p key={x}>{x}</p>)}
        </li>
      ))}
    </ol>
  );
}

/** 오른쪽 근거 패널: 판단 근거(요약) + 상세 실행 기록(접기). 캠퍼스 상태 지도는 본문 상단의 3D 지도가 맡는다. */
export default function EvidencePanel({ res, traceLabel }: { res: AskResponse | null; traceLabel?: string }) {
  return (
    <aside className="evidence" aria-label="근거">
      <section className="panel">
        <h2>AI가 한 일</h2>
        {res && res.trace?.length ? (
          <>
            {traceLabel && <p className="muted small">{traceLabel}</p>}
            <Judgment res={res} />
            <details className="trace-details">
              <summary>상세 실행 기록 ({res.trace.length}단계 · SQL·시간)</summary>
              <TraceTimeline res={res} />
            </details>
          </>
        ) : (
          <p className="muted small">아직 실행 기록이 없습니다.</p>
        )}
      </section>
    </aside>
  );
}
