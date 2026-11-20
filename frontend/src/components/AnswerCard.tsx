'use client';

import { useState } from 'react';
import { T, getProfile, intentLabels } from '@/lib/terms';
import type { AskResponse, WidgetSpec } from '@/lib/types';
import Widget, { BarWidget, deltaTone, fmt, LineWidget } from './Widget';
import { Judgment, TraceTimeline } from './EvidencePanel';
import { MOCK } from '@/lib/api';
import { humanize, notSavable } from '@/lib/humanize';

export interface Entry {
  id: string;
  question: string;
  res: AskResponse;
}

// 의도 이름표는 현장 용어로(부산대는 기존 문구 그대로) — lib/terms.ts intentLabels()

/** 답변의 "(기준: …)" 꼬리를 떼어 출처 줄로 */
export function splitBasis(answer: string): { body: string; basis: string | null } {
  const m = answer.match(/\s*\(기준:\s*([^)]*)\)\s*$/);
  const h = (x: string) => humanize(x); // 내부 용어(z>3·last_week·electricity) → 한국어
  return m ? { body: h(answer.slice(0, m.index)), basis: h(m[1]) } : { body: h(answer), basis: null };
}

/** 답변 본문을 '결론 한 줄 + 근거 목록'으로 */
export function answerLines(body: string): { head: string; points: string[] } {
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
  const points = lines.filter((l) => /^[-·•]\s/.test(l)).map((l) => l.replace(/^[-·•]\s*/, ''));
  const head = lines.filter((l) => !/^[-·•]\s/.test(l)).join(' ');
  return { head, points };
}

/** 근거 줄 "관측 — 확인할 것"을 나눈다 (백엔드 원인 후보 형식) */
function splitPoints(body: string) {
  const { head, points } = answerLines(body);
  return { head, observed: points.map((p) => p.split(/\s—\s/)[0]), checks: points.map((p) => p.split(/\s—\s/)[1]).filter(Boolean) as string[] };
}

/** "YYYY-MM-DD ~ YYYY-MM-DD" → 한 달 전체면 "5월", 아니면 "05.11–05.22" */
export function periodWord(a?: string, b?: string): string {
  if (!a || !b) return '';
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  const last = new Date(y2, m2, 0).getDate();
  if (y1 === y2 && m1 === m2 && d1 === 1 && d2 === last) return `${m1}월`;
  return `${a.slice(5).replace('-', '.')}–${b.slice(5).replace('-', '.')}`;
}

/** 현장 확인 메모(텍스트): 응답에 있는 값만 쓴다 */
function siteMemo(o: { title: string; period: string; actual?: Record<string, unknown>; expected?: Record<string, unknown>; delta: number | null; body: string; basisLabel: string }) {
  const n = (v: unknown) => (typeof v === 'number' ? Math.round(v).toLocaleString('ko-KR') : String(v ?? '—'));
  const { head, observed, checks } = splitPoints(o.body);
  const ex = typeof o.actual?.value === 'number' && typeof o.expected?.value === 'number' ? (o.actual.value as number) - (o.expected.value as number) : null;
  return [
    `[현장 확인 메모] ${o.title}`,
    o.period && `기간: ${o.period}`,
    o.actual && `실제: ${n(o.actual.value)} ${String(o.actual.unit ?? '')}`,
    o.expected && `예상(${o.basisLabel} 보정): ${n(o.expected.value)} ${String(o.expected.unit ?? '')}`,
    ex !== null && `기간 전체 차이(실제−예상): ${ex > 0 ? '+' : ''}${n(ex)} kWh${o.delta !== null ? ` (${o.delta > 0 ? '+' : ''}${o.delta.toFixed(1)}%)` : ''}`,
    head && `요약: ${head}`,
    ...observed.map((x) => `관측: ${x}`),
    ...(checks.length ? checks : getProfile().id === 'pnu' ? ['설비·운영 기록'] : getProfile().checks).map((x) => `확인할 것: ${x}`),
    '※ 가상 데이터 기반 사후 분석. 원인은 후보이며 현장 확인 필요',
  ].filter(Boolean).join('\n');
}

function Chips({ res, onAsk, busy }: { res: AskResponse; onAsk: (q: string) => void; busy?: boolean }) {
  const sug = (res.suggestions || []).slice(0, 3);
  if (sug.length === 0) return null;
  return (
    <div className="chips" aria-label="이어서 물어보기">
      {sug.map((s) => (
        <button key={s} className="chip" disabled={busy} title={s} onClick={(e) => { e.stopPropagation(); onAsk(s); }}>{s}</button>
      ))}
    </div>
  );
}

/** 근거 펼치기: 확인된 사실 · AI 해석 · 나머지 위젯 · AI가 한 일(판단 근거·실행 기록). 기본 접힘 */
function Evidence({ res, facts, body, basis, rest, onAsk, busy, label }: {
  res: AskResponse; facts: string[]; body: string; basis: string | null; rest: WidgetSpec[]; onAsk: (q: string) => void; busy?: boolean; label: string;
}) {
  const { points } = answerLines(body);
  const steps = res.trace?.length ?? 0;
  const secs = (res.trace || []).reduce((s, t) => s + (t.ms || 0), 0) / 1000;
  // 미리 계산된 답은 지금 AI가 실행한 것처럼 단계·시간을 보이지 않는다
  const runNote = res.precomputed ? '배포 때 미리 계산한 결과' : steps ? `AI 실행 ${steps}단계 · ${secs.toFixed(1)}초` : '';
  return (
    <details className="evidence-fold" onClick={(e) => e.stopPropagation()}>
      <summary>
        <span>근거 펼치기</span>
        <small>{[points.length ? `근거 ${points.length}줄` : '', rest.length ? `차트 ${rest.length}개` : '', runNote].filter(Boolean).join(' · ')}</small>
      </summary>
      <div className="evidence-body">
        {(facts.length > 0 || points.length > 0) && (
          <div className="facts">
            {facts.length > 0 && (
              <div>
                <h3>확인된 사실</h3>
                <ul>{facts.map((f) => <li key={f}>{f}</li>)}</ul>
              </div>
            )}
            {points.length > 0 && (
              <div>
                <h3>AI 해석 · 후보</h3>
                <ul>{points.map((p) => <li key={p}>{p}</li>)}</ul>
                {basis && <p className="muted small">기준: {basis}</p>}
              </div>
            )}
          </div>
        )}
        {rest.length > 0 && (
          <div className="grid two">
            {rest.map((w) => <Widget key={w.id} w={w} onAsk={onAsk} />)}
          </div>
        )}
        <Chips res={res} onAsk={onAsk} busy={busy} />
        {steps > 0 && (
          <section className="ai-did" aria-label="AI가 한 일">
            <h3>{res.precomputed ? '배포 때 미리 계산한 결과' : 'AI가 한 일'} <small className="muted">{label}</small></h3>
            <Judgment res={res} />
            <details className="trace-details">
              <summary>상세 실행 기록 ({steps}단계 · SQL·시간)</summary>
              <TraceTimeline res={res} />
            </details>
          </section>
        )}
      </div>
    </details>
  );
}

interface CardProps {
  entry: Entry;
  onAsk: (q: string) => void;
  onSave?: (entry: Entry, name: string) => void;
  saved?: boolean;
  basisLabel?: string;
  focus?: boolean;
  selected?: boolean;
  busy?: boolean;
  onSelect?: () => void;
}

function SaveBtn({ entry, name, onSave, saved }: { entry: Entry; name: string; onSave?: CardProps['onSave']; saved?: boolean }) {
  if (!onSave || notSavable(entry.res)) return null; // 안내·차단 답은 저장하지 않는다
  return (
    <button className="btn outline small" disabled={saved} onClick={(e) => { e.stopPropagation(); onSave(entry, name); }}>
      {saved ? '저장됨' : '이 조사 저장'}
    </button>
  );
}

/** 원인 조사(explain): 한 줄 결론 → 꺾은선(실제 vs 예상, 이상 구간) → 다음 확인 → 행동 버튼. 나머지는 접기 */
function Investigation({ entry, onAsk, onSave, saved, basisLabel = '학사일정(주말·휴일·방학)', focus, selected, onSelect, busy }: CardProps) {
  const { res } = entry;
  const ws = [...res.widgets].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const kpi = ws.find((w) => w.type === 'kpi');
  const main = ws.find((w) => w.type === 'line' && w.highlight !== undefined) || ws.find((w) => w.type === 'line');
  const rest = ws.filter((w) => w !== kpi && w !== main);
  const m = (kpi?.title || '').match(/^(.*?)\s*\((\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})\)$/);
  const title = m ? m[1] : kpi?.title || entry.question;
  const pw = m ? periodWord(m[2], m[3]) : '';
  const actual = kpi?.data.find((d) => String(d.label).startsWith('실제'));
  const expected = kpi?.data.find((d) => String(d.label).startsWith('예상'));
  const cost = kpi?.data.find((d) => String(d.label).includes('비용') && d.value !== null && d.value !== undefined);
  const delta = typeof actual?.delta_pct === 'number' ? (actual.delta_pct as number) : null;
  const { body, basis } = splitBasis(res.answer || '');
  const sp = splitPoints(body);
  const facts: string[] = [];
  if (m) facts.push(`분석 기간 ${m[2]} ~ ${m[3]} (사후 분석)`);
  if (main?.highlight && main.highlight.label === '이상 구간') facts.push(`이상 구간 ${main.highlight.from} ~ ${main.highlight.to}`);
  const soft = !!main?.highlight && main.highlight.label !== '이상 구간' && main.highlight.label !== '분석 기간'; // '예상 초과(급증 아님)'
  if (soft && main?.highlight) facts.push(`${main.highlight.label} ${main.highlight.from} ~ ${main.highlight.to} — 직전 4주와 비슷해 기준선 치우침일 수 있음`);
  if (expected) facts.push(MOCK ? '예상 = 기준 사용량 (시연: 앞뒤 달 평균)' : `예상 = ${basisLabel}을 반영한 회귀 예상 사용량`);
  if (cost) facts.push(`기간 전체 차이(실제−예상)의 가정 비용 약 ${fmt(cost.value)}${String(cost.unit ?? '')} (130원/kWh 가정)`);
  if (sp.head) facts.push(`AI 결론: ${sp.head}`);
  const hlLabel = main?.highlight && main.highlight.label === '이상 구간' ? periodWord(String(main.highlight.from), String(main.highlight.to)) : '';
  const [copied, setCopied] = useState<string | null>(null);
  const copyMemo = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const text = siteMemo({ title, period: m ? `${m[2]} ~ ${m[3]}` : '', actual, expected, delta, body, basisLabel });
    try {
      await navigator.clipboard.writeText(text);
      setCopied('복사됨');
    } catch {
      setCopied('복사 불가(브라우저 권한)');
    }
    setTimeout(() => setCopied(null), 2500);
  };
  const tone = delta !== null ? deltaTone(delta, 'kWh') : 'neutral';
  return (
    <article className={`card hud-card investigate ${focus ? 'focus' : ''} ${selected ? 'is-selected' : ''}`} onClick={onSelect}>
      <header className="headline">
        <h2>
          {title}
          {pw && <span className="hl-sep">·</span>}
          {pw && <span className="hl-period">{pw}</span>}
          {delta !== null && <span className="hl-sep">·</span>}
          {delta !== null && (
            <span className={`hl-delta ${tone}`}>예상 대비 <b className="num">{delta > 0 ? '+' : ''}{delta.toFixed(1)}%</b></span>
          )}
        </h2>
        <p className="hl-figs">
          {actual && <span>실제 <b>{fmt(actual.value)}</b> {String(actual.unit ?? '')}</span>}
          {expected && <span>예상 <b>{fmt(expected.value)}</b> {String(expected.unit ?? '')}</span>}
          {hlLabel && <span className="hl-anom">◆ 이상 구간 {hlLabel}</span>}
          {soft && main?.highlight && <span className="hl-soft">예상 초과 · 급증 아님 {periodWord(String(main.highlight.from), String(main.highlight.to))}</span>}
        </p>
      </header>
      {main && (
        <div className="chart-block">
          <LineWidget w={main} height={focus ? 300 : 220} />
        </div>
      )}
      <div className="next-row">
        <p className="next"><b>다음 확인</b> {getProfile().id === 'pnu'
          ? (sp.checks.length ? sp.checks[0] : '해당 기간 설비·운영 기록 (원인은 후보)')
          // 다른 현장: 캠퍼스 설비 문구 대신 현장 프로필의 확인 항목(예: 온실 = 난방 설정온도·파이프 온도 기록)
          : `${getProfile().checks[0] ?? '해당 기간 설비·운영 기록'} (원인은 후보)`}</p>
        <div className="actions">
          <button className="btn small" onClick={copyMemo}>{copied ?? '현장 확인 메모'}</button>
          <button className="btn outline small" disabled={busy} onClick={(e) => { e.stopPropagation(); onAsk(`${title}${pw && /월$/.test(pw) ? ` ${pw}` : ''} 비슷한 ${T().unit}이랑 비교해 줘`); }}>유사 {T().unit} 비교</button>
          <SaveBtn entry={entry} name={`${title}${pw ? ` ${pw}` : ''}`} onSave={onSave} saved={saved} />
        </div>
      </div>
      <Evidence res={res} facts={facts} body={body} basis={basis} rest={rest} onAsk={onAsk} busy={busy} label={entry.question} />
    </article>
  );
}

/** 그 밖의 답변: 결론 한 줄 → 대표 차트 하나 → 저장. 나머지 위젯·근거는 접기 */
export default function AnswerCard(props: CardProps) {
  const { entry, onAsk, onSave, saved, focus, selected, onSelect, busy } = props;
  const { res } = entry;
  if (res.intent === 'explain' && res.widgets.some((w) => w.type === 'kpi') && res.widgets.some((w) => w.type === 'line'))
    return <Investigation {...props} />;
  const widgets: WidgetSpec[] = [...(res.widgets || [])].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const lead0 = widgets.find((w) => w.type === 'line' || w.type === 'bar') || widgets.find((w) => w.type !== 'kpi' && w.type !== 'table') || widgets[0];
  const rest = widgets.filter((w) => w !== lead0);
  // 첫 화면 막대는 12줄까지(대상 건물은 항상 포함). 전체는 근거 펼치기의 표에서
  const LIMIT = 12;
  const lead = lead0 && lead0.type === 'bar' && lead0.data.length > LIMIT
    ? { ...lead0, title: `${lead0.title} · 상위 ${LIMIT}개`,
        data: [...lead0.data.slice(0, LIMIT), ...lead0.data.slice(LIMIT).filter((d) => d.is_target)] }
    : lead0;
  if (lead0 && lead !== lead0) rest.unshift({ ...lead0, type: 'table', id: `${lead0.id}-all`, title: `${lead0.title} (전체 ${lead0.data.length}개)`, size: 'lg',
    y: [lead0.x || Object.keys(lead0.data[0] || {})[0], ...(Array.isArray(lead0.y) ? lead0.y : lead0.y ? [lead0.y] : [])] });
  const { body, basis } = splitBasis(res.answer || '');
  const { head } = answerLines(body);
  return (
    <article className={`card hud-card ${focus ? 'focus' : ''} ${selected ? 'is-selected' : ''}`} onClick={onSelect}>
      <header className="headline">
        <p className="eyebrow">{(res.intent && intentLabels()[res.intent]) || '답변'} · {entry.question}</p>
        <h2>{head || entry.question}</h2>
      </header>
      {lead && (
        <div className="chart-block">
          {lead.type === 'line' ? <LineWidget w={lead} height={focus ? 300 : 220} /> :
            lead.type === 'bar' ? <BarWidget w={lead} /> : <Widget w={lead} onAsk={onAsk} />}
          {(lead.type === 'line' || lead.type === 'bar') && <p className="src">{lead.title}</p>}
        </div>
      )}
      <div className="next-row">
        {basis ? <p className="next muted">기준: {basis}</p> : <span />}
        <div className="actions"><SaveBtn entry={entry} name={entry.question.slice(0, 24)} onSave={onSave} saved={saved} /></div>
      </div>
      <Evidence res={res} facts={[]} body={body} basis={null} rest={rest} onAsk={onAsk} busy={busy} label={entry.question} />
    </article>
  );
}
