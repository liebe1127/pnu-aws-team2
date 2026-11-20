'use client';
// 예전 주소(/itgwan, /itgwan/?room=310). IT관 3D는 이제 대시보드 캠퍼스 지도의 건물 카드 [3D 모델]로 연다.
// 정적 배포(S3·CloudFront)라 서버 리다이렉트가 없어 여기서 주소만 넘긴다. 화면 코드는 없음.
import { useEffect } from 'react';

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

export default function Page() {
  useEffect(() => {
    const room = new URLSearchParams(window.location.search).get('room');
    const ds = new URLSearchParams(window.location.search).get('dataset'); // 현장(dataset)은 유지
    // IT관 3D는 부산대 전용 → 다른 현장은 그 현장 첫 화면으로
    if (ds && ds !== 'pnu') { window.location.replace(`${BASE_PATH}/?dataset=${encodeURIComponent(ds)}`); return; }
    const q = new URLSearchParams({ building: '102', view: '3d', ...(room ? { room } : {}), ...(ds ? { dataset: ds } : {}) });
    window.location.replace(`${BASE_PATH}/dashboard/?${q}`);
  }, []);
  return <p style={{ padding: 24 }}>IT관 3D는 대시보드로 옮겼습니다. 이동하는 중… <a href={`${BASE_PATH}/dashboard/?building=102&view=3d`}>바로 가기</a></p>;
}
