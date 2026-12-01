/**
 * 上传资料离线质检：只写 quality 元数据，不阻塞、不删文件。
 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readRecord, writeMaterial, type MaterialRecord } from '../material-store';
import { checkUploadedMaterialQuality, scheduleUploadedMaterialQualityCheck, ensureMaterialQualityVerdicts } from '../material-quality-check.service';
import type { MaterialGateVerdict } from '../material-quality-gate';

let root = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-quality-check-'));
  process.env.MATERIAL_UPLOAD_DIR = root;
});

afterEach(() => {
  delete process.env.MATERIAL_UPLOAD_DIR;
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
});

function record(id: string): MaterialRecord {
  return {
    id,
    userId: 'user-1',
    name: '新旧教材对比论文.md',
    ext: '.md',
    format: 'md',
    size: 100,
    charCount: 100,
    structure: { pageCount: null, slideCount: 0, sheetCount: 0, headingCount: 0, tableCount: 0, listCount: 0, paragraphCount: 1, chunkCount: 1 },
    anchors: [],
    warnings: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    origin: 'upload',
    contentHash: crypto.randomUUID(),
  };
}

const VERDICT: MaterialGateVerdict = {
  action: 'reject',
  usable: 0.9,
  defect: 'ok',
  genre: 'pedagogy_paper',
  topicMatch: 0.9,
  hasProse: 0.9,
  reason: '体裁 pedagogy_paper',
};

describe('checkUploadedMaterialQuality', () => {
  it('判决写入记录 quality 字段，文件仍在', async () => {
    const item = record(crypto.randomUUID());
    writeMaterial(item, '正文');
    const gate = jest.fn(async () => VERDICT);

    const verdict = await checkUploadedMaterialQuality('user-1', item.id, '正文', { gate });

    expect(gate).toHaveBeenCalledWith(expect.objectContaining({ title: item.name, text: '正文' }));
    expect(verdict).toEqual(VERDICT);
    expect(readRecord('user-1', item.id)?.quality).toEqual(VERDICT);
  });

  it('schedule 只在后台补写，调用方不必等待', async () => {
    const item = record(crypto.randomUUID());
    writeMaterial(item, '正文');
    const gate = jest.fn(async () => VERDICT);

    scheduleUploadedMaterialQualityCheck('user-1', item.id, '正文', { gate });
    expect(readRecord('user-1', item.id)?.quality).toBeUndefined();

    await new Promise((resolve) => setImmediate(resolve));
    expect(readRecord('user-1', item.id)?.quality?.genre).toBe('pedagogy_paper');
  });

  it('路径生成前兜底：只给没有 quality 的记录补判，已有判决不重复调用', async () => {
    const missing = record(crypto.randomUUID());
    const checked = { ...record(crypto.randomUUID()), quality: { ...VERDICT, action: 'accept' as const, genre: 'textbook' as const, reason: '通过' } };
    writeMaterial(missing, '正文');
    writeMaterial(checked, '正文');
    const gate = jest.fn(async () => VERDICT);

    const result = await ensureMaterialQualityVerdicts('user-1', [missing, checked], { gate, deadlineMs: 1_000 });

    expect(gate).toHaveBeenCalledTimes(1);
    expect(readRecord('user-1', missing.id)?.quality?.genre).toBe('pedagogy_paper');
    expect(result.find((item) => item.id === checked.id)?.quality?.action).toBe('accept');
  });
});
