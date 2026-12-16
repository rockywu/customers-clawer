export const douyinSearchStages = ['submit', 'response', 'overall'] as const;
export const douyinSearchRoutes = [
  'item',
  'general-single',
  'general-stream',
  'search-single',
  'auxiliary',
  'unknown',
  'none',
] as const;
export const douyinSearchFilterValues = [
  'missing',
  'invalid',
  'conflicting',
  '0',
  '1',
  '2',
  '7',
  '180',
  'other',
] as const;
export const douyinSearchReasons = [
  'request-observed',
  'request-unobserved',
  'route-rejected',
  'origin-rejected',
  'http-rejected',
  'redirect-rejected',
  'service-worker-rejected',
  'resource-rejected',
  'frame-rejected',
  'query-invalid',
  'query-mismatch',
  'filter-observation',
  'filter-mismatch',
  'body-timeout',
  'body-too-large',
  'body-empty',
  'body-read-failed',
  'body-non-json',
  'body-contract-rejected',
  'accepted',
  'no-request',
  'timeout',
  'failed',
  'aborted',
  'dom-observation',
] as const;
export interface DouyinSearchObservation {
  search_stage: (typeof douyinSearchStages)[number];
  search_route: (typeof douyinSearchRoutes)[number];
  search_reason: (typeof douyinSearchReasons)[number];
  count: number;
  elapsed_ms: number;
  search_sort_type?: (typeof douyinSearchFilterValues)[number];
  search_publish_time?: (typeof douyinSearchFilterValues)[number];
  observation_status?: 'observed' | 'unavailable' | 'skipped_budget';
  result_roots?: number;
  layout_result_roots?: number;
  result_work_links?: number;
  waterfall_cards?: number;
  search_page?: boolean;
  document_complete?: boolean;
}
