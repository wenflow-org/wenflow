/**
 * Skill 注册表 - EduClaw Gateway
 * 
 * 发现和管理可用 Skill
 */

import { PrismaClient } from '../../generated/system-client';
import type { SkillHandler } from '../../skills/executor';
import {
  SkillDefinition,
  SkillCategory,
  SkillExecutionRequest,
  SkillExecutionResult
} from '../../skills/protocol';

// Skill 匹配规则
export interface SkillMatchRule {
  categories?: SkillCategory[];
  capabilities?: string[];
  names?: string[];
  minSuccessRate?: number;
}

// Skill 注册项
export interface SkillRegistration {
  name: string;
  definition: SkillDefinition;
  handler?: SkillHandler;
  endpoint?: string;
  registeredAt: Date;
  lastCalledAt?: Date;
}

/**
 * Skill 注册表实现
 */
export class SkillRegistry {
  private prisma: PrismaClient;
  private skills: Map<string, SkillRegistration> = new Map();
  private categoryIndex: Map<SkillCategory, Set<string>> = new Map();

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
    this.initializeCategoryIndex();
  }

  private initializeCategoryIndex(): void {
    const categories: SkillCategory[] = ['parsing', 'generation', 'analysis', 'retrieval', 'computation'];
    categories.forEach(cat => this.categoryIndex.set(cat, new Set()));
  }

  /**
   * 注册 Skill
   */
  async register(
    definition: SkillDefinition,
    handler?: SkillHandler
  ): Promise<string> {
    const registration: SkillRegistration = {
      name: definition.name,
      definition,
      handler,
      endpoint: definition.endpoint,
      registeredAt: new Date()
    };

    // 内存注册
    this.skills.set(definition.name, registration);
    
    // 更新分类索引
    const catSet = this.categoryIndex.get(definition.category);
    if (catSet) {
      catSet.add(definition.name);
    }

    // 持久化注册
    await this.persistRegistration(registration);

    return definition.name;
  }

  /**
   * 取消注册
   */
  async unregister(skillName: string): Promise<boolean> {
    const registration = this.skills.get(skillName);
    if (!registration) return false;

    // 从内存移除
    this.skills.delete(skillName);
    
    // 更新分类索引
    const catSet = this.categoryIndex.get(registration.definition.category);
    if (catSet) {
      catSet.delete(skillName);
    }

    // 从数据库移除
    await this.prisma.skill_registrations.delete({
      where: { name: skillName }
    }).catch(() => {});

    return true;
  }

  /**
   * 获取 Skill
   */
  get(skillName: string): SkillRegistration | undefined {
    return this.skills.get(skillName);
  }

  /**
   * 匹配 Skill
   */
  match(rule: SkillMatchRule): SkillRegistration[] {
    let candidates: SkillRegistration[] = [];

    // 按名称筛选
    if (rule.names && rule.names.length > 0) {
      candidates = rule.names
        .map(name => this.skills.get(name))
        .filter((s): s is SkillRegistration => s !== undefined);
    }
    // 按分类筛选
    else if (rule.categories && rule.categories.length > 0) {
      for (const cat of rule.categories) {
        const names = this.categoryIndex.get(cat);
        if (names) {
          for (const name of names) {
            const skill = this.skills.get(name);
            if (skill) candidates.push(skill);
          }
        }
      }
    } else {
      candidates = Array.from(this.skills.values());
    }

    // 按能力筛选
    if (rule.capabilities && rule.capabilities.length > 0) {
      candidates = candidates.filter(s =>
        rule.capabilities!.some(cap => 
          s.definition.capabilities.includes(cap)
        )
      );
    }

    // 按成功率筛选
    if (rule.minSuccessRate !== undefined) {
      candidates = candidates.filter(
        s => s.definition.stats.successRate >= rule.minSuccessRate!
      );
    }

    return candidates;
  }

  /**
   * 获取所有 Skill
   */
  getAll(): SkillRegistration[] {
    return Array.from(this.skills.values());
  }

  /**
   * 按分类获取
   */
  getByCategory(category: SkillCategory): SkillRegistration[] {
    const names = this.categoryIndex.get(category);
    if (!names) return [];
    
    return Array.from(names)
      .map(name => this.skills.get(name))
      .filter((s): s is SkillRegistration => s !== undefined);
  }

  /** 更新运行时视图；持久化统计由统一 Skill Executor 负责。 */
  recordExecution(skillName: string, success: boolean, latency: number): void {
    const registration = this.skills.get(skillName);
    if (!registration) return;

    const stats = registration.definition.stats;
    stats.callCount++;
    const previousSuccesses = stats.successRate * (stats.callCount - 1);
    stats.successRate = (previousSuccesses + (success ? 1 : 0)) / stats.callCount;
    stats.avgLatency = (stats.avgLatency * (stats.callCount - 1) + latency) / stats.callCount;
    registration.lastCalledAt = new Date();
  }

  /**
   * 持久化注册
   */
  private async persistRegistration(registration: SkillRegistration): Promise<void> {
    const def = registration.definition;
    
    await this.prisma.skill_registrations.upsert({
      where: { name: registration.name },
      create: {
        id: `skill_${registration.name}_${Date.now()}`,
        name: registration.name,
        version: def.version,
        category: def.category,
        description: def.description,
        inputSchema: JSON.stringify(def.inputSchema),
        outputSchema: JSON.stringify(def.outputSchema),
        endpoint: def.endpoint,
        callCount: def.stats.callCount,
        successRate: def.stats.successRate,
      },
      update: {
        version: def.version,
        description: def.description,
        inputSchema: JSON.stringify(def.inputSchema),
        outputSchema: JSON.stringify(def.outputSchema),
        endpoint: def.endpoint,
      }
    });
  }

  /**
   * 从数据库加载注册（只回填统计，不复活僵尸行）
   *
   * 2026-12-07：此前 DB 里所有行都会进注册表——包括代码已改名/已退役的旧 ID
   * （stage-designer、kc-mapper、virtual-learner-* 等 28 行），管理端 Skill 目录
   * 因此显示 ~60 个，而代码实际只注册 35 个。DB 行是历史快照，不能当"存在"的判据：
   * **只有本次进程真正 import 过、带 handler 的 Skill 才算存在**，DB 只用于回填统计。
   * 无 handler 的残留行跳过并汇总成一条告警，交给 skills-maintenance --mode=orphans 清理。
   */
  async loadFromDatabase(): Promise<void> {
    const records = await this.prisma.skill_registrations.findMany();
    const orphans: string[] = [];

    for (const record of records) {
      // 已注册：只更新统计，不覆盖定义与 handler
      if (this.skills.has(record.name)) {
        const existing = this.skills.get(record.name)!;
        existing.definition.stats.callCount = record.callCount;
        existing.definition.stats.successRate = record.successRate;
        continue;
      }
      // 未注册 = 代码里没有这个 Skill（改名残留 / 已退役 / 历史遗留）：不复活
      orphans.push(record.name);
    }

    if (orphans.length > 0) {
      console.warn(
        `[skill-registry] 跳过 ${orphans.length} 条无代码实现的僵尸注册（DB 残留，不参与运行）：`
        + `${orphans.sort().join(', ')}`
        + '；清理见 backend/tools/ops/skills-maintenance.ts --mode=orphans'
      );
    }
  }
}
