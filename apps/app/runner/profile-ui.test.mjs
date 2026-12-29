import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {preview} from 'vite';

test('profile preview, editing, late answers, draft, schedule, leads and CSV', {timeout:40000},async()=>{
  const server=await preview({configFile:false,preview:{host:'127.0.0.1',port:0}});
  let browser;
  try {
    browser=await chromium.launch({channel:'chrome',timeout:7000,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    const page=await browser.newPage({viewport:{width:1160,height:880}});
    const url=server.resolvedUrls.local[0];
    await page.route('**/*',route=>route.request().url().startsWith(url)?route.continue():route.abort());
    page.setDefaultTimeout(3200);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const sample=process.env.PROFILE_SAMPLE;
    const read=file=>JSON.parse(readFileSync(sample+'/'+file+'.json'));
    const previewSample=sample?read('preview'):{
      profile:{version:1,industry:'装修',description:'找设计师，排除买单品',minimum:60,clarity:40},
      missing:['scope','action','exclude'],advice:'主营设计还是整装？'
    };
    const previewData={searchTerms:['装修'],...previewSample};
    const result=sample?read('results'):{
      texts:['我家新房想找设计师，怎么预约？','装修下来多少钱？'],
      decisions:[{index:1,score:3,fit:{version:1,total:100,minimum:60,object:30,project:30,action:40,evidence:'怎么预约'}},
        {index:2,score:3,fit:{version:1,total:60,minimum:60,object:30,project:0,action:30,evidence:'多少钱'}}]
    };
    await page.addInitScript(({previewData,result})=>{
      window.isTauri=true;
      window.actions=[];
      window.calls=[];
      window.resolvePreview=[];
      const account={id:'a',name:'演示账号',platform:'douyin',state:'ok',handle:'test',remark:'',color:0,today:0,cap:5,verified:Date.now()};
      const base={account:'a',task:1,at:Date.now(),mode:'keyword',entry:'装修',source:'https://example.com/video/1'};
      const leads=result.decisions.filter(d=>d.fit).map(d=>({...base,id:d.index,name:'样例 '+d.index,comment:result.texts[d.index-1],
        detail:{...d,scenario:d.scenario?'询问装修价格':'',title:'小房子全屋改造分享'}}));
      leads.push({...base,id:99,name:'历史线索',comment:'旧记录',detail:{title:'旧作品',score:2}});
      window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},invoke:async(cmd,args)=>{
        if(cmd==='software_session')return {username:'test',sessionId:'local'};
	if(cmd==='snapshot')return {accounts:[account],tasks:[],leads,runs:[],schedules:[],settings:{windows:1},draft:window.savedDraft};
	if(cmd==='workspace_action'){
	  window.actions.push(args.action);
	  if(args.action.op==='draft')window.savedDraft=args.action.form;
	  return;
	}
        if(cmd==='preview_profile'&&args.sessionId==='local'){
	  const first=!window.calls.length;
	  window.calls.push(args.target);
	  if(window.delay)await new Promise(resolve=>window.resolvePreview.push(resolve));
	  if(window.fail)throw Error('预览失败');
	  const response=structuredClone(previewData);
	  if(first)response.profile.description='旧描述的筛选标准';
	  return response;
        }
        throw Error(cmd);
      }};
    },{previewData,result});
    const shot=async name=>{
      if(process.env.PROFILE_SHOTS)await page.screenshot({path:process.env.PROFILE_SHOTS+'/'+name+'.png'});
    };
    const dialog=page.getByRole('dialog');
    const button=name=>page.getByRole('button',{name,exact:true});
    const click=name=>button(name).click();
    await page.goto(url+'#/tasks?new=1');
    assert.deepEqual(errors,[]);
    const target=dialog.getByLabel('你想找什么样的客户？');
    const searchTerm=dialog.getByLabel('搜索词 1',{exact:true});
    const optimize='查看筛选标准';
    const pending='正在整理筛选标准…';
    await click(optimize);
    await dialog.getByText('请填写你想找的客户。',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls),[]);
    await page.evaluate(()=>window.delay=true);
    await target.fill('我想找有装修需求的业主。');
    await click(optimize);
    await page.waitForFunction(()=>window.resolvePreview.length===1);
    assert.ok(await button(pending).isDisabled());
    await target.fill('寻找准备装修的客户');
    const panel=page.getByRole('region',{name:'筛选标准'});
    await dialog.getByRole('status').getByText(pending,{exact:true}).waitFor();
    assert.equal(await panel.count(),0);
    assert.deepEqual(await page.evaluate(()=>window.calls),['我想找有装修需求的业主。']);
    await page.evaluate(()=>window.resolvePreview[0]());
    await page.waitForFunction(()=>window.resolvePreview.length===2);
    assert.ok(await button(pending).isDisabled());
    assert.equal(await panel.count(),0);
    await page.evaluate(()=>{window.delay=false;window.resolvePreview[1]()});
    await panel.waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls),['我想找有装修需求的业主。','寻找准备装修的客户']);
    await panel.getByText(previewData.profile.description,{exact:true}).waitFor();
    assert.equal(await searchTerm.inputValue(),previewData.searchTerms[0]);
    const details=panel.locator('details');
    const scoringSummary=details.locator('summary').filter({hasText:'查看建议和评分说明'});
    await scoringSummary.click();
    await details.getByText(`原描述清晰度 ${previewData.profile.clarity} / 100。业务对象 30 分 · 本人项目 30 分 · 行动 40 分。`,{exact:true}).waitFor();
    await shot('profile-preview');
    await click('修改');
    await click('精准 70');
    await click('完成');
    await panel.getByText('精准 · 最低 70 分').waitFor();
    await click('修改');
    await click('自定义');
    const custom=page.getByLabel('自定义最低匹配分');
    await custom.fill('101');
    assert.ok(await button('完成').isDisabled());
    await custom.fill('75');
    await page.getByLabel('想找 / 排除').fill('只看找设计师的人');
    await click('完成');
    assert.equal(await page.evaluate(()=>window.calls.length),2);
    if(!await details.evaluate(element=>element.open))await scoringSummary.click();
    const expectPreviewError=async()=>{
      await page.getByText('未取得 AI 分析结果，原描述已保留。本次可能已计费，请核对用量后再试。',{exact:true}).waitFor();
      assert.equal(await page.getByText(/预览失败/).count(),0,'不应显示原始预览错误');
    };
    await page.evaluate(()=>window.fail=true);
    await click('重新整理');
    await expectPreviewError();
    await click('重试');
    await expectPreviewError();
    await panel.getByText('自定义 · 最低 75 分').waitFor();
    await click('确认并保存草稿');
    await page.waitForFunction(()=>window.actions.length>0);
    const saved=await page.evaluate(()=>window.actions[0]);
    assert.equal(saved.op,'draft');
    assert.equal(saved.form.ai.profile.minimum,75);
    assert.equal(saved.form.ai.profile.description,'只看找设计师的人');
    assert.equal(saved.form.ai.target,'寻找准备装修的客户');
    assert.deepEqual(saved.form.searchTerms,previewData.searchTerms);
    assert.equal(saved.form.words,'');
    await page.getByRole('dialog').waitFor({state:'hidden'});
    await click('新建任务');
    assert.equal(await target.inputValue(),'');
    assert.equal(await searchTerm.inputValue(),'');
    assert.equal(await panel.count(),0);
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await click('继续草稿');
    await dialog.getByRole('heading',{name:'继续编辑任务草稿'}).waitFor();
    assert.equal(await target.inputValue(),saved.form.ai.target);
    assert.equal(await searchTerm.inputValue(),saved.form.source);
    await panel.getByText('自定义 · 最低 75 分').waitFor();
    await target.fill('找有装修意愿的人');
    await click(optimize);
    await expectPreviewError();
    await click('按原描述筛选');
    assert.equal(await target.inputValue(),'找有装修意愿的人');
    await page.getByText('按原描述筛选，不使用整理后的画像或最低分。').waitFor();
    await page.evaluate(()=>window.fail=false);
    await click('整理筛选标准');
    await panel.waitFor();
    await click('确认并转为定时');
    await page.getByRole('region',{name:'筛选标准',exact:true}).getByText(new RegExp(`最低 ${previewData.profile.minimum} 分`)).waitFor();
    await target.fill('改成找学员');
    await page.getByText(/旧的筛选标准已作废/).waitFor();
    assert.equal(await button('保存定时任务').count(),0);
    await page.goto(url+'#/leads');
    const summary=page.getByRole('group',{name:'线索汇总'});
    await summary.getByText('按 2 位有分客户计算').waitFor();
    await summary.getByText('80',{exact:true}).waitFor();
    await page.getByRole('link',{name:'查看全部客户'}).click();
    const customerList=page.getByRole('table',{name:'客户列表'});
    await customerList.getByText('历史线索',{exact:true}).waitFor();
    const scoredLead=customerList.getByRole('row').filter({has:page.getByTitle('匹配 100 分',{exact:true})});
    await scoredLead.getByRole('link').click();
    const leadDetail=page.getByRole('dialog',{name:'客户详情'});
    await leadDetail.getByTitle('匹配 100 分',{exact:true}).waitFor();
    await leadDetail.getByRole('group',{name:'评分分项'}).waitFor();
    await leadDetail.getByRole('progressbar',{name:'业务对象'}).waitFor();
    await leadDetail.getByRole('button',{name:'关闭详情'}).click();
    await shot('profile-leads');
    await page.getByLabel('最低匹配分').fill('70');
    await customerList.getByText('历史线索',{exact:true}).waitFor({state:'detached'});
    assert.equal(await customerList.getByTitle('匹配 60 分',{exact:true}).count(),0);
    const download=page.waitForEvent('download');
    await click('导出表格');
    const csv=readFileSync(await (await download).path(),'utf8');
    assert.match(csv,/匹配依据/);
    assert.match(csv,/"100","30","30","40"/);
    assert.doesNotMatch(csv,/历史线索/);
    assert.deepEqual(errors,[]);
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
});
