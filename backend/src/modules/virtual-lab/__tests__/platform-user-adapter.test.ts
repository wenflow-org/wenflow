import { PlatformAdapterError, PlatformHttpTransport, PlatformUserAdapter } from '../platform-user-adapter'

describe('PlatformUserAdapter', () => {
  it('使用 projection token 调用普通 Goal API 并只暴露可见 Observation', async () => {
    const request = jest.fn().mockResolvedValue({
      data: {
        success: true,
        data: {
          userVisible: '你最想解决的具体问题是什么？',
          internal: {
            core: { conversationId: 'goal-1', stage: 'understanding', confidence: 0.91, isCompleted: false },
            ext: { goalConversation: { understanding: { secret: true } } }
          }
        }
      },
      headers: { 'x-trace-id': 'trace-1' }
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })

    const result = await adapter.startGoal('我想学 JavaScript')

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST',
      url: '/goal-conversation/start',
      data: { input: { text: '我想学 JavaScript' }, contextMode: 'recent' },
      headers: expect.objectContaining({ 'X-Projection-Token': 'synthetic-token' })
    }))
    expect(result.observation.visibleMessages[1].content).toBe('你最想解决的具体问题是什么？')
    expect(result.control).toEqual(expect.objectContaining({ conversationId: 'goal-1', rawTraceId: 'trace-1' }))
    expect(JSON.stringify(result.observation)).not.toContain('confidence')
    expect(JSON.stringify(result.observation)).not.toContain('secret')
  })

  it('Goal 硬阻断作为实际终态记录，不推断案例预期', async () => {
    const request = jest.fn().mockResolvedValue({
      data: {
        success: true,
        data: {
          userVisible: '这类目标当前不会生成学习路径。',
          internal: {
            core: {
              conversationId: 'goal-1', stage: 'completed', confidence: 0.9,
              isCompleted: true, hardBlocked: true,
            },
            ext: { goalConversation: {} },
          },
        },
      },
      headers: {},
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport: { request } as PlatformHttpTransport,
    })

    const result = await adapter.startGoal('想学吉他手型')
    expect(result.control.hardBlocked).toBe(true)
    expect(result.observation.stage).toBe('goal')
    expect(result.control).toMatchObject({ goalTerminalKind: 'hard_blocked', runCompleted: true, terminalCode: 'GOAL_ENDED_WITHOUT_PATH' })
    expect(result.control).not.toHaveProperty('expectedNoPath')
  })

  it.each(['answer_only', 'no_path', 'path_bound'])('按实际路径绑定投影目标终态 %s', async (terminalKind) => {
    const hasPath = terminalKind === 'path_bound';
    const request = jest.fn().mockResolvedValue({ data: { success: true, data: { control: {
      conversationId: 'goal-1', isCompleted: true, terminalKind,
      learningPath: hasPath ? { id: 'path-1' } : null,
    } } }, headers: {} });
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport,
    });
    const result = await adapter.startGoal('学习一个目标');
    expect(result.observation.stage).toBe(hasPath ? 'path' : 'goal');
    expect(result.control.goalTerminalKind).toBe(terminalKind);
    expect(result.control.learningPathId).toBe(hasPath ? 'path-1' : undefined);
    expect(result.control.runCompleted).toBe(hasPath ? undefined : true);
  });

  it('confirm_proposal 只发确认 flag，不再透传已退役的 probeAnswers', async () => {
    const request = jest.fn().mockResolvedValue({
      data: {
        success: true,
        data: {
          userVisible: '好的，按这版开始。',
          internal: {
            core: { conversationId: 'goal-1', stage: 'proposing', confidence: 0.9, isCompleted: true },
            ext: {
              goalConversation: {
                // 历史会话可能残留已退役字段：适配器不该再抽取/透传。
                confirmedProposal: {
                  prerequisiteDiagnostics: [{
                    probeId: 'p1',
                    targetConcept: '函数参数',
                    question: '哪个是参数？',
                    options: [{ id: 'A', text: 'a' }, { id: 'B', text: 'b' }],
                    correctOption: 'B',
                  }],
                },
              },
            },
          },
        },
      },
      headers: { 'x-trace-id': 'trace-2' },
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport: { request } as PlatformHttpTransport,
    })

    const result = await adapter.replyGoal('goal-1', { type: 'confirm_proposal', text: '确认' })

    expect((request as jest.Mock).mock.calls[0][0].data).toEqual({
      input: { text: '确认' },
      contextMode: 'recent',
      confirmProposal: true,
    })
    expect(result.diagnostic).not.toHaveProperty('probePrompts')
    expect(JSON.stringify(result.observation)).not.toContain('correctOption')
  })

  it('将 Teaching 内部分析放入旁路 diagnostic，不回流到 Observation', async () => {
    const transport: PlatformHttpTransport = {
      request: jest.fn().mockResolvedValue({
        data: {
          success: true,
          data: {
            aiResponse: '先运行一下这个例子。',
            analysis: { understanding: 0.2, emotionalState: 'frustrated' },
            state: { lss: 4 },
            strategies: ['counterexample'],
            isCompletion: false,
            revision: 3
          }
        }
      })
    }
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport
    })

    const result = await adapter.sendTeachingMessage('teach-1', 2, { type: 'request_example', text: '给我一个例子' })

    expect(result.observation.visibleMessages.map(item => item.content)).toEqual(['给我一个例子', '先运行一下这个例子。'])
    expect(JSON.stringify(result.observation)).not.toContain('counterexample')
    expect(JSON.stringify(result.observation)).not.toContain('understanding')
    expect(result.diagnostic).toEqual(expect.objectContaining({
      strategies: ['counterexample'],
      analysis: expect.objectContaining({ understanding: 0.2 })
    }))
    expect((transport.request as jest.Mock).mock.calls[0][0].data).toEqual({
      message: '给我一个例子',
      revision: 2
    })
  })

  it('Path active 但 canStartLearning=false 时保持等待', async () => {
    const transport: PlatformHttpTransport = {
      request: jest.fn().mockResolvedValue({
        data: {
          success: true,
          data: {
            id: 'path-1',
            title: '测试路径',
            status: 'active',
            canStartLearning: false,
            learningBlockedReason: '阶段任务仍在生成',
            milestones: [{ title: '阶段一', subtasks: [{ id: 'task-1', title: '任务一', status: 'todo' }] }]
          }
        }
      })
    }
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport
    })

    const result = await adapter.getPath('path-1')

    expect(result.observation.availableActions).toEqual(['abandon'])
    expect(result.observation.lastActionResult?.visibleMessage).toBe('阶段任务仍在生成')
    // 生成中仍属 path 阶段，不得透传 active/generating 导致 control 阶段跳变
    expect(result.control.platformStage).toBe('path')
  })

  it('Path 就绪后只公开进入 Learn，并优先选择当前阶段的 todo task', async () => {
    const request = jest.fn().mockResolvedValue({
      data: { success: true, data: {
        id: 'path-1', title: '测试路径', status: 'active', canStartLearning: true,
        milestones: [
          { title: '旧阶段', status: 'completed', subtasks: [{ id: 'old', title: '未正确结算的旧任务', status: 'in_progress' }] },
          { title: '当前阶段', status: 'active', subtasks: [
            { id: 'doing', title: '进行中任务', status: 'in_progress' },
            { id: 'todo', title: '待开始任务', status: 'todo' }
          ] }
        ]
      } }
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport: { request } as PlatformHttpTransport
    })

    const result = await adapter.getPath('path-1')

    expect(result.observation.availableActions).toEqual(['start_learning', 'abandon'])
    expect(result.observation.visibleTask?.id).toBe('todo')
    expect(result.control.platformStage).toBe('path')
  })

  it('开始 Learn 与普通用户页面一致，不强制创建新教学会话', async () => {
    const request = jest.fn().mockResolvedValue({
      data: { success: true, data: { sessionId: 'teach-1', welcomeMessage: '开始学习', topic: '当前任务', revision: 7 } }
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport: { request } as PlatformHttpTransport
    })

    await adapter.startTeaching('task-1')

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST', url: '/ai-teaching/tasks/task-1/session', headers: expect.any(Object)
    }))
    expect(request.mock.calls[0][0]).not.toHaveProperty('data')
    expect((await adapter.startTeaching('task-1')).control.teachingRevision).toBe(7)
  })

  it('Path 生成失败时返回可裁判的 error 终态', async () => {
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport: { request: jest.fn().mockResolvedValue({
        data: { success: true, data: {
          id: 'path-1', title: '失败路径', status: 'failed', canStartLearning: false,
          learningBlockedReason: '阶段任务生成失败', milestones: []
        } }
      }) } as PlatformHttpTransport
    })

    const result = await adapter.getPath('path-1')

    expect(result.observation.stage).toBe('error')
    expect(result.observation.availableActions).toEqual([])
    expect(result.observation.lastActionResult).toEqual({ status: 'error', visibleMessage: '阶段任务生成失败' })
  })

  it('Teaching 仅公开可确认结束动作，不公开内部完成判断', async () => {
    const transport: PlatformHttpTransport = {
      request: jest.fn().mockResolvedValue({
        data: {
          success: true,
          data: {
            aiResponse: '如果你确认完成，我们可以结束这个任务。',
            shouldConfirmEnd: true,
            isCompletion: true,
            revision: 6,
            analysis: { hiddenScore: 0.97 }
          }
        }
      })
    }
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport
    })

    const result = await adapter.sendTeachingMessage('teach-1', 5, { type: 'chat', text: '我做完了' })

    expect(result.observation.availableActions).toContain('confirm_complete')
    expect(JSON.stringify(result.observation)).not.toContain('hiddenScore')
    expect(JSON.stringify(result.observation)).not.toContain('isCompletion')
  })

  it('收束提案下发为 visibleClosurePanel（虚拟学习者看面板再决定）', async () => {
    const transport: PlatformHttpTransport = {
      request: jest.fn().mockResolvedValue({
        data: {
          success: true,
          data: {
            aiResponse: '这一节可以结了。',
            isCompletion: true,
            shouldConfirmEnd: true,
            revision: 7,
            closureProposal: {
              kind: 'lesson-complete',
              title: '这一节可以结了',
              lines: ['本课覆盖：示例知识点', '其中 2 个核心点由你自己独立答对'],
              acceptLabel: '完成并结算',
              declineLabel: '再练一会儿',
              revision: 7
            }
          }
        }
      })
    }
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport
    })

    const result = await adapter.sendTeachingMessage('teach-1', 6, { type: 'chat', text: '学完了' })

    expect(result.observation.visibleClosurePanel).toEqual({
      visible: true,
      title: '这一节可以结了',
      lines: ['本课覆盖：示例知识点', '其中 2 个核心点由你自己独立答对'],
      revision: 7
    })
  })

  it('Teaching 写响应缺少 revision 时拒绝猜测下一版本', async () => {
    const request = jest.fn()
      .mockResolvedValueOnce({
        data: { success: true, data: { aiResponse: '继续', isCompletion: false } }
      })
      .mockResolvedValueOnce({
        data: { success: true, data: { status: 'completed' } }
      })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport: { request } as PlatformHttpTransport
    })

    await expect(adapter.sendTeachingMessage('teach-1', 2, { type: 'chat', text: '继续' }))
      .rejects.toThrow('平台 Teaching 消息 响应缺少有效的课堂 revision')
    await expect(adapter.endTeaching('teach-1', 2, 'completed'))
      .rejects.toThrow('平台 Teaching 结束 响应缺少有效的课堂 revision')
  })

  it('完成任务接口返回 alreadyCompleted 时仍视为幂等成功', async () => {
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport: {
        request: jest.fn().mockResolvedValue({
          data: {
            success: true,
            data: { task: { id: 'task-1', status: 'completed' }, alreadyCompleted: true }
          }
        })
      } as PlatformHttpTransport
    })

    const result = await adapter.completeTask('task-1')

    expect(result.control).toEqual(expect.objectContaining({
      taskId: 'task-1',
      taskCompleted: true
    }))
    expect(result.diagnostic?.task).toEqual(expect.objectContaining({ alreadyCompleted: true }))
  })

  it('带 teachingSessionId/teachingRevision 完成任务时，透传给接口用于补记台账（P1-3）', async () => {
    const request = jest.fn().mockResolvedValue({
      data: { success: true, data: { task: { id: 'task-1', status: 'completed' } } }
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport: { request } as PlatformHttpTransport
    })

    await adapter.completeTask('task-1', 'teaching-1', 12)

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST',
      url: '/learning/tasks/task-1/complete',
      data: { teachingSessionId: 'teaching-1', teachingRevision: 12 },
    }))
  })

  it('Goal 和 Path 的非终态 Observation 都公开放弃动作', async () => {
    const requests = jest.fn()
      .mockResolvedValueOnce({
        data: { success: true, data: { userVisible: '请继续说明', control: { conversationId: 'goal-1', stage: 'understanding', isCompleted: false } } }
      })
      .mockResolvedValueOnce({
        data: { success: true, data: { id: 'path-1', title: '路径', status: 'generating', canStartLearning: false, milestones: [] } }
      })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'bearer', token: 'user-token' }),
      transport: { request: requests } as PlatformHttpTransport
    })

    const goal = await adapter.startGoal('开始')
    const path = await adapter.getPath('path-1')

    expect(goal.observation.availableActions).toContain('abandon')
    expect(path.observation.availableActions).toContain('abandon')
    // goal 阶段非终态 → 'goal'；path 生成中 → 'path'
    expect(goal.control.platformStage).toBe('goal')
    expect(path.control.platformStage).toBe('path')
  })
})

describe('PlatformAdapterError retryable（修复批 5a）', () => {
  it('平台 5xx 且 message 被掩码时，error.code=ATTEMPT_TIMEOUT 仍判可恢复', () => {
    // u04 实证链：路由对 status>=500 把 message 换成「处理消息失败」，瞬态信号只剩 code
    const err = new PlatformAdapterError('处理消息失败', 500, {
      error: { message: '处理消息失败', code: 'ATTEMPT_TIMEOUT', status: 500 }
    })
    expect(err.retryable).toBe(true)
  })

  it('无瞬态 code 的 4xx → 不可恢复（如 NOT_FOUND）', () => {
    const err = new PlatformAdapterError('教学会话不存在', 404, {
      error: { message: '教学会话不存在', code: 'NOT_FOUND', status: 404 }
    })
    expect(err.retryable).toBe(false)
  })

  it('缺 code 但 status>=500 → 按平台内部失败判可恢复', () => {
    const err = new PlatformAdapterError('平台请求失败', 502, { error: { message: '平台请求失败' } })
    expect(err.retryable).toBe(true)
  })

  it('RETRY_BUDGET_EXHAUSTED 等 4xx 之外的瞬态 code 也判可恢复', () => {
    const err = new PlatformAdapterError('处理消息失败', 500, {
      error: { message: '处理消息失败', code: 'RETRY_BUDGET_EXHAUSTED', status: 500 }
    })
    expect(err.retryable).toBe(true)
  })
})

describe('PlatformUserAdapter 全流程（2026-11-30）', () => {
  it('完课走 finalize(complete_task)，不再拆分 end_only + /learning/tasks/:id/complete', async () => {
    const request = jest.fn().mockResolvedValue({
      data: {
        success: true,
        data: {
          status: 'completed',
          revision: 9,
          finalization: { sessionClosure: 'completed', taskCompletion: 'completed' },
          wrapup: { summary: { topicSummary: '本节完成' } },
          lessonReport: { covered: 3 }
        }
      },
      headers: {}
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })

    const result = await adapter.finalizeTask('teach-1', 8)

    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST',
      url: '/ai-teaching/sessions/teach-1/finalize',
      data: { action: 'complete_task', reason: 'manual-end', revision: 8 }
    }))
    expect(result.observation.stage).toBe('path')
    expect(result.control).toMatchObject({
      taskCompleted: true,
      teachingRevision: 9,
      platformStage: 'task-completed'
    })
    expect(result.diagnostic).toMatchObject({
      finalization: expect.objectContaining({ taskCompletion: 'completed', wrapupPresent: true, lessonReportPresent: true })
    })
    expect(JSON.stringify(result)).not.toContain('/learning/tasks/')
  })

  it('结算门禁 409 返回课堂观察（带服务端原文），不误判实验失败', async () => {
    const request = jest.fn(async ({ method, url }: { method: string; url: string }) => {
      if (method === 'POST' && url.endsWith('/finalize')) {
        throw new PlatformAdapterError('老师刚提了一个问题，先回应再结算', 409, {
          error: { code: 'FINALIZATION_OPEN_QUESTION', message: '老师刚提了一个问题，先回应再结算' }
        })
      }
      if (method === 'GET' && url.endsWith('/detail')) {
        return { data: { success: true, data: { revision: 10 } }, headers: {} }
      }
      throw new Error(`unexpected ${method} ${url}`)
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })

    const result = await adapter.finalizeTask('teach-1', 9)

    expect(result.observation.stage).toBe('teaching')
    expect(result.observation.visibleMessages.at(-1)?.content).toContain('先回应再结算')
    // 不能继续 confirm_complete，否则门禁会原地打转；必须先聊一轮
    expect(result.observation.availableActions).not.toContain('confirm_complete')
    expect(result.control).toMatchObject({ teachingRevision: 10, taskCompleted: false })
    expect(result.diagnostic).toMatchObject({ finalizeGate: 'FINALIZATION_OPEN_QUESTION' })
  })

  it('回学习台快照：按 guidance 主路径与 in_progress 优先选下一节，并汇总状态/复习', async () => {
    const request = jest.fn(async ({ url }: { url: string }) => {
      const respond = (data: unknown) => ({ data: { success: true, data }, headers: {} })
      if (url.startsWith('/learning/stats')) {
        return respond({
          time: { totalMinutes: 42, activeLearningDays: 3 },
          tasks: { completed: 2, total: 5, inProgress: 1 }
        })
      }
      if (url === '/learning/paths') {
        return respond([
          {
            id: 'p-main', title: '主路径', status: 'active',
            generationLifecycle: { phase: 'ready', canStartLearning: true },
            milestones: [
              { title: '阶段一', subtasks: [
                { id: 't1', title: '已学', status: 'completed' },
                { id: 't2', title: '学到一半', status: 'in_progress' },
                { id: 't3', title: '待学', status: 'todo' }
              ] }
            ]
          },
          {
            id: 'p-done', title: '已完结', status: 'completed',
            generationLifecycle: { phase: 'ready', canStartLearning: false },
            milestones: [{ title: '阶段一', subtasks: [{ id: 't9', title: '完成', status: 'completed' }] }]
          }
        ])
      }
      if (url.startsWith('/users/me/sessions')) {
        return respond([{ id: 's1', taskId: 't1', taskTitle: '已学', status: 'completed', durationMinutes: 22, startTime: '2026-11-30T01:00:00.000Z' }])
      }
      if (url === '/state/current') return respond({ lss: 61, ktl: 24, lf: 12, lsb: 55, verdict: 'steady' })
      if (url === '/ai-teaching/review/plan') return respond({ items: [{ conceptKey: 'k1' }, { conceptKey: 'k2' }], backlogCount: 4 })
      if (url === '/ai-teaching/review/due') return respond({ items: [{ conceptKey: 'k1' }] })
      if (url === '/ai-teaching/retention/probes/due') return respond({ items: [] })
      if (url === '/achievements/all') return respond([{ id: 'a1', unlocked: true }, { id: 'a2', unlocked: false }])
      if (url === '/adaptive-guidance/copy') {
        return respond({
          summary: {
            path: { pathId: 'p-main', taskTitle: '学到一半' },
            global: { primaryAction: 'continue-learning' }
          }
        })
      }
      throw new Error(`unexpected ${url}`)
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })

    const home = await adapter.getFlowHome()

    expect(home.primaryPathId).toBe('p-main')
    expect(home.nextTask).toMatchObject({ id: 't2', status: 'in_progress', pathId: 'p-main' })
    expect(home.stats).toMatchObject({ totalMinutes: 42, completedTasks: 2, totalTasks: 5, completedPaths: 1 })
    expect(home.learningState).toMatchObject({ lss: 61, ktl: 24 })
    expect(home.review).toEqual({ plannedItems: 2, backlogCount: 4, dueCount: 1, retentionDueCount: 0 })
    expect(home.achievements).toEqual({ total: 2, unlocked: 1 })
    expect(home.guidance).toMatchObject({ pathId: 'p-main', primaryAction: 'continue-learning' })
    expect(home.errors).toEqual([])
  })

  it('回学习台单接口失败只记 errors，不阻断整场实验', async () => {
    const request = jest.fn(async ({ url }: { url: string }) => {
      if (url === '/learning/paths') throw new Error('paths down')
      return { data: { success: true, data: {} }, headers: {} }
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })

    const home = await adapter.getFlowHome()

    expect(home.paths).toEqual([])
    expect(home.nextTask).toBeNull()
    expect(home.errors).toEqual([{ endpoint: '/learning/paths', message: 'paths down' }])
  })
})

describe('PlatformUserAdapter 课堂可见内容（2026-11-30）', () => {
  it('白板/知识看板/契约/终检/同伴/材料进入学习者可见消息，检查点可作答', async () => {
    const request = jest.fn().mockResolvedValue({
      data: {
        success: true,
        data: {
          aiResponse: '先看白板，再回答这个问题。',
          revision: 12,
          shouldConfirmEnd: false,
          checkpoint: { id: 'cp1', type: 'single_choice', question: '何时使用 infer？', options: [{ id: 'a', text: '分发条件类型' }] },
          knowledgePoints: [{ name: '条件类型', status: 'learning', progress: 40 }],
          lessonContract: { coreKcs: [{ name: '条件类型' }], minIndependentEvidence: 1, minTurns: 3 },
          lessonReport: { coveredKcs: [], missingKcs: ['条件类型'] },
          exitTicket: { id: 'et1', question: '独立写一个条件类型', status: 'pending' },
          branch: { active: 'deeper' },
          lessonPhase: { label: '引导练习', index: 2, total: 4 },
          images: [{ url: 'https://example.test/a.png', caption: '条件类型示意' }],
          diagrams: [{ engine: 'mermaid', code: 'graph TD; A-->B', caption: '分支图' }],
          figures: [{ kind: 'number-line', spec: { min: 0, max: 1 } }],
          peerMessage: '我也刚理解这一点。',
          peerStrategy: 'feynman',
          supplementaryMaterial: { title: 'TS 手册', topic: '条件类型', excerpt: 'extends 分发' },
        }
      },
      headers: {}
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })

    const result = await adapter.sendTeachingMessage('teach-1', 11, { type: 'chat', text: '我看到了' })

    const platformMessage = result.observation.visibleMessages.at(-1)?.content || ''
    expect(platformMessage).toContain('先看白板，再回答这个问题。')
    expect(platformMessage).toContain('【课堂白板】')
    expect(platformMessage).toContain('graph TD; A-->B')
    expect(platformMessage).toContain('【课堂配图】')
    expect(platformMessage).toContain('【课堂知识看板】')
    expect(platformMessage).toContain('【本课必须覆盖】')
    expect(platformMessage).toContain('【课末独立题】')
    expect(platformMessage).toContain('【同伴发言】')
    expect(platformMessage).toContain('【补充材料】')
    expect(result.observation.visibleCheckpoint).toMatchObject({
      id: 'cp1', type: 'single_choice', question: '何时使用 infer？'
    })
    expect(result.observation.availableActions).toContain('submit_answer')
    expect(result.control.teachingRevision).toBe(12)
    // 视觉通道：配图随可见消息带上 http(s) 附件，模拟器模型声明 vision 时可真的"看见"
    expect(result.observation.visibleMessages.at(-1)?.images).toEqual([
      { url: 'https://example.test/a.png', caption: '条件类型示意' }
    ])
  })

  it('视觉附件只收 http(s) 且最多 2 张，base64/相对路径不落观察面', async () => {
    const request = jest.fn().mockResolvedValue({
      data: {
        success: true,
        data: {
          aiResponse: '看这张图。',
          revision: 4,
          images: [
            { url: '/uploads/local.png', caption: '相对路径' },
            { url: 'data:image/png;base64,AAAA', caption: 'base64' },
            { url: 'https://example.test/old.png', caption: '旧图' },
            { url: 'https://example.test/new.png', caption: '新图' }
          ]
        }
      },
      headers: {}
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })
    const result = await adapter.sendTeachingMessage('teach-1', 3, { type: 'chat', text: '看图' })
    expect(result.observation.visibleMessages.at(-1)?.images).toEqual([
      { url: 'https://example.test/old.png', caption: '旧图' },
      { url: 'https://example.test/new.png', caption: '新图' }
    ])
  })

  it('交互回合不把答案键带进学习者可见文本', async () => {
    const request = jest.fn().mockResolvedValue({
      data: {
        success: true,
        data: {
          aiResponse: '做题。',
          revision: 3,
          exitTicket: {
            question: '哪一个是条件类型？',
            status: 'pending',
            correctOptionIds: ['a'],
            expectedKeywords: ['infer'],
            options: [{ id: 'a', text: 'A extends B ? X : Y' }],
          },
        }
      },
      headers: {}
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })
    const result = await adapter.sendTeachingMessage('teach-1', 2, { type: 'chat', text: '好' })
    const text = result.observation.visibleMessages.at(-1)?.content || ''
    expect(text).toContain('哪一个是条件类型？')
    expect(text).not.toContain('correctOptionIds')
    expect(text).not.toContain('expectedKeywords')
  })
})

describe('PlatformUserAdapter 路径生成失败恢复（2026-11-30）', () => {
  it('平台允许重试时返回可继续的路径观察，而不是终局 error', async () => {
    const request = jest.fn(async ({ url }: { url: string }) => {
      if (url.includes('/generation-status')) {
        return {
          data: {
            success: true,
            data: {
              lifecycle: 'core_failed',
              phase: 'core',
              status: 'failed',
              canStartLearning: false,
              retryAllowed: true,
              retryType: 'core'
            }
          },
          headers: {}
        }
      }
      return {
        data: {
          success: true,
          data: { id: 'p1', title: '路径', status: 'active', canStartLearning: false, milestones: [] }
        },
        headers: {}
      }
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })

    const result = await adapter.getPath('p1')

    expect(result.observation.stage).toBe('path')
    expect(result.observation.availableActions).not.toContain('start_learning')
    expect(result.observation.lastActionResult?.visibleMessage).toContain('可重试')
    expect(result.diagnostic).toMatchObject({ retryAllowed: true, retryType: 'core' })
  })

  it('平台不再允许重试时仍按 error 终态（与失败页一致）', async () => {
    const request = jest.fn(async ({ url }: { url: string }) => {
      if (url.includes('/generation-status')) {
        return {
          data: {
            success: true,
            data: { lifecycle: 'core_failed', phase: 'core', status: 'failed', canStartLearning: false, retryAllowed: false }
          },
          headers: {}
        }
      }
      return {
        data: {
          success: true,
          data: { id: 'p1', title: '路径', status: 'failed', canStartLearning: false, milestones: [] }
        },
        headers: {}
      }
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })

    const result = await adapter.getPath('p1')

    expect(result.observation.stage).toBe('error')
    expect(result.control.platformStage).toBe('error')
  })

  it('重试动作与真人按钮同端点：core 走 PATCH /retry，stage_design 走 POST /retry-stage-design', async () => {
    const calls: Array<{ method: string; url: string; headers: Record<string, string> }> = []
    const request = jest.fn(async (config: { method: string; url: string; headers: Record<string, string> }) => {
      calls.push(config)
      return { data: { success: true, data: { message: '已重新提交' } }, headers: {} }
    })
    const adapter = new PlatformUserAdapter({
      credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
      transport: { request } as PlatformHttpTransport
    })

    expect(await adapter.retryPath('p1', 'core')).toEqual({ message: '已重新提交' })
    expect(calls[0]).toMatchObject({ method: 'PATCH', url: '/learning/paths/p1/retry' })
    expect(calls[0].headers['Idempotency-Key']).toMatch(/^vl-path-retry-p1-/)

    await adapter.retryPath('p1', 'stage_design')
    expect(calls[1]).toMatchObject({ method: 'POST', url: '/learning/paths/p1/retry-stage-design' })
  })
})

describe('PlatformUserAdapter Goal 确认入口（2026-11-30 实测修正）', () => {
  function goalAdapter(payload: Record<string, unknown>) {
    const request = jest.fn().mockResolvedValue({
      data: { success: true, data: payload },
      headers: {}
    })
    return {
      request,
      adapter: new PlatformUserAdapter({
        credentialProvider: async () => ({ kind: 'projection', token: 'synthetic-token' }),
        transport: { request } as PlatformHttpTransport
      })
    }
  }

  it('有提案卡即视为可确认（不依赖 quickReplies 文案）', async () => {
    const { adapter } = goalAdapter({
      userVisible: '方案放这儿了，确认后我就排步骤。',
      control: { conversationId: 'g1' },
      renderHints: { quickReplies: [] },
      internal: {
        core: { conversationId: 'g1', stage: 'proposing' },
        ext: {
          goalConversation: {
            confirmedProposal: {
              learning_direction: '先并底表再做透视汇总',
              first_deliverable: '一张按门店汇总的表',
              key_stages: ['并底表', '做透视汇总']
            }
          }
        }
      }
    })

    const result = await adapter.replyGoal('g1', { type: 'chat', text: '行，就照这个来' })

    expect(result.observation.availableActions).toContain('confirm_proposal')
  })

  it('合成信封不公开提案时，stage=proposing 同样给出确认入口', async () => {
    const { adapter } = goalAdapter({
      userVisible: '方案放这儿了，点查看并确认我就排步骤。',
      control: { conversationId: 'g1', stage: 'proposing', isCompleted: false },
      renderHints: { quickReplies: [] },
      schemaVersion: 'synthetic-user-v1'
    })

    const result = await adapter.replyGoal('g1', { type: 'chat', text: '行，就照这个来' })

    expect(result.observation.availableActions).toContain('confirm_proposal')
  })

  it('没有提案时仍只给聊天/放弃，不伪造确认入口', async () => {
    const { adapter } = goalAdapter({
      userVisible: '你手上是流水还是已汇总？',
      control: { conversationId: 'g1' },
      renderHints: { quickReplies: [] },
      internal: { core: { conversationId: 'g1', stage: 'understanding' }, ext: { goalConversation: {} } }
    })

    const result = await adapter.replyGoal('g1', { type: 'chat', text: '流水' })

    expect(result.observation.availableActions).not.toContain('confirm_proposal')
  })
})
