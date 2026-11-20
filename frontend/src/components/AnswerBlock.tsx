'use client';

import Widget from './Widget';
import type { AskResponse } from '@/lib/types';

// 백엔드 backend/agent.py 의 INTENTS + briefing·sql·chat
const INTENT_LABEL: Record<string, string> = {
  briefing: '자동 브리핑',
  ranking: '순위',
  trend: '추이',
  compare_period: '기간 비교',
  anomalies: '이상 징후',
  explain: '원인 분석',
  similar: '유사 건물',
  clusters: '패턴 분류',
  saving: '절감',
  campus: '캠퍼스 지도',
  overview: '데이터 현황',
  sql: '자유 조회',
  chat: '안내',
};

export interface Entry {
  id: string;
  question: string;
  res: AskResponse;
  kind?: 'briefing' | 'ask';
}

export default function AnswerBlock({
  entry,
  onAsk,
  onPin,
}: {
  entry: Entry;
  onAsk: (q: string) => void;
  onPin: (q: string) => void;
}) {
  const { res } = entry;
  const widgets = [...(res.widgets || [])].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const totalMs = (res.trace || []).reduce((s, t) => s + (t.ms || 0), 0);
  return (
    <section className={`answer-block ${entry.kind === 'briefing' ? 'briefing' : ''}`}>
      <div className="question-line">
        <span className="q">{entry.question}</span>
        {res.intent && <span className="tag">{INTENT_LABEL[res.intent] || res.intent}</span>}
      </div>
      <div className="answer-text">{res.answer}</div>
      {widgets.length > 0 && (
        <div className="grid">
          {widgets.map((w) => (
            <Widget key={w.id} w={w} onAsk={onAsk} />
          ))}
        </div>
      )}
      {res.pin_suggestion && (
        <div className="pin">
          <span>같은 종류 질문을 자주 하시네요. 이 질문을 대시보드에 고정할까요?</span>
          <button className="btn small" onClick={() => onPin(res.pin_suggestion!.question)}>고정</button>
        </div>
      )}
      {res.suggestions && res.suggestions.length > 0 && (
        <div className="chips">
          {res.suggestions.map((s) => (
            <button key={s} className="chip" onClick={() => onAsk(s)}>{s}</button>
          ))}
        </div>
      )}
      {res.trace && res.trace.length > 0 && (
        <details className="trace">
          <summary>
            AI가 한 일 · 단계 {res.trace.length}개{totalMs ? ` · ${(totalMs / 1000).toFixed(1)}초` : ''}
          </summary>
          <ol>
            {res.trace.map((t, i) => (
              <li key={i}>
                <span className="step">{t.step}</span>
                <span className="tool">{t.tool}</span>
                {t.ms !== undefined && <span className="ms">{t.ms}ms</span>}
                {t.input && (/\bSELECT\b/i.test(t.input) ? <pre>{t.input}</pre> : <div className="out">입력: {t.input}</div>)}
                <div className="out">→ {t.output_summary}</div>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
