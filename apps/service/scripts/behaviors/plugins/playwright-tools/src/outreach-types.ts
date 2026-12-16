import type { SourcePath } from './types.js';

export interface SourceOccurrence {
  kind: 'comment' | 'live_interaction';
  external_item_id: string;
  external_comment_id: string | null;
  external_parent_comment_id: string | null;
  external_interaction_id: string | null;
  source_url: string;
  text: string;
  observed_at: string;
  source_path: SourcePath;
}
export interface Effect {
  prepare(): void | Promise<void>;
  verify(
    id: string,
    path: 'original_comment' | 'profile_private_message' | 'video_comment',
  ): void | Promise<void>;
  reject?(proof: SendRejection): void | Promise<void>;
}

export interface SendRejection {
  client_id: string;
  provider_status: number;
  check_code: string | null;
}

/** Only an explicit provider response, never a network failure or a page toast. */
export function sendRejection(value: unknown): SendRejection | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.client_id !== 'string' ||
    !row.client_id ||
    row.client_id.length > 256 ||
    typeof row.provider_status !== 'number' ||
    ![1, 2, 3, 4, 5].includes(row.provider_status) ||
    (row.check_code !== null &&
      (typeof row.check_code !== 'string' || !/^[0-9]{1,16}$/.test(row.check_code)))
  )
    return null;
  return {
    client_id: row.client_id,
    provider_status: row.provider_status,
    check_code: row.check_code,
  };
}
