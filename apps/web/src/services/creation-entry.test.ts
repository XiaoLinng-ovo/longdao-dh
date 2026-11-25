import {beforeEach,expect,it} from 'vitest';
import {creationEntryRequestKey} from './creation-entry';
beforeEach(()=>sessionStorage.clear());
it('retries the same history entry but creates independent intents for new selections and identities',()=>{
  const first=creationEntryRequestKey('user-a:company-a','entry-1',['source']);
  expect(creationEntryRequestKey('user-a:company-a','entry-1',['source'])).toBe(first);
  expect(creationEntryRequestKey('user-a:company-a','entry-2',['source'])).not.toBe(first);
  expect(creationEntryRequestKey('user-b:company-a','entry-1',['source'])).not.toBe(first);
  expect(creationEntryRequestKey('user-a:company-b','entry-1',['source'])).not.toBe(first);
});
