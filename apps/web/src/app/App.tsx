import type { PropsWithChildren } from 'react';
import { RoleProvider } from '../features/auth/useRole';
import { AuthSessionProvider } from '../features/auth/auth-session';
import { PlatformDataProvider } from '../services/data/platform-data-provider';
import { PlatformStateProvider } from './usePlatformState';
import { QueryClientProvider } from './providers/query-provider';

/** Application providers stay in one place so the route tree remains composable. */
export function AppProviders({ children }: PropsWithChildren) {
  return (
    <QueryClientProvider>
      <RoleProvider>
        <AuthSessionProvider>
          <PlatformStateProvider>
            <PlatformDataProvider>{children}</PlatformDataProvider>
          </PlatformStateProvider>
        </AuthSessionProvider>
      </RoleProvider>
    </QueryClientProvider>
  );
}
