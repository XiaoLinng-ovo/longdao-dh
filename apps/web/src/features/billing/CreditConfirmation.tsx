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
  return createPortal(<div className="billing-modal-backdrop"><section ref={dialog} className="billing-dialog" role="dialog" aria-modal="true" aria-labelledby="credit-confirm-title">
    <header><h2 id="credit-confirm-title"><Wallet size={20} />确认生成任务</h2><button className="billing-icon" aria-label="关闭确认" title="关闭确认" onClick={() => quoteConfirmationStore.finish(false)}><X size={18} /></button></header>
    <dl className="billing-quote"><div><dt>服务</dt><dd>{quote.serviceName}</dd></div><div><dt>数量</dt><dd>{quote.units}</dd></div>
      <div><dt>平台任务费</dt><dd><strong>不收费</strong></dd></div>
      <div><dt>上游模型费用</dt><dd>企业 API Key 单独结算</dd></div><div><dt>内部语音</dt><dd>包含在订阅内，使用企业月度配额</dd></div>
      {quote.subscriptionUntil && <div><dt>企业订阅到期</dt><dd>{new Date(quote.subscriptionUntil).toLocaleString('zh-CN')}</dd></div>}
      <div><dt>本次确认有效至</dt><dd>{new Date(quote.expiresAt).toLocaleTimeString()}</dd></div></dl>
    <p className="billing-note">提交后可能产生上游模型费用，具体以企业 API 服务商账单为准。</p>
    <footer><button ref={cancel} className="btn outline" onClick={() => quoteConfirmationStore.finish(false)}>取消</button>
      <button className="btn primary" onClick={() => quoteConfirmationStore.finish(true)}>确认并开始</button></footer>
  </section></div>, document.body);
}
