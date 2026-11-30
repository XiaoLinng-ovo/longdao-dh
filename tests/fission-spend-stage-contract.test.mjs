import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fissionSpendStages as runtime} from '../apps/server/src/modules/fission-spend-commitments.ts';
import {fissionSpendStages as admission} from '../scripts/fission-quality-admission.mjs';
import {supplierReconciliationStages as reconciliation} from '../scripts/lib/fission-supplier-reconciliation.mts';

test('runtime, offline invoice reconciliation and release admission cover the same twelve spend stages',()=>{
  const expected=['reference-asr','reference-ocr','reference-lookup','reference-review','reference-visual','reference-narrative','concept','script','audit','video','speech','output-review'];
  for(const stages of [runtime,admission,reconciliation]){
    assert.equal(new Set(stages).size,stages.length);
    assert.deepEqual([...stages].sort(),[...expected].sort());
  }
});
