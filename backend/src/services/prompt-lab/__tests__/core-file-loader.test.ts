import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  computeCoreHash,
  loadCoreFile,
  normalizeCoreFile,
  parseCoreFile,
  scanCoreFiles,
  validateCoreFileShape,
  writeCoreVersionToCoreFile,
} from '../core-file-loader';

const VALID_CORE_YAML = `
skillId: goal-conversation
baseVersion: 1
identity: |
  学习目标澄清助手。通过对话澄清学习目标。
channels: [dialogue, state]
stateAdvance: true
rules:
  - 依据 state 找缺口，每轮只补最必要的一条信息
  - userInput 与 state 冲突时以 userInput 为准
fields:
  - { name: reply, type: string, desc: 本轮回复，一次只问一个问题, turn: true }
  - { name: surface_goal, type: string, desc: 用户声称的目标，保留原话 }
  - { name: confirmedProposal, type: object?, desc: 确认后的方向 }
constraints:
  - 无证据留空，不编造
params: { temperature: 0.7, maxTokens: 8000, failurePolicy: retry }
deltaOutput: true
`;

function loadValidCore() {
  const parsed = parseCoreFile('/tmp/core/goal-conversation.yaml', VALID_CORE_YAML);
  expect(parsed.diagnostics).toEqual([]);
  expect(parsed.core).not.toBeNull();
  return parsed.core!;
}

describe('core-file-loader：parseCoreFile / validateCoreFileShape', () => {
  it('合法核心文件解析为规整 CoreFile', () => {
    const core = loadValidCore();
    expect(core.skillId).toBe('goal-conversation');
    expect(core.baseVersion).toBe(1);
    expect(core.channels).toEqual(['dialogue', 'state']);
    expect(core.stateAdvance).toBe(true);
    expect(core.rules).toHaveLength(2);
    expect(core.fields).toHaveLength(3);
    expect(core.fields[0]).toMatchObject({ name: 'reply', type: 'string', optional: false, turn: true });
    expect(core.fields[2]).toMatchObject({ name: 'confirmedProposal', type: 'object?', optional: true, turn: false });
    expect(core.params).toEqual({ temperature: 0.7, maxTokens: 8000, failurePolicy: 'retry' });
    expect(core.deltaOutput).toBe(true);
  });

  it('缺省可选项使用默认值', () => {
    const raw = normalizeCoreFile({
      skillId: 'x',
      baseVersion: 1,
      identity: 'id',
      channels: ['dialogue'],
      rules: ['r'],
      fields: [{ name: 'f', type: 'string', desc: 'd' }],
      constraints: [],
      params: { temperature: 0.5, maxTokens: 100, failurePolicy: 'retry' },
    } as never);
    expect(raw.stateAdvance).toBe(false);
    expect(raw.deltaOutput).toBe(false);
    expect(raw.examples).toBeUndefined();
  });

  it.each([
    ['缺 skillId', { skillId: '' }, 'skillId-required'],
    ['baseVersion 非整数', { baseVersion: 0 }, 'baseVersion-invalid'],
    ['缺 identity', { identity: ' ' }, 'identity-required'],
    ['channels 为空', { channels: [] }, 'channels-required'],
    ['未知材料池', { channels: ['memory'] }, 'channel-unknown'],
    ['rules 为空', { rules: [] }, 'rules-required'],
    ['fields 为空', { fields: [] }, 'fields-required'],
    ['字段重名', { fields: [{ name: 'a', type: 'string', desc: 'x' }, { name: 'a', type: 'string', desc: 'y' }] }, 'field-name-duplicate'],
    ['平台字段禁出', { fields: [{ name: 'stage', type: 'string', desc: 'x' }] }, 'field-name-platform'],
    ['字段名非法', { fields: [{ name: 'Reply', type: 'string', desc: 'x' }] }, 'field-name-invalid'],
    ['类型不在词表', { fields: [{ name: 'a', type: 'map', desc: 'x' }] }, 'field-type-unknown'],
    ['缺 desc', { fields: [{ name: 'a', type: 'string' }] }, 'field-desc-required'],
    ['缺 constraints', { constraints: undefined }, 'constraints-required'],
    ['failurePolicy 非法', { params: { temperature: 0.7, maxTokens: 100, failurePolicy: 'ignore' } }, 'params-failurePolicy-unknown'],
    ['未知顶层键', { unknownKey: 1 }, 'unknown-key'],
  ])('schema 校验拦截：%s', (_label, patch, expectedCode) => {
    const base = {
      skillId: 'x',
      baseVersion: 1,
      identity: 'id',
      channels: ['dialogue'],
      rules: ['r'],
      fields: [{ name: 'f', type: 'string', desc: 'd' }],
      constraints: [],
      params: { temperature: 0.5, maxTokens: 100, failurePolicy: 'retry' },
    };
    const raw = { ...base, ...(patch as Record<string, unknown>) };
    const issues = validateCoreFileShape(raw);
    expect(issues.some((issue) => issue.code === expectedCode)).toBe(true);
  });

  it('YAML 解析失败返回 yaml-parse-error 诊断', () => {
    const parsed = parseCoreFile('/tmp/bad.yaml', 'skillId: [unclosed');
    expect(parsed.core).toBeNull();
    expect(parsed.diagnostics[0].code).toBe('yaml-parse-error');
  });

  it('schema 错误返回 schema-error 诊断且不阻断', () => {
    const parsed = parseCoreFile('/tmp/bad.yaml', 'skillId: x');
    expect(parsed.core).toBeNull();
    expect(parsed.diagnostics[0].code).toBe('schema-error');
    expect(parsed.diagnostics[0].issues!.length).toBeGreaterThan(1);
  });
});

describe('core-file-loader：computeCoreHash', () => {
  it('键序无关：同一内容不同键序哈希相同', () => {
    const coreA = loadValidCore();
    const reordered = normalizeCoreFile({
      params: { failurePolicy: 'retry', maxTokens: 8000, temperature: 0.7 },
      constraints: ['无证据留空，不编造'],
      fields: [
        { name: 'reply', type: 'string', desc: '本轮回复，一次只问一个问题', turn: true },
        { name: 'surface_goal', type: 'string', desc: '用户声称的目标，保留原话' },
        { name: 'confirmedProposal', type: 'object?', desc: '确认后的方向' },
      ],
      rules: ['依据 state 找缺口，每轮只补最必要的一条信息', 'userInput 与 state 冲突时以 userInput 为准'],
      channels: ['dialogue', 'state'],
      stateAdvance: true,
      identity: '学习目标澄清助手。通过对话澄清学习目标。',
      baseVersion: 1,
      skillId: 'goal-conversation',
      deltaOutput: true,
    } as never);
    expect(computeCoreHash(coreA)).toBe(computeCoreHash(reordered));
  });

  it('内容变化哈希变化；filePath 不参与哈希', () => {
    const core = loadValidCore();
    const changed = { ...core, identity: '另一个身份' };
    expect(computeCoreHash(changed)).not.toBe(computeCoreHash(core));
    const otherPath = { ...core, filePath: '/elsewhere/other.yaml' };
    expect(computeCoreHash(otherPath)).toBe(computeCoreHash(core));
  });
});

describe('core-file-loader：scanCoreFiles / loadCoreFile', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-files-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('扫描目录：合法文件入库，非法文件进 diagnostics 且不阻断', () => {
    fs.writeFileSync(path.join(tmpDir, 'good.yaml'), VALID_CORE_YAML, 'utf-8');
    fs.writeFileSync(path.join(tmpDir, 'bad.yaml'), 'skillId: x', 'utf-8');
    const scan = scanCoreFiles(tmpDir);
    expect(scan.files.map((f) => f.skillId)).toEqual(['goal-conversation']);
    expect(scan.diagnostics).toHaveLength(1);
    expect(scan.diagnostics[0].code).toBe('schema-error');
  });

  it('loadCoreFile：文件不存在返回 null；存在但非法返回 core=null', () => {
    expect(loadCoreFile('missing', tmpDir)).toBeNull();
    fs.writeFileSync(path.join(tmpDir, 'bad.yaml'), 'skillId: x', 'utf-8');
    const loaded = loadCoreFile('bad', tmpDir);
    expect(loaded).not.toBeNull();
    expect(loaded!.core).toBeNull();
    expect(loaded!.diagnostics[0].code).toBe('schema-error');
  });

  it('目录不存在时返回空扫描结果', () => {
    const scan = scanCoreFiles(path.join(tmpDir, 'not-exist'));
    expect(scan.files).toEqual([]);
    expect(scan.diagnostics).toEqual([]);
  });
});

describe('core-file-loader：结构化 enumValues / 嵌套 properties（Q11 前置）', () => {
  const STRUCTURED_YAML = `
skillId: goal-conversation
baseVersion: 1
identity: |
  学习目标澄清助手。
channels: [dialogue, state]
rules:
  - 保持简洁
fields:
  - name: stance
    type: enum
    desc: 对提案的态度
    enumValues: [agree, uncertain, divergent]
  - name: plan
    type: object
    desc: 方案
    properties:
      - { name: title, type: string, desc: 标题 }
      - { name: steps, type: "string[]", desc: 步骤 }
  - name: items
    type: object[]
    desc: 条目
    properties:
      - { name: label, type: string, desc: 名称 }
constraints: []
params: { temperature: 0.7, maxTokens: 8000, failurePolicy: retry }
`;

  it('enum 的结构化候选值被解析；object/object[] 的嵌套子字段递归解析', () => {
    const parsed = parseCoreFile('/tmp/core/x.yaml', STRUCTURED_YAML);
    expect(parsed.diagnostics).toEqual([]);
    const core = parsed.core!;
    expect(core.fields[0].enumValues).toEqual(['agree', 'uncertain', 'divergent']);
    expect(core.fields[1].properties?.map((f) => f.name)).toEqual(['title', 'steps']);
    expect(core.fields[1].properties?.[1]).toMatchObject({ name: 'steps', type: 'string[]' });
    expect(core.fields[2].properties?.map((f) => f.name)).toEqual(['label']);
  });

  it('未声明时保持向后兼容：不产生 enumValues / properties 键', () => {
    const core = loadValidCore();
    expect(core.fields[0]).not.toHaveProperty('enumValues');
    expect(core.fields[0]).not.toHaveProperty('properties');
    expect(core.fields[2]).not.toHaveProperty('properties');
  });

  it('校验：enumValues 必须非空字符串数组；properties 仅适用 object/object[]', () => {
    const base = {
      skillId: 'x', baseVersion: 1, identity: 'id', channels: ['dialogue'], rules: ['r'],
      constraints: [], params: { temperature: 0.7, maxTokens: 100, failurePolicy: 'retry' },
    };
    const emptyEnum = validateCoreFileShape({
      ...base,
      fields: [{ name: 'a', type: 'enum', desc: 'd', enumValues: [] }],
    });
    expect(emptyEnum.some((issue) => issue.code === 'field-enumValues-invalid')).toBe(true);

    const badProps = validateCoreFileShape({
      ...base,
      fields: [{ name: 'a', type: 'string', desc: 'd', properties: [{ name: 'b', type: 'string', desc: 'd' }] }],
    });
    expect(badProps.some((issue) => issue.code === 'field-properties-unsupported')).toBe(true);

    const emptyProps = validateCoreFileShape({
      ...base,
      fields: [{ name: 'a', type: 'object', desc: 'd', properties: [] }],
    });
    expect(emptyProps.some((issue) => issue.code === 'field-properties-invalid')).toBe(true);
  });
});

describe('writeCoreVersionToCoreFile：版本号回写保留格式', () => {
  let dir = '';
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-version-')); });
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

  it('无 coreVersion 时插到 baseVersion 之后，且不动其它行', () => {
    const file = path.join(dir, 'demo.yaml');
    const raw = 'skillId: demo\nbaseVersion: 1\nidentity: |\n  角色\n';
    fs.writeFileSync(file, raw, 'utf8');

    expect(writeCoreVersionToCoreFile('demo', 7, dir)).toBe(true);

    expect(fs.readFileSync(file, 'utf8')).toBe('skillId: demo\nbaseVersion: 1\ncoreVersion: 7\nidentity: |\n  角色\n');
  });

  it('已有 coreVersion 时原位替换；CRLF 行尾保持不变', () => {
    const file = path.join(dir, 'demo.yaml');
    fs.writeFileSync(file, 'skillId: demo\r\nbaseVersion: 1\r\ncoreVersion: 3\r\nidentity: |\r\n  角色\r\n', 'utf8');

    expect(writeCoreVersionToCoreFile('demo', 9, dir)).toBe(true);

    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('coreVersion: 9');
    expect(text).not.toContain('coreVersion: 3');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n'); // 全部仍为 CRLF（无裸 LF）
  });

  it('非法 skillId / 版本号 / 缺 baseVersion 返回 false 且不写文件', () => {
    const file = path.join(dir, 'demo.yaml');
    const raw = 'skillId: demo\nidentity: x\n';
    fs.writeFileSync(file, raw, 'utf8');

    expect(writeCoreVersionToCoreFile('../demo', 1, dir)).toBe(false);
    expect(writeCoreVersionToCoreFile('demo', 0, dir)).toBe(false);
    expect(writeCoreVersionToCoreFile('demo', 2, dir)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
  });
});

describe('core-file-loader：结构化条件规则 { when, scope?, text }', () => {
  const baseYaml = [
    'skillId: demo-when',
    'baseVersion: 1',
    'identity: 测试角色',
    'channels: [dialogue]',
    'fields:',
    '  - name: reply',
    '    type: string',
    '    desc: 回复',
    'constraints: []',
    'params: { temperature: 0.3, maxTokens: 4000, failurePolicy: retry }',
  ].join('\n');

  it('合法结构化规则通过校验并保留 scope', () => {
    const raw = `${baseYaml}\nrules:\n  - 常驻规则\n  - when: "controls.emitCheckpoint === true"\n    scope: turn\n    text: "按契约出题"\n`;
    const { core, diagnostics } = parseCoreFile('demo-when.yaml', raw);
    expect(diagnostics).toEqual([]);
    expect(core?.rules).toEqual([
      '常驻规则',
      { when: 'controls.emitCheckpoint === true', scope: 'turn', text: '按契约出题' },
    ]);
  });

  it('拦截非法 when 语法、非法 scope、缺 text 与未知键', () => {
    const bad = `${baseYaml}\nrules:\n  - when: "controls..bad ==="\n    scope: invalid_scope\n    extra: 1\n`;
    const { core, diagnostics } = parseCoreFile('bad.yaml', bad);
    expect(core).toBeNull();
    const codes = diagnostics[0]?.issues?.map((i) => i.code) ?? [];
    expect(codes).toContain('rules-when-invalid');
    expect(codes).toContain('rules-scope-invalid');
    expect(codes).toContain('rules-text-required');
    expect(codes).toContain('rules-unknown-key');
  });
});
