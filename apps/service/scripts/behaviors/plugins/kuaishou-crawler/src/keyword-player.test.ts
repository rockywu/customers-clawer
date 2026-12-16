import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commentNextCursor,
  commentRequestCursor,
  commentRequestItem,
  commentResponseCursor,
  feedMedia,
  isPanelContinuation,
  keywordVideoContext,
  playerItem,
  visibleCommentProof,
} from './keyword-player.js';

const list = 'https://www.kuaishou.com/search/video';
const detail = 'https://www.kuaishou.com/short-video/photo1';

test('the confirmed card supplies context when the active player has none', () => {
  const video = { id: 'photo1', url: detail, title: '', description: '', topics: [] };
  const card = '  小户型厨房收纳  ';
  assert.equal(keywordVideoContext(video, detail, card).description, card.trim());
  const withTopic = { ...video, topics: ['#装修'] };
  assert.equal(keywordVideoContext(withTopic, detail, card), withTopic);
  assert.equal(keywordVideoContext(video, detail, '  123  '), video);
  assert.throws(
    () => keywordVideoContext(video, detail.replace('photo1', 'photo2'), card),
    /PLATFORM_SOURCE_INVALID/,
  );
});

test('a linkless card can be bound by the unique exact cover on the search response', () => {
  const cover = 'https://media.example/cover.webp?size=240';
  const video = 'https://media.example/clip.mp4';
  const photo = { id: 'photo1', coverUrl: cover, photoUrls: [{ url: video }] };
  const body = { result: 1, feeds: [{ photo }] };
  assert.equal(feedMedia(body, '', [cover]).item, 'photo1');
  assert.equal(feedMedia(body, '', [cover.replace('240', '480')]).item, null);
  assert.equal(
    feedMedia({ ...body, feeds: [{ photo }, { photo: { ...photo, id: 'photo2' } }] }, '', [cover])
      .item,
    null,
  );
  assert.equal(
    feedMedia(
      { ...body, feeds: [{ photo }, { photo: { id: 'photo2', photoUrls: [video] } }] },
      video,
      [cover],
    ).item,
    null,
  );
});

test('linkless cards require one active player and an explicit work ID', () => {
  assert.equal(playerItem(list, [[null, null]]), null);
  assert.equal(playerItem(list, [['photo1', 'photo1']]), 'photo1');
  assert.equal(playerItem(detail, [[null]]), 'photo1');
  assert.equal(playerItem(detail, []), null);
  assert.equal(playerItem(detail, [['photo1'], ['photo1']]), null);
});

test('conflicting, malformed and foreign work evidence cannot resolve a card', () => {
  assert.equal(playerItem(detail, [['photo2']]), null);
  assert.equal(playerItem(list, [['photo1', 'photo2']]), null);
  assert.equal(playerItem(detail, [['photo1/other']]), null);
  assert.equal(playerItem(`${detail}/extra`, [[null]]), null);
  assert.equal(playerItem(`${list}?photoId=photo1`, [[null]]), null);
  assert.equal(
    playerItem('https://www.kuaishou.com.example/short-video/photo1', [['photo1']]),
    null,
  );
  assert.equal(playerItem('https://user@www.kuaishou.com/short-video/photo1', [['photo1']]), null);
});

const comment = 'https://www.kuaishou.com/rest/v/photo/comment/list';

test('Kuaishou comment identity must be explicit and consistent across URL and request body', () => {
  assert.equal(commentRequestItem(new URL(comment), { photo_id: 'photo1' }), 'photo1');
  assert.equal(commentRequestItem(new URL(`${comment}?photoId=42`), { photoId: 42 }), '42');
  assert.equal(commentRequestItem(new URL(`${comment}?photoId=one&photoId=two`), {}), null);
  assert.equal(commentRequestItem(new URL(`${comment}?photoId=one`), { photo_id: 'two' }), null);
  assert.equal(commentRequestItem(new URL(comment), { id: 'photo1' }), null);
  assert.equal(
    commentRequestItem(new URL(comment), { photoId: Number.MAX_SAFE_INTEGER + 10 }),
    null,
  );
});

test('comment-list cursors must agree across URL and body', () => {
  assert.equal(commentRequestCursor(new URL(comment), { pcursor: '' }), '');
  assert.equal(commentRequestCursor(new URL(comment), {}), '');
  assert.equal(
    commentRequestCursor(new URL(`${comment}?pcursor=n%2B1`), { pcursor: 'n+1' }),
    'n+1',
  );
  assert.equal(commentRequestCursor(new URL(`${comment}?pcursor=next`), { pcursor: '' }), null);
  assert.equal(commentRequestCursor(new URL(`${comment}?pcursor=a&pcursor=b`), {}), null);
  assert.equal(commentRequestCursor(new URL(comment), { pcursor: null }), null);
  assert.equal(commentRequestCursor(new URL(comment), { pcursor: 'no_more' }), null);
  assert.equal(commentRequestCursor(new URL(comment.replace('/list', '/sublist')), {}), null);
  assert.equal(commentRequestCursor(new URL(comment.replace('www.', 'live.')), {}), null);
});

test('a prefetch cursor is usable only from a valid nonterminal comment page', () => {
  const data = { rootCommentsV2: [{ commentId: 'first', photoId: 'photo1' }], pcursor: 'n+1' };
  const body = { result: 1, data };
  assert.equal(commentNextCursor('photo1', body), 'n+1');
  assert.equal(commentNextCursor('photo1', { ...body, pcursor: 'other' }), null);
  assert.equal(commentNextCursor('photo2', body), null);
  assert.equal(commentNextCursor('photo1', { ...body, status_code: 4 }), null);
  assert.equal(
    commentNextCursor('photo1', { ...body, data: { ...data, pcursor: 'no_more' } }),
    null,
  );
  assert.equal(
    commentNextCursor('photo1', { ...body, data: { ...data, rootCommentsV2: [] } }),
    null,
  );
});

test('a continuation must follow both the first response and panel action for the same work', () => {
  const first = { item: 'photo1', cursor: 'n+1', responseOrder: 2 };
  const later = { item: 'photo1', cursor: 'n+1', order: 3, afterControl: true };
  assert.equal(isPanelContinuation(first, later), true);
  assert.equal(isPanelContinuation(first, { ...later, item: 'photo2' }), false);
  assert.equal(isPanelContinuation(first, { ...later, cursor: 'other' }), false);
  assert.equal(isPanelContinuation(first, { ...later, order: 1 }), false);
  assert.equal(isPanelContinuation(first, { ...later, afterControl: false }), false);
  assert.equal(isPanelContinuation(first, { ...later, afterControl: false }, true), true);
  assert.equal(
    isPanelContinuation(first, { ...later, item: 'photo2', afterControl: false }, true),
    false,
  );
});

test('the cursor adapter never invents a terminal page from omitted or conflicting fields', () => {
  assert.equal(commentResponseCursor({}, {}), null);
  assert.equal(commentResponseCursor({ cursor: 'n+1' }, { pcursor: 'n+1' }), 'n+1');
  assert.equal(commentResponseCursor({ cursor: 'no_more' }, { pcursor: 'n+1' }), null);
  assert.equal(commentResponseCursor({ pcursorV2: 'next' }, { pcursor: 'other' }), null);
});

test('the native V2 response cursor matches the continuation request cursor', () => {
  const next = commentNextCursor('photo1', {
    result: 1,
    pcursorV2: 'opaque-cursor',
    rootCommentsV2: [{ commentId: 'first', photoId: 'photo1' }],
  });
  assert.equal(next, 'opaque-cursor');
  assert.equal(commentRequestCursor(new URL(comment), { pcursor: 'opaque-cursor' }), next);
  assert.equal(commentResponseCursor({ pcursorV2: 'no_more' }, {}), 'no_more');
});

test('anonymous player prefetch needs two distinct comment IDs from the visible panel', () => {
  const body = {
    result: 1,
    data: { rootCommentsV2: [{ commentId: 'first', photoId: 'photo1' }, { comment_id: 42 }] },
  };
  assert.equal(visibleCommentProof('photo1', body, ['first', '42']), true);
  assert.equal(visibleCommentProof('photo1', body, ['first', 'first']), false);
  assert.equal(visibleCommentProof('photo1', body, ['first', 'other']), false);
  assert.equal(visibleCommentProof('photo2', body, ['first', '42']), false);
  assert.equal(visibleCommentProof('photo1', { ...body, result: 2 }, ['first', '42']), false);
});
