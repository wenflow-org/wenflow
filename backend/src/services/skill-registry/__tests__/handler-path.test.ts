import { compiledHandlerPath, handlerFileExists } from '../skills-file';

describe('handlerRef 路径解析（容器 dist 兼容）', () => {
  it('backend/src 下的 .ts handler 映射到 dist 的 .js 产物', () => {
    const mapped = compiledHandlerPath('backend/src/skills/goal-conversation/index.ts');
    expect(mapped).not.toBeNull();
    expect(mapped!.replace(/\\/g, '/')).toMatch(/\/dist\/skills\/goal-conversation\/index\.js$/);
  });

  it('非 backend/src 或非 .ts 路径不猜测编译产物', () => {
    expect(compiledHandlerPath('scripts/foo.ts')).toBeNull();
    expect(compiledHandlerPath('backend/src/skills/foo/index.js')).toBeNull();
  });

  it('源码仓库中的 handler 仍可直接判定存在', () => {
    expect(handlerFileExists('backend/src/skills/goal-conversation/index.ts')).toBe(true);
    expect(handlerFileExists('backend/src/skills/__missing__/index.ts')).toBe(false);
  });
});
