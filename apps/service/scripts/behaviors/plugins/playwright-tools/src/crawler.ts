import { collectChain } from './collect-chain.js';
import { outreachChain } from './outreach-chain.js';
import type { AcquisitionMode, AcquisitionPlatform, ChainDefinition } from './types.js';

export function createCrawler(
  platform: AcquisitionPlatform,
  definitions: Record<AcquisitionMode, ChainDefinition>,
) {
  const chains = Object.freeze({
    keyword: definitions.keyword,
    peer: definitions.peer,
    live: definitions.live,
  });
  function chain(mode: string): ChainDefinition {
    if (!Object.hasOwn(chains, mode)) throw new Error('PLATFORM_CHAIN_INVALID');
    return chains[mode as AcquisitionMode];
  }
  return Object.freeze({
    platform,
    chains,
    chain,
    collect: (mode: AcquisitionMode, ...args: Tail<Parameters<typeof collectChain>>) =>
      collectChain(chain(mode), ...args),
    outreach: (chainMode: AcquisitionMode, ...args: Tail<Parameters<typeof outreachChain>>) =>
      outreachChain(chain(chainMode), ...args),
  });
}

type Tail<T extends readonly unknown[]> = T extends readonly [unknown, ...infer Rest]
  ? Rest
  : never;
