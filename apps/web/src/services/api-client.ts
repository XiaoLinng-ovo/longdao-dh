import { mockApi, type MockApi } from './mock-api';
import { serverApi } from './server-api';

export type ApiMode = 'mock' | 'server';

/** The UI depends on this stable boundary while the formal API is built module by module. */
export const apiMode: ApiMode = import.meta.env.VITE_API_MODE === 'server' ? 'server' : 'mock';
export const apiClient: MockApi = apiMode === 'server' ? serverApi : mockApi;
export type { MockApi, MockRequestOptions } from './mock-api';
