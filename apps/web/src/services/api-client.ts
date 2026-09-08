import { mockApi, type MockApi } from './mock-api';

/** Phase A client boundary. A future backend adapter can replace this export. */
export const apiClient: MockApi = mockApi;
export type { MockApi, MockRequestOptions } from './mock-api';
