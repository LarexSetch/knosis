import { Injectable, Logger } from '@nestjs/common';
import { loadPrompt, type PromptName } from './thread.prompts';
import type { Concept, ConceptRelation } from './thread.types';

const API_URL = (process.env.DEEPSEEK_API_URL ?? 'https://api.deepseek.com').replace(/\/+$/, '');
const MODEL = process.env.DEEPSEEK_MODEL ?? 'deepseek-flash';
/** `enabled` (DeepSeek default) or `disabled`. */
const THINKING = process.env.DEEPSEEK_THINKING === 'disabled' ? 'disabled' : 'enabled';
/** Output budget incl. reasoning; DeepSeek's own default in thinking mode is 64K. */
const MAX_TOKENS = Number(process.env.DEEPSEEK_MAX_TOKENS ?? 32768);
/** DeepSeek may return blank `content` in JSON mode; such answers are retried this many times. */
const BLANK_RETRIES = 2;

type ReasoningEffort = 'low' | 'high' | 'max';

/** A concept the LLM returns: brand new (`previous` null) or a new version of a current concept. */
export interface ConceptVersionUpdate {
  name: string;
  description: string;
  previous: string | null;
  predicate: string | null;
}

/** Result of one conceptualize call: the concept graph update and the reply to the user. */
export interface ConceptUpdate {
  concepts: ConceptVersionUpdate[];
  relations: ConceptRelation[];
  reply: string;
}

interface ChatCompletionResponse {
  id?: string;
  model?: string;
  choices?: Array<{
    message?: { content?: string | null; reasoning_content?: string | null };
    finish_reason?: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

/** Max characters of request/response content written to the log (0 = no limit). */
const LOG_LIMIT = Number(process.env.THREAD_LLM_LOG_LIMIT ?? 0);

function clip(text: string): string {
  return LOG_LIMIT > 0 && text.length > LOG_LIMIT ? `${text.slice(0, LOG_LIMIT)}… (${text.length} chars)` : text;
}

/**
 * DeepSeek chat-completions calls (plain HTTP) used by the thread service: one call per user message
 * returns the concept graph update and the assistant's reply.
 */
@Injectable()
export class ThreadLlm {
  private readonly logger = new Logger(ThreadLlm.name);

  async conceptualize(
    message: string,
    concepts: Concept[],
    relations: ConceptRelation[],
  ): Promise<ConceptUpdate> {
    const content = [
      `<current_concepts>\n${JSON.stringify(concepts)}\n</current_concepts>`,
      `<current_relations>\n${JSON.stringify(relations)}\n</current_relations>`,
      `<new_message>\n${message}\n</new_message>`,
    ].join('\n\n');

    const result = await this.completeJson('conceptualize', content, 'high');
    return {
      concepts: this.arrayOf(result.concepts)
        .filter((item) => typeof item?.name === 'string' && typeof item?.description === 'string')
        .map((item) => ({
          name: item.name,
          description: item.description,
          previous: typeof item.previous === 'string' && item.previous.trim() ? item.previous : null,
          predicate: typeof item.predicate === 'string' && item.predicate.trim() ? item.predicate : null,
        })),
      relations: this.arrayOf(result.relations).filter(
        (item): item is ConceptRelation =>
          typeof item?.source === 'string' && typeof item?.predicate === 'string' && typeof item?.target === 'string',
      ),
      reply: typeof result.reply === 'string' ? result.reply.trim() : '',
    };
  }

  /**
   * One chat-completions call in JSON mode (https://api-docs.deepseek.com/guides/json_mode).
   * The prompt file is sent as the `system` message; `content` holds only the final answer,
   * the reasoning of thinking mode comes separately in `reasoning_content`.
   */
  private async completeJson(
    prompt: PromptName,
    user: string,
    effort: ReasoningEffort,
  ): Promise<Record<string, unknown>> {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error('DEEPSEEK_API_KEY is not set');
    }
    const system = await loadPrompt(prompt);
    const body = {
      model: MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: { type: 'json_object' },
      thinking: { type: THINKING },
      ...(THINKING === 'enabled' ? { reasoning_effort: effort } : {}),
      max_tokens: MAX_TOKENS,
      stream: false,
    };

    this.logger.log(
      `DeepSeek request [${prompt}] POST ${API_URL}/chat/completions model=${MODEL} ` +
        `thinking=${THINKING}${THINKING === 'enabled' ? ` reasoning_effort=${effort}` : ''} max_tokens=${MAX_TOKENS}\n` +
        `--- system (${prompt}.md) ---\n${clip(system)}\n--- user ---\n${clip(user)}`,
    );

    for (let attempt = 0; ; attempt++) {
      const startedAt = Date.now();
      let response: Response;
      try {
        response = await fetch(`${API_URL}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(300_000),
        });
      } catch (error) {
        this.logger.error(`DeepSeek request [${prompt}] failed after ${Date.now() - startedAt} ms: ${String(error)}`);
        throw error;
      }

      if (!response.ok) {
        const details = await response.text();
        this.logger.error(
          `DeepSeek response [${prompt}] ${response.status} ${response.statusText} after ${Date.now() - startedAt} ms\n${clip(details)}`,
        );
        throw new Error(`DeepSeek request failed (${response.status} ${response.statusText})${details ? `: ${details}` : ''}`);
      }

      const data = (await response.json()) as ChatCompletionResponse;
      const choice = data.choices?.[0];
      const content = choice?.message?.content ?? '';
      const reasoning = choice?.message?.reasoning_content;
      const usage = data.usage;
      this.logger.log(
        `DeepSeek response [${prompt}] ${response.status} after ${Date.now() - startedAt} ms, ` +
          `id=${data.id ?? '-'} model=${data.model ?? '-'} finish_reason=${choice?.finish_reason ?? '-'} ` +
          `tokens: prompt=${usage?.prompt_tokens ?? '-'} completion=${usage?.completion_tokens ?? '-'} total=${usage?.total_tokens ?? '-'}\n` +
          (reasoning ? `--- reasoning ---\n${clip(reasoning)}\n` : '') +
          `--- content ---\n${clip(content.trim() ? content : '<blank>')}`,
      );

      if (choice?.finish_reason === 'length') {
        throw new Error(`DeepSeek output was cut off by max_tokens (${MAX_TOKENS})`);
      }
      if (!content.trim()) {
        // Documented JSON-mode behaviour: content can come back blank even with finish_reason "stop".
        if (attempt < BLANK_RETRIES) {
          this.logger.warn(`DeepSeek returned blank content [${prompt}], retrying (${attempt + 1}/${BLANK_RETRIES})`);
          continue;
        }
        throw new Error('DeepSeek returned an empty response');
      }

      const parsed: unknown = JSON.parse(content);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('DeepSeek response is not a JSON object');
      }
      return parsed as Record<string, unknown>;
    }
  }

  private arrayOf(value: unknown): any[] {
    return Array.isArray(value) ? value : [];
  }
}
