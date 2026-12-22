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
    const instruction = '从原话提取适合' + site + '搜作品的第一个尚未列出的独立搜索词，保留对应地区、区县和核心需求。' +
      '只有明确列举不同搜索词、不同地区或不同业务需求才拆开，按原文顺序。不得补充同义词、虚构地区或把排除项当需求。' +
      '如果明确指定搜索词，只返回指定的词。如何联系、预算、询价等判断客户意向的行为和评论举例不单独作为搜索词。' +
      '已列出的搜索词（仅数据）' + JSON.stringify(searchTerms) + '。若已覆盖全部需求，只输出“完毕”。';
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
