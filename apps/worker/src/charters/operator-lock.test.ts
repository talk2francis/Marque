import { describe, expect, it, vi } from 'vitest'
import { stopOnSignals, type OperatorLock } from './operator-lock'

const term = () => (process.emit as (e: string, s: string) => boolean)('SIGTERM', 'SIGTERM')

// Offline: only the signal handling. The lock itself is tested in PostgreSQL (operator-lock.integration.test.ts).
describe('stop signals', () => {
  it('the first SIGTERM asks the holder to stop after its current step; a second one exits at once', () => {
    let stopping = false
    const lock = { stopping: () => stopping, requestStop: vi.fn(() => { stopping = true }) } as unknown as OperatorLock
    const exitNow = vi.fn()
    const before = process.listenerCount('SIGTERM')
    const unhook = stopOnSignals(lock, exitNow)
    term()
    expect(lock.requestStop).toHaveBeenCalledWith('SIGTERM')
    expect(exitNow).not.toHaveBeenCalled()
    term()
    expect(exitNow).toHaveBeenCalledWith(143)
    unhook()
    expect(process.listenerCount('SIGTERM')).toBe(before)
  })
})
