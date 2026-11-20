'use client';
// 첫 방문 때 한 번 뜨는 길잡이(5단계). 단계마다 실제 위치를 비추고(나머지 블러), 사용자가 직접 눌러 보게 한다.
// 해 보면(결과가 화면에 나오면) 비춘 곳이 결과로 옮겨 가고 완료 표시가 뜬다 → 다음. 건너뛰기·다시 보지 않기는 localStorage, 상단 '?'로 다시 연다.
import { useEffect, useRef, useState } from 'react';

const KEY = 'v2.tour.done';
export const TOUR_EVENT = 'v2-tour-open';

/** 단계 아이콘(SVG, 24px 선) */
const ICON: Record<string, React.ReactNode> = {
  map: <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zm0 0v14m6-12v14" />,
  chat: <path d="M5 5h14v10H9l-4 4V5z" />,
  bulb: <path d="M9 18h6m-5 3h4M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8V16h5v-.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3z" />,
  time: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  bell: <path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4l2-2zm4 4h4" />,
};

const visible = (el: Element | null | undefined): el is Element => !!el && (el as HTMLElement).getClientRects().length > 0;
const q = (sel: string) => [...document.querySelectorAll(sel)].find(visible) ?? null;
const badge = (t: string) => [...document.querySelectorAll('.cmp-badge')].find((e) => e.textContent?.trim() === t && visible(e)) ?? null;
const chip = (t: string) => [...document.querySelectorAll('.v2-sugg button')].find((e) => e.textContent?.trim() === t && visible(e)) ?? null;
/** 대화창에서 이 글자를 담은 마지막 답 */
const answerWith = (t: string) => [...document.querySelectorAll('.v2-msg')].reverse().find((e) => e.textContent?.includes(t)) ?? null;
/** 그 답 안에서 이 글자를 제목으로 가진 위젯(제목의 부모). 처음 찾을 때 대화창에서 보이게 스크롤 */
let scrolledTo: Element | null = null;
const opened = new WeakSet<Element>();
const widgetWith = (t: string) => {
  const m = answerWith(t);
  if (!m) return null;
  const title = [...m.querySelectorAll('*')].reverse().find((e) => e.children.length === 0 && e.textContent?.includes(t));
  // 표는 '근거 펼치기' 안에 있다 → 한 번 펼쳐 준다(펼친 뒤 다음 프레임에 표로 스크롤)
  const open = [...m.querySelectorAll('button, summary')].find((e) => e.textContent?.includes('근거 펼치기')) as HTMLElement | undefined;
  if (open && !opened.has(m)) { opened.add(m); open.click(); return m; }
  if (!visible(title)) return m;
  const w = title?.parentElement ?? m;
  if (scrolledTo !== w) { scrolledTo = w; w.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  return w;
};

/** 시간 막대를 움직였는지(4단계). input 이벤트로 표시 */
let scrubbed = false;

type Step = {
  icon: keyof typeof ICON; title: string; body: string;
  /** 해 볼 것(없으면 설명만) */ cta?: string;
  /** 해 본 뒤 보이는 문장 */ doneText?: string;
  done?: () => boolean;
  /** 비출 곳(해 본 뒤에는 결과 쪽) */ target: (done: boolean) => Element | null;
  /** 흐림 없이 살짝만 어둡게(뒤 3D 변화가 보이게) */ light?: (done: boolean) => boolean;
};
const STEPS: Step[] = [
  {
    icon: 'map', title: '지도 색으로 이상 찾기',
    body: '색 = 예상보다 얼마나 더 썼는지(파랑 정상 → 노랑 → 빨강 이상). 숫자는 건물 번호예요.',
    cta: '102(IT관) 번호를 눌러 보세요', doneText: 'IT관 층·방 3D로 들어왔어요. 왼쪽에 건물 사용량과 이상 후보가 나와요',
    done: () => !!q('.cmp-detail'),
    target: (d) => (d ? q('.cmp-d-alerts') ?? q('.cmp-d-kpi') ?? q('.cmp-detail') : badge('102')), light: (d) => d,
  },
  {
    icon: 'chat', title: 'AI에게 말로 묻기',
    body: 'SQL 없이 물으면 AI가 데이터를 조회해 답하고, 그래프를 띄우고, 지도를 그 방으로 옮겨요.',
    cta: '"IT관 어느 방이 이상해?"를 눌러 보세요', doneText: '310호를 찾아 카메라가 다가갔어요 — 수업 0시간인데 평소보다 많이 썼어요',
    done: () => !!q('.cmp-d-room'),
    target: (d) => (d ? q('.cmp-d-room') : chip('IT관 어느 방이 이상해?') ?? q('.v2-chat')), light: (d) => d,
  },
  {
    icon: 'bulb', title: '원인과 절감 조치',
    body: '근거(수업 시간·평소 대비)와 함께 왜 그런지, 무엇을 하면 한 달에 얼마 아끼는지까지 답해요.',
    cta: '"IT관 310호 왜 그래?"를 눌러 보세요', doneText: '추천 조치 표가 나왔어요 — 옆으로 밀면 1순위 조치의 월 절감 kWh·원',
    done: () => !!answerWith('추천 조치'),
    target: (d) => (d ? widgetWith('추천 조치') : chip('IT관 310호 왜 그래?') ?? q('.v2-chat')),
  },
  {
    icon: 'time', title: '시간을 돌려 눈으로 확인',
    body: '시간 막대를 새벽으로 끌면 다른 방은 꺼지는데 310호만 켜져 있어요 — 밤새 켜 둔 증거예요.',
    cta: '막대를 왼쪽(월요일 0시 무렵)으로 끌거나 ▶ 재생을 눌러 보세요', doneText: '사용량이 시간에 따라 3D에 바로 반영돼요',
    done: () => scrubbed,
    target: () => q('.cmp-d-timebar') ?? q('.cmp-d-time') ?? q('.v2-time'), light: () => true,
  },
  {
    icon: 'bell', title: '알림, 그리고 다시 보기',
    body: '새로 이상해진 건물은 종 알림에 전기·가스별로 쌓여요. 이 안내는 ? 버튼으로 언제든 다시 볼 수 있어요.',
    target: () => q('.v2-bell') ?? q('.v2-help'),
  },
];

type Box = { x: number; y: number; w: number; h: number };
function boxOf(el: Element | null, small: boolean): Box | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const g = small ? 20 : 8; // 작은 번호표는 넉넉히(누르기 쉬운 크기로)
  let x0 = r.left - g, y0 = r.top - g, x1 = r.right + g, y1 = r.bottom + g;
  // 대화창 안(넓은 표 등)은 대화창 밖으로 넘치지 않게, 화면 밖은 잘라 낸다
  const c = el.closest('.v2-chat')?.getBoundingClientRect();
  if (c) { x0 = Math.max(x0, c.left); y0 = Math.max(y0, c.top); x1 = Math.min(x1, c.right); y1 = Math.min(y1, c.bottom); }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(window.innerWidth, x1); y1 = Math.min(window.innerHeight, y1);
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  // 정수 픽셀(블러 조각 사이 틈 방지)
  return { x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1 - Math.floor(x0)), h: Math.ceil(y1 - Math.floor(y0)) };
}

export function openTour() {
  window.dispatchEvent(new Event(TOUR_EVENT));
}

export default function Tour() {
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);
  const [never, setNever] = useState(true);
  const [done, setDone] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const prevFocus = useRef<Element | null>(null);

  // 비출 위치·해 봤는지를 매 프레임 따라간다(번호표는 카메라에 따라 움직이고, 답은 비동기로 온다)
  useEffect(() => {
    if (!open) return;
    scrubbed = false;
    setDone(false);
    const onInput = (e: Event) => { if ((e.target as Element | null)?.closest?.('.cmp-d-timebar, .cmp-d-time, .v2-time')) scrubbed = true; };
    document.addEventListener('input', onInput, true);
    document.addEventListener('click', onInput, true); // ▶ 재생·주 이동도 해 본 것으로
    let raf = 0, prev = '-', wasDone = false, shown: Element | null = null;
    const s = STEPS[i];
    const tick = () => {
      const d = wasDone || !!s.done?.();
      if (d && !wasDone) { wasDone = true; setDone(true); }
      const el = s.target(d);
      // 결과가 패널 아래쪽에 있으면 보이게 한 번 스크롤
      if (d && el && el !== shown) { shown = el; el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
      const b = boxOf(el, i === 0 && !d);
      const k = b ? `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.w)},${Math.round(b.h)}` : '';
      if (k !== prev) { prev = k; setBox(b); }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); document.removeEventListener('input', onInput, true); document.removeEventListener('click', onInput, true); };
  }, [open, i]);

  useEffect(() => {
    let seen = false;
    try { seen = localStorage.getItem(KEY) === '1'; } catch { /* 저장 불가 = 매번 안내하지 않게 열지 않음 */ seen = true; }
    // 첫 방문: 인트로 화면이 걷힌 뒤(지도 번호표가 생긴 뒤) 띄운다
    const t = seen ? undefined : setTimeout(() => { setI(0); setOpen(true); }, 1500);
    const on = () => { setI(0); setNever(false); setOpen(true); };
    window.addEventListener(TOUR_EVENT, on);
    return () => { if (t) clearTimeout(t); window.removeEventListener(TOUR_EVENT, on); };
  }, []);

  useEffect(() => {
    if (!open) return;
    prevFocus.current = document.activeElement;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if ((e.target as Element | null)?.closest?.('input, textarea, select')) return; // 시간 막대·입력창의 화살표는 그대로
      if (e.key === 'ArrowRight') setI((v) => Math.min(STEPS.length - 1, v + 1));
      if (e.key === 'ArrowLeft') setI((v) => Math.max(0, v - 1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // 해 보면 '다음'에 포커스(Enter로 진행). 단 시간 막대·입력창을 쓰는 중이면 빼앗지 않는다
  useEffect(() => { if (open && done && !document.activeElement?.closest('input, textarea, select')) nextRef.current?.focus(); }, [open, done]);

  const close = () => {
    if (never) { try { localStorage.setItem(KEY, '1'); } catch { /* 저장 불가 */ } }
    setOpen(false);
    (prevFocus.current as HTMLElement | null)?.focus?.();
  };
  if (!open) return null;
  const s = STEPS[i];
  const last = i === STEPS.length - 1;
  const light = !!s.light?.(done);
  const ready = done || !s.cta; // 해 봤거나 설명만 있는 단계 → '다음'을 강조
  const vw = window.innerWidth, vh = window.innerHeight;
  // 설명 카드: 비춘 곳 옆(오른쪽 → 왼쪽 → 아래 → 위), 자리가 없으면 아래 가운데
  const CW = Math.min(360, vw - 32), CH = 280;
  let cardPos: React.CSSProperties = { left: (vw - CW) / 2, top: vh - CH - 24 };
  const b = box;
  if (b) {
    const cy = Math.min(Math.max(16, b.y + b.h / 2 - CH / 2), vh - CH - 16);
    const cx = Math.min(Math.max(16, b.x + b.w / 2 - CW / 2), vw - CW - 16);
    if (b.x + b.w + 16 + CW < vw) cardPos = { left: b.x + b.w + 16, top: cy };
    else if (b.x - 16 - CW > 0) cardPos = { left: b.x - 16 - CW, top: cy };
    else if (b.y + b.h + 16 + CH < vh) cardPos = { left: cx, top: b.y + b.h + 16 };
    else if (b.y - 16 - CH > 0) cardPos = { left: cx, top: b.y - 16 - CH };
  }
  return (
    <div className={`v2-tour-root${light ? ' light' : ''}`}>
      {b ? (
        <>
          {/* 비춘 곳만 남기고 둘레 네 조각을 흐리게(구멍 안은 실제로 누를 수 있다) */}
          <div className="v2-tour-veil" style={{ left: 0, top: 0, width: '100%', height: Math.max(0, b.y) }} />
          <div className="v2-tour-veil" style={{ left: 0, top: b.y + b.h, width: '100%', bottom: 0 }} />
          <div className="v2-tour-veil" style={{ left: 0, top: b.y, width: Math.max(0, b.x), height: b.h }} />
          <div className="v2-tour-veil" style={{ left: b.x + b.w, top: b.y, right: 0, height: b.h }} />
          <div className={`v2-tour-ring${done ? ' done' : ''}`} style={{ left: b.x, top: b.y, width: b.w, height: b.h }} aria-hidden="true" />
        </>
      ) : (
        <div className="v2-tour-veil" style={{ inset: 0 }} />
      )}
      <section className="v2-tour" style={{ ...cardPos, width: CW }} role="dialog" aria-modal="false" aria-labelledby="v2-tour-title" aria-describedby="v2-tour-body">
        <div className="v2-tour-head">
          <svg className="v2-tour-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON[s.icon]}</svg>
          <small className="v2-tour-step">{i + 1} / {STEPS.length}</small>
          <div className="v2-tour-bar" aria-hidden="true"><i style={{ width: `${((i + (ready ? 1 : 0.5)) / STEPS.length) * 100}%` }} /></div>
        </div>
        <h2 id="v2-tour-title">{s.title}</h2>
        <p id="v2-tour-body">{s.body}</p>
        {s.cta && (
          <p className={`v2-tour-cta${done ? ' done' : ''}`} role="status">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{done ? <path d="m5 12 5 5 9-10" /> : <path d="M5 12h13m-5-5 5 5-5 5" />}</svg>
            <span>{done ? s.doneText : s.cta}</span>
          </p>
        )}
        <footer>
          <button className="link" onClick={close}>건너뛰기</button>
          <label className="v2-tour-never"><input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} /> 다시 보지 않기</label>
          <span />
          {i > 0 && <button className="ghost" onClick={() => setI(i - 1)}>이전</button>}
          <button ref={nextRef} className={ready ? 'primary' : 'ghost'} onClick={() => (last ? close() : setI(i + 1))}>
            {last ? '시작하기' : ready ? '다음' : '넘어가기'}
          </button>
        </footer>
      </section>
    </div>
  );
}
