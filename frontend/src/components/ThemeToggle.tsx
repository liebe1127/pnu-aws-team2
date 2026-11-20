'use client';
// 다크/라이트 전환. 기본 = 시스템 설정, 고르면 저장. 두 화면 공통(상단 내비에 둔다).
import { useEffect, useState } from 'react';

export type Theme = 'dark' | 'light';

export function currentTheme(): Theme {
  if (typeof document === 'undefined') return 'dark';
  return (document.documentElement.dataset.theme as Theme) || 'dark';
}

/** <head>에서 그리기 전에 실행: 저장값 → 시스템 설정 순 (깜빡임 방지) */
export const THEME_BOOT = `(function(){try{var t=localStorage.getItem('theme');if(t!=='dark'&&t!=='light'){t=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='dark'}})();`;

/** 테마가 바뀌면 다시 그리기(3D 장면 색 등) */
export function useTheme(): Theme {
  const [t, setT] = useState<Theme>('dark');
  useEffect(() => {
    setT(currentTheme());
    const on = () => setT(currentTheme());
    window.addEventListener('themechange', on);
    return () => window.removeEventListener('themechange', on);
  }, []);
  return t;
}

export default function ThemeToggle({ className = '' }: { className?: string }) {
  const t = useTheme();
  const next: Theme = t === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      className={`theme-toggle ${className}`}
      aria-label={`${next === 'light' ? '라이트' : '다크'} 모드로 전환`}
      title={`${next === 'light' ? '라이트' : '다크'} 모드로 전환`}
      onClick={() => {
        document.documentElement.dataset.theme = next;
        try { localStorage.setItem('theme', next); } catch { /* 저장 불가 환경 */ }
        window.dispatchEvent(new Event('themechange'));
      }}
    >
      {t === 'dark' ? '☀ 라이트' : '☾ 다크'}
    </button>
  );
}
