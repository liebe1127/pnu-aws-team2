import { HEAT_STOPS as PALETTE_STOPS } from '@/lib/palette';
// IT관 3D 화면 디자인 토큰 (레퍼런스 → 고정값)
// 레퍼런스(2026-11-20 headless 캡처):
//  - WareTwin(ware-twin.vercel.app): 어두운 무대 위 3D + 왼쪽 KPI 레일, 3D 위에 떠 있는 태그 → 가져옴: 떠 있는 라벨, 재생 컨트롤
//  - Cutaway(imsemoo.github.io/cutaway): 'All levels' 층×방 미니맵의 빨간 점, 하단 타임라인의 이벤트 눈금, Needs attention 목록
//    → 가져옴: 층 미니맵 + 이상 점, 타임라인 이상 눈금, 이상 목록
//  - Pascal Editor(editor.pascal.app): 랜딩만 캡처됨(편집기 화면 미확인) → 층(level) 단위 구조만 참고
// 시그니처 요소: 층 분해(exploded) + 이상 방 맥동 발광(Bloom). 나머지는 절제.

// HUD 테마(2026-11-20 방향 변경): 검정 바탕 + 시안 = HUD 틀(제목·테두리·핵심 수치)만, 주황 = 조준선·IT관 강조.
// 데이터 색(2026-11-21 팀원 요청으로 낮은 쪽 = 진한 파랑): 사용량 = 파랑→노랑→빨강(HEAT), 이상 후보 = 별도 빨강(C.alert) + ◆ 기호 + 맥동.
// 색만으로 구분하지 않는다(적록 색각): 이상은 항상 ◆·맥동이 함께, 선택은 흰 외곽선.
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
  alert: '#ff2e63', // 이상 후보(사용량 빨강 #E03A22보다 차갑고 밝은 빨강 + ◆·맥동으로 구분)
  alertText: '#ffb3c4',
  garden: '#06281f',
} as const;

// 사용량 순차(낮음→높음): 진한 파랑 → 파랑 → 노랑 → 주황 → 빨강 (0·25·50·75·100%) — lib/palette.ts 한 곳
export const HEAT = PALETTE_STOPS;
// 거의 안 쓰는 방(상한의 10% 미만)은 어둡게(파랑 25% 밝기에서 시작) → '안 씀'과 '정상 사용'을 구분
const LOW_T = 0.1;
const LOW_DIM = 0.25;

export const FONT = {
  family: 'ui-monospace, "JetBrains Mono", "D2Coding", "Noto Sans KR", monospace',
  num: 'tabular-nums',
  size: { cap: 11, body: 13, h3: 15, h2: 18, kpi: 30 },
} as const;

export const SPACE = { xs: 4, s: 8, m: 12, l: 16, xl: 24 } as const;
export const RADIUS = 6;

// 3D 비율: 평면 x 0~100 → 0~10, y 0~40 → 0~4. 건물 길이 70 m 가정(1 평면 단위 = 0.7 m, floorplan.json에 실측 축척 없음)
export const WORLD = { scale: 0.1, floorH: 0.62, slab: 0.04, explode: 2.3 } as const;

export function heatColor(t: number, mode: Mode = 'dark'): string {
  const tt = Math.max(0, Math.min(1, t));
  // 색 곡선(감마 1.7): 빨강을 상위 구간에만 남긴다. 강의실이 붐비는 오후에 화면 전체가 '경보색'이 되지 않게.
  // 범례 막대도 같은 함수로 그리므로 값↔색 대응은 그대로다.
  const x = Math.pow(tt, 1.7) * (HEAT.length - 1);
  const i = Math.min(HEAT.length - 2, Math.floor(x));
  const f = x - i;
  const a = hex(HEAT[i]);
  const b = hex(HEAT[i + 1]);
  const dim = tt < LOW_T ? LOW_DIM + (1 - LOW_DIM) * (tt / LOW_T) : 1;
  // 라이트: 저사용은 어둡게가 아니라 흰색 쪽으로 옅게(밝은 바탕에서 '안 씀'이 검은 덩어리로 보이지 않게)
  const m = a.map((v, k) => {
    const c = v + (b[k] - v) * f;
    return Math.round(mode === 'light' ? c * dim + 255 * (1 - dim) * 0.85 : c * dim);
  });
  return `rgb(${m[0]},${m[1]},${m[2]})`;
}
/** 범례 막대용 CSS 그라데이션(어두운 저사용 구간 포함) */
export const heatGradient = (mode: Mode = 'dark') =>
  `linear-gradient(90deg, ${[0, 0.05, 0.1, 0.25, 0.5, 0.75, 1].map((t) => `${heatColor(t, mode)} ${t * 100}%`).join(', ')})`;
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

/** HUD 외피 재질(건물·슬래브 공통). 다크 = 거의 투명한 짙은 남색 + 가산 혼합, 라이트 = 옅은 청회색 + 일반 혼합(가산은 밝은 바탕에서 사라진다) */
export const hudShell = (THREE: typeof import('three'), opacity = 0.15, mode: Mode = 'dark') =>
  mode === 'light'
    ? new THREE.MeshStandardMaterial({ color: 0xc7d6e6, transparent: true, opacity: Math.min(0.6, opacity * 1.6), roughness: 0.7, metalness: 0, depthWrite: false })
    : new THREE.MeshPhysicalMaterial({ color: 0x0b1a30, transparent: true, opacity, roughness: 0.1, metalness: 0.9, depthWrite: false, blending: THREE.AdditiveBlending });

// ---------- 다크/라이트 3D 장면 색 (HTML 쪽 색은 app/theme.css 변수) ----------
export type Mode = 'dark' | 'light';
export interface ScenePalette {
  stage: string; grid: string; edge: string; edgeOpacity: number; slab: string; core: string; garden: string; select: string;
  ambient: number; dir: number; point: number; fog: number; winBase: string; winAdditive: boolean;
  map: { ground: string; building: string; buildingData: string; edge: string; road: string; roadEdge: string; ink: string; me: string };
}
export const SCENE: Record<Mode, ScenePalette> = {
  dark: {
    stage: '#000000', grid: '#0a192f', edge: '#00f3ff', edgeOpacity: 0.4, slab: '#0b1a30', core: '#0d2a40', garden: '#06281f', select: '#ffffff',
    ambient: 0.08, dir: 0.1, point: 6, fog: 0.015, winBase: '#020a16', winAdditive: true,
    map: { ground: '#000000', building: '#0b1a30', buildingData: '#123456', edge: '#00f3ff', road: '#0a3a44', roadEdge: '#062026', ink: '#00f5ff', me: '#ff7300' },
  },
  light: {
    stage: '#eef3f8', grid: '#c3d0de', edge: '#0e7490', edgeOpacity: 0.75, slab: '#d6e1ec', core: '#b8c6d6', garden: '#cfe8d8', select: '#0f172a',
    ambient: 0.9, dir: 1.1, point: 0, fog: 0.008, winBase: '#e2e8f0', winAdditive: false,
    map: { ground: '#eef3f8', building: '#dde6f0', buildingData: '#c7d6e6', edge: '#0e7490', road: '#c5d2e0', roadEdge: '#aab9ca', ink: '#0e7490', me: '#c2410c' },
  },
};
