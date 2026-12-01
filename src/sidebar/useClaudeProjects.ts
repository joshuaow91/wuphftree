import { useEffect, useState } from 'react'
import type { ClaudeProject } from '@shared/types'

interface State {
  projects: ClaudeProject[]
  loading: boolean
}

// Loads every provider's project/session tree and keeps it live: the main
// process pushes a fresh snapshot over IPC whenever the agent's data changes.
export function useClaudeProjects(): State {
  const [projects, setProjects] = useState<ClaudeProject[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    let signature = ''
    setLoading(true)

    window.api.claude
      .getProjects()
      .then((p) => {
        if (active) {
          signature = JSON.stringify(p)
          setProjects(p)
          setLoading(false)
        }
      })
      .catch(() => active && setLoading(false))

    const unsubscribe = window.api.claude.onSidebarUpdate((p) => {
      if (!active) return
      const nextSignature = JSON.stringify(p)
      if (nextSignature === signature) return
      signature = nextSignature
      setProjects(p)
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  return { projects, loading }
}
