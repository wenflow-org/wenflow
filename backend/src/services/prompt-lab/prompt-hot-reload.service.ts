import * as fs from 'fs';
import * as path from 'path';
import systemPrisma from '../../config/system-database';
import { PROMPTS_DIR } from '../../composers/prompt-files/loader';
import { logger } from '../../utils/logger';
import { agentConfigService } from '../agents/agent-config.service';
import { clearRoutingCache } from '../field-dispatcher';
import {
  loadOrchestrationFiles,
  type OrchestrationStage,
} from '../field-routing/orchestration-file';
import {
  syncStageFieldRoutingsFromFile,
  type FieldRoutingFullSyncReport,
} from '../field-routing/field-routing-bootstrap.service';
import {
  ensureCoreAgentPrompts,
  type CoreAgentPromptEnsureResult,
} from '../prompt-manifest/seed-core-agent-prompts';
import { clearYamlFileCache } from './yaml-file-cache';
import { clearCoreFieldsCache } from '../skill-registry/skill-output-validator';
import { invalidateDerivedAgentMembersCache } from '../../core/agent-manifest';
import { resetPromptContractCache } from './resolve-prompt-contract';
import { resetRuntimeContractCache } from './resolve-runtime-contract';

export type PromptHotReloadTrigger = 'watcher' | 'manual';

export interface PromptHotReloadResult {
  ok: boolean;
  trigger: PromptHotReloadTrigger;
  durationMs: number;
  changedFiles: string[];
  promptsSynced: boolean;
  promptCreated: string[];
  promptUpdated: string[];
  orchestrationSynced: boolean;
  syncedStages: string[];
  error?: string;
}

export interface PromptHotReloadStatus {
  enabled: boolean;
  watching: boolean;
  watchedDirs: string[];
  reloadCount: number;
  inProgress: boolean;
  lastReloadAt: string | null;
  lastTrigger: PromptHotReloadTrigger | null;
  lastResult: PromptHotReloadResult | null;
  lastError: string | null;
}

export interface PromptHotReloadStartOptions {
  enabled?: boolean;
  debounceMs?: number;
  promptsDir?: string;
}

export interface PromptHotReloadDeps {
  syncPrompts: () => Promise<CoreAgentPromptEnsureResult>;
  loadOrchestration: () => OrchestrationStage[];
  syncStage: (stage: OrchestrationStage) => Promise<FieldRoutingFullSyncReport>;
  clearYamlCache: () => void;
  clearPromptCache: (agentId: string) => void;
  clearAllPromptCaches: () => void;
  clearRoutingCache: () => void;
  /** 清掉 promptContract / runtimeContract 的 manifest 解析缓存（无 TTL，必须显式失效） */
  resetContractCaches: () => void;
  /** 清掉 core.yaml fields 校验声明缓存（60s TTL） */
  clearCoreFieldsCache: () => void;
  /** 清掉由 skills.yaml 派生的 parentAgent 成员缓存 */
  invalidateDerivedAgentMembersCache: () => void;
}

function createDefaultDeps(): PromptHotReloadDeps {
  return {
    syncPrompts: () => ensureCoreAgentPrompts(systemPrisma, 'sync'),
    loadOrchestration: () => loadOrchestrationFiles(),
    syncStage: (stage) => syncStageFieldRoutingsFromFile(systemPrisma, stage),
    clearYamlCache: () => clearYamlFileCache(),
    clearPromptCache: (agentId) => {
      agentConfigService.clearCachedPrompt(agentId);
    },
    clearAllPromptCaches: () => {
      agentConfigService.clearAllCachedPrompts();
    },
    clearRoutingCache: () => clearRoutingCache(),
    resetContractCaches: () => {
      resetPromptContractCache();
      resetRuntimeContractCache();
    },
    clearCoreFieldsCache: () => {
      clearCoreFieldsCache();
    },
    invalidateDerivedAgentMembersCache: () => {
      invalidateDerivedAgentMembersCache();
    },
  };
}

export function isPromptHotReloadEnabledByEnv(): boolean {
  if (process.env.PROMPT_HOT_RELOAD === '1') return true;
  if (process.env.PROMPT_HOT_RELOAD === '0') return false;
  return process.env.NODE_ENV !== 'production' && !process.env.JEST_WORKER_ID;
}

function normalizeRelative(promptsDir: string, filePath: string): string {
  const rel = path.isAbsolute(filePath) ? path.relative(promptsDir, filePath) : filePath;
  return rel.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isIgnoredFileName(fileName: string): boolean {
  const base = path.basename(fileName);
  if (!base) return true;
  if (base.startsWith('.') || base.endsWith('.tmp') || base.endsWith('.swp') || base.endsWith('~')) {
    return true;
  }
  if (base === 'AGENTS_SELF_INTRO.md' || base === 'agent-snapshots.md') {
    return true;
  }
  const normalized = fileName.replace(/\\/g, '/');
  if (normalized.includes('/backups/') || normalized.startsWith('backups/')) {
    return true;
  }
  const ext = path.extname(base).toLowerCase();
  return ext !== '.yaml' && ext !== '.yml' && ext !== '.md';
}

interface PendingReloadRequest {
  trigger: PromptHotReloadTrigger;
  full: boolean;
  files: Set<string>;
  waiters: Array<{
    resolve: (result: PromptHotReloadResult) => void;
  }>;
}

/**
 * 提示词与编排 YAML 进程内热重载服务：
 * 监听 prompts/core、prompts/orchestration、prompts/manifests 与 prompts/skills.yaml，
 * 在修改后自动清除内存缓存并同步到 SQLite，无需重启后端进程。
 */
export class PromptHotReloadService {
  private readonly deps: PromptHotReloadDeps;
  private watchers: fs.FSWatcher[] = [];
  private watchedDirs: string[] = [];
  private debounceTimer: NodeJS.Timeout | null = null;
  private pendingWatchedFiles = new Set<string>();
  private activePromise: Promise<PromptHotReloadResult> | null = null;
  private queuedRequest: PendingReloadRequest | null = null;
  private promptsDir: string = PROMPTS_DIR;

  private reloadCount = 0;
  private lastReloadAt: string | null = null;
  private lastTrigger: PromptHotReloadTrigger | null = null;
  private lastResult: PromptHotReloadResult | null = null;
  private lastError: string | null = null;

  constructor(deps?: Partial<PromptHotReloadDeps>) {
    this.deps = { ...createDefaultDeps(), ...deps };
  }

  /** 启动文件监听（幂等；非启用环境默认跳过） */
  start(options: PromptHotReloadStartOptions = {}): boolean {
    const enabled = options.enabled ?? isPromptHotReloadEnabledByEnv();
    if (!enabled) {
      logger.debug('[prompt-hot-reload] 未启用（生产环境、测试环境或 PROMPT_HOT_RELOAD=0）');
      return false;
    }

    this.stop();

    const promptsDir = options.promptsDir ? path.resolve(options.promptsDir) : PROMPTS_DIR;
    this.promptsDir = promptsDir;
    const debounceMs = options.debounceMs ?? 300;

    const subDirs = [
      path.join(promptsDir, 'core'),
      path.join(promptsDir, 'orchestration'),
      path.join(promptsDir, 'manifests'),
    ];

    for (const dir of subDirs) {
      this.watchDirectory(dir, false, debounceMs);
    }
    this.watchDirectory(promptsDir, true, debounceMs);

    logger.info('[prompt-hot-reload] 文件监听已启动', {
      promptsDir,
      watchedDirs: this.watchedDirs,
      debounceMs,
    });
    return this.watchers.length > 0;
  }

  /** 停止文件监听并清理防抖定时器 */
  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingWatchedFiles.clear();
    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {
        // ignore close error
      }
    }
    this.watchers = [];
    this.watchedDirs = [];
  }

  /** 立即执行一次热重载（带串行队列防并发写库） */
  async reloadNow(
    trigger: PromptHotReloadTrigger = 'manual',
    changedFiles?: string[],
  ): Promise<PromptHotReloadResult> {
    const normalizedFiles = (changedFiles ?? [])
      .map((f) => normalizeRelative(this.promptsDir, f))
      .filter(Boolean);
    const isFull = trigger === 'manual' || normalizedFiles.length === 0;

    if (this.activePromise) {
      if (!this.queuedRequest) {
        this.queuedRequest = {
          trigger,
          full: isFull,
          files: new Set(normalizedFiles),
          waiters: [],
        };
      } else {
        if (trigger === 'manual') this.queuedRequest.trigger = 'manual';
        if (isFull) this.queuedRequest.full = true;
        for (const f of normalizedFiles) this.queuedRequest.files.add(f);
      }

      return new Promise<PromptHotReloadResult>((resolve) => {
        this.queuedRequest!.waiters.push({ resolve });
      });
    }

    const runPromise = this.executeReload(trigger, isFull ? [] : normalizedFiles);
    this.activePromise = runPromise;

    try {
      return await runPromise;
    } finally {
      this.activePromise = null;
      if (this.queuedRequest) {
        const next = this.queuedRequest;
        this.queuedRequest = null;
        const nextFiles = next.full ? undefined : Array.from(next.files);
        const nextResult = await this.reloadNow(next.trigger, nextFiles);
        for (const waiter of next.waiters) {
          waiter.resolve(nextResult);
        }
      }
    }
  }

  getStatus(): PromptHotReloadStatus {
    return {
      enabled: isPromptHotReloadEnabledByEnv(),
      watching: this.watchers.length > 0,
      watchedDirs: [...this.watchedDirs],
      reloadCount: this.reloadCount,
      inProgress: this.activePromise !== null,
      lastReloadAt: this.lastReloadAt,
      lastTrigger: this.lastTrigger,
      lastResult: this.lastResult,
      lastError: this.lastError,
    };
  }

  private watchDirectory(dirPath: string, rootOnly: boolean, debounceMs: number): void {
    if (!fs.existsSync(dirPath)) return;
    try {
      const watcher = fs.watch(dirPath, { persistent: false }, (_eventType, filename) => {
        if (!filename) return;
        const name = String(filename);
        if (isIgnoredFileName(name)) return;
        if (rootOnly) {
          const base = path.basename(name);
          if (base !== 'skills.yaml' && !/^skill\..+\.md$/i.test(base)) {
            return;
          }
        }
        const fullPath = path.join(dirPath, name);
        const rel = normalizeRelative(this.promptsDir, fullPath);
        this.pendingWatchedFiles.add(rel);
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null;
          const batch = Array.from(this.pendingWatchedFiles);
          this.pendingWatchedFiles.clear();
          if (batch.length > 0) {
            void this.reloadNow('watcher', batch);
          }
        }, debounceMs);
      });

      watcher.on('error', (error) => {
        logger.warn('[prompt-hot-reload] watcher error', {
          dirPath,
          error: error instanceof Error ? error.message : String(error),
        });
      });

      this.watchers.push(watcher);
      this.watchedDirs.push(dirPath);
    } catch (error) {
      logger.warn('[prompt-hot-reload] 无法监听目录', {
        dirPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async executeReload(
    trigger: PromptHotReloadTrigger,
    changedFiles: string[],
  ): Promise<PromptHotReloadResult> {
    const startedAt = Date.now();
    const isFull = trigger === 'manual' || changedFiles.length === 0;

    let shouldSyncPrompts = isFull;
    let shouldSyncOrchestration = isFull;
    const targetStages = new Set<string>();

    if (!isFull) {
      for (const file of changedFiles) {
        if (
          file.startsWith('core/') ||
          file.startsWith('manifests/') ||
          /^skill\..+\.md$/i.test(file)
        ) {
          shouldSyncPrompts = true;
        }
        if (file.startsWith('orchestration/')) {
          shouldSyncOrchestration = true;
          const stageName = path.basename(file, path.extname(file));
          if (stageName) targetStages.add(stageName);
        }
      }
    }

    let promptCreated: string[] = [];
    let promptUpdated: string[] = [];
    const syncedStages: string[] = [];
    let promptsSynced = false;
    let orchestrationSynced = false;

    try {
      this.deps.clearYamlCache();

      if (shouldSyncPrompts) {
        const syncRes = await this.deps.syncPrompts();
        promptsSynced = true;
        promptCreated = [...(syncRes.created ?? [])];
        promptUpdated = [...(syncRes.updated ?? [])];
        for (const agentId of [...promptCreated, ...promptUpdated]) {
          this.deps.clearPromptCache(agentId);
        }
        if (isFull) {
          this.deps.clearAllPromptCaches();
        }
      }

      // manifests/*.yaml 的 promptContract / runtimeContract 解析缓存没有 TTL；只清 yaml 文件缓存
      // 不足以让新契约生效。全量 reload 与任意 manifest 变更都必须显式重置（2026-12-28）。
      if (isFull || changedFiles.some((file) => file.startsWith('manifests/'))) {
        this.deps.resetContractCaches();
      }
      if (isFull || changedFiles.some((file) => file.startsWith('core/'))) {
        this.deps.clearCoreFieldsCache();
      }
      if (isFull || changedFiles.some((file) => path.basename(file) === 'skills.yaml')) {
        this.deps.invalidateDerivedAgentMembersCache();
      }

      if (shouldSyncOrchestration) {
        const stages = this.deps.loadOrchestration();
        const filteredStages =
          !isFull && targetStages.size > 0
            ? stages.filter((s) => targetStages.has(s.stage))
            : stages;
        for (const stage of filteredStages) {
          await this.deps.syncStage(stage);
          syncedStages.push(stage.stage);
        }
        this.deps.clearRoutingCache();
        orchestrationSynced = true;
      }

      const result: PromptHotReloadResult = {
        ok: true,
        trigger,
        durationMs: Date.now() - startedAt,
        changedFiles,
        promptsSynced,
        promptCreated,
        promptUpdated,
        orchestrationSynced,
        syncedStages,
      };

      this.reloadCount += 1;
      this.lastReloadAt = new Date().toISOString();
      this.lastTrigger = trigger;
      this.lastResult = result;
      this.lastError = null;

      logger.info('[prompt-hot-reload] 热重载完成', {
        trigger,
        durationMs: result.durationMs,
        changedFiles,
        promptCreated,
        promptUpdated,
        syncedStages,
      });

      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: PromptHotReloadResult = {
        ok: false,
        trigger,
        durationMs: Date.now() - startedAt,
        changedFiles,
        promptsSynced,
        promptCreated,
        promptUpdated,
        orchestrationSynced,
        syncedStages,
        error: message,
      };

      this.reloadCount += 1;
      this.lastReloadAt = new Date().toISOString();
      this.lastTrigger = trigger;
      this.lastResult = result;
      this.lastError = message;

      logger.warn('[prompt-hot-reload] 热重载失败（已容错隔离，服务继续运行）', {
        trigger,
        changedFiles,
        error: message,
      });

      return result;
    }
  }
}

export const promptHotReloadService = new PromptHotReloadService();
