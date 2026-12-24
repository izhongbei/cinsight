/**
 * 跨窗口构建锁：同一 workspace 的 storage 目录下只允许一个窗口写快照。
 *
 * 锁文件与快照同级（build.lock），内容为 JSON `{pid, startedAt, heartbeatAt}`。
 * 获取用 `fs.open(path, 'wx')` 原子创建；已存在时检查持有者：进程已退出、心跳超时、
 * 或文件损坏都视为陈旧锁，删除后重试（最多 maxAttempts 次）。核心层不依赖 vscode。
 */
import * as fs from 'node:fs/promises'

export interface BuildLockInfo {
  readonly pid: number
  readonly startedAt: number
  readonly heartbeatAt: number
}

export interface AcquireBuildLockOptions {
  readonly pid?: number
  readonly now?: number
  readonly staleMs?: number
  readonly isPidAlive?: (pid: number) => boolean
  readonly maxAttempts?: number
}

export type AcquireBuildLockResult =
  | { readonly acquired: true }
  | { readonly acquired: false; readonly holder?: BuildLockInfo; readonly reason: 'held' | 'error' }

/** 心跳超过 10 分钟未更新即视为陈旧锁（另一个窗口可能已崩溃/休眠）。 */
export const DEFAULT_BUILD_LOCK_STALE_MS = 10 * 60 * 1000
/** service 的心跳间隔。 */
export const BUILD_LOCK_HEARTBEAT_MS = 30 * 1000
const DEFAULT_MAX_ATTEMPTS = 3

/** 默认进程存活判断：`process.kill(pid, 0)`；EPERM 表示进程存在但无权发信号。 */
function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

function parseLockInfo(raw: string): BuildLockInfo | undefined {
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object') return undefined
    const record = value as Record<string, unknown>
    if (typeof record.pid !== 'number' || !Number.isFinite(record.pid) || record.pid <= 0) {
      return undefined
    }
    if (typeof record.startedAt !== 'number' || !Number.isFinite(record.startedAt)) return undefined
    if (typeof record.heartbeatAt !== 'number' || !Number.isFinite(record.heartbeatAt)) {
      return undefined
    }
    return {
      pid: record.pid,
      startedAt: record.startedAt,
      heartbeatAt: record.heartbeatAt,
    }
  } catch {
    return undefined
  }
}

async function unlinkIfPresent(lockPath: string): Promise<void> {
  try {
    await fs.unlink(lockPath)
  } catch {
    // 已被其他窗口删除：忽略
  }
}

/**
 * 获取锁。成功返回 `{acquired:true}`；被其他窗口持有返回 holder；读写/解析外的 I/O
 * 失败返回 `{acquired:false, reason:'error'}`（调用方可选择降级为无锁构建）。
 */
export async function acquireBuildLock(
  lockPath: string,
  options: AcquireBuildLockOptions = {},
): Promise<AcquireBuildLockResult> {
  const pid = options.pid ?? process.pid
  const now = options.now ?? Date.now()
  const staleMs = options.staleMs ?? DEFAULT_BUILD_LOCK_STALE_MS
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS))

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let handle: fs.FileHandle
    try {
      handle = await fs.open(lockPath, 'wx')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'EEXIST') {
        return { acquired: false, reason: 'error' }
      }
      // 已存在：读取并判断持有者是否仍然有效
      let raw: string
      try {
        raw = await fs.readFile(lockPath, 'utf8')
      } catch (readError) {
        if ((readError as NodeJS.ErrnoException)?.code === 'ENOENT') {
          continue
        }
        return { acquired: false, reason: 'error' }
      }
      const holder = parseLockInfo(raw)
      if (!holder) {
        // 损坏/半写入的锁文件：删除后重试
        await unlinkIfPresent(lockPath)
        continue
      }
      const stale = now - holder.heartbeatAt > staleMs
      const ownerDead = !isPidAlive(holder.pid)
      if (!stale && !ownerDead) {
        return { acquired: false, holder, reason: 'held' }
      }
      // 陈旧锁 / 持有者已退出：删除后重试
      try {
        await fs.unlink(lockPath)
      } catch (unlinkError) {
        if ((unlinkError as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          return { acquired: false, reason: 'error' }
        }
      }
      continue
    }

    try {
      await handle.writeFile(
        JSON.stringify({ pid, startedAt: now, heartbeatAt: now }),
        'utf8',
      )
      return { acquired: true }
    } catch {
      // 写入失败：清理刚创建的空/半文件，避免留下损坏锁
      await handle.close().catch(() => undefined)
      await unlinkIfPresent(lockPath)
      return { acquired: false, reason: 'error' }
    } finally {
      await handle.close().catch(() => undefined)
    }
  }

  // 重试耗尽：尽量报告最后一次读到的持有者，否则按错误处理
  try {
    const raw = await fs.readFile(lockPath, 'utf8')
    const holder = parseLockInfo(raw)
    if (holder) {
      return { acquired: false, holder, reason: 'held' }
    }
  } catch {
    // ignore
  }
  return { acquired: false, reason: 'error' }
}

/**
 * 续期：只有锁仍属于本进程时才把 heartbeatAt 更新为 now。
 * 只写回 heartbeatAt（保留原 startedAt/pid）；任何失败都静默忽略。
 */
export async function heartbeatBuildLock(
  lockPath: string,
  options: { readonly pid?: number; readonly now?: number } = {},
): Promise<void> {
  const pid = options.pid ?? process.pid
  const now = options.now ?? Date.now()
  try {
    const raw = await fs.readFile(lockPath, 'utf8')
    const info = parseLockInfo(raw)
    if (!info || info.pid !== pid) return
    await fs.writeFile(
      lockPath,
      JSON.stringify({ pid: info.pid, startedAt: info.startedAt, heartbeatAt: now }),
      'utf8',
    )
  } catch {
    // best-effort
  }
}

/** 释放：只有锁文件里的 pid 与当前进程一致才删除；失败静默忽略。 */
export async function releaseBuildLock(
  lockPath: string,
  options: { readonly pid?: number } = {},
): Promise<void> {
  const pid = options.pid ?? process.pid
  try {
    const raw = await fs.readFile(lockPath, 'utf8')
    const info = parseLockInfo(raw)
    if (!info || info.pid !== pid) return
    await fs.unlink(lockPath)
  } catch {
    // best-effort
  }
}
