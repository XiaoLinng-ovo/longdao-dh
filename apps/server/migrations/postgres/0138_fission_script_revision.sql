ALTER TABLE fission_batch_operations DROP CONSTRAINT fission_batch_operations_stage_check;
ALTER TABLE fission_batch_operations ADD CONSTRAINT fission_batch_operations_stage_check
  CHECK (stage IN ('prepare','storyboard','generate','retry','create','revise'));
