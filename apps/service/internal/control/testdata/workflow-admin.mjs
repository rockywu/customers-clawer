import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';

const {chromium} = createRequire(new URL('../../../../app/package.json',import.meta.url))('playwright');
const {url,token,candidate} = JSON.parse(readFileSync(0,'utf8'));
const browser = await chromium.launch({channel:'chrome',headless:true,timeout:10000});
const timer = setTimeout(()=>browser.close(),25000);
try {
  const page = await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1280,height:800}});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url+'/admin/');
  await page.fill('#token',token);
  await page.locator('#signin button').click();
  await page.getByRole('button',{name:'脚本库',exact:true}).click();
  const panel = page.locator('#workflow-panel');
  await panel.getByRole('heading',{name:'JSON 脚本'}).waitFor();
  await panel.locator('input[type=file]').setInputFiles({
    name:'candidate.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(candidate)),
  });
  await panel.getByRole('button',{name:'上传候选',exact:true}).click();
  await panel.getByText('已上传 '+candidate.revision+'，候选尚未生效。',{exact:true}).waitFor();
  const version = panel.locator('#workflow-list .tools').filter({hasText:candidate.sha256});
  page.once('dialog',d=>d.accept());
  await version.getByRole('button',{name:'设为生效',exact:true}).click();
  await version.getByText('当前生效',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
} finally {
  clearTimeout(timer);
  await browser.close();
}
