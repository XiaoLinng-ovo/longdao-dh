import type {FastifyInstance} from 'fastify';
import type {PoolClient} from 'pg';
import {workspaceUser} from '../infrastructure/http.js';
import {withTransaction} from '../infrastructure/postgres.js';
import {ok} from '../types.js';
import {sourceParameters,visualHashVersion} from './image-identity.js';

const passthrough=['category','assetId','materialId','generationTaskId','variantIndex','subtype','generationVersion',
  'taskStatus','progress','progressInfo','taskError','batchId','batchItemId','recreationSessionId','revision','productId',
  'createdAt','width','height','durationSeconds','mimeType','byteSize','coverAssetId','status'];
// Only already-authorized raw rows enter groups. Hidden old members cannot reappear through a visible sibling.
// Materialize the final projection so count queries cannot repeatedly rescan grouped source aggregates.
export const imageGroupProjection=`, personal_groups AS (
  SELECT m.resource_id,g.id,g.title_override,g.hidden_at FROM resource_image_group_members m
    JOIN resource_image_groups g ON g.workspace_id=m.workspace_id AND g.user_id=m.user_id AND g.id=m.group_id AND g.enabled
    WHERE m.workspace_id=$1 AND m.user_id=$2
  UNION ALL
  SELECT m.resource_id,g.id,g.title_override,g.hidden_at FROM resource_video_group_members m
    JOIN resource_video_groups g ON g.workspace_id=m.workspace_id AND g.user_id=m.user_id AND g.id=m.group_id AND g.enabled
    JOIN resource_items i ON i.workspace_id=m.workspace_id AND i.id=m.resource_id AND i.category=g.category
    JOIN assets a ON a.workspace_id=m.workspace_id AND a.id=i.asset_id
    JOIN video_fingerprints f ON f.workspace_id=a.workspace_id AND f.asset_id=a.id AND f.bucket=a.bucket
      AND f.object_key=a.object_key AND f.byte_size=a.byte_size AND f.sha256=g.sha256 AND f.byte_size=g.byte_size
    WHERE m.workspace_id=$1 AND m.user_id=$2
), grouped_members AS (
  SELECT r.*,g.id AS group_id,g.title_override AS group_title,g.hidden_at AS group_hidden,
    COALESCE(g.id,r.id) AS display_id,
    bool_or(r."hiddenAt" IS NULL) OVER(PARTITION BY COALESCE(g.id,r.id)) AS has_visible
  FROM raw_visible r LEFT JOIN personal_groups g ON g.resource_id=r.id
), eligible_members AS (
  SELECT * FROM grouped_members WHERE group_hidden IS NOT NULL OR NOT has_visible OR "hiddenAt" IS NULL
), group_totals AS (
  SELECT display_id,min("savedAt") AS saved_at,bool_or(favorite) AS favorite,bool_or(liked) AS liked,
    CASE WHEN bool_or(group_hidden IS NOT NULL) THEN max(group_hidden)
      WHEN bool_and("hiddenAt" IS NOT NULL) THEN max("hiddenAt") ELSE NULL END AS hidden_at,
    array_agg(id ORDER BY id) AS member_ids,array_agg(DISTINCT "assetId") FILTER(WHERE "assetId" IS NOT NULL) AS asset_ids
  FROM eligible_members GROUP BY display_id
), group_source_totals AS (
  SELECT e.display_id,array_agg(DISTINCT s->>'type') AS source_types,
    jsonb_agg(s ORDER BY s->>'createdAt',s->>'type',s->>'id') AS sources
  FROM eligible_members e CROSS JOIN LATERAL jsonb_array_elements(e.sources) s GROUP BY e.display_id
), ranked_members AS (
  SELECT e.*,row_number() OVER(PARTITION BY display_id ORDER BY (status='ready') DESC,("coverAssetId" IS NOT NULL) DESC,"createdAt",id) AS position
  FROM eligible_members e
), visible AS MATERIALIZED (
  SELECT r.display_id AS id,COALESCE(r.group_title,r.title) AS title,
    `+passthrough.map(name=>'r."'+name+'"').join(',')+`,
    t.saved_at AS "savedAt",t.saved_at::text AS cursor_at,t.hidden_at AS "hiddenAt",
    t.member_ids AS "memberIds",t.asset_ids AS "assetIds",cardinality(t.member_ids) AS "duplicateCount",t.favorite,t.liked,
    st.source_types,st.sources
  FROM ranked_members r JOIN group_totals t ON t.display_id=r.display_id
  JOIN group_source_totals st ON st.display_id=r.display_id WHERE r.position=1
)`;
export async function updateImageGroupState(client:PoolClient,workspaceId:string,userId:string,id:string,change:{title?:string;action?:'hide'|'restore'}){
  const group=(await client.query<{id:string}>('SELECT id FROM resource_image_groups WHERE workspace_id=$1 AND user_id=$2 AND id=$3 AND enabled FOR UPDATE',[workspaceId,userId,id])).rows[0];
  if(!group)return;
  await client.query(`UPDATE resource_image_groups SET title_override=CASE WHEN $4::text IS NULL THEN title_override ELSE $4 END,
    hidden_at=CASE WHEN $5='hide' THEN now() WHEN $5='restore' THEN NULL ELSE hidden_at END,
    revision=revision+1,updated_at=now() WHERE workspace_id=$1 AND user_id=$2 AND id=$3`,[workspaceId,userId,id,change.title??null,change.action??null]);
  // Keep the original personal state usable when a grouping batch is rolled back.
  await client.query(`INSERT INTO resource_user_state(workspace_id,user_id,resource_id,title_override,hidden_at)
    SELECT $1,$2,m.resource_id,CASE WHEN $4::text IS NULL THEN us.title_override ELSE $4 END,
      CASE WHEN $5='hide' THEN now() WHEN $5='restore' THEN NULL ELSE us.hidden_at END
    FROM resource_image_group_members m LEFT JOIN resource_user_state us ON us.workspace_id=$1 AND us.user_id=$2 AND us.resource_id=m.resource_id
    WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.group_id=$3
    ON CONFLICT(workspace_id,user_id,resource_id) DO UPDATE SET title_override=EXCLUDED.title_override,hidden_at=EXCLUDED.hidden_at,updated_at=now()`,
    [workspaceId,userId,id,change.title??null,change.action??null]);
}
export function hashDistance(left:string,right:string){
  let value=BigInt('0x'+left)^BigInt('0x'+right),distance=0;
  while(value){value&=value-1n;distance++;}return distance;
}
export function registerImageSimilarityRoutes(app:FastifyInstance,projection:string,toPublic:(row:any)=>unknown){
  app.get<{Querystring:{threshold?:number;after?:string}}>('/api/v1/resource-center/image-similarity',{schema:{querystring:{type:'object',additionalProperties:false,
    properties:{threshold:{type:'integer',minimum:0,maximum:64},after:{type:'string',format:'uuid'}}}}},async request=>{
    const user=await workspaceUser(request);
    return ok(request,await withTransaction(async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values=[...sourceParameters(user.workspaceId,user.id),visualHashVersion,request.query.after??null];
      const result=await client.query(projection+` SELECT v.*,f.visual_hash AS visual_hash,f.sha256 AS content_hash
        FROM visible v JOIN image_fingerprints f ON f.workspace_id=$1 AND f.asset_id=v."assetId"
        WHERE v.category='image' AND v."hiddenAt" IS NULL AND v.status='ready' AND f.visual_version=$4
          AND f.visual_hash IS NOT NULL AND ($5::uuid IS NULL OR v.id>$5::uuid) ORDER BY v.id LIMIT 81`,values);
      const page=result.rows.slice(0,80),hasMore=result.rows.length>80;
      const candidates=await client.query(projection+` SELECT v.*,f.visual_hash AS visual_hash,f.sha256 AS content_hash
        FROM visible v JOIN image_fingerprints f ON f.workspace_id=$1 AND f.asset_id=v."assetId"
        WHERE v.category='image' AND v."hiddenAt" IS NULL AND v.status='ready' AND f.visual_version=$4
          AND f.visual_hash IS NOT NULL ORDER BY v.id LIMIT 501`,values.slice(0,4));
      const pairs:{left:unknown;right:unknown;distance:number}[]=[],candidateIds=new Set(candidates.rows.slice(0,500).map(row=>row.id));
      for(const left of page)for(const right of candidates.rows.slice(0,500)){
        if(left.id===right.id||(left.id>right.id&&candidateIds.has(left.id))||left.content_hash===right.content_hash)continue;
        const distance=hashDistance(left.visual_hash,right.visual_hash);
        if(distance<=(request.query.threshold??24))pairs.push({left:toPublic(left),right:toPublic(right),distance});
      }
      pairs.sort((a,b)=>a.distance-b.distance);
      const indexed=(await client.query(projection+` SELECT count(*)::int AS total,count(f.visual_hash)::int AS indexed FROM visible v
        LEFT JOIN image_fingerprints f ON f.workspace_id=$1 AND f.asset_id=v."assetId" AND f.visual_version=$4
        WHERE v.category='image' AND v."hiddenAt" IS NULL`,values.slice(0,4))).rows[0];
      return {pairs:pairs.slice(0,100),coverage:indexed,hasMore,nextCursor:hasMore?page.at(-1)?.id:null,
        candidateLimit:500,truncated:candidates.rows.length>500||pairs.length>100,algorithm:visualHashVersion};
    }));
  });
}

