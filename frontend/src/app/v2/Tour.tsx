'use client';
// 첫 방문 때 한 번만 뜨는 사용 안내(4단계). 건너뛰기·다시 보지 않기는 localStorage, 상단 '?'로 다시 연다.
import { useEffect, useRef, useState } from 'react';

const KEY = 'v2.tour.done';
export const TOUR_EVENT = 'v2-tour-open';

/** 단계 아이콘(SVG, 24px 선) */
const ICON: Record<string, React.ReactNode> = {
  map: <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zm0 0v14m6-12v14" />,
  time: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  chat: <path d="M5 5h14v10H9l-4 4V5z" />,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1m-8.6 8.6-2.1 2.1" /></>,
};

const STEPS: { title: string; body: string; icon: keyof typeof ICON }[] = [
  { icon: 'map', title: '지도에서 건물을 누르세요', body: '색 = 예상보다 얼마나 더 썼는지(파랑 정상 → 노랑 → 빨강 이상). 누르면 왼쪽에 그 건물의 분석이 바로 나와요. 드래그로 돌리고, 휠로 확대해요.' },
  { icon: 'time', title: '시간 막대로 기간을 바꿔요', body: '아래 막대에서 월·주·일을 고르고 끌거나 ▶ 재생하면, 지도 색과 건물 분석이 그 기간 값으로 바뀌어요.' },
  { icon: 'chat', title: 'AI에게 물어보세요', body: '오른쪽 AI 분석 창에 "5월에 왜 많이 썼어?"처럼 묻거나 추천 질문을 누르세요. 답 아래에 그래프·수치·근거가 펼쳐져요. 마이크 버튼으로 말로 물어도 돼요.' },
  { icon: 'gear', title: '전기·가스, 다크 모드', body: '건물 분석 카드 위 전기·가스 버튼으로 미터를 바꾸고(가스는 참고용), 오른쪽 위 스위치로 다크·라이트를 바꿔요. 이 안내는 ? 버튼으로 다시 볼 수 있어요.' },
];

export function openTour() {
  window.dispatchEvent(new Event(TOUR_EVENT));
}

export default function Tour() {
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);
  const [never, setNever] = useState(true);
  const nextRef = useRef<HTMLButtonElement>(null);
  const prevFocus = useRef<Element | null>(null);

  useEffect(() => {
    let done = false;
    try { done = localStorage.getItem(KEY) === '1'; } catch { /* 저장 불가 = 매번 안내하지 않게 열지 않음 */ done = true; }
    // 첫 방문: 인트로 화면이 걷힌 뒤 띄운다
    const t = done ? undefined : setTimeout(() => { setI(0); setOpen(true); }, 900);
    const on = () => { setI(0); setNever(false); setOpen(true); };
    window.addEventListener(TOUR_EVENT, on);
    return () => { if (t) clearTimeout(t); window.removeEventListener(TOUR_EVENT, on); };
  }, []);

  useEffect(() => {
    if (!open) return;
    prevFocus.current = document.activeElement;
    nextRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') setI((v) => Math.min(STEPS.length - 1, v + 1));
      if (e.key === 'ArrowLeft') setI((v) => Math.max(0, v - 1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = () => {
    if (never) { try { localStorage.setItem(KEY, '1'); } catch { /* 저장 불가 */ } }
    setOpen(false);
    (prevFocus.current as HTMLElement | null)?.focus?.();
  };
  if (!open) return null;
  const s = STEPS[i];
  const last = i === STEPS.length - 1;
  return (
    <div className="v2-tour-back" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <section className="v2-tour" role="dialog" aria-modal="true" aria-labelledby="v2-tour-title" aria-describedby="v2-tour-body">
        <svg className="v2-tour-icon" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON[s.icon]}</svg>
        <small className="v2-tour-step">{i + 1} / {STEPS.length}</small>
        <h2 id="v2-tour-title">{s.title}</h2>
        <p id="v2-tour-body">{s.body}</p>
        <div className="v2-tour-dots" aria-hidden="true">{STEPS.map((_, k) => <i key={k} className={k === i ? 'on' : ''} />)}</div>
        <label className="v2-tour-never"><input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} /> 다시 보지 않기</label>
        <footer>
          <button className="ghost" onClick={close}>건너뛰기</button>
          <span />
          {i > 0 && <button className="ghost" onClick={() => setI(i - 1)}>이전</button>}
          <button ref={nextRef} className="primary" onClick={() => (last ? close() : setI(i + 1))}>{last ? '시작하기' : '다음'}</button>
        </footer>
      </section>
    </div>
  );
}
