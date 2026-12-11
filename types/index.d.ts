export type WorkKind = 'create' | 'change' | 'verify' | 'research' | 'decision' | 'issue'

export type SummaryItem = {
  kind: WorkKind
  text: string
  target: string
}

export type FlowItem = {
  key: string
  target: string
  kind: 'assistant' | 'tool'
  label: string
  done?: boolean
  isError?: boolean
  tool?: string
  detail?: string
  result?: string
}

export type FlowTurn = {
  key: string
  target: string
  prompt: string
  items: FlowItem[]
  facts?: string
  summary?: SummaryItem[]
  summaryOf?: string
}

export type DetailView = {
  title: string
  body: string
  index: number
}

export type Taste = {
  clicks: Partial<Record<WorkKind, number>>
  paths: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'session-flow': {
      turns: Shaped<FlowTurn[]>
      active: Shaped<string>
      status: Shaped<string>
      detail: Shaped<DetailView>
      mode: Shaped<string>
    }
  }
}
