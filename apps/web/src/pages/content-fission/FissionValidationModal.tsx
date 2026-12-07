import { useEffect, useRef, type RefObject } from 'react';
import { createPortal } from 'react-dom';

type Props = {
  message: string;
  onClose: () => void;
  closeLabel?: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
};

export function FissionValidationModal({ message, onClose, closeLabel = '确认关闭', returnFocusRef }: Props) {
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!message.trim()) return;

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const keepFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeButton.current?.focus();
    };
    closeButton.current?.focus();
    document.addEventListener('keydown', keepFocus, true);
    return () => {
      document.removeEventListener('keydown', keepFocus, true);
      const target = returnFocusRef?.current ?? previousFocus;
      if (target?.isConnected) target.focus();
    };
  }, [message, returnFocusRef]);

  if (!message.trim()) return null;

  return createPortal(
    <div className="modal-backdrop fission-validation-backdrop">
      <section
        className="modal fission-validation-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="fission-validation-title"
        aria-describedby="fission-validation-message"
      >
        <h3 id="fission-validation-title">操作提示</h3>
        <p id="fission-validation-message">{message}</p>
        <button ref={closeButton} type="button" className="btn primary" onClick={onClose}>
          {closeLabel}
        </button>
      </section>
    </div>,
    document.body,
  );
}
