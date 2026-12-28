/**
 * T9-03：Keyring 连续性标记（启动时缺历史 Key → 明确报 keyId）。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import { resolveKeyringMarkerPath, verifyKeyringContinuity, warnUnusedKeyringRemovalOverride } from '../env';
import { logger } from '../../utils/logger';

const KEY_V1 = randomBytes(32).toString('base64');
const KEY_V2 = randomBytes(32).toString('base64');
const KEY_V1B = randomBytes(32).toString('base64');

describe('T9-03：Keyring 连续性', () => {
  let tempDir: string;
  let markerPath: string;
  let previousKeys: string | undefined;
  let previousCurrent: string | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-keyring-'));
    markerPath = path.join(tempDir, 'keyring-fingerprint.json');
    previousKeys = process.env.SECRET_ENCRYPTION_KEYS;
    previousCurrent = process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID;
    process.env.SECRET_ENCRYPTION_KEYS = `v1:${KEY_V1}`;
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'v1';
  });

  afterEach(() => {
    if (previousKeys === undefined) delete process.env.SECRET_ENCRYPTION_KEYS;
    else process.env.SECRET_ENCRYPTION_KEYS = previousKeys;
    if (previousCurrent === undefined) delete process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID;
    else process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = previousCurrent;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('默认标记路径跟随 WENFLOW_RUNTIME_DIR（容器数据卷）或 backend/.runtime', () => {
    expect(resolveKeyringMarkerPath({ WENFLOW_RUNTIME_DIR: tempDir })).toBe(path.join(tempDir, '.runtime', 'keyring-fingerprint.json'));
    expect(resolveKeyringMarkerPath({})).toContain(path.join('.runtime', 'keyring-fingerprint.json'));
  });

  it('首次启动写入标记（只有指纹，无密钥原文）且不报缺失', () => {
    const result = verifyKeyringContinuity({ markerPath });
    expect(result.created).toBe(true);
    expect(result.missingKeyIds).toEqual([]);
    expect(fs.existsSync(markerPath)).toBe(true);
    const raw = fs.readFileSync(markerPath, 'utf8');
    expect(raw).toContain('wenflow-keyring-marker/v1');
    expect(raw).not.toContain(KEY_V1);
    expect(raw).toContain('sha256:');
  });

  it('新增 Key + 切 currentKeyId 后旧 Key 仍在 → 通过，并把新 Key 记入标记', () => {
    verifyKeyringContinuity({ markerPath });
    process.env.SECRET_ENCRYPTION_KEYS = `v1:${KEY_V1},v2:${KEY_V2}`;
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'v2';
    const rotated = verifyKeyringContinuity({ markerPath });
    expect(rotated.missingKeyIds).toEqual([]);
    expect(rotated.updated).toBe(true);
    const saved = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as { keyring: { keys: Array<{ keyId: string }> } };
    expect(saved.keyring.keys.map((key) => key.keyId).sort()).toEqual(['v1', 'v2']);
  });

  it('删掉历史 Key → 明确报出缺失 keyId；override 放行一次后更新标记、下次不再报', () => {
    verifyKeyringContinuity({ markerPath });
    process.env.SECRET_ENCRYPTION_KEYS = `v1:${KEY_V1},v2:${KEY_V2}`;
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'v2';
    verifyKeyringContinuity({ markerPath });
    // 模拟漏保留 v1 直接切到 v2
    process.env.SECRET_ENCRYPTION_KEYS = `v2:${KEY_V2}`;
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'v2';
    const missing = verifyKeyringContinuity({ markerPath });
    expect(missing.missingKeyIds).toEqual(['v1']);
    // 未 override 时标记不被改写（下次仍拦截）
    expect(verifyKeyringContinuity({ markerPath }).missingKeyIds).toEqual(['v1']);
    // 显式 override 一次：放行并更新标记（当前仅 v2）
    const allowed = verifyKeyringContinuity({ markerPath, env: { ...process.env, WENFLOW_ALLOW_KEYRING_KEY_REMOVAL: '1' } });
    expect(allowed.missingKeyIds).toEqual(['v1']);
    expect(allowed.updated).toBe(true);
    expect(verifyKeyringContinuity({ markerPath }).missingKeyIds).toEqual([]);
  });

  it('同 keyId 但密钥值变了（指纹不同）也判缺失', () => {
    verifyKeyringContinuity({ markerPath });
    process.env.SECRET_ENCRYPTION_KEYS = `v1:${KEY_V1B}`;
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'v1';
    expect(verifyKeyringContinuity({ markerPath }).missingKeyIds).toEqual(['v1']);
  });

  it('标记损坏不阻断启动：告警后按当前 Keyring 重写', () => {
    fs.writeFileSync(markerPath, '{not valid json');
    const result = verifyKeyringContinuity({ markerPath });
    expect(result.missingKeyIds).toEqual([]);
    expect(result.updated).toBe(true);
    expect(() => JSON.parse(fs.readFileSync(markerPath, 'utf8'))).not.toThrow();
  });

  it('未配置 Keyring（开发/测试）时跳过，不写标记', () => {
    delete process.env.SECRET_ENCRYPTION_KEYS;
    delete process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID;
    const result = verifyKeyringContinuity({ markerPath });
    expect(result.created).toBe(false);
    expect(fs.existsSync(markerPath)).toBe(false);
  });

  it('无历史密钥缺失时仍保留一次性放行开关 → 启动告警提醒移除', () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      expect(warnUnusedKeyringRemovalOverride({ missingKeyIds: [] }, { WENFLOW_ALLOW_KEYRING_KEY_REMOVAL: '1' })).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('WENFLOW_ALLOW_KEYRING_KEY_REMOVAL=1'));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('移除'));
      expect(warnUnusedKeyringRemovalOverride({ missingKeyIds: [] }, { WENFLOW_ALLOW_KEYRING_KEY_REMOVAL: '0' })).toBe(false);
      expect(warnUnusedKeyringRemovalOverride({ missingKeyIds: ['v1'] }, { WENFLOW_ALLOW_KEYRING_KEY_REMOVAL: '1' })).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });
});
