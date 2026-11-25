import {parseArgs} from 'node:util';
import {closeDatabase} from '../apps/server/src/infrastructure/postgres.js';
import {maintainResourceImages,rollbackResourceImageBatch} from '../apps/server/src/modules/resource-image-maintenance.js';
const {values}=parseArgs({options:{workspace:{type:'string'},user:{type:'string'},apply:{type:'boolean',default:false},
  batch:{type:'string'},after:{type:'string'},limit:{type:'string',default:'50'},rollback:{type:'boolean',default:false}}});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if(!values.workspace||!values.user||!uuid.test(values.workspace)||!uuid.test(values.user)
  ||(values.batch&&!uuid.test(values.batch))||(values.after&&!uuid.test(values.after))||!/^([1-9]|[1-9][0-9]|100)$/.test(values.limit!))
  throw Error('Required: --workspace UUID --user UUID [--apply] [--batch UUID] [--after UUID] [--limit 1..100]');
if(values.rollback&&(!values.apply||!values.batch))throw Error('Rollback requires --apply --batch UUID and an explicit user/workspace scope');
try{
  const scope={workspaceId:values.workspace,userId:values.user};
  const result=values.rollback?await rollbackResourceImageBatch({...scope,batchId:values.batch!}):
    await maintainResourceImages({...scope,apply:values.apply,batchId:values.batch,after:values.after,limit:Number(values.limit)});
  console.log(JSON.stringify(result,null,2));
}finally{await closeDatabase();}

