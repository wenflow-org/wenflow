/**
 * 课堂可见内容 → 虚拟学习者可读文本。
 *
 * 真人在教室里同时看到：老师正文、白板（Mermaid 结构图 / 位置线图）、配图、
 * 知识看板、课堂契约与进度、课末独立题、同伴发言、补充材料。虚拟学习者只有
 * 文本上下文，所以这里做**确定性序列化**：不改教师原文，不改前端渲染，只把
 * 学生屏幕上真实存在的信息压成一段附在教师消息末尾，避免学员回「图在哪」。
 *
 * 本模块同时服务 assisted（simulation.learn.steps）与 blackbox（platform-user-adapter），
 * 两条轨道的可见口径必须同源。
 */

export type TeacherWhiteboardSource = {
  diagrams?: unknown[]
  figures?: unknown[]
  images?: unknown[]
}

export type ClassroomArtifactsSource = {
  images?: unknown[]
  /** 持久白板的学生可见面（本轮未重发 figure 时也要让学习者看到板还在） */
  board?: unknown
  figures?: unknown[]
  knowledgePoints?: unknown[]
  lessonContract?: unknown
  lessonReport?: unknown
  exitTicket?: unknown
  branch?: unknown
  lessonPhase?: unknown
  peerMessage?: unknown
  peerStrategy?: unknown
  supplementaryMaterial?: unknown
  advisory?: unknown
}

/** 单条可见消息随带配图上限（与视觉通道的单条消息容量对齐，保留最近的） */
export const MAX_VISIBLE_IMAGES = 2

/**
 * 课堂配图 → 视觉附件白名单（2026-11-30 黑盒视觉通道）。
 *
 * 观察面只收 http(s)：相对路径网关不认，base64 会把 stageResults 与公开轨迹撑爆。
 * 这里只做形状收敛，不做模型能力判断——未声明 vision 的模型由 prompt-composer 摘图回退。
 */
export function sanitizeVisibleImages(images: unknown): Array<{ url: string; caption: string | null }> {
  if (!Array.isArray(images)) return []
  return images
    .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
    .map((item) => ({
      url: typeof item.url === 'string' ? item.url.trim() : '',
      caption: typeof item.caption === 'string' && item.caption.trim()
        ? item.caption.trim().slice(0, 120)
        : null,
    }))
    .filter((image) => /^https?:\/\//i.test(image.url))
    .slice(-MAX_VISIBLE_IMAGES)
}

/** 递归剔除答案键（服务端出口已剥离；这里再做一层防御，避免未来新调用方漏处理） */
function stripAnswerKeys(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[truncated]'
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => stripAnswerKeys(item, depth + 1))
  if (!value || typeof value !== 'object') return value
  const blocked = new Set(['correctOptionIds', 'expectedKeywords', 'answerKey', 'correctAnswer', 'answerKeys'])
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !blocked.has(key))
      .slice(0, 40)
      .map(([key, item]) => [key, stripAnswerKeys(item, depth + 1)])
  )
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

function textOf(value: unknown, max = 600): string {
  if (typeof value !== 'string') return ''
  return clip(value.trim(), max)
}

/**
 * 白板（结构图 + 位置线图）→ 学习者可见文本。assisted 轨原实现，逐字迁出。
 */
export function buildTeacherWhiteboardText(source: TeacherWhiteboardSource | null | undefined): string {
  const figures = Array.isArray(source?.figures) ? source!.figures : [];
  const diagrams = Array.isArray(source?.diagrams) ? source!.diagrams : [];
  if (!figures.length && !diagrams.length) return '';

  const lines: string[] = [
    '【课堂白板】老师本轮展示了图，以下是你屏幕上能直接看到的图面内容（据此理解，不要问「图在哪」）：',
  ];
  let count = 0;
  for (const raw of figures) {
    const figure = raw as Record<string, unknown> | null;
    if (!figure || typeof figure !== 'object') continue;
    const kind = typeof figure.kind === 'string' && figure.kind.trim() ? figure.kind.trim() : '示意图';
    const caption = typeof figure.caption === 'string' && figure.caption.trim()
      ? `（${figure.caption.trim()}）`
      : '';
    const spec = figure.spec && typeof figure.spec === 'object'
      ? figure.spec
      : {
          ...(figure.axis ? { axis: figure.axis } : {}),
          ...(figure.marks ? { marks: figure.marks } : {}),
          ...(figure.spans ? { spans: figure.spans } : {}),
          ...(figure.guides ? { guides: figure.guides } : {}),
        };
    lines.push(`- ${kind}${caption}：${clip(JSON.stringify(spec), 1200)}`);
    count += 1;
    if (count >= 4) break;
  }
  for (const raw of diagrams) {
    const diagram = raw as Record<string, unknown> | null;
    if (!diagram || typeof diagram.code !== 'string' || !diagram.code.trim()) continue;
    const caption = typeof diagram.caption === 'string' && diagram.caption.trim()
      ? `（${diagram.caption.trim()}）`
      : '';
    lines.push(`- 结构图${caption}（Mermaid，前端会渲染成图形）：\n${clip(diagram.code.trim(), 1200)}`);
    count += 1;
    if (count >= 4) break;
  }
  return lines.length > 1 ? `\n\n${lines.join('\n')}` : '';
}

/** 教师消息 + 白板文本（assisted 写入 conversationHistory / blackbox 写入可见消息时共用）。 */
export function buildTeacherVisibleContent(
  aiResponse: string,
  source: TeacherWhiteboardSource | null | undefined
): string {
  return `${aiResponse || ''}${buildTeacherWhiteboardText(source)}`;
}

/**
 * 除白板之外的课堂可见状态：配图、知识看板、契约/报告、课末终检、同伴、补充材料、阶段。
 * 输出紧凑文本；没有内容时返回空串。
 */
export function buildClassroomArtifactsText(source: ClassroomArtifactsSource | null | undefined): string {
  if (!source) return '';
  const sections: string[] = []

  const images = Array.isArray(source.images) ? source.images : []
  if (images.length) {
    const rows = images.slice(0, 3).map((raw, index) => {
      const image = raw as Record<string, unknown> | null
      const caption = textOf(image?.caption, 200) || '课堂配图'
      const url = textOf(image?.url, 500)
      return `- 图${index + 1}（${caption}）${url ? `：${url}` : ''}`
    })
    sections.push(['【课堂配图】老师本轮附了图，你屏幕上能看到：', ...rows].join('\n'))
  }

  /**
   * 持久白板：本轮 figures 为空不代表屏幕是空的——任务级板书会一直挂在教室里。
   * 只在没有本轮新图时补一块，避免与 `buildTeacherWhiteboardText` 重复。
   */
  const board = source.board as Record<string, unknown> | null
  const hasNewFigures = Array.isArray(source.figures) && source.figures.length > 0
  if (board && typeof board === 'object' && !hasNewFigures) {
    const kind = textOf(board.kind, 60) || '示意图'
    const stage = textOf(board.stage, 40)
    const conceal = textOf(board.conceal, 40)
    const title = textOf((board.spec as Record<string, unknown> | undefined)?.title, 120)
    sections.push([
      '【当前课堂白板】你屏幕上一直挂着这块板（本轮没有重画）：',
      `- 图型：${kind}${title ? `，标题「${title}」` : ''}${stage ? `，阶段 ${stage}` : ''}${conceal ? `，展示方式 ${conceal}` : ''}`,
      `- 板面内容：${clip(JSON.stringify(stripAnswerKeys(board.spec)), 1600)}`,
    ].join('\n'))
  }

  const points = Array.isArray(source.knowledgePoints) ? source.knowledgePoints : []
  if (points.length) {
    const rows = points.slice(0, 8).map((raw) => {
      const point = raw as Record<string, unknown> | null
      const name = textOf(point?.name ?? point?.title, 120)
      if (!name) return ''
      const status = textOf(point?.status, 40)
      const progress = Number(point?.progress)
      return `- ${name}${status ? `（${status}${Number.isFinite(progress) ? ` ${Math.round(progress)}%` : ''}）` : ''}`
    }).filter(Boolean)
    if (rows.length) sections.push(['【课堂知识看板】你屏幕上实时看到的概念：', ...rows].join('\n'))
  }

  const phase = source.lessonPhase as Record<string, unknown> | null
  if (phase && typeof phase === 'object') {
    const label = textOf(phase.label ?? phase.name ?? phase.phase, 80)
    const index = Number(phase.index ?? phase.step)
    const total = Number(phase.total ?? phase.steps)
    if (label) {
      sections.push(`【课堂进度】当前阶段：${label}${Number.isFinite(index) && Number.isFinite(total) ? `（${index}/${total}）` : ''}`)
    }
  }

  const contract = stripAnswerKeys(source.lessonContract) as Record<string, unknown> | null
  const coreKcs = Array.isArray(contract?.coreKcs) ? contract!.coreKcs : []
  if (coreKcs.length) {
    const names = coreKcs
      .map((item) => textOf((item as Record<string, unknown> | null)?.name, 80))
      .filter(Boolean)
    const required = Number(contract?.minIndependentEvidence)
    const minTurns = Number(contract?.minTurns)
    sections.push([
      '【本课必须覆盖】这节课结束前，以下概念要能独立讲清楚/做对：',
      ...names.map((name: string) => `- ${name}`),
      ...(Number.isFinite(required) ? [`- 至少 ${required} 个概念需要无提示独立答对`] : []),
      ...(Number.isFinite(minTurns) ? [`- 至少经历 ${minTurns} 个教学回合`] : []),
    ].join('\n'))
  }

  const report = stripAnswerKeys(source.lessonReport) as Record<string, unknown> | null
  if (report && (Array.isArray(report.coveredKcs) || Array.isArray(report.missingKcs))) {
    const covered = Array.isArray(report.coveredKcs) ? report.coveredKcs.map((item) => textOf(item, 80)).filter(Boolean) : []
    const missing = Array.isArray(report.missingKcs) ? report.missingKcs.map((item) => textOf(item, 80)).filter(Boolean) : []
    sections.push([
      '【本课进度】',
      covered.length ? `- 已覆盖：${covered.join('、')}` : '',
      missing.length ? `- 还差：${missing.join('、')}` : '',
    ].filter(Boolean).join('\n'))
  }

  const exitTicket = stripAnswerKeys(source.exitTicket) as Record<string, unknown> | null
  if (exitTicket && typeof exitTicket.question === 'string' && exitTicket.question.trim()) {
    const status = textOf(exitTicket.status, 40)
    sections.push([
      `【课末独立题】${status === 'passed' ? '已通过' : status === 'failed' ? '还没通过' : '待你独立作答'}：`,
      `- ${textOf(exitTicket.question, 800)}`,
      ...(Array.isArray(exitTicket.options)
        ? exitTicket.options.slice(0, 6).map((option) => `  ${textOf((option as Record<string, unknown> | null)?.id, 20)}. ${textOf((option as Record<string, unknown> | null)?.text, 200)}`)
        : []),
      status === 'pending' ? '- 直接在对话里作答即可（不是在普通聊天里问老师要答案）' : '',
    ].filter(Boolean).join('\n'))
  }

  const branch = stripAnswerKeys(source.branch) as Record<string, unknown> | null
  if (branch && typeof branch.active === 'string' && branch.active) {
    sections.push(`【课堂分支】当前处于「${textOf(branch.active, 60)}」支线，老师会按这个方向继续。`)
  }

  const peer = textOf(source.peerMessage, 600)
  if (peer) {
    const strategy = textOf(source.peerStrategy, 80)
    sections.push(`【同伴发言】${strategy ? `（${strategy}）` : ''}\n${peer}`)
  }

  const material = source.supplementaryMaterial as Record<string, unknown> | null
  if (material && typeof material === 'object') {
    const title = textOf(material.title, 200)
    const topic = textOf(material.topic, 100)
    const excerpt = textOf(material.excerpt, 500)
    if (title || excerpt) {
      sections.push([
        '【补充材料】老师推了一张延伸阅读卡片：',
        `- ${title}${topic ? `（${topic}）` : ''}`,
        excerpt ? `- ${excerpt}` : '',
      ].filter(Boolean).join('\n'))
    }
  }

  return sections.length ? `\n\n${sections.join('\n\n')}` : ''
}

/** 教师正文 + 白板 + 课堂可见状态（blackbox 学习者可见消息用）。 */
export function buildLearnerVisibleTurnContent(
  aiResponse: string,
  source: TeacherWhiteboardSource & ClassroomArtifactsSource
): string {
  return `${buildTeacherVisibleContent(aiResponse, source)}${buildClassroomArtifactsText(source)}`
}
