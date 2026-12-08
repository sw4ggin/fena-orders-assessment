import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useLoad } from './hooks';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

it('ignores a slow response that was overtaken by a newer one', async () => {
  const calls: ReturnType<typeof deferred<string>>[] = [];
  const fetcher = () => {
    const d = deferred<string>();
    calls.push(d);
    return d.promise;
  };
  const { result } = renderHook(() => useLoad(fetcher, []));

  // calls[0] = initial load (a poll in flight); calls[1] = reload after the customer paid.
  let second!: Promise<void>;
  act(() => {
    second = result.current.reload();
  });
  await act(async () => {
    calls[1]!.resolve('paid');
    await second;
  });
  expect(result.current.data).toBe('paid');

  await act(async () => {
    calls[0]!.resolve('pending_payment'); // the stale answer arrives last
    await Promise.resolve();
  });
  expect(result.current.data).toBe('paid');
  expect(result.current.loading).toBe(false);
});
