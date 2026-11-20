// IT관 3D 화면 디자인 토큰 (레퍼런스 → 고정값)
// 레퍼런스(2026-11-20 headless 캡처):
//  - WareTwin(ware-twin.vercel.app): 어두운 무대 위 3D + 왼쪽 KPI 레일, 3D 위에 떠 있는 태그 → 가져옴: 떠 있는 라벨, 재생 컨트롤
//  - Cutaway(imsemoo.github.io/cutaway): 'All levels' 층×방 미니맵의 빨간 점, 하단 타임라인의 이벤트 눈금, Needs attention 목록
//    → 가져옴: 층 미니맵 + 이상 점, 타임라인 이상 눈금, 이상 목록
//  - Pascal Editor(editor.pascal.app): 랜딩만 캡처됨(편집기 화면 미확인) → 층(level) 단위 구조만 참고
// 시그니처 요소: 층 분해(exploded) + 이상 방 맥동 발광(Bloom). 나머지는 절제.

// HUD 테마(2026-11-20 방향 변경): 열화상·LiDAR 계측 화면. 검정 바탕 + 시안 선 + 주황 조준선, 이상 = 마젠타→흰 발광
export const C = {
  stage: '#000000',
  panel: 'rgba(0, 0, 0, 0.85)',
  line: 'rgba(0, 245, 255, 0.25)',
  text: '#00f5ff',
  sub: '#4f8e95',
  glass: '#00f3ff', // 외곽선(EdgesGeometry)
  shell: '#0b1a30', // 투명 외피·슬래브
  slab: '#0b1a30',
  core: '#0d2a40',
  grid: '#0a192f',
  accent: '#00f5ff', // 선택
  mark: '#ff7300', // 조준선·IT관 강조(주황)
  alert: '#ff007f', // 이상(마젠타 → 흰 발광)
  garden: '#06281f',
} as const;

// 열화상 순차(낮음→높음): 파랑 → 시안 → 주황. 이상은 별도(마젠타→흰).
export const HEAT = ['#0000ff', '#0060ff', '#00ffcc', '#ffaa00'] as const;

export const FONT = {
  family: 'ui-monospace, "JetBrains Mono", "D2Coding", "Noto Sans KR", monospace',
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

// 캠퍼스 지도 단계(첫 화면): 네이버 지도처럼 차분한 지도 톤 + 강조만 색. 구역 색 = 부산대 공식 캠퍼스맵 배지 색
export const MAP = {
  ground: '#000000',
  building: '#0b1a30',
  buildingData: '#123456', // 사용량 데이터가 있는 건물(64개)
  edge: '#00f3ff', // 건물 윤곽선
  road: '#0a3a44', // 도로(어두운 시안 선)
  roadEdge: '#062026',
  ink: '#00f5ff',
  me: '#ff7300', // IT관 강조
  zone: { 1: '#d6181f', 2: '#eb572a', 3: '#ffc900', 4: '#07834d', 5: '#4dbcbd', 6: '#0091db', 7: '#8048a0' } as Record<number, string>,
} as const;

/** HUD 외피 재질(건물·슬래브 공통): 거의 투명한 짙은 남색 + 가산 혼합 */
export const hudShell = (THREE: typeof import('three'), opacity = 0.15) =>
  new THREE.MeshPhysicalMaterial({ color: 0x0b1a30, transparent: true, opacity, roughness: 0.1, metalness: 0.9, depthWrite: false, blending: THREE.AdditiveBlending });
