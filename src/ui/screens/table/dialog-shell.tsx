// The shared console dialog shell. It sits apart from `dialogs.tsx` so a card
// module can borrow the shell without importing the overlay switch.
import type { ReactNode } from "react";
import { Dialog } from "../../components/dialog.tsx";

const HIDDEN_TRIGGER = <button className="hidden" type="button" tabIndex={-1} aria-hidden="true" />;

export function ShellDialog({
  open,
  onClose,
  title,
  description,
  closeLabel,
  footer,
  bare,
  children,
}: {
  open: boolean;
  onClose(): void;
  title: string;
  description?: string;
  closeLabel: string;
  footer?: ReactNode;
  bare?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      trigger={HIDDEN_TRIGGER}
      title={title}
      {...(description === undefined ? {} : { description })}
      closeLabel={closeLabel}
      footer={footer}
      bare={Boolean(bare)}
    >
      {children}
    </Dialog>
  );
}
