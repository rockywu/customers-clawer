import type { ChainDefinition } from './types.js';
import type { SourceOccurrence } from './outreach-types.js';

/** Strip known analytics only when collecting a public navigation URL. Frozen inputs stay strict. */
export function collectedSourceUrl(chain: ChainDefinition, value: string): URL {
  const url = new URL(value);
  const tracking = Array.from(url.searchParams.keys()).filter(
    (key) =>
      ['previous_page', 'previous_page_id', 'enter_from', 'from'].includes(key) ||
      key.startsWith('utm_'),
  );
  for (const key of tracking) url.searchParams.delete(key);
  return sourceUrl(chain, url.href);
}

/** Copied Douyin room links carry share attribution, not room identity. */
export function liveEntryUrl(chain: ChainDefinition, value: string): URL {
  const url = new URL(value);
  chain.normalizeLiveEntry?.(url);
  // Keep the strict source boundary for credentials, unknown parameters and other routes.
  return sourceUrl(chain, url.href);
}

/** Navigation evidence has a smaller trust domain than CDN/media requests. */
export function sourceUrl(chain: ChainDefinition, value: string): URL {
  const url = new URL(value);
  const domain = { douyin: 'douyin.com', xhs: 'xiaohongshu.com', kuaishou: 'kuaishou.com' }[
    chain.platform
  ];
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    ![`www.${domain}`, `live.${domain}`].includes(url.hostname) ||
    [...url.searchParams.keys()].some(
      (key) => !['modal_id', 'xsec_token', 'xsec_source', 'room_id', 'liveStreamId'].includes(key),
    )
  )
    throw new Error('PLATFORM_SOURCE_INVALID');
  return url;
}

export function validateSource(
  chain: ChainDefinition,
  source: SourceOccurrence,
  target?: string,
): void {
  const path = source.source_path;
  if (
    path.chain !== chain.id ||
    path.mode !== chain.mode ||
    path.subject.id !== (target ?? path.subject.id) ||
    path.content.id !== source.external_item_id ||
    path.content.url !== source.source_url ||
    path.subject.id_kind !== chain.subjectKind ||
    (chain.mode === 'live') !== (source.kind === 'live_interaction')
  )
    throw new Error('PLATFORM_SOURCE_MISMATCH');
  sourceUrl(chain, path.subject.profile_url);
  sourceUrl(chain, source.source_url);
  if (
    chain.profileId(path.subject.profile_url) !== path.subject.id ||
    (chain.mode === 'live' ? chain.room(source.source_url) : chain.item(source.source_url)) !==
      source.external_item_id
  )
    throw new Error('PLATFORM_SOURCE_MISMATCH');
  if (chain.mode !== 'keyword') {
    const xhsShort = chain.allowShortLiveEntry?.(path.entry);
    if (chain.mode === 'peer' && chain.validatePeerEntry) chain.validatePeerEntry(path.entry);
    else if (!xhsShort) {
      if (chain.mode === 'live') liveEntryUrl(chain, path.entry);
      else sourceUrl(chain, path.entry);
    }
    if (
      (chain.mode === 'peer' && !chain.validatePeerEntry && !chain.profileId(path.entry)) ||
      (chain.mode === 'live' && !xhsShort && chain.room(path.entry) !== source.external_item_id)
    )
      throw new Error('PLATFORM_SOURCE_MISMATCH');
  }
}
