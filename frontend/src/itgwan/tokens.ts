// IT관 3D 화면 디자인 토큰 (레퍼런스 → 고정값)
// 레퍼런스(2026-11-20 headless 캡처):
//  - WareTwin(ware-twin.vercel.app): 어두운 무대 위 3D + 왼쪽 KPI 레일, 3D 위에 떠 있는 태그 → 가져옴: 떠 있는 라벨, 재생 컨트롤
//  - Cutaway(imsemoo.github.io/cutaway): 'All levels' 층×방 미니맵의 빨간 점, 하단 타임라인의 이벤트 눈금, Needs attention 목록
//    → 가져옴: 층 미니맵 + 이상 점, 타임라인 이상 눈금, 이상 목록
//  - Pascal Editor(editor.pascal.app): 랜딩만 캡처됨(편집기 화면 미확인) → 층(level) 단위 구조만 참고
// 시그니처 요소: 층 분해(exploded) + 이상 방 맥동 발광(Bloom). 나머지는 절제.

export const C = {
  stage: '#0A0F14', // 무대 배경(거의 검정에 가까운 청회색)
  panel: 'rgba(14, 20, 27, 0.86)',
  line: '#223040',
  text: '#E8EEF3',
  sub: '#8C9BAA',
  glass: '#9FC3D6', // 유리 외피·외곽선
  slab: '#16202A', // 층 바닥판·복도
  core: '#33414F', // EV·계단·화장실(낮고 밝게 — 덩어리로 보이지 않게)
  accent: '#5FD3E8', // 선택·포커스(한 색만)
  alert: '#FF4F45', // 이상
  garden: '#1F4A33', // 외부정원(5층) — 블록 대신 낮은 초록 바닥
} as const;

// 히트맵 순차 5단계(낮음→높음). 어두운 무대에서 밝기로 읽히게 청록→호박색.
export const HEAT = ['#1D4655', '#21707A', '#36A895', '#E8B84A', '#F47B30'] as const;

export const FONT = {
  family: '"Noto Sans KR", system-ui, sans-serif',
  num: 'tabular-nums',
  size: { cap: 11, body: 13, h3: 15, h2: 18, kpi: 30 },
} as const;

export const SPACE = { xs: 4, s: 8, m: 12, l: 16, xl: 24 } as const;
export const RADIUS = 6;

// 3D 비율: 평면 x 0~100 → 0~10, y 0~40 → 0~4. 건물 길이 70 m 가정(1 평면 단위 = 0.7 m, floorplan.json에 실측 축척 없음)
export const WORLD = { scale: 0.1, floorH: 0.62, slab: 0.04, explode: 2.3 } as const;

export function heatColor(t: number): string {
  const x = Math.max(0, Math.min(1, t)) * (HEAT.length - 1);
  const i = Math.min(HEAT.length - 2, Math.floor(x));
  const f = x - i;
  const a = hex(HEAT[i]);
  const b = hex(HEAT[i + 1]);
  const m = a.map((v, k) => Math.round(v + (b[k] - v) * f));
  return `rgb(${m[0]},${m[1]},${m[2]})`;
}
function hex(h: string): number[] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
