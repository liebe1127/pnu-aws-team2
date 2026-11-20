'use client';
import dynamic from 'next/dynamic';

// 3D(three.js)는 브라우저에서만 → 정적 export에서 SSR 끔
const ItgwanApp = dynamic(() => import('@/itgwan/ItgwanApp'), { ssr: false });

export default function Page() {
  return <ItgwanApp />;
}
