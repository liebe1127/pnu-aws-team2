'use client';
// 건전지 (건강한 전기 지키미): 하늘색 건전지 로고 + 처음 들어올 때 잠깐 보였다가 위로 슥 사라지는 시작 화면
import { useEffect, useId, useState } from 'react';

/** 하늘색 건전지 + 흰 십자. 테마와 관계없이 하늘색 */
export function BatteryLogo({ size = 26, className = '' }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg className={`battery-logo ${className}`} viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
      <defs><linearGradient id={`bat${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#38bdf8" /><stop offset="1" stopColor="#0284c7" /></linearGradient></defs>
      <rect x="12" y="2.5" width="8" height="3.5" rx="1.2" fill="#0ea5e9" />
      <rect x="6.5" y="5.5" width="19" height="24" rx="5" fill={`url(#bat${id})`} />
      <rect x="9" y="8" width="14" height="19" rx="3" fill="#ffffff" opacity="0.18" />
      <path d="M14.4 11.5h3.2v4.1h4.1v3.2h-4.1v4.1h-3.2v-4.1h-4.1v-3.2h4.1z" fill="#ffffff" />
    </svg>
  );
}

/** 시작 화면: 로고·이름이 가운데 떴다가(약 1.1초) 위로 슥 올라가며 사라진다. 누르면 바로 사라짐, 모션 줄이기 설정이면 짧게 */
export function IntroSplash() {
  const [phase, setPhase] = useState<'show' | 'leave' | 'gone'>('show');
  useEffect(() => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t1 = setTimeout(() => setPhase('leave'), reduce ? 400 : 1100);
    const t2 = setTimeout(() => setPhase('gone'), reduce ? 600 : 1650);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, []);
  if (phase === 'gone') return null;
  return (
    <div className={`intro-splash ${phase}`} role="presentation" onClick={() => { setPhase('leave'); setTimeout(() => setPhase('gone'), 500); }}>
      <div className="intro-mark">
        <BatteryLogo size={72} />
        <b>건전지</b>
        <span>건강한 전기 지키미</span>
      </div>
    </div>
  );
}
