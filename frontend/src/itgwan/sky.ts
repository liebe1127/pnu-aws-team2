// 시각(0~23.99) → 하늘·해·빛. 부산 11월 기준 해 뜸 약 7시, 짐 약 17시 30분(근사).
import * as THREE from 'three';

const KEYS: [number, string, string][] = [
  // [시각, 하늘 위, 지평선]
  [0, '#0A1124', '#1B2A47'],
  [5.5, '#0E1730', '#22324F'],
  [6.6, '#24345E', '#D9907A'], // 여명
  [8, '#3F73C2', '#B9CCE6'],
  [12, '#3B7BD4', '#A8C8EC'], // 사진 같은 맑은 낮
  [15.5, '#4A7FC8', '#C4D3E6'],
  [17.1, '#2D3F78', '#F0A15C'], // 노을
  [18.2, '#121C3A', '#3B3550'],
  [19.5, '#0B1226', '#1C2A45'],
  [24, '#0A1124', '#1B2A47'],
];

const c1 = new THREE.Color();
const c2 = new THREE.Color();

export interface SkyState { top: THREE.Color; horizon: THREE.Color; daylight: number; sunDir: THREE.Vector3; sunColor: THREE.Color; sunI: number }

export function skyAt(hour: number): SkyState {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1][0] <= h) i++;
  const [ha, ta, ba] = KEYS[i];
  const [hb, tb, bb] = KEYS[i + 1];
  const f = (h - ha) / Math.max(1e-6, hb - ha);
  const top = c1.set(ta).clone().lerp(c2.set(tb), f);
  const horizon = c1.set(ba).clone().lerp(c2.set(bb), f);
  // 해: 7시 동쪽(+x) → 12시 남쪽(+z) 높이 → 17.5시 서쪽(-x)
  const t = (h - 7) / 10.5; // 0..1 낮
  const elev = Math.sin(Math.PI * Math.min(1, Math.max(0, t)));
  const daylight = Math.max(0, Math.min(1, (t > 0 && t < 1 ? elev : 0) * 2.2));
  const az = Math.PI * (0.15 + 0.7 * Math.min(1, Math.max(0, t))); // 동→남→서
  const sunDir = new THREE.Vector3(Math.cos(az) * 1.0, 0.12 + elev * 0.9, Math.sin(az) * 0.8).normalize();
  const warm = 1 - Math.min(1, elev * 2.5);
  const sunColor = new THREE.Color('#FFF4E2').lerp(new THREE.Color('#FFB070'), warm);
  return { top, horizon, daylight, sunDir, sunColor, sunI: 0.15 + 1.6 * daylight };
}
