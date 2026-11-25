import { closeDatabase, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { applyResourceBackfill, previewResourceBackfill } from '../apps/server/src/modules/resource-center-backfill.ts';

const args=process.argv.slice(2);
const value=(key:string)=>args.find(arg=>arg.startsWith('--'+key+'='))?.slice(key.length+3);
const workspaceId=value('workspace-id'),after=value('after')??'',limit=Number(value('limit')??200);
const apply=args.includes('--apply');
if(args.some(arg=>!/^--(dry-run|apply)$|^--(workspace-id|after|limit)=/.test(arg)) ||
  (workspaceId!==undefined&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId)) ||
  (apply&&(!workspaceId||args.includes('--dry-run'))) || !Number.isInteger(limit)||limit<1||limit>1000) {
  throw Error('Usage: --dry-run [--workspace-id=<uuid>] OR --apply --workspace-id=<uuid> [--limit=200] [--after=<checkpoint>]');
}
try {
  const preview=await withTransaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return previewResourceBackfill(client,workspaceId);
  });
  console.log(JSON.stringify(preview,null,2));
  if(apply)console.log(JSON.stringify(await withTransaction(client=>applyResourceBackfill(client,workspaceId!,limit,after)),null,2));
} finally {await closeDatabase();}
