export type Section = 'posts' | 'projects';

export interface GithubUser {
  login: string;
  name: string | null;
  avatar_url: string;
  html_url: string;
}

export interface GithubRepo {
  name: string;
  full_name: string;
  default_branch: string;
  html_url: string;
  private: boolean;
  permissions?: {
    admin?: boolean;
    maintain?: boolean;
    push?: boolean;
    triage?: boolean;
    pull?: boolean;
  };
}

export interface GithubContentEntry {
  name: string;
  path: string;
  sha: string;
  size: number;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  html_url: string | null;
}

export interface GithubContentFile extends GithubContentEntry {
  type: 'file';
  content: string;
  encoding: string;
}

export interface GithubCommitListItem {
  sha: string;
  html_url: string;
  commit: {
    message: string;
    author: {
      name: string;
      email: string;
      date: string;
    } | null;
    committer: {
      name: string;
      email: string;
      date: string;
    } | null;
  };
  author: {
    login: string;
    avatar_url: string;
    html_url: string;
  } | null;
}

export interface GithubCommitFile {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

export interface GithubCommitDetail extends GithubCommitListItem {
  parents?: Array<{ sha: string }>;
  stats?: {
    additions: number;
    deletions: number;
    total: number;
  };
  files?: GithubCommitFile[];
}

export interface ContentFile {
  path: string;
  name: string;
  sha: string;
  text: string;
  htmlUrl: string | null;
}

export interface Session {
  token: string;
  remember: boolean;
  user: GithubUser;
  repo: GithubRepo;
}

export interface ParsedMarkdown {
  data: Record<string, unknown>;
  body: string;
}

export type Route =
  | { name: 'dashboard' }
  | { name: 'list'; section: Section }
  | { name: 'edit'; section: Section; slug: string; isNew: boolean }
  | { name: 'site' };
