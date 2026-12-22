import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {parseWorkflow} from './workflow.mjs';

for (const platform of ['douyin','kuaishou']) {
  for (const mode of ['keyword','peer','live']) {
    const entry = platform + '.' + mode;
    test(entry + ' 只接受本入口的账号、人工验证、AI 筛选及交付流程', () => {
      const source = readFileSync(new URL('../../../docs/workflow/entries/'+platform+'/'+mode+'.json', import.meta.url),'utf8');
      const {engine,doc,nodes} = parseWorkflow(source, entry);
      assert.equal(engine, 2);
      assert.throws(() => parseWorkflow(source,(platform === 'douyin' ? 'kuaishou' : 'douyin')+'.'+mode));
      const types = doc.nodes.map(n=>n.type);
      for (const name of ['account.verify','verification.wait','ai.classify','lead.save'])
        assert.equal(types.filter(t=>t === name).length,1);
      assert.ok(!types.includes('filter.local'));
      const wait = doc.nodes.find(n=>n.type==='verification.wait');
      const target = nodes.get(wait.id).exits.get('ok').target;
      assert.equal(nodes.get(target).type, mode === 'keyword' ? 'search.submit' : 'source.open');
      assert.equal(wait.config.maxWaitMs,300000);
      assert.equal(types.includes('ai.searchTerms'),mode === 'keyword');
      assert.equal(types.includes('live.read'),mode === 'live');
      for (const type of ['delivery.select','message.send','comment.reply'])
        assert.equal(types.includes(type),mode !== 'live');
      if (mode === 'live') {
        const unsafe = structuredClone(doc);
        unsafe.inputs.channel.values.push('comment_reply');
        assert.throws(()=>parseWorkflow(JSON.stringify(unsafe),entry));
      }
      doc.nodes = doc.nodes.filter(n=>n.id!==wait.id);
      doc.edges = doc.edges.filter(e=>e.source!==wait.id);
      for (const edge of doc.edges) if (edge.target === wait.id) edge.target = target;
      assert.throws(()=>parseWorkflow(JSON.stringify(doc),entry));
    });
  }
}
