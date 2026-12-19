import {EventEmitter} from 'node:events';
import {expect, test, vi} from 'vitest';
import {collectChain} from '../src/collect-chain.js';
import type {ChainDefinition, ChainRuntime} from '../src/types.js';

vi.mock('../src/interaction.js',()=>({
  pauseInteraction:async()=>{}, pauseCollectionInteraction:async()=>{},
}));

function run(fault:string, events:string[]) {
  const page=Object.assign(new EventEmitter(),{
    url:()=> 'https://www.douyin.com/search/demo',
    locator:(selector:string)=>({
      count:async()=>selector==='cards'?4:1,
      nth:(index:number)=>({index,innerText:async()=>'video'}),
      fill:async()=>{},inputValue:async()=>fault==='changed'?'changed':'demo',
    }),
  });
  let time=0;
  const runtime={page,signal:new AbortController().signal,remaining:()=>30000,
    activeNow:()=>time+=6000,check:async()=>{}} as unknown as ChainRuntime;
  const chain={
    platform:'douyin',id:'douyin.keyword',mode:'keyword',search:'search',cards:'cards',
    submitSearch:async()=>{},confirmSearch:async()=>true,
    cardSource:async(card:{index:number})=>'https://www.douyin.com/video/'+(card.index+1),
    item:(url:string)=>url.match(/video\/(\d+)/)?.[1],
    openItem:async(_:unknown,_url:string,item:string)=>{
      events.push('open'+item);
      if (item==='2' && fault!=='persistent') throw Error('NEXT_WORK');
      if (fault==='changed' || fault==='open') throw Error('PLATFORM_ITEM_OPEN_TIMEOUT');
      if (fault==='verification') throw Error('PLATFORM_VERIFICATION_REQUIRED');
      return async()=>{
        events.push('restore'+item);
        if(fault==='restore')throw Error('PLATFORM_ITEM_RESTORE_TIMEOUT');
      };
    },
    commentPagination:{endpoint:'/comments',scroll:async()=>{events.push('scroll');return false;}},
  } as unknown as ChainDefinition;
  return collectChain(chain,runtime,'demo',{
    untilTarget:true,target:1,actions:0,scans:0,selectBatch:async()=>[],
    skippedWork:(reason)=>events.push(reason),
  },{items:[],confirmed:0,scanned:0,events:[]},async()=>{throw Error('unexpected submission');},async()=>{});
}
test('stalled comments are retried, then restored before the next work',async()=>{
  const events:string[]=[];
  await expect(run('comments',events)).rejects.toThrow('NEXT_WORK');
  expect(events).toEqual(['open1','scroll','scroll','scroll','restore1','PLATFORM_COMMENT_UNCONFIRMED','open2']);
});
test('an open timeout can only skip from the original search list',async()=>{
  const events:string[]=[];
  await expect(run('open',events)).rejects.toThrow('NEXT_WORK');
  expect(events).toEqual(['open1','PLATFORM_ITEM_OPEN_TIMEOUT','open2']);
});
test.each([['restore','PLATFORM_ITEM_RESTORE_TIMEOUT'],['verification','PLATFORM_VERIFICATION_REQUIRED'],['changed','PLATFORM_ITEM_OPEN_TIMEOUT']])('does not skip %s',async(fault,code)=>{
  const events:string[]=[];
  await expect(run(fault,events)).rejects.toThrow(code);
  expect(events).not.toContain('open2');
});
test('three consecutive unreadable works stop the task',async()=>{
  const events:string[]=[];
  await expect(run('persistent',events)).rejects.toThrow('PLATFORM_COLLECTION_COMMENTS_UNCONFIRMED');
  expect(events.filter(x=>x.startsWith('open'))).toEqual(['open1','open2','open3']);
});
