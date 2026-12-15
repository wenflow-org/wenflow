import type { StageResults } from './vlab-types'

export class VirtualSessionModeError extends Error {
  readonly code = 'VIRTUAL_SESSION_MODE_MISMATCH'
  readonly statusCode = 409
  readonly retryable = false

  constructor(message: string) {
    super(message)
    this.name = 'VirtualSessionModeError'
  }
}

export function getVirtualSessionMode(stageResults: unknown): 'blackbox-api' | 'assisted' {
  const record = stageResults && typeof stageResults === 'object'
    ? stageResults as { experiment?: { mode?: unknown } }
    : null;
  return record?.experiment?.mode === 'blackbox-api' ? 'blackbox-api' : 'assisted'
}

/** 黑盒实验会话的 stageResults：模式判定读的就是 experiment.mode，所以过了断言 experiment 段必然存在 */
export type BlackboxStageResults = StageResults & { experiment: NonNullable<StageResults['experiment']> }

// 断言签名：调用方在断言之后读 state.experiment 不必再判空（断言不通过就抛错）
export function assertBlackboxSessionMode(stageResults: unknown): asserts stageResults is BlackboxStageResults {
  if (getVirtualSessionMode(stageResults) !== 'blackbox-api') {
    throw new VirtualSessionModeError('当前会话不是 blackbox-api 实验')
  }
}

export function assertAssistedSessionMode(stageResults: unknown) {
  if (getVirtualSessionMode(stageResults) === 'blackbox-api') {
    throw new VirtualSessionModeError('blackbox-api 实验不能使用辅助模式接口')
  }
}
