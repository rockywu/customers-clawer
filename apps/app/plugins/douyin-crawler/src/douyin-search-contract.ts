import type { Request } from 'playwright';
import type { DouyinSearchObservation } from 'playwright-tools/runtime';

export const douyinVideoSearchPath = '/aweme/v1/web/search/item/';

export {
  douyinSearchStages,
  douyinSearchRoutes,
  douyinSearchReasons,
  douyinSearchFilterValues,
  type DouyinSearchObservation,
} from 'playwright-tools/runtime';

/** Only observed, structured work-search routes; streams/suggestions are not evidence. */
export function douyinSearchPath(path: string): boolean {
  return [douyinVideoSearchPath, '/aweme/v1/web/general/search/single/'].includes(path);
}

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function douyinSearchQuery(request: Request): string | null {
  const url = new URL(request.url());
  const values = [...url.searchParams.getAll('keyword'), ...url.searchParams.getAll('query')];
  if (request.method() === 'POST') {
    try {
      const body = object(request.postDataJSON());
      if (body.keyword !== undefined) values.push(body.keyword as string);
      if (body.query !== undefined) values.push(body.query as string);
    } catch {
      return null;
    }
  } else if (request.method() !== 'GET') return null;
  return values.length === 1 &&
    typeof values[0] === 'string' &&
    values[0].trim().length > 0 &&
    values[0].length <= 2048
    ? values[0]
    : null;
}

function searchFilterParameters(request: Request): Record<string, unknown>[] | null {
  const url = new URL(request.url());
  if (url.origin !== 'https://www.douyin.com' || url.pathname !== douyinVideoSearchPath)
    return null;
  const parameters: Record<string, unknown>[] = [];
  for (const key of ['sort_type', 'publish_time', 'filter_selected'])
    if (url.searchParams.getAll(key).length > 1) return null;
  parameters.push(Object.fromEntries(url.searchParams));
  if (request.method() === 'POST') {
    try {
      parameters.push(object(request.postDataJSON()));
    } catch {
      return null;
    }
  } else if (request.method() !== 'GET') return null;
  const selected: Record<string, unknown>[] = [];
  for (const values of parameters) {
    selected.push(values);
    if (values.filter_selected !== undefined) {
      try {
        const filters: unknown =
          typeof values.filter_selected === 'string'
            ? JSON.parse(values.filter_selected)
            : values.filter_selected;
        if (!filters || typeof filters !== 'object' || Array.isArray(filters)) return null;
        selected.push(filters as Record<string, unknown>);
      } catch {
        return null;
      }
    }
  }
  return selected;
}

function searchFilterValues(selected: Record<string, unknown>[], key: string) {
  return selected.map((row) => row[key]).filter((value) => value !== undefined);
}

// Douyin omits sort_type when it uses the default comprehensive sort.
function hasComprehensiveSort(selected: Record<string, unknown>[]): boolean {
  return searchFilterValues(selected, 'sort_type').every((value) => value === '0' || value === 0);
}

export function comprehensiveDouyinSearch(request: Request): boolean {
  const selected = searchFilterParameters(request);
  return selected !== null && hasComprehensiveSort(selected);
}

/** The date filter must be explicit even when sorting uses the default. */
export function recentComprehensiveDouyinSearch(request: Request): boolean {
  const selected = searchFilterParameters(request);
  if (!selected || !hasComprehensiveSort(selected)) return false;
  const times = searchFilterValues(selected, 'publish_time');
  return times.length > 0 && times.every((value) => value === '180' || value === 180);
}

/** Fixed categories only: never expose URL, query, body, or arbitrary parameter values. */
export function douyinSearchFilterObservation(request: Request) {
  const selected = searchFilterParameters(request);
  const classify = (key: string): NonNullable<DouyinSearchObservation['search_sort_type']> => {
    if (!selected) return 'invalid';
    const values = searchFilterValues(selected, key);
    if (!values.length) return 'missing';
    if (
      values.some(
        (value) =>
          !(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) &&
          !(typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)),
      )
    )
      return 'invalid';
    if (values.some((value) => String(value) !== String(values[0]))) return 'conflicting';
    switch (String(values[0])) {
      case '0':
        return '0';
      case '1':
        return '1';
      case '2':
        return '2';
      case '7':
        return '7';
      case '180':
        return '180';
      default:
        return 'other';
    }
  };
  return { search_sort_type: classify('sort_type'), search_publish_time: classify('publish_time') };
}

export function successfulDouyinSearch(body: unknown): boolean {
  const value = object(body);
  if (value.status_code !== 0 || !Array.isArray(value.data)) return false;
  if (value.data.length === 0) return value.has_more === 0;
  return value.data.some((row) => {
    const id = object(object(row).aweme_info).aweme_id;
    return typeof id === 'string' && /^\d{1,32}$/.test(id);
  });
}

export function successfulDouyinVideoSearch(body: unknown): boolean {
  if (successfulDouyinSearch(body)) return true;
  const value = object(body);
  if (value.status_code !== 0) return false;
  const data = object(value.data);
  const rows = value.aweme_list ?? data.aweme_list;
  if (!Array.isArray(rows)) return false;
  if (rows.length === 0) return (value.has_more ?? data.has_more) === 0;
  return rows.some((row) => {
    const item = object(row);
    const id = item.aweme_id ?? object(item.aweme_info).aweme_id;
    return typeof id === 'string' && /^\d{1,32}$/.test(id);
  });
}
