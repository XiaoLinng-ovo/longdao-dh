export type AuthLogEvent =
  | 'auth.login.success'
  | 'auth.login.failure'
  | 'auth.logout'
  | 'auth.me.unauthorized'
  | 'auth.session.expired'
  | 'auth.session.revoked';

export function logAuthEvent(
  event: AuthLogEvent,
  fields: Record<string, string | number | boolean | null | undefined>,
): void {
  console.info(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
}
