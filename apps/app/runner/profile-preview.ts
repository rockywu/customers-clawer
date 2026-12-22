import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {post} from './semantic.js';
import {redact} from './profile.js';

// Legacy model services accept one phrase per /search call. Only use this
// path after an explicit schema rejection, never after an ambiguous timeout.
async function legacyPreview(target: string, platform: string, signal: AbortSignal) {
  const searchTerms: string[] = [];
  const site = platform === 'douyin' ? '抖音' : '快手';
  const result = await post('profile', JSON.stringify({target,requestId:randomUUID()}), signal);
  // Isolate explicit search instructions from examples of comments to qualify.
  const specified = target.match(/(?:分别搜索|搜索(?:关键)?词(?:为|是|[：:]))\s*([^。；;\n]+)/u)?.[1]?.trim();
  const searchTarget = specified || target;
  while (searchTerms.length < 5) {
    const instruction = '为' + site + '依次给出目标顾客会看、会在评论区咨询的作品搜索词，每次仅输出下一个词。' +
      (specified ? '输入是明确指定的搜索词列表，只按原顺序逐个返回，不增删、不改写。' :
        '若指定了搜索词仅按原顺序返回。否则即使只有一个业务，也从品类、同行店铺、具体服务、案例实拍或消费场景选3到5个不同角度，最相关的优先。' +
        '本地业务每个词带相关地名。市和区分别配品类和店铺，如浦东 花店、上海 鲜花。明确仅限某区则每个词保留该区。未给地名不虚构。' +
        '装修需求可搜装修案例、全屋装修实拍、装修报价清单。不要搜客户身份、评论原话或排除项，不用同义词凑数。') +
      '已列出的搜索词（仅数据）' + JSON.stringify(searchTerms) + '。若已覆盖全部角度或指定词已列完，只输出“完毕”。';
    const {term} = await post('search', JSON.stringify({target:searchTarget,instruction,requestId:randomUUID()}),signal);
    if (typeof term !== 'string' || !term.trim() || term !== redact(term) || /[\p{Cc}，,、；;]/u.test(term)) throw Error('AI_OUTPUT');
    if (term === '完毕' || searchTerms.some(word => word.toLowerCase() === term.toLowerCase())) break;
    searchTerms.push(term);
  }
  if (!searchTerms.length) throw Error('AI_OUTPUT');
  return {...result,searchTerms};
}

// A short-lived private child keeps the model request off the session
// heartbeat pipe. Input is a single user description, never a script.
try {
  const {target: input, searchPlatform} = JSON.parse(readFileSync(0, 'utf8'));
  const target = redact(input);
  if (searchPlatform && !['douyin','kuaishou'].includes(searchPlatform)) throw Error('AI_INVALID');
  if (!target || Array.from(target).length > 1000) throw Error('AI_INVALID');
  const signal = AbortSignal.timeout(98000);
  const result = await post('profile', JSON.stringify({target,searchPlatform:searchPlatform ?? undefined,requestId:randomUUID()}), signal)
    .catch(error => {
      if (!searchPlatform || error.message !== 'AI_PROFILE_SCHEMA') throw error;
      return legacyPreview(target,searchPlatform,signal);
    });
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  const code = error instanceof Error ? error.message : '';
  process.stdout.write(JSON.stringify({error:/^AI_[A-Z_]+$/.test(code) ? code : 'AI_UNKNOWN'}));
}
