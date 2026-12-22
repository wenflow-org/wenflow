/** 2026-12-22：当堂历史重复 → softValidate 软失败（带重写指令重试一次），学生要回顾时豁免。 */
import { describe, expect, it } from '@jest/globals';
import { teachingTurnPromptSpec } from '../index';
import type { TeachingTurnInput } from '../types';

const repeated = '**单看动词会被骗**：目标里写了「分析」，可对象只是一个孤立术语，它照样停在低层。';
const previousReply = '这就说到认知层级怎么判：看两样东西——动词和对象的复杂度。「说出三种岩石的名字」，动词低、对象是孤立名词，层级就低。' + repeated + ' 你这么看下来，背古诗那个例子怎么算？';
const repeatedReply = '背古诗这个例子挑得好。' + repeated + ' 那如果目标是「解释这三类岩石的形成条件有什么不同」，层级算哪一层？';
const parsed = { reply: repeatedReply, analysis: {}, knowledge: { points: [] }, control: {} };

function inputWithLastUser(content: string): TeachingTurnInput {
  return {
    messages: [
      { role: 'user', content: '背古诗……老师非让我们小组讨论作者为什么这么写。' },
      { role: 'assistant', content: previousReply },
      { role: 'user', content },
    ],
    boardPresent: false,
  } as unknown as TeachingTurnInput;
}

describe('teaching-turn 段级重复 softValidate（2026-12-22）', () => {
  it('本轮 reply 整段复述上一轮 → 软失败 TEACHING_TURN_REPLY_REPEATS_RECENT，带重复段供重写', () => {
    const result = teachingTurnPromptSpec.softValidateParsedOutput!(parsed, inputWithLastUser('估计就是背下来吧'));
    expect(result).toMatchObject({ valid: false, failureReason: 'TEACHING_TURN_REPLY_REPEATS_RECENT' });
    expect(result.violations?.join(' ')).toContain('单看动词会被骗');
  });

  it('学生明确要求「再讲一遍」→ 允许回顾，不触发去重重调', () => {
    const result = teachingTurnPromptSpec.softValidateParsedOutput!(parsed, inputWithLastUser('老师，你再讲一遍认知层级怎么判的吧'));
    expect(result).toEqual({ valid: true });
  });

  it('没有历史 / 正常新内容 → valid', () => {
    const fresh = { reply: '换个角度：如果目标是「解释这三类岩石的形成条件有什么不同」，层级算哪一层？', analysis: {}, knowledge: { points: [] }, control: {} };
    const result = teachingTurnPromptSpec.softValidateParsedOutput!(fresh, inputWithLastUser('估计就是背下来吧'));
    expect(result).toEqual({ valid: true });
  });
});
