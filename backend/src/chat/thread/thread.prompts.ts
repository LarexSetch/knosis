import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export type PromptName = 'analyze' | 'respond';

/**
 * Loads prompt files (`prompts/<name>.md`) from local storage.
 * Files are read on every call, so prompts can be edited without a rebuild.
 * `THREAD_PROMPTS_DIR` overrides the directory.
 */
export async function loadPrompt(name: PromptName): Promise<string> {
  const directory = findPromptsDirectory();
  if (!directory) {
    throw new Error('Thread prompts directory not found');
  }
  return readFile(join(directory, `${name}.md`), 'utf-8');
}

function findPromptsDirectory(): string | null {
  const candidates = [
    process.env.THREAD_PROMPTS_DIR,
    join(__dirname, 'prompts'),
    resolve(process.cwd(), 'src/chat/thread/prompts'),
    resolve(process.cwd(), 'backend/src/chat/thread/prompts'),
  ];
  return candidates.find((path): path is string => !!path && existsSync(path)) ?? null;
}
