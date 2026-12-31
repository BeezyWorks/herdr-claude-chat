export type ArtifactKind = 'html' | 'svg' | 'md'

export type Artifact = {
  id: string
  path: string
  title: string
  kind: ArtifactKind
  addedAt: number
  version: number
  isExplicit?: boolean
  url?: string
}

export type SnapshotStatus = 'pending' | 'ready' | 'failed'

export type Snapshot = {
  status: SnapshotStatus
  version: number
  file?: string
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    'artifact-viewer': {
      artifacts: Shaped<Artifact[]>
      selected: Shaped<string | null>
      snapshots: Shaped<Record<string, Snapshot>>
    }
  }
}
