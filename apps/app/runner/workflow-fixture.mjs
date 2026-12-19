// Isolated synthetic adapters. No browser, business database or model calls.
export function fixtureWorkflow(inputs, works, opts = {}) {
  let index = -1, offset = 0, saved = 0;
  const drafts = [], leads = [];
  const result = (port, name, value) => ({port,output:{[name]:value}});
  const ok = {port:'ok'};
  const operations = {
    'account.verify':async () => ok,
    'ai.searchTerms':async () => result('ok','term','剪辑课程'),
    'search.preflight':async () => ok,
    'search.submit':async () => ok,
    'works.list':async () => {
      index++;
      offset = 0;
      return works[index] ? result('item','item',works[index]) : {port:'done'};
    },
    'work.open':async () => ok,
    'comments.read':async ({work,batchSize}) => {
      const batch = work.comments.slice(offset,offset+batchSize);
      offset += batch.length;
      return batch.length ? result('item','item',batch) : {port:'done'};
    },
    'ai.classify':async ({batch}) => result('ok','matches',batch.filter((r)=>r.match === 'yes')),
    'lead.save':async ({match}) => {
      if (leads.some((r)=>r.id === match.id)) return {port:'duplicate'};
      leads.push(match);
      saved++;
      return result('added','lead',match);
    },
    'reply.select':async ({lead,channel}) => {
      if (channel === 'manual') return {port:'skip'};
      const rule = inputs.ai.rules?.[lead.scenario - 1];
      if (!rule && inputs.ai.strict) return {port:'skip'};
      return rule?.fixed ? result('fixed','fixedText',rule.examples.split('\n')[0]) :
        result('generate','choice',{goal:rule?.goal ?? inputs.ai.goal});
    },
    'ai.reply':async () => {
      if (opts.error) throw Error(opts.error);
      return result('ok','text','之前接触过剪辑吗？');
    },
    'reply.check':async ({text}) => result('ok','reply',text),
    'draft.save':async ({lead,reply}) => {
      drafts.push({id:lead.id,text:reply});
      return ok;
    },
    'lead.progress':async ({target}) => ({port:saved>=target?'reached':'more'}),
  };
  return {operations,leads,drafts};
}

export const exampleInputs = {
  keyword:'',targetCount:2, channel:'comment_reply',
  ai:{target:'想报名短视频剪辑课的初学者',goal:'先了解学习基础',send:false,strict:true,
    rules:[
      {condition:'想报名',goal:'询问学习基础',fixed:false},
      {condition:'询问费用',examples:'想了解线上课还是线下课？',fixed:true},
    ]},
};
export const exampleWorks = [{id:'video1',comments:[
  {id:'1',text:'同行招生，请关注我',match:'no',scenario:0},
  {id:'2',text:'想报名，从零学可以吗？',match:'yes',scenario:1},
  {id:'3',text:'这门课要准备多少钱？',match:'yes',scenario:2},
]}];
