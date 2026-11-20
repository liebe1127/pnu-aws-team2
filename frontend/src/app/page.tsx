'use client';
import dynamic from 'next/dynamic';
import '@/itgwan/itgwan.css';

// 3D(three.js)는 브라우저에서만 → 정적 export에서 SSR 끔
const ItgwanApp = dynamic(() => import('@/itgwan/ItgwanApp'), {
  ssr: false,
  loading: () => <div className="itg-root"><div className="itg-loading" role="status"><b>캠퍼스 화면을 준비하고 있습니다</b><p>지도와 조작 화면을 불러오는 중…</p></div></div>,
});

export default function Page() {
  return <ItgwanApp />;
}
