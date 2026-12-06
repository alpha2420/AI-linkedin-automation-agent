import { useCallback, useRef, useState } from 'react';
import { ConfirmDialog, type ConfirmOptions } from './ConfirmDialog';

/** Promise-based confirm: `if (!(await confirm({...}))) return;`. Render `confirmDialog` once. */
export function useConfirm() {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolverRef = useRef<((value: boolean) => void) | null>(null);

  const settle = useCallback((value: boolean) => {
    resolverRef.current?.(value);
    resolverRef.current = null;
    setOptions(null);
  }, []);

  const confirm = useCallback((next: ConfirmOptions) => {
    resolverRef.current?.(false); // a newer request supersedes an unanswered one
    setOptions(next);
    return new Promise<boolean>((resolve) => { resolverRef.current = resolve; });
  }, []);

  const confirmDialog = (
    <ConfirmDialog
      open={Boolean(options)}
      title={options?.title || ''}
      message={options?.message}
      confirmLabel={options?.confirmLabel}
      cancelLabel={options?.cancelLabel}
      tone={options?.tone}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  );

  return { confirm, confirmDialog };
}
