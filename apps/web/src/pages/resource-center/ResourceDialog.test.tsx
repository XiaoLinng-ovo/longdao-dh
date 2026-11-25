import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ResourceDialog } from './ResourceDialog';

describe('ResourceDialog keyboard handling', () => {
  it('closes with Escape even when removing a focused editor leaves focus outside', () => {
    const close = vi.fn();
    const view = render(<ResourceDialog title="Preview" onClose={close}><input aria-label="Title" /></ResourceDialog>);
    screen.getByLabelText('Title').focus();
    view.rerender(<ResourceDialog title="Preview" onClose={close}><p>Renamed</p></ResourceDialog>);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('does not close while busy and traps focus that has left the dialog', () => {
    const close = vi.fn();
    render(<ResourceDialog title="Preview" busy onClose={close}><button>Action</button></ResourceDialog>);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(close).not.toHaveBeenCalled();
    screen.getByRole('dialog').blur();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(screen.getByRole('button', { name: 'Action' })).toHaveFocus();
  });
});

