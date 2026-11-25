import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformStateProvider, usePlatformState } from './usePlatformState';
import { useGlobalStore } from './providers/global-store';
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); useGlobalStore.setState({ currentWorkspace: null }); });
afterEach(() => { vi.useRealTimers(); });
describe('notification timing', () => {
  it('deduplicates failures without extending their lifetime and queues distinct errors', () => {
    const { result } = renderHook(usePlatformState, { wrapper: PlatformStateProvider });
    act(() => result.current.notify('上传失败', { tone: 'error', dedupeKey: 'upload' }));
    act(() => vi.advanceTimersByTime(3000));
    act(() => { result.current.notify('上传失败', { tone: 'error', dedupeKey: 'upload' }); result.current.notify('下载失败', { tone: 'error' }); result.current.notify('保存成功'); });
    expect(result.current.toast).toBe('上传失败'); expect(result.current.toastTone).toBe('error');
    act(() => vi.advanceTimersByTime(500)); expect(result.current.toast).toBe('下载失败');
    act(() => vi.advanceTimersByTime(3500)); expect(result.current.toast).toBe('');
  });
  it('bounds failure queues and clears queued messages on workspace switch', () => {
    const { result } = renderHook(usePlatformState, { wrapper: PlatformStateProvider });
    act(() => { for (let i=0;i<10;i++) result.current.notify('失败 '+i, { tone: 'error' }); });
    for (let i=0;i<4;i++) act(() => vi.advanceTimersByTime(3500));
    expect(result.current.toast).toBe('另有 6 项操作失败，请查看对应页面');
    act(() => useGlobalStore.getState().setCurrentWorkspace({ id: 'another', name: '其他' }));
    expect(result.current.toast).toBe('');
    act(() => vi.advanceTimersByTime(20000)); expect(result.current.toast).toBe('');
  });
  it('restarts the full 3500ms window for repeated identical saves', () => {
    const { result } = renderHook(usePlatformState, { wrapper: PlatformStateProvider });
    act(() => result.current.notify('已保存到资源中心', { duration: 3500 }));
    act(() => vi.advanceTimersByTime(3000));
    act(() => result.current.notify('已保存到资源中心', { duration: 3500 }));
    act(() => vi.advanceTimersByTime(500)); expect(result.current.toast).toBe('已保存到资源中心');
    act(() => vi.advanceTimersByTime(2999)); expect(result.current.toast).toBe('已保存到资源中心');
    act(() => vi.advanceTimersByTime(1)); expect(result.current.toast).toBe('');
  });
  it('does not let an older timer clear a newer message and preserves default timings', () => {
    const { result } = renderHook(usePlatformState, { wrapper: PlatformStateProvider });
    act(() => result.current.notify('旧提示'));
    act(() => vi.advanceTimersByTime(2000));
    act(() => result.current.notify('新提示', { duration: 3500 }));
    act(() => vi.advanceTimersByTime(600)); expect(result.current.toast).toBe('新提示');
    act(() => result.current.notify('默认提示'));
    act(() => vi.advanceTimersByTime(3499)); expect(result.current.toast).toBe('默认提示');
    act(() => vi.advanceTimersByTime(1)); expect(result.current.toast).toBe('');
  });
  it('clears notifications on reset and workspace changes, removes timers on unmount', () => {
    const { result, unmount } = renderHook(usePlatformState, { wrapper: PlatformStateProvider });
    act(() => result.current.notify('已保存到资源中心', { duration: 3500 }));
    act(() => result.current.reset()); expect(result.current.toast).toBe('');
    act(() => result.current.notify('旧空间提示'));
    act(() => useGlobalStore.getState().setCurrentWorkspace({ id: 'new', name: '新空间' })); expect(result.current.toast).toBe('');
    const before = vi.getTimerCount();
    act(() => result.current.notify('卸载前提示'));
    expect(vi.getTimerCount()).toBe(before + 1);
    unmount(); expect(vi.getTimerCount()).toBe(before);
  });
});

