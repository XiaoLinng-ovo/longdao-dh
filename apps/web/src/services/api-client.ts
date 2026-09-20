import { mockApi, type MockApi } from './mock-api';
import { serverApi } from './server-api';
import { apiBaseUrl, apiMode, apiModeLabel, assertServerConfig, isMockMode, type ApiMode } from './api-config';

export const apiClient: MockApi = apiMode === 'server' ? serverApi : mockApi;

export { apiBaseUrl, apiMode, apiModeLabel, assertServerConfig, isMockMode };
export type { ApiMode };
export type { MockApi, MockRequestOptions } from './mock-api';
