import { useCallback, useEffect, useRef, useState } from 'react';

export function useOperationFeedback() {
  const [operation, setOperation] = useState('');
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const run = useCallback(async (title: string, action: () => void | Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setOperation(title);
    try { await action(); }
    finally { locked.current = false; if (mounted.current) setOperation(''); }
  }, []);
  return { operation, run };
}

