import { render, type RenderOptions } from '@testing-library/react';
import type { ReactElement } from 'react';
import { RoleProvider } from '../features/auth/useRole';
import { WorkflowProvider } from '../stores/workflow-store';

export function renderWithProviders(ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'>) {
  return render(ui, {
    wrapper: ({ children }) => <RoleProvider><WorkflowProvider>{children}</WorkflowProvider></RoleProvider>,
    ...options,
  });
}
