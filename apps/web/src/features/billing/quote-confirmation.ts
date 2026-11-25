export type CreditQuote = { id: string; required: true; serviceName: string; maxCredits: number; unitCredits: number;
  units: number; available: number; expiresAt: string; rateVersion: number; subscriptionUntil?:string;
  costBreakdown?: { mode:'subscription'; platformCharge:0; upstreamBilling:'enterprise-key'; speechBilling:'included-quota'|'model-native-no-tts' } };
type PendingQuote = { quote: CreditQuote; resolve(value: boolean): void };
let pending: PendingQuote[] = [];
const listeners = new Set<() => void>();
function emit() { for (const listener of listeners) listener(); }
export const quoteConfirmationStore = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  snapshot() { return pending[0] ?? null; },
  finish(accepted: boolean) {
    const first = pending[0];
    pending = pending.slice(1);
    first?.resolve(accepted);
    emit();
  },
  cancelAll() { const previous = pending; pending = []; for (const item of previous) item.resolve(false); emit(); },
};
export function confirmCreditQuote(quote: CreditQuote) {
  return new Promise<boolean>(resolve => { pending = [...pending, { quote, resolve }]; emit(); });
}
