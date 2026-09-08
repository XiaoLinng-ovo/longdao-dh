import type { PropsWithChildren } from 'react';
import { RoleProvider } from '../features/auth/useRole';
import { WorkflowProvider } from '../stores/workflow-store';

/** Provider composition for the modular route tree introduced by later migration tasks. */
export function AppProviders({ children }: PropsWithChildren) {
  return <RoleProvider><WorkflowProvider>{children}</WorkflowProvider></RoleProvider>;
}
