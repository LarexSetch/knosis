import { Injectable } from '@nestjs/common';
import type { DocumentChunk } from './pipeline.types';

export interface ChunkerOptions {
  targetTokens?: number;
  maxTokens?: number;
  overlapTokens?: number;
}

interface Segment {
  text: string;
  headingPath: string[];
  charStart: number;
  charEnd: number;
  tokens: number;
}

const DEFAULT_TARGET_TOKENS = 1300;
const DEFAULT_MAX_TOKENS = 1500;
const DEFAULT_OVERLAP_TOKENS = 250;

/**
 * Estimates BPE token count for mixed Cyrillic/Latin text (calibrated for Qwen 2.5).
 */
export function estimateTokens(text: string): number {
  if (!text) {
    return 0;
  }

  let cyrillic = 0;
  let spaces = 0;
  let other = 0;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 0x0400 && code <= 0x04ff) || (code >= 0x0500 && code <= 0x052f)) {
      cyrillic += 1;
    } else if (code === 32 || code === 10 || code === 13 || code === 9) {
      spaces += 1;
    } else {
      other += 1;
    }
  }

  return Math.max(1, Math.ceil(cyrillic / 2.2 + other / 3.8 + spaces / 5));
}

/**
 * Splits large documents (~100k tokens) into semantic chunks of 1200–1500 tokens
 * with 250–300 token overlap to preserve coreference across chunk boundaries.
 */
@Injectable()
export class DocumentChunkerService {
  chunk(document: string, options: ChunkerOptions = {}): DocumentChunk[] {
    const trimmed = document.trim();
    if (!trimmed) {
      return [];
    }

    const targetTokens = options.targetTokens ?? DEFAULT_TARGET_TOKENS;
    const maxTokens = Math.max(targetTokens, options.maxTokens ?? DEFAULT_MAX_TOKENS);
    const overlapTokens = Math.min(
      options.overlapTokens ?? DEFAULT_OVERLAP_TOKENS,
      Math.floor(targetTokens * 0.5),
    );

    const segments = this.splitIntoSemanticSegments(document, maxTokens);
    if (segments.length === 0) {
      return [];
    }

    const chunks: DocumentChunk[] = [];
    let cursor = 0;

    while (cursor < segments.length) {
      const selected: Segment[] = [];
      let totalTokens = 0;
      let idx = cursor;

      while (idx < segments.length) {
        const seg = segments[idx];
        const wouldExceedTarget = selected.length > 0 && totalTokens + seg.tokens > targetTokens;
        const wouldExceedMax = selected.length > 0 && totalTokens + seg.tokens > maxTokens;

        if (wouldExceedMax || (wouldExceedTarget && totalTokens >= targetTokens * 0.8)) {
          break;
        }

        selected.push(seg);
        totalTokens += seg.tokens;
        idx += 1;
      }

      if (selected.length === 0) {
        selected.push(segments[cursor]);
        idx = cursor + 1;
      }

      const text = selected.map((s) => s.text).join('\n\n').trim();
      const first = selected[0];
      const last = selected[selected.length - 1];

      chunks.push({
        index: chunks.length,
        text,
        tokenCount: estimateTokens(text),
        headingPath: first.headingPath,
        charStart: first.charStart,
        charEnd: last.charEnd,
      });

      if (idx >= segments.length) {
        break;
      }

      // Compute overlap start index moving backward from `idx - 1`
      let overlapAccum = 0;
      let nextCursor = idx;
      for (let back = idx - 1; back > cursor; back -= 1) {
        if (overlapAccum + segments[back].tokens > overlapTokens && overlapAccum > 0) {
          break;
        }
        overlapAccum += segments[back].tokens;
        nextCursor = back;
        if (overlapAccum >= overlapTokens) {
          break;
        }
      }

      // Ensure forward progress
      cursor = nextCursor <= cursor ? idx : nextCursor;
    }

    return chunks;
  }

  private splitIntoSemanticSegments(document: string, maxTokens: number): Segment[] {
    const rawBlocks = this.extractParagraphBlocks(document);
    const segments: Segment[] = [];
    const headingStack: Array<{ level: number; title: string }> = [];

    for (const block of rawBlocks) {
      const headingMatch = /^(#{1,6})\s+(.+)$/.exec(block.text.trim());
      if (headingMatch) {
        const level = headingMatch[1].length;
        const title = headingMatch[2].trim();
        while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
          headingStack.pop();
        }
        headingStack.push({ level, title });
      }

      const headingPath = headingStack.map((h) => h.title);
      const blockTokens = estimateTokens(block.text);

      if (blockTokens <= maxTokens) {
        segments.push({
          text: block.text,
          headingPath,
          charStart: block.charStart,
          charEnd: block.charEnd,
          tokens: blockTokens,
        });
        continue;
      }

      // Split oversized paragraph into sentences or word spans
      const subParts = this.splitOversizedBlock(block.text, block.charStart, maxTokens);
      for (const part of subParts) {
        segments.push({
          text: part.text,
          headingPath,
          charStart: part.charStart,
          charEnd: part.charEnd,
          tokens: estimateTokens(part.text),
        });
      }
    }

    return segments;
  }

  private extractParagraphBlocks(
    document: string,
  ): Array<{ text: string; charStart: number; charEnd: number }> {
    const blocks: Array<{ text: string; charStart: number; charEnd: number }> = [];
    const separator = /\r?\n\s*\r?\n/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = separator.exec(document)) !== null) {
      const slice = document.slice(lastIndex, match.index);
      const trimmed = slice.trim();
      if (trimmed) {
        const leadingWs = slice.length - slice.trimStart().length;
        const charStart = lastIndex + leadingWs;
        blocks.push({
          text: trimmed,
          charStart,
          charEnd: charStart + trimmed.length,
        });
      }
      lastIndex = match.index + match[0].length;
    }

    const tail = document.slice(lastIndex);
    const tailTrimmed = tail.trim();
    if (tailTrimmed) {
      const leadingWs = tail.length - tail.trimStart().length;
      const charStart = lastIndex + leadingWs;
      blocks.push({
        text: tailTrimmed,
        charStart,
        charEnd: charStart + tailTrimmed.length,
      });
    }

    return blocks;
  }

  private splitOversizedBlock(
    text: string,
    baseOffset: number,
    maxTokens: number,
  ): Array<{ text: string; charStart: number; charEnd: number }> {
    const sentences = text.split(/(?<=[.!?…])\s+/);
    if (sentences.length > 1) {
      const parts: Array<{ text: string; charStart: number; charEnd: number }> = [];
      let current = '';
      let currentStart = baseOffset;
      let offsetCursor = 0;

      for (const sentence of sentences) {
        const pos = text.indexOf(sentence, offsetCursor);
        const sentenceStart = baseOffset + (pos >= 0 ? pos : offsetCursor);
        offsetCursor = (pos >= 0 ? pos : offsetCursor) + sentence.length;

        if (estimateTokens(sentence) > maxTokens) {
          if (current) {
            parts.push({
              text: current,
              charStart: currentStart,
              charEnd: currentStart + current.length,
            });
            current = '';
          }
          parts.push(...this.splitByWords(sentence, sentenceStart, maxTokens));
          currentStart = baseOffset + offsetCursor;
          continue;
        }

        const candidate = current ? `${current} ${sentence}` : sentence;
        if (current && estimateTokens(candidate) > maxTokens) {
          parts.push({
            text: current,
            charStart: currentStart,
            charEnd: currentStart + current.length,
          });
          current = sentence;
          currentStart = sentenceStart;
        } else {
          if (!current) {
            currentStart = sentenceStart;
          }
          current = candidate;
        }
      }

      if (current) {
        parts.push({
          text: current,
          charStart: currentStart,
          charEnd: currentStart + current.length,
        });
      }
      return parts;
    }

    return this.splitByWords(text, baseOffset, maxTokens);
  }

  private splitByWords(
    text: string,
    baseOffset: number,
    maxTokens: number,
  ): Array<{ text: string; charStart: number; charEnd: number }> {
    const words = text.split(/\s+/).filter(Boolean);
    const parts: Array<{ text: string; charStart: number; charEnd: number }> = [];
    let current = '';
    let currentStart = baseOffset;
    let searchFrom = 0;

    for (const word of words) {
      const pos = text.indexOf(word, searchFrom);
      const wordStart = baseOffset + (pos >= 0 ? pos : searchFrom);
      searchFrom = (pos >= 0 ? pos : searchFrom) + word.length;

      const candidate = current ? `${current} ${word}` : word;
      if (current && estimateTokens(candidate) > maxTokens) {
        parts.push({
          text: current,
          charStart: currentStart,
          charEnd: currentStart + current.length,
        });
        current = word;
        currentStart = wordStart;
      } else {
        if (!current) {
          currentStart = wordStart;
        }
        current = candidate;
      }
    }

    if (current) {
      parts.push({
        text: current,
        charStart: currentStart,
        charEnd: currentStart + current.length,
      });
    }

    return parts;
  }
}
