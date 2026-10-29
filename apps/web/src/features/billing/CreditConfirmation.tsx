import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Wallet, X } from 'lucide-react';
import { quoteConfirmationStore } from './quote-confirmation';
import './billing.css';

export function CreditConfirmation() {
  const pending = useSyncExternalStore(quoteConfirmationStore.subscribe, quoteConfirmationStore.snapshot);
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => () => quoteConfirmationStore.cancelAll(), []);
  useEffect(() => {
    if (!pending) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancel.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); quoteConfirmationStore.finish(false); }
      if (event.key === 'Tab') {
        const buttons = dialog.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        if (!buttons?.length) return;
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); if (previous?.isConnected) previous.focus(); };
  }, [pending]);
  if (!pending) return null;
  const { quote } = pending;
  const insufficient = quote.available < quote.maxCredits;
  return createPortal(<div className="billing-modal-backdrop"><section ref={dialog} className="billing-dialog" role="dialog" aria-modal="true" aria-labelledby="credit-confirm-title">
    <header><h2 id="credit-confirm-title"><Wallet size={20} />确认算力消耗</h2><button className="billing-icon" aria-label="关闭报价" title="关闭报价" onClick={() => quoteConfirmationStore.finish(false)}><X size={18} /></button></header>
    <dl className="billing-quote"><div><dt>服务</dt><dd>{quote.serviceName}</dd></div><div><dt>数量</dt><dd>{quote.units}</dd></div>
      <div><dt>本次最多预占</dt><dd><strong>{quote.maxCredits.toLocaleString()} 点</strong></dd></div><div><dt>当前可用</dt><dd>{quote.available.toLocaleString()} 点</dd></div>
      <div><dt>报价有效至</dt><dd>{new Date(quote.expiresAt).toLocaleTimeString()}</dd></div></dl>
    <p className="billing-note">成功交付后结算；明确失败释放预占，结果未知进入待核对。</p>
    {insufficient && <p role="alert" className="billing-error">算力不足，请到费用中心购买用量包。</p>}
    <footer><button ref={cancel} className="btn outline" onClick={() => quoteConfirmationStore.finish(false)}>取消</button>
      <button className="btn primary" disabled={insufficient} onClick={() => quoteConfirmationStore.finish(true)}>确认并开始</button></footer>
  </section></div>, document.body);
}
