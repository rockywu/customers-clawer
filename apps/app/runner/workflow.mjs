// The workflow uses JSON data, registered operations and named ports.
export const engineVersion = 2;
const v2Nodes = new Set(['verification.wait','filter.local','delivery.select','comment.reply','message.send']);
export const maxScriptBytes = 512 * 1024;
const idPattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const identifier = (s) => typeof s === 'string' && idPattern.test(s) && !['__proto__','prototype','constructor'].includes(s);
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const text = (v, size) => typeof v === 'string' && !!v.trim() && v.length <= size && !v.includes('\0');
const selector = (v) => text(v, 512) && !/[\r\n;{}]|>>|:\/\//u.test(v);

// Config fields, exits and the outputs available through each exit are fixed by the host.
const catalog = {
  start: ['', {ok: ''}],
  end: ['result', {}],
  'account.verify': ['', {ok: ''}],
  'flow.if': ['test', {true: '', false: ''}],
  'data.set': ['name value', {ok: ''}],
  'ai.searchTerms': ['target instruction', {ok: 'term'}],
  'search.preflight': ['term', {ok: ''}],
  'verification.wait': ['maxWaitMs', {ok: ''}],
  'source.open': ['source', {ok:''}],
  'source.list': ['maxIterations', {item:'item',done:''}],
  'live.read': ['work batchSize maxIterations', {item:'item',done:''}],
  'search.submit': ['term selector', {ok: ''}],
  'works.list': ['selector maxIterations', {item: 'item', done: ''}],
  'work.open': ['work', {ok: ''}],
  'comments.read': ['work batchSize maxIterations', {item: 'item', done: ''}],
  'filter.local': ['batch', {ok:'matches'}],
  'delivery.select': ['', {draft:'', comment:'', message:''}],
  'comment.reply': ['', {ok:''}],
  'message.send': ['', {ok:''}],
  'ai.classify': ['batch settings instruction', {ok: 'matches'}],
  'flow.forEach': ['items maxIterations', {item: 'item', done: ''}],
  'lead.save': ['match', {added: 'lead', duplicate: ''}],
  'reply.select': ['lead settings channel', {skip: '', fixed: 'fixedText', generate: 'choice'}],
  'ai.reply': ['lead policy instruction', {ok: 'text'}],
  'reply.check': ['text settings', {ok: 'reply'}],
  'draft.save': ['lead reply', {ok: ''}],
  'lead.progress': ['target', {reached: '', more: ''}],
};

export class WorkflowError extends Error {
  constructor(code, path) {
    super(path ? `${code} (${path})` : code);
    this.code = code;
    this.path = path;
  }
}
const assert = (valid, path) => {
  if (!valid) throw new WorkflowError('SCRIPT_INVALID', path);
};
const keys = (object, required, optional, path) => {
  assert(plain(object) && required.every((key) => Object.hasOwn(object, key)) &&
    Object.keys(object).every((key) => required.includes(key) || optional.includes(key)), path);
};
const words = (s) => s ? s.split(' ') : [];

// Inspect structural tokens after JSON.parse has established their syntax. JS
// and Go both otherwise silently replace an earlier occurrence of a key.
function checkJSON(source) {
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/gu;
  const stack = [];
  let previous;
  for (const [token] of source.matchAll(tokens)) {
    if (token === '{' || token === '[') {
      assert(stack.length < 48, '$');
      stack.push(token === '{' ? new Set() : null);
    } else if (token === '}' || token === ']') stack.pop();
    else if (token[0] === '"' && (previous === '{' || previous === ',') && stack.at(-1)) {
      const key = JSON.parse(token);
      assert(!stack.at(-1).has(key) && !['__proto__','prototype','constructor'].includes(key), '$');
      stack.at(-1).add(key);
    }
    previous = token;
  }
}

function handlers(value, path, global = false) {
  assert(plain(value) && (!global || Object.hasOwn(value, 'default')), path);
  for (const [code, policy] of Object.entries(value)) {
    const at = `${path}.${code}`;
    assert((global && code === 'default') || /^[A-Z][A-Z0-9_]{1,63}$/.test(code), at);
    keys(policy, ['action'], ['maxRetries','delayMs','exhausted'], at);
    if (policy.action === 'retry') {
      // The initial vocabulary has no replayable network read. This explicit
      // policy may only handle a host-confirmed read error.
      assert(code === 'NETWORK_READ_TIMEOUT' && integer(policy.maxRetries, 1, 3) &&
        integer(policy.delayMs, 0, 30000) && ['fail','interrupt'].includes(policy.exhausted), at);
    } else assert(['fail','interrupt'].includes(policy.action) && Object.keys(policy).length === 1, at);
  }
}

const inputKeys = ['keyword','targetCount','ai','channel'];
const inputPaths = new Set(inputKeys.map((k) => 'inputs.' + k).concat('inputs.ai.target'));
function expr(v, path, refs) {
  if (typeof v === 'string' || typeof v === 'boolean' || Number.isSafeInteger(v)) return;
  assert(plain(v) && Object.keys(v).length === 1, path);
  const [kind, value] = Object.entries(v)[0];
  switch (kind) {
    case 'ref':
      assert(typeof value === 'string' && (inputPaths.has(value) || value === 'inputs.source' || value === 'inputs.useAI' || /^vars\.[A-Za-z]\w{0,63}$/.test(value) ||
        /^steps\.[A-Za-z]\w{0,63}\.[A-Za-z]\w{0,63}$/.test(value)), path);
      refs.push(value);
      break;
    case 'nonEmpty': case 'not':
      expr(value, path, refs);
      break;
    case 'eq': case 'in': case 'and': case 'or':
      assert(Array.isArray(value) && value.length >= 2 && value.length <= 20 &&
        (kind !== 'eq' || value.length === 2), path);
      for (const child of value) expr(child, path, refs);
      break;
    default: assert(false, path);
  }
}

export function parseWorkflow(source, expectedEntry) {
  assert(typeof source === 'string' && new TextEncoder().encode(source).length <= maxScriptBytes, '$');
  let doc;
  try { doc = JSON.parse(source); } catch { throw new WorkflowError('SCRIPT_INVALID', '$'); }
  checkJSON(source);
  keys(doc, words('schemaVersion id name version minEngineVersion inputs settings handlers nodes edges'), ['layout'], '$');
  assert(doc.schemaVersion === 1 && (expectedEntry === undefined || doc.id === expectedEntry) &&
    typeof doc.id === 'string' && /^(?:(?:douyin|kuaishou)\.(?:keyword|peer|live)|xhs\.peer)$/.test(doc.id) &&
    text(doc.name, 120) && versionPattern.test(doc.version) && typeof doc.version === 'string' &&
    ['1.0.0','2.0.0'].includes(doc.minEngineVersion) && (!Object.hasOwn(doc, 'layout') || plain(doc.layout)), '$.metadata');
  const engine = Number(doc.minEngineVersion[0]);
  const link = !doc.id.endsWith('.keyword'), live = doc.id.endsWith('.live');
  const sourceKey = link ? 'source' : 'keyword';
  assert(engine === 2 || doc.id === 'douyin.keyword', '$.metadata');
  keys(doc.inputs, [sourceKey,...inputKeys.slice(1)], [], '$.inputs');
  for (const [key, type] of [[sourceKey,'string'],['targetCount','integer'],['ai','aiSettings'],['channel','enum']]) {
    const path = '$.inputs.' + key;
    const declared = doc.inputs[key];
    keys(declared, ['type'], key === sourceKey ? ['required'] : key === 'targetCount' ? ['min','max'] :
      key === 'channel' ? ['values'] : [], path);
    assert(declared.type === type, path);
  }
  const {targetCount, channel} = doc.inputs;
  const keyword = doc.inputs[sourceKey];
  if (link) assert(keyword.required === true, '$.inputs.source');
  assert((keyword.required === undefined || typeof keyword.required === 'boolean') &&
    integer(targetCount.min, 1, 10000) && integer(targetCount.max, targetCount.min, 10000) &&
    Array.isArray(channel.values) && channel.values.length >= 1 && new Set(channel.values).size === channel.values.length &&
    (!live || (channel.values.length === 1 && channel.values[0] === 'manual')) &&
    channel.values.every((v) => ['manual','comment_reply','private_message'].includes(v)), '$.inputs');
  keys(doc.settings, ['timeoutMs','maxSteps'], [], '$.settings');
  assert(integer(doc.settings.timeoutMs, 1, 3600000) && integer(doc.settings.maxSteps, 1, 200000), '$.settings');
  handlers(doc.handlers, '$.handlers', true);
  assert(Array.isArray(doc.nodes) && doc.nodes.length >= 2 && doc.nodes.length <= 128 &&
    Array.isArray(doc.edges) && doc.edges.length <= 384, '$.graph');
  const nodes = new Map(), starts = [];
  for (const n of doc.nodes) {
    keys(n, ['id','type','config'], ['timeoutMs','onError'], '$.nodes');
    const at = `nodes.${identifier(n.id) ? n.id : '?'}`;
    assert(identifier(n.id) && !nodes.has(n.id) && typeof n.type === 'string' && Object.hasOwn(catalog, n.type), at);
    assert(engine === 2 || !v2Nodes.has(n.type), at);
    if (link) assert(!['ai.searchTerms','search.submit','search.preflight','works.list'].includes(n.type),at);
    else assert(!['source.open','source.list'].includes(n.type),at);
    assert(live ? !['comments.read','reply.select','draft.save','delivery.select','comment.reply','message.send','ai.reply','reply.check'].includes(n.type) : n.type !== 'live.read',at);
    const c = n.config;
    const waits = engine === 2 && n.type === 'search.submit' ? ['beforeInputMs','beforeVideoMs'] : [];
    keys(c, words(catalog[n.type][0]), waits, at + '.config');
    if (Object.hasOwn(n, 'timeoutMs')) assert(integer(n.timeoutMs, 1, 120000), at + '.timeoutMs');
    if (Object.hasOwn(n, 'onError')) handlers(n.onError, at + '.onError');
    if (n.type === 'start') starts.push(n.id);
    const refs = [];
    for (const [key, value] of Object.entries(c)) {
      const path = `${at}.config.${key}`;
      if (key === 'maxIterations') assert(integer(value, 1, n.type === 'flow.forEach' ? 20 : 1000), path);
      else if (key === 'maxWaitMs') assert(integer(value, 10000, 600000), path);
      else if (waits.includes(key)) assert(integer(value, 500, 5000), path);
      else if (key === 'batchSize') assert(integer(value, 1, 20), path);
      else if (key === 'instruction') assert(text(value, 2000), path);
      else if (key === 'selector') assert(selector(value), path);
      else if (key === 'name') assert(identifier(value), path);
      else if (key === 'result') assert(['completed','insufficient'].includes(value), path);
      else expr(value, path, refs);
    }
    nodes.set(n.id, {...n, refs, exits: new Map(), incoming: []});
  }
  assert(starts.length === 1 && [...nodes.values()].some((n)=>n.type==='end'), 'nodes.start/end');
  const start = starts[0];
  for (const e of doc.edges) {
    keys(e, ['source','target'], ['port','advance'], 'edges');
    const from = nodes.get(e.source), to = nodes.get(e.target), port = e.port ?? 'ok';
    assert(from && to && e.target !== start && typeof port === 'string' && !from.exits.has(port) &&
      Object.hasOwn(catalog[from.type][1], port) && (e.advance === undefined || typeof e.advance === 'boolean') &&
      (!e.advance || Object.hasOwn(to.config, 'maxIterations')), 'edges');
    from.exits.set(port, e);
    if (!e.advance) to.incoming.push({node: from.id, port});
  }
  for (const n of nodes.values()) assert(n.exits.size === Object.keys(catalog[n.type][1]).length, `nodes.${n.id}.ports`);
  const visited = new Set(), visiting = new Set(), ordered = [];
  const visit = (id) => {
    assert(!visiting.has(id), 'edges.cycle');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const e of nodes.get(id).exits.values()) if (!e.advance) visit(e.target);
    visiting.delete(id);
    visited.add(id);
    ordered.unshift(id);
  };
  visit(start);
  assert(visited.size === nodes.size, 'nodes.reachability');
  // Required references must exist on every incoming path. Iterator output is
  // only present on its item exit, and each iterator gets a fresh scope.
  const output = new Map();
  for (const id of ordered) {
    const n = nodes.get(id), incoming = n.incoming.map(({node, port}) => output.get(node).get(port));
    const available = new Set(incoming[0]?.available ?? inputPaths);
    if (!incoming.length && link) { available.delete('inputs.keyword'); available.add('inputs.source'); }
    if (!incoming.length && engine === 2) available.add('inputs.useAI');
    for (const state of incoming) for (const name of available) if (!state.available.has(name)) available.delete(name);
    const scope = incoming[0]?.scope ?? [];
    assert(incoming.every((state) => state.scope.join('.') === scope.join('.')), `nodes.${id}.scope`);
    assert(n.refs.every((r) => available.has(r)), `nodes.${id}.refs`);
    const ports = new Map();
    for (const [port, e] of n.exits) {
      const iterator = Object.hasOwn(n.config, 'maxIterations');
      const nextScope = iterator && port === 'item' ? [...scope,id] : scope;
      const next = new Set(available);
      for (const key of words(catalog[n.type][1][port])) next.add(`steps.${id}.${key}`);
      if (n.type === 'data.set') next.add('vars.' + n.config.name);
      assert(!e.advance || nextScope.at(-1) === e.target, `nodes.${id}.advance`);
      ports.set(port, {available: next, scope: nextScope});
    }
    output.set(id, ports);
  }
  if (engine === 2) {
    const unique = (type) => {
      const matches = [...nodes.values()].filter(n=>n.type === type);
      assert(matches.length === 1, type);
      return matches[0];
    };
    const legacy = doc.id === 'douyin.keyword' && /^2\.0\.[0-3]$/.test(doc.version);
    if (!legacy || doc.nodes.some(n=>n.type === 'verification.wait')) {
      const wait = unique('verification.wait');
      const search = unique(link ? 'source.open' : 'search.submit');
      assert(wait.exits.get('ok').target === search.id && search.incoming.length === 1, 'verification.wait');
      assert(!wait.timeoutMs && !wait.onError, 'verification.wait');
    }
    if (live || doc.id === 'xhs.peer') {
      unique(live ? 'live.read' : 'comments.read');
      assert(doc.nodes.every(n => !['delivery.select','comment.reply','message.send'].includes(n.type)), 'delivery');
      const completed = nodes.get(unique('lead.progress').exits.get('reached').target);
      assert(completed.type === 'end' && completed.config.result === 'completed' && completed.incoming.length === 1, 'lead.progress');
      return {doc, nodes, start, engine};
    }
    const dispatch = unique('delivery.select');
    const quota = unique('lead.progress');
    const completed = nodes.get(dispatch.exits.get('draft').target);
    assert(completed.type === 'end' && completed.config.result === 'completed' &&
      quota.exits.get('reached').target === dispatch.id && dispatch.incoming.length === 1 &&
      completed.incoming.length === 3 && [...nodes.values()].every(n=>n.type !== 'end' ||
        n.config.result !== 'completed' || n === completed), 'delivery.select');
    for (const [port,type] of [['comment','comment.reply'],['message','message.send']]) {
      const send = unique(type);
      assert(dispatch.exits.get(port).target === send.id && send.incoming.length === 1 &&
        send.exits.get('ok').target === completed.id && !send.timeoutMs && !send.onError, type);
    }
  }
  return {doc, nodes, start, engine};
}

function read(v, data) {
  if (!plain(v)) return v;
  const [kind, expression] = Object.entries(v)[0];
  if (kind === 'ref') {
    if (!data.has(expression)) throw new WorkflowError('SCRIPT_INVALID');
    return data.get(expression);
  }
  if (kind === 'nonEmpty') {
    const resolved = read(expression, data);
    if (typeof resolved !== 'string') throw new WorkflowError('SCRIPT_INVALID');
    return !!resolved.trim();
  }
  const bool = (x) => {
    const value = read(x, data);
    if (typeof value !== 'boolean') throw new WorkflowError('SCRIPT_INVALID');
    return value;
  };
  if (kind === 'not') return !bool(expression);
  if (kind === 'and') return expression.every(bool);
  if (kind === 'or') return expression.some(bool);
  const [first, ...choices] = expression.map((x) => read(x, data));
  return kind === 'eq' ? first === choices[0] : choices.includes(first);
}

async function whileActive(promise, signal) {
  let abort;
  try {
    return await Promise.race([promise,new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener('abort',abort,{once:true});
    })]);
  } finally {
    if (abort) signal.removeEventListener('abort',abort);
  }
}

export async function executeWorkflow(plan, inputs, operations, control) {
  const {doc, nodes, start} = plan;
  const {before, event, halt} = control;
  const milliseconds = doc.settings.timeoutMs - (control.usedMs ?? 0);
  if (milliseconds <= 0) throw new WorkflowError('TIMEOUT');
  const total = AbortSignal.timeout(milliseconds);
  const signal = AbortSignal.any([control.signal, total]);
  const {targetCount, ai, channel} = inputs;
  const sourceKey = doc.id.endsWith('.keyword') ? 'keyword' : 'source';
  const keyword = inputs[sourceKey] ?? '';
  assert(typeof keyword === 'string' && keyword.length <= 2048 &&
    (!doc.inputs[sourceKey].required || !!keyword.trim()) &&
    integer(targetCount, doc.inputs.targetCount.min, doc.inputs.targetCount.max) &&
    doc.inputs.channel.values.includes(channel) &&
    plain(ai) && text(ai.target, 1000) &&
    (ai.send === false || (ai.send === true && doc.id !== 'xhs.peer' && plan.engine === 2 && channel !== 'manual')), 'inputs');
  let data = new Map(Object.entries({[sourceKey]:keyword, targetCount, ai, channel}).map(([k,v]) => ['inputs.'+k,v]));
  data.set('inputs.ai.target', ai.target);
  // Older signed graphs branch on this flag before classification.
  if (plan.engine === 2) data.set('inputs.useAI', true);
  const loops = [];
  let id = start, advancing = false;
  const stop = () => {
    if (total.aborted) throw new WorkflowError('TIMEOUT');
    signal.throwIfAborted();
  };
  for (let steps = 1 + (control.usedSteps ?? 0); steps <= doc.settings.maxSteps; steps++) {
    stop();
    const n = nodes.get(id);
    await before?.(n, signal, steps);
    stop();
    if (n.type === 'end') return n.config.result;
    const iterator = Object.hasOwn(n.config, 'maxIterations');
    if (iterator) {
      if (!advancing) loops.push({id, initial: new Map(data), index: 0});
      else {
        const loop = loops.at(-1);
        assert(loop?.id === id, `nodes.${id}.advance`);
        data = new Map(loop.initial);
        loop.index++;
      }
    }
    const config = Object.fromEntries(Object.entries(n.config).map(([key,v]) =>
      [key, ['selector','instruction','name'].includes(key) ? v : read(v, data)]));
    let result;
    for (let attempt = 1;; attempt++) {
      // A recovery-capable host enforces the AI timeout on every HTTP
      // attempt. Backoff and user decisions still consume the total budget.
      const perRequest = control.aiAttempts && n.type.startsWith('ai.');
      const timeout = n.timeoutMs && !perRequest ? AbortSignal.timeout(n.timeoutMs) : null;
      const active = timeout ? AbortSignal.any([signal,timeout]) : signal;
      try {
        if (n.type === 'start') result = {port:'ok'};
        else if (n.type === 'flow.if') {
          assert(typeof config.test === 'boolean', `nodes.${id}.test`);
          result = {port: String(config.test)};
        } else if (n.type === 'data.set') {
          data.set('vars.' + config.name, config.value);
          result = {port:'ok'};
        } else if (n.type === 'flow.forEach') {
          assert(Array.isArray(config.items), `nodes.${id}.items`);
          const index = loops.at(-1).index;
          result = index < config.items.length ? {port:'item', output:{item:config.items[index]}} : {port:'done'};
        } else {
          assert(Object.hasOwn(operations,n.type) && typeof operations[n.type] === 'function', `nodes.${id}.operation`);
          result = await whileActive(operations[n.type](config, active),active);
        }
        stop();
        if (timeout?.aborted) throw new WorkflowError('NODE_TIMEOUT');
        break;
      } catch (cause) {
        stop();
        const code = timeout?.aborted ? 'NODE_TIMEOUT' : cause?.code ?? cause?.message;
        const policy = n.onError?.[code] ?? doc.handlers[code] ?? doc.handlers.default;
        if (code === 'NETWORK_READ_TIMEOUT' && cause instanceof WorkflowError && policy.action === 'retry' &&
          attempt <= policy.maxRetries && (n.type === 'works.list' || n.type === 'comments.read')) {
          await control.delay(policy.delayMs, signal);
          continue;
        }
        const interrupted = policy.action === 'interrupt' || policy.exhausted === 'interrupt';
        const error = new WorkflowError(/^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'WORKFLOW_OPERATION_FAILED', id);
        event?.({id, attempt, error: error.code, interrupted});
        halt?.(error, interrupted);
        throw error;
      }
    }
    if (n.type === 'delivery.select') {
      const expected = !ai?.send ? 'draft' : channel === 'comment_reply' ? 'comment' : 'message';
      assert(result?.port === expected, 'delivery.select');
    }
    const edge = n.exits.get(result?.port);
    assert(edge, `nodes.${id}.port`);
    if (iterator) {
      if (result.port === 'done') loops.pop();
      else if (loops.at(-1).index >= n.config.maxIterations) throw new WorkflowError('LIMIT_REACHED', id);
    }
    const fields = words(catalog[n.type][1][result.port]);
    for (const key of fields) {
      assert(result.output && Object.hasOwn(result.output,key), `nodes.${id}.output`);
      data.set(`steps.${id}.${key}`, result.output[key]);
    }
    event?.({id, port:result.port, steps, ...(control.inspect ? {values:Object.fromEntries(data)} : {})});
    id = edge.target;
    advancing = !!edge.advance;
  }
  throw new WorkflowError('LIMIT_REACHED');
}
