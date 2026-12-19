import test from 'node:test';
import assert from 'node:assert/strict';
import {recheckSearch} from './dist/search-recheck.js';

// Advance only the deadline clock. Production always uses its full five-minute
// verification budget and still requires the exact existing result checks.
test('preflight records the final unmet result condition', async () => {
  for (const [count,visible,expected] of [
    [0,false,'RECHECK_RESULTS_MISSING'],
    [2,true,'RECHECK_RESULTS_AMBIGUOUS'],
    [1,false,'RECHECK_RESULTS_HIDDEN'],
  ]) {
    let entered=false, observed=false, now=0;
    const original=Date.now;
    Date.now=()=>now;
    const page={
      url:()=> 'https://www.douyin.com/user/self',
      isClosed:()=>false,
      locator(selector) {
        if (selector==='#search-result-container') return {
          count:async()=>{observed=true;now=300001;return count},isVisible:async()=>visible,
        };
        return {
          filter(){return this},count:async()=>1,isEditable:async()=>true,
          evaluate:async()=>true,fill:async()=>{},inputValue:async()=>'test',
          press:async()=>{entered=true},isVisible:async()=>true,
        };
      },
    };
    const guard={observe:async()=>({present:false,revision:0}),state:()=>({present:false,revision:0}),dispose:async()=>{}};
    try {
      await assert.rejects(recheckSearch(page,'test',new AbortController().signal,()=>{},'input',guard),new RegExp(expected));
      assert.ok(entered && observed);
    } finally {Date.now=original}
  }
});
