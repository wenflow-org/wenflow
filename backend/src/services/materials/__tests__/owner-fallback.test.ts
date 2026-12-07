/**
 * 归属键回退读取（2026-12-07 开放专题包）。
 *
 * 关键约束：
 * 1. 按 owner 顺序读取，学习者自己的记录优先；
 * 2. **不污染 `listMaterials`** —— 专题资料不得被自动扫库误注入无关路径。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  listMaterials,
  readMaterialFromOwners,
  readRecordFromOwners,
  writeMaterial,
  type MaterialRecord,
} from '../material-store';

const USER_ID = 'user-aaaaaaaa-1111-2222-3333-444455556666';
const TOPIC_OWNER = 'topic-5f0c2b1e-aaaa-bbbb-cccc-ddddeeeeffff';

function buildRecord(id: string, owner: string, name: string): MaterialRecord {
  return {
    id,
    userId: owner,
    name,
    ext: '.md',
    format: 'markdown',
    size: 10,
    charCount: 10,
    structure: {
      pageCount: null,
      slideCount: 0,
      sheetCount: 0,
      headingCount: 1,
      tableCount: 0,
      listCount: 0,
      paragraphCount: 1,
      chunkCount: 1,
    },
    anchors: [{ heading: name, location: '', preview: '' }],
    warnings: [],
    createdAt: new Date().toISOString(),
    origin: 'upload',
  };
}

const TOPIC_MATERIAL_ID = '11111111-2222-3333-4444-555555555555';
const USER_MATERIAL_ID = '99999999-8888-7777-6666-555555555555';

describe('readRecordFromOwners（专题资料按归属键回退读取）', () => {
  let root: string;
  let previousRoot: string | undefined;

  beforeEach(() => {
    previousRoot = process.env.MATERIAL_UPLOAD_DIR;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-topic-owner-'));
    process.env.MATERIAL_UPLOAD_DIR = root;
  });

  afterEach(() => {
    if (previousRoot === undefined) delete process.env.MATERIAL_UPLOAD_DIR;
    else process.env.MATERIAL_UPLOAD_DIR = previousRoot;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('专题目录下的资料可被读到', () => {
    writeMaterial(buildRecord(TOPIC_MATERIAL_ID, TOPIC_OWNER, '讲义一'), '# 讲义一\n\n正文');
    const record = readRecordFromOwners([USER_ID, TOPIC_OWNER], TOPIC_MATERIAL_ID);
    expect(record?.name).toBe('讲义一');
    expect(record?.userId).toBe(TOPIC_OWNER);
  });

  it('学习者自己的同 id 记录优先于专题记录', () => {
    writeMaterial(buildRecord(TOPIC_MATERIAL_ID, TOPIC_OWNER, '专题版'), '# 专题版');
    writeMaterial(buildRecord(TOPIC_MATERIAL_ID, USER_ID, '个人版'), '# 个人版');
    const record = readRecordFromOwners([USER_ID, TOPIC_OWNER], TOPIC_MATERIAL_ID);
    expect(record?.name).toBe('个人版');
  });

  it('owner 列表里没有该资料时返回 null', () => {
    writeMaterial(buildRecord(TOPIC_MATERIAL_ID, TOPIC_OWNER, '讲义一'), '# 讲义一');
    expect(readRecordFromOwners([USER_ID], TOPIC_MATERIAL_ID)).toBeNull();
    expect(readRecordFromOwners([], TOPIC_MATERIAL_ID)).toBeNull();
    expect(readRecordFromOwners([null, undefined, ''], TOPIC_MATERIAL_ID)).toBeNull();
  });

  it('非法 id 形态直接返回 null（不扫盘）', () => {
    expect(readRecordFromOwners([TOPIC_OWNER], '../etc/passwd')).toBeNull();
    expect(readRecordFromOwners([TOPIC_OWNER], 'not-a-uuid')).toBeNull();
  });

  it('**不污染 listMaterials**：专题资料不会出现在学习者资料库里', () => {
    writeMaterial(buildRecord(TOPIC_MATERIAL_ID, TOPIC_OWNER, '专题讲义'), '# 专题讲义');
    writeMaterial(buildRecord(USER_MATERIAL_ID, USER_ID, '个人资料'), '# 个人资料');

    const userList = listMaterials(USER_ID).map((record) => record.name);
    expect(userList).toContain('个人资料');
    expect(userList).not.toContain('专题讲义');
  });

  it('readMaterialFromOwners 返回正文并带出命中归属键', () => {
    writeMaterial(buildRecord(TOPIC_MATERIAL_ID, TOPIC_OWNER, '讲义一'), '# 讲义一\n\n专题正文');
    const found = readMaterialFromOwners([USER_ID, TOPIC_OWNER], TOPIC_MATERIAL_ID);
    expect(found?.ownerKey).toBe(TOPIC_OWNER);
    expect(found?.markdown).toContain('专题正文');
  });
});
