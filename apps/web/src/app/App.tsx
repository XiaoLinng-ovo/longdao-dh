import type { PropsWithChildren } from 'react';
import { RoleProvider } from '../features/auth/useRole';
import { AuthSessionProvider } from '../features/auth/auth-session';
import { ServerHealthGate } from '../features/system/ServerHealthGate';
import { PlatformDataProvider } from '../services/data/platform-data-provider';
import { WorkspaceSessionSync } from '../services/data/workspace-session-sync';
import { PlatformStateProvider } from './usePlatformState';
import { QueryClientProvider } from './providers/query-provider';
import { RuntimeSettingsProvider } from './providers/runtime-settings';

/** Application providers stay in one place so the route tree remains composable. */
export function AppProviders({ children }: PropsWithChildren) {
  return (
    <QueryClientProvider>
      <ServerHealthGate>
        <RoleProvider>
          <AuthSessionProvider>
            <RuntimeSettingsProvider>
              <PlatformStateProvider>
                <PlatformDataProvider>
                  <WorkspaceSessionSync />
                  {children}
                </PlatformDataProvider>
              </PlatformStateProvider>
            </RuntimeSettingsProvider>
          </AuthSessionProvider>
        </RoleProvider>
      </ServerHealthGate>
    </QueryClientProvider>
  );
}
