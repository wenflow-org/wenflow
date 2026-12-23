import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Docker 迁移链契约（2026-12-14 审计回归）。
 *
 * migrate 容器运行的是 runtime 镜像：`npm ci --omit=dev`、不拷贝 `src/`、没有 ts-node。
 * 因此 `prisma:migrate:deploy:all` 里的每一条子命令都必须是纯 JS 可执行入口。
 * 本测试锁住该链路，避免再把 `ts-node src/scripts/*.ts` 塞回 deploy 脚本。
 */
const backendRoot = resolve(__dirname, '..', '..', '..')
const repoRoot = resolve(backendRoot, '..')

function read(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), 'utf8')
}

describe('Docker 迁移链', () => {
  it('prisma:migrate:deploy:all 不含 ts-node / src 脚本', () => {
    const pkg = JSON.parse(read('backend/package.json')) as { scripts: Record<string, string> }
    const chain = pkg.scripts['prisma:migrate:deploy:all']
    expect(chain).toContain('telemetry:migrate:deploy')
    expect(pkg.scripts['telemetry:migrate:deploy']).not.toMatch(/ts-node|src\/scripts/)
    expect(pkg.scripts['telemetry:validate']).not.toMatch(/ts-node|src\/scripts/)
  })

  it('runtime 镜像包含遥测迁移 JS 与运行时校验脚本', () => {
    const dockerfile = read('backend/Dockerfile')
    expect(dockerfile).toContain('deploy-telemetry-schema.js')
    expect(dockerfile).toContain('validate-runtime-environment.js')
  })

  it('compose 的 migrate 服务通过 deploy:all 执行迁移', () => {
    const compose = read('docker-compose.yml')
    expect(compose).toContain('prisma:migrate:deploy:all')
  })
})
