// 화면에서 고른 미터(전기·가스 …). 주소 ?meter= → 저장값 → 기준 미터 순. 바뀌면 'meterchange' 이벤트.
// API 호출(lib/api.ts)이 이 값을 /briefing?meter= 와 /ask 본문 meter 로 붙인다.

const KEY = 'meters';

export function readMeters(): string[] {
  if (typeof window === 'undefined') return [];
  const fromUrl = new URLSearchParams(window.location.search).get('meter');
  const raw = fromUrl ?? (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
  return (raw || '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** 서버에 보낼 값. 비었거나 기준 미터 하나뿐이면 '' (= 서버 기본, 미리 계산 결과 그대로) */
export function meterParam(primary = 'electricity'): string {
  const m = readMeters();
  return m.length === 0 || (m.length === 1 && m[0] === primary) ? '' : m.join(',');
}

export function writeMeters(meters: string[]): void {
  const v = meters.join(',');
  try { localStorage.setItem(KEY, v); } catch { /* 저장 불가 환경 */ }
  const url = new URL(window.location.href);
  url.searchParams.set('meter', v);
  window.history.replaceState(null, '', url.toString());
  window.dispatchEvent(new Event('meterchange'));
}
