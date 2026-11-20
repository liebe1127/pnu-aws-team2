'use client';

import { useState } from 'react';
import type { AskResponse, WidgetSpec } from '@/lib/types';
import Widget, { deltaTone, fmt, LineWidget } from './Widget';
import { IconBookmark } from './Icons';
import { MOCK } from '@/lib/api';

export interface Entry {
  id: string;
  question: string;
  res: AskResponse;
}

const INTENT_LABEL: Record<string, string> = {
  // 백엔드 backend/agent.py 의 INTENTS + briefing·sql·chat (A: 86a6bd4 라벨)
  briefing: '자동 브리핑', ranking: '순위', trend: '추이', compare_period: '기간 비교', anomalies: '이상 징후', explain: '원인 분석',
  similar: '유사 건물', clusters: '패턴 분류', saving: '절감', campus: '캠퍼스 지도', overview: '데이터 현황',
  sql: '자유 조회', chat: '안내',
};

/** 답변의 "(기준: …)" 꼬리를 떼어 출처 줄로 */
export function splitBasis(answer: string): { body: string; basis: string | null } {
  const m = answer.match(/\s*\(기준:\s*([^)]*)\)\s*$/);
  return m ? { body: answer.slice(0, m.index).trim(), basis: m[1].trim() } : { body: answer.trim(), basis: null };
}

/** 답변 본문을 '결론 한 줄 + 근거 목록'으로. 백엔드는 "결론\n- 근거\n- 근거" 모양으로 보낸다 (옛 문단형도 그대로 표시) */
export function answerLines(body: string): { head: string; points: string[] } {
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
  const points = lines.filter((l) => /^[-·•]\s/.test(l)).map((l) => l.replace(/^[-·•]\s*/, ''));
  const head = lines.filter((l) => !/^[-·•]\s/.test(l)).join(' ');
  return { head, points };
}

function AnswerText({ body, showHead = true }: { body: string; showHead?: boolean }) {
  const { head, points } = answerLines(body);
  return (
    <div className="answer">
      {showHead && head && <p className="answer-head">{head}</p>}
      {points.length > 0 && (
        <ul className="answer-points">
          {points.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
    </div>
  );
}

function Followups({ res, onAsk, onPin, busy }: { busy?: boolean; res: AskResponse; onAsk: (q: string) => void; onPin: (q: string) => void }) {
  const sug = (res.suggestions || []).slice(0, 3);
  if (!res.pin_suggestion && sug.length === 0) return null;
  return (
    <footer className="followups">
      {res.pin_suggestion && (
        <div className="pin">
          <span>이 질문을 대시보드에 고정할까요?</span>
          <button className="btn outline small" onClick={() => onPin(res.pin_suggestion!.question)}>
            <IconBookmark size={15} /> 고정
          </button>
        </div>
      )}
      <div className="chips">
        {sug.map((s) => (
          <button key={s} className="chip" disabled={busy} title={s} onClick={() => onAsk(s)}>{s}</button>
        ))}
      </div>
    </footer>
  );
}

/** 답변 근거 줄 "관측 — 확인할 것"을 나눈다 (백엔드 원인 후보 형식) */
function splitPoints(body: string) {
  const { head, points } = answerLines(body);
  return { head, observed: points.map((p) => p.split(/\s—\s/)[0]), checks: points.map((p) => p.split(/\s—\s/)[1]).filter(Boolean) as string[] };
}

/** 현장 확인 메모(텍스트): 응답에 있는 값만 쓴다 */
function siteMemo(o: { title: string; period: string; actual?: Record<string, unknown>; expected?: Record<string, unknown>; delta: number | null; body: string }) {
  const n = (v: unknown) => (typeof v === 'number' ? Math.round(v).toLocaleString('ko-KR') : String(v ?? '—'));
  const { head, observed, checks } = splitPoints(o.body);
  const ex = typeof o.actual?.value === 'number' && typeof o.expected?.value === 'number' ? (o.actual.value as number) - (o.expected.value as number) : null;
  return [
    `[현장 확인 메모] ${o.title}`,
    o.period && `기간: ${o.period}`,
    o.actual && `실제: ${n(o.actual.value)} ${String(o.actual.unit ?? '')}`,
    o.expected && `예상(기온·일정 보정): ${n(o.expected.value)} ${String(o.expected.unit ?? '')}`,
    ex !== null && `초과: ${ex > 0 ? '+' : ''}${n(ex)} kWh${o.delta !== null ? ` (${o.delta > 0 ? '+' : ''}${o.delta.toFixed(1)}%)` : ''}`,
    head && `요약: ${head}`,
    ...observed.map((x) => `관측: ${x}`),
    ...(checks.length ? checks : ['설비·운영 기록']).map((x) => `확인할 것: ${x}`),
    '※ 가상 데이터 기반 분석. 원인은 후보이며 현장 확인 필요',
  ].filter(Boolean).join('\n');
}

/** 원인 조사(explain) 결과: 큰 증감 → 실제/예상 → 근거 차트 → 확인된 사실 | AI 해석 */
function Investigation({ entry, onAsk, onPin, selected, onSelect, busy }: CardProps) {
  const { res } = entry;
  const ws = [...res.widgets].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const kpi = ws.find((w) => w.type === 'kpi');
  const main = ws.find((w) => w.type === 'line' && w.highlight !== undefined) || ws.find((w) => w.type === 'line');
  const rest = ws.filter((w) => w !== kpi && w !== main);
  const m = (kpi?.title || '').match(/^(.*?)\s*\((\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})\)$/);
  const title = m ? m[1] : kpi?.title || entry.question;
  const period = m ? `${m[2].slice(5).replace('-', '.')}–${m[3].slice(5).replace('-', '.')}` : '';
  const actual = kpi?.data.find((d) => String(d.label).startsWith('실제'));
  const expected = kpi?.data.find((d) => String(d.label).startsWith('예상'));
  const cost = kpi?.data.find((d) => String(d.label).includes('비용') && d.value !== null && d.value !== undefined);
  const delta = typeof actual?.delta_pct === 'number' ? (actual.delta_pct as number) : null;
  const { body, basis } = splitBasis(res.answer || '');
  const facts: string[] = [];
  if (m) facts.push(`분석 기간 ${m[2]} ~ ${m[3]}`);
  if (main?.highlight && main.highlight.label === '이상 구간') facts.push(`이상 구간 ${main.highlight.from} ~ ${main.highlight.to}`);
  if (expected) facts.push(MOCK ? '예상 = 기준 사용량 (시연: 앞뒤 달 평균)' : '예상 = 기온·주말·휴일·방학을 반영한 회귀 예상 사용량');
  const sp = splitPoints(body);
  const [copied, setCopied] = useState<string | null>(null);
  const copyMemo = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const text = siteMemo({ title, period: m ? `${m[2]} ~ ${m[3]}` : '', actual, expected, delta, body });
    try {
      await navigator.clipboard.writeText(text);
      setCopied('메모를 복사했습니다');
    } catch {
      setCopied('복사할 수 없는 환경입니다 (브라우저 권한)');
    }
    setTimeout(() => setCopied(null), 2500);
  };
  return (
    <article className={`card investigate ${selected ? 'is-selected' : ''}`} onClick={onSelect}>
      <header className="card-head">
        <div>
          <p className="eyebrow">원인 조사 · {entry.question}</p>
          <h2>{title} · 실제와 예상</h2>
        </div>
        <div className="card-actions">
          {period && <span className="muted">{period}</span>}
          <button className="btn outline small" onClick={copyMemo}>현장 확인 메모 복사</button>
          {copied && <span className="copied" role="status">{copied}</span>}
        </div>
      </header>
      {(sp.head || sp.checks.length > 0) && (
        <div className="verdict">
          {sp.head && <p className="verdict-head">{sp.head}</p>}
          <p className="verdict-next"><b>다음 확인</b> {sp.checks.length ? sp.checks.join(' · ') : '설비·운영 기록을 확인하세요. 원인은 아직 후보입니다.'}</p>
        </div>
      )}
      <div className="figure-row">
        {delta !== null && (
          <div className={`big-delta ${deltaTone(delta, 'kWh')}`}>
            {delta > 0 ? '+' : ''}
            {delta.toFixed(1)}%
            <small>예상 대비</small>
          </div>
        )}
        {actual && (
          <div className="fig">
            <span>실제</span>
            <b>{fmt(actual.value)}</b> <small>{String(actual.unit ?? '')}</small>
          </div>
        )}
        {expected && (
          <div className="fig">
            <span>예상</span>
            <b>{fmt(expected.value)}</b> <small>{String(expected.unit ?? '')}</small>
          </div>
        )}
        {cost && (
          <div className="fig minor">
            <span>초과분 비용</span>
            <b>약 {fmt(cost.value)}{String(cost.unit ?? '')}</b>
            <small>{String(cost.sub ?? '')}</small>
          </div>
        )}
      </div>
      {main && (
        <div className="chart-block">
          <LineWidget w={main} height={280} />
          <p className="src">{main.title}</p>
        </div>
      )}
      <div className="facts">
        <div>
          <h3>확인된 사실</h3>
          <ul>{facts.map((f) => <li key={f}>{f}</li>)}</ul>
        </div>
        <div>
          <h3>AI 해석 · 원인 후보</h3>
          <AnswerText body={body} />
          <p className="muted small">설비 데이터가 없어 원인은 후보로만 제시합니다.{basis ? ` 기준: ${basis}` : ''}</p>
        </div>
      </div>
      {rest.length > 0 && (
        <div className="grid two">
          {rest.map((w) => <Widget key={w.id} w={w} onAsk={onAsk} />)}
        </div>
      )}
      <Followups res={res} onAsk={onAsk} onPin={onPin} busy={busy} />
    </article>
  );
}

interface CardProps {
  entry: Entry;
  onAsk: (q: string) => void;
  onPin: (q: string) => void;
  selected?: boolean;
  busy?: boolean;
  onSelect?: () => void;
}

export default function AnswerCard(props: CardProps) {
  const { entry, onAsk, onPin, selected, onSelect, busy } = props;
  const { res } = entry;
  if (res.intent === 'explain' && res.widgets.some((w) => w.type === 'kpi') && res.widgets.some((w) => w.type === 'line'))
    return <Investigation {...props} />;
  const widgets: WidgetSpec[] = [...(res.widgets || [])].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const { body, basis } = splitBasis(res.answer || '');
  return (
    <article className={`card ${selected ? 'is-selected' : ''}`} onClick={onSelect}>
      <header className="card-head">
        <div>
          <p className="eyebrow">{(res.intent && INTENT_LABEL[res.intent]) || '답변'}</p>
          <h2>{entry.question}</h2>
        </div>
      </header>
      <AnswerText body={body} />
      {basis && <p className="muted small">기준: {basis}</p>}
      {widgets.length > 0 && (
        <div className="grid">
          {widgets.map((w) => <Widget key={w.id} w={w} onAsk={onAsk} />)}
        </div>
      )}
      <Followups res={res} onAsk={onAsk} onPin={onPin} busy={busy} />
    </article>
  );
}
