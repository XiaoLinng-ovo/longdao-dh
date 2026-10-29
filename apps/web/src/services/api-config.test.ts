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
  it('resolves the production gateway to the page origin without embedding a tunnel URL', () => {
    expect(resolveRuntimeApiBaseUrl('same-origin', 'https://new-name.trycloudflare.com/product-selection'))
      .toBe('https://new-name.trycloudflare.com');
  });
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

  it('routes a Quick Tunnel API through the same-origin dev proxy', () => {
    expect(resolveRuntimeApiBaseUrl(
      'https://linking-arrangements.trycloudflare.com',
      'http://localhost:5173/login',
      true,
    )).toBe('http://localhost:5173');
    expect(resolveRuntimeApiBaseUrl(
      'https://api-tunnel.trycloudflare.com',
      'https://web-tunnel.trycloudflare.com/login',
      true,
    )).toBe('https://web-tunnel.trycloudflare.com');
  });

  it('keeps Quick Tunnel API URLs when dev proxy routing is disabled', () => {
    expect(resolveRuntimeApiBaseUrl(
      'https://api-tunnel.trycloudflare.com',
      'http://localhost:5173/login',
    )).toBe('https://api-tunnel.trycloudflare.com');
  });
});
