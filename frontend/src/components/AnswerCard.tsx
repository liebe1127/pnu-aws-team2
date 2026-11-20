'use client';

import type { AskResponse, WidgetSpec } from '@/lib/types';
import Widget, { BarWidget, deltaTone, fmt, LineWidget } from './Widget';
import { IconBookmark } from './Icons';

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

function Followups({ res, onAsk, onPin }: { res: AskResponse; onAsk: (q: string) => void; onPin: (q: string) => void }) {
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
          <button key={s} className="chip" title={s} onClick={() => onAsk(s)}>{s}</button>
        ))}
      </div>
    </footer>
  );
}

/** 원인 조사(explain) 결과: 큰 증감 → 실제/예상 → 근거 차트 → 확인된 사실 | AI 해석 */
function Investigation({ entry, onAsk, onPin, selected, onSelect }: CardProps) {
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
  const meterBar = rest.find((w) => w.type === 'bar' && w.x === 'meter');
  const { body, basis } = splitBasis(res.answer || '');
  const facts: string[] = [];
  if (m) facts.push(`분석 기간 ${m[2]} ~ ${m[3]}`);
  if (main?.highlight && main.highlight.label === '이상 구간') facts.push(`이상 구간 ${main.highlight.from} ~ ${main.highlight.to}`);
  if (meterBar)
    facts.push(
      '미터별 예상 대비 ' +
        meterBar.data.map((d) => `${d.meter} ${Number(d.excess_pct) > 0 ? '+' : ''}${Number(d.excess_pct).toFixed(1)}%`).join(' · '),
    );
  if (expected) facts.push('예상 = 기온(난방도·냉방도)·주말·휴일·방학으로 보정한 사용량');
  return (
    <article className={`card investigate ${selected ? 'is-selected' : ''}`} onClick={onSelect}>
      <header className="card-head">
        <div>
          <p className="eyebrow">원인 조사 · {entry.question}</p>
          <h2>{title} · 실제와 예상</h2>
        </div>
        {period && <span className="muted">{period}</span>}
      </header>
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
      {rest.filter((w) => w !== meterBar).length > 0 && (
        <div className="grid two">
          {rest.filter((w) => w !== meterBar).map((w) => <Widget key={w.id} w={w} onAsk={onAsk} />)}
          {meterBar && (
            <div className="w sm bar">
              <h3>{meterBar.title}</h3>
              <BarWidget w={meterBar} />
            </div>
          )}
        </div>
      )}
      <Followups res={res} onAsk={onAsk} onPin={onPin} />
    </article>
  );
}

interface CardProps {
  entry: Entry;
  onAsk: (q: string) => void;
  onPin: (q: string) => void;
  selected?: boolean;
  onSelect?: () => void;
}

export default function AnswerCard(props: CardProps) {
  const { entry, onAsk, onPin, selected, onSelect } = props;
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
      <Followups res={res} onAsk={onAsk} onPin={onPin} />
    </article>
  );
}
