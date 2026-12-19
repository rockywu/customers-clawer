import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analysisInput,checkFit,redact} from './dist/profile.js';
import {request} from './dist/semantic.js';

const profile={version:1,industry:'培训',description:'问学费 @名字',minimum:60,clarity:40};
const fit={version:1,minimum:60,object:30,project:0,action:30,total:60,evidence:'学费'};
test('only confirmed profiles extend analysis, change its fingerprint and redact identifiers',()=>{
  const input={version:4,comments:[]};
  assert.equal(analysisInput(input),input);
  const body=analysisInput(input,profile);
  assert.equal(body.profile.description,'问学费 [已隐去]');
  assert.equal(redact('13800000000 a@b.example https://example.com'),'[已隐去] [已隐去] [已隐去]');
  assert.equal(profile.description,'问学费 @名字');
  const digest=p=>request('analyze',analysisInput(input,p),'fixed').probe.digest;
  assert.notEqual(digest(profile),digest({...profile,minimum:70}));
  assert.notEqual(digest(),digest(profile));
});
test('save requires the same profile threshold, exact scores and a real quote',()=>{
  const check=(f,p=profile)=>checkFit(p,f,'请问学费多少？');
  check(fit);
  checkFit(undefined,undefined,'旧评论');
  assert.throws(()=>checkFit(undefined,fit,'学费'),/AI_INVALID/);
  assert.throws(()=>check(undefined),/AI_INVALID/);
  for(const diff of [{minimum:30},{object:0,project:30},{total:99},{project:20,total:80},
    {action:15,total:45},{evidence:'价格'},{evidence:''},{version:2}])
    assert.throws(()=>check({...fit,...diff}),/AI_INVALID/);
  assert.throws(()=>checkFit(profile,{...fit,evidence:'[已隐去]'},'[已隐去]'),/AI_INVALID/);
});
