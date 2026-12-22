import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {preview} from 'vite';

// Exercise the packaged web view with a local IPC fixture. No platform,
// credentials or model are involved in this interaction test.
test('waiting opens the task, checks without paying, and requires a separate billing decision', {timeout:25000},async()=>{
  const server=await preview({configFile:false,preview:{host:'127.0.0.1',port:0}});
  let browser;
  try {
    browser=await chromium.launch({channel:'chrome',timeout:7000});
    const page=await browser.newPage({viewport:{width:1060,height:740}});
    page.setDefaultTimeout(3500);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
      window.isTauri=true;
      window.actions=[];
      const account={id:'a',name:'测试',platform:'douyin',state:'running',handle:'test',remark:'',color:0,today:0,cap:5,verified:Date.now()};
      const task={id:11,account:'a',mode:'keyword',source:'课程',state:'running',stage:'等待 AI 服务',
        saved:0,reads:10,target:1,created:Date.now(),workflowNode:'identify'};
      const wait={op:'识别客户',waits:2,code:'AI_MISSING',reason:'未找到原请求回执',allowNew:true,receiptOnly:true};
      window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
        if(cmd==='software_session')return {username:'test',sessionId:'local'};
        if(cmd==='snapshot')return {accounts:[account],tasks:[{...task,aiWait:{...wait,event:'event-'+window.actions.length}}],
          leads:[],runs:[],schedules:[],settings:{windows:1}};
        if(cmd==='workspace_action')window.actions.push(args.action);
        else if(cmd==='stop')window.actions.push({op:'stop',id:args.id});
        else throw Error(cmd);
      }};
    });
    await page.goto(server.resolvedUrls.local[0]);
    const dialog=page.getByRole('article',{name:'任务详情'});
    await dialog.getByRole('alert').waitFor();
    assert.match(await dialog.innerText(),/需要处理 AI 异常 · 识别客户/);
    const click=name=>dialog.getByRole('button',{name,exact:true}).click();
    await click('核对原请求');
    await click('重新调用 AI');
    assert.equal(await page.evaluate(()=>window.actions.length),1);
    await click('确认承担可能的重复费用并重新调用');
    await click('停止任务');
    assert.deepEqual(await page.evaluate(()=>window.actions),[
      {op:'continue_ai',id:11,event:'event-0',retry:false},
      {op:'continue_ai',id:11,event:'event-1',retry:true},
      {op:'stop',id:11}
    ]);
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    await server.close();
  }
});
