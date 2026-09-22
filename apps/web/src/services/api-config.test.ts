import { describe, expect, it } from 'vitest';
import { DEFAULT_API_BASE_URL, resolveApiBaseUrl, resolveApiMode, resolveRuntimeApiBaseUrl } from './api-config';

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


describe('resolveRuntimeApiBaseUrl', () => {
  it('aligns local API hostname with the page hostname', () => {
    expect(resolveRuntimeApiBaseUrl('http://127.0.0.1:4000', 'http://localhost:5173/product-selection'))
      .toBe('http://localhost:4000');
    expect(resolveRuntimeApiBaseUrl('http://localhost:4000', 'http://127.0.0.1:5173/product-selection'))
      .toBe('http://127.0.0.1:4000');
  });

  it('does not rewrite non-local API hosts', () => {
    expect(resolveRuntimeApiBaseUrl('https://api.example.com/', 'http://localhost:5173'))
      .toBe('https://api.example.com');
  });
});
