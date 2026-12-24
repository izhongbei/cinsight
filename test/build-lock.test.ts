import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

import {
  DEFAULT_BUILD_LOCK_STALE_MS,
  acquireBuildLock,
  heartbeatBuildLock,
  releaseBuildLock,
  type BuildLockInfo,
} from '../src/core/build-lock'

async function withLockDir(t: TestContext): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ci-build-lock-'))
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  return path.join(dir, 'build.lock')
}

async function readLock(lockPath: string): Promise<BuildLockInfo> {
  return JSON.parse(await fs.readFile(lockPath, 'utf8')) as BuildLockInfo
}

test('build lock: fresh acquire creates the JSON lock file', async (t) => {
  const lockPath = await withLockDir(t)
  const result = await acquireBuildLock(lockPath, { pid: 1001, now: 5000 })
  assert.equal(result.acquired, true)
  const info = await readLock(lockPath)
  assert.deepEqual(info, { pid: 1001, startedAt: 5000, heartbeatAt: 5000 })
})

test('build lock: second acquire by a live holder is held with holder info', async (t) => {
  const lockPath = await withLockDir(t)
  const alive = (): boolean => true
  await acquireBuildLock(lockPath, { pid: 1111, now: 1000, isPidAlive: alive })
  const second = await acquireBuildLock(lockPath, { pid: 2222, now: 2000, isPidAlive: alive })
  assert.equal(second.acquired, false)
  assert.equal(second.reason, 'held')
  assert.deepEqual(second.holder, { pid: 1111, startedAt: 1000, heartbeatAt: 1000 })
  assert.equal((await readLock(lockPath)).pid, 1111, 'holder lock file is untouched')
})

test('build lock: dead holder pid is stolen', async (t) => {
  const lockPath = await withLockDir(t)
  await acquireBuildLock(lockPath, { pid: 1111, now: 1000, isPidAlive: () => true })
  const second = await acquireBuildLock(lockPath, {
    pid: 2222,
    now: 2000,
    isPidAlive: () => false,
  })
  assert.equal(second.acquired, true)
  assert.equal((await readLock(lockPath)).pid, 2222)
})

test('build lock: stale heartbeat is stolen', async (t) => {
  const lockPath = await withLockDir(t)
  await acquireBuildLock(lockPath, {
    pid: 1111,
    now: 1000,
    staleMs: 100,
    isPidAlive: () => true,
  })
  const second = await acquireBuildLock(lockPath, {
    pid: 2222,
    now: 1200,
    staleMs: 100,
    isPidAlive: () => true,
  })
  assert.equal(second.acquired, true)
  assert.equal((await readLock(lockPath)).pid, 2222)
})

test('build lock: malformed lock file is stolen', async (t) => {
  const lockPath = await withLockDir(t)
  await fs.writeFile(lockPath, '{not valid json', 'utf8')
  const result = await acquireBuildLock(lockPath, { pid: 1111, now: 1000 })
  assert.equal(result.acquired, true)
  assert.equal((await readLock(lockPath)).pid, 1111)
})

test('build lock: heartbeat only touches heartbeatAt and only for the owner', async (t) => {
  const lockPath = await withLockDir(t)
  await acquireBuildLock(lockPath, { pid: 1111, now: 1000 })
  await heartbeatBuildLock(lockPath, { pid: 1111, now: 9000 })
  assert.deepEqual(await readLock(lockPath), { pid: 1111, startedAt: 1000, heartbeatAt: 9000 })

  await heartbeatBuildLock(lockPath, { pid: 2222, now: 12000 })
  assert.deepEqual(
    await readLock(lockPath),
    { pid: 1111, startedAt: 1000, heartbeatAt: 9000 },
    'non-owner heartbeat must not modify the lock',
  )
})

test('build lock: release only removes the lock owned by the current pid', async (t) => {
  const lockPath = await withLockDir(t)
  await acquireBuildLock(lockPath, { pid: 1111, now: 1000 })
  await releaseBuildLock(lockPath, { pid: 2222 })
  assert.equal((await readLock(lockPath)).pid, 1111, 'foreign release leaves the lock')
  await releaseBuildLock(lockPath, { pid: 1111 })
  await assert.rejects(fs.readFile(lockPath, 'utf8'), { code: 'ENOENT' })
})

test('build lock: default stale threshold is sane (10 minutes)', () => {
  assert.ok(Number.isFinite(DEFAULT_BUILD_LOCK_STALE_MS))
  assert.ok(DEFAULT_BUILD_LOCK_STALE_MS >= 60_000)
  assert.ok(DEFAULT_BUILD_LOCK_STALE_MS <= 60 * 60 * 1000)
})
