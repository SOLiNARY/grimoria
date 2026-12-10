// Radix owns the focus trap, Escape, focus restore, `aria-modal` and the
// title-to-content name association. Styling stays in the shared tokens.
import * as DialogPrimitive from "@radix-ui/react-dialog";
import type { ReactNode } from "react";

export interface DialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  trigger: ReactNode;
  title: string;
  description?: string;
  children?: ReactNode;
  closeLabel: string;
  /** Replaces the single close control when the dialog owns its own actions. */
  footer?: ReactNode;
  /** Renders the title and description for assistive tech only, without the
   *  dialog's own border, padding or heading. */
  bare?: boolean;
  mobileSheet?: boolean;
}

/** A control that closes the dialog; the caller supplies the markup. */
export function DialogClose({ children }: { children: ReactNode }) {
  return <DialogPrimitive.Close asChild>{children}</DialogPrimitive.Close>;
}

export function Dialog({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  children,
  closeLabel,
  footer,
  bare = false,
  mobileSheet = false,
}: DialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-shell-overlay=""
          className="fixed inset-0 z-1000 bg-crypt/80"
        />
        <DialogPrimitive.Content
          aria-modal="true"
          className={
            mobileSheet
              ? "fixed inset-x-0 bottom-0 z-1000 max-h-[70dvh] overflow-y-auto overscroll-contain rounded-t-[var(--radius)] border border-edge-2 bg-crypt-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-text shadow-lg min-[620px]:inset-x-auto min-[620px]:bottom-auto min-[620px]:left-1/2 min-[620px]:top-1/2 min-[620px]:w-[min(calc(100vw-24px),560px)] min-[620px]:-translate-x-1/2 min-[620px]:-translate-y-1/2 min-[620px]:rounded-[var(--radius)]"
              : bare
                ? "fixed left-1/2 top-1/2 z-1000 max-h-[calc(100dvh-24px)] w-[min(calc(100vw-24px),560px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain text-text"
                : "fixed left-1/2 top-1/2 z-1000 max-h-[calc(100dvh-24px)] w-[min(calc(100vw-24px),560px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain rounded-[var(--radius)] border border-edge-2 bg-crypt-2 p-[var(--pad)] text-text shadow-lg"
          }
        >
          <DialogPrimitive.Title className={bare ? "sr-only" : "mb-2 text-base font-semibold"}>
            {title}
          </DialogPrimitive.Title>
          {description ? (
            <DialogPrimitive.Description className={bare ? "sr-only" : "mb-3 text-sm text-muted"}>
              {description}
            </DialogPrimitive.Description>
          ) : null}
          {children}
          {footer ?? (
            <DialogPrimitive.Close asChild>
              <button className="btn mt-4" type="button" data-act="close">
                {closeLabel}
              </button>
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
