import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const jsYaml = require('js-yaml') as { load: (text: string) => unknown }
const repoRoot = resolve(__dirname, '..', '..', '..', '..')
const workflowPath = join(repoRoot, '.github', 'workflows', 'docker-build.yml')
const workflowText = readFileSync(workflowPath, 'utf8')

interface WorkflowStep { run?: string; uses?: string; with?: Record<string, unknown> }
interface WorkflowJob { steps?: WorkflowStep[] }
interface WorkflowShape { jobs?: Record<string, WorkflowJob> }

describe('docker-build workflow 静态门禁', () => {
  it('YAML 可解析，包含 push/PR 触发与 compose/backend/nginx 三个 job', () => {
    const workflow = jsYaml.load(workflowText) as WorkflowShape
    expect(Object.keys(workflow.jobs ?? {}).sort()).toEqual(['backend-image', 'compose-config', 'nginx-image'])
    expect(workflowText).toMatch(/^\s{2}push:/m)
    expect(workflowText).toMatch(/^\s{2}pull_request:/m)
    expect(workflowText).toContain('workflow_dispatch:')
    for (const job of Object.values(workflow.jobs ?? {})) {
      const steps = job.steps ?? []
      expect(steps.some(step => step.uses === 'actions/checkout@v4')).toBe(true)
    }
  })

  it('构建 backend/Dockerfile 与 Dockerfile.nginx 生产镜像并运行 nginx -t', () => {
    const workflow = jsYaml.load(workflowText) as WorkflowShape
    const steps = Object.values(workflow.jobs ?? {}).flatMap(job => job.steps ?? [])
    const buildFiles = steps
      .filter(step => step.uses === 'docker/build-push-action@v6')
      .map(step => String(step.with?.file ?? ''))
    expect(buildFiles).toEqual(expect.arrayContaining(['backend/Dockerfile', 'Dockerfile.nginx']))
    expect(buildFiles.every(file => steps.some(step => String(step.with?.file ?? '') === file && step.with?.push === false))).toBe(true)
    const runText = steps.map(step => step.run ?? '').join('\n')
    // nginx -t 在构建产物内执行（compose 网络外的 upstream 主机名用 --add-host 解析）。
    expect(runText).toContain('docker run --rm --add-host backend:127.0.0.1 --entrypoint nginx wenflow-nginx:ci -t')
    expect(workflowText).toContain('Build nginx image & nginx -t')
    expect(runText).toContain('dist/operations/secrets-migration.cli.js')
    expect(runText).toContain('WENFLOW_DATA_DIR')
  })

  it('用示例 env 校验 docker compose config 且不强行启用独立遥测库', () => {
    const workflow = jsYaml.load(workflowText) as WorkflowShape
    const steps = Object.values(workflow.jobs ?? {}).flatMap(job => job.steps ?? [])
    const runText = steps.map(step => step.run ?? '').join('\n')
    expect(runText).toContain('cp backend/.env.production.example backend/.env')
    expect(workflowText).toContain('chmod 600 backend/.env')
    expect(runText).toContain('docker compose config')
    expect(runText).toContain('docker compose -f docker-compose.yml -f docker-compose.operations.yml config')
    expect(runText).toContain('WENFLOW_BACKUP_HOST_DIR')
    expect(runText).toContain('TELEMETRY_DATABASE_URL must stay opt-in')
  })
})
