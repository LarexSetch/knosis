export const DEFAULT_API_BASE_URL = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(
  /\/+$/,
  '',
);

export function normalizeBaseUrl(baseUrl: string = DEFAULT_API_BASE_URL): string {
  return baseUrl.replace(/\/+$/, '');
}

export async function sendRequest(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, init);

  if (!response.ok) {
    const details = await response.text();
    throw new Error(
      `API request failed (${response.status} ${response.statusText})${details ? `: ${details}` : ''}`,
    );
  }

  return response;
}

export async function requestJson<TResponse>(url: string, init?: RequestInit): Promise<TResponse> {
  const response = await sendRequest(url, init);
  return (await response.json()) as TResponse;
}
