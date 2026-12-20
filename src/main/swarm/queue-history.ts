import type { SwarmJob } from '@shared/types'

export function isFinished(job: SwarmJob): boolean {
  return ['applied', 'rejected', 'cancelled'].includes(job.stage)
}

// Keep both groups in the original atomic JSON document. A crash can never
// move an item to history without at the same time removing it from pending.
export function retainedJobs(jobs: SwarmJob[], limit = 200): SwarmJob[] {
  const finished = jobs.filter(isFinished)
  if (finished.length <= limit) return jobs
  const keep = new Set(finished.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit))
  return jobs.filter((job) => !isFinished(job) || keep.has(job))
}
