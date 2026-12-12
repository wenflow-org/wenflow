import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { usePageData } from '../usePageData'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('usePageData 三态', () => {
  it('成功后写入 data，loading 归位', async () => {
    const page = usePageData<string[]>({ initial: [] })
    const result = await page.run(async () => ['a', 'b'])
    await nextTick()

    expect(result).toEqual(['a', 'b'])
    expect(page.data.value).toEqual(['a', 'b'])
    expect(page.error.value).toBeNull()
    expect(page.loading.value).toBe(false)
    expect(page.loaded.value).toBe(true)
    expect(page.isEmpty.value).toBe(false)
  })

  it('失败时保留旧数据、置 error，且不进入 empty 态', async () => {
    const page = usePageData<string[]>({ initial: [] })
    await page.run(async () => ['cached'])

    const result = await page.run(async () => {
      throw new Error('boom')
    })
    await nextTick()

    expect(result).toBeNull()
    expect(page.data.value).toEqual(['cached'])
    expect(page.error.value?.message).toBe('boom')
    expect(page.isEmpty.value).toBe(false)
  })

  it('并发时只有最后一次请求能写回（过期响应丢弃）', async () => {
    const page = usePageData<string[]>({ initial: [] })
    const slow = deferred<string[]>()
    const fast = deferred<string[]>()

    const first = page.run(() => slow.promise)
    const second = page.run(() => fast.promise)

    fast.resolve(['new'])
    await expect(second).resolves.toEqual(['new'])

    slow.resolve(['stale'])
    await expect(first).resolves.toBeNull()
    await nextTick()

    expect(page.data.value).toEqual(['new'])
  })

  it('空数组成功加载后才是 empty；初始未加载不算 empty', async () => {
    const page = usePageData<string[]>({ initial: [] })
    // 初始值虽然是 []，但还没成功加载过：页面应走首屏骨架而不是空态
    expect(page.isEmpty.value).toBe(false)

    await page.run(async () => [])
    expect(page.loaded.value).toBe(true)
    expect(page.isEmpty.value).toBe(true)
  })

  it('reset 清空并作废在途请求', async () => {
    const page = usePageData<string[]>({ initial: [] })
    const pending = deferred<string[]>()
    const running = page.run(() => pending.promise)

    page.reset()
    pending.resolve(['late'])
    await expect(running).resolves.toBeNull()
    await nextTick()

    expect(page.data.value).toEqual([])
    expect(page.loaded.value).toBe(false)
    expect(page.error.value).toBeNull()
  })

  it('自定义 isEmpty 生效', async () => {
    const page = usePageData<{ total: number }>({
      initial: { total: 0 },
      isEmpty: (data) => data.total === 0
    })
    await page.run(async () => ({ total: 0 }))
    expect(page.isEmpty.value).toBe(true)

    await page.run(async () => ({ total: 3 }))
    expect(page.isEmpty.value).toBe(false)
  })
})
