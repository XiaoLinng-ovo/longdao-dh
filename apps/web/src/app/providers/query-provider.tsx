import { QueryClient, QueryClientProvider as TanStackQueryClientProvider } from '@tanstack/react-query';
import type { PropsWithChildren } from 'react';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
});

export function QueryClientProvider({ children, client = queryClient }: PropsWithChildren<{ client?: QueryClient }>) {
  return <TanStackQueryClientProvider client={client}>{children}</TanStackQueryClientProvider>;
}
