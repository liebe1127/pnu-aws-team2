import type { Metadata } from 'next';
import '@fontsource/noto-sans-kr/400.css';
import '@fontsource/noto-sans-kr/500.css';
import '@fontsource/noto-sans-kr/600.css';
import '@fontsource/noto-sans-kr/700.css';
import './theme.css';
import './globals.css';
import { THEME_BOOT } from '@/components/ThemeToggle';

export const metadata: Metadata = {
  title: '건전지 · 건강한 전기 지키미',
  description: '부산대 장전캠퍼스 건물별 에너지 AI Agent 대시보드 (2팀)',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko" suppressHydrationWarning>
      <head>
        {/* 그리기 전에 테마를 정해 깜빡임을 막는다 */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
