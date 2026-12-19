<script setup lang="ts">
import { onUnmounted, ref, shallowRef } from 'vue';
import { executeWorkflow, parseWorkflow } from '../../runner/workflow.mjs';
import { exampleInputs, exampleWorks, fixtureWorkflow } from '../../runner/workflow-fixture.mjs';
import template from '../../../../docs/workflow/examples/douyin.keyword.json?raw';

const emit = defineEmits<{ close: [] }>();
const source = ref(template);
const inputs = ref(JSON.stringify(exampleInputs,null,2));
const rows = ref(JSON.stringify(exampleWorks,null,2));
const errors = ref('');
const status = ref('');
const breakpoints = ref('');
const failure = ref('');
const activeNode = ref('');
const log = shallowRef<unknown[]>([]);
const values = shallowRef<Record<string,unknown>>({});
const running = ref(false);
const modelResult = shallowRef<unknown>(null);
const modelOp = ref('analyze');
const modelRunning = ref(false);
let model: AbortController | undefined;
let mode: 'run'|'step' = 'run';
let current: AbortController | undefined;
let advance: (() => void) | undefined;
const maxEvents = 120;

function validate() {
  return parseWorkflow(source.value);
}
function check() {
  try {
    const plan = validate();
    status.value = `通过校验 · ${plan.nodes.size} 个节点 · ${plan.doc.version}`;
    errors.value = '';
  } catch (error) {
    errors.value = String(error);
  }
}
async function openFile(event: Event) {
  const element = event.currentTarget as HTMLInputElement;
  const file = element.files?.[0];
  if (!file) return;
  try {
    if (file.size > 512*1024) throw Error('文件超过 512 KiB。');
    source.value = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
    check();
  } catch (error) {
    errors.value = String(error);
  } finally {
    element.value = '';
  }
}
function save() {
  try {
    const plan = validate();
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([source.value],{type:'application/json'}));
    link.href = url;
    link.download = `${plan.doc.id}.${plan.doc.version}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),1000);
    status.value = '已提交文件下载。';
    errors.value = '';
  } catch (error) {
    errors.value = String(error);
  }
}
function stop() {
  current?.abort(Error('STOP'));
  advance?.();
}
async function play(next: 'run'|'step') {
  mode = next;
  if (running.value) {
    advance?.();
    return;
  }
  const controller = new AbortController();
  current = controller;
  const signal = controller.signal;
  errors.value = '';
  status.value = '';
  values.value = {};
  log.value = [];
  running.value = true;
  try {
    const plan = validate();
    const parameters = JSON.parse(inputs.value);
    const scenarios = JSON.parse(rows.value);
    const sample = fixtureWorkflow(parameters,scenarios,{error:failure.value});
    const marks = new Set(breakpoints.value.split(/[\s,，]+/).filter(Boolean));
    const result = await executeWorkflow(plan, parameters, sample.operations, {
      signal, inspect:true, usedMs:0, usedSteps:0,
      before: async (node: {id:string}, scoped:AbortSignal) => {
        activeNode.value = node.id;
        if (mode === 'step' || marks.has(node.id)) {
          scoped.throwIfAborted();
          status.value = `暂停在 ${node.id}`;
          await new Promise<void>((resolve) => {
            function resume() {
              scoped.removeEventListener('abort',resume);
              advance = undefined;
              resolve();
            }
            advance = resume;
            scoped.addEventListener('abort',resume,{once:true});
          });
          status.value = '执行中';
        }
      },
      event: (item: { values?:Record<string,unknown> }) => {
        const {values: view,...event} = item;
        if (view) values.value = view;
        log.value = [...log.value.slice(-maxEvents+1),event];
      },
      delay: (ms:number, scoped:AbortSignal) => new Promise<void>((resolve,reject)=>{
        const timer = setTimeout(()=>{
          scoped.removeEventListener('abort',abort);
          resolve();
        },ms);
        function abort() { clearTimeout(timer); reject(scoped.reason); }
        if (scoped.aborted) abort();
        else scoped.addEventListener('abort',abort,{once:true});
      }),
      halt: () => {},
    });
    status.value = `${result === 'completed' ? '执行完成' : '可用线索不足'} · 线索 ${sample.leads.length} · 草稿 ${sample.drafts.length}`;
    values.value = {...values.value, drafts:sample.drafts};
  } catch (error) {
    if (signal.aborted) status.value = '已停止';
    else errors.value = String(error);
  } finally {
    advance = undefined;
    running.value = false;
    current = undefined;
  }
}
async function testModel() {
  if (modelRunning.value) return;
  const request = new AbortController();
  model = request;
  modelRunning.value = true;
  errors.value = '';
  modelResult.value = null;
  try {
    const plan = validate();
    const params = JSON.parse(inputs.value);
    const sample = JSON.parse(rows.value)[0]?.comments?.slice(0,20) ?? [];
    const ai = params.ai;
    const op = modelOp.value;
    const type = op === 'search' ? 'ai.searchTerms' : op === 'reply' ? 'ai.reply' : 'ai.classify';
    const instruction = plan.doc.nodes.find((n: {type:string})=>n.type===type)?.config.instruction;
    const redact = (text: unknown) => String(text ?? '').replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|@[^\s，。]+|\d{7,}/gu,'[已隐去]').slice(0,800);
    const input = op === 'search' ? {target:redact(ai.target),instruction} :
      op === 'reply' ? {
        instruction,channel:params.channel,persona:{goal:redact(ai.goal),keywords:redact(ai.keywords),forbidden:redact(ai.forbidden)},
        video:{title:'调试样本'},comment:{id:'1',text:redact(sample[0]?.text)},
      } : {
        version:4,instruction,persona:{target:redact(ai.target)},
        scenarios:(ai.rules ?? []).map((r: {condition:unknown})=>redact(r.condition)),
        video:{title:'调试样本'},comments:sample.map((r:{text:unknown},i:number)=>({id:String(i+1),candidate:i+1,text:redact(r.text)})),
      };
    const response = await fetch('/__workflow_dev_ai',{
      method:'POST',credentials:'omit',redirect:'error',signal:request.signal,
      headers:{'Content-Type':'application/json','X-Clawer-Model-Test':'1'},
      body:JSON.stringify({op,input}),
    });
    const output = await response.json();
    if (!response.ok) throw Error(output.error || 'AI_OFFLINE');
    modelResult.value = {input,output};
  } catch (error) {
    if (!request.signal.aborted) errors.value = String(error);
  } finally {
    modelRunning.value = false;
    model = undefined;
  }
}
onUnmounted(() => { stop(); model?.abort(); });
</script>
<template>
  <main class="workflow-workbench">
    <header>
      <h1>脚本开发</h1>
      <button class="btn" @click="emit('close')">关闭</button>
    </header>
    <p>样本调试使用独立的虚构数据。导出文件只包含脚本。</p>
    <section>
      <label>导入 JSON <input type="file" accept=".json,application/json" :disabled="running" @change="openFile" /></label>
      <button class="btn" :disabled="running" @click="source = template; check()">载入示例</button>
      <button class="btn" :disabled="running" @click="check">校验</button>
      <button class="btn" :disabled="running" @click="save">导出 JSON</button>
    </section>
    <div class="workflow-columns">
      <label>脚本 JSON<textarea v-model="source" :disabled="running" rows="23" spellcheck="false"></textarea></label>
      <aside>
        <label>测试参数<textarea v-model="inputs" :disabled="running" rows="8" spellcheck="false"></textarea></label>
        <label>样本评论和识别结果<textarea v-model="rows" :disabled="running" rows="8" spellcheck="false"></textarea></label>
        <label>断点节点 ID<input v-model="breakpoints" :disabled="running" placeholder="如 identify, draft" /></label>
        <label>回复异常
          <select v-model="failure" :disabled="running">
            <option value="">正常</option><option value="AI_UNKNOWN">结果未知</option><option value="AI_INVALID">输出无效</option>
          </select>
        </label>
      </aside>
    </div>
    <section>
      <button class="btn primary" @click="play('run')">{{ running ? '继续' : '运行样本' }}</button>
      <button class="btn" @click="play('step')">单步</button>
      <button class="btn danger" :disabled="!running" @click="stop">停止</button>
      <span v-if="activeNode">当前节点 {{ activeNode }}</span>
    </section>
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="errors" role="alert" class="bad-text">{{ errors }}</p>
    <details>
      <summary>独立 MiniMax 调试</summary>
      <p>使用虚构样本。每次点击会发起一次模型请求，可能产生模型费用。</p>
      <label>操作 <select v-model="modelOp" :disabled="modelRunning">
        <option value="analyze">批量识别</option><option value="search">生成搜索词</option><option value="reply">生成回复</option>
      </select></label>
      <button class="btn" :disabled="modelRunning" @click="testModel">执行一次模型测试</button>
      <button v-if="modelRunning" class="btn" @click="model?.abort()">停止等待</button>
      <pre v-if="modelResult">{{ JSON.stringify(modelResult,null,2) }}</pre>
    </details>
    <details><summary>执行事件</summary><pre>{{ JSON.stringify(log,null,2) }}</pre></details>
    <details><summary>当前变量与草稿</summary><pre>{{ JSON.stringify(values,null,2) }}</pre></details>
  </main>
</template>
<style scoped>
.workflow-workbench { padding: 24px; max-width: 1280px; margin: auto; }
header, section { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
header { justify-content: space-between; }
.workflow-columns { display: grid; grid-template-columns: 3fr 2fr; gap: 16px; margin: 16px 0; }
label { display: block; }
textarea { display: block; width: 100%; font: 13px monospace; resize: vertical; }
pre { overflow: auto; max-height: 35vh; }
</style>
