import { QueryClient } from '@tanstack/react-query';

// Server state lives in TanStack Query. Defaults keep the old fetch-on-mount behaviour:
// no automatic retries and no refetch on window focus.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false },
  },
});
