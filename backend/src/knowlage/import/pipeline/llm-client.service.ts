import { Injectable, Logger } from '@nestjs/common';

export interface LlmConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  maxTokens: number;
  temperature: number;
  concurrency: number;
}

export interface LlmJsonCallOptions {
  temperature?: number;
  maxTokens?: number;
}

export type LlmChatFn = (
  systemPrompt: string,
  userPrompt: string,
  options?: { temperature?: number; maxTokens?: number; useJsonMode?: boolean },
) => Promise<string>;

/**
 * Extracts and parses a JSON object from an LLM text response,
 * handling markdown code fences and surrounding prose.
 */
export function parseLlmJson<T = unknown>(raw: string): T {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(withoutThinking);
  const candidate = (fencedMatch ? fencedMatch[1] : withoutThinking).trim();

  try {
    return JSON.parse(candidate) as T;
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error('Failed to parse valid JSON from LLM response');
  }
}

/**
 * OpenAI-compatible HTTP client for local LLM inference (vLLM / llama.cpp / Ollama on ROCm).
 * Enforces bounded concurrency so 16 GB VRAM (RX 6900 XT) KV-cache is never oversubscribed.
 */
@Injectable()
export class LlmClientService {
  private readonly logger = new Logger(LlmClientService.name);
  private readonly config: LlmConfig;
  private activeRequests = 0;
  private readonly waiters: Array<() => void> = [];
  private chatOverride?: LlmChatFn;

  constructor() {
    this.config = {
      baseUrl: (process.env.LLM_BASE_URL ?? 'http://localhost:11434/v1').replace(/\/+$/, ''),
      model: process.env.LLM_MODEL ?? 'qwen2.5:14b-instruct',
      apiKey: process.env.LLM_API_KEY ?? 'local',
      timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 120000),
      maxTokens: Number(process.env.LLM_MAX_TOKENS ?? 2048),
      temperature: Number(process.env.LLM_TEMPERATURE ?? 0.1),
      concurrency: Math.max(1, Number(process.env.LLM_CONCURRENCY ?? 1)),
    };
  }

  /**
   * Allows tests to inject a deterministic mock chat completion handler.
   */
  setChatOverride(fn?: LlmChatFn): void {
    this.chatOverride = fn;
  }

  async completeJson<T>(
    systemPrompt: string,
    userPrompt: string,
    options: LlmJsonCallOptions = {},
  ): Promise<T> {
    return this.withPermit(async () => {
      const raw = await this.invokeChat(systemPrompt, userPrompt, {
        ...options,
        useJsonMode: true,
      });

      try {
        return parseLlmJson<T>(raw);
      } catch (firstError) {
        this.logger.warn(
          `Invalid JSON from LLM (${(firstError as Error).message}); attempting repair pass.`,
        );
        const repaired = await this.invokeChat(
          'You repair malformed JSON. Return ONLY valid JSON matching the intended structure without explanations.',
          `Fix the following malformed JSON and return only valid JSON:\n\n${raw}`,
          { temperature: 0, maxTokens: options.maxTokens ?? this.config.maxTokens, useJsonMode: true },
        );
        return parseLlmJson<T>(repaired);
      }
    });
  }

  private async invokeChat(
    systemPrompt: string,
    userPrompt: string,
    options: { temperature?: number; maxTokens?: number; useJsonMode?: boolean },
  ): Promise<string> {
    if (this.chatOverride) {
      return this.chatOverride(systemPrompt, userPrompt, options);
    }

    const body: Record<string, unknown> = {
      model: this.config.model,
      temperature: options.temperature ?? this.config.temperature,
      max_tokens: options.maxTokens ?? this.config.maxTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };

    if (options.useJsonMode !== false) {
      body.response_format = { type: 'json_object' };
    }

    const response = await this.postChatCompletions(body);
    if (!response.ok && options.useJsonMode !== false && response.status === 400) {
      // Some OpenAI-compatible servers reject response_format; retry without it.
      delete body.response_format;
      const fallbackResponse = await this.postChatCompletions(body);
      if (!fallbackResponse.ok) {
        const errText = await fallbackResponse.text();
        throw new Error(`LLM HTTP ${fallbackResponse.status}: ${errText}`);
      }
      return this.readContent(fallbackResponse);
    }

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`LLM HTTP ${response.status}: ${errText}`);
    }

    return this.readContent(response);
  }

  private async postChatCompletions(body: Record<string, unknown>): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      return await fetch(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async readContent(response: Response): Promise<string> {
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('LLM response did not contain choices[0].message.content');
    }
    return content;
  }

  private async withPermit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeRequests >= this.config.concurrency) {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }

    this.activeRequests += 1;
    try {
      return await fn();
    } finally {
      this.activeRequests -= 1;
      const next = this.waiters.shift();
      if (next) {
        next();
      }
    }
  }
}
