import { useEffect, useId, useRef, useState } from "preact/hooks";

interface ConfirmDeleteDialogProps {
  design: { id: string; name: string } | null;
  onCancel: () => void;
  onConfirm: (id: string) => Promise<void>;
}

/**
 * Confirmation modal shown before permanently deleting a saved design and all
 * of its pages. Gives Cancel initial focus, supports Escape/backdrop cancel,
 * and surfaces deletion errors without dismissing the dialog.
 */
export function ConfirmDeleteDialog({ design, onCancel, onConfirm }: ConfirmDeleteDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    setDeleting(false);
    setError(null);
  }, [design?.id]);

  useEffect(() => {
    if (!design) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!deleting) onCancel();
        return;
      }
      if (e.key === "Tab") {
        const cancelEl = cancelRef.current;
        const confirmEl = confirmRef.current;
        if (!cancelEl || !confirmEl) return;
        const focusable = confirmEl.disabled ? [cancelEl] : [cancelEl, confirmEl];
        const currentIndex = focusable.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        const nextIndex = e.shiftKey
          ? (currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1)
          : (currentIndex + 1) % focusable.length;
        focusable[nextIndex]?.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      if (previousFocus && typeof previousFocus.focus === "function") {
        previousFocus.focus();
      }
    };
  }, [design?.id, deleting, onCancel]);

  if (!design) return null;

  const handleConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await onConfirm(design.id);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Failed to delete design.");
      setDeleting(false);
    }
  };

  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !deleting) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        class="w-full max-w-sm rounded-lg bg-surface p-5 border border-border shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} class="text-heading-3 text-foreground m-0">
          Delete &ldquo;{design.name}&rdquo;?
        </h2>
        <p id={descriptionId} class="text-body-sm text-muted mt-2 mb-0">
          This permanently deletes the design and all of its pages. This action cannot be undone.
        </p>

        {error && (
          <p role="alert" class="text-body-sm text-danger bg-danger-tint rounded-sm px-3 py-2 mt-3 mb-0">
            {error}
          </p>
        )}

        <div class="flex items-center justify-end gap-2 mt-5">
          <button
            ref={cancelRef}
            type="button"
            class="btn btn-secondary"
            disabled={deleting}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            class="btn btn-danger"
            disabled={deleting}
            onClick={handleConfirm}
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      </div>
    </div>
  );
}
