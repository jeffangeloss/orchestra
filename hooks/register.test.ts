import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  component: 'Pane',
  requestId: 'orchestra',
  props: { title: 'Orchestra', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 } },
} as const

const FOLDS: Record<string, string> = { claude: 'Claude', pro: 'Claude Pro', api: 'Claude API', codex: 'Codex', agy: 'Gemini (AGY)', agy2: 'Gemini (AGY 2)', opencode: 'OpenCode', copilot: 'Copilot', kimi: 'Kimi', activity: 'Activity' }
const esc = (text: string) => text.replace(/[()]/g, '\\$&')

/** Opens every folded provider (and Activity) the pane shows; an open one stays open. */
const expandAll = async (ui: any) => {
  for (const [key, title] of Object.entries(FOLDS)) {
    if (await ui.find({ type: 'Text', text: new RegExp(`^▸ ${esc(title)}(?: ·|$)`) })) await ui.press({ key: `fold-${key}` })
  }
}

test('a spawned agent and a board note show in the pane on every surface', async ($, on) => {
  mock.clock(on, { now: Date.parse('2099-01-01T08:00:00Z') })
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'a1' }))
  await $.agent.spawn({ prompt: 'Make the buttons', description: 'buttons', subagentType: 'orchestra:builder' })

  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', text: 'nav.html is mine' })
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('nav.html is mine')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE })
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /buttons/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /effort medium/ })).toBeDefined()
    await ui.unmount()
  }
})

test('the pane shows what is left of the 5-hour and weekly limits and when they reset', async ($, on) => {
  mock.clock(on, { now: Date.parse('2099-01-01T08:00:00Z') })
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  await $.session.measure({
    context: { window: 200_000 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2099-01-01T12:00:00Z' },
      { kind: 'seven_day', percentUsed: 92, resetsAt: '2099-01-05T12:00:00Z' },
    ],
    changed: ['rateLimits'],
  })
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE })
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /5h .*77% left/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Week .*8% left/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /resets .*\(in \d+d/ })).toBeDefined()
  await ui.unmount()
})

test('the pane shows the hand-offs, the file each agent edits and who waits on whom', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `a${++n}` }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.agent.spawn({ prompt: 'nav', description: 'nav', subagentType: 'orchestra:builder' })
  await $.agent.spawn({ prompt: 'footer', description: 'footer', subagentType: 'orchestra:builder' })

  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 'a1' })
  const refused = await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 'a2' })
  expect(String(refused.text ?? refused.deny ?? '')).toContain('nav')
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'nav', text: 'add the footer link', agentId: 'a2' })
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read', agentId: 'a1' })
  expect(String(board.result)).toContain('For you:\nfooter → nav: add the footer link')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE })
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /✎ edits src\/nav\.tsx/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /footer → nav: wants src\/nav\.tsx/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /footer → nav: add the footer link/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /orchestrator → nav/ })).toBeDefined()
    await ui.unmount()
  }
})

const CODEX_CACHE = JSON.stringify({
  models: [
    { slug: 'gpt-6.1-sol', description: 'Workhorse', context_window: 500000, visibility: 'list', supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }] },
    { slug: 'hidden', visibility: 'hide' },
  ],
})

const CODEX_STREAM = [
  { type: 'turn.started' },
  { type: 'item.started', item: { type: 'command_execution', command: "/bin/zsh -lc 'npm test'" } },
  { type: 'item.completed', item: { type: 'file_change', changes: [{ path: '/p/src/api.ts', kind: 'update' }] } },
  { type: 'item.completed', item: { type: 'agent_message', text: 'Changed src/api.ts.\nTO nav: api.ts now exports fetchMenu' } },
  { type: 'turn.completed', usage: { input_tokens: 42000 } },
]
  .map(l => JSON.stringify(l))
  .join('\n')

test('an external Codex agent runs in the background, shows in the pane, claims what it edits and reports on the board', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: 0 })
  mock.store(on)
  on('process.run', (_$, e) => ({ value: {
    exitCode: e.argv.join(' ').includes('codex') ? 0 : 1,
    stdout: e.argv.join(' ').includes('codex') ? CODEX_CACHE : '',
    stderr: '',
    isStdoutTruncated: false,
    isStderrTruncated: false,
  } }) as never)
  let argv: readonly string[] = []
  let release = () => {}
  const gate = new Promise<void>(resolve => (release = resolve))
  on('process.spawn', async function* (_$, e) {
    argv = e.argv
    yield { stream: 'stdout' as const, text: CODEX_STREAM.slice(0, 150) }
    await gate
    yield { stream: 'stdout' as const, text: `${CODEX_STREAM.slice(150)}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  const submitted: string[] = []
  on('prompt.submit', (_$, e) => {
    submitted.push(e.text)
    return { text: e.text } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  const unknown = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', task: 'x', label: 'g' })
  expect(String(unknown.result)).toContain('not installed')

  const started = await $.tool.call({
    tool: 'mcp__orchestra__delegate',
    provider: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    fast: true,
    label: 'codex-api',
    task: 'Add fetchMenu to src/api.ts',
    files: ['/p/src/api.ts'],
  })
  expect(String(started.result)).toContain('Started Codex agent "codex-api"')
  await settle(20)
  expect(argv.join(' ')).toContain('model_reasoning_effort="high"')
  expect(argv.join(' ')).toContain('service_tier="priority"')

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE })

  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /1 running · Codex 1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /● codex-api/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /gpt-6\.1-sol · effort high · fast/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /task from orchestrator: Add fetchMenu/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✎ edits src\/api\.ts/ })).toBeDefined()
  await ui.unmount()

  const refused = await $.tool.call({ tool: 'Edit', file_path: '/p/src/api.ts', agentId: 'claude-1' })
  expect(String(refused.deny ?? '')).toContain('codex-api')

  release()
  await new Promise(resolve => setTimeout(resolve, 50))
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('codex-api → nav: api.ts now exports fetchMenu')
  expect(String(board.result)).toMatch(/codex-api → orchestrator: Report: \.orchestra\/reports\/[\d-]+-codex-1\.md\. Changed src\/api\.ts\./)
  expect(argv.join(' ')).toMatch(/-o \.orchestra\/reports\/[\d-]+-codex-1\.md/)
  expect(submitted.join('\n')).toContain('external agent "codex-api"')
  const after = await $.ui.mount({ plugin: 'orchestra', surface: 'terminal', ...PANE })
  await expandAll(after)
  expect(await after.find({ type: 'Text', text: /↔ orchestrator, nav/ })).toBeDefined()
  await after.unmount()
})

test('an Antigravity (Gemini) agent streams its tool steps into the pane and its answer onto the board', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: 0 })
  mock.store(on, {
    catalog: [{ provider: 'agy', id: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (High)', window: 1_000_000, efforts: [] }],
  })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  let argv: readonly string[] = []
  let release = () => {}
  const gate = new Promise<void>(resolve => (release = resolve))
  on('process.spawn', async function* (_$, e) {
    argv = e.argv
    const step = { conversation_id: 'c', step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { parameters: { TargetFile: '/p/docs/survey.md' } } }
    yield { stream: 'stdout' as const, text: `${JSON.stringify({ event: 'init', init: { model: 'gemini-3.8-flash-high' } })}\n${JSON.stringify({ event: 'step_update', step_update: step })}\n` }
    await gate
    yield { stream: 'stdout' as const, text: `${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Wrote docs/survey.md' } })}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  const started = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'gemini-3.8-flash-high', label: 'gemini-survey', task: 'Survey the repo into docs/survey.md' })
  expect(String(started.result)).toContain('effort high')
  await settle(20)
  expect(argv.join(' ')).toContain('--model gemini-3.8-flash-high')
  expect(argv.join(' ')).not.toContain('--effort')
  expect(argv.join(' ')).toContain('--sandbox --dangerously-skip-permissions')

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE })

  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /Gemini \(AGY\) 1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /● gemini-survey/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /write_to_file docs\/survey\.md/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1000k/ })).toBeDefined()
  await ui.unmount()

  release()
  await new Promise(resolve => setTimeout(resolve, 50))
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('gemini-survey → orchestrator: Report: .orchestra/reports/')
  expect(String(board.result)).toContain('Wrote docs/survey.md')
})

test('agents sit in groups with their goal, split by Claude, Codex and Gemini, on the terminal and the desktop', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: 0 })
  mock.store(on, {
    catalog: [{ provider: 'codex', id: 'gpt-6-luna', name: 'Fast', window: 272_000, efforts: ['medium'] }],
  })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('process.spawn', async function* () {
    await new Promise(() => {})
    return { value: { code: 0, signal: null } } as never
  })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `a${++n}` }))
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'group', group: 'UI', text: 'Builds the nav bar and footer' })
  await $.agent.spawn({ prompt: 'nav', description: 'UI: nav bar', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'check', description: 'QA: review', subagentType: 'orchestra:reviewer' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', label: 'footer', task: 'Build the footer', group: 'UI' })

  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'UI', text: 'use the new tokens', agentId: 'a2' } as never)
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read', agentId: 'a1' } as never)
  expect(String(board.result)).toContain('review → UI: use the new tokens')
  expect(String(board.result)).toContain('UI: Builds the nav bar and footer')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE } as never)
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /▣ UI/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /▣ UI · 2\/2 running/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Builds the nav bar and footer/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /▣ QA/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ · 2 running · 0 done · nav bar, review$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ · 1 running · 0 done · footer$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /running · Claude 2 · Codex 1/ })).toBeDefined()
    await ui.unmount()
  }
})

test('agents nobody grouped get a group and a goal by themselves', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: `b${++n}` }))
  await $.agent.spawn({ prompt: 'Fix the typos in README', description: 'typos', subagentType: 'orchestra:polisher' } as never)
  await $.agent.spawn({ prompt: 'Build the checkout form', description: 'Shop: checkout', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Wire the form to the API', description: 'api wiring', subagentType: 'general-purpose', parentAgentId: 'b2' } as never)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE } as never)
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /▣ Polish/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Fixes wording, typos and formatting/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /▣ Shop · \d\/2 running/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Working on: Build the checkout form/ })).toBeDefined()
    await ui.unmount()
  }
})

const memoryFs = (on: Parameters<Parameters<typeof test>[1]>[1]) => {
  const files = new Map<string, string>()
  // The engine hands hooks absolute paths under the session's folder; keys stay project-relative.
  const key = (path: string) => path.replace(/^.*?(?=\.orchestra\/)/, '')
  on('fs.exists', (_$, e) => ({ value: files.has(key(e.path)) }) as never)
  on('fs.read', (_$, e) => (files.has(key(e.path)) ? { value: files.get(key(e.path)) } : { deny: 'missing' }) as never)
  on('fs.write', (_$, e) => {
    files.set(key(e.path), e.text)
    return { value: undefined } as never
  })
  return files
}

const bootWith = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], catalog: unknown[]) => {
  mock.clock(on, { now: Date.parse('2099-03-04T05:06:00Z') })
  mock.store(on, { catalog })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
}

test('an external agent leaves a Markdown report for its reader, the board file stays current, and another model reviews it', async ($, on) => {
  const files = memoryFs(on)
  await bootWith($, on, [{ provider: 'codex', id: 'gpt-6.1-sol', name: 'Workhorse', window: 500_000, efforts: ['high'] }])
  let reportAtSpawn: string | undefined
  const reviews: string[] = []
  on('agent.spawn', (_$, e) => {
    const raw = e as never as Record<string, unknown>
    reviews.push(`${String(raw.subagentType ?? raw.subagent_type)} | ${e.description} | ${e.prompt}`)
    return { model: 'claude-sonnet-5-5', agentId: `r${reviews.length}` }
  })
  const submitted: string[] = []
  on('prompt.submit', (_$, e) => {
    submitted.push(e.text)
    return { text: e.text } as never
  })
  on('process.spawn', async function* (_$, e) {
    const out = e.argv[e.argv.indexOf('-o') + 1] ?? ''
    reportAtSpawn = files.get(out)
    files.set(out, '## Summary\nAdded fetchMenu.\n## Messages\nTO UI: menu API ready')
    yield { stream: 'stdout' as const, text: `${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'short' } })}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', label: 'api', task: 'Add fetchMenu', group: 'API', reportTo: 'UI', review: 'claude', files: ['/p/src/api.ts'] } as never)
  expect(files.get('.orchestra/BOARD.md') ?? '').toContain('**api** (API, Codex')
  await new Promise(resolve => setTimeout(resolve, 60))

  const report = [...files.entries()].find(([path]) => path.startsWith('.orchestra/reports/'))
  expect(reportAtSpawn).toBe('')
  expect(report?.[0]).toBe('.orchestra/reports/20990304-0506-codex-1.md')
  expect(report?.[1]).toContain('# api — finished')
  expect(report?.[1]).toContain('report for: UI · reviewed by: Claude')
  expect(report?.[1]).toContain('Added fetchMenu.')
  expect(files.get('.orchestra/.gitignore')).toBe('*\n')
  expect(files.get('.orchestra/BOARD.md') ?? '').toContain('**api** → **UI**: menu API ready')

  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('api → UI: Report: .orchestra/reports/20990304-0506-codex-1.md')
  expect(submitted.join('\n')).toContain('Review: started an orchestra:reviewer')
  expect(reviews[0]).toMatch(/^orchestra:reviewer \| API: review api \| Review the work of agent "api".*codex-1\.md/)

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'terminal', ...PANE } as never)

  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /▤ report: \.orchestra\/reports\/20990304-0506-codex-1\.md/ })).toBeDefined()
  await ui.unmount()
})

test('an agent that ends without any report is marked failed and still leaves a report file with its activity', async ($, on) => {
  const files = memoryFs(on)
  await bootWith($, on, [{ provider: 'agy', id: 'gemini-3.8-flash-high', name: 'Gemini', window: 1_000_000, efforts: [] }])
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('process.spawn', async function* () {
    const step = { state: 'ACTIVE', tool_name: 'run_command', tool_info: { parameters: {} } }
    yield { stream: 'stdout' as const, text: `${JSON.stringify({ event: 'step_update', step_update: step })}\n${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '' } })}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', label: 'gemini-web', task: 'Audit the web folder', write: false } as never)
  await new Promise(resolve => setTimeout(resolve, 60))

  const report = [...files.entries()].find(([path]) => path.startsWith('.orchestra/reports/'))?.[1] ?? ''
  expect(report).toContain('# gemini-web — FAILED')
  expect(report).toContain('ended without a report (last step: run_command)')
  expect(report).toContain('- run_command')
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('gemini-web → orchestrator: FAILED (ended without a report')
})

const OPENCODE_MODELS = 'github-copilot/claude-sonnet-5.5\nopencode/big-pickle\nopencode/deepseek-v4.1-flash-free\nopencode/nemotron-3-ultra-free\n'
const KIMI_TOML = '[models."kimi-code/k3"]\nprovider = "managed:kimi-code"\nmax_context_size = 1048576\ndisplay_name = "K3"\n\n[thinking]\nenabled = true\n'

test('OpenCode, Copilot and Kimi models are read from their CLIs, and a model the account refuses stops being offered', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: Date.parse('2099-03-04T05:06:00Z') })
  mock.store(on)
  on('process.run', (_$, e) => {
    const cmd = e.argv.join(' ')
    const stdout = cmd.includes('opencode models') ? OPENCODE_MODELS : cmd.includes('copilot --version') ? '1.2.0' : cmd.includes('kimi-code/config.toml') ? KIMI_TOML : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'c1' }))
  on('tool.call', () => ({ result: 'ok' }))
  const runs: string[] = []
  on('process.spawn', async function* (_$, e) {
    const cmd = e.argv.join(' ')
    runs.push(cmd)
    if (cmd.includes('--model claude-sonnet-5.5')) {
      yield { stream: 'stderr' as const, text: 'Error: Model "claude-sonnet-5.5" from --model flag is not available.\n' }
      return { value: { code: 1, signal: null } } as never
    }
    if (cmd.includes('copilot')) {
      yield { stream: 'stdout' as const, text: `${JSON.stringify({ type: 'assistant.message', data: { model: 'gpt-5.6-luna', content: 'Reviewed.' } })}\n${JSON.stringify({ type: 'result', exitCode: 0, usage: { premiumRequests: 1 } })}\n` }
      return { value: { code: 0, signal: null } } as never
    }
    const lines = [
      { type: 'tool_use', part: { tool: 'write', state: { input: { path: 'src/hello.ts', content: 'x' } } } },
      { type: 'step_finish', part: { tokens: { input: 1200, cache: { read: 300 } } } },
      { type: 'text', part: { text: 'Wrote src/hello.ts\nTO orchestrator: done' } },
    ]
    yield { stream: 'stdout' as const, text: `${JSON.stringify(lines[0])}\n` }
    await new Promise(resolve => setTimeout(resolve, 30))
    yield { stream: 'stdout' as const, text: `${lines.slice(1).map(l => JSON.stringify(l)).join('\n')}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  const oc = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'opencode', model: 'nope', task: 'x' } as never)
  expect(String(oc.result)).toContain('Available: opencode/big-pickle, opencode/deepseek-v4.1-flash-free, opencode/nemotron-3-ultra-free.')
  const kimi = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'kimi', model: 'nope', task: 'x' } as never)
  expect(String(kimi.result)).toContain('Available: kimi-code/k3.')

  const started = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'opencode', model: 'opencode/big-pickle', label: 'pickle', task: 'Write src/hello.ts' } as never)
  expect(String(started.result)).toContain('Started OpenCode agent "pickle"')
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(runs[0]).toContain('opencode run --format json --auto -m opencode/big-pickle')
  // A relative path from OpenCode is claimed as the absolute one Claude agents edit.
  await $.agent.spawn({ prompt: 'p', description: 'other', subagentType: 'orchestra:builder' } as never)
  const refused = await $.tool.call({ tool: 'Edit', file_path: '/p/src/hello.ts', agentId: 'c1' } as never)
  expect(String(refused.deny ?? '')).toContain('pickle')
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /▾ OpenCode/ })).toBeDefined()
  await ui.unmount()
  await new Promise(resolve => setTimeout(resolve, 60))
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)
  expect(String(board.result)).toContain('pickle → orchestrator: Report:')

  // Copilot is always auto: a named model and an effort are dropped, never passed.
  const cp = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'copilot', model: 'claude-sonnet-5.5', effort: 'high', label: 'cp', task: 'Review' } as never)
  expect(String(cp.result)).toContain('model auto')
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(runs[1]).toContain('copilot -p')
  expect(runs[1]).not.toContain('--model')
  expect(runs[1]).not.toContain('--reasoning-effort')
  const after = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)
  expect(String(after.result)).toContain('cp → orchestrator: Report:')
  expect(String(after.result)).toContain('Reviewed.')
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'copilot', write: false, label: 'cp2', task: 'Review' } as never)
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(runs[2]).toContain('--deny-tool=write')
  // An OpenCode task that names no model runs on the free DeepSeek one.
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'opencode', label: 'ds', task: 'Draft', write: false } as never)
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(runs[3]).toContain('-m opencode/deepseek-v4.1-flash-free')
  // Two Copilot tasks ran (cp and cp2): each spent a premium request.
  const pane = await $.ui.mount({ plugin: 'orchestra', surface: 'terminal', ...PANE } as never)
  await expandAll(pane)
  expect(await pane.find({ type: 'Text', text: /2 premium requests this month · counted by the mod/ })).toBeDefined()
  await pane.unmount()
})

test('a model out of credits is left out alone, not its whole CLI, and a sign-in refusal shuts the CLI', async ($, on) => {
  memoryFs(on)
  await bootWith($, on, [
    // Flash is listed first and fits Sonnet's tier, yet the retry must go to Gemini 4 Hydrogen high.
    { provider: 'agy', id: 'gemini-3.8-flash-high', name: 'Gemini Flash', window: 1_000_000, efforts: [] },
    { provider: 'agy', id: 'gemini-4-hydrogen-medium', name: 'Hydrogen M', window: 1_000_000, efforts: [] },
    { provider: 'agy', id: 'gemini-4-hydrogen-high', name: 'Hydrogen H', window: 1_000_000, efforts: [] },
    { provider: 'agy', id: 'claude-sonnet-4-6', name: 'Sonnet', window: 200_000, efforts: ['low'] },
    { provider: 'kimi', id: 'kimi-code/k3', name: 'K3', window: 1_000_000, efforts: [] },
  ])
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('process.spawn', async function* (_$, e) {
    const cmd = e.argv.join(' ')
    if (cmd.includes('kimi')) {
      yield { stream: 'stderr' as const, text: 'error: failed to run prompt: provider.auth_error: 403 Your current subscription does not have access to Kimi Code right now.\n' }
      return { value: { code: 1, signal: null } } as never
    }
    const ok = cmd.includes('gemini')
    const line = ok ? { event: 'result', result: { status: 'SUCCESS', response: 'Read it.' } } : { event: 'error', error: { message: 'Your AI credits balance is too low to continue.' } }
    yield { stream: 'stdout' as const, text: `${JSON.stringify(line)}\n` }
    return { value: { code: ok ? 0 : 1, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'claude-sonnet-4-6', label: 'agy-sonnet', task: 'Read' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'kimi', model: 'kimi-code/k3', label: 'k', task: 'Read' } as never)
  await new Promise(resolve => setTimeout(resolve, 80))

  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)).result)
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /claude-sonnet-4-6 refused by the account, retrying on gemini-4-hydrogen-high/ })).toBeDefined()
  await ui.unmount()
  expect(board).toContain('agy-sonnet → orchestrator: Report:')
  expect(board).toContain('Read it.')
  const sonnet = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'claude-sonnet-4-6', task: 'x' } as never)
  expect(String(sonnet.result)).toContain('credits balance is too low')
  const kimi = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'kimi', task: 'x' } as never)
  expect(String(kimi.result)).toContain('kimi is refusing this account right now')
  // Routing never recommends Flash: out of every tier, and named as ruled out.
  const routing = ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string; text: string }[] }).sections.find(x => x.id === 'orchestra:routing')?.text ?? ''
  const tiers = routing.slice(routing.indexOf('Tiers (provider:model):'), routing.indexOf('Cost:'))
  expect(tiers).not.toContain('flash')
  expect(tiers).toContain('agy:gemini-4-hydrogen-high')
  expect(routing).toContain('The person ruled out, never pick: gemini-3.8-flash-high')
})

test('Codex offers only the newest model of each line, read live from the CLI', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: 0 })
  mock.store(on)
  const models = ['gpt-5.6-sol', 'gpt-6-sol', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-5.6-terra', 'gpt-6.1-terra', 'gpt-5.6-luna', 'gpt-6-luna']
  const debug = `warning: noise\n${JSON.stringify({ models: [...models.map(slug => ({ slug, visibility: 'list', context_window: 272000 })), { slug: 'codex-auto-review', visibility: 'hide' }] })}`
  const asked: string[] = []
  on('process.run', (_$, e) => {
    const cmd = e.argv.join(' ')
    asked.push(cmd)
    const isCodex = cmd.includes('codex debug models')
    return { value: { exitCode: isCodex ? 0 : 1, stdout: isCodex ? debug : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  const old = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', model: 'gpt-5.6-sol', task: 'x' } as never)
  expect(String(old.result)).toContain('Available: gpt-6.1-sol, gpt-6-astra, gpt-6.1-terra, gpt-6-luna.')
})

test('a long note between agents reaches the board condensed by Haiku, unless Haiku drops a path', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `h${++n}` }))
  const answers = ['nav: use fetchMenu from src/api.ts; footer link goes last.', 'nav: use fetchMenu.']
  on('model.complete', () => ({ value: { isAnswered: true, text: answers.shift() ?? '', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) as never)
  await $.agent.spawn({ prompt: 'nav', description: 'nav', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'api', description: 'api', subagentType: 'orchestra:builder' } as never)
  const long = `Hello nav, hope it goes well. ${'I finished the API work and wanted to tell you in detail. '.repeat(5)}Please use fetchMenu from src/api.ts and put the footer link last.`

  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'NAV', text: long, agentId: 'h2' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'nav', text: long, agentId: 'h2' } as never)
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read', agentId: 'h1' } as never)).result)
  // "NAV" reached the agent named nav, condensed; the second answer lost src/api.ts, so the original went through.
  expect(board).toContain('api → nav: nav: use fetchMenu from src/api.ts; footer link goes last.')
  expect(board).toContain('api → nav: Hello nav')
})

const TEAM = {
  component: 'Pane',
  requestId: 'orchestra-team',
  props: { title: 'Orchestra · Team', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 } },
} as const

test('the team pane shows who works with whom and sends the person\'s message to an agent', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `t${++n}` }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.agent.spawn({ prompt: 'Build the nav', description: 'UI: nav', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Build the footer', description: 'UI: footer', subagentType: 'orchestra:builder' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 't1' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 't2' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'nav', text: 'add the footer link', agentId: 't2' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'footer', text: 'done, go ahead', agentId: 't1' } as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE } as never)
    expect(await ui.find({ type: 'Text', text: /footer \(Claude\) ⇄ nav \(Claude\) · 2 msgs/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /⏸ footer waits on nav: wants src\/nav\.tsx/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /✎ nav \(Claude\) edits/ })).toBeDefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await ui.select({ key: 'team-agent', value: 't1' } as never)
  expect(await ui.find({ type: 'Text', text: /✎ edits src\/nav\.tsx/ })).toBeDefined()
  await ui.select({ key: 'team-to', value: 'UI' } as never)
  await ui.input({ key: 'team-message', text: 'ship it by noon' } as never)
  await ui.press({ key: 'team-relay' } as never)
  expect(await ui.find({ type: 'Text', text: /^OFF · 0 condensed/ })).toBeDefined()
  await ui.unmount()
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read', agentId: 't2' } as never)).result)
  expect(board).toContain('you → UI: ship it by noon')
})

test('a note reaches the running Claude agents it names, and Haiku writes an agent status without asking it', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  const sent: { to: unknown; text: string }[] = []
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `d${++n}` }))
  on('tool.call', () => ({ result: 'ok' }))
  on('ui.status', () => ({ value: undefined }) as never)
  on('session.send', (_$, e) => {
    sent.push({ to: e.to, text: e.text })
    return { isDelivered: true }
  })
  on('model.complete', () => ({ value: { isAnswered: true, text: 'nav editing src/nav.tsx, not blocked', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) as never)
  await $.agent.spawn({ prompt: 'Build the nav', description: 'UI: nav', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Build the footer', description: 'UI: footer', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Write docs', description: 'Docs: readme', subagentType: 'orchestra:builder' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 'd1' } as never)

  // To one agent, and to a group: every running member but the sender, nobody outside it.
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'footer', text: 'link ready', agentId: 'd1' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'UI', text: 'tests pass', agentId: 'd1' } as never)
  expect(sent.map(m => m.text)).toEqual(['[orchestra board] nav → footer: link ready', '[orchestra board] nav → UI: tests pass'])

  // "ui" alone does not slip to another name that merely contains it.
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'oot', text: 'x', agentId: 'd1' } as never)
  expect(sent.at(-1)?.text).toContain('nav → footer: x')

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await ui.select({ key: 'team-agent', value: 'd1' } as never)
  await ui.press({ key: 'team-status' } as never)
  await ui.select({ key: 'team-to', value: 'footer' } as never)
  await ui.input({ key: 'team-message', text: 'hi' } as never)
  expect(await ui.find({ type: 'Text', text: /footer: hi · delivered to 1/ })).toBeDefined()
  await ui.unmount()
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)).result)
  expect(board).toContain('nav → you: status: nav editing src/nav.tsx, not blocked')
})

test('the routing prompt keeps its text while usage moves inside a step of 10', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on)
  const compose = async () =>
    ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string; text: string }[] }).sections.find(s => s.id === 'orchestra:routing')?.text ?? ''
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  await $.session.measure({ changed: ['rateLimits'], rateLimits: [{ kind: 'five_hour', percentUsed: 41 }] } as never)
  const first = await compose()
  await $.session.measure({ changed: ['rateLimits'], rateLimits: [{ kind: 'five_hour', percentUsed: 48 }] } as never)
  expect(await compose()).toBe(first)
  expect(first).toContain('- claude: 5h 40%+ used')
})

test('a file two agents work on shows who edits which function and who audits it', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `f${++n}` }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.agent.spawn({ prompt: 'Build the nav', description: 'UI: nav', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Review the nav', description: 'UI: review nav', subagentType: 'orchestra:reviewer' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', old_string: 'export function NavBar() {\n  return null', new_string: 'x', agentId: 'f1' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', old_string: '  const fetchMenu = async () => {', new_string: 'y', agentId: 'f1' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/src/nav.tsx', agentId: 'f2' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/docs/spec.md', agentId: 'f1' } as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE } as never)
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /src\/nav\.tsx · 2 agents/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /✎ nav \(Claude\) edits · NavBar\(\), fetchMenu\(\)/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /◉ review nav \(Claude\) audits/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /◎ reads docs\/spec\.md/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /ctx .* 0k\/200k 0%/ })).toBeDefined()
    await ui.unmount()
  }
})

test('lean mode is on by default for the chat and every agent, and /orchestra lean off turns it off', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on, { catalog: [{ provider: 'codex', id: 'gpt-6-luna', name: 'Fast', window: 272_000, efforts: ['low'] }] })
  memoryFs(on)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  const roles: string[] = []
  on('agent.register', (_$, e) => {
    roles.push(String((e as never as { prompt: string }).prompt))
    return { value: undefined } as never
  })
  let argv = ''
  on('process.spawn', async function* (_$, e) {
    argv = e.argv.join(' ')
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  expect(roles.every(p => p.includes('Lean rules'))).toBe(true)

  const ids = async () => ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string }[] }).sections.map(x => x.id)
  expect(await ids()).toContain('orchestra:lean')
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', label: 'x', task: 'Fix it' } as never)
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(argv).toContain('Lean rules')

  const off = await $.command.run({ command: 'orchestra', args: 'lean off' } as never)
  expect(String((off as { text?: string }).text)).toContain('lean mode off')
  expect(await ids()).not.toContain('orchestra:lean')
})

test('the pane opens with the first prompt at any width, and stays shut once the person closes it', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on)
  const opened: string[] = []
  let placed = false
  on('ui.panes', () => ({ value: placed ? [{ id: 'orchestra', title: 'Orchestra', isShown: true, isFocused: false, isPlaced: true }] : [] }) as never)
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    placed = true
    return { value: { isPlaced: true } } as never
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  await $.prompt.submit({ text: 'hola' } as never)
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(opened).toEqual(['orchestra'])
  await $.prompt.submit({ text: 'otra' } as never)
  expect(opened.length).toBe(1)
})

test('a pane the person closed by hand is not reopened by a prompt', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on, { paneClosed: true })
  const opened: string[] = []
  on('ui.panes', () => ({ value: [] }) as never)
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } } as never
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  await $.prompt.submit({ text: 'hola' } as never)
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(opened).toEqual([])
})

test('a resumed session shows the chat context at once, before its next reply', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { tokens: 300_000, window: 1_000_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  await $.session.start({ source: 'resume', cwd: '/p' } as never)
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'terminal', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /Chat .*300k\/1000k \(30%\)/ })).toBeDefined()
  await ui.unmount()
})

test('the Quotas card shows each CLI\'s usage or last refusal, and a used-up model is skipped until the reset it named', async ($, on) => {
  memoryFs(on)
  // 02:00 local time, so "try again at 4:06 AM" is today.
  const start = new Date(2099, 2, 4, 2, 0).getTime()
  const clock = mock.clock(on, { now: start })
  mock.store(on, {
    catalog: [
      { provider: 'codex', id: 'gpt-6.2-sol', name: 'Sol', window: 272_000, efforts: ['high'] },
      { provider: 'agy', id: 'gemini-4-argon-low', name: 'Argon', window: 1_000_000, efforts: [] },
    ],
  })
  const resets = Math.round((start + 2 * 3_600_000) / 1000)
  const rollout = JSON.stringify({
    timestamp: new Date(start - 60_000).toISOString(),
    type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { limit_id: 'codex', primary: { used_percent: 86, window_minutes: 300, resets_at: resets }, secondary: { used_percent: 72, window_minutes: 10080, resets_at: resets + 86_400 }, credits: { has_credits: false, unlimited: false, balance: '0' }, plan_type: 'plus' } },
  })
  const copilot = JSON.stringify({ copilot_plan: 'individual', quota_reset_date_utc: '2099-04-01T00:00:00.000Z', quota_snapshots: { premium_interactions: { percent_remaining: 55.4, remaining: 110, entitlement: 200, unlimited: false } } })
  on('process.run', (_$, e) => {
    const cmd = e.argv.join(' ')
    const stdout = cmd.includes('rollout-') ? rollout : cmd.includes('copilot_internal') ? copilot : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('process.spawn', async function* (_$, e) {
    const cmd = e.argv.join(' ')
    const line = cmd.includes('codex')
      ? { type: 'turn.failed', error: { message: 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 4:06 AM.' } }
      : { event: 'error', error: { message: 'Your AI credits balance is too low to continue.' } }
    yield { stream: 'stdout' as const, text: `${JSON.stringify(line)}\n` }
    return { value: { code: 1, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await new Promise(resolve => setTimeout(resolve, 20))

  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', model: 'gpt-6.2-sol', label: 'sol', task: 'Fix' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'gemini-4-argon-low', label: 'argon', task: 'Read' } as never)
  await new Promise(resolve => setTimeout(resolve, 80))

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /5h .*86% used/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Week .*72% used/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /from ~\/\.codex\/sessions/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /110\/200 premium requests left/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /whole CLI: limited · until 04:06 \(in 2h 6m\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /gemini-4-argon-low: out of credits/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /no reading yet: agy \/usage runs in a hidden terminal/ })).toBeDefined()
  await ui.unmount()

  const prompt = ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string; text: string }[] }).sections.find(s => s.id === 'orchestra:routing')?.text ?? ''
  expect(prompt).toContain('- codex: 5h 80%+ used (resets 04:00)')
  expect(prompt).toContain('- copilot: about 50% of 200 premium requests left')
  expect(prompt).toContain('until 04:06')

  const blocked = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', model: 'gpt-6.2-sol', task: 'x' } as never)
  expect(String(blocked.result)).toContain('codex is refusing this account right now')
  // Past the reset, the model is offered again.
  await clock.advance(2 * 3_600_000 + 7 * 60_000)
  const again = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', model: 'gpt-6.2-sol', label: 'sol2', task: 'x' } as never)
  expect(String(again.result)).toContain('Started Codex agent "sol2"')
  await new Promise(resolve => setTimeout(resolve, 80))
})

// Screens captured from the real CLIs (python pty, ANSI stripped), shortened.
const CODEX_STATUS = 'Model provider: openai Account: someone@example.com (Plus) Session: 01a1 5h limit: [░░░░░░░░░░░░░░░░░░░░] 0% left (resets 4:06 AM) Weekly limit: [███████████░░░░] 26% left (resets 2:53 AM on 25 Nov) Ask Codex to do anything'
const AGY_USAGE = '└ Models & Quota Account: someone@example.com GEMINI MODELS Models within this group: Gemini 4 Hydrogen, Gemini 3.8 Flash Weekly Limit Remaining [ ████████░░ ] 82.81% Refreshes in 163h 8m Five Hour Limit Remaining [ ████░░░░ ] 39.85% Refreshes in 8m CLAUDE AND GPT MODELS Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B Weekly Limit Remaining [ █████░░░░ ] 49.64% Refreshes in 162h 55m Five Hour Limit Remaining [ ██████████ ] 100.00% Quota available GEMINI 4 ARGON For paid Pro plans, Argon quota is separate. Gemini 4 Argon Weekly Limit [ ░░░░░░░░░░ ] 0.00% Refreshes in 163h 37m │ Within each group, models share a weekly limit (1–37 of 38 lines) esc Close auto · Gemini 4 Hydrogen · xhigh · AI: Out of credits 0% 79%'
const KIMI_USAGE = '╭ Usage ──╮ │ Session usage │ │ No token usage recorded yet. │ │ Plan usage │ │ No usage data available. │ ╰──────╯'

test('codex /status, agy /usage and kimi /usage are read in a hidden terminal and fill the Quotas card', async ($, on) => {
  memoryFs(on)
  const start = new Date(2099, 10, 18, 2, 0).getTime()
  mock.clock(on, { now: start })
  mock.store(on, {
    catalog: [
      { provider: 'codex', id: 'gpt-6.2-sol', name: 'Sol', window: 272_000, efforts: ['high'] },
      { provider: 'agy', id: 'gemini-4-argon-low', name: 'Argon', window: 1_000_000, efforts: [] },
      { provider: 'agy', id: 'gemini-4-hydrogen-high', name: 'Hydrogen', window: 1_000_000, efforts: [] },
      { provider: 'agy', id: 'claude-opus-5-5-high', name: 'Opus', window: 200_000, efforts: [] },
      { provider: 'kimi', id: 'kimi-code/k3', name: 'K3', window: 1_000_000, efforts: [] },
    ],
    // An earlier failed run left Hydrogen marked out of credits; its group has room now, so the reading lifts it.
    blocked: { 'agy:gemini-4-hydrogen-high': { reason: 'Your AI credits balance is too low to continue.', until: start + 72 * 3_600_000, kind: 'credits', at: start - 3_600_000 } },
  })
  const runs: { argv: string; stdin?: string }[] = []
  on('process.run', (_$, e) => {
    const argv = e.argv.join(' ')
    runs.push({ argv, stdin: e.init?.stdin })
    const pty = argv.includes('python3 -I -')
    const stdout = pty && argv.includes('/status') ? CODEX_STATUS : pty && argv.includes(' agy /usage') || (pty && argv.endsWith('agy')) ? AGY_USAGE : pty && argv.endsWith('kimi') ? KIMI_USAGE : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await new Promise(resolve => setTimeout(resolve, 30))

  // The usage commands run in a pseudo-terminal from the home folder, Codex without its update check.
  const codexRun = runs.find(r => r.argv.includes('/status'))
  expect(codexRun?.argv).toContain('cd ~')
  expect(codexRun?.argv).toContain('codex -c check_for_update_on_startup=false')
  expect(codexRun?.stdin).toContain('pty.fork()')

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /5h .*100% used/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Week .*74% used.*resets Wed 02:53/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /from codex \/status$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Gemini 4 Argon$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Claude and GPT models · Claude Opus 5\.5, Claude Sonnet 5\.5, GPT-OSS 120B/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /AI credits: out of credits/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /gemini-4-argon-low: limited · until Tue 21:37/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /No usage data available/ })).toBeDefined()
  await ui.unmount()

  // Codex at 100% of its 5-hour window: the whole CLI waits for 04:06. Argon waits for its weekly refresh; Hydrogen is free again.
  const codex = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', task: 'x' } as never)
  expect(String(codex.result)).toContain('5h limit used up')
  const argon = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'gemini-4-argon-low', task: 'x' } as never)
  expect(String(argon.result)).toContain('Gemini 4 Argon: Week limit used up')
  expect(String(argon.result)).toContain('Available: gemini-4-hydrogen-high, claude-opus-5-5-high')
})

// --- Claude Pro: a second Claude account on the Claude Code CLI ------------------------------------------
// Lines captured from `claude -p` 2.1.337 (--output-format stream-json --verbose) on a Pro account, trimmed to what matters.
const PRO_INIT = { type: 'system', subtype: 'init', model: 'claude-haiku-5-5', permissionMode: 'auto', apiKeySource: 'none', claude_code_version: '2.1.337', tools: ['Read', 'Write', 'Edit', 'Bash'] }
const PRO_THINKING = { type: 'assistant', message: { model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'thinking', thinking: '' }] } }
const PRO_WRITE = {
  type: 'assistant',
  message: { model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_01X7p2e8xTsGNjRm6DBrhKnG', name: 'Write', input: { file_path: '/p/probe/nota.txt', content: 'listo\n' }, caller: { type: 'direct' } }] },
}
const PRO_READ = {
  type: 'assistant',
  message: { model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_01DMW93NbXracrWcUEmouRNT', name: 'Read', input: { file_path: '/p/probe/dato.txt' }, caller: { type: 'direct' } }] },
}
// Epoch seconds of the real capture: 2026-12-07 22:40 UTC (5 hours) and 2026-12-09 17:00 UTC (week).
const proRate = (five: number, week: number, status = 'allowed') => ({
  type: 'rate_limit_event',
  rate_limit_info: {
    status,
    resetsAt: 1796683200,
    rateLimitType: 'five_hour',
    overageStatus: 'rejected',
    isUsingOverage: false,
    unifiedWindows: { five_hour: { utilization: five, resetsAt: 1796683200, status }, seven_day: { utilization: week, resetsAt: 1796835600, status: 'allowed' } },
  },
})
const PRO_TOOL_RESULT = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01X7p2e8xTsGNjRm6DBrhKnG', content: 'File created successfully at: /p/probe/nota.txt' }] } }
const PRO_TEXT = { type: 'assistant', message: { model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'text', text: 'hecho' }] } }
const PRO_RESULT = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'hecho',
  terminal_reason: 'completed',
  usage: { input_tokens: 4, cache_creation_input_tokens: 11850, cache_read_input_tokens: 53624, output_tokens: 108 },
}
const NOT_LOGGED_IN = [
  { type: 'system', subtype: 'init', model: 'claude-haiku-5-5', permissionMode: 'default', apiKeySource: 'none' },
  { type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] }, error: 'authentication_failed' },
  { type: 'result', subtype: 'success', is_error: true, api_error: 'no_credential', result: 'Not logged in · Please run /login', usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
]
const FABLE_TEXT = 'Fable 5.2 requires usage credits. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.'
const FABLE_CREDITS = [
  { type: 'system', subtype: 'init', model: 'claude-fable-5-2', permissionMode: 'default', apiKeySource: 'none' },
  { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1798761600, errorCode: 'credits_required', isUsingOverage: false } },
  { type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: FABLE_TEXT }] }, error: 'rate_limit' },
  { type: 'result', subtype: 'success', is_error: true, api_error_code: 'credits_required', result: FABLE_TEXT, usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
]

const PRO_NOW = Date.parse('2026-12-07T18:00:00Z')
const PRO_MODELS = ['opus', 'sonnet', 'haiku'].map(id => ({ provider: 'pro', id, name: `Claude ${id} (Pro account)`, window: 1_000_000, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }))
const PRO_CHECK = 'command -v claude >/dev/null && [ -d "$HOME/.claude-pro" ]'
const API_SDK_PATH = '.orchestra-api/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs'
const API_CHECK = `command -v node >/dev/null && [ -f "$HOME/${API_SDK_PATH}" ] && security find-generic-password -s orchestra-anthropic-api >/dev/null 2>&1`
const API_SCRIPT = 'unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CODE_ENTRYPOINT CLAUDECODE; k=$(security find-generic-password -s orchestra-anthropic-api -w 2>/dev/null) || { echo "no Anthropic API key in the keychain (service orchestra-anthropic-api)" >&2; exit 3; }; ANTHROPIC_API_KEY="$k" CLAUDE_CONFIG_DIR="$HOME/.claude-api" exec node "$@" </dev/null'
type Env = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

/** Boots the mod with a mocked catalog and scripted Claude processes. */
const bootPro = async (
  $: Env,
  on: On,
  script: (command: string, argv: readonly string[]) => { lines: object[]; code?: number; gate?: Promise<void>; after?: object[] },
  catalog: unknown[] = PRO_MODELS,
  apiAvailable = () => false,
  now = PRO_NOW,
) => {
  const files = memoryFs(on)
  const clock = mock.clock(on, { now })
  const kv = new Map<string, unknown>([['catalog', catalog]])
  on('store.get', (_$, e) => ({ value: kv.get(e.key) }) as never)
  on('store.set', (_$, e) => (kv.set(e.key, e.value), { value: undefined }) as never)
  on('process.run', (_$, e) => ({
    value: { exitCode: e.argv[2] === API_CHECK && apiAvailable() ? 0 : 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }) as never)
  const registered: { tools: any[]; agents: any[] } = { tools: [], agents: [] }
  on('tool.register', (_$, e) => (registered.tools.push(e), { value: undefined }) as never)
  on('agent.register', (_$, e) => (registered.agents.push(e), { value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  const runs: string[][] = []
  on('process.spawn', async function* (_$, e) {
    runs.push([...e.argv])
    const step = script(e.argv.join(' '), e.argv)
    const text = (lines: object[]) => `${lines.map(l => JSON.stringify(l)).join('\n')}\n`
    yield { stream: 'stdout' as const, text: text(step.lines) }
    if (step.gate) await step.gate
    if (step.after) yield { stream: 'stdout' as const, text: text(step.after) }
    return { value: { code: step.code ?? 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await new Promise(resolve => setTimeout(resolve, 20))
  return { clock, files, runs, registered, kv }
}

const routingOf = async ($: Env) =>
  ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string; text: string }[] }).sections.find(s => s.id === 'orchestra:routing')?.text ?? ''

const settle = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms))

test('the pro models are listed only when claude and ~/.claude-pro are there', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: PRO_NOW })
  mock.store(on)
  const checks: string[] = []
  on('process.run', (_$, e) => {
    const cmd = e.argv.join(' ')
    if (cmd.includes('.claude-pro')) checks.push(cmd)
    return { value: { exitCode: cmd.includes('.claude-pro') && checks.length > 1 ? 0 : 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  expect(checks[0]).toContain(PRO_CHECK)
  // The check failed: no pro models, so nothing to run on.
  const none = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', task: 'x' } as never)
  expect(String(none.result)).toContain('pro is not installed')
  expect(await routingOf($)).toContain('- pro: not installed or not signed in on this machine; do not use it.')
  // It passes at the next catalog read (the probe action reloads it): the three models, no Fable.
  await $.tool.call({ tool: 'mcp__orchestra__delegate', action: 'probe', provider: 'pro' } as never).catch(() => {})
  const listed = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'fable', task: 'x' } as never)
  expect(String(listed.result)).toContain('pro has no model "fable". Available: opus, sonnet, haiku.')
  const text = await routingOf($)
  expect(text).toContain('opus (1000k; effort low|medium|high|xhigh|max, "Claude Opus (Pro account)")')
  expect(text).toContain('Sonnet by default, Opus for hard parts, Haiku for mechanical work; effort low to max.')
  expect(text).toContain('- pro: a second Claude account (Pro plan)')
  expect(text).toMatch(/Tiers[\s\S]*pro:opus[\s\S]*pro:sonnet[\s\S]*pro:haiku/)
})

test('a pro task runs claude -p under ~/.claude-pro on the subscription, with its model and effort, and sonnet when none is named', async ($, on) => {
  const { runs } = await bootPro($, on, () => ({ lines: [PRO_INIT, PRO_TEXT, PRO_RESULT] }))
  const started = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'opus', effort: 'high', label: 'pro-a', task: 'Write nota.txt' } as never)
  expect(String(started.result)).toContain('Started Claude Pro agent "pro-a" (id pro-1, model opus, effort high)')
  await settle()
  // viaShell wraps the shell script: zsh -lc 'exec "$0" "$@"' /bin/sh -c <script> claude ...
  const argv = runs[0] ?? []
  expect(argv.slice(0, 7)).toEqual(['/bin/zsh', '-lc', 'exec "$0" "$@"', '/bin/sh', '-c', 'unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN; CLAUDE_CONFIG_DIR="$HOME/.claude-pro" exec claude "$@" </dev/null', 'claude'])
  expect(argv.slice(7, 9)).toEqual(['-p', expect.stringContaining('Write nota.txt')])
  expect(argv.slice(9)).toEqual(['--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto', '--model', 'opus', '--effort', 'high'])
  for (const never of ['--bare', '--dangerously-skip-permissions', '--disallowedTools']) expect(argv).not.toContain(never)

  // Read-only keeps auto and drops the edit tools; no model means sonnet; ultra is max for the CLI.
  const ro = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', write: false, effort: 'ultra', label: 'pro-b', task: 'Read dato.txt' } as never)
  expect(String(ro.result)).toContain('model sonnet')
  await settle()
  expect((runs[1] ?? []).slice(9)).toEqual(['--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto', '--disallowedTools', 'Edit,Write,NotebookEdit', '--model', 'sonnet', '--effort', 'max'])
})

test('a pro run shows its steps and report in the pane, and its 5-hour and weekly usage in the Quotas card and the routing prompt', async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(resolve => (release = resolve))
  await bootPro($, on, () => ({
    lines: [PRO_INIT, PRO_THINKING, PRO_WRITE, proRate(0.01, 0.36)],
    gate,
    after: [PRO_TOOL_RESULT, PRO_TEXT, PRO_RESULT, { type: 'system', subtype: 'post_turn_summary', status_detail: 'hecho' }],
  }))
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', label: 'pro-helper', task: 'Write nota.txt', write: true } as never)
  await settle(20)

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /1 running · Claude Pro 1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /● pro-helper/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /haiku-5-5 · effort default/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /now: Write probe\/nota\.txt/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✎ edits probe\/nota\.txt/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^5h .*1% used · 99% left/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Week .*36% used · 64% left/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /from claude -p rate_limit_event/ })).toBeDefined()
  await ui.unmount()

  release()
  await settle()
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)).result)
  expect(board).toMatch(/pro-helper → orchestrator: Report: \.orchestra\/reports\/[\d-]+-pro-1\.md\. hecho/)
  // The result line sets the tokens (input + cache read + cache creation) and the reading survives the refresh after the run.
  const after = await $.ui.mount({ plugin: 'orchestra', surface: 'terminal', ...PANE } as never)
  await expandAll(after)
  expect(await after.find({ type: 'Text', text: /65k\/1000k/ })).toBeDefined()
  expect(await after.find({ type: 'Text', text: /^Week .*36% used/ })).toBeDefined()
  expect(await after.find({ type: 'Text', text: /○ pro-helper/ })).toBeDefined()
  await after.unmount()
  expect(await routingOf($)).toContain('- pro: 5h 0%+ used, Week 30%+ used')
})

test('a pro run that is not logged in shuts the whole pro provider', async ($, on) => {
  await bootPro($, on, () => ({ lines: NOT_LOGGED_IN, code: 1 }))
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'sonnet', label: 'pro-out', task: 'x' } as never)
  await settle()
  const again = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', task: 'x' } as never)
  expect(String(again.result)).toContain('pro is refusing this account right now (Not logged in · Please run /login)')
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)).result)
  expect(board).toContain('FAILED (Not logged in · Please run /login)')
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /whole CLI: refused/ })).toBeDefined()
  await ui.unmount()
})

test('a pro model that needs usage credits is left out alone, and the rest of the account keeps working', async ($, on) => {
  const { runs } = await bootPro($, on, argv => (argv.includes('--model fable') ? { lines: FABLE_CREDITS, code: 1 } : { lines: [PRO_INIT, PRO_TEXT, PRO_RESULT] }), [
    ...PRO_MODELS,
    { provider: 'pro', id: 'fable', name: 'Claude Fable', window: 1_000_000, efforts: [] },
  ])
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'fable', label: 'pro-fable', task: 'x' } as never)
  await settle(80)
  // The refusal of the one model retried on another model of its tier (Opus), without a block on the account.
  expect(runs.map(r => r.join(' ')).filter(r => r.includes('--model opus'))).toHaveLength(1)
  const fable = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'fable', task: 'x' } as never)
  expect(String(fable.result)).toContain('pro model "fable" was refused by this account (Fable 5.2 requires usage credits')
  const sonnet = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'sonnet', label: 'pro-ok', task: 'x' } as never)
  expect(String(sonnet.result)).toContain('Started Claude Pro agent "pro-ok"')
  await settle()
})

test('a pro usage window at 100 percent or rejected blocks pro until that window resets', async ($, on) => {
  let n = 0
  // First run: the 5-hour window reads full. Second run: the weekly window is rejected.
  const { clock } = await bootPro($, on, () => ({ lines: [PRO_INIT, ++n === 1 ? proRate(1, 0.4) : { ...proRate(0.2, 0.9), rate_limit_info: { ...proRate(0.2, 0.9).rate_limit_info, unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: 1796683200, status: 'allowed' }, seven_day: { utilization: 0.9, resetsAt: 1796835600, status: 'rejected' } } } }, PRO_TEXT, PRO_RESULT] }))
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', label: 'pro-1', task: 'x' } as never)
  await settle()
  const full = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', task: 'x' } as never)
  expect(String(full.result)).toContain('pro is refusing this account right now (5h limit used up)')
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /whole CLI: limited · until .* \(in 4h 40m\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^5h .*100% used/ })).toBeDefined()
  await ui.unmount()

  // After the 5-hour reset (22:40 UTC) pro runs again; the rejected weekly window then holds it until 2026-12-09 17:00 UTC.
  await clock.advance(4 * 3_600_000 + 41 * 60_000)
  const again = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', label: 'pro-2', task: 'x' } as never)
  expect(String(again.result)).toContain('Started Claude Pro agent "pro-2"')
  await settle()
  const week = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', task: 'x' } as never)
  expect(String(week.result)).toContain('pro is refusing this account right now (Week limit used up)')
})

const CODEX_MODEL = { provider: 'codex', id: 'gpt-5.5', name: 'GPT-5.5', window: 1_000_000, efforts: ['low', 'medium', 'high'] }

/** One Claude, one Codex and one Pro agent running at once, so the pane draws all three folds. */
const bootThree = async ($: Env, on: On) => {
  let release = () => {}
  const gate = new Promise<void>(resolve => (release = resolve))
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'a1' }))
  const boot = await bootPro($, on, () => ({ lines: [PRO_INIT], gate, after: [PRO_TEXT, PRO_RESULT] }), [...PRO_MODELS, CODEX_MODEL])
  await $.agent.spawn({ prompt: 'Make the buttons', description: 'buttons', subagentType: 'orchestra:builder' })
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', model: 'gpt-5.5', label: 'cx', task: 'x' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', label: 'pr', task: 'x' } as never)
  await settle(20)
  return { ...boot, release }
}

test('the routing prompt, the delegate tool and the agent brief name the pro account, and the pane lists it right after Claude', async ($, on) => {
  const { registered, release } = await bootThree($, on)
  const text = await routingOf($)
  expect(text).toContain("Cost: OpenCode is free; Copilot spends premium requests; Codex, agy, agy2, Kimi and pro spend their own plans; api spends Claude Console credits per token; Claude subagents spend this chat's limits.")
  expect(text).toMatch(/Claude models, cheapest source first: api \([^)]*\); then agy:[^;]*; then pro \(a second Claude account, its own small limits\); then a Claude Code subagent \(orchestra:\*\)/)
  expect(text).toMatch(/- claude: [^\n]*\n- pro: /)
  const delegate = registered.tools.find(t => t.name === 'delegate')
  expect(delegate?.description).toContain('"pro" (a second Claude account on the Claude Code CLI')
  expect(delegate?.inputSchema.properties.provider.enum).toContain('pro')
  expect(registered.agents.map(a => String(a.prompt)).join('\n')).toContain('a second Claude account (Pro plan)')
  // The header counts follow PROVIDER_ORDER: Claude, then Claude Pro, then Codex.
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /3 running · Claude 1 · Claude Pro 1 · Codex 1/ })).toBeDefined()
  await ui.unmount()
  release()
  await settle()
})

test('the Quotas card tells that pro has no reading until a pro run reports one', async ($, on) => {
  await bootPro($, on, () => ({ lines: [] }))
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /no reading yet: each pro run reports its 5-hour and weekly usage/ })).toBeDefined()
  await ui.unmount()
})

test('expandAll opens Claude Pro without shutting Claude, because its title match ends at the title', async ($, on) => {
  const { release } = await bootThree($, on)
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  // Claude open and Claude Pro closed is the case a loose "^▸ Claude" got wrong: it matched "▸ Claude Pro" and toggled Claude shut.
  await ui.press({ key: 'fold-claude' })
  expect(await ui.find({ type: 'Text', text: /^▾ Claude(?: ·|$)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^▸ Claude Pro(?: ·|$)/ })).toBeDefined()
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /^▾ Claude(?: ·|$)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^▾ Claude Pro(?: ·|$)/ })).toBeDefined()
  await ui.unmount()
  release()
  await settle()
})

test('a pro window at 100 percent whose reset has passed does not block pro, and an allowed_warning window is not full', async ($, on) => {
  let n = 0
  // Run 1: the 5-hour window reads full but its reset (22:40 UTC) is long past at 2027 time; the clock starts after it.
  const { clock } = await bootPro($, on, () => ({
    lines: [PRO_INIT, ++n === 1 ? proRate(1, 0.4) : proRate(0.2, 0.9, 'allowed_warning'), PRO_TEXT, PRO_RESULT],
  }))
  await clock.advance(5 * 3_600_000) // 23:00 UTC, past the 22:40 reset
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', label: 'pro-1', task: 'x' } as never)
  await settle()
  const free = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', label: 'pro-2', task: 'x' } as never)
  expect(String(free.result)).toContain('Started Claude Pro agent "pro-2"')
  await settle()
  // Run 2 reported the 5-hour window as allowed_warning at 20 percent, which is not full: no block.
  const third = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', label: 'pro-3', task: 'x' } as never)
  expect(String(third.result)).toContain('Started Claude Pro agent "pro-3"')
  await settle()
})

test('a read-only pro run that still tries a Write claims no file, and a window with a warning status shows its utilization and does not block pro', async ($, on) => {
  let n = 0
  let release = () => {}
  const gate = new Promise<void>(resolve => (release = resolve))
  await bootPro($, on, () =>
    n++ === 0
      ? { lines: [PRO_INIT, PRO_WRITE], gate, after: [PRO_TEXT, PRO_RESULT] }
      : { lines: [PRO_INIT, proRate(0.85, 0.4, 'allowed_warning'), PRO_TEXT, PRO_RESULT] },
  )
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', write: false, label: 'pro-ro', task: 'x' } as never)
  await settle(20)
  // The CLI refuses the disabled Write, so the pane shows the attempt but no edit, and no path is claimed.
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /now: Write probe\/nota\.txt/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✎ edits/ })).toBeUndefined()
  await ui.unmount()
  release()
  await settle()
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)).result)
  expect(board).not.toContain('editing nota.txt')
  // Run 2: the 5-hour window carries a warning status at 0.85: it reads 85 percent and pro still starts.
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', label: 'pro-w', task: 'x' } as never)
  await settle()
  const next = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', model: 'haiku', label: 'pro-n', task: 'x' } as never)
  expect(String(next.result)).toContain('Started Claude Pro agent "pro-n"')
  const ui2 = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui2.find({ type: 'Text', text: /^5h .*85% used/ })).toBeDefined()
  await ui2.unmount()
})

test('api routing lists the Claude models in their tiers only while the Keychain entry is available', async ($, on) => {
  let hasKey = false
  const { registered, runs } = await bootPro($, on, () => ({ lines: [] }), PRO_MODELS, () => hasKey)
  const unavailable = '- api: not installed or not signed in on this machine; do not use it.'
  expect(await routingOf($)).toContain(unavailable)

  hasKey = true
  const text = await routingOf($)
  expect(text).toContain('claude-fable-5-2 (1000k; effort low|medium|high|xhigh|max, "Claude Fable (API)")')
  expect(text).toMatch(/- Complex [^\n]*api:claude-fable-5-2 \(only the highest stakes\)[^\n]*api:claude-opus-5-5/)
  expect(text).toMatch(/- Medium [^\n]*api:claude-sonnet-5-5/)
  expect(text).toMatch(/- Small [^\n]*api:claude-haiku-5-5/)
  expect(text).toMatch(/- pro: [^\n]*\n- api: your Anthropic API key/)
  const delegate = registered.tools.find(t => t.name === 'delegate')
  expect(delegate?.inputSchema.properties.provider.enum.slice(0, 2)).toEqual(['pro', 'api'])
  expect(delegate?.description).toContain('"api" (the Claude Agent SDK with an Anthropic API key')

  const order = text.slice(text.indexOf('Claude models, cheapest source first:'))
  expect(order.indexOf('api (')).toBeGreaterThanOrEqual(0)
  expect(order.indexOf('api (')).toBeLessThan(order.indexOf('then pro'))
  expect(order.indexOf('then pro')).toBeLessThan(order.indexOf('then a Claude Code subagent'))
  expect(text).toMatch(/- (Complex|Medium|Small)[^\n]*api:claude-[^\n]*claude:/)
  expect(text).toMatch(/- Medium [^\n]*api:claude-sonnet-5-5[^\n]*claude:/)

  hasKey = false
  const routing = await routingOf($)
  expect(routing).toContain(unavailable)
  const tierLines = routing.split('\n').filter(l => /^- (Complex|Medium|Small)/.test(l))
  expect(tierLines).toHaveLength(3)
  for (const l of tierLines) expect(l).not.toContain('api:')
  const start = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'api', task: 'x' } as never)
  expect(String(start.result)).toContain('api is not installed')
  expect(runs).toEqual([])
})

test('api hides models when sdk.mjs is missing even with a Keychain entry', async ($, on) => {
  let sdkInstalled = true
  const { runs } = await bootPro($, on, () => ({ lines: [] }), PRO_MODELS, () => sdkInstalled)
  expect(await routingOf($)).toContain('Claude Fable (API)')

  sdkInstalled = false
  expect(await routingOf($)).not.toContain('Claude Fable (API)')
  const start = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'api', task: 'x' } as never)
  expect(String(start.result)).toContain('api is not installed')
  expect(runs).toEqual([])
})

test('api launches Node with a runtime Keychain lookup and a separate prompt argument', async ($, on) => {
  const { runs } = await bootPro($, on, () => ({ lines: [PRO_RESULT] }), PRO_MODELS, () => true)
  const task = 'Read dato.txt and explain "$HOME"'
  const start = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'api', write: false, effort: 'xhigh', task } as never)
  expect(String(start.result)).toContain('Started Claude API agent "api-1" (id api-1, model claude-sonnet-5-5, effort xhigh)')
  await settle()
  expect(runs[0]).toEqual([
    '/bin/zsh', '-lc', 'exec "$0" "$@"', '/bin/sh', '-c', API_SCRIPT, 'node',
    '--input-type=module', '-e', expect.any(String), '--',
    expect.stringContaining(task), 'claude-sonnet-5-5', 'xhigh', 'false',
  ])
  expect(runs[0]?.[9]).not.toContain(task)
})

test('the api command passes write and effort to the runner for tool restrictions and ultra mapping', async ($, on) => {
  const { runs } = await bootPro($, on, () => ({ lines: [PRO_RESULT] }), PRO_MODELS, () => true)
  for (const write of [false, true]) {
    await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'api', write, effort: 'ultra', task: 'x' } as never)
  }
  await settle()
  expect(runs.map(argv => argv.slice(-3))).toEqual([
    ['claude-sonnet-5-5', 'ultra', 'false'],
    ['claude-sonnet-5-5', 'ultra', 'true'],
  ])
  const runner = runs[0]?.[9]
  expect(runs[1]?.[9]).toBe(runner)
  expect(runner).toContain('const [prompt, model, effort, write] = process.argv.slice(1)')
  expect(runner).toContain("effort: effort === 'ultra' ? 'max' : effort || undefined")
  expect(runner).toContain("...(write === 'false' ? { disallowedTools: ['Edit', 'Write', 'NotebookEdit'] } : {})")
  expect(runner).toContain('query({ prompt, options })')
})

test('api adds concurrent run costs in the store, shows monthly spend and starts a new total next month', async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(resolve => (release = resolve))
  const { clock, kv } = await bootPro($, on, (_command, argv) => ({
    lines: [PRO_INIT],
    gate,
    after: [{ ...PRO_RESULT, total_cost_usd: argv.at(-3) === 'claude-haiku-5-5' ? 0.23 : 1 }],
  }), PRO_MODELS, () => true, Date.parse('2026-12-31T23:59:00Z'))
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'api', model: 'claude-haiku-5-5', task: 'x' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'api', task: 'y' } as never)
  release()
  await settle()
  expect(kv.get('apiSpend')).toEqual({ month: '2026-12', usd: 1.23 })
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /\$1\.23 spent this month on the Anthropic API key/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^▸ Claude API ·/ })).toBeDefined()
  await ui.unmount()
  expect(await routingOf($)).toContain('- api: $1.23 spent this month on the Anthropic API key (counted by the mod)')

  await clock.advance(120_000)
  expect(await routingOf($)).toContain('- api: $0.00 spent this month')
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'api', task: 'z' } as never)
  await settle()
  expect(kv.get('apiSpend')).toEqual({ month: '2027-01', usd: 1 })
})

for (const [message, kind] of [
  ['Credit balance is too low', 'credits'],
  ['invalid x-api-key', 'refused'],
  ['HTTP 401', 'refused'],
]) {
  test(`api refusal "${message}" blocks only api as ${kind}`, async ($, on) => {
    const { runs, kv } = await bootPro($, on, argv => argv.includes('.claude-api')
      ? { lines: [{ ...PRO_RESULT, result: message, is_error: true }], code: 1 }
      : { lines: [PRO_RESULT] }, PRO_MODELS, () => true)
    await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'api', task: 'x' } as never)
    await settle()
    expect(kv.get('blocked')).toEqual({ api: expect.objectContaining({ kind, reason: message }) })
    const again = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'api', model: 'claude-haiku-5-5', task: 'x' } as never)
    expect(String(again.result)).toContain('api is refusing this account right now')
    const pro = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'pro', task: 'x' } as never)
    expect(String(pro.result)).toContain('Started Claude Pro')
    await settle()
    expect(runs).toHaveLength(2)
  })
}

// --- agy2: the Antigravity CLI on a second Google account (HOME=~/.agy2) ------------------------------------
const AGY2_CHECK = '[ -d "$HOME/.agy2" ] && HOME="$HOME/.agy2" AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy models'
const AGY_SIGN_IN = 'Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n'
const AGY2_HOME = ['/bin/sh', '-c', 'HOME="$HOME/.agy2" AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 exec "$0" "$@"', 'agy']
const AGY_OK = [{ event: 'init', init: { model: 'gemini-4-hydrogen-high' } }, { event: 'result', result: { status: 'SUCCESS', response: 'Wrote docs/survey.md' } }]
const AGY2_MODELS = [
  { provider: 'agy2', id: 'gemini-4-hydrogen-high', name: 'Hydrogen H', window: 1_000_000, efforts: [] },
  { provider: 'agy2', id: 'claude-sonnet-5-5', name: 'Sonnet', window: 200_000, efforts: ['low', 'medium', 'high'] },
]
const AGY_MODEL = { provider: 'agy', id: 'gemini-4-hydrogen-high', name: 'Hydrogen H', window: 1_000_000, efforts: [] }

test('the agy2 models are read with HOME=~/.agy2 and listed only while that account is signed in', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: PRO_NOW })
  mock.store(on)
  let state: 'out-1' | 'out-0' | 'in' = 'out-1'
  const checks: string[] = []
  on('process.run', (_$, e) => {
    const cmd = e.argv.join(' ')
    const second = cmd.includes('.agy2') && cmd.includes('agy models')
    if (second) checks.push(cmd)
    // Signed out, agy models only says so: with exit 1 or with exit 0. The first account answers with its own list.
    const stdout = second ? (state === 'in' ? 'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\nclaude-sonnet-5-5\tClaude Sonnet 5.5\n' : AGY_SIGN_IN) : cmd.includes('agy models') ? 'gemini-4-argon-low\tGemini 4 Argon\n' : ''
    return { value: { exitCode: second ? (state === 'out-1' ? 1 : 0) : stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  expect(checks[0]).toContain(AGY2_CHECK)
  expect(await routingOf($)).toContain('- agy2: not installed or not signed in on this machine; do not use it.')
  const none = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', task: 'x' } as never)
  expect(String(none.result)).toContain('agy2 is not installed')

  state = 'out-0'
  await $.tool.call({ tool: 'mcp__orchestra__delegate', action: 'probe', provider: 'agy2' } as never).catch(() => {})
  expect(await routingOf($)).toContain('- agy2: not installed or not signed in on this machine; do not use it.')

  state = 'in'
  await $.tool.call({ tool: 'mcp__orchestra__delegate', action: 'probe', provider: 'agy2' } as never).catch(() => {})
  const text = await routingOf($)
  expect(text).toMatch(/- agy: gemini-4-argon-low \(1000k[^\n]*\n- agy2: gemini-4-hydrogen-high \(1000k[^\n]*claude-sonnet-5-5 \(200k; effort low\|medium\|high/)
  expect(text).toContain('agy2:gemini-4-hydrogen-high')
  const wrong = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'gemini-4-argon-low', task: 'x' } as never)
  expect(String(wrong.result)).toContain('agy2 has no model "gemini-4-argon-low". Available: gemini-4-hydrogen-high, claude-sonnet-5-5.')
})

test('a probe that sees an agy2 model answer again lifts the agy2 blocks and leaves the first account blocked', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: PRO_NOW })
  const hold = (reason: string) => ({ reason, until: PRO_NOW + 72 * 3_600_000, kind: 'refused', at: PRO_NOW - 3_600_000 })
  const blocked = {
    agy2: hold('auth_error: sign in again to use Antigravity'),
    'agy2:gemini-4-hydrogen-high': hold('Your AI credits balance is too low to continue.'),
    agy: hold('auth_error: sign in again to use Antigravity'),
    'agy:gemini-4-hydrogen-high': hold('Your AI credits balance is too low to continue.'),
  }
  // The store is read back below, so this test keeps its own instead of mock.store.
  const kv = new Map<string, unknown>([['blocked', blocked]])
  on('store.get', (_$, e) => ({ value: kv.get(e.key) }) as never)
  on('store.set', (_$, e) => (kv.set(e.key, e.value), { value: undefined }) as never)
  on('process.run', (_$, e) => {
    const cmd = e.argv.join(' ')
    const stdout = cmd.includes('--model')
      ? `${AGY_OK.map(l => JSON.stringify(l)).join('\n')}\n`
      : cmd.includes('agy models')
        ? 'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\n'
        : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  const probed = await $.tool.call({ tool: 'mcp__orchestra__delegate', action: 'probe', provider: 'agy2' } as never)
  expect(String(probed.result)).toContain('ok      agy2:gemini-4-hydrogen-high')
  // Only the account that answered is freed; the first account's blocks stay.
  expect(Object.keys((kv.get('blocked') as Record<string, unknown>) ?? {}).sort()).toEqual(['agy', 'agy:gemini-4-hydrogen-high'])
})

test('an agy2 task runs the agy argv under HOME=~/.agy2, with the prompt as an argument and the model and effort as for agy', async ($, on) => {
  const { runs } = await bootPro($, on, () => ({ lines: AGY_OK }), [...AGY2_MODELS, AGY_MODEL])
  const started = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'gemini-4-hydrogen-high', label: 'second', task: 'Survey the repo; echo "$(rm -rf x)"' } as never)
  expect(String(started.result)).toContain('Started Gemini (AGY 2) agent "second" (id agy2-1, model gemini-4-hydrogen-high, effort high)')
  await settle()
  // viaShell wraps the shell script: zsh -lc 'exec "$0" "$@"' /bin/sh -c <script> agy ...
  const argv = runs[0] ?? []
  expect(argv.slice(0, 3)).toEqual(['/bin/zsh', '-lc', 'exec "$0" "$@"'])
  expect(argv.slice(3, 7)).toEqual(AGY2_HOME)
  expect(argv[7]).toBe('-p')
  expect(argv[8]).toContain('Survey the repo; echo "$(rm -rf x)"')
  expect(argv[5]).not.toContain('Survey')
  // Like agy, it writes its own report file.
  expect(argv[8]).toContain('Write your complete report to')
  // The effort sits in a Gemini id, so there is no --effort; the others take one.
  expect(argv.slice(9)).toEqual(['--output-format', 'stream-json', '--mode', 'accept-edits', '--sandbox', '--dangerously-skip-permissions', '--model', 'gemini-4-hydrogen-high'])

  const withEffort = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'claude-sonnet-5-5', effort: 'medium', label: 'second-b', task: 'Read' } as never)
  expect(String(withEffort.result)).toContain('effort medium')
  await settle()
  expect((runs[1] ?? []).slice(3, 7)).toEqual(AGY2_HOME)
  expect((runs[1] ?? []).slice(-4)).toEqual(['--model', 'claude-sonnet-5-5', '--effort', 'medium'])

  // The first account keeps the plain agy argv.
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'gemini-4-hydrogen-high', label: 'first', task: 'Read' } as never)
  await settle()
  expect((runs[2] ?? []).slice(0, 5)).toEqual(['/bin/zsh', '-lc', 'exec "$0" "$@"', 'agy', '-p'])

  // An effort asked with a model that already carries its effort in the id is dropped, as for agy: no --effort, the id's effort is reported.
  const inId = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'gemini-4-hydrogen-high', effort: 'low', label: 'second-c', task: 'Read' } as never)
  expect(String(inId.result)).toContain('effort high')
  await settle()
  const dropped = runs[3] ?? []
  expect(dropped.slice(3, 7)).toEqual(AGY2_HOME)
  expect(dropped).not.toContain('--effort')
  expect(dropped.slice(-2)).toEqual(['--model', 'gemini-4-hydrogen-high'])
})

test('a Gemini id ending in -xhigh carries its effort: no --effort for agy or agy2, and the started message shows xhigh', async ($, on) => {
  const xhigh = (provider: string) => ({ provider, id: 'gemini-4-hydrogen-xhigh', name: 'Hydrogen X', window: 1_000_000, efforts: [] })
  const { runs } = await bootPro($, on, () => ({ lines: AGY_OK }), [xhigh('agy'), xhigh('agy2')])
  for (const provider of ['agy', 'agy2']) {
    const started = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider, model: 'gemini-4-hydrogen-xhigh', effort: 'low', label: `${provider}-x`, task: 'Read' } as never)
    expect(String(started.result)).toContain('effort xhigh')
    await settle()
    const argv = runs[runs.length - 1] ?? []
    expect(argv).not.toContain('--effort')
    expect(argv.slice(-2)).toEqual(['--model', 'gemini-4-hydrogen-xhigh'])
  }
})

test('an agy2 run streams into the pane under Gemini (AGY 2), next to Gemini (AGY), and its answer reaches the board', async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(resolve => (release = resolve))
  const step = { conversation_id: 'c', step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { parameters: { TargetFile: '/p/docs/survey.md' } } }
  await bootPro($, on, () => ({ lines: [AGY_OK[0]!, { event: 'step_update', step_update: step }], gate, after: [AGY_OK[1]!] }), [...AGY2_MODELS, AGY_MODEL, { ...AGY_MODEL, id: 'claude-sonnet-5-5', window: 200_000 }])
  // No model named: agy2 gets agy's 1M window by default; the first account runs a 200k model.
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', label: 'second', task: 'Survey' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'claude-sonnet-5-5', label: 'first', task: 'Read' } as never)
  await settle(20)

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  // The header counts follow PROVIDER_ORDER: agy2 right after agy.
  expect(await ui.find({ type: 'Text', text: /2 running · Gemini \(AGY\) 1 · Gemini \(AGY 2\) 1/ })).toBeDefined()
  // Both folds open on their own titles: "Gemini (AGY)" does not match "Gemini (AGY 2)".
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /^▾ Gemini \(AGY\) /})).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^▾ Gemini \(AGY 2\) / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /● second/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /write_to_file docs\/survey\.md/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1000k/ })).toBeDefined()
  await ui.unmount()

  release()
  await settle()
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)).result)
  expect(board).toContain('second → orchestrator: Report:')
  expect(board).toContain('Wrote docs/survey.md')
})

const AGY_ROOM = AGY_USAGE.replace('Gemini 4 Argon Weekly Limit [ ░░░░░░░░░░ ] 0.00%', 'Gemini 4 Argon Weekly Limit [ █████░░░░░ ] 50.00%').replace('AI: Out of credits', 'AI: Enabled')

test('agy2 /usage fills its own Quotas card, and a used-up group blocks only the agy2 models in it', async ($, on) => {
  memoryFs(on)
  const start = new Date(2099, 10, 18, 2, 0).getTime()
  mock.clock(on, { now: start })
  const both = (provider: string) => [
    { provider, id: 'gemini-4-argon-low', name: 'Argon', window: 1_000_000, efforts: [] },
    { provider, id: 'gemini-4-hydrogen-high', name: 'Hydrogen', window: 1_000_000, efforts: [] },
    { provider, id: 'claude-opus-5-5-high', name: 'Opus', window: 200_000, efforts: [] },
  ]
  // The store is read back at the end, so this test keeps its own instead of mock.store.
  const kv = new Map<string, unknown>([
    // The first account has one Argon model the second lacks: an agy2 group must not reach it.
    ['catalog', [...both('agy'), { provider: 'agy', id: 'gemini-4-argon-high', name: 'Argon H', window: 1_000_000, efforts: [] }, ...both('agy2')]],
    // An earlier failed run left agy2's Hydrogen out of credits; its group has room, so the agy2 reading lifts it.
    ['blocked', { 'agy2:gemini-4-hydrogen-high': { reason: 'Your AI credits balance is too low to continue.', until: start + 72 * 3_600_000, kind: 'credits', at: start - 3_600_000 } }],
  ])
  on('store.get', (_$, e) => ({ value: kv.get(e.key) }) as never)
  on('store.set', (_$, e) => (kv.set(e.key, e.value), { value: undefined }) as never)
  const runs: { argv: string; stdin?: string }[] = []
  on('process.run', (_$, e) => {
    const argv = e.argv.join(' ')
    runs.push({ argv, stdin: e.init?.stdin })
    const pty = argv.includes('python3 -I -')
    // agy2 reads the screen of its own HOME: Argon used up there, with room on the first account.
    const stdout = pty && argv.includes('.agy2') ? AGY_USAGE : pty && argv.endsWith('agy') ? AGY_ROOM : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: `${JSON.stringify(AGY_OK[1])}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await new Promise(resolve => setTimeout(resolve, 30))

  // The usage screen runs in a pseudo-terminal from the home folder, agy under the account's HOME.
  const second = runs.find(r => r.argv.includes('.agy2') && r.argv.includes('python3 -I -'))
  expect(second?.argv).toContain('cd ~')
  expect(second?.argv).toContain('/bin/sh -c HOME="$HOME/.agy2" AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 exec agy')
  expect(second?.argv).toContain('/usage')
  expect(second?.stdin).toContain('pty.fork()')

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /Gemini \(AGY 2\).*AI credits: out of credits/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Gemini \(AGY\) .*AI credits: enabled/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /gemini-4-argon-low: limited · until Tue 21:37/ })).toBeDefined()
  await ui.unmount()

  const argon2 = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'gemini-4-argon-low', task: 'x' } as never)
  expect(String(argon2.result)).toContain('Gemini 4 Argon: Week limit used up')
  expect(String(argon2.result)).toContain('Available: gemini-4-hydrogen-high, claude-opus-5-5-high')
  // Same model on the first account: still open.
  const argon1 = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'gemini-4-argon-low', label: 'argon1', task: 'x' } as never)
  expect(String(argon1.result)).toContain('Started Gemini (AGY) agent "argon1"')

  const text = await routingOf($)
  expect(text).toContain('- agy2 Gemini 4 Argon (Gemini 4 Argon): Week used up')
  expect(text).toContain('- agy2: AI credits: out of credits')
  expect(text).toContain('- agy: AI credits: enabled')
  expect(text).toContain('- agy Gemini 4 Argon (Gemini 4 Argon): Week 50%+ used')
  // The agy2 group blocks the agy2 ids it finds in agy2's own catalog: not the Argon id only the first account has, and not an agy key.
  const blocks = Object.keys((kv.get('blocked') as Record<string, unknown>) ?? {}).sort()
  expect(blocks).toEqual(['agy2:gemini-4-argon-low'])
  await settle()
})

test('an Antigravity account whose models all wait for a usage reset is not read again, while the other account is', async ($, on) => {
  memoryFs(on)
  const start = new Date(2099, 10, 18, 2, 0).getTime()
  mock.clock(on, { now: start })
  const ids = ['gemini-4-argon-low', 'gemini-4-hydrogen-high', 'claude-opus-5-5-high']
  const limit = { reason: 'Gemini 4 Argon: Week limit used up', until: start + 72 * 3_600_000, kind: 'limit', at: start - 3_600_000 }
  const kv = new Map<string, unknown>([
    ['catalog', ['agy', 'agy2'].flatMap(provider => ids.map(id => ({ provider, id, name: id, window: 1_000_000, efforts: [] })))],
    // Every agy2 model waits for its reset; a lapsed limit on agy does not count.
    ['blocked', { ...Object.fromEntries(ids.map(id => [`agy2:${id}`, limit])), 'agy:gemini-4-argon-low': { ...limit, until: start - 1 } }],
  ])
  on('store.get', (_$, e) => ({ value: kv.get(e.key) }) as never)
  on('store.set', (_$, e) => (kv.set(e.key, e.value), { value: undefined }) as never)
  const runs: string[] = []
  on('process.run', (_$, e) => {
    const argv = e.argv.join(' ')
    runs.push(argv)
    const stdout = argv.includes('python3 -I -') && argv.endsWith('agy') ? AGY_ROOM : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await new Promise(resolve => setTimeout(resolve, 30))

  const screens = runs.filter(argv => argv.includes('python3 -I -'))
  expect(screens.some(argv => argv.includes('.agy2'))).toBe(false)
  expect(screens.some(argv => argv.endsWith('agy'))).toBe(true)
  await settle()
})

test('an account-wide refusal on agy2 blocks agy2 alone, and a refused agy2 model retries on a Hydrogen of agy2', async ($, on) => {
  const { runs } = await bootPro(
    $,
    on,
    argv => {
      if (argv.includes('.agy2') && argv.includes('--model claude-sonnet-4-6')) return { lines: [{ event: 'error', error: { message: 'Your AI credits balance is too low to continue.' } }], code: 1 }
      if (argv.includes('.agy2') && argv.includes('--model gemini-4-hydrogen-low')) return { lines: [{ event: 'error', error: { message: 'auth_error: sign in again to use Antigravity' } }], code: 1 }
      return { lines: AGY_OK }
    },
    [
      { provider: 'agy2', id: 'gemini-3.8-flash-high', name: 'Flash', window: 1_000_000, efforts: [] },
      { provider: 'agy2', id: 'gemini-4-hydrogen-medium', name: 'Hydrogen M', window: 1_000_000, efforts: [] },
      { provider: 'agy2', id: 'gemini-4-hydrogen-high', name: 'Hydrogen H', window: 1_000_000, efforts: [] },
      { provider: 'agy2', id: 'gemini-4-hydrogen-low', name: 'Hydrogen L', window: 1_000_000, efforts: [] },
      { provider: 'agy2', id: 'claude-sonnet-4-6', name: 'Sonnet', window: 200_000, efforts: ['low'] },
      AGY_MODEL,
    ],
  )
  // A model the account refuses falls back like agy's: Flash is skipped, Hydrogen high comes before medium, still under HOME=~/.agy2.
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'claude-sonnet-4-6', label: 'sonnet', task: 'Read' } as never)
  await settle()
  expect(runs).toHaveLength(2)
  expect((runs[1] ?? []).slice(3, 7)).toEqual(AGY2_HOME)
  expect((runs[1] ?? []).join(' ')).toContain('--model gemini-4-hydrogen-high')
  const sonnet = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'claude-sonnet-4-6', task: 'x' } as never)
  expect(String(sonnet.result)).toContain('credits balance is too low')
  const high = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'gemini-4-hydrogen-high', label: 'high', task: 'x' } as never)
  expect(String(high.result)).toContain('Started Gemini (AGY 2) agent "high"')
  await settle()

  // A sign-in refusal covers the whole account: agy2 shuts, the first account does not.
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'gemini-4-hydrogen-low', label: 'low', task: 'x' } as never)
  await settle()
  const shut = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy2', model: 'gemini-4-hydrogen-high', task: 'x' } as never)
  expect(String(shut.result)).toContain('agy2 is refusing this account right now (auth_error: sign in again to use Antigravity)')
  const first = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'gemini-4-hydrogen-high', label: 'first', task: 'x' } as never)
  expect(String(first.result)).toContain('Started Gemini (AGY) agent "first"')
  await settle()
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /whole CLI: refused/ })).toBeDefined()
  await ui.unmount()
})

test('the routing prompt, the delegate tool and the agent brief name agy2 as a second quota of agy, and never pick Flash there', async ($, on) => {
  const { registered } = await bootPro($, on, () => ({ lines: [] }), [
    { provider: 'agy2', id: 'gemini-3.8-flash-high', name: 'Flash', window: 1_000_000, efforts: [] },
    ...AGY2_MODELS,
    AGY_MODEL,
  ])
  const text = await routingOf($)
  expect(text).toMatch(/- agy: reading and quick answers[^\n]*\n- agy2: a second Google account on the Antigravity CLI \(HOME=~\/\.agy2\): the same models as agy on that account's own quota\. Treat agy and agy2 as one pool: send the next task to whichever has more room, and spread volume across both\n- opencode: /)
  expect(text).toMatch(/- agy2: gemini-4-hydrogen-high[^\n]*\. The person ruled out, never pick: gemini-3\.8-flash-high\. Same rules as agy \(never Gemini 3\.8 Flash\); a second quota\./)
  expect(text).toMatch(/Tiers[\s\S]*agy2:gemini-4-hydrogen-high[\s\S]*Cost:/)
  expect(text.slice(text.indexOf('Tiers (provider:model):'), text.indexOf('Cost:'))).not.toContain('flash')
  expect(text).toContain("Cost: OpenCode is free; Copilot spends premium requests; Codex, agy, agy2, Kimi and pro spend their own plans; api spends Claude Console credits per token; Claude subagents spend this chat's limits.")
  expect(text).toContain('(agy2 the same, when listed), which run on the Antigravity quota')
  const delegate = registered.tools.find(t => t.name === 'delegate')
  expect(delegate?.description).toContain('"agy2" (a second Google account on Antigravity')
  expect(delegate?.inputSchema.properties.provider.enum).toContain('agy2')
  expect(delegate?.inputSchema.properties.review.enum).toContain('agy2')
  expect(registered.agents.map(a => String(a.prompt)).join('\n')).toContain('also on a second Google account: agy2')
})

test('the Quotas card tells that agy2 has no reading yet and where it will come from', async ($, on) => {
  await bootPro($, on, () => ({ lines: [] }), AGY2_MODELS)
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /no reading yet: agy \/usage runs in a hidden terminal under ~\/\.agy2/ })).toBeDefined()
  await ui.unmount()
})
