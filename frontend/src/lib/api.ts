import type { AskResponse, Dashboard, HistoryItem, MetaResponse } from './types';
import * as mock from '@/mock/data';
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
    res = await fetch(`${BASE}${path}`, { ...init, signal: ctrl.signal, headers: { ...headers, ...(init?.headers || {}) } });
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
  if (MOCK) return mock.meta;
  return call<MetaResponse>('/meta');
}

/** 캠퍼스 브리핑 */
export async function getBriefing(userId: string): Promise<AskResponse> {
  if (MOCK) {
    await delay(400);
    return mock.briefing;
  }
  const m = meterParam();
  return call<AskResponse>(`/briefing?userId=${encodeURIComponent(userId)}${m ? `&meter=${encodeURIComponent(m)}` : ''}`);
}

export async function ask(question: string, userId: string, history: HistoryItem[]): Promise<AskResponse> {
  if (MOCK) {
    await delay(700);
    return mock.askMock(question);
  }
  return call<AskResponse>('/ask', {
    method: 'POST',
    body: JSON.stringify({ question, userId, history: history.slice(-6), ...(meterParam() ? { meter: meterParam() } : {}) }),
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
  return call('/dashboard', { method: 'POST', body: JSON.stringify({ userId, name, questions }) });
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
