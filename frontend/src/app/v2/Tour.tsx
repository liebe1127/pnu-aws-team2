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

/** 길잡이(네비게이터) 단계. target = 비출 요소(CSS 선택자), badge = 지도 번호표 글자, chip = 질문 버튼 글자.
 *  waitFor = 이 요소가 나타나면(사용자가 비춘 곳을 직접 누르면) 저절로 다음 단계. light = 흐림 없이 살짝만 어둡게(뒤 3D가 보이게) */
type Step = { title: string; body: string; icon: keyof typeof ICON; target?: string; badge?: string; chip?: string; waitFor?: string; light?: boolean };
const STEPS: Step[] = [
  { icon: 'map', badge: '102', waitFor: '.cmp-detail', title: 'IT관(102)을 눌러 보세요', body: '지도 색 = 예상보다 얼마나 더 썼는지(파랑 정상 → 노랑 → 빨강 이상). 밝게 비춘 102 번호를 누르면 IT관 층·방 3D로 들어가요.' },
  { icon: 'map', target: '.cmp-detail', title: '층·방별 사용량', body: '층 버튼으로 층을 고르고, 시간 막대를 끌면 방 색·높이가 그 시각 사용량으로 바뀌어요. 빨강 = 이상한 방.' },
  { icon: 'chat', chip: 'IT관 어느 방이 이상해?', target: '.v2-chat', waitFor: '.cmp-d-room', title: 'AI에게 물어보세요', body: '비춘 질문을 눌러 보세요. AI가 답하면서 지도가 그 방으로 다가가요. 직접 쓰거나 마이크로 말해도 돼요.' },
  { icon: 'chat', target: '.cmp-d-room', light: true, title: 'AI가 찾은 방', body: '평소 대비 몇 % 더 썼는지, 수업이 있었는지가 여기 나와요. 오른쪽 답 아래 "왜 그래?" 질문으로 원인과 절감 조치까지 볼 수 있어요.' },
  { icon: 'gear', target: '.v2-help', title: '안내 다시 보기', body: '이 안내는 언제든 ? 버튼으로 다시 볼 수 있어요. 캠퍼스로 돌아가려면 왼쪽 위 "캠퍼스로 돌아가기".' },
];

const visible = (el: Element | null | undefined) => !!el && (el as HTMLElement).getClientRects().length > 0;
type Box = { x: number; y: number; w: number; h: number };
const PAD = 8;
function findTarget(s: Step): Box | null {
  let el: Element | null = null;
  if (s.chip) el = [...document.querySelectorAll('.v2-sugg button')].find((e) => e.textContent?.trim() === s.chip && visible(e)) ?? null;
  if (s.badge) el = [...document.querySelectorAll('.cmp-badge')].find((e) => e.textContent?.trim() === s.badge) ?? null;
  if (!el && s.target) el = [...document.querySelectorAll(s.target)].find(visible) ?? null;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  // 작은 번호표는 넉넉히(누르기 쉬운 크기로)
  const grow = s.badge ? 22 : s.chip ? 6 : PAD;
  return { x: r.left - grow, y: r.top - grow, w: r.width + grow * 2, h: r.height + grow * 2 };
}

export function openTour() {
  window.dispatchEvent(new Event(TOUR_EVENT));
}

export default function Tour() {
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);
  const [never, setNever] = useState(true);
  const nextRef = useRef<HTMLButtonElement>(null);
  const prevFocus = useRef<Element | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  // 비출 위치를 매 프레임 따라간다(지도 번호표는 카메라에 따라 움직이고, 창 크기도 바뀐다)
  useEffect(() => {
    if (!open) return;
    let raf = 0, prev = '';
    let moved = false;
    const tick = () => {
      const w = STEPS[i].waitFor;
      if (w && !moved && visible(document.querySelector(w))) { moved = true; setTimeout(() => setI((v) => Math.min(STEPS.length - 1, v + 1)), 700); }
      const b = findTarget(STEPS[i]);
      const k = b ? `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.w)},${Math.round(b.h)}` : '';
      if (k !== prev) { prev = k; setBox(b); }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [open, i]);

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
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440, vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  // 설명 카드 위치: 비춘 곳 옆(오른쪽 → 왼쪽 → 아래 → 위), 자리가 없으면 가운데
  const CW = Math.min(360, vw - 32), CH = 250;
  let cardPos: React.CSSProperties = { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' };
  if (box) {
    const cy = Math.min(Math.max(16, box.y + box.h / 2 - CH / 2), vh - CH - 16);
    const cx = Math.min(Math.max(16, box.x + box.w / 2 - CW / 2), vw - CW - 16);
    if (box.x + box.w + 16 + CW < vw) cardPos = { left: box.x + box.w + 16, top: cy };
    else if (box.x - 16 - CW > 0) cardPos = { left: box.x - 16 - CW, top: cy };
    else if (box.y + box.h + 16 + CH < vh) cardPos = { left: cx, top: box.y + box.h + 16 };
    else if (box.y - 16 - CH > 0) cardPos = { left: cx, top: box.y - 16 - CH };
  }
  const b = box;
  return (
    <div className={`v2-tour-root${s.light ? ' light' : ''}`}>
      {b ? (
        <>
          {/* 비춘 곳만 남기고 둘레 네 조각을 흐리게(구멍 안은 실제로 누를 수 있다) */}
          <div className="v2-tour-veil" style={{ left: 0, top: 0, width: '100%', height: Math.max(0, b.y) }} onClick={close} />
          <div className="v2-tour-veil" style={{ left: 0, top: b.y + b.h, width: '100%', bottom: 0 }} onClick={close} />
          <div className="v2-tour-veil" style={{ left: 0, top: b.y, width: Math.max(0, b.x), height: b.h }} onClick={close} />
          <div className="v2-tour-veil" style={{ left: b.x + b.w, top: b.y, right: 0, height: b.h }} onClick={close} />
          <div className="v2-tour-ring" style={{ left: b.x, top: b.y, width: b.w, height: b.h }} aria-hidden="true" />
        </>
      ) : (
        <div className="v2-tour-veil" style={{ inset: 0 }} onClick={close} />
      )}
      <section className="v2-tour" style={cardPos} role="dialog" aria-modal="true" aria-labelledby="v2-tour-title" aria-describedby="v2-tour-body">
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
