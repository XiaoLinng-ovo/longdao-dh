import {createHash,randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {sourceParameters} from './image-identity.js';
import {validResourceSources} from './resource-center-permissions.js';

// Only server-read/published bytes enter this index. Client checksums are not identities.
export async function recordVideoFingerprint(client:PoolClient,workspaceId:string,assetId:string,bytes:Buffer){
  await client.query(`INSERT INTO video_fingerprints(workspace_id,asset_id,sha256,byte_size,bucket,object_key)
    SELECT workspace_id,id,$3,$4,bucket,object_key FROM assets WHERE workspace_id=$1 AND id=$2
      AND asset_type='video' AND status='ready' AND deleted_at IS NULL AND byte_size=$4
    ON CONFLICT(workspace_id,asset_id) DO UPDATE SET sha256=EXCLUDED.sha256,byte_size=EXCLUDED.byte_size,
      bucket=EXCLUDED.bucket,object_key=EXCLUDED.object_key,verified_at=now()`,
  [workspaceId,assetId,createHash('sha256').update(bytes).digest('hex'),bytes.length]);
  const owners=await client.query<{user_id:string;resource_id:string}>(`SELECT DISTINCT s.user_id,s.resource_id
    FROM resource_item_sources s JOIN resource_items i ON i.id=s.resource_id AND i.workspace_id=s.workspace_id
    WHERE s.workspace_id=$1 AND i.asset_id=$2 AND s.revoked_at IS NULL ORDER BY s.user_id,s.resource_id`,[workspaceId,assetId]);
  for(const row of owners.rows)await joinPersonalVideoGroup(client,workspaceId,row.user_id,row.resource_id);
}

export async function joinPersonalVideoGroup(client:PoolClient,workspaceId:string,userId:string,resourceId:string,restore=false){
  const fingerprint=(await client.query<{sha256:string;byte_size:string;category:string}>(validResourceSources+`
    SELECT f.sha256,f.byte_size,i.category FROM valid_sources s JOIN resource_items i ON i.id=s.resource_id
    JOIN assets a ON a.id=i.asset_id AND a.workspace_id=$1
    JOIN video_fingerprints f ON f.workspace_id=$1 AND f.asset_id=a.id AND f.bucket=a.bucket
      AND f.object_key=a.object_key AND f.byte_size=a.byte_size
    WHERE s.resource_id=$4 AND i.category IN ('video','ai-video') LIMIT 1`,[...sourceParameters(workspaceId,userId),resourceId])).rows[0];
  if(!fingerprint)return resourceId;
  const group=(await client.query<{id:string}>(`INSERT INTO resource_video_groups(id,workspace_id,user_id,category,sha256,byte_size)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,user_id,category,sha256,byte_size)
    DO UPDATE SET updated_at=now() RETURNING id`,[randomUUID(),workspaceId,userId,fingerprint.category,fingerprint.sha256,fingerprint.byte_size])).rows[0];
  // A reused material can be promoted to an AI output; never retain its old category membership.
  await client.query(`INSERT INTO resource_video_group_members(workspace_id,user_id,group_id,resource_id) VALUES($1,$2,$3,$4)
    ON CONFLICT(workspace_id,user_id,resource_id) DO UPDATE SET group_id=EXCLUDED.group_id`,[workspaceId,userId,group.id,resourceId]);
  await client.query(`UPDATE resource_video_groups g SET title_override=COALESCE(g.title_override,us.title_override)
    FROM resource_user_state us WHERE g.workspace_id=$1 AND g.user_id=$2 AND g.id=$3
      AND us.workspace_id=$1 AND us.user_id=$2 AND us.resource_id=$4`,[workspaceId,userId,group.id,resourceId]);
  if(restore)await updateVideoGroupState(client,workspaceId,userId,group.id,{action:'restore'});
  return group.id;
}

export async function updateVideoGroupState(client:PoolClient,workspaceId:string,userId:string,id:string,change:{title?:string;action?:'hide'|'restore'}){
  const found=await client.query('SELECT id FROM resource_video_groups WHERE workspace_id=$1 AND user_id=$2 AND id=$3 AND enabled FOR UPDATE',[workspaceId,userId,id]);
  if(!found.rowCount)return false;
  await client.query(`UPDATE resource_video_groups SET title_override=COALESCE($4,title_override),
    hidden_at=CASE WHEN $5='hide' THEN now() WHEN $5='restore' THEN NULL ELSE hidden_at END,
    revision=revision+1,updated_at=now() WHERE workspace_id=$1 AND user_id=$2 AND id=$3`,[workspaceId,userId,id,change.title??null,change.action??null]);
  await client.query(`INSERT INTO resource_user_state(workspace_id,user_id,resource_id,title_override,hidden_at)
    SELECT $1,$2,m.resource_id,COALESCE($4,us.title_override),
      CASE WHEN $5='hide' THEN now() WHEN $5='restore' THEN NULL ELSE us.hidden_at END
    FROM resource_video_group_members m LEFT JOIN resource_user_state us ON us.workspace_id=$1 AND us.user_id=$2 AND us.resource_id=m.resource_id
    WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.group_id=$3
    ON CONFLICT(workspace_id,user_id,resource_id) DO UPDATE SET title_override=EXCLUDED.title_override,hidden_at=EXCLUDED.hidden_at,updated_at=now()`,
  [workspaceId,userId,id,change.title??null,change.action??null]);
  return true;
}
