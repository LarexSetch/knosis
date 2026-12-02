import { Injectable, Logger } from '@nestjs/common';

export interface LlmConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  maxTokens: number;
  temperature: number;
  concurrency: number;
  repairAttempts: number;
}

export interface LlmJsonCallOptions {
  temperature?: number;
  maxTokens?: number;
  repairAttempts?: number;
}

export type LlmChatFn = (
  systemPrompt: string,
  userPrompt: string,
  options?: { temperature?: number; maxTokens?: number; useJsonMode?: boolean },
) => Promise<string>;

function stripTrailingCommas(input: string): string {
  let result = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];

    if (inString) {
      result += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) {
        j += 1;
      }
      if (j < input.length && (input[j] === '}' || input[j] === ']')) {
        continue;
      }
    }

    result += ch;
  }

  return result;
}

export function extractJsonCandidate(raw: string): string {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(withoutThinking);
  const candidate = (fencedMatch ? fencedMatch[1] : withoutThinking).trim();

  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

export function formatJsonErrorContext(candidate: string, error: Error): string {
  if (!candidate) {
    return '';
  }

  const lineColMatch = /\(line (\d+) column (\d+)\)/i.exec(error.message);
  const posMatch = /\bposition (\d+)\b/i.exec(error.message);

  let targetLine: number | null = null;
  let targetColumn: number | null = null;

  if (lineColMatch) {
    targetLine = Number(lineColMatch[1]);
    targetColumn = Number(lineColMatch[2]);
  } else if (posMatch) {
    const pos = Math.max(0, Math.min(candidate.length, Number(posMatch[1])));
    const prefix = candidate.slice(0, pos);
    const prefixLines = prefix.split('\n');
    targetLine = prefixLines.length;
    targetColumn = prefixLines[prefixLines.length - 1].length + 1;
  }

  if (!targetLine || !Number.isFinite(targetLine)) {
    return candidate.length > 400 ? `...${candidate.slice(-400)}` : candidate;
  }

  const lines = candidate.split('\n');
  const startIdx = Math.max(0, targetLine - 5);
  const endIdx = Math.min(lines.length, targetLine + 4);
  const snippet: string[] = [];

  for (let i = startIdx; i < endIdx; i += 1) {
    const lineNum = i + 1;
    const prefix = lineNum === targetLine ? `>> ${lineNum}` : `   ${lineNum}`;
    const rawLine = lines[i];

    if (lineNum === targetLine && targetColumn && rawLine.length > 260) {
      const colIdx = Math.max(0, Math.min(rawLine.length, targetColumn - 1));
      const winStart = Math.max(0, colIdx - 120);
      const winEnd = Math.min(rawLine.length, colIdx + 120);
      const leftEllipsis = winStart > 0 ? '...' : '';
      const rightEllipsis = winEnd < rawLine.length ? '...' : '';
      const excerpt = `${leftEllipsis}${rawLine.slice(winStart, winEnd)}${rightEllipsis}`;
      const caretOffset = prefix.length + 2 + leftEllipsis.length + (colIdx - winStart);
      snippet.push(`${prefix}: ${excerpt}`);
      snippet.push(`${' '.repeat(caretOffset)}^`);
    } else {
      const lineText = rawLine.length > 260 ? `${rawLine.slice(0, 260)}...` : rawLine;
      snippet.push(`${prefix}: ${lineText}`);
      if (lineNum === targetLine && targetColumn && targetColumn <= 260) {
        const pad = ' '.repeat(prefix.length + 2 + Math.max(0, targetColumn - 1));
        snippet.push(`${pad}^`);
      }
    }
  }

  return snippet.join('\n');
}

/**
 * Extracts and parses a JSON object from an LLM text response,
 * handling markdown code fences, surrounding prose, and trailing commas.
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
      const sliced = candidate.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(sliced) as T;
      } catch (sliceError) {
        const withoutTrailingCommas = stripTrailingCommas(sliced);
        if (withoutTrailingCommas !== sliced) {
          try {
            return JSON.parse(withoutTrailingCommas) as T;
          } catch {
            // Preserve the original JSON.parse error offsets for repair context
          }
        }
        throw sliceError;
      }
    }

    const withoutTrailingCommas = stripTrailingCommas(candidate);
    if (withoutTrailingCommas !== candidate) {
      try {
        return JSON.parse(withoutTrailingCommas) as T;
      } catch {
        // Fall through to generic parse error
      }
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
    const rawRepairAttempts = Number(process.env.LLM_JSON_REPAIR_ATTEMPTS ?? 3);
    this.config = {
      baseUrl: (process.env.LLM_BASE_URL ?? 'http://localhost:11434/v1').replace(/\/+$/, ''),
      model: process.env.LLM_MODEL ?? 'qwen2.5:14b-instruct',
      apiKey: process.env.LLM_API_KEY ?? 'local',
      timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 120000),
      maxTokens: Number(process.env.LLM_MAX_TOKENS ?? 2048),
      temperature: Number(process.env.LLM_TEMPERATURE ?? 0.1),
      concurrency: Math.max(1, Number(process.env.LLM_CONCURRENCY ?? 1)),
      repairAttempts: Number.isFinite(rawRepairAttempts)
        ? Math.max(0, Math.floor(rawRepairAttempts))
        : 3,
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
      const repairAttempts = Math.max(
        0,
        options.repairAttempts ?? this.config.repairAttempts,
      );
      const baseMaxTokens = options.maxTokens ?? this.config.maxTokens;
      const repairMaxTokens = Math.max(baseMaxTokens, 4096);

      let currentRaw = await this.invokeChat(systemPrompt, userPrompt, {
        ...options,
        maxTokens: baseMaxTokens,
        useJsonMode: true,
      });

      let lastError: Error;
      try {
        return parseLlmJson<T>(currentRaw);
      } catch (err) {
        lastError = err as Error;
      }

      for (let attempt = 1; attempt <= repairAttempts; attempt += 1) {
        this.logger.warn(
          `Invalid JSON from LLM (${lastError.message}); attempting repair pass ${attempt}/${repairAttempts}.`,
        );

        const candidate = extractJsonCandidate(currentRaw);
        const errorContext = formatJsonErrorContext(candidate, lastError);
        const repairUserPrompt = [
          'Fix the following malformed JSON and return ONLY valid, complete, compact JSON (no markdown fences, no comments, no trailing commas, properly escaped quotes).',
          `JSON parse error: ${lastError.message}`,
          errorContext ? `\nError location snippet:\n${errorContext}` : '',
          `\nMalformed JSON:\n${currentRaw}`,
        ]
          .filter(Boolean)
          .join('\n');

        const repaired = await this.invokeChat(
          'You repair malformed JSON. Return ONLY valid, complete, compact JSON matching the intended structure without explanations.',
          repairUserPrompt,
          { temperature: 0, maxTokens: repairMaxTokens, useJsonMode: true },
        );

        try {
          return parseLlmJson<T>(repaired);
        } catch (err) {
          lastError = err as Error;
          if (repaired.trim().length > 0) {
            currentRaw = repaired;
          }
        }
      }

      if (repairAttempts > 0) {
        this.logger.warn(
          `JSON repair cycle exhausted after ${repairAttempts} attempts (${lastError.message}); retrying fresh generation.`,
        );
        const regenerated = await this.invokeChat(
          `${systemPrompt}\n\nCRITICAL: Previous output produced invalid JSON (${lastError.message}). Return ONLY valid, complete, compact JSON on a single line without indentation, trailing commas, or unescaped quotes.`,
          userPrompt,
          { temperature: 0, maxTokens: repairMaxTokens, useJsonMode: true },
        );
        return parseLlmJson<T>(regenerated);
      }

      throw lastError;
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
      const url = `${this.config.baseUrl}/chat/completions`;
      this.logger.debug(`POST ${url} with body: ${JSON.stringify(body)}`);
      return await fetch(url, {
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
      choices?: Array<{ message?: { content?: string }; finish_reason?: string | null }>;
    };
    const choice = payload.choices?.[0];
    if (choice?.finish_reason === 'length') {
      this.logger.warn(
        'LLM output was truncated due to max_tokens limit (finish_reason=length); consider increasing LLM_MAX_TOKENS.',
      );
    }
    const content = choice?.message?.content;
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
