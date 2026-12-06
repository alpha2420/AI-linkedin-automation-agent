import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './Button';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** In-app replacement for window.confirm, for deletes and other actions that can't be undone. */
export function ConfirmDialog({ open, title, message, confirmLabel = 'Confirm', danger, busy, onConfirm, onClose }: ConfirmDialogProps) {
  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} size="sm"
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={onConfirm} loading={busy}
            className={danger ? 'bg-danger text-danger-foreground shadow-danger/20 hover:bg-danger/90' : undefined}>
            {confirmLabel}
          </Button>
        </div>
      )}>
      <div className="flex gap-4">
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${danger ? 'bg-danger/10 text-danger' : 'bg-primary/10 text-primary'}`}>
          <AlertTriangle className="h-5 w-5" />
        </span>
        <div className="space-y-1.5 pt-1">
          <h3 className="text-base font-semibold text-foreground">{title}</h3>
          {message && <div className="text-sm text-muted-foreground">{message}</div>}
        </div>
      </div>
    </Modal>
  );
}
