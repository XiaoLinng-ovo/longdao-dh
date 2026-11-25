import { useState, type ComponentProps } from 'react';
import type { ResourcePickerButton } from '../components/ResourcePickerButton';

// Business-entry tests exercise callbacks; the actual picker has its own UI and API tests.
export function ResourcePickerButtonDouble({ purpose, disabled, maxItems = 1, recreationSessionId, onSelect }: ComponentProps<typeof ResourcePickerButton>) {
  const [error, setError] = useState('');
  return <>
    <button type="button" aria-label={`pick-${purpose}`} data-session={recreationSessionId} disabled={disabled || maxItems < 1} onClick={() => {
      setError('');
      void Promise.resolve().then(() => onSelect([{ resourceId: 'resource-picked', assetId: 'asset-picked', title: 'Existing resource',
        ...(purpose === 'reference-video' ? { materialId: 'material-picked' } : {}) }], new AbortController().signal))
        .catch(cause => setError(cause instanceof Error ? cause.message : 'Selection failed'));
    }}>Select resource</button>
    {error && <p role="alert" data-testid="picker-callback-error">{error}</p>}
  </>;
}
