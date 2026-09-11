import type { PropsWithChildren } from 'react';
import { RoleProvider } from '../features/auth/useRole';
import { AuthSessionProvider } from '../features/auth/auth-session';
import { PlatformStateProvider } from './usePlatformState';

/** Application providers stay in one place so the route tree remains composable. */
export function AppProviders({ children }: PropsWithChildren) {
  return <RoleProvider><AuthSessionProvider><PlatformStateProvider>{children}</PlatformStateProvider></AuthSessionProvider></RoleProvider>;
}
