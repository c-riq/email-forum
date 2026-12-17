import { useEffect, useId, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';

// A modal shown while mounted, with a title, a scrolling body and a footer.
export function Dialog({ title, className, onClose, children, footer }: {
  title: ReactNode;
  className?: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current!;
    if (!element.open) element.showModal();
    element.querySelector<HTMLElement>('.dialog-body textarea, .dialog-body input')?.focus();
  }, []);

  // Only a press that starts and ends on the backdrop closes, so selecting text
  // and releasing outside keeps the dialog open.
  const onBackdrop = (event: MouseEvent, down: boolean) => {
    const outside = event.target === dialog.current;
    if (down) pressedBackdrop.current = outside;
    else if (outside && pressedBackdrop.current) onClose();
  };

  return (
    <dialog ref={dialog} className={className ? `dialog ${className}` : 'dialog'} aria-labelledby={titleId} onClose={onClose}
      onMouseDown={event => onBackdrop(event, true)} onClick={event => onBackdrop(event, false)}>
      <header className="dialog-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-button close" onClick={onClose} aria-label="Close">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M3 3l10 10M13 3L3 13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <div className="dialog-body">{children}</div>
      <footer className="dialog-foot">{footer}</footer>
    </dialog>
  );
}
