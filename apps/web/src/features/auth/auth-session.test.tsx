import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AuthSessionProvider, useAuthSession } from './auth-session';

function Probe() {
  const { mode, status } = useAuthSession();
  return <span data-testid="probe">{`${mode}:${status}`}</span>;
}

describe('AuthSessionProvider', () => {
  it('treats mock mode as already authenticated without contacting the server', () => {
    render(<AuthSessionProvider><Probe /></AuthSessionProvider>);
    expect(screen.getByTestId('probe').textContent).toBe('mock:authenticated');
  });
});
