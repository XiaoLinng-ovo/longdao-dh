import { useEffect } from 'react';
import { useAuthSession } from '../../features/auth/auth-session';
import { useGlobalStore } from '../../app/providers/global-store';
import { usePlatformDataContext } from './platform-data-provider';

/**
 * Restores the authenticated server session's workspace after a refresh.
 *
 * This intentionally lives outside individual pages so page tests that render
 * only PlatformDataProvider are not affected. It only runs when the parent
 * AppProviders tree provides AuthSessionProvider and PlatformDataProvider.
 */
export function WorkspaceSessionSync() {
  const { mode, status, session } = useAuthSession();
  const { client } = usePlatformDataContext();
  const currentWorkspace = useGlobalStore((state) => state.currentWorkspace);
  const setCurrentWorkspace = useGlobalStore((state) => state.setCurrentWorkspace);
  const setRole = useGlobalStore((state) => state.setRole);

  useEffect(() => {
    if (mode !== 'server' || status !== 'authenticated' || !session?.workspaceId || currentWorkspace) return;

    let active = true;

    void client.workspaces
      .list()
      .then((workspaces) => {
        if (!active || !workspaces.length || currentWorkspace) return;

        const workspace =
          workspaces.find((item) => item.id === session.workspaceId) ??
          workspaces[0];

        setCurrentWorkspace({ id: workspace.id, name: workspace.name });
      })
      .catch(() => {
        // Leave the existing global store value in place if workspace restoration fails.
      });

    return () => {
      active = false;
    };
  }, [client, currentWorkspace, mode, session, setCurrentWorkspace, status]);

  useEffect(() => {
    if (mode === 'server' && status === 'authenticated' && session?.role) {
      setRole(session.role);
    }
  }, [mode, session?.role, setRole, status]);

  return null;
}
