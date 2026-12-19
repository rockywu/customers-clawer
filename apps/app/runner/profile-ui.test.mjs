import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {preview} from 'vite';

test('profile preview, editing, late answers, draft, schedule, leads and CSV', {timeout:40000},async()=>{
  const server=await preview({configFile:false,preview:{host:'127.0.0.1',port:0}});
  let browser;
  try {
    browser=await chromium.launch({channel:'chrome',timeout:7000});
    const page=await browser.newPage({viewport:{width:1160,height:880}});
    page.setDefaultTimeout(3200);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const sample=process.env.PROFILE_SAMPLE;
    const read=file=>JSON.parse(readFileSync(sample+'/'+file+'.json'));
    const previewData=sample?read('preview'):{
      profile:{version:1,industry:'装修',description:'找设计师，排除买单品',minimum:60,clarity:40},
      missing:['scope','action','exclude'],advice:'主营设计还是整装？'
    };
    const result=sample?read('results'):{
      texts:['我家新房想找设计师，怎么预约？','装修下来多少钱？'],
      decisions:[{index:1,score:3,fit:{version:1,total:100,minimum:60,object:30,project:30,action:40,evidence:'怎么预约'}},
        {index:2,score:3,fit:{version:1,total:60,minimum:60,object:30,project:0,action:30,evidence:'多少钱'}}]
    };
    await page.addInitScript(({previewData,result})=>{
      window.isTauri=true;
      window.actions=[];
      window.calls=0;
      const account={id:'a',name:'演示账号',platform:'douyin',state:'ok',handle:'test',remark:'',color:0,today:0,cap:5,verified:Date.now()};
      const base={account:'a',task:1,at:Date.now(),mode:'keyword',entry:'装修',source:'https://example.com/video/1'};
      const leads=result.decisions.filter(d=>d.fit).map(d=>({...base,id:d.index,name:'样例 '+d.index,comment:result.texts[d.index-1],
        detail:{...d,scenario:d.scenario?'询问装修价格':'',title:'小房子全屋改造分享'}}));
      leads.push({...base,id:99,name:'历史线索',comment:'旧记录',detail:{title:'旧作品',score:2}});
      window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
        if(cmd==='software_session')return {username:'test',sessionId:'local'};
        if(cmd==='snapshot')return {accounts:[account],tasks:[],leads,runs:[],schedules:[],settings:{windows:1}};
        if(cmd==='workspace_action')return window.actions.push(args.action);
        if(cmd==='preview_profile'&&args.sessionId==='local'){
          window.calls++;
          if(window.delay)await new Promise(r=>window.resolvePreview=r);
          if(window.fail)throw Error('预览失败');
          return structuredClone(previewData);
        }
        throw Error(cmd);
      }};
    },{previewData,result});
    const shot=async name=>{
      if(process.env.PROFILE_SHOTS)await page.screenshot({path:process.env.PROFILE_SHOTS+'/'+name+'.png'});
    };
    const url=server.resolvedUrls.local[0];
    const button=name=>page.getByRole('button',{name,exact:true});
    const click=name=>button(name).click();
    await page.goto(url+'#/tasks?new=1');
    await page.getByLabel('用 AI 筛选目标客户').check();
    const target=page.getByPlaceholder(/想报名短视频/);
    const optimize='AI 优化客户画像';
    assert.ok(await button(optimize).isDisabled());
    await target.fill('我想找有装修需求的业主。');
    assert.equal(await page.evaluate(()=>window.calls),0);
    await click(optimize);
    const panel=page.getByRole('region',{name:'客户画像预览'});
    await panel.waitFor();
    assert.match(await panel.innerText(),/40 \/ 100/);
    await shot('profile-preview');
    await panel.getByRole('button',{name:'取消',exact:true}).click();
    await page.evaluate(()=>window.delay=true);
    await click(optimize);
    await page.waitForFunction(()=>!!window.resolvePreview);
    await target.fill('寻找准备装修的客户');
    await page.evaluate(()=>{window.delay=false;window.resolvePreview()});
    await button(optimize).waitFor();
    assert.equal(await panel.count(),0);
    await click(optimize);
    await click('精准 70');
    await click('应用画像');
    await click('移除画像');
    await click(optimize);
    await page.getByLabel('自定义').fill('101');
    assert.ok(await button('应用画像').isDisabled());
    await page.getByLabel('自定义').fill('75');
    await page.getByLabel('筛选画像').fill('只看找设计师的人');
    await click('应用画像');
    await page.evaluate(()=>window.fail=true);
    await click(optimize);
    await page.getByText(/预览失败/).waitFor();
    await page.getByText(/匹配分 ≥ 75/).waitFor();
    await click('保存草稿');
    await page.waitForFunction(()=>window.actions.length>0);
    const saved=await page.evaluate(()=>window.actions[0]);
    assert.equal(saved.op,'draft');
    assert.equal(saved.form.ai.profile.minimum,75);
    assert.equal(saved.form.ai.profile.description,'只看找设计师的人');
    assert.equal(saved.form.ai.target,'寻找准备装修的客户');
    await page.getByRole('dialog').waitFor({state:'hidden'});
    await page.goto(url+'#/tasks?new=1');
    if(!await page.getByLabel('用 AI 筛选目标客户').isChecked())await page.getByLabel('用 AI 筛选目标客户').check();
    await target.fill('找有装修意愿的人');
    await page.evaluate(()=>window.fail=false);
    await click(optimize);
    await click('应用画像');
    await click('改为定时执行');
    await page.getByText(/匹配分 ≥ 60/).waitFor();
    await target.fill('改成找学员');
    assert.equal(await button('编辑画像').count(),0);
    await page.goto(url+'#/leads');
    await page.getByText('历史线索').waitFor();
    await page.getByText(/匹配 100 分/).first().waitFor();
    await shot('profile-leads');
    await page.getByLabel('最低匹配分').fill('70');
    assert.equal(await page.getByText('历史线索').count(),0);
    assert.equal(await page.getByText(/匹配 60 分/).count(),0);
    const download=page.waitForEvent('download');
    await click('导出表格');
    const csv=readFileSync(await (await download).path(),'utf8');
    assert.match(csv,/匹配依据/);
    assert.match(csv,/"100","30","30","40"/);
    assert.doesNotMatch(csv,/历史线索/);
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    await server.close();
  }
});
