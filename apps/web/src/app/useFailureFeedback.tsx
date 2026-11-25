import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { failureMessage, isCancelled } from './failure-message';
import { useOptionalPlatformState, usePlatformState } from './usePlatformState';

export function useFailureReporter(operation: string, preserveInline = false) {
  const platform = useOptionalPlatformState();
  const notify = platform?.notify;
  return useCallback((cause: unknown) => {
    if (isCancelled(cause)) return '';
    const message = failureMessage(cause, operation);
    notify?.(message, { duration: 3500, tone: 'error', dedupeKey: message });
    return preserveInline ? message.replace(/^.*?失败：/, '') : message;
  }, [notify, operation, preserveInline]);
}

export function useFailureState(operation: string, preserveInline = false) {
  const [error, setError] = useState('');
  const reportFailure = useFailureReporter(operation);
  const report = useCallback((cause: unknown) => {
    if (cause === '') { setError(''); return; }
    if (isCancelled(cause)) return;
    const message = reportFailure(cause);
    setError(preserveInline ? message.replace(/^.*?失败：/, '') : message);
  }, [preserveInline, reportFailure]);
  return [error, report] as const;
}

/** Cache error events fire after Query retries have finished, not on each attempt. */
export function FailureFeedback({ scope }: { scope: string }) {
  const cache = useQueryClient();
  const { notify } = usePlatformState();
  const current = useRef(scope);
  current.current = scope;
  useEffect(() => {
    if (!scope) return;
    const seen = new WeakSet<object>();
    const report = (error: unknown, operation: string) => {
      if (current.current !== scope || isCancelled(error)) return;
      if (error && typeof error === 'object') {
        if (seen.has(error)) return;
        seen.add(error);
      }
      const message = failureMessage(error, operation);
      notify(message, { duration: 3500, tone: 'error', dedupeKey: message });
    };
    const offQueries = cache.getQueryCache().subscribe(event => {
      if (event.type === 'updated' && event.action.type === 'error' && event.query.getObserversCount() > 0) {
        report(event.query.state.error, '数据加载');
      }
    });
    const offMutations = cache.getMutationCache().subscribe(event => {
      if (event.type === 'updated' && event.action.type === 'error') report(event.mutation.state.error, '提交');
    });
    return () => { offQueries(); offMutations(); };
  }, [cache, notify, scope]);
  return null;
}
