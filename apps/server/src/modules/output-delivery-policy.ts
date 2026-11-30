// Aliases are supplied only by server code, never by request parameters.
export function publicAssetDeliverySql(asset='a') {
  return "COALESCE("+asset+".metadata->>'kind','')<>'generation-output-candidate'"+
    " AND COALESCE("+asset+".metadata->>'artifactRole','final') NOT IN ('candidate','quarantined')"+
    " AND NOT EXISTS(SELECT 1 FROM generation_output_candidates oq_private WHERE oq_private.workspace_id="+asset+".workspace_id AND oq_private.asset_id="+asset+".id)"+
    " AND (NOT (COALESCE("+asset+".metadata->>'outputQualityPolicyVersion','')='1'"+
    " OR EXISTS(SELECT 1 FROM generation_output_candidates oq_scope WHERE oq_scope.workspace_id="+asset+".workspace_id AND oq_scope.published_asset_id="+asset+".id)"+
    " OR EXISTS(SELECT 1 FROM generation_tasks oq_task WHERE oq_task.workspace_id="+asset+".workspace_id AND oq_task.parameters->>'outputQualityPolicyVersion'='1'"+
    " AND (oq_task.id::text="+asset+".metadata->>'generationTaskId' OR oq_task.output_asset_id="+asset+".id"+
    " OR EXISTS(SELECT 1 FROM generation_versions oq_version WHERE oq_version.workspace_id=oq_task.workspace_id AND oq_version.task_id=oq_task.id AND "+asset+".id=ANY(oq_version.output_asset_ids)))))"+
    " OR EXISTS(SELECT 1 FROM generation_output_candidates oq_candidate JOIN generation_quality_reports oq_report ON oq_report.workspace_id=oq_candidate.workspace_id AND oq_report.task_id=oq_candidate.task_id"+
    " WHERE oq_candidate.workspace_id="+asset+".workspace_id AND oq_candidate.published_asset_id="+asset+".id"+
    " AND oq_candidate.decision IN ('qualified','qualified-with-warnings') AND oq_report.stage='output' AND oq_report.policy_version=1"+
    " AND oq_report.decision=oq_candidate.decision AND oq_report.report=oq_candidate.report"+
    " AND oq_report.report->>'candidateId'=oq_candidate.id::text AND oq_report.report->>'binding'=oq_candidate.binding"+
    " AND oq_report.report->>'mediaSha256'=oq_candidate.media_sha256 AND oq_candidate.media_sha256="+asset+".metadata->'mediaValidation'->>'checksum'))";
}
