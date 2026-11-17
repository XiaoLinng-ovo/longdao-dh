import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useVideoFavorites } from './useVideoFavorites';
const mocks = vi.hoisted(() => ({ auth: { mode: 'server', session: { id: 'a', workspaceId: 'w1' } } as { mode: string; session: { id: string; workspaceId: string } | null }, list: vi.fn(), set: vi.fn() }));
vi.mock('../../features/auth/auth-session', () => ({ useOptionalAuthSession: () => mocks.auth }));
vi.mock('../../services/video-favorites-api', () => ({ videoFavoritesApi: { list: mocks.list, set: mocks.set } }));
describe('server favorites', () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.auth = { mode: 'server', session: { id: 'a', workspaceId: 'w1' } }; mocks.list.mockResolvedValue(['v1']); });
  it('restores favorites, saves only after server acknowledgement, and retains values on failure', async () => {
    const update = vi.fn();
    const { result } = renderHook(() => useVideoFavorites(['local-only'], update));
    await waitFor(() => expect(result.current.favorites).toEqual(['v1']));
    mocks.set.mockRejectedValueOnce(new Error('offline'));
    await act(() => result.current.toggle('v1'));
    expect(result.current.favorites).toEqual(['v1']);
    expect(result.current.error).toContain('未更改收藏');
    mocks.set.mockResolvedValueOnce({ id: 'v1', favorite: false });
    await act(() => result.current.toggle('v1'));
    expect(mocks.set).toHaveBeenLastCalledWith('v1', false);
    expect(result.current.favorites).toEqual([]);
    expect(update).not.toHaveBeenCalled();
  });
  it('prevents duplicate saves while the server acknowledgement is pending', async () => {
    let resolve!: (value: { id: string; favorite: boolean }) => void;
    mocks.set.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const { result } = renderHook(() => useVideoFavorites([], vi.fn()));
    await waitFor(() => expect(result.current.favorites).toEqual(['v1']));
    let pending!: Promise<void>;
    act(() => { pending = result.current.toggle('v1'); });
    expect(result.current.saving).toBe(true);
    await act(() => result.current.toggle('v1'));
    expect(mocks.set).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ id: 'v1', favorite: false }); await pending; });
    expect(result.current.saving).toBe(false);
    expect(result.current.favorites).toEqual([]);
  });
  it('does not leak local or previous-user favorites on logout or workspace switch', async () => {
    const { result, rerender } = renderHook(() => useVideoFavorites(['local-only'], vi.fn()));
    await waitFor(() => expect(result.current.favorites).toEqual(['v1']));
    mocks.auth = { mode: 'server', session: null }; rerender();
    expect(result.current.favorites).toEqual([]);
    mocks.list.mockResolvedValueOnce(['other']);
    mocks.auth = { mode: 'server', session: { id: 'a', workspaceId: 'w2' } }; rerender();
    expect(result.current.favorites).toEqual([]);
    await waitFor(() => expect(result.current.favorites).toEqual(['other']));
  });
  it('ignores a stale load after the account changes', async () => {
    let resolve!: (ids: string[]) => void;
    mocks.list.mockReturnValueOnce(new Promise<string[]>((done) => { resolve = done; })).mockResolvedValueOnce(['new-user']);
    const { result, rerender } = renderHook(() => useVideoFavorites([], vi.fn()));
    mocks.auth = { mode: 'server', session: { id: 'b', workspaceId: 'w1' } }; rerender();
    await waitFor(() => expect(result.current.favorites).toEqual(['new-user']));
    await act(async () => resolve(['old-user']));
    expect(result.current.favorites).toEqual(['new-user']);
  });
});
