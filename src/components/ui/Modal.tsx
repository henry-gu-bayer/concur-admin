import { ReactNode, useContext, useEffect, useId, useRef } from 'react';
import { HouseIcon } from './icons';
import { ReturnHome, WorkspaceVisible } from '../../state/workspaceVisibility';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
  /**
   * A height class (e.g. `h-[85vh]`). Setting it makes the dialog a flex column
   * whose body takes the remaining space and scrolls, so a tall body (a form
   * layout with dozens of rows) gets the whole viewport instead of being capped
   * by the browser's default dialog sizing.
   */
  height?: string;
  className?: string;
  bodyClassName?: string;
}

export function Modal({ open, onClose, title, description, children, footer, width = 'max-w-lg', height, className = '', bodyClassName = '' }: ModalProps) {
  const interactive = useContext(WorkspaceVisible) && open;
  const returnHome = useContext(ReturnHome);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!interactive) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusInitial = () => (closeButtonRef.current ?? dialogRef.current)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(focusableSelector)];
      if (!focusable.length) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    queueMicrotask(focusInitial);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      if (!previousFocusRef.current?.closest('[hidden]')) previousFocusRef.current?.focus();
    };
  }, [interactive]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-modal-backdrop flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close dialog"
        onClick={onClose}
        className="absolute inset-0 bg-foreground/40 animate-fade-in"
      />
      <div ref={dialogRef} tabIndex={-1} className={`relative z-modal flex w-full flex-col ${height ?? ''} ${width} rounded-lg border bg-card text-card-foreground shadow-xl animate-scale-in ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined}>
        <div className="flex shrink-0 items-start justify-between gap-4 border-b px-6 py-4">
          <div>
            <h2 id={titleId} className="text-lg font-semibold leading-tight">{title}</h2>
            {description && <p id={descriptionId} className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
          </div>
          <div className="flex shrink-0 gap-1">
            {returnHome && (
              <button type="button" onClick={returnHome} aria-label="Go to Home" title="Go to Home" className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <HouseIcon size={16} aria-hidden="true" />
              </button>
            )}
            <button
              ref={closeButtonRef}
              onClick={onClose}
              aria-label="Close"
              className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
        <div className={`min-h-0 flex-1 px-6 py-5 ${bodyClassName}`}>{children}</div>
        {footer && <div className="flex shrink-0 items-center justify-end gap-2 border-t px-6 py-4">{footer}</div>}
      </div>
    </div>
  );
}
