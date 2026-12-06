import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from '../../components/ui/Modal';
import { Button } from '../../components/ui/Button';

export interface ConfirmOptions {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** "danger" styles the confirm button as destructive and shows a warning icon. */
  tone?: 'danger' | 'default';
}

export interface ConfirmDialogProps extends ConfirmOptions {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Modal-based replacement for window.confirm: focus-trapped, Esc cancels, and the safety copy
 *  is readable instead of squeezed into a browser prompt. */
export function ConfirmDialog({ open, title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'default', onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onCancel}>{cancelLabel}</Button>
          <Button variant={tone === 'danger' ? 'destructive' : 'primary'} size="sm" onClick={onConfirm}>{confirmLabel}</Button>
        </div>
      }
    >
      <div className="flex gap-3">
        {tone === 'danger' && <AlertTriangle aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-danger" />}
        <div className="text-sm leading-6 text-muted-foreground">{message}</div>
      </div>
    </Modal>
  );
}
