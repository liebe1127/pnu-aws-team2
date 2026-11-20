import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '캠퍼스 에너지 AI 대시보드',
  description: 'BDG2 기반 캠퍼스 에너지 AI Agent 대시보드 (2팀)',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
