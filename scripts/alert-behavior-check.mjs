#!/usr/bin/env node

import { advanceAlertState } from '../src/alert_logic.mjs';
import { alertSignalLabel, normalizePersistedAlertSignal } from '../src/alert_engine.mjs';

const failures=[];
function check(cond,msg){if(cond)console.log('[PASS] '+msg);else{failures.push(msg);console.error('[FAIL] '+msg)}}

const base=advanceAlertState(null,'PROBE',{primed:false,selected:true,allowNotify:true,now:1});
check(!base.notify&&base.next.signal==='PROBE','first alert state only establishes baseline');
const left=advanceAlertState(base.next,'HOLD',{primed:true,selected:false,allowNotify:false,now:2});
check(!left.notify&&left.next.signal==='HOLD','unselected state is still persisted');
const reentered=advanceAlertState(left.next,'PROBE',{primed:true,selected:true,allowNotify:true,now:3});
check(reentered.notify,'leaving and re-entering selected tier sends a new alert');
const same=advanceAlertState(reentered.next,'PROBE',{primed:true,selected:true,allowNotify:true,now:4});
check(!same.notify&&same.reason==='same_state','same state never repeats alert');
const pending=advanceAlertState(left.next,'ADD',{primed:true,selected:true,allowNotify:false,now:5});
check(!pending.notify&&pending.next.signal==='ADD','pending action is tracked but not notified');
const risk=advanceAlertState(left.next,'EXIT',{primed:true,selected:true,allowNotify:true,now:6});
check(risk.notify,'executable risk transition remains alertable');
const closedEntry=advanceAlertState(left.next,'PROBE',{primed:true,selected:true,allowNotify:false,now:7});
check(!closedEntry.notify&&closedEntry.next.signal==='PROBE','closed-market entry is recorded but never notified');
const closedSame=advanceAlertState(closedEntry.next,'PROBE',{primed:true,selected:true,allowNotify:true,now:8});
check(!closedSame.notify&&closedSame.reason==='same_state','same signal does not repeat when market later opens');
check(alertSignalLabel('stock','OPEN')==='可试仓'&&alertSignalLabel('stock','CLOSE')==='清仓',
  'stock notification labels do not fall through the ETF/shared action taxonomy');
check(normalizePersistedAlertSignal('stock:NVDA','OPEN')==='OPEN'
  && normalizePersistedAlertSignal('stock:NVDA','CLOSE')==='CLOSE',
  'persisted stock actions retain their stock execution vocabulary after restart');
check(normalizePersistedAlertSignal('etf:1','PROBE')==='PROBE',
  'persisted ETF actions still use the shared ETF taxonomy');

const closeBypass=advanceAlertState({signal:'REDUCE',ts:10},'CLOSE',{primed:true,selected:true,allowNotify:true,now:20,cooldownMs:60000});
check(closeBypass.notify && closeBypass.next.signal==='CLOSE',
  'CLOSE bypasses cooldown so urgent exit transitions notify immediately');
const cdPrev={signal:'OPEN',ts:10};
const cdBlocked=advanceAlertState(cdPrev,'ADD',{primed:true,selected:true,allowNotify:true,now:20,cooldownMs:60000});
check(!cdBlocked.notify && cdBlocked.reason==='cooldown' && cdBlocked.next===cdPrev,
  'cooldown suppression preserves previous alert state');

if(failures.length)process.exit(1);
console.log('[OK] Alert behavior checks passed.');
