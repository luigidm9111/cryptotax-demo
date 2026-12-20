export const ASSISTANT_DISCLAIMER_IT: string
export const ASSISTANT_DISCLAIMER_EN: string
export const DEFAULT_SUGGESTIONS_IT: string[]

export type QueryAllFn = (sql: string, args?: unknown[]) => Promise<Record<string, unknown>[]>

export interface AssistantProvider {
  configured: boolean
  mode: 'llm' | 'local-demo'
  providerLabel: string
  baseUrl?: string
  apiKey?: string
  model?: string
}

export interface AssistantHistoryItem {
  role: 'user' | 'assistant'
  content: string
}

export function detectAssistantProvider(env?: Record<string, string | undefined>): AssistantProvider
export function collectAssistantContext(queryAll: QueryAllFn, userId: number, requestedYear?: number): Promise<any>
export function buildContextSummary(context: any): any
export function buildWelcomeMessage(context: any, provider: AssistantProvider): string
export function answerLocally(params: { message: string; context: any }): any
export function runTaxAssistant(params: {
  message: string
  history?: AssistantHistoryItem[]
  year?: number
  queryAll: QueryAllFn
  userId: number
  env?: Record<string, string | undefined>
  fetchImpl?: typeof globalThis.fetch
}): Promise<any>
