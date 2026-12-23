import fs from 'fs/promises';
import path from 'path';
import systemPrisma from '../../config/system-database';
import { getAppTimeZone, setAppTimeZone, normalizeTimeZone } from '../time/day-boundary';

export interface PlatformSettings {
  registrationEnabled: boolean;
  /** 单 IP 每日注册配额开关（默认关）；开启后同 IP 24h 内成功注册数受限 */
  registerIpQuotaEnabled?: boolean;
  /** 开启后的每日限额（1-100），默认 5 */
  registerIpDailyQuota?: number;
  /** 应用时区（IANA 名，如 Asia/Shanghai）：所有"按天归组/比较"的日界口径，见 services/time/day-boundary */
  timezone?: string;
}

/** 平台 key 统一存这里（避免散落字符串笔误） */
export const PLATFORM_SETTING_KEYS = {
  registrationEnabled: 'registrationEnabled',
  registerIpQuotaEnabled: 'registerIpQuotaEnabled',
  registerIpDailyQuota: 'registerIpDailyQuota',
  timezone: 'timezone'
} as const;

export const DEFAULT_REGISTER_IP_DAILY_QUOTA = 5;
export const MAX_REGISTER_IP_DAILY_QUOTA = 100;

export class PlatformSettingsUnavailableError extends Error {
  readonly status = 503;
  readonly code = 'PLATFORM_SETTINGS_UNAVAILABLE';

  constructor(message = '平台设置暂时不可用') {
    super(message);
    this.name = 'PlatformSettingsUnavailableError';
  }
}

const REGISTRATION_SETTING_KEY = 'registrationEnabled';
/* 旧设置文件在包根 config/ 下（backend/config/platform-settings.json）：
   - ts-node 运行：__dirname = backend/src/services/platform，上三级到 backend；
   - dist 运行：__dirname = backend/dist/services/platform，上三级到 backend；
   - Docker 运行时 backend/config 被 COPY 到 /app/config，同样成立。
   原先只上两级会解析到 src/config 或 dist/config，文件不存在，导致全新库
   （platform_settings 尚无 registrationEnabled 行）读取注册设置 503。 */
const legacySettingsPath = path.join(__dirname, '../../../config/platform-settings.json');

function parseBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= max) return parsed;
  }
  return fallback;
}

async function readLegacyRegistrationSetting(): Promise<boolean | null> {
  try {
    const raw = await fs.readFile(legacySettingsPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PlatformSettings>;
    return parseBoolean(parsed.registrationEnabled);
  } catch (error: unknown) {
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    if (code === 'ENOENT') return null;
    throw new PlatformSettingsUnavailableError('旧平台设置无法读取');
  }
}

async function persistPlatformSetting(key: string, value: string): Promise<void> {
  await systemPrisma.platform_settings.upsert({
    where: { key },
    update: { value },
    create: { key, value }
  });
}

/**
 * 读取单条平台设置（含注册配额相关），无记录/损坏时返回 undefined。
 * 读取失败按「缺失」处理：调用方回退默认值，避免单条设置损坏拖垮整个平台设置。
 */
async function readSetting(key: string): Promise<string | undefined> {
  try {
    const stored = await systemPrisma.platform_settings.findUnique({ where: { key } });
    return stored?.value;
  } catch {
    return undefined;
  }
}

export async function getPlatformSettings(): Promise<PlatformSettings> {
  // registrationEnabled：DB 无记录时回退旧文件；旧文件也无 → 503（未初始化）
  const stored = await readSetting(REGISTRATION_SETTING_KEY);
  let registrationEnabled: boolean;
  if (stored !== undefined) {
    const parsed = parseBoolean(stored);
    if (parsed === null) {
      throw new PlatformSettingsUnavailableError('平台注册设置值无效');
    }
    registrationEnabled = parsed;
  } else {
    const legacyValue = await readLegacyRegistrationSetting();
    if (legacyValue === null) {
      throw new PlatformSettingsUnavailableError('平台注册设置尚未初始化');
    }
    registrationEnabled = legacyValue;
    await persistPlatformSetting(REGISTRATION_SETTING_KEY, String(registrationEnabled));
  }

  // registerIpQuotaEnabled：默认关（不限制）；布尔读取失败视为关
  const quotaEnabledStored = await readSetting(PLATFORM_SETTING_KEYS.registerIpQuotaEnabled);
  const registerIpQuotaEnabled = quotaEnabledStored === undefined
    ? false
    : parseBoolean(quotaEnabledStored) === true;

  // registerIpDailyQuota：仅在启用开关时生效；默认 5（上限 100）
  const quotaStored = await readSetting(PLATFORM_SETTING_KEYS.registerIpDailyQuota);
  const registerIpDailyQuota = quotaStored === undefined
    ? DEFAULT_REGISTER_IP_DAILY_QUOTA
    : parsePositiveInt(quotaStored, DEFAULT_REGISTER_IP_DAILY_QUOTA, MAX_REGISTER_IP_DAILY_QUOTA);

  // timezone：应用日界口径；无记录/非法 → 用当前生效值（默认 Asia/Shanghai）
  const timezoneStored = await readSetting(PLATFORM_SETTING_KEYS.timezone);
  const timezone = normalizeTimeZone(timezoneStored) || getAppTimeZone();

  return { registrationEnabled, registerIpQuotaEnabled, registerIpDailyQuota, timezone };
}

export async function updatePlatformSettings(input: Partial<PlatformSettings>): Promise<PlatformSettings> {
  if (typeof input.registrationEnabled === 'boolean') {
    await persistPlatformSetting(REGISTRATION_SETTING_KEY, String(input.registrationEnabled));
  }
  if (typeof input.registerIpQuotaEnabled === 'boolean') {
    await persistPlatformSetting(PLATFORM_SETTING_KEYS.registerIpQuotaEnabled, String(input.registerIpQuotaEnabled));
  }
  if (input.registerIpDailyQuota !== undefined) {
    const quota = parsePositiveInt(input.registerIpDailyQuota, DEFAULT_REGISTER_IP_DAILY_QUOTA, MAX_REGISTER_IP_DAILY_QUOTA);
    await persistPlatformSetting(PLATFORM_SETTING_KEYS.registerIpDailyQuota, String(quota));
  }
  if (typeof input.timezone === 'string' && input.timezone.trim()) {
    if (!normalizeTimeZone(input.timezone)) {
      throw new PlatformSettingsUnavailableError('时区名非法（需 IANA 名，如 Asia/Shanghai）');
    }
    await persistPlatformSetting(PLATFORM_SETTING_KEYS.timezone, input.timezone.trim());
    // 立即生效：日界是全局口径，改完必须同步缓存（否则要等下次启动）
    setAppTimeZone(input.timezone.trim());
  }
  return getPlatformSettings();
}
