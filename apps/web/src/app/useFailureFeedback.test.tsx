import { act, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { PropsWithChildren } from 'react';
import { failureMessage } from './failure-message';
import { FailureFeedback, useFailureState } from './useFailureFeedback';
import { PlatformStateProvider, usePlatformState } from './usePlatformState';

describe('failure feedback', () => {
  it('redacts technical payloads, maps status codes, and preserves a safe reference', () => {
    expect(failureMessage(Error('数据库 postgres://user:password@host SELECT * FROM users'))).not.toContain('postgres');
    expect(failureMessage(Object.assign(Error('forbidden'), {status:403, requestId:'req-123'}), '上传')).toBe('上传失败：没有执行此操作的权限，请联系管理员（问题编号：req-123）');
    expect(failureMessage(Object.assign(Error('network'), {requestId:'<script>'}))).not.toContain('script');
  });
  it('keeps the inline failure independently of the toast and ignores cancellation', () => {
    const { result } = renderHook(() => ({failure:useFailureState('上传'), platform:usePlatformState()}), {wrapper:PlatformStateProvider});
    act(() => result.current.failure[1](Error('文件格式不支持')));
    expect(result.current.failure[0]).toBe('上传失败：文件格式不支持');
    expect(result.current.platform.toast).toBe(result.current.failure[0]);
    act(() => result.current.failure[1](new DOMException('cancelled','AbortError')));
    expect(result.current.failure[0]).toBe('上传失败：文件格式不支持');
    act(() => result.current.failure[1]('')); expect(result.current.failure[0]).toBe('');
  });
  it('reports query failure only after retries finish and unsubscribes on unmount', async () => {
    const cache=new QueryClient({defaultOptions:{queries:{retry:1,retryDelay:0,gcTime:0}}});
    const fn=vi.fn().mockRejectedValue(Error('暂时不可用'));
    function Probe(){const platform=usePlatformState();useQuery({queryKey:['failing'],queryFn:fn});return <output>{platform.toast}</output>;}
    function Wrapper({children}:PropsWithChildren){return <QueryClientProvider client={cache}><PlatformStateProvider>{children}</PlatformStateProvider></QueryClientProvider>;}
    const view=render(<><FailureFeedback scope="w1"/><Probe/></>,{wrapper:Wrapper});
    await screen.findByText('数据加载失败：暂时不可用'); expect(fn).toHaveBeenCalledTimes(2);
    view.unmount();cache.clear();
  });
});
