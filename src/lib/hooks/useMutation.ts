import { useCallback, useRef, useState } from "react";

/**
 * Runs one user action at a time: a second call while one is pending is ignored,
 * so a double-click cannot send the request twice.
 */
export function useMutation<TInput, TResult>(run: (input: TInput) => Promise<TResult>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const busy = useRef(false);
  const runRef = useRef(run);
  runRef.current = run;

  const mutate = useCallback(async (input: TInput): Promise<TResult | undefined> => {
    if (busy.current) return undefined;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      return await runRef.current(input);
    } catch (caught) {
      setError(caught);
      return undefined;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, []);

  const reset = useCallback(() => setError(null), []);
  return { mutate, pending, error, reset };
}
