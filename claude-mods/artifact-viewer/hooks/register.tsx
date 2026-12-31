import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Artifact, ArtifactKind, Snapshot } from '../types'

const PANE = 'artifacts'
const PANE_TITLE = 'Artifacts'
const SHOW_TOOL = 'show_artifact'
const SHOW_TOOL_FULL = 'mcp__artifact-viewer__show_artifact'

const MAX_ARTIFACTS = 40
const SNAPSHOT_WIDTH = 1280
const SNAPSHOT_HEIGHT = 1600
const SNAPSHOT_MAX_BYTES = 1_800_000
const SNAPSHOT_TIMEOUT_MS = 30_000
const CARD_IMAGE_ROWS = 14
const CARD_MARKDOWN_CHARS = 1_200
const TITLE_SCAN_BYTES = 65_536

const artifacts = atom({ plugin: 'artifact-viewer', key: 'artifacts' } as const, [], {
  shape: 'artifacts-1',
})
const selected = atom({ plugin: 'artifact-viewer', key: 'selected' } as const, null, {
  shape: 'selected-1',
})
const snapshots = atom({ plugin: 'artifact-viewer', key: 'snapshots' } as const, {}, {
  shape: 'snapshots-1',
})

type $ = EngineInterface

const KIND_BY_EXTENSION: Record<string, ArtifactKind> = {
  html: 'html',
  htm: 'html',
  svg: 'svg',
  md: 'md',
  markdown: 'md',
}

const kindOf = (path: string): ArtifactKind | undefined =>
  KIND_BY_EXTENSION[path.split('.').pop()?.toLowerCase() ?? '']

const isAutoArtifactPath = (path: string): boolean => {
  const kind = kindOf(path)
  return kind === 'html' || kind === 'svg'
}

const basename = (path: string): string => path.split('/').pop() ?? path

const parentsOf = (path: string): string[] =>
  path.split('/').slice(1, -1).map((_, index, parts) => '/' + parts.slice(0, index + 1).join('/')).reverse()

// A file inside a git repository is source (an icon, an app page), not a hand-over; `open` and show_artifact still count.
const isInRepo = async ($: $, path: string): Promise<boolean> => {
  for (const dir of parentsOf(path)) {
    if (await $.fs.exists(`${dir}/.git`)) return true
  }
  return false
}

const fileUrl = (path: string): string => 'file://' + encodeURI(path)

const newId = (): string =>
  'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

const homeOf = async ($: $): Promise<string> => (await $.env.get('HOME')) ?? ''

const titleFromText = (kind: ArtifactKind, text: string): string | undefined => {
  if (kind === 'html') return /<title[^>]*>([^<]+)<\/title>/i.exec(text)?.[1]?.trim()
  if (kind === 'md') return /^#\s+(.+)$/m.exec(text)?.[1]?.trim()
  return /<title[^>]*>([^<]+)<\/title>/i.exec(text)?.[1]?.trim()
}

const readTitle = async ($: $, path: string, kind: ArtifactKind): Promise<string> => {
  const head = await $.fs.read(path, { length: TITLE_SCAN_BYTES }).catch(() => '')
  return titleFromText(kind, head) || basename(path)
}

const resolvePath = async ($: $, path: string): Promise<string | undefined> => {
  const expanded = path.startsWith('~/') ? (await homeOf($)) + path.slice(1) : path
  const stat = await $.fs.stat(expanded, { resolve: true }).catch(() => undefined)
  return stat?.kind === 'file' ? (stat.realPath ?? expanded) : undefined
}

const findHeadlessBrowser = async ($: $): Promise<string | undefined> => {
  const configured = await $.env.get('ARTIFACT_VIEWER_BROWSER')
  if (configured) return configured

  const cache = (await homeOf($)) + '/Library/Caches/ms-playwright'
  const entries = await $.fs.list(cache).catch(() => [])
  const builds = entries
    .map(entry => ({ name: entry.name, build: /^chromium_headless_shell-(\d+)$/.exec(entry.name)?.[1] }))
    .filter((entry): entry is { name: string; build: string } => entry.build !== undefined)
    .sort((a, b) => Number(b.build) - Number(a.build))

  for (const { name } of builds) {
    const inner = await $.fs.list(`${cache}/${name}`).catch(() => [])
    const platform = inner.find(entry => entry.name.startsWith('chrome-headless-shell-'))
    if (platform) return `${cache}/${name}/${platform.name}/chrome-headless-shell`
  }

  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  return (await $.fs.exists(chrome)) ? chrome : undefined
}

const artifactsHome = async ($: $): Promise<string> => (await homeOf($)) + '/.claude/artifacts'

const ensureSnapDir = async ($: $): Promise<string> => {
  const dir = (await artifactsHome($)) + '/.snapshots'
  await $.process.run(['mkdir', '-p', dir])
  return dir
}

// The Herdr chat reads this file to draw its Artifacts window and inline cards; keyed by the transcript's session id.
const manifestPath = async ($: $): Promise<string> => {
  const { transcriptPath } = await $.session.info()
  const sessionId = basename(transcriptPath).replace(/\.jsonl$/, '')
  return `${await artifactsHome($)}/.sessions/${sessionId}.json`
}

const writeManifest = async ($: $): Promise<void> => {
  const list = await read($, artifacts)
  const all = await read($, snapshots)
  const entries = list.map(artifact => {
    const snapshot = all[artifact.id]
    return { ...artifact, snapshot: snapshot?.version === artifact.version ? snapshot : null }
  })
  await $.fs.write(await manifestPath($), JSON.stringify({ updatedAt: Date.now(), artifacts: entries }, null, 2))
}

const setSnapshot = async ($: $, id: string, snapshot: Snapshot): Promise<void> => {
  await update($, snapshots, all => ({ ...all, [id]: snapshot }))
  await writeManifest($)
}

const shrinkIfLarge = async ($: $, file: string): Promise<void> => {
  const { size } = await $.fs.stat(file)
  if (size > SNAPSHOT_MAX_BYTES) await $.process.run(['sips', '-Z', '900', file])
}

const takeSnapshot = async ($: $, artifact: Artifact): Promise<void> => {
  if (artifact.kind === 'md') return
  await setSnapshot($, artifact.id, { status: 'pending', version: artifact.version })

  const browser = await findHeadlessBrowser($)
  if (!browser) {
    await setSnapshot($, artifact.id, {
      status: 'failed',
      version: artifact.version,
      error: 'No headless Chromium found (set ARTIFACT_VIEWER_BROWSER).',
    })
    return
  }

  const file = `${await ensureSnapDir($)}/${artifact.id}-${artifact.version}.png`
  // Full Chrome needs telling to stay headless, and refuses to share a profile with the Chrome that's already open.
  const profile = `${file}.profile`
  const ran = await $.process.run(
    [
      browser,
      '--headless',
      '--no-first-run',
      `--user-data-dir=${profile}`,
      '--disable-gpu',
      '--hide-scrollbars',
      '--virtual-time-budget=2000',
      `--window-size=${SNAPSHOT_WIDTH},${SNAPSHOT_HEIGHT}`,
      `--screenshot=${file}`,
      fileUrl(artifact.path),
    ],
    { timeoutMs: SNAPSHOT_TIMEOUT_MS },
  )
  await $.process.run(['rm', '-rf', profile])

  if (!(await $.fs.exists(file))) {
    await setSnapshot($, artifact.id, {
      status: 'failed',
      version: artifact.version,
      error: `Snapshot failed (exit ${ran.exitCode}).`,
    })
    return
  }

  await shrinkIfLarge($, file)
  await setSnapshot($, artifact.id, { status: 'ready', version: artifact.version, file })
}

const ensureSnapshot = async ($: $, artifact: Artifact): Promise<void> => {
  const current = (await read($, snapshots))[artifact.id]
  const isFresh = current !== undefined && current.version === artifact.version
  if (!isFresh) await takeSnapshot($, artifact)
}

type AddOptions = { title?: string; isExplicit?: boolean; url?: string }

const addArtifact = async ($: $, path: string, options: AddOptions = {}): Promise<Artifact | undefined> => {
  const kind = kindOf(path)
  if (!kind) return undefined

  const title = options.title ?? (await readTitle($, path, kind))
  const existing = (await read($, artifacts)).find(one => one.path === path)
  const artifact: Artifact = existing
    ? {
        ...existing,
        title,
        version: existing.version + 1,
        addedAt: Date.now(),
        isExplicit: existing.isExplicit || options.isExplicit,
        url: options.url ?? existing.url,
      }
    : { id: newId(), path, title, kind, addedAt: Date.now(), version: 1, isExplicit: options.isExplicit, url: options.url }

  await update($, artifacts, list =>
    [artifact, ...list.filter(one => one.path !== path)].slice(0, MAX_ARTIFACTS),
  )
  await writeManifest($)

  await update($, selected, () => artifact.id)
  await takeSnapshot($, artifact)
  await $.ui.open({ id: PANE, title: PANE_TITLE })
  return artifact
}

const removeArtifact = async ($: $, id: string): Promise<void> => {
  await update($, artifacts, list => list.filter(one => one.id !== id))
  await update($, selected, current => (current === id ? null : current))
  await writeManifest($)
}

const pruneRepoFiles = async ($: $): Promise<void> => {
  const list = await read($, artifacts)
  const inRepo = await Promise.all(list.map(one => (one.isExplicit ? false : isInRepo($, one.path))))
  if (!inRepo.some(Boolean)) return
  await update($, artifacts, current => current.filter(one => !inRepo[list.findIndex(o => o.id === one.id)]))
  await writeManifest($)
}

const openExternally = async ($: $, path: string): Promise<void> => {
  const ran = await $.process.run(['open', path])
  if (ran.exitCode !== 0) $.ui.toast(`Couldn't open ${basename(path)}: ${ran.stderr.trim()}`)
}

const CLAUDE_ARTIFACT_URL = /(?:https:\/\/)?claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9-]+/

const claudeArtifactUrl = (text: string): string | undefined => {
  const found = CLAUDE_ARTIFACT_URL.exec(text)?.[0]
  if (!found) return undefined
  return found.startsWith('https://') ? found : 'https://' + found
}

const OPEN_COMMAND = /^\s*open\s+(.+?)\s*$/
const OPEN_ARGUMENT = /"([^"]+)"|'([^']+)'|(\S+)/g

const parseOpenTargets = (command: string): string[] | undefined => {
  const args = OPEN_COMMAND.exec(command)?.[1]
  if (!args || /[;&|`$<>]/.test(args)) return undefined
  const targets = [...args.matchAll(OPEN_ARGUMENT)].map(m => m[1] ?? m[2] ?? m[3] ?? '')
  const isAllLocalArtifacts = targets.every(
    target => !target.startsWith('-') && !/^[a-z]+:\/\//i.test(target) && kindOf(target) !== undefined,
  )
  return targets.length > 0 && isAllLocalArtifacts ? targets : undefined
}

const paneRowsFor = (columns: number): { columns: number; rows: number } => {
  const width = Math.max(20, Math.min(columns, 160))
  const rows = Math.min(255, Math.round((width * SNAPSHOT_HEIGHT) / SNAPSHOT_WIDTH / 2))
  return { columns: width, rows }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'artifact-pane',
      description: 'Open the Artifacts pane',
    })
    await $.tool.register({
      name: SHOW_TOOL,
      description:
        'Show a local HTML, SVG or Markdown file in the Artifacts pane beside the chat, where the user can view it ' +
        'and open it in their browser with one click. Use this (or a plain `open <file>`) to hand over any artifact ' +
        'you generate. HTML and SVG files you Write are added automatically; Markdown needs this tool.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path of the .html, .svg or .md file' },
          title: { type: 'string', description: 'Optional title; defaults to the document title' },
        },
        required: ['path'],
      },
      isDeferred: false,
      title: 'Show artifact',
    })
    await pruneRepoFiles($)
    return next(e)
  })

  on('command.run', { command: 'artifact-pane' }, async $ => {
    await $.ui.open({ id: PANE, title: PANE_TITLE })
    return { text: 'Artifacts pane opened.' }
  })

  on('tool.run', { tool: SHOW_TOOL_FULL }, async ($, e) => {
    const input = e as unknown as { path?: unknown; title?: unknown }
    const path = typeof input.path === 'string' ? await resolvePath($, input.path) : undefined
    if (!path || !kindOf(path)) return { deny: 'Give the absolute path of an existing .html, .svg or .md file.' }
    const title = typeof input.title === 'string' && input.title.trim() !== '' ? input.title.trim() : undefined
    const artifact = await addArtifact($, path, { title, isExplicit: true })
    return { result: `Shown in the Artifacts pane: ${artifact?.title ?? basename(path)}` }
  })

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && ran.isError !== true && isAutoArtifactPath(e.file_path) && !(await isInRepo($, e.file_path))) {
      await addArtifact($, e.file_path)
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)
    const isKnown = (await read($, artifacts)).some(one => one.path === e.file_path)
    if (ran.deny === undefined && ran.isError !== true && isKnown) await addArtifact($, e.file_path)
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Artifact' }, async ($, e, next) => {
    const ran = await next(e)
    const isPublish = (e.action ?? 'publish') === 'publish'
    if (!isPublish || ran.deny !== undefined || ran.isError === true || !e.file_path) return ran
    const url = claudeArtifactUrl(JSON.stringify(ran)) ?? (e.url ? claudeArtifactUrl(e.url) : undefined)
    const path = await resolvePath($, e.file_path)
    if (path && url) await addArtifact($, path, { isExplicit: true, url })
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const targets = parseOpenTargets(e.command)
    if (!targets) return next(e)

    const resolved = await Promise.all(targets.map(target => resolvePath($, target)))
    const paths = resolved.filter((path): path is string => path !== undefined)
    if (paths.length !== targets.length) return next(e)

    for (const path of paths) await addArtifact($, path, { isExplicit: true })
    const names = paths.map(basename).join(', ')
    return {
      result: {
        stdout:
          `Shown in the Artifacts pane instead of the browser: ${names}. ` +
          'The user can open it in their browser from the pane. To force the browser, use `open -a <Browser> <file>`.',
        stderr: '',
        interrupted: false,
      },
    }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const row = await next(e)
    const props = e.props
    if (props.isRunning || props.isErrored || props.isInterrupted) return row

    const path = artifactPathOfCall(props.tool, props.input)
    if (!path) return row
    const artifact = (await read($, artifacts)).find(one => one.path === path)
    if (!artifact) return row

    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const preview = await renderPreview($, e, artifact, { isCompact: true, columns: 80 })

    return (
      <Box flexDirection="column">
        {row}
        <Box flexDirection="column" borderStyle="round" paddingX={1} gap={1}>
          <Box flexDirection="row" gap={1} justifyContent="space-between">
            <Text bold>{artifact.title}</Text>
            <Box flexDirection="row" gap={1}>
              <Button
                key={`card-pane-${artifact.id}`}
                onPress={async () => {
                  await update($, selected, () => artifact.id)
                  await $.ui.open({ id: PANE, title: PANE_TITLE })
                }}
              >
                Show in pane
              </Button>
              <Button key={`card-open-${artifact.id}`} variant="primary" onPress={() => openExternally($, artifact.path)}>
                Open in browser
              </Button>
            </Box>
          </Box>
          {preview}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, artifacts)
    const selectedId = await read($, selected)
    const current = list.find(one => one.id === selectedId) ?? list[0]
    const columns = Math.max(20, e.props.bodyColumns - 2)

    if (!current) {
      return (
        <Box flexDirection="column" padding={1}>
          <Text dimColor>No artifacts yet. HTML and SVG files Claude writes show up here.</Text>
        </Box>
      )
    }

    const preview = await renderPreview($, e, current, { isCompact: false, columns })

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          {list.slice(0, 12).map(one => (
            <Button
              key={`pick-${one.id}`}
              plain
              onPress={async () => {
                await update($, selected, () => one.id)
                await ensureSnapshot($, one)
              }}
            >
              {one.id === current.id ? '▸ ' : '  '}
              {one.title} <Text dimColor>{one.kind}</Text>
            </Button>
          ))}
          {list.length > 12 && <Text dimColor>{list.length - 12} older not shown</Text>}
        </Box>
        <Box flexDirection="row" gap={1} justifyContent="space-between">
          <Text bold>{current.title}</Text>
          <Box flexDirection="row" gap={1}>
            {current.kind !== 'md' && (
              <Button key="refresh" onPress={() => takeSnapshot($, current)}>
                Refresh
              </Button>
            )}
            <Button key="remove" onPress={() => removeArtifact($, current.id)}>
              Remove
            </Button>
            <Button key="open" variant="primary" onPress={() => openExternally($, current.path)}>
              Open in browser
            </Button>
          </Box>
        </Box>
        <Text dimColor>{current.path}</Text>
        <Box flexDirection="column" overflowY="scroll">
          {preview}
        </Box>
      </Box>
    )
  })
}

const artifactPathOfCall = (tool: string, input: unknown): string | undefined => {
  const fields = (input ?? {}) as { file_path?: unknown; path?: unknown; command?: unknown }
  if ((tool === 'Write' || tool === 'Edit') && typeof fields.file_path === 'string') return fields.file_path
  if (tool === SHOW_TOOL_FULL && typeof fields.path === 'string') return fields.path
  if (tool === 'Bash' && typeof fields.command === 'string') return parseOpenTargets(fields.command)?.[0]
  return undefined
}

type PreviewOptions = { isCompact: boolean; columns: number }
type RenderEvent = Parameters<$['ui']['resolve']>[0]

const renderPreview = async ($: $, e: RenderEvent, artifact: Artifact, options: PreviewOptions) => {
  const ui = $.ui.resolve(e)
  const { Text, Markdown, Image } = ui

  if (artifact.kind === 'md') {
    const text = await $.fs.read(artifact.path).catch(() => undefined)
    if (text === undefined) return <Text dimColor>File is gone.</Text>
    const shown = options.isCompact && text.length > CARD_MARKDOWN_CHARS ? text.slice(0, CARD_MARKDOWN_CHARS) + '\n\n…' : text
    return <Markdown text={shown} />
  }

  if (artifact.kind === 'svg' && 'Svg' in ui) {
    const source = await $.fs.read(artifact.path).catch(() => undefined)
    if (source === undefined) return <Text dimColor>File is gone.</Text>
    const Svg = ui.Svg
    return <Svg source={source} alt={artifact.title} isInteractive height={options.isCompact ? 240 : undefined} />
  }

  const snapshot = (await read($, snapshots))[artifact.id]
  if (!snapshot || snapshot.version !== artifact.version) {
    const { Button } = ui
    return (
      <Button key={`render-${artifact.id}`} onPress={() => takeSnapshot($, artifact)}>
        Render snapshot
      </Button>
    )
  }
  if (snapshot.status === 'pending') return <Text dimColor>Rendering snapshot…</Text>
  if (snapshot.status === 'failed' || !snapshot.file) {
    return <Text dimColor>{snapshot.error ?? 'No snapshot.'} Open it in the browser instead.</Text>
  }

  const size = paneRowsFor(options.columns)
  const rows = options.isCompact ? CARD_IMAGE_ROWS : size.rows
  const columns = options.isCompact ? Math.round((rows * 2 * SNAPSHOT_WIDTH) / SNAPSHOT_HEIGHT) : size.columns
  const alt = `Snapshot of ${artifact.title}`

  if (e.surface === 'terminal') {
    return <Image source={{ file: snapshot.file, format: 'png' }} columns={columns} rows={rows} alt={alt} />
  }
  const bytes = await $.fs.read(snapshot.file, { as: 'bytes' }).catch(() => undefined)
  if (!bytes) return <Text dimColor>Snapshot is gone. Press Refresh.</Text>
  return <Image source={{ png: bytes.base64 }} columns={columns} rows={rows} alt={alt} />
}
