/** 현재 데이터셋(현장) — URL ?dataset=<id>, 없으면 'pnu'. 모든 API 호출과 정적 파일 경로가 이 값을 따른다.
 *  설계: docs/plans/2026-11-21-site-profile.md (현장 패키지 sites/<id>/ → 같은 화면이 ?dataset=<id> 로 동작) */
import { useEffect, useState } from 'react';

export const DEFAULT_DATASET = 'pnu';
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';
const ID = /^[a-z0-9][a-z0-9_-]{0,40}$/i;

export function currentDataset(): string {
  if (typeof window === 'undefined') return DEFAULT_DATASET;
  const v = new URLSearchParams(window.location.search).get('dataset')?.trim() ?? '';
  return ID.test(v) ? v : DEFAULT_DATASET;
}

/** 화면 그리기용: 첫 그림(정적 HTML과 같아야 함)은 기본값, 붙은 뒤 URL 값. 렌더 중 currentDataset()을 직접 쓰면
 *  정적 export HTML(pnu)과 브라우저 첫 그림이 달라 hydration 오류(#418)가 난다 */
export function useDatasetId(): string {
  const [ds, setDs] = useState(DEFAULT_DATASET);
  useEffect(() => setDs(currentDataset()), []);
  return ds;
}

/** API 경로에 dataset 쿼리를 붙인다('/meta' → '/meta?dataset=pnu') */
export function withDatasetQuery(path: string, ds = currentDataset()): string {
  if (/[?&]dataset=/.test(path)) return path;
  return `${path}${path.includes('?') ? '&' : '?'}dataset=${encodeURIComponent(ds)}`;
}

/** 화면 링크(/ ↔ /dashboard/ ↔ /itgwan/)에 현재 데이터셋을 유지한다. 기본(pnu)이면 주소를 그대로 둔다 */
export function withDatasetHref(href: string, ds = currentDataset()): string {
  if (ds === DEFAULT_DATASET) return href;
  const [p, hash = ''] = href.split('#');
  const u = `${p}${p.includes('?') ? '&' : '?'}dataset=${encodeURIComponent(ds)}`;
  return hash ? `${u}#${hash}` : u;
}

/** 데이터셋별 정적 파일. 'pnu'는 기존 /itgwan/<file>, 다른 현장은 /sites/<id>/<file> */
export function siteAsset(file: string, ds = currentDataset()): string {
  return ds === DEFAULT_DATASET ? `${BASE_PATH}/itgwan/${file}` : `${BASE_PATH}/sites/${encodeURIComponent(ds)}/${file}`;
}
