import { describe, expect, it } from 'vitest';
import {
  eligibleLeadSelections,
  validateLeadGoalPlan,
  type LeadGoalPlan,
  planCollectedComments,
  validateCollectionPlan,
  type CollectionPlanningInput,
} from '../src/index.js';
import {
  commentingConfig,
  defaultCommentingRanges,
  integerRange,
  planVideoComments,
  remainingCommentBudget,
  sampleRange,
  validatePlan,
  type PlanningInput,
} from '../src/index.js';

const persona = { id: 'saved-persona', name: '顾问', business: '设备咨询', rowVersion: 3 };
const input = (): PlanningInput => ({
  version: 1,
  requestId: 'request-1',
  persona: { ...persona },
  replyLimit: 3,
  video: {
    id: 'video-1',
    url: 'https://www.douyin.com/video/1',
    title: '设备选择',
    description: '',
    topics: [],
  },
  pagesRead: 2,
  complete: true,
  comments: [
    { id: 'c1', text: '这种设备适合什么场景？' },
    { id: 'c2', text: '预算怎么安排？' },
  ],
});
const reply = (commentId = 'c1') => ({
  kind: 'reply_comments',
  replies: [{ commentId, reason: '相关问题', text: '可以先确认使用场景。' }],
});
const videoPlan = () => ({
  kind: 'video_comment',
  judgment: 'none_suitable',
  text: '选型时可以先明确实际场景。',
  reason: '无适合回复的评论',
});

const collection = (): CollectionPlanningInput => ({
  version: 2,
  requestId: 'collection-request',
  persona: { ...persona },
  replyLimit: 1,
  videos: [
    input(),
    {
      ...input(),
      video: { ...input().video, id: 'video-2' },
      comments: [{ id: 'last-comment', text: '最后采集的问题' }],
    },
  ].map(({ video, comments, pagesRead, complete }) => ({
    video,
    comments,
    pagesRead,
    complete,
    replyLimit: 1,
  })),
});
const lastSelection = () => ({
  kind: 'collection_comments',
  videos: [{ videoId: 'video-2', plan: reply('last-comment') }],
});

describe('public lead reply perspective', () => {
  const plan = (...texts: string[]): LeadGoalPlan => ({
    kind: 'lead_selection',
    selections: texts.map((text, i) => ({ commentId: String(i), reason: '相关需求', text })),
  });
  it('skips both the invitation and the first-person account without changing the recorded plan', () => {
    const original = plan(
      '欢迎来现场看看化妆氛围，想了解日常妆、造型细节也可以留言聊聊。',
      '我是记录这次在上海的化妆体验～店名就不直接挂啦，更想和大家聊聊妆感、过程和值不值的感受呀。',
    );
    expect(eligibleLeadSelections('comment_reply', original)).toEqual([]);
    expect(original.selections).toHaveLength(2);
    expect(eligibleLeadSelections('private_message', original)).toEqual(original.selections);
  });
  it('keeps third-party suggestions and questions in order, without rewriting them', () => {
    const mixed = plan(
      '去体验之前可以先问清楚包含哪些项目。',
      '你好呀！😊 欢迎您随时到店。',
      '我也想了解店名，可以问问博主吗？',
      '店名就不直接挂啦。',
      '你是想做日常妆还是拍照造型呀？',
      '这条视频是我拍的。',
      '我之前去过这家店。',
      '我就是视频作者。',
      '我们店可以预约。',
    );
    expect(eligibleLeadSelections('comment_reply', mixed)).toEqual(
      [0, 2, 4].map((i) => mixed.selections[i]),
    );
  });
  it('preserves text-free manual selections and rejects duplicate candidates before filtering', () => {
    const value = {
      ...input(),
      version: 3 as const,
      keywords: [],
      comments: input().comments.map((c) => ({ ...c, candidate: 1 })),
    };
    const first = { commentId: 'c1', reason: '相关需求' };
    const manual = validateLeadGoalPlan(
      { ...value, channel: 'manual' },
      { kind: 'lead_selection', selections: [first] },
    );
    expect(eligibleLeadSelections('manual', manual)).toEqual([first]);
    expect(() =>
      validateLeadGoalPlan(
        { ...value, channel: 'comment_reply' },
        {
          kind: 'lead_selection',
          selections: [
            { ...first, text: '欢迎来现场。' },
            { ...first, commentId: 'c2', text: '预算大概多少？' },
          ],
        },
      ),
    ).toThrow('AI_COMMENT_PLAN_INVALID');
  });
});

describe('whole collection planning', () => {
  it('presents all videos once and can select the final collected comment', async () => {
    let calls = 0;
    await expect(
      planCollectedComments(collection(), {
        signal: new AbortController().signal,
        generate: async (frozen) => {
          calls++;
          expect(frozen.videos).toHaveLength(2);
          expect(frozen.videos[1].comments[0].id).toBe('last-comment');
          expect(Object.isFrozen(frozen.videos[1].comments)).toBe(true);
          return lastSelection();
        },
      }),
    ).resolves.toEqual(lastSelection());
    expect(calls).toBe(1);
  });
  it('rejects a final video that has not completed before model generation', async () => {
    const value = collection();
    value.videos[1].complete = false;
    let calls = 0;
    await expect(
      planCollectedComments(value, {
        signal: new AbortController().signal,
        generate: async () => {
          calls++;
          return lastSelection();
        },
      }),
    ).rejects.toThrow('AI_COMMENT_COLLECTION_UNCONFIRMED');
    expect(calls).toBe(0);
  });
  it('enforces the task limit across videos', () => {
    expect(() =>
      validateCollectionPlan(collection(), {
        kind: 'collection_comments',
        videos: [{ videoId: 'video-1', plan: reply() }, ...lastSelection().videos],
      }),
    ).toThrow('AI_COMMENT_PLAN_INVALID');
  });
  it('keeps comment IDs in their original video namespace', () => {
    expect(() =>
      validateCollectionPlan(collection(), {
        kind: 'collection_comments',
        videos: [{ videoId: 'video-1', plan: reply('last-comment') }],
      }),
    ).toThrow('AI_COMMENT_PLAN_INVALID');
  });
  it.each([
    { kind: 'collection_comments', videos: [] },
    { kind: 'collection_comments', videos: [...lastSelection().videos, ...lastSelection().videos] },
    { kind: 'collection_comments', videos: [{ videoId: 'invented', plan: reply() }] },
    {
      kind: 'collection_comments',
      videos: [{ videoId: 'video-1', plan: { kind: 'skipped', reason: 'none' } }],
    },
    { ...lastSelection(), extra: true },
  ])('rejects invalid collection output %j', (output) =>
    expect(() => validateCollectionPlan(collection(), output)).toThrow('AI_COMMENT_PLAN_INVALID'),
  );
  it('allows a genuinely empty video to receive a model-approved fallback', async () => {
    const value = collection();
    value.videos[1].comments = [];
    const output = {
      kind: 'collection_comments',
      videos: [{ videoId: 'video-2', plan: videoPlan() }],
    };
    await expect(
      planCollectedComments(value, {
        signal: new AbortController().signal,
        generate: async () => output,
      }),
    ).resolves.toEqual(output);
  });
  it('discards a collection result returned after cancellation', async () => {
    const controller = new AbortController();
    await expect(
      planCollectedComments(collection(), {
        signal: controller.signal,
        generate: async () => {
          controller.abort(new Error('cancel-late'));
          return lastSelection();
        },
      }),
    ).rejects.toThrow('cancel-late');
  });
});

describe('AI commenting policy', () => {
  it('keeps an optional taskwide limit and spends reservations conservatively', () => {
    const value = {
      enabled: true,
      pages: { min: 1, max: 3 },
      replies: { min: 1, max: 3 },
      persona,
    };
    expect(commentingConfig(value)?.totalLimit).toBeUndefined();
    expect(commentingConfig({ ...value, totalLimit: 1 })?.totalLimit).toBe(1);
    expect(remainingCommentBudget(undefined, 100)).toBe(Infinity);
    expect(remainingCommentBudget(1, 0)).toBe(1);
    expect(remainingCommentBudget(1, 1)).toBe(0);
    expect(remainingCommentBudget(1, 3)).toBe(0);
    expect(remainingCommentBudget(5, 3)).toBe(2);
  });
  it.each([0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])(
    'rejects an invalid task limit %j',
    (totalLimit) => {
      expect(() =>
        commentingConfig({
          enabled: true,
          pages: { min: 1, max: 3 },
          replies: { min: 1, max: 3 },
          persona,
          totalLimit,
        }),
      ).toThrow('AI_COMMENT_RANGE_INVALID');
      expect(() => remainingCommentBudget(totalLimit, 0)).toThrow('AI_COMMENT_RANGE_INVALID');
    },
  );
  it.each([-1, 0.5, NaN, Infinity])('rejects an invalid reserved count %j', (count) =>
    expect(() => remainingCommentBudget(1, count)).toThrow('AI_COMMENT_RANGE_INVALID'),
  );
  it('defaults to independent 1–3 page and reply ranges', () => {
    expect(defaultCommentingRanges).toEqual({
      pages: { min: 1, max: 3 },
      replies: { min: 1, max: 3 },
    });
    expect(Object.isFrozen(defaultCommentingRanges.pages)).toBe(true);
  });
  it.each([undefined, null, { enabled: false }])(
    'leaves the manual flow disabled for %j',
    (value) => expect(commentingConfig(value)).toBeNull(),
  );
  it.each([
    { min: 0, max: 3 },
    { min: 4, max: 3 },
    { min: 1.5, max: 3 },
    { min: 1, max: Infinity },
    { min: 1, max: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects invalid ranges %j', (value) =>
    expect(() => integerRange(value)).toThrow('AI_COMMENT_RANGE_INVALID'),
  );
  it('samples both endpoints and preserves fixed budgets', () => {
    expect(sampleRange({ min: 1, max: 3 }, 0)).toBe(1);
    expect(sampleRange({ min: 1, max: 3 }, 0.999999)).toBe(3);
    expect(sampleRange({ min: 7, max: 7 }, 0.7)).toBe(7);
  });
  it.each([-0.1, 1, NaN, Infinity])('rejects invalid random input %j', (value) =>
    expect(() => sampleRange({ min: 1, max: 3 }, value)).toThrow('AI_COMMENT_RANDOM_INVALID'),
  );
  it('requires a saved persona', () => {
    expect(() =>
      commentingConfig({
        enabled: true,
        pages: { min: 1, max: 3 },
        replies: { min: 1, max: 3 },
        persona: { ...persona, rowVersion: undefined },
      }),
    ).toThrow('AI_COMMENT_PERSONA_REQUIRED');
  });
  it('does not fill the reply limit when fewer comments are suitable', () =>
    expect(validatePlan(input(), reply())).toEqual(reply()));
  it('rejects an invented comment ID', () =>
    expect(() => validatePlan(input(), reply('invented'))).toThrow('AI_COMMENT_PLAN_INVALID'));
  it('rejects duplicate selected IDs', () => {
    const plan = reply();
    plan.replies.push({ ...plan.replies[0] });
    expect(() => validatePlan(input(), plan)).toThrow('AI_COMMENT_PLAN_INVALID');
  });
  it('rejects an empty reply selection instead of treating it as a video-comment decision', () =>
    expect(() => validatePlan(input(), { kind: 'reply_comments', replies: [] })).toThrow(
      'AI_COMMENT_PLAN_INVALID',
    ));
  it('rejects a reply selection beyond the frozen upper limit', () => {
    const value = input();
    value.replyLimit = 1;
    expect(() =>
      validatePlan(value, {
        kind: 'reply_comments',
        replies: [...reply().replies, ...reply('c2').replies],
      }),
    ).toThrow('AI_COMMENT_PLAN_INVALID');
  });
  it.each([
    { ...reply(), text: 'mixed video branch' },
    { ...videoPlan(), replies: [] },
    { ...videoPlan(), judgment: 'model_failed' },
  ])('rejects mixed or failed-model output %j', (plan) =>
    expect(() => validatePlan(input(), plan)).toThrow('AI_COMMENT_PLAN_INVALID'),
  );
  it('accepts one explicit no-suitable-comments video decision', () =>
    expect(validatePlan(input(), videoPlan())).toEqual(videoPlan()));
  it('rejects an unconfirmed collection before generating', async () => {
    let called = false;
    await expect(
      planVideoComments(
        { ...input(), complete: false },
        {
          signal: new AbortController().signal,
          generate: async () => {
            called = true;
            return reply();
          },
        },
      ),
    ).rejects.toThrow('AI_COMMENT_COLLECTION_UNCONFIRMED');
    expect(called).toBe(false);
  });
  it('skips insufficient video context without calling the model', async () => {
    const value = input();
    value.video.title = '';
    let calls = 0;
    const result = await planVideoComments(value, {
      signal: new AbortController().signal,
      generate: async () => {
        calls++;
        return videoPlan();
      },
    });
    expect(result).toEqual({ kind: 'skipped', reason: 'VIDEO_CONTEXT_INSUFFICIENT' });
    expect(calls).toBe(0);
  });
  it('takes and deeply freezes its own input before awaiting generation', async () => {
    const value = input();
    const result = await planVideoComments(value, {
      signal: new AbortController().signal,
      generate: async (snapshot) => {
        value.comments[0].id = 'changed-by-caller';
        value.video.title = 'changed-by-caller';
        expect(Object.isFrozen(snapshot)).toBe(true);
        expect(Object.isFrozen(snapshot.comments[0])).toBe(true);
        expect(Object.isFrozen(snapshot.persona)).toBe(true);
        expect(snapshot.comments[0].id).toBe('c1');
        expect(snapshot.video.title).toBe('设备选择');
        await Promise.resolve();
        return reply();
      },
    });
    expect(result).toEqual(reply());
  });
  it('cancels before generation without a call', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancel-before'));
    let calls = 0;
    await expect(
      planVideoComments(input(), {
        signal: controller.signal,
        generate: async () => {
          calls++;
          return reply();
        },
      }),
    ).rejects.toThrow('cancel-before');
    expect(calls).toBe(0);
  });
  it('discards a late model result after cancellation', async () => {
    const controller = new AbortController();
    await expect(
      planVideoComments(input(), {
        signal: controller.signal,
        generate: async () => {
          controller.abort(new Error('cancel-late'));
          return reply();
        },
      }),
    ).rejects.toThrow('cancel-late');
  });
  it('propagates model failure without a fallback plan or another call', async () => {
    let calls = 0;
    await expect(
      planVideoComments(input(), {
        signal: new AbortController().signal,
        generate: async () => {
          calls++;
          throw new Error('MODEL_RESULT_UNKNOWN');
        },
      }),
    ).rejects.toThrow('MODEL_RESULT_UNKNOWN');
    expect(calls).toBe(1);
  });
  it('permits a successful empty comment collection to receive a video decision', async () => {
    const value = input();
    value.comments = [];
    await expect(
      planVideoComments(value, {
        signal: new AbortController().signal,
        generate: async () => videoPlan(),
      }),
    ).resolves.toEqual(videoPlan());
  });
  it('rejects duplicate source IDs before generation', async () => {
    const value = input();
    value.comments.push({ ...value.comments[0] });
    await expect(
      planVideoComments(value, {
        signal: new AbortController().signal,
        generate: async () => reply(),
      }),
    ).rejects.toThrow('AI_COMMENT_INVALID');
  });
  it('rejects over-capacity context instead of truncating its meaning', async () => {
    const value = input();
    value.comments = Array.from({ length: 20 }, (_, i) => ({
      id: String(i),
      text: '中'.repeat(1000),
    }));
    await expect(
      planVideoComments(value, {
        signal: new AbortController().signal,
        generate: async () => reply(),
      }),
    ).rejects.toThrow('AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED');
  });
});

describe('AI commenting generated text control boundaries', () => {
  it('rejects forbidden C0 controls throughout generated text', () => {
    for (let code = 0; code < 32; code++) {
      if ([9, 10, 13].includes(code)) continue;
      expect(() =>
        validatePlan(input(), {
          kind: 'skipped',
          reason: 'a' + String.fromCharCode(code) + 'b',
        }),
      ).toThrow('AI_COMMENT_INVALID');
    }
  });
  it('retains permitted tab, newline, carriage return and Unicode content', () => {
    for (const character of ['\t', '\n', '\r', '😀', '\u007f']) {
      const reason = 'a' + character + 'b';
      expect(validatePlan(input(), { kind: 'skipped', reason })).toEqual({
        kind: 'skipped',
        reason,
      });
    }
  });
});
