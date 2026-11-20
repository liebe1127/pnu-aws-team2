'use client';
// 건전지 (건강한 전기 지키미): 하늘색 건전지 로고 + 처음 들어올 때 잠깐 보였다가 위로 슥 사라지는 시작 화면
import { useEffect, useState } from 'react';

/** 하늘색 건전지 + 흰 십자. 테마와 관계없이 하늘색 */
export function BatteryLogo({ size = 26, className = '' }: { size?: number; className?: string }) {
  // 로고 A안(2026-11-21): 배터리 + 번개 심볼 한 덩어리. 색 = 라이트 #0ea5e9 / 다크 #38bdf8 (CSS .battery-logo)
  return (
    <svg className={`battery-logo ${className}`} viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd" d="M12 2H20V5H12Z M10 6H22C24.21 6 26 7.79 26 10V26C26 28.21 24.21 30 22 30H10C7.79 30 6 28.21 6 26V10C6 7.79 7.79 6 10 6Z M17 10L11 19H15L14 26L21 16H17L19 10Z" />
    </svg>
  );
}

/** 시작 화면: 로고·이름이 가운데 떴다가(전체 0.6초) 위로 슥 올라가며 사라진다. 같은 창(탭)에서는 처음 한 번만.
 *  누르면 바로 사라짐, 모션 줄이기 설정이면 짧게 */
export function IntroSplash() {
  const [phase, setPhase] = useState<'show' | 'leave' | 'gone'>('show');
  useEffect(() => {
    const seen = document.documentElement.dataset.introSeen === '1'; // 아래 스크립트가 그리기 전에 표시해 둔다
    try { sessionStorage.setItem('intro.seen', '1'); } catch { /* 저장 불가 = 매번 보임 */ }
    if (seen) { setPhase('gone'); return; }
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t1 = setTimeout(() => setPhase('leave'), reduce ? 200 : 350);
    const t2 = setTimeout(() => setPhase('gone'), reduce ? 400 : 600);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, []);
  if (phase === 'gone') return null;
  return (
    <>
    {/* 그리기 전에 실행: 이 창에서 이미 봤으면 시작 화면을 CSS로 바로 숨긴다(스크립트가 켜지기 전 깜빡임 방지) */}
    <script dangerouslySetInnerHTML={{ __html: "try{if(sessionStorage.getItem('intro.seen')==='1')document.documentElement.dataset.introSeen='1'}catch(e){}" }} />
    <div className={`intro-splash ${phase}`} role="presentation" onClick={() => { setPhase('leave'); setTimeout(() => setPhase('gone'), 250); }}>
      <div className="intro-mark">
        <BatteryLogo size={72} />
        <b>건전지</b>
        <span>건강한 전기 지키미</span>
      </div>
    </div>
    </>
  );
}
