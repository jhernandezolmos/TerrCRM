export type Role = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: Role;
  content: string;
  toolCallId?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  maxTokens?: number;
  temperature?: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ChatResponse {
  content: string;
  toolCalls: { id: string; name: string; arguments: string }[];
  usage: Usage;
  finishReason: string;
}

/** Backends (HANDOVER-aws §5.4). `custom` is a workspace's own endpoint (D48). All but mock speak OpenAI-compatible Chat Completions. */
export type BackendId = "mock" | "ollama" | "bedrock" | "mistral-eu" | "qwen" | "custom";

export interface LlmProvider {
  readonly backend: BackendId;
  /** true when the call costs money (enforce token budgets BEFORE calling). */
  readonly paid: boolean;
  chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse>;
}
