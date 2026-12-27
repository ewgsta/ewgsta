import type {
  ContentFile,
  GithubCommitDetail,
  GithubCommitListItem,
  GithubContentEntry,
  GithubContentFile,
  GithubRepo,
  GithubUser,
} from './types';

const API_BASE = 'https://api.github.com';

export class GitHubError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
}

async function request<T>(
  token: string,
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const init: RequestInit = { method: options.method ?? 'GET', headers };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new GitHubError(0, 'Could not reach api.github.com. Check your connection.');
  }

  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const payload = data as { message?: string; documentation_url?: string } | null;
    const rawMessage = payload?.message || response.statusText;
    let message = rawMessage;
    if (response.status === 401) {
      message = 'GitHub rejected the token. It may be expired or revoked.';
    } else if (response.status === 403 && /rate limit/i.test(rawMessage)) {
      message = 'GitHub API rate limit reached. Try again later.';
    } else if (response.status === 409) {
      message = 'This file changed on GitHub since you loaded it. Reload and try again.';
    } else if (response.status === 404) {
      message = 'Not found, or the token has no access to this repository.';
    }
    throw new GitHubError(response.status, message);
  }

  return data as T;
}

export function encodePath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function decodeBase64Utf8(value: string): string {
  const binary = atob(value.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function getCurrentUser(token: string): Promise<GithubUser> {
  return request<GithubUser>(token, '/user');
}

export async function getRepository(
  token: string,
  owner: string,
  repo: string
): Promise<GithubRepo> {
  return request<GithubRepo>(token, `/repos/${owner}/${repo}`);
}

/** Checks whether the authenticated user can push to the repository. */
export async function checkWriteAccess(
  token: string,
  owner: string,
  repo: string,
  repoInfo: GithubRepo,
  login: string
): Promise<boolean> {
  if (repoInfo.permissions) {
    return Boolean(repoInfo.permissions.push || repoInfo.permissions.admin);
  }
  try {
    const result = await request<{ permission?: string }>(
      token,
      `/repos/${owner}/${repo}/collaborators/${encodeURIComponent(login)}/permission`
    );
    return result.permission === 'admin' || result.permission === 'write';
  } catch {
    return false;
  }
}

export async function listDirectory(
  token: string,
  owner: string,
  repo: string,
  path: string,
  branch: string
): Promise<GithubContentEntry[]> {
  const data = await request<GithubContentEntry[] | GithubContentEntry>(
    token,
    `/repos/${owner}/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`
  );
  if (Array.isArray(data)) return data;
  if (data && data.type === 'file') return [data];
  return [];
}

function toContentFile(file: GithubContentFile): ContentFile {
  const text =
    file.encoding === 'base64'
      ? decodeBase64Utf8(file.content ?? '')
      : (file.content ?? '');
  return {
    path: file.path,
    name: file.name,
    sha: file.sha,
    text,
    htmlUrl: file.html_url ?? null,
  };
}

export async function getFile(
  token: string,
  owner: string,
  repo: string,
  path: string,
  ref: string
): Promise<ContentFile> {
  const data = await request<GithubContentFile | GithubContentEntry[]>(
    token,
    `/repos/${owner}/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`
  );
  if (Array.isArray(data) || data.type !== 'file') {
    throw new GitHubError(400, `Expected a file at ${path}.`);
  }
  if (!data.content && data.size > 0) {
    throw new GitHubError(413, `${path} is too large to edit in the browser.`);
  }
  return toContentFile(data);
}

export interface SaveFileResult {
  contentSha: string;
  commitSha: string;
  commitUrl: string;
  contentUrl: string | null;
}

interface PutFileResponse {
  content: {
    sha: string;
    html_url?: string | null;
  } | null;
  commit: {
    sha: string;
    html_url: string;
  };
}

export async function putFile(
  token: string,
  owner: string,
  repo: string,
  path: string,
  content: string,
  message: string,
  branch: string,
  sha?: string
): Promise<SaveFileResult> {
  const body: Record<string, unknown> = {
    message,
    content: encodeBase64Utf8(content),
    branch,
  };
  if (sha) body.sha = sha;
  const data = await request<PutFileResponse>(
    token,
    `/repos/${owner}/${repo}/contents/${encodePath(path)}`,
    { method: 'PUT', body }
  );
  return {
    contentSha: data.content?.sha ?? '',
    commitSha: data.commit.sha,
    commitUrl: data.commit.html_url,
    contentUrl: data.content?.html_url ?? null,
  };
}

export interface DeleteFileResult {
  commitSha: string;
  commitUrl: string;
}

export async function deleteFile(
  token: string,
  owner: string,
  repo: string,
  path: string,
  message: string,
  branch: string,
  sha: string
): Promise<DeleteFileResult> {
  const data = await request<{ commit: { sha: string; html_url: string } }>(
    token,
    `/repos/${owner}/${repo}/contents/${encodePath(path)}`,
    { method: 'DELETE', body: { message, sha, branch } }
  );
  return { commitSha: data.commit.sha, commitUrl: data.commit.html_url };
}

export async function listCommits(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  options: { path?: string; perPage?: number } = {}
): Promise<GithubCommitListItem[]> {
  const params = new URLSearchParams({
    sha: branch,
    per_page: String(options.perPage ?? 15),
  });
  if (options.path) params.set('path', options.path);
  const data = await request<GithubCommitListItem[]>(
    token,
    `/repos/${owner}/${repo}/commits?${params.toString()}`
  );
  return Array.isArray(data) ? data : [];
}

export async function getCommit(
  token: string,
  owner: string,
  repo: string,
  sha: string
): Promise<GithubCommitDetail> {
  return request<GithubCommitDetail>(
    token,
    `/repos/${owner}/${repo}/commits/${encodeURIComponent(sha)}`
  );
}

export async function getLatestCommit(
  token: string,
  owner: string,
  repo: string,
  branch: string
): Promise<GithubCommitListItem | null> {
  const commits = await listCommits(token, owner, repo, branch, { perPage: 1 });
  return commits[0] ?? null;
}
