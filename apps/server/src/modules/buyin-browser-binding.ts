import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';

export type BuyinBrowserBinding = { id: string; workspaceId: string; actorId: string; browserKey: string };
export type BuyinBrowserBindingStore = {
  get(): Promise<BuyinBrowserBinding | undefined>;
  insert(binding: BuyinBrowserBinding): Promise<boolean>;
  delete(binding: BuyinBrowserBinding): Promise<boolean>;
};

async function bindingQuery<T extends Record<string, unknown>>(sql: string, args?: unknown[]) {
  try {
    const result = await query<T>(sql, args);
    if (result) return result;
  } catch { /* Database diagnostics must not be sent to the login UI. */ }
  throw new HttpError(503, 'BUYIN_LOGIN_BINDING_UNAVAILABLE', '暂时无法读取或保存百应连接，请稍后重试');
}

export const postgresBuyinBrowserBindings: BuyinBrowserBindingStore = {
  async get() {
    return (await bindingQuery<BuyinBrowserBinding>(
      'SELECT id, workspace_id AS "workspaceId", actor_id AS "actorId", browser_key AS "browserKey" FROM buyin_browser_binding'
    )).rows[0];
  },
  async insert(binding) {
    const result = await bindingQuery(
      'INSERT INTO buyin_browser_binding (id, workspace_id, actor_id, browser_key) VALUES ($1, $2, $3, $4) ON CONFLICT (singleton) DO NOTHING',
      [binding.id, binding.workspaceId, binding.actorId, binding.browserKey]
    );
    return result.rowCount === 1;
  },
  async delete(binding) {
    const result = await bindingQuery('DELETE FROM buyin_browser_binding WHERE id = $1 AND workspace_id = $2 AND actor_id = $3',
      [binding.id, binding.workspaceId, binding.actorId]);
    return result.rowCount === 1;
  },
};
