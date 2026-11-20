import type { AskContext, AskResponse, CampusSeries, Dashboard, DatasetInfo, HistoryItem, MetaResponse } from './types';
import * as mock from '@/mock/data';
import { currentDataset, withDatasetQuery } from './dataset';
import { setProfile } from './terms';
import { meterParam } from './meters';

const BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
export const MOCK = process.env.NEXT_PUBLIC_MOCK === '1';

export class ApiError extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  // API 키를 화면 코드에 넣지 않는다(NEXT_PUBLIC_* 는 공개 JS에 그대로 보임). 배포 보호는 CloudFront /api/* 의 비밀 헤더(서버끼리)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  // AI가 답을 쓰는 요청(/ask, /briefing)은 Lambda 콜드 스타트 + 모델 호출까지 45초, 나머지는 15초
  const limitMs = /^\/(ask|briefing)\b/.test(path) ? 45000 : 15000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), limitMs);
  let res: Response;
  try {
    // 모든 호출에 현재 데이터셋(현장)을 붙인다 — 같은 화면이 ?dataset=<id> 로 다른 현장을 보여 준다
    res = await fetch(`${BASE}${withDatasetQuery(path)}`, { ...init, signal: ctrl.signal, headers: { ...headers, ...(init?.headers || {}) } });
  } catch (e) {
    clearTimeout(timer);
    if ((e as Error)?.name === 'AbortError') {
      throw new ApiError(`응답이 ${limitMs / 1000}초 안에 오지 않았습니다. 잠시 뒤 다시 시도해 주세요 (서버가 깨어나는 중일 수 있음)`);
    }
    throw new ApiError(`서버에 연결할 수 없습니다 (${BASE})`);
  }
  clearTimeout(timer);
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(`응답을 읽을 수 없습니다 (HTTP ${res.status})`);
  }
  if (body && typeof body === 'object' && 'error' in (body as Record<string, unknown>) && (body as { error?: unknown }).error) {
    throw new ApiError(String((body as { error: unknown }).error));
  }
  if (!res.ok) throw new ApiError(`요청 실패 (HTTP ${res.status})`);
  return body as T;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function getMeta(): Promise<MetaResponse> {
  const m = MOCK ? mock.metaFor(currentDataset()) : await call<MetaResponse>('/meta');
  setProfile(m.profile); // 백엔드가 profile을 아직 안 주면 기본(부산대) 용어 그대로
  return m;
}

/** 캠퍼스 지도 시간 막대(건물 × 월·주·일 예상 대비 %). mock 에는 없다 */
export async function getCampusSeries(meter: string, unit: CampusSeries['unit']): Promise<CampusSeries> {
  if (MOCK) throw new Error('mock 모드에는 기간별 지도 데이터가 없습니다');
  return call<CampusSeries>(`/campus/series?meter=${encodeURIComponent(meter)}&unit=${unit}`);
}

/** 현장 목록(2개 이상이면 상단에 선택). 백엔드가 아직 지원하지 않으면 현재 것 하나 */
export async function listDatasets(): Promise<DatasetInfo[]> {
  if (MOCK) return mock.datasets;
  try {
    const r = await call<DatasetInfo[]>('/datasets');
    return Array.isArray(r) && r.length ? r : [{ id: currentDataset(), name: '', domain: '' }];
  } catch {
    return [{ id: currentDataset(), name: '', domain: '' }];
  }
}

/** 캠퍼스 브리핑 */
export async function getBriefing(userId: string, meter?: string): Promise<AskResponse> {
  if (MOCK) {
    await delay(400);
    return mock.briefing;
  }
  // meter를 주면 화면에서 고른 미터 대신 그 미터 브리핑(예: /v2 알림이 가스 브리핑을 따로 받는다)
  const m = meter ?? meterParam();
  return call<AskResponse>(`/briefing?userId=${encodeURIComponent(userId)}${m ? `&meter=${encodeURIComponent(m)}` : ''}`);
}

/** 모든 화면의 자연어 질문이 쓰는 하나뿐인 호출. 질문 문장은 바꾸지 않고, 화면 맥락(보고 있는 건물)은 context로 따로 보낸다 */
export async function ask(question: string, userId: string, history: HistoryItem[], context?: AskContext): Promise<AskResponse> {
  if (MOCK) {
    await delay(700);
    return mock.askMock(question);
  }
  return call<AskResponse>('/ask', {
    method: 'POST',
    body: JSON.stringify({ question, userId, history: history.slice(-6), dataset: currentDataset(), ...(meterParam() ? { meter: meterParam() } : {}), ...(context ? { context } : {}) }),
  });
}

export async function listDashboards(userId: string): Promise<Dashboard[]> {
  if (MOCK) return mock.dashboards.get(userId) || [];
  return call<Dashboard[]>(`/dashboard?userId=${encodeURIComponent(userId)}`);
}

export async function saveDashboard(userId: string, name: string, questions: string[]): Promise<{ dashboardId: string }> {
  if (MOCK) {
    const id = `d${Date.now()}`;
    const list = mock.dashboards.get(userId) || [];
    list.push({ dashboardId: id, name, questions, createdAt: Math.floor(Date.now() / 1000) });
    mock.dashboards.set(userId, list);
    return { dashboardId: id };
  }
  return call('/dashboard', { method: 'POST', body: JSON.stringify({ userId, name, questions, dataset: currentDataset() }) });
}

export async function deleteDashboard(userId: string, dashboardId: string): Promise<{ ok: boolean }> {
  if (MOCK) {
    mock.dashboards.set(userId, (mock.dashboards.get(userId) || []).filter((d) => d.dashboardId !== dashboardId));
    return { ok: true };
  }
  return call(`/dashboard?userId=${encodeURIComponent(userId)}&dashboardId=${encodeURIComponent(dashboardId)}`, {
    method: 'DELETE',
  });
}
