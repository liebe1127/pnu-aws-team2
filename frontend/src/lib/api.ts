import type { AskResponse, Dashboard, HistoryItem, MetaResponse } from './types';
import * as mock from '@/mock/data';

const BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const KEY = process.env.NEXT_PUBLIC_API_KEY || '';
export const MOCK = process.env.NEXT_PUBLIC_MOCK === '1';

export class ApiError extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (KEY) headers['x-api-key'] = KEY;
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { ...init, headers: { ...headers, ...(init?.headers || {}) } });
  } catch (e) {
    throw new ApiError(`서버에 연결할 수 없습니다 (${BASE})`);
  }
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

export async function getMeta(site?: string): Promise<MetaResponse> {
  if (MOCK) return mock.meta;
  return call<MetaResponse>(`/meta${site ? `?site=${encodeURIComponent(site)}` : ''}`);
}

/** 캠퍼스 브리핑(site) 또는 상권 브리핑(tab=district) */
export async function getBriefing(userId: string, opts: { site?: string; tab?: 'district' } = {}): Promise<AskResponse> {
  if (MOCK) {
    await delay(400);
    return mock.briefing;
  }
  const q = new URLSearchParams({ userId });
  if (opts.site) q.set('site', opts.site);
  if (opts.tab) q.set('tab', opts.tab);
  return call<AskResponse>(`/briefing?${q.toString()}`);
}

export async function ask(question: string, userId: string, history: HistoryItem[], site?: string): Promise<AskResponse> {
  if (MOCK) {
    await delay(700);
    return mock.askMock(question);
  }
  return call<AskResponse>('/ask', {
    method: 'POST',
    body: JSON.stringify({ question, userId, history: history.slice(-6), ...(site ? { site } : {}) }),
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
    list.push({ dashboardId: id, name, questions, createdAt: new Date().toISOString() });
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
