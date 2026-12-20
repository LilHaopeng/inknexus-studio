import React, { useState } from 'react'
import { toast } from 'sonner'
import { useStudioStore } from '../../store/useStudioStore'

export function SessionTargetPicker({ sessionId, disabled }: { sessionId: string; disabled?: boolean }) {
  const session = useStudioStore((s) => s.agentSessions.find((item) => item.id === sessionId))
  const [saving, setSaving] = useState(false)
  if (!session || session.projectRoots.length < 2) return null
  const run = session.productionRun
  const active = run && !['completed', 'cancelled'].includes(run.status)
  const choose = async (root: string) => {
    if (!root || saving) return
    setSaving(true)
    try {
      const updated = await window.inknexus.agentSessions.selectProject(sessionId, root)
      const state = useStudioStore.getState()
      const current = state.agentSessions.find((s) => s.id === sessionId)
      if (current && current.updatedAt <= updated.updatedAt) state.upsertAgentSession(updated)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }
  return (
    <label className="flex min-w-0 max-w-full items-center gap-2 text-xs text-text-secondary">
      <span className="shrink-0">写入作品</span>
      <select data-testid="session-target-picker" className="min-w-0 flex-1 truncate rounded-lg border border-border bg-surface-raised px-2 py-1.5 text-text-primary"
        value={session.activeProjectRoot ?? ''}
        disabled={disabled || saving || active || session.members.some((m) => m.state === 'working')}
        onChange={(event) => void choose(event.target.value)}>
        <option value="" disabled>只读讨论，请选择目标</option>
        {session.projectRoots.map((root) => <option key={root} value={root}>{root}</option>)}
      </select>
    </label>
  )
}
