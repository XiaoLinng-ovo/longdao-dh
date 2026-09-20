import { describe, expect, it } from 'vitest';
import { DEFAULT_API_BASE_URL, resolveApiBaseUrl, resolveApiMode } from './api-config';

describe('resolveApiMode', () => {
  it('defaults to server mode when the env var is missing', () => {
    expect(resolveApiMode(undefined)).toBe('server');
    expect(resolveApiMode('')).toBe('server');
    expect(resolveApiMode('server')).toBe('server');
  });

  it('only falls back to mock when explicitly requested', () => {
    expect(resolveApiMode('mock')).toBe('mock');
    expect(resolveApiMode('MOCK')).toBe('mock');
    expect(resolveApiMode('moc')).toBe('server');
  });
});

describe('resolveApiBaseUrl', () => {
  it('uses the local server default and trims trailing slashes', () => {
    expect(resolveApiBaseUrl(undefined)).toBe(DEFAULT_API_BASE_URL);
    expect(resolveApiBaseUrl('   ')).toBe(DEFAULT_API_BASE_URL);
    expect(resolveApiBaseUrl('http://127.0.0.1:4000/')).toBe('http://127.0.0.1:4000');
  });
});
