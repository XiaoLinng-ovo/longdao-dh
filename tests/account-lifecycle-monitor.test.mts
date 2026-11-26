import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lifecycleAlerts } from '../scripts/account-lifecycle-monitor.mts';
test('read-only alerts cover failed cleanup, uncertain mail and unavailable ledger without replaying jobs',()=>{
  assert.deepEqual(lifecycleAlerts({blockers:[],counts:{}},{blockers:[]}),[]);
  assert.deepEqual(lifecycleAlerts({blockers:[],counts:{failedJobs:1,uncertainNotifications:2}},{blockers:['ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE']}),
    ['ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE','ACCOUNT_ALERT_failedJobs','ACCOUNT_ALERT_uncertainNotifications']);
});
