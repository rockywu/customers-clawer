import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

test('task details use the run configuration, clone without sending and confirm only changed releases', {timeout:35000}, async () => {
  const server = await preview({configFile:false,preview:{host:'127.0.0.1',port:0}});
  let browser;
  try {
    browser = await chromium.launch({channel:'chrome',timeout:7000,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    const page = await browser.newPage({viewport:{width:1060,height:740},colorScheme:'dark'});
    page.setDefaultTimeout(3500);
    const baseUrl = server.resolvedUrls.local[0];
    await page.route('**/*',route=>route.request().url().startsWith(baseUrl)?route.continue():route.abort());
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.isTauri = true;
      window.actions = [];
      const account = {id:'a',name:'演示账号',platform:'douyin',state:'ok',verified:Date.now(),color:1,cap:50,today:2};
      const ai = {target:'想报名普拉提课程的学员',goal:'了解上课时间',keywords:'体验课',forbidden:'保证',
        strict:true,send:true,rules:[
          {condition:'咨询了解',fixed:false,goal:'询问练习基础',examples:'之前练习过吗？'},
          {condition:'有意愿报名',fixed:true,goal:'',examples:'周末想来试课吗？'}
        ]};
      const config = {ai,keywords:['体验','课程'],channel:'comment_reply',perVideo:1,autoSearch:null,requestedTarget:null};
      const task = {id:15,account:'a',mode:'keyword',source:'塑型',state:'done',stage:'已完成',scriptVersion:5,
        saved:2,reads:10,target:2,created:Date.now(),config};
      const interrupted = {...task,id:14,state:'failed',stage:'采集中断',target:5,resumable:true,workflowVersion:'1.0.0',
        config:{...config,autoSearch:true,requestedTarget:10,channel:'manual',ai:{...ai,send:false,
          profile:{industry:'健身',version:1,minimum:70,clarity:80,description:'明确咨询课费'}}}};
      const old = {...task,id:5,state:'failed',stage:'已中断',account:'old',config:{...config,ai:null,channel:'manual'}};
      const leads = ['draft','verified'].map((delivery,index)=>({
        id:index+1,task:15,account:'a',at:Date.now(),name:'示例学员 '+(index+1),comment:['如何配合呼吸？','我想预约试听'][index],
        detail:{score:2+index,scenario:ai.rules[index].condition,draft:ai.rules[index].examples,delivery,channel:'comment_reply',
          contentId:'same-video',receipt:index?'verified-receipt':''}
      }));
      window.__TAURI_INTERNALS__ = {
        metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
        invoke:async(cmd,args) => {
          if (cmd==='software_session') return {username:'demo',sessionId:'local'};
          if (cmd==='snapshot') return {accounts:[account,{...account,id:'old',removed:true}],tasks:[task,interrupted,old],
            schedules:[],runs:[],settings:{windows:1},leads:[...leads,...leads.map(l=>({...l,id:l.id+2,task:14,detail:{}}))],
            draft:{source:'另一个草稿',accounts:[],channel:'manual'}};
          if (cmd==='preview_profile') return {searchTerms:['塑型'],
            profile:{industry:'健身',version:1,minimum:60,clarity:80,description:'有意愿练习'},missing:[],advice:''};
          if (cmd!=='workspace_action') throw Error(cmd);
          window.actions.push(args.action);
          if (args.action.op==='restart_task' && !args.action.confirmed) return {replacement:'b'.repeat(64),remaining:3};
          return {tasks:[15],failures:[]};
        }
      };
    });
    const url = baseUrl+'#/tasks';
    const dialog = page.getByRole('dialog');
    const detail = page.getByRole('article', { name: '任务详情' });
    const detailButton = name => detail.getByRole('button',{name,exact:true});
    const button = name => dialog.getByRole('button',{name,exact:true});
    const click = name => button(name).click();
    const expand = async () => {
      const panel = detail.locator('#task-settings');
      if (!(await panel.isVisible())) await detail.getByText('实际生效的筛选标准', { exact: true }).click();
      await panel.waitFor();
    };
    const shot = async name => {
      if (process.env.TASK_SHOTS) {
        await page.evaluate(async()=>Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations===1).map(a=>a.finished)));
        await page.screenshot({path:process.env.TASK_SHOTS+'/'+name+'.png'});
      }
    };
    await page.goto(url);
    assert.deepEqual(errors,[]);
    await page.getByText('#15',{exact:true}).click();
    await page.waitForURL('**/#/tasks/15');
    await detail.waitFor();
    assert.match(await detail.innerText(),/每个作品最多 1 人/);
    assert.match(await detail.innerText(),/已发送 1 · 草稿 1/);
    assert.match(await detail.innerText(),/该作品已达到本次发送上限/);
    await detail.locator('#task-settings').waitFor({ state: 'hidden' });
    await shot('results');
    await expand();
    const details = detail.locator('#task-settings');
    assert.doesNotMatch(await details.innerText(), /评论关键词|体验、课程/);
    for (const value of ['想报名普拉提课程的学员','了解上课时间','体验课','保证','询问练习基础','固定话术','周末想来试课吗？'])
      assert.ok((await details.innerText()).includes(value),value);
    await detail.getByText('脚本版本', { exact: true }).click();
    await detail.locator('#task-script').getByText('v5', { exact: true }).waitFor();
    await shot('settings');
    await detailButton('克隆任务').click();
    await page.getByText('克隆任务 #15').waitFor();
    await page.reload();
    await page.getByText('克隆任务 #15').waitFor();
    await page.goBack();
    await detail.waitFor();
    await dialog.waitFor({ state: 'hidden' });
    await page.goForward();
    await page.getByText('克隆任务 #15').waitFor();
    await dialog.getByText('生成评论草稿，不发送').waitFor();
    await click('更改');
    assert.equal(await button('自动发送').getAttribute('aria-pressed'),'false');
    assert.equal(await button('回复原评论').getAttribute('aria-pressed'),'true');
    await dialog.getByLabel('你想找什么样的客户？').fill('改写目标');
    assert.deepEqual(await page.evaluate(()=>window.actions),[]);
    await click('查看筛选标准');
    await dialog.getByRole('region',{name:'筛选标准'}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.actions),[]);
    await click('确认筛选标准并开始获客');
    await page.waitForURL('**/#/tasks/15');
    await detail.waitFor();
    const start = await page.evaluate(()=>window.actions[0]);
    assert.equal(start.op,'start');
    assert.deepEqual(start.form.accounts,['a']);
    assert.equal(start.form.source,'塑型');
    assert.deepEqual(start.form.searchTerms,['塑型']);
    assert.equal(start.form.words,'');
    assert.equal(start.form.ai.keywords,'体验课');
    assert.equal(start.form.ai.send,false);
    assert.equal(start.form.ai.strict,true);
    assert.equal(start.form.ai.rules[1].fixed,true);
    assert.equal(start.form.ai.target,'改写目标');
    assert.equal(start.form.target,2);
    await expand();
    assert.match(await details.innerText(),/想报名普拉提课程的学员/);
    await page.goto(url+'/14');
    await detailButton('继续任务').waitFor();
    await expand();
    assert.match(await details.innerText(),/设置 10 人/);
    assert.match(await details.innerText(),/明确咨询课费/);
    assert.match(await details.innerText(),/塑型（AI 自动生成）/);
    await detailButton('克隆任务').click();
    await page.getByText('克隆任务 #14').waitFor();
    assert.equal(await dialog.getByLabel('搜索词 1',{exact:true}).inputValue(),'塑型');
    assert.equal(await dialog.getByLabel('搜索词 2',{exact:true}).count(),0);
    assert.equal(await dialog.getByLabel('每个账号的目标线索数').inputValue(),'10');
    await dialog.getByRole('region',{name:'筛选标准'}).getByText('精准 · 最低 70 分').waitFor();
    await page.goto(url+'/14');
    await detailButton('继续任务').click();
    await detailButton('确认换版继续').waitFor();
    assert.match(await detail.innerText(),/剩余 3 人/);
    await shot('changed');
    await detailButton('取消').click();
    await detailButton('继续任务').click();
    await detailButton('确认换版继续').click();
    await page.waitForURL('**/#/tasks/15');
    assert.deepEqual(await page.evaluate(()=>window.actions.map(a=>a.confirmed??null)),[null,null,null,'b'.repeat(64)]);
    await page.goto(url+'/5');
    await page.getByRole('heading', { name: '任务 #5', exact: true }).waitFor();
    await detail.waitFor();
    await detail.getByText('还没有找到客户', { exact: true }).waitFor();
    assert.equal(await detail.locator('.radar-point').count(), 0);
    assert.equal(await detailButton('继续任务').count(),0);
    await detailButton('克隆任务').click();
    await page.getByText('克隆任务 #5').waitFor();
    assert.equal(await dialog.getByLabel('你想找什么样的客户？').inputValue(), '');
    await button('查看筛选标准').click();
    await dialog.getByText('请填写你想找的客户。', {exact:true}).waitFor();
    assert.equal(await button('开始获客').count(), 0);
    assert.deepEqual(errors,[]);
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
});
