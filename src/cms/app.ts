import { escapeHtml, diffText, emptyDiffHtml, renderUnifiedPatch } from './diff';
import {
  SECTION_DIRS,
  SECTION_LABELS,
  SITE_CONFIG_PATH,
  formatDateShort,
  formatRelativeDate,
  parseMarkdown,
  toStringList,
  toStringValue,
} from './content';
import {
  SITE_FIELD_GROUPS,
  defaultCommitMessage,
  emptyModel,
  modelFromContent,
  normalizeGpgPublicKey,
  serializeModel,
  serializeSiteModel,
  siteModelFromRaw,
  validateGpgPublicKey,
  validateModel,
  validateSiteConfig,
} from './editor-model';
import type { EditorModel, SiteFormModel, SiteLinkModel } from './editor-model';
import {
  GitHubError,
  checkWriteAccess,
  deleteFile,
  getCommit,
  getCurrentUser,
  getFile,
  getRepository,
  listCommits,
  listDirectory,
  putFile,
} from './github';
import { icon } from './icons';
import type {
  ContentFile,
  GithubCommitDetail,
  GithubCommitListItem,
  GithubUser,
  Route,
  Section,
  Session,
} from './types';

const TOKEN_KEY = 'ewgsta-cms-token';
const NEW_SLUG = 'new';

interface StoredToken {
  token: string;
  remember: boolean;
}

interface SectionFile extends ContentFile {
  slug: string;
}

interface EditorState {
  section: Section | 'site';
  isNew: boolean;
  slug: string;
  path: string;
  fileSha: string | null;
  originalText: string;
  htmlUrl: string | null;
  cleanSnapshot: string;
  slugTouched: boolean;
  siteMode?: 'form' | 'raw';
  siteBaseText?: string;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function readStoredToken(): StoredToken | null {
  try {
    const sessionToken = sessionStorage.getItem(TOKEN_KEY);
    if (sessionToken) return { token: sessionToken, remember: false };
    const localToken = localStorage.getItem(TOKEN_KEY);
    if (localToken) return { token: localToken, remember: true };
  } catch {
    /* storage unavailable */
  }
  return null;
}

function saveStoredToken(token: string, remember: boolean): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    if (remember) localStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* storage unavailable */
  }
}

function clearStoredToken(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

function parseRoute(hash: string): Route {
  const clean = hash.replace(/^#\/?/, '').replace(/\/+$/, '');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'dashboard' };
  const [first, second] = parts;
  if (first === 'posts' || first === 'projects') {
    const section: Section = first;
    if (!second) return { name: 'list', section };
    if (second === NEW_SLUG) {
      return { name: 'edit', section, slug: NEW_SLUG, isNew: true };
    }
    return {
      name: 'edit',
      section,
      slug: decodeURIComponent(parts.slice(1).join('/')),
      isNew: false,
    };
  }
  if (first === 'site') return { name: 'site' };
  return { name: 'dashboard' };
}

function routeHash(route: Route): string {
  switch (route.name) {
    case 'dashboard':
      return '#/';
    case 'list':
      return `#/${route.section}`;
    case 'edit':
      if (route.isNew) return `#/${route.section}/${NEW_SLUG}`;
      return `#/${route.section}/${encodeURIComponent(route.slug)}`;
    case 'site':
      return '#/site';
  }
}

function basename(path: string): string {
  return path.split('/').pop() ?? path;
}

function slugFromPath(path: string): string {
  return basename(path).replace(/\.(md|mdx)$/i, '');
}

function normalizeSiteText(value: string): string {
  return `${value.replace(/\r\n/g, '\n').replace(/\s+$/, '')}\n`;
}

export function initCms(options: { signal: AbortSignal }): void {
  const root = document.getElementById('cms-root');
  if (!root) return;
  const owner = root.dataset.repoOwner || 'ewgsta';
  const repo = root.dataset.repoName || 'ewgsta';
  const app = new CmsApp(root, owner, repo, options.signal);
  void app.start();
}

class CmsApp {
  private root: HTMLElement;
  private owner: string;
  private repoName: string;
  private signal: AbortSignal;

  private session: Session | null = null;
  private branch = 'main';
  private authError = '';
  private deniedUser: GithubUser | null = null;

  private route: Route = { name: 'dashboard' };
  private editor: EditorState | null = null;
  private dirty = false;

  private files = new Map<string, ContentFile>();
  private sectionLists = new Map<Section, SectionFile[]>();
  private loadTokens = new Map<Section, Promise<SectionFile[]>>();

  private modal: HTMLDialogElement | null = null;

  constructor(
    root: HTMLElement,
    owner: string,
    repoName: string,
    signal: AbortSignal
  ) {
    this.root = root;
    this.owner = owner;
    this.repoName = repoName;
    this.signal = signal;
  }

  async start(): Promise<void> {
    this.bindEvents();
    this.route = parseRoute(window.location.hash);
    this.root.innerHTML = this.loadingHtml('Checking GitHub session…');

    const stored = readStoredToken();
    if (!stored) {
      this.renderLogin();
      return;
    }

    try {
      const result = await this.authenticate(stored.token, stored.remember);
      if (result === 'ok') {
        await this.renderRoute();
      }
    } catch (error) {
      clearStoredToken();
      this.authError = errorMessage(error);
      this.renderLogin();
    }
  }

  /* ---------------------------------------------------------------- */
  /* Event wiring                                                      */
  /* ---------------------------------------------------------------- */

  private bindEvents(): void {
    const { signal } = this;

    this.root.addEventListener(
      'click',
      (event) => {
        const target = event.target as HTMLElement | null;
        if (!target) return;
        const routeLink = target.closest<HTMLAnchorElement>('[data-route]');
        if (routeLink) {
          event.preventDefault();
          this.navigate(routeLink.getAttribute('href') || '#/');
          return;
        }
        const actionEl = target.closest<HTMLElement>('[data-action]');
        if (!actionEl) return;
        const action = actionEl.dataset.action || '';
        void this.handleAction(action, actionEl, event);
      },
      { signal }
    );

    this.root.addEventListener(
      'input',
      (event) => {
        const target = event.target as HTMLElement | null;
        if (!target) return;
        if (target.matches('[data-list-filter]')) {
          this.filterList(target as HTMLInputElement);
          return;
        }
        if (target.closest('[data-editor-form]')) {
          this.handleEditorInput(target as HTMLInputElement);
        }
      },
      { signal }
    );

    this.root.addEventListener(
      'change',
      (event) => {
        const target = event.target as HTMLElement | null;
        if (
          target instanceof HTMLInputElement &&
          target.matches('[data-gpg-file]')
        ) {
          void this.handleGpgFileInput(target);
        }
      },
      { signal }
    );

    this.root.addEventListener(
      'submit',
      (event) => {
        const form = (event.target as HTMLElement | null)?.closest<HTMLFormElement>(
          'form[data-form]'
        );
        if (!form) return;
        event.preventDefault();
        if (form.dataset.form === 'token-login') {
          const tokenInput = form.querySelector<HTMLInputElement>(
            'input[name="token"]'
          );
          const rememberInput = form.querySelector<HTMLInputElement>(
            'input[name="remember"]'
          );
          const token = tokenInput?.value.trim() || '';
          if (!token) {
            this.showLoginError('Paste a GitHub token first.');
            return;
          }
          void this.signInWithToken(token, Boolean(rememberInput?.checked));
        }
      },
      { signal }
    );

    window.addEventListener(
      'hashchange',
      () => {
        const next = parseRoute(window.location.hash);
        if (this.sameRoute(next, this.route)) return;
        const currentHash = routeHash(this.route);
        if (this.editor && this.isDirty()) {
          const leave = window.confirm(
            'You have unsaved changes. Discard them and leave this page?'
          );
          if (!leave) {
            history.replaceState(null, '', currentHash);
            return;
          }
          this.editor = null;
          this.dirty = false;
        }
        if (!this.session) {
          this.route = next;
          return;
        }
        this.route = next;
        this.closeModal();
        void this.renderRoute();
      },
      { signal }
    );

    window.addEventListener(
      'beforeunload',
      (event) => {
        if (this.editor && this.isDirty()) {
          event.preventDefault();
        }
      },
      { signal }
    );

    document.addEventListener(
      'keydown',
      (event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.key.toLowerCase() === 's' &&
          this.editor &&
          !this.modal
        ) {
          event.preventDefault();
          void this.openCommitModal();
        }
      },
      { signal }
    );
  }

  private handleEditorInput(target: HTMLInputElement | HTMLTextAreaElement): void {
    if (!this.editor) return;
    const name = target.name || '';
    if (name === 'slug') this.editor.slugTouched = true;
    if (name === 'site-gpgPublicKey') {
      this.updateGpgFieldState();
      this.showEditorError('');
    }
    if (name === 'title' && this.editor.isNew && !this.editor.slugTouched) {
      const slugInput = this.root.querySelector<HTMLInputElement>(
        'input[name="slug"]'
      );
      if (slugInput) {
        slugInput.value = slugifyValue(target.value);
        if (slugInput.value) this.editor.slug = slugInput.value;
      }
    }
    this.refreshDirtyState();
    const diffPane = this.root.querySelector<HTMLElement>('[data-editor-pane="diff"]');
    if (diffPane && !diffPane.hidden) this.renderEditorDiff();
  }

  private async handleGpgFileInput(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.asc')) {
      this.showEditorError('Choose a .asc ASCII-armored public key file.');
      return;
    }
    if (file.size > 128 * 1024) {
      this.showEditorError('That key file is too large. Choose a .asc file under 128 KB.');
      return;
    }
    let raw = '';
    try {
      raw = await file.text();
    } catch {
      this.showEditorError('Could not read the selected key file.');
      return;
    }
    if (!raw.trim()) {
      this.showEditorError('The selected .asc file is empty.');
      return;
    }
    const error = validateGpgPublicKey(raw);
    if (error) {
      this.showEditorError(error);
      return;
    }
    const area = this.root.querySelector<HTMLTextAreaElement>(
      'textarea[name="site-gpgPublicKey"]'
    );
    if (!area) return;
    area.value = normalizeGpgPublicKey(raw);
    this.showEditorError('');
    this.updateGpgFieldState();
    this.handleEditorInput(area);
  }

  private updateGpgFieldState(): void {
    const area = this.root.querySelector<HTMLTextAreaElement>(
      'textarea[name="site-gpgPublicKey"]'
    );
    if (!area) return;
    const hasKey = area.value.trim().length > 0;
    const status = this.root.querySelector<HTMLElement>('[data-gpg-status]');
    if (status) {
      status.textContent = hasKey
        ? 'Key loaded — verified badge and download link will appear on the home page.'
        : 'No key uploaded yet.';
      status.classList.toggle('is-set', hasKey);
    }
    this.root
      .querySelectorAll<HTMLButtonElement>('[data-action="clear-gpg-key"]')
      .forEach((button) => {
        button.disabled = !hasKey;
      });
  }

  private filterList(input: HTMLInputElement): void {
    const query = input.value.trim().toLowerCase();
    this.root.querySelectorAll<HTMLElement>('[data-row]').forEach((row) => {
      const haystack = (row.dataset.row || '').toLowerCase();
      row.hidden = Boolean(query) && !haystack.includes(query);
    });
  }

  private sameRoute(a: Route, b: Route): boolean {
    return routeHash(a) === routeHash(b);
  }

  private navigate(hash: string): void {
    if (!this.session) return;
    const next = parseRoute(hash);
    if (this.sameRoute(next, this.route)) return;
    if (this.editor && this.isDirty()) {
      const leave = window.confirm(
        'You have unsaved changes. Discard them and leave this page?'
      );
      if (!leave) return;
      this.editor = null;
      this.dirty = false;
    }
    window.location.hash = hash;
  }

  /* ---------------------------------------------------------------- */
  /* Authentication                                                    */
  /* ---------------------------------------------------------------- */

  private async authenticate(
    token: string,
    remember: boolean
  ): Promise<'ok' | 'denied'> {
    const [user, repo] = await Promise.all([
      getCurrentUser(token),
      getRepository(token, this.owner, this.repoName),
    ]);
    const canWrite = await checkWriteAccess(
      token,
      this.owner,
      this.repoName,
      repo,
      user.login
    );
    if (!canWrite) {
      this.deniedUser = user;
      this.session = null;
      clearStoredToken();
      this.renderDenied();
      return 'denied';
    }
    this.session = { token, remember, user, repo };
    this.branch = repo.default_branch || 'main';
    this.files.clear();
    this.sectionLists.clear();
    this.loadTokens.clear();
    saveStoredToken(token, remember);
    return 'ok';
  }

  private async signInWithToken(token: string, remember: boolean): Promise<void> {
    this.authError = '';
    this.setLoginBusy(true);
    try {
      const result = await this.authenticate(token, remember);
      if (result === 'ok') {
        this.editor = null;
        this.route = parseRoute(window.location.hash);
        await this.renderRoute();
      }
    } catch (error) {
      this.authError = errorMessage(error);
      this.renderLogin();
    }
  }

  private setLoginBusy(busy: boolean): void {
    const btn = this.root.querySelector<HTMLButtonElement>(
      '[data-login-submit]'
    );
    if (!btn) return;
    btn.disabled = busy;
    btn.textContent = busy ? 'Signing in…' : 'Sign in with GitHub';
  }

  private showLoginError(message: string): void {
    this.authError = message;
    const box = this.root.querySelector<HTMLElement>('[data-auth-error]');
    if (box) {
      box.textContent = message;
      box.hidden = !message;
    }
  }

  private loadingHtml(label: string): string {
    return (
      `<div class="cms-auth-wrap"><div class="cms-auth-card cms-auth-card--loading">` +
      `<span class="cms-spinner" aria-hidden="true"></span>` +
      `<p class="cms-muted">${escapeHtml(label)}</p>` +
      `</div></div>`
    );
  }

  private renderLogin(): void {
    this.editor = null;
    this.deniedUser = null;
    this.root.innerHTML = this.loginHtml();
    this.updateHeaderNav();
  }

  private loginHtml(): string {
    return `
      <div class="cms-auth-wrap">
        <div class="cms-auth-card">
          <div class="cms-auth-brand">
            <span class="cms-auth-logo">${icon('github', 24)}</span>
            <div>
              <h1>Content Studio</h1>
            </div>
          </div>
          <hr class="divider cms-auth-divider" />

          <form class="cms-form" data-form="token-login" autocomplete="off">
            <label class="cms-field">
              <span class="cms-label">Personal access token</span>
              <input
                class="cms-input cms-input--mono"
                type="password"
                name="token"
                placeholder="github_pat_… or ghp_…"
                spellcheck="false"
                autocomplete="off"
                required
              />
            </label>
            <label class="cms-check">
              <input type="checkbox" name="remember" checked />
              <span>Keep me signed in on this device</span>
            </label>
            <div class="cms-alert cms-alert--error" data-auth-error ${this.authError ? '' : 'hidden'}>${escapeHtml(this.authError)}</div>
            <button class="cms-btn cms-btn--primary cms-btn--block" type="submit" data-login-submit>
              ${icon('github', 16)} Sign in with GitHub
            </button>
          </form>
        </div>
      </div>
    `;
  }

  private renderDenied(): void {
    const user = this.deniedUser;
    this.root.innerHTML = `
      <div class="cms-auth-wrap">
        <div class="cms-auth-card">
          <div class="cms-auth-brand">
            <span class="cms-auth-logo">${icon('lock', 24)}</span>
            <div>
              <h1>Access denied</h1>
              <p class="cms-muted">This GitHub account does not have write access to ${escapeHtml(this.owner)}/${escapeHtml(this.repoName)}.</p>
            </div>
          </div>
          ${
            user
              ? `<div class="cms-denied-user">
                  <img src="${escapeHtml(user.avatar_url)}" alt="" width="36" height="36" />
                  <div>
                    <strong>${escapeHtml(user.name || user.login)}</strong>
                    <span class="cms-muted">@${escapeHtml(user.login)}</span>
                  </div>
                </div>`
              : ''
          }
          <div class="cms-alert cms-alert--error">Ask for push access to this repository, or sign in with another account.</div>
          <button class="cms-btn cms-btn--primary cms-btn--block" type="button" data-action="reset-auth">
            ${icon('refresh', 16)} Try another account
          </button>
        </div>
      </div>
    `;
    this.updateHeaderNav();
  }

  private logout(): void {
    this.authError = '';
    clearStoredToken();
    this.session = null;
    this.editor = null;
    this.files.clear();
    this.sectionLists.clear();
    this.loadTokens.clear();
    this.dirty = false;
    this.closeModal();
    if (window.location.hash && window.location.hash !== '#/') {
      history.replaceState(null, '', window.location.pathname);
    }
    this.renderLogin();
  }

  /* ---------------------------------------------------------------- */
  /* Data loading                                                      */
  /* ---------------------------------------------------------------- */

  private async loadSection(section: Section): Promise<SectionFile[]> {
    const cached = this.sectionLists.get(section);
    if (cached) return cached;
    const pending = this.loadTokens.get(section);
    if (pending) return pending;
    const loader = this.fetchSection(section);
    this.loadTokens.set(section, loader);
    try {
      const files = await loader;
      this.sectionLists.set(section, files);
      return files;
    } finally {
      this.loadTokens.delete(section);
    }
  }

  private async fetchSection(section: Section): Promise<SectionFile[]> {
    const session = this.requireSession();
    const dir = SECTION_DIRS[section];
    const entries = await listDirectory(
      session.token,
      this.owner,
      this.repoName,
      dir,
      this.branch
    );
    const markdown = entries.filter(
      (entry) => entry.type === 'file' && /\.(md|mdx)$/i.test(entry.name)
    );
    const files = await Promise.all(
      markdown.map(async (entry) => {
        const path = `${dir}/${entry.name}`;
        const file = await this.getCachedFile(path, entry.sha);
        return { ...file, slug: slugFromPath(path) };
      })
    );
    return this.sortFiles(section, files);
  }

  private sortFiles(section: Section, files: SectionFile[]): SectionFile[] {
    if (section === 'posts') {
      return files.sort((a, b) => {
        const dataA = parseMarkdown(a.text).data;
        const dataB = parseMarkdown(b.text).data;
        const dateA = String(dataA.date || '');
        const dateB = String(dataB.date || '');
        return dateB.localeCompare(dateA);
      });
    }
    return files.sort((a, b) => {
      const dataA = parseMarkdown(a.text).data;
      const dataB = parseMarkdown(b.text).data;
      const featuredA = dataA.featured === true ? 1 : 0;
      const featuredB = dataB.featured === true ? 1 : 0;
      if (featuredA !== featuredB) return featuredB - featuredA;
      const priorityA = Number(dataA.priority) || 0;
      const priorityB = Number(dataB.priority) || 0;
      if (priorityA !== priorityB) return priorityB - priorityA;
      return toStringValue(dataA.title).localeCompare(toStringValue(dataB.title));
    });
  }

  private async getCachedFile(path: string, shaHint?: string): Promise<ContentFile> {
    const cached = this.files.get(path);
    if (cached && (!shaHint || cached.sha === shaHint)) return cached;
    const session = this.requireSession();
    const file = await getFile(
      session.token,
      this.owner,
      this.repoName,
      path,
      this.branch
    );
    this.files.set(path, file);
    return file;
  }

  private requireSession(): Session {
    if (!this.session) throw new Error('Not signed in.');
    return this.session;
  }

  private updateSectionFile(section: Section, saved: ContentFile): void {
    const list = this.sectionLists.get(section);
    if (!list) return;
    const entry: SectionFile = { ...saved, slug: slugFromPath(saved.path) };
    const next = [...list];
    const index = next.findIndex((file) => file.path === saved.path);
    if (index >= 0) next[index] = entry;
    else next.push(entry);
    this.sectionLists.set(section, this.sortFiles(section, next));
  }

  /* ---------------------------------------------------------------- */
  /* Route rendering                                                   */
  /* ---------------------------------------------------------------- */

  private async renderRoute(): Promise<void> {
    if (!this.session) {
      this.renderLogin();
      return;
    }
    const route = this.route;
    if (route.name !== 'edit' && route.name !== 'site') {
      this.editor = null;
      this.dirty = false;
    }
    this.setShell(this.loadingHtml('Loading…'));
    try {
      if (route.name === 'dashboard') {
        await this.renderDashboard();
      } else if (route.name === 'list') {
        await this.renderList(route.section);
      } else if (route.name === 'edit') {
        await this.openEditor(route.section, route.slug, route.isNew);
      } else if (route.name === 'site') {
        await this.openSiteEditor();
      }
    } catch (error) {
      if (!this.root.isConnected) return;
      this.renderRouteError(error);
    }
  }

  private renderRouteError(error: unknown): void {
    const message = errorMessage(error);
    if (error instanceof GitHubError && error.status === 401) {
      clearStoredToken();
      this.session = null;
      this.authError = message;
      this.renderLogin();
      return;
    }
    this.setShell(`
      <div class="cms-panel cms-empty">
        <span class="cms-empty-icon">${icon('alert', 22)}</span>
        <h2>Could not load this view</h2>
        <p class="cms-muted">${escapeHtml(message)}</p>
        <button class="cms-btn cms-btn--primary" type="button" data-action="retry-route">${icon('refresh', 15)} Try again</button>
      </div>
    `);
  }

  /* ---------------------------------------------------------------- */
  /* App shell                                                         */
  /* ---------------------------------------------------------------- */

  private setShell(mainHtml: string): void {
    this.root.innerHTML = this.shellHtml(mainHtml);
    this.updateHeaderNav();
  }

  private shellHtml(mainHtml: string): string {
    return `
      <div class="cms-shell">
        <main class="cms-main">${mainHtml}</main>
      </div>
    `;
  }

  private updateHeaderNav(): void {
    const mount = document.querySelector<HTMLElement>('[data-cms-nav]');
    if (!mount) return;
    const session = this.session;
    if (!session) {
      mount.innerHTML = '';
      return;
    }
    const route = this.route;
    const isPostsActive =
      route.name === 'list' && route.section === 'posts'
        ? true
        : route.name === 'edit' && route.section === 'posts';
    const isProjectsActive =
      route.name === 'list' && route.section === 'projects'
        ? true
        : route.name === 'edit' && route.section === 'projects';
    const nav = [
      { hash: '#/', label: 'Overview', icon: 'dashboard', active: route.name === 'dashboard' },
      { hash: '#/posts', label: 'Posts', icon: 'file-text', active: isPostsActive },
      { hash: '#/projects', label: 'Projects', icon: 'folder', active: isProjectsActive },
      { hash: '#/site', label: 'Site settings', icon: 'sliders', active: route.name === 'site' },
    ];
    const navHtml = nav
      .map(
        (item) => `
          <a class="cms-nav-link ${item.active ? 'is-active' : ''}" href="${item.hash}" data-route ${item.active ? 'aria-current="page"' : ''}>
            ${icon(item.icon, 15)}<span>${item.label}</span>
          </a>`
      )
      .join('');
    const userName = session.user.name || session.user.login;
    mount.innerHTML = `
      <nav class="cms-nav" aria-label="CMS sections">${navHtml}</nav>
      <div class="cms-header-tools">
        <a class="cms-branch-link" href="${escapeHtml(session.repo.html_url)}/tree/${encodeURIComponent(this.branch)}" target="_blank" rel="noopener noreferrer" title="Open branch on GitHub">
          ${icon('git-commit', 13)}<span>${escapeHtml(this.branch)}</span>${icon('external', 11)}
        </a>
        <a class="cms-header-avatar" href="${escapeHtml(session.user.html_url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(userName)} (@${escapeHtml(session.user.login)})" aria-label="Open GitHub profile">
          <img src="${escapeHtml(session.user.avatar_url)}" alt="" width="24" height="24" />
        </a>
        <button class="cms-icon-btn cms-header-logout" type="button" data-action="logout" title="Sign out" aria-label="Sign out">${icon('logout', 15)}</button>
      </div>
    `;
    mount.querySelectorAll<HTMLAnchorElement>('[data-route]').forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        this.navigate(link.getAttribute('href') || '#/');
      });
    });
    mount
      .querySelector<HTMLButtonElement>('[data-action="logout"]')
      ?.addEventListener('click', () => this.logout());
  }

  private isActiveRoute(route: Route): boolean {
    return (
      this.root.isConnected &&
      routeHash(this.route) === routeHash(route) &&
      this.session !== null
    );
  }

  /* ---------------------------------------------------------------- */
  /* Dashboard                                                         */
  /* ---------------------------------------------------------------- */

  private async renderDashboard(): Promise<void> {
    const session = this.requireSession();
    const route = this.route;
    const [posts, projects, commits] = await Promise.all([
      this.loadSection('posts'),
      this.loadSection('projects'),
      listCommits(session.token, this.owner, this.repoName, this.branch, {
        perPage: 8,
      }),
    ]);
    if (!this.isActiveRoute(route)) return;

    const draftPosts = posts.filter(
      (file) => parseMarkdown(file.text).data.draft === true
    ).length;
    const draftProjects = projects.filter(
      (file) => parseMarkdown(file.text).data.draft === true
    ).length;
    const latest = commits[0];

    const main = `
      <div class="cms-page-head">
        <div>
          <h1>Overview</h1>
          <p class="cms-muted">Edit content and commit straight to <code>${escapeHtml(this.branch)}</code>.</p>
        </div>
        <div class="cms-head-actions">
          <a class="cms-btn cms-btn--ghost" href="#/posts/new" data-route>${icon('plus', 15)} New post</a>
          <a class="cms-btn cms-btn--primary" href="#/projects/new" data-route>${icon('plus', 15)} New project</a>
        </div>
      </div>

      <div class="cms-stats">
        <a class="cms-stat" href="#/posts" data-route>
          <span class="cms-stat-icon">${icon('file-text', 17)}</span>
          <span class="cms-stat-body">
            <strong>${posts.length}</strong>
            <small>Posts${draftPosts ? ` · ${draftPosts} draft${draftPosts === 1 ? '' : 's'}` : ''}</small>
          </span>
        </a>
        <a class="cms-stat" href="#/projects" data-route>
          <span class="cms-stat-icon">${icon('folder', 17)}</span>
          <span class="cms-stat-body">
            <strong>${projects.length}</strong>
            <small>Projects${draftProjects ? ` · ${draftProjects} draft${draftProjects === 1 ? '' : 's'}` : ''}</small>
          </span>
        </a>
        <a class="cms-stat" href="${escapeHtml(session.repo.html_url)}" target="_blank" rel="noopener noreferrer">
          <span class="cms-stat-icon">${icon('git-commit', 17)}</span>
          <span class="cms-stat-body">
            <strong>${escapeHtml(this.branch)}</strong>
            <small>${latest ? `Last commit ${escapeHtml(formatRelativeDate(latest.commit.author?.date || latest.commit.committer?.date || ''))}` : 'No commits yet'}</small>
          </span>
        </a>
      </div>

      <section class="cms-panel">
        <div class="cms-panel-head">
          <h2>Recent commits</h2>
          <a class="cms-link" href="${escapeHtml(session.repo.html_url)}/commits/${encodeURIComponent(this.branch)}" target="_blank" rel="noopener noreferrer">View on GitHub ${icon('external', 12)}</a>
        </div>
        ${this.commitListHtml(commits)}
      </section>
    `;
    this.setShell(main);
  }

  private commitListHtml(commits: GithubCommitListItem[]): string {
    if (!commits.length) {
      return `<div class="cms-empty cms-empty--small">${icon('git-commit', 20)}<span>No commits yet.</span></div>`;
    }
    return `<div class="cms-commit-list">${commits
      .map((commit) => {
        const message = commit.commit.message.split('\n')[0] || '(no message)';
        const author = commit.commit.author?.name || commit.author?.login || 'Unknown';
        const date = commit.commit.author?.date || commit.commit.committer?.date || '';
        const avatar = commit.author?.avatar_url
          ? `<img class="cms-avatar" src="${escapeHtml(commit.author.avatar_url)}" alt="" width="24" height="24" />`
          : `<span class="cms-avatar cms-avatar--fallback">${escapeHtml(author.slice(0, 1).toUpperCase())}</span>`;
        return `
          <button class="cms-commit-row" type="button" data-action="open-commit" data-sha="${escapeHtml(commit.sha)}">
            ${avatar}
            <span class="cms-commit-main">
              <span class="cms-commit-msg">${escapeHtml(message)}</span>
              <span class="cms-commit-meta">${escapeHtml(author)} · ${escapeHtml(formatRelativeDate(date))}</span>
            </span>
            <code class="cms-commit-sha">${escapeHtml(commit.sha.slice(0, 7))}</code>
            ${icon('chevron-right', 15)}
          </button>`;
      })
      .join('')}</div>`;
  }

  /* ---------------------------------------------------------------- */
  /* Section lists                                                     */
  /* ---------------------------------------------------------------- */

  private async renderList(section: Section): Promise<void> {
    const route = this.route;
    const files = await this.loadSection(section);
    if (!this.isActiveRoute(route)) return;
    const label = SECTION_LABELS[section];
    const singular = section === 'posts' ? 'post' : 'project';

    const rows = files
      .map((file) => {
        const data = parseMarkdown(file.text).data;
        const title = toStringValue(data.title) || file.slug;
        const description = toStringValue(data.description);
        const draft = data.draft === true;
        const featured = data.featured === true;
        const chips: string[] = [];
        if (section === 'posts') {
          const date = toStringValue(data.date).slice(0, 10);
          if (date) chips.push(`<span class="cms-chip">${escapeHtml(formatDateShort(date))}</span>`);
        } else {
          if (featured) chips.push('<span class="cms-chip cms-chip--accent">Featured</span>');
          const version = toStringValue(data.version);
          if (version) chips.push(`<span class="cms-chip">${escapeHtml(version)}</span>`);
          const tech = toStringList(data.tech);
          tech.slice(0, 4).forEach((item) => chips.push(`<span class="cms-chip">${escapeHtml(item)}</span>`));
          if (tech.length > 4) chips.push(`<span class="cms-chip">+${tech.length - 4}</span>`);
        }
        if (draft) chips.push('<span class="cms-chip cms-chip--warn">Draft</span>');
        const haystack = `${title} ${description} ${file.slug} ${toStringList(data.tech).join(' ')}`.toLowerCase();
        return `
          <a class="cms-row" href="#/${section}/${encodeURIComponent(file.slug)}" data-route data-row="${escapeHtml(haystack)}">
            <span class="cms-row-main">
              <span class="cms-row-title">${escapeHtml(title)}</span>
              ${description ? `<span class="cms-row-desc">${escapeHtml(description)}</span>` : ''}
              ${chips.length ? `<span class="cms-row-meta">${chips.join('')}</span>` : ''}
            </span>
            <span class="cms-row-side">
              <code class="cms-row-slug">${escapeHtml(file.slug)}</code>
              ${icon('chevron-right', 16)}
            </span>
          </a>`;
      })
      .join('');

    const main = `
      <div class="cms-page-head">
        <div>
          <h1>${label}</h1>
          <p class="cms-muted">${files.length} file${files.length === 1 ? '' : 's'} in <code>${escapeHtml(SECTION_DIRS[section])}</code></p>
        </div>
        <div class="cms-head-actions">
          <a class="cms-btn cms-btn--primary" href="#/${section}/${NEW_SLUG}" data-route>${icon('plus', 15)} New ${singular}</a>
        </div>
      </div>

      ${
        files.length
          ? `<div class="cms-list-tools">
              <div class="cms-search-field">
                ${icon('search', 15)}
                <input class="cms-input" type="search" placeholder="Filter ${label.toLowerCase()}…" data-list-filter aria-label="Filter ${label.toLowerCase()}" />
              </div>
            </div>
            <div class="cms-panel cms-list">${rows}</div>`
          : `<div class="cms-panel cms-empty">
              <span class="cms-empty-icon">${icon(section === 'posts' ? 'file-text' : 'folder', 22)}</span>
              <h2>No ${label.toLowerCase()} yet</h2>
              <p class="cms-muted">Create your first ${singular} to get started.</p>
              <a class="cms-btn cms-btn--primary" href="#/${section}/${NEW_SLUG}" data-route>${icon('plus', 15)} New ${singular}</a>
            </div>`
      }
    `;
    this.setShell(main);
  }

  /* ---------------------------------------------------------------- */
  /* Editor                                                            */
  /* ---------------------------------------------------------------- */

  private async openEditor(
    section: Section,
    routeSlug: string,
    isNew: boolean
  ): Promise<void> {
    const route = this.route;
    let model: EditorModel;
    let state: EditorState;

    if (isNew) {
      model = emptyModel(section);
      state = {
        section,
        isNew: true,
        slug: '',
        path: '',
        fileSha: null,
        originalText: '',
        htmlUrl: null,
        cleanSnapshot: this.modelSnapshot(model),
        slugTouched: false,
      };
    } else {
      const files = await this.loadSection(section);
      if (!this.isActiveRoute(route)) return;
      const file = files.find((item) => item.slug === routeSlug);
      if (!file) {
        this.setShell(`
          <div class="cms-panel cms-empty">
            <span class="cms-empty-icon">${icon('alert', 22)}</span>
            <h2>Not found</h2>
            <p class="cms-muted">No ${section === 'posts' ? 'post' : 'project'} named “${escapeHtml(routeSlug)}” exists.</p>
            <a class="cms-btn cms-btn--primary" href="#/${section}" data-route>Back to ${SECTION_LABELS[section]}</a>
          </div>
        `);
        return;
      }
      model = modelFromContent(section, file.text);
      model.slug = file.slug;
      state = {
        section,
        isNew: false,
        slug: file.slug,
        path: file.path,
        fileSha: file.sha,
        originalText: file.text,
        htmlUrl: file.htmlUrl,
        cleanSnapshot: this.modelSnapshot(model),
        slugTouched: true,
      };
    }

    this.editor = state;
    this.dirty = false;
    this.renderEditor(model);
  }

  private async openSiteEditor(): Promise<void> {
    const route = this.route;
    const file = await this.getCachedFile(SITE_CONFIG_PATH);
    if (!this.isActiveRoute(route)) return;
    this.editor = {
      section: 'site',
      isNew: false,
      slug: 'config',
      path: SITE_CONFIG_PATH,
      fileSha: file.sha,
      originalText: file.text,
      htmlUrl: file.htmlUrl,
      cleanSnapshot: normalizeSiteText(file.text),
      slugTouched: true,
      siteMode: 'form',
      siteBaseText: file.text,
    };
    this.dirty = false;
    this.renderSiteEditor(file.text);
  }

  private modelSnapshot(model: EditorModel): string {
    return JSON.stringify(model);
  }

  private modelFromDom(): EditorModel {
    const form = this.root.querySelector<HTMLFormElement>('[data-editor-form]');
    const section = this.editor?.section === 'projects' ? 'projects' : 'posts';
    const base = emptyModel(section);
    if (!form) return base;
    const get = (name: string): string => {
      const el = form.elements.namedItem(name);
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        return el.value;
      }
      return '';
    };
    const checked = (name: string): boolean => {
      const el = form.elements.namedItem(name);
      return el instanceof HTMLInputElement && el.checked;
    };
    return {
      title: get('title'),
      slug: get('slug'),
      description: get('description'),
      date: get('date'),
      updated: get('updated'),
      thumbnail: get('thumbnail'),
      keywords: get('keywords'),
      website: get('website'),
      github: get('github'),
      redirect: get('redirect'),
      link: get('link'),
      version: get('version'),
      versionLabel: get('versionLabel'),
      license: get('license'),
      tech: get('tech'),
      featured: checked('featured'),
      priority: get('priority'),
      draft: checked('draft'),
      body: get('body'),
    };
  }

  private populateEditorForm(model: EditorModel): void {
    const form = this.root.querySelector<HTMLFormElement>('[data-editor-form]');
    if (!form) return;
    const setChecked = (name: string, checked: boolean): void => {
      const el = form.elements.namedItem(name);
      if (el instanceof HTMLInputElement) el.checked = checked;
    };
    const keys: Array<keyof EditorModel> = [
      'title',
      'slug',
      'description',
      'date',
      'updated',
      'thumbnail',
      'keywords',
      'website',
      'github',
      'redirect',
      'link',
      'version',
      'versionLabel',
      'license',
      'tech',
      'priority',
      'body',
    ];
    for (const key of keys) {
      const el = form.elements.namedItem(key);
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.value = String(model[key] ?? '');
      }
    }
    setChecked('featured', model.featured);
    setChecked('draft', model.draft);
  }

  private getEditorText(): string {
    const editor = this.editor;
    if (!editor) return '';
    if (editor.section === 'site') {
      if ((editor.siteMode || 'form') === 'raw') {
        const area = this.root.querySelector<HTMLTextAreaElement>(
          'textarea[name="site-yaml"]'
        );
        return normalizeSiteText(area?.value || '');
      }
      const base = editor.siteBaseText ?? editor.originalText;
      return normalizeSiteText(serializeSiteModel(base, this.siteModelFromDom()));
    }
    return serializeModel(editor.section, this.modelFromDom(), editor.originalText);
  }

  private isDirty(): boolean {
    const editor = this.editor;
    if (!editor) return false;
    if (editor.section === 'site') {
      return (
        this.getEditorText() !== normalizeSiteText(editor.originalText)
      );
    }
    if (!this.root.querySelector('[data-editor-form]')) return false;
    return this.modelSnapshot(this.modelFromDom()) !== editor.cleanSnapshot;
  }

  private siteModelFromDom(): SiteFormModel {
    const form = this.root.querySelector<HTMLFormElement>('[data-editor-form]');
    const fields: Record<string, string> = {};
    const links: SiteLinkModel[] = [];
    if (!form) return { fields, links };
    for (const group of SITE_FIELD_GROUPS) {
      for (const field of group.fields) {
        const el = form.elements.namedItem(`site-${field.key}`);
        fields[field.key] =
          el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
            ? el.value
            : '';
      }
    }
    form.querySelectorAll<HTMLElement>('[data-site-link]').forEach((row) => {
      const getInput = (name: string) =>
        row.querySelector<HTMLInputElement>(`[data-link-field="${name}"]`);
      links.push({
        platform: getInput('platform')?.value ?? '',
        url: getInput('url')?.value ?? '',
        priority: getInput('priority')?.value ?? '',
        isCopyable: getInput('isCopyable')?.checked ?? false,
        copyValue: getInput('copyValue')?.value ?? '',
      });
    });
    return { fields, links };
  }

  private populateSiteForm(model: SiteFormModel): void {
    const form = this.root.querySelector<HTMLFormElement>('[data-editor-form]');
    if (!form) return;
    for (const group of SITE_FIELD_GROUPS) {
      for (const field of group.fields) {
        const el = form.elements.namedItem(`site-${field.key}`);
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          el.value = model.fields[field.key] ?? '';
        }
      }
    }
    const list = form.querySelector<HTMLElement>('[data-site-links]');
    if (list) {
      list.innerHTML = model.links
        .map((link) => this.siteLinkRowHtml(link))
        .join('');
    }
    this.updateSiteLinksEmpty();
    this.updateGpgFieldState();
  }

  private updateSiteLinksEmpty(): void {
    const form = this.root.querySelector<HTMLFormElement>('[data-editor-form]');
    if (!form) return;
    const hasLinks = Boolean(form.querySelector('[data-site-link]'));
    const empty = form.querySelector<HTMLElement>('[data-site-links-empty]');
    if (empty) empty.hidden = hasLinks;
  }

  private siteLinkRowHtml(link: SiteLinkModel): string {
    return `
      <div class="cms-link-row" data-site-link>
        <div class="cms-link-row-head">
          <span class="cms-link-row-title">${icon('link', 14)} Social link</span>
          <button class="cms-icon-btn cms-icon-btn--danger" type="button" data-action="remove-site-link" title="Remove link" aria-label="Remove link">${icon('trash', 15)}</button>
        </div>
        <div class="cms-form-grid">
          <label class="cms-field">
            <span class="cms-label">Platform</span>
            <input class="cms-input cms-input--mono" type="text" data-link-field="platform" value="${escapeHtml(link.platform)}" placeholder="fa-brands fa-github" spellcheck="false" autocomplete="off" />
          </label>
          <label class="cms-field">
            <span class="cms-label">URL</span>
            <input class="cms-input" type="url" data-link-field="url" value="${escapeHtml(link.url)}" placeholder="https://…" spellcheck="false" autocomplete="off" />
          </label>
          <label class="cms-field">
            <span class="cms-label">Priority</span>
            <input class="cms-input" type="number" data-link-field="priority" value="${escapeHtml(link.priority)}" placeholder="0" />
          </label>
          <label class="cms-field">
            <span class="cms-label">Copy value</span>
            <input class="cms-input" type="text" data-link-field="copyValue" value="${escapeHtml(link.copyValue)}" placeholder="Optional value to copy" autocomplete="off" />
          </label>
          <div class="cms-field cms-field--full">
            <label class="cms-check">
              <input type="checkbox" data-link-field="isCopyable" ${link.isCopyable ? 'checked' : ''} />
              <span>Clicking copies a value instead of opening the link</span>
            </label>
          </div>
        </div>
      </div>
    `;
  }

  private setSiteMode(mode: 'form' | 'raw'): void {
    const editor = this.editor;
    if (!editor || editor.section !== 'site') return;
    const current = editor.siteMode || 'form';
    if (mode === current) return;
    if (mode === 'raw') {
      const base = editor.siteBaseText ?? editor.originalText;
      const text = serializeSiteModel(base, this.siteModelFromDom());
      const area = this.root.querySelector<HTMLTextAreaElement>(
        'textarea[name="site-yaml"]'
      );
      if (area) area.value = text;
      editor.siteMode = 'raw';
    } else {
      const area = this.root.querySelector<HTMLTextAreaElement>(
        'textarea[name="site-yaml"]'
      );
      const raw = area?.value ?? '';
      const error = validateSiteConfig(raw);
      if (error) {
        this.showEditorError(error);
        return;
      }
      editor.siteBaseText = raw;
      this.populateSiteForm(siteModelFromRaw(raw));
      editor.siteMode = 'form';
    }
    this.showEditorError('');
    this.updateSiteModeUi();
    this.refreshDirtyState();
    const diffPane = this.root.querySelector<HTMLElement>('[data-editor-pane="diff"]');
    if (diffPane && !diffPane.hidden) this.renderEditorDiff();
  }

  private updateSiteModeUi(): void {
    const mode = this.editor?.siteMode || 'form';
    this.root
      .querySelectorAll<HTMLElement>('[data-site-pane]')
      .forEach((pane) => {
        pane.hidden = pane.dataset.sitePane !== mode;
      });
    this.root
      .querySelectorAll<HTMLButtonElement>('[data-action="site-mode"]')
      .forEach((button) => {
        const active = button.dataset.mode === mode;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', String(active));
      });
  }

  private refreshDirtyState(): void {
    const editor = this.editor;
    if (!editor) return;
    this.dirty = this.isDirty();
    const badge = this.root.querySelector<HTMLElement>('[data-dirty-badge]');
    if (badge) badge.hidden = !this.dirty;
    const saveBtn = this.root.querySelector<HTMLButtonElement>('[data-editor-save]');
    if (saveBtn) {
      saveBtn.disabled = !this.dirty;
      saveBtn.classList.toggle('cms-btn--pulse', this.dirty);
    }
    if (this.dirty) this.showEditorError('');
  }

  private showEditorError(message: string): void {
    const box = this.root.querySelector<HTMLElement>('[data-editor-error]');
    if (!box) return;
    box.textContent = message;
    box.hidden = !message;
    if (message) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  private editorHeaderHtml(
    section: Section | 'site',
    title: string,
    subtitleHtml: string
  ): string {
    const editor = this.editor;
    if (!editor) return '';
    const backHash =
      section === 'site' ? '#/' : `#/${section}`;
    const backLabel = section === 'site' ? 'Overview' : SECTION_LABELS[section];
    return `
      <div class="cms-editor-head">
        <div class="cms-editor-title-wrap">
          <a class="cms-back" href="${backHash}" data-route>${icon('arrow-left', 14)} ${backLabel}</a>
          <div class="cms-editor-title-row">
            <h1>${escapeHtml(title)}</h1>
            <span class="cms-chip cms-chip--warn" data-dirty-badge hidden>Unsaved</span>
          </div>
          <div class="cms-editor-sub">${subtitleHtml}</div>
        </div>
        <div class="cms-editor-actions">
          ${
            editor.htmlUrl
              ? `<a class="cms-btn cms-btn--ghost" href="${escapeHtml(editor.htmlUrl)}" target="_blank" rel="noopener noreferrer" title="Open on GitHub">${icon('external', 14)}<span class="cms-btn-label">GitHub</span></a>`
              : ''
          }
          ${
            !editor.isNew
              ? `<button class="cms-btn cms-btn--ghost" type="button" data-action="open-history">${icon('history', 14)}<span class="cms-btn-label">History</span></button>`
              : ''
          }
          ${
            !editor.isNew && section !== 'site'
              ? `<button class="cms-btn cms-btn--ghost cms-btn--danger" type="button" data-action="delete-file">${icon('trash', 14)}<span class="cms-btn-label">Delete</span></button>`
              : ''
          }
          <button class="cms-btn cms-btn--primary" type="button" data-action="save-editor" data-editor-save disabled>${icon('save', 14)}<span class="cms-btn-label">Save changes</span></button>
        </div>
      </div>
      <div class="cms-tabs" role="tablist">
        <button class="cms-tab is-active" type="button" role="tab" aria-selected="true" data-action="editor-tab" data-tab="edit">Editor</button>
        <button class="cms-tab" type="button" role="tab" aria-selected="false" data-action="editor-tab" data-tab="diff">Changes</button>
      </div>
      <div class="cms-alert cms-alert--error cms-editor-error" data-editor-error hidden></div>
    `;
  }

  private inputField(
    name: string,
    label: string,
    value: string,
    options: {
      type?: string;
      placeholder?: string;
      hint?: string;
      mono?: boolean;
      full?: boolean;
      required?: boolean;
      readonly?: boolean;
      min?: string;
    } = {}
  ): string {
    return `
      <label class="cms-field ${options.full ? 'cms-field--full' : ''}">
        <span class="cms-label">${escapeHtml(label)}${options.required ? ' <em>*</em>' : ''}</span>
        <input
          class="cms-input ${options.mono ? 'cms-input--mono' : ''}"
          type="${options.type || 'text'}"
          name="${escapeHtml(name)}"
          value="${escapeHtml(value)}"
          placeholder="${escapeHtml(options.placeholder || '')}"
          ${options.required ? 'required' : ''}
          ${options.readonly ? 'readonly' : ''}
          ${options.min ? `min="${escapeHtml(options.min)}"` : ''}
          spellcheck="false"
          autocomplete="off"
        />
        ${options.hint ? `<span class="cms-hint">${escapeHtml(options.hint)}</span>` : ''}
      </label>
    `;
  }

  private textareaField(
    name: string,
    label: string,
    value: string,
    options: {
      rows?: number;
      hint?: string;
      mono?: boolean;
      full?: boolean;
      code?: boolean;
    } = {}
  ): string {
    return `
      <label class="cms-field ${options.full === false ? '' : 'cms-field--full'}">
        <span class="cms-label">${escapeHtml(label)}</span>
        <textarea
          class="cms-textarea ${options.mono ? 'cms-input--mono' : ''} ${options.code ? 'cms-textarea--code' : ''}"
          name="${escapeHtml(name)}"
          rows="${options.rows || 3}"
          spellcheck="false"
        >${escapeHtml(value)}</textarea>
        ${options.hint ? `<span class="cms-hint">${escapeHtml(options.hint)}</span>` : ''}
      </label>
    `;
  }

  private checkboxField(
    name: string,
    label: string,
    checked: boolean,
    hint = ''
  ): string {
    return `
      <label class="cms-check cms-check--card">
        <input type="checkbox" name="${escapeHtml(name)}" ${checked ? 'checked' : ''} />
        <span>
          <strong>${escapeHtml(label)}</strong>
          ${hint ? `<small>${escapeHtml(hint)}</small>` : ''}
        </span>
      </label>
    `;
  }

  private renderEditor(model: EditorModel): void {
    const editor = this.editor;
    if (!editor || editor.section === 'site') return;
    const section = editor.section;
    const title = editor.isNew
      ? `New ${section === 'posts' ? 'post' : 'project'}`
      : model.title || editor.slug;
    const pathLabel = editor.isNew
      ? `${SECTION_DIRS[section]}/<slug>.md`
      : editor.path;
    const subtitle = `<code>${escapeHtml(pathLabel)}</code><span class="cms-dot">·</span>${escapeHtml(this.branch)}`;

    const fields =
      section === 'posts'
        ? `
          <div class="cms-form-grid">
            ${this.inputField('title', 'Title', model.title, { required: true, full: true, placeholder: 'Post title' })}
            ${this.inputField(
              'slug',
              'Slug',
              editor.isNew ? model.slug : editor.slug,
              {
                mono: true,
                readonly: !editor.isNew,
                hint: editor.isNew ? 'Used as the filename and URL.' : 'Filename is fixed after creation.',
                placeholder: 'my-post-slug',
              }
            )}
            ${this.inputField('date', 'Date', model.date, { type: 'date', required: true })}
            ${this.inputField('updated', 'Updated', model.updated, { type: 'date' })}
            ${this.textareaField('description', 'Description', model.description, { rows: 2, hint: 'Shown in lists, search and meta tags.' })}
            ${this.inputField('thumbnail', 'Thumbnail URL', model.thumbnail, { placeholder: '/images/…', full: true })}
            ${this.inputField('keywords', 'Keywords', model.keywords, { full: true, placeholder: 'astro, web, design', hint: 'Comma separated.' })}
            <div class="cms-field cms-field--full">
              ${this.checkboxField('draft', 'Draft', model.draft, 'Draft posts are hidden on the site, but still listed here.')}
            </div>
          </div>
          <div class="cms-form-section">
            ${this.textareaField('body', 'Markdown', model.body, { rows: 20, code: true, hint: 'Markdown body. Code blocks get copy buttons automatically.' })}
          </div>
        `
        : `
          <div class="cms-form-grid">
            ${this.inputField('title', 'Title', model.title, { required: true, full: true, placeholder: 'Project title' })}
            ${this.inputField(
              'slug',
              'Slug',
              editor.isNew ? model.slug : editor.slug,
              {
                mono: true,
                readonly: !editor.isNew,
                hint: editor.isNew ? 'Used as the filename and URL.' : 'Filename is fixed after creation.',
                placeholder: 'my-project',
              }
            )}
            ${this.inputField('priority', 'Priority', model.priority, { hint: 'Higher numbers are shown first.', placeholder: '0' })}
            ${this.textareaField('description', 'Description', model.description, { rows: 2, hint: 'Shown in the project list and search.' })}
            ${this.inputField('website', 'Website', model.website, { type: 'url', placeholder: 'https://…' })}
            ${this.inputField('github', 'GitHub', model.github, { type: 'url', placeholder: 'https://github.com/…' })}
            ${this.inputField('redirect', 'Redirect', model.redirect, { type: 'url', placeholder: 'https://…', hint: 'Optional. List/search links go straight to this URL instead of the detail page.' })}
            ${this.inputField('link', 'Legacy link', model.link, { type: 'url', placeholder: 'https://…', hint: 'Fallback used when Website/GitHub are empty.' })}
            ${this.inputField('version', 'Version', model.version, { placeholder: 'v0.1.1' })}
            ${this.inputField('versionLabel', 'Version label', model.versionLabel, { placeholder: 'npm' })}
            ${this.inputField('license', 'License', model.license, { placeholder: 'GPL v3' })}
            ${this.inputField('updated', 'Updated', model.updated, { type: 'date' })}
            ${this.inputField('tech', 'Tech tags', model.tech, { full: true, placeholder: 'Vue.js, JS, CSS3', hint: 'Comma separated.' })}
            <div class="cms-field cms-field--full cms-check-row">
              ${this.checkboxField('featured', 'Featured', model.featured, 'Featured projects appear first on the homepage.')}
              ${this.checkboxField('draft', 'Draft', model.draft, 'Draft projects are hidden on the site.')}
            </div>
          </div>
          <div class="cms-form-section">
            ${this.textareaField('body', 'Markdown', model.body, { rows: 20, code: true, hint: 'Markdown body shown on the project page.' })}
          </div>
        `;

    const main = `
      ${this.editorHeaderHtml(section, title, subtitle)}
      <div data-editor-pane="edit">
        <form class="cms-panel cms-editor-form" data-editor-form autocomplete="off">
          ${fields}
        </form>
      </div>
      <div data-editor-pane="diff" hidden>
        <div class="cms-panel cms-diff-panel" data-editor-diff></div>
      </div>
    `;
    this.setShell(main);
    this.refreshDirtyState();
  }

  private gpgFieldHtml(
    field: (typeof SITE_FIELD_GROUPS)[number]['fields'][number],
    value: string
  ): string {
    return `
      <div class="cms-field cms-field--full cms-gpg-field">
        <div class="cms-gpg-head">
          <div class="cms-gpg-copy">
            <span class="cms-label">${escapeHtml(field.label)}</span>
            <span class="cms-gpg-status" data-gpg-status>No key uploaded yet.</span>
          </div>
          <div class="cms-gpg-actions">
            <label class="cms-btn cms-btn--ghost cms-btn--sm cms-file-btn">
              ${icon('upload', 14)}<span>Upload .asc</span>
              <input class="cms-file-input" type="file" accept=".asc,application/pgp-keys" data-gpg-file aria-label="Upload .asc GPG public key" />
            </label>
            <button class="cms-btn cms-btn--ghost cms-btn--sm cms-btn--danger" type="button" data-action="clear-gpg-key" disabled>${icon('x', 14)}<span>Remove</span></button>
          </div>
        </div>
        <textarea
          class="cms-textarea cms-input--mono cms-gpg-textarea"
          name="site-${escapeHtml(field.key)}"
          rows="${field.rows || 7}"
          placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----&#10;…&#10;-----END PGP PUBLIC KEY BLOCK-----"
          spellcheck="false"
        >${escapeHtml(value)}</textarea>
        ${field.hint ? `<span class="cms-hint">${escapeHtml(field.hint)}</span>` : ''}
      </div>
    `;
  }

  private siteFieldHtml(
    field: (typeof SITE_FIELD_GROUPS)[number]['fields'][number],
    value: string
  ): string {
    const full = field.full === true;
    if (field.kind === 'gpg') {
      return this.gpgFieldHtml(field, value);
    }
    if (field.kind === 'textarea') {
      return this.textareaField(`site-${field.key}`, field.label, value, {
        rows: field.rows || 2,
        hint: field.hint,
        full,
      });
    }
    return this.inputField(`site-${field.key}`, field.label, value, {
      type: field.kind === 'url' ? 'url' : field.kind === 'email' ? 'email' : 'text',
      placeholder: field.placeholder,
      hint: field.hint,
      full,
    });
  }

  private renderSiteEditor(raw: string): void {
    const editor = this.editor;
    if (!editor) return;
    const model = siteModelFromRaw(raw);
    const subtitle = `<code>${escapeHtml(editor.path)}</code><span class="cms-dot">·</span>${escapeHtml(this.branch)}`;
    const groups = SITE_FIELD_GROUPS.map(
      (group) => `
        <div class="cms-form-section cms-site-section">
          <h3 class="cms-form-section-title">${escapeHtml(group.title)}</h3>
          <div class="cms-form-grid">
            ${group.fields
              .map((field) => this.siteFieldHtml(field, model.fields[field.key] ?? ''))
              .join('')}
          </div>
        </div>
      `
    ).join('');
    const links = model.links
      .map((link) => this.siteLinkRowHtml(link))
      .join('');
    const main = `
      ${this.editorHeaderHtml('site', 'Site settings', subtitle)}
      <div data-editor-pane="edit">
        <div class="cms-mode-bar">
          <div class="cms-segmented" role="tablist" aria-label="Site settings editor mode">
            <button class="cms-segment is-active" type="button" role="tab" aria-selected="true" data-action="site-mode" data-mode="form">Form</button>
            <button class="cms-segment" type="button" role="tab" aria-selected="false" data-action="site-mode" data-mode="raw">Raw YAML</button>
          </div>
          <span class="cms-hint">Fill in the fields, or switch to Raw YAML to edit config.yaml directly.</span>
        </div>
        <form class="cms-panel cms-editor-form" data-editor-form autocomplete="off">
          <div data-site-pane="form">
            ${groups}
            <div class="cms-form-section cms-site-section">
              <h3 class="cms-form-section-title">Social links</h3>
              <p class="cms-hint cms-site-section-hint">Order controls where each link appears; higher priority comes first.</p>
              <div class="cms-site-links" data-site-links>${links}</div>
              <p class="cms-hint" data-site-links-empty ${model.links.length ? 'hidden' : ''}>No social links yet.</p>
              <button class="cms-btn cms-btn--ghost cms-btn--sm" type="button" data-action="add-site-link">${icon('plus', 14)} Add link</button>
            </div>
          </div>
          <div data-site-pane="raw" hidden>
            ${this.textareaField('site-yaml', 'config.yaml', raw, {
              rows: 28,
              code: true,
              mono: true,
              hint: 'Raw YAML. Changes are validated before committing.',
            })}
          </div>
        </form>
      </div>
      <div data-editor-pane="diff" hidden>
        <div class="cms-panel cms-diff-panel" data-editor-diff></div>
      </div>
    `;
    this.setShell(main);
    this.updateGpgFieldState();
    this.refreshDirtyState();
  }

  private renderEditorDiff(): void {
    const editor = this.editor;
    const container = this.root.querySelector<HTMLElement>('[data-editor-diff]');
    if (!editor || !container) return;
    const oldText = editor.originalText;
    const newText = this.getEditorText();
    const result = diffText(oldText, newText, 'current', 'edited');
    if (result.empty) {
      container.innerHTML = emptyDiffHtml(
        editor.isNew
          ? 'Fill in the form to see the new file content.'
          : 'No changes compared to the current file.'
      );
      return;
    }
    container.innerHTML = `
      <div class="cms-diff-summary">
        <span>Unsaved changes</span>
        <span class="cms-diff-stats">
          <span class="cms-diff-add">+${result.stats.additions}</span>
          <span class="cms-diff-del">-${result.stats.deletions}</span>
        </span>
      </div>
      ${this.diffLinesHtml(result.html)}
    `;
  }

  private diffLinesHtml(html: string): string {
    return `<div class="cms-diff-scroll"><div class="cms-diff">${html}</div></div>`;
  }

  /* ---------------------------------------------------------------- */
  /* Commit / delete / history                                         */
  /* ---------------------------------------------------------------- */

  private async openCommitModal(): Promise<void> {
    const editor = this.editor;
    if (!editor) return;
    this.showEditorError('');

    let message = '';
    let sectionLabel = '';
    let slug = editor.slug;

    if (editor.section === 'site') {
      const raw = this.getEditorText();
      const error = validateSiteConfig(raw);
      if (error) {
        this.showEditorError(error);
        return;
      }
      message = defaultCommitMessage('site', basename(SITE_CONFIG_PATH));
      sectionLabel = SITE_CONFIG_PATH;
    } else {
      const model = this.modelFromDom();
      slug = editor.isNew ? model.slug.trim() : editor.slug;
      model.slug = slug;
      let files: SectionFile[];
      try {
        files = await this.loadSection(editor.section);
      } catch (error) {
        this.showEditorError(errorMessage(error));
        return;
      }
      const existingSlugs = new Set(files.map((file) => file.slug));
      if (!editor.isNew) existingSlugs.delete(editor.slug);
      const errors = validateModel(editor.section, model, {
        isNew: editor.isNew,
        slug,
        existingSlugs,
      });
      if (errors.length) {
        this.showEditorError(errors.join(' '));
        return;
      }
      const fileName = editor.isNew
        ? `${slug || 'untitled'}.md`
        : basename(editor.path);
      message = defaultCommitMessage(editor.section, fileName);
      sectionLabel = editor.isNew
        ? `${SECTION_DIRS[editor.section]}/${slug}.md`
        : editor.path;
    }

    if (!this.isDirty()) {
      this.toast('No changes to commit.', 'info');
      return;
    }

    const text = this.getEditorText();
    const diff = diffText(editor.originalText, text, 'current', 'edited');
    const modal = this.openModal(
      'Commit changes',
      `
        <form class="cms-form" data-modal-form="commit">
          <div class="cms-commit-target">
            <span class="cms-chip">${icon('file-text', 12)} ${escapeHtml(sectionLabel)}</span>
            <span class="cms-chip">${icon('git-commit', 12)} ${escapeHtml(this.branch)}</span>
          </div>
          ${
            diff.empty
              ? emptyDiffHtml('No textual changes.')
              : `<div class="cms-diff-summary"><span>Changes</span><span class="cms-diff-stats"><span class="cms-diff-add">+${diff.stats.additions}</span><span class="cms-diff-del">-${diff.stats.deletions}</span></span></div>${this.diffLinesHtml(diff.html)}`
          }
          <label class="cms-field cms-field--full">
            <span class="cms-label">Commit message</span>
            <input class="cms-input" type="text" name="commit-message" value="${escapeHtml(message)}" required />
          </label>
          <div class="cms-alert cms-alert--error" data-modal-error hidden></div>
          <div class="cms-modal-actions">
            <button class="cms-btn cms-btn--ghost" type="button" data-modal-cancel>Cancel</button>
            <button class="cms-btn cms-btn--primary" type="submit" data-modal-submit>${icon('check', 15)} Commit to ${escapeHtml(this.branch)}</button>
          </div>
        </form>
      `
    );

    const form = modal.body.querySelector<HTMLFormElement>('form');
    if (!form) return;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.commitEditorChange(form);
    });
  }

  private async commitEditorChange(form: HTMLFormElement): Promise<void> {
    const editor = this.editor;
    if (!editor) return;
    const session = this.requireSession();
    const messageInput = form.querySelector<HTMLInputElement>(
      'input[name="commit-message"]'
    );
    const message = messageInput?.value.trim() || '';
    const errorBox = form.querySelector<HTMLElement>('[data-modal-error]');
    const submit = form.querySelector<HTMLButtonElement>('[data-modal-submit]');

    if (!message) {
      if (errorBox) {
        errorBox.textContent = 'Commit message is required.';
        errorBox.hidden = false;
      }
      return;
    }
    if (submit) {
      submit.disabled = true;
      submit.classList.add('is-busy');
    }

    try {
      const text = this.getEditorText();
      let path = editor.path;
      let slug = editor.slug;
      if (editor.section === 'site') {
        path = SITE_CONFIG_PATH;
      } else {
        const model = this.modelFromDom();
        slug = editor.isNew ? model.slug.trim() : editor.slug;
        path = editor.isNew ? `${SECTION_DIRS[editor.section]}/${slug}.md` : editor.path;
      }

      const result = await putFile(
        session.token,
        this.owner,
        this.repoName,
        path,
        text,
        message,
        this.branch,
        editor.isNew ? undefined : editor.fileSha || undefined
      );

      const saved: ContentFile = {
        path,
        name: basename(path),
        sha: result.contentSha,
        text,
        htmlUrl: result.contentUrl ?? editor.htmlUrl,
      };
      this.files.set(path, saved);
      if (editor.section !== 'site') {
        this.updateSectionFile(editor.section, saved);
      }

      this.closeModal();
      this.toast(`Committed ${result.commitSha.slice(0, 7)}`, 'success');

      if (editor.section === 'site') {
        this.editor = null;
        this.dirty = false;
        await this.renderRoute();
      } else {
        const wasNew = editor.isNew;
        if (wasNew) {
          this.route = { name: 'edit', section: editor.section, slug, isNew: false };
          history.replaceState(null, '', routeHash(this.route));
        }
        this.editor = null;
        this.dirty = false;
        await this.renderRoute();
      }
    } catch (error) {
      if (errorBox) {
        errorBox.textContent = errorMessage(error);
        errorBox.hidden = false;
      }
      if (submit) {
        submit.disabled = false;
        submit.classList.remove('is-busy');
      }
    }
  }

  private async openDeleteModal(): Promise<void> {
    const editor = this.editor;
    if (!editor || editor.section === 'site' || editor.isNew) return;
    const section = editor.section;
    const slug = editor.slug;
    const modal = this.openModal(
      'Delete file',
      `
        <form class="cms-form" data-modal-form="delete">
          <div class="cms-alert cms-alert--error">
            This removes <code>${escapeHtml(editor.path)}</code> in a new commit. Git history keeps the old versions.
          </div>
          <label class="cms-field cms-field--full">
            <span class="cms-label">Commit message</span>
            <input class="cms-input" type="text" name="commit-message" value="${escapeHtml(defaultCommitMessage(section, basename(editor.path)))}" required />
          </label>
          <div class="cms-alert cms-alert--error" data-modal-error hidden></div>
          <div class="cms-modal-actions">
            <button class="cms-btn cms-btn--ghost" type="button" data-modal-cancel>Cancel</button>
            <button class="cms-btn cms-btn--primary cms-btn--danger-solid" type="submit" data-modal-submit>${icon('trash', 14)} Delete file</button>
          </div>
        </form>
      `
    );
    const form = modal.body.querySelector<HTMLFormElement>('form');
    if (!form) return;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.deleteCurrentFile(form, section, slug);
    });
  }

  private async deleteCurrentFile(
    form: HTMLFormElement,
    section: Section,
    slug: string
  ): Promise<void> {
    const editor = this.editor;
    if (!editor) return;
    const session = this.requireSession();
    const messageInput = form.querySelector<HTMLInputElement>(
      'input[name="commit-message"]'
    );
    const message = messageInput?.value.trim() || '';
    const errorBox = form.querySelector<HTMLElement>('[data-modal-error]');
    const submit = form.querySelector<HTMLButtonElement>('[data-modal-submit]');
    if (!message) {
      if (errorBox) {
        errorBox.textContent = 'Commit message is required.';
        errorBox.hidden = false;
      }
      return;
    }
    if (submit) submit.disabled = true;
    try {
      await deleteFile(
        session.token,
        this.owner,
        this.repoName,
        editor.path,
        message,
        this.branch,
        editor.fileSha || ''
      );
      this.files.delete(editor.path);
      const list = this.sectionLists.get(section);
      if (list) {
        this.sectionLists.set(
          section,
          list.filter((file) => file.path !== editor.path)
        );
      }
      this.closeModal();
      this.editor = null;
      this.dirty = false;
      this.toast(`Deleted ${slug}`, 'success');
      this.route = { name: 'list', section };
      history.replaceState(null, '', `#/${section}`);
      await this.renderRoute();
    } catch (error) {
      if (errorBox) {
        errorBox.textContent = errorMessage(error);
        errorBox.hidden = false;
      }
      if (submit) submit.disabled = false;
    }
  }

  private async openHistoryDialog(
    path: string,
    restoreEnabled: boolean
  ): Promise<void> {
    if (!this.session) return;
    this.closeModal();
    const modal = this.openModal(
      'File history',
      `<div class="cms-modal-loading"><span class="cms-spinner"></span> Loading history…</div>`
    );
    modal.body.innerHTML = `<div class="cms-history-path"><code>${escapeHtml(path)}</code></div><div class="cms-modal-loading"><span class="cms-spinner"></span> Loading history…</div>`;
    try {
      const session = this.requireSession();
      const commits = await listCommits(
        session.token,
        this.owner,
        this.repoName,
        this.branch,
        { path, perPage: 20 }
      );
      if (!modal.dialog.isConnected) return;
      const restoreAttr = restoreEnabled ? 'true' : 'false';
      const listHtml = commits.length
        ? `<div class="cms-commit-list">${commits
            .map((commit) => {
              const message = commit.commit.message.split('\n')[0] || '(no message)';
              const author = commit.commit.author?.name || commit.author?.login || 'Unknown';
              const date = commit.commit.author?.date || commit.commit.committer?.date || '';
              const avatar = commit.author?.avatar_url
                ? `<img class="cms-avatar" src="${escapeHtml(commit.author.avatar_url)}" alt="" width="24" height="24" />`
                : `<span class="cms-avatar cms-avatar--fallback">${escapeHtml(author.slice(0, 1).toUpperCase())}</span>`;
              return `
                <button
                  class="cms-commit-row"
                  type="button"
                  data-action="open-commit"
                  data-sha="${escapeHtml(commit.sha)}"
                  data-filter-path="${escapeHtml(path)}"
                  data-restore-path="${escapeHtml(path)}"
                  data-restore-enabled="${restoreAttr}"
                  data-back-history="${escapeHtml(path)}"
                >
                  ${avatar}
                  <span class="cms-commit-main">
                    <span class="cms-commit-msg">${escapeHtml(message)}</span>
                    <span class="cms-commit-meta">${escapeHtml(author)} · ${escapeHtml(formatRelativeDate(date))}</span>
                  </span>
                  <code class="cms-commit-sha">${escapeHtml(commit.sha.slice(0, 7))}</code>
                  ${icon('chevron-right', 15)}
                </button>`;
            })
            .join('')}</div>`
        : `<div class="cms-empty cms-empty--small">${icon('history', 20)}<span>No commits for this file yet.</span></div>`;
      modal.body.innerHTML = `
        <div class="cms-history-path"><code>${escapeHtml(path)}</code></div>
        ${listHtml}
        <div class="cms-modal-actions">
          <button class="cms-btn cms-btn--ghost" type="button" data-modal-cancel>Close</button>
        </div>
      `;
    } catch (error) {
      if (modal.dialog.isConnected) {
        modal.body.innerHTML = `<div class="cms-alert cms-alert--error">${escapeHtml(errorMessage(error))}</div><div class="cms-modal-actions"><button class="cms-btn cms-btn--ghost" type="button" data-modal-cancel>Close</button></div>`;
      }
    }
  }

  private async openCommitDialog(
    sha: string,
    options: {
      filterPath?: string | null;
      restorePath?: string | null;
      backHistoryPath?: string | null;
    } = {}
  ): Promise<void> {
    if (!this.session) return;
    this.closeModal();
    const modal = this.openModal(
      'Commit',
      `<div class="cms-modal-loading"><span class="cms-spinner"></span> Loading commit…</div>`
    );
    try {
      const session = this.requireSession();
      const commit = await getCommit(session.token, this.owner, this.repoName, sha);
      if (!modal.dialog.isConnected) return;
      modal.body.innerHTML = this.commitDetailHtml(commit, options);
    } catch (error) {
      if (modal.dialog.isConnected) {
        modal.body.innerHTML = `<div class="cms-alert cms-alert--error">${escapeHtml(errorMessage(error))}</div><div class="cms-modal-actions"><button class="cms-btn cms-btn--ghost" type="button" data-modal-cancel>Close</button></div>`;
      }
    }
  }

  private commitDetailHtml(
    commit: GithubCommitDetail,
    options: {
      filterPath?: string | null;
      restorePath?: string | null;
      backHistoryPath?: string | null;
    }
  ): string {
    const message = commit.commit.message || '';
    const firstLine = message.split('\n')[0] || '(no message)';
    const rest = message.split('\n').slice(1).join('\n').trim();
    const author = commit.commit.author?.name || commit.author?.login || 'Unknown';
    const date = commit.commit.author?.date || commit.commit.committer?.date || '';
    const avatar = commit.author?.avatar_url
      ? `<img class="cms-avatar" src="${escapeHtml(commit.author.avatar_url)}" alt="" width="28" height="28" />`
      : `<span class="cms-avatar cms-avatar--fallback">${escapeHtml(author.slice(0, 1).toUpperCase())}</span>`;

    let files = commit.files || [];
    if (options.filterPath) {
      files = files.filter(
        (file) =>
          file.filename === options.filterPath ||
          file.previous_filename === options.filterPath
      );
    }

    const filesHtml = files.length
      ? files
          .map((file) => {
            const patchHtml = file.patch
              ? this.diffLinesHtml(renderUnifiedPatch(file.patch).html)
              : emptyDiffHtml('Diff not available (binary file or too large).');
            return `
              <div class="cms-commit-file">
                <div class="cms-commit-file-head">
                  <span class="cms-commit-filename">${escapeHtml(file.filename)}</span>
                  <span class="cms-commit-file-meta">
                    <span class="cms-status cms-status--${escapeHtml(file.status)}">${escapeHtml(file.status)}</span>
                    <span class="cms-diff-add">+${file.additions}</span>
                    <span class="cms-diff-del">-${file.deletions}</span>
                  </span>
                </div>
                ${patchHtml}
              </div>`;
          })
          .join('')
      : `<div class="cms-empty cms-empty--small">${icon('file-text', 18)}<span>No file changes to display.</span></div>`;

    const backButton = options.backHistoryPath
      ? `<button class="cms-btn cms-btn--ghost" type="button" data-action="open-history" data-path="${escapeHtml(options.backHistoryPath)}" data-restore="true">${icon('arrow-left', 14)} Back to history</button>`
      : '';
    const restoreButton = options.restorePath
      ? `<button class="cms-btn cms-btn--primary" type="button" data-action="restore-version" data-sha="${escapeHtml(commit.sha)}" data-path="${escapeHtml(options.restorePath)}">${icon('refresh', 14)} Load this version</button>`
      : '';

    return `
      <div class="cms-commit-detail">
        <div class="cms-commit-detail-head">
          ${avatar}
          <div class="cms-commit-detail-text">
            <h3>${escapeHtml(firstLine)}</h3>
            <div class="cms-commit-detail-meta">
              ${escapeHtml(author)} · ${escapeHtml(formatDateShort(date))}
              · <code>${escapeHtml(commit.sha.slice(0, 7))}</code>
              · <a class="cms-link" href="${escapeHtml(commit.html_url)}" target="_blank" rel="noopener noreferrer">GitHub ${icon('external', 11)}</a>
            </div>
            ${rest ? `<pre class="cms-commit-message">${escapeHtml(rest)}</pre>` : ''}
          </div>
        </div>
        <div class="cms-commit-detail-actions">
          ${backButton}
          ${restoreButton}
        </div>
        ${filesHtml}
        <div class="cms-modal-actions">
          <button class="cms-btn cms-btn--ghost" type="button" data-modal-cancel>Close</button>
        </div>
      </div>
    `;
  }

  private async restoreVersion(sha: string, path: string): Promise<void> {
    const editor = this.editor;
    if (!editor || !this.session) return;
    const session = this.requireSession();
    try {
      let file: ContentFile;
      let resolvedSha = sha;
      try {
        file = await getFile(
          session.token,
          this.owner,
          this.repoName,
          path,
          sha
        );
      } catch (error) {
        if (error instanceof GitHubError && error.status === 404) {
          const commit = await getCommit(
            session.token,
            this.owner,
            this.repoName,
            sha
          );
          const parent = commit.parents?.[0]?.sha;
          if (!parent) throw error;
          file = await getFile(
            session.token,
            this.owner,
            this.repoName,
            path,
            parent
          );
          resolvedSha = parent;
        } else {
          throw error;
        }
      }
      this.closeModal();
      if (editor.section === 'site') {
        editor.siteBaseText = file.text;
        const area = this.root.querySelector<HTMLTextAreaElement>(
          'textarea[name="site-yaml"]'
        );
        if (area) area.value = file.text;
        if ((editor.siteMode || 'form') === 'form') {
          this.populateSiteForm(siteModelFromRaw(file.text));
        }
      } else {
        const model = modelFromContent(editor.section, file.text);
        model.slug = editor.slug;
        this.populateEditorForm(model);
      }
      this.switchEditorTab('edit');
      this.refreshDirtyState();
      this.toast(`Loaded ${resolvedSha.slice(0, 7)} as unsaved changes`, 'info');
    } catch (error) {
      this.toast(errorMessage(error), 'error');
    }
  }

  private switchEditorTab(tab: 'edit' | 'diff'): void {
    this.root
      .querySelectorAll<HTMLElement>('[data-editor-pane]')
      .forEach((pane) => {
        pane.hidden = pane.dataset.editorPane !== tab;
      });
    this.root
      .querySelectorAll<HTMLButtonElement>('[data-action="editor-tab"]')
      .forEach((button) => {
        const active = button.dataset.tab === tab;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', String(active));
      });
    if (tab === 'diff') this.renderEditorDiff();
  }

  /* ---------------------------------------------------------------- */
  /* Modal & toast                                                     */
  /* ---------------------------------------------------------------- */

  private openModal(title: string, bodyHtml: string): ModalHandle {
    this.modal = null;
    this.root.querySelectorAll<HTMLDialogElement>('dialog.cms-dialog').forEach((dialog) => {
      if (dialog.open) dialog.close();
      dialog.remove();
    });
    const dialog = document.createElement('dialog');
    dialog.className = 'cms-dialog';
    dialog.innerHTML = `
      <div class="cms-dialog-card">
        <div class="cms-dialog-head">
          <h2>${escapeHtml(title)}</h2>
          <button class="cms-icon-btn" type="button" data-modal-close aria-label="Close">${icon('x', 17)}</button>
        </div>
        <div class="cms-dialog-body"></div>
      </div>
    `;
    const body = dialog.querySelector<HTMLElement>('.cms-dialog-body');
    if (!body) throw new Error('Modal body missing.');
    body.innerHTML = bodyHtml;
    const requestClose = (): void => this.dismissDialog(dialog);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) {
        requestClose();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target?.closest('[data-modal-close]') ||
        target?.closest('[data-modal-cancel]')
      ) {
        requestClose();
      }
    });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      requestClose();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (this.modal === dialog) this.modal = null;
    });
    this.root.appendChild(dialog);
    this.modal = dialog;
    dialog.showModal();
    void dialog.offsetWidth;
    dialog.classList.add('is-open');
    return {
      dialog,
      body,
      close: () => this.dismissDialog(dialog),
    };
  }

  private dismissDialog(dialog: HTMLDialogElement): void {
    if (!dialog.isConnected || dialog.classList.contains('is-closing')) return;
    dialog.classList.remove('is-open');
    dialog.classList.add('is-closing');
    window.setTimeout(() => {
      if (dialog.open) dialog.close();
      else {
        dialog.remove();
        if (this.modal === dialog) this.modal = null;
      }
    }, 170);
  }

  private closeModal(immediate = false): void {
    const dialog = this.modal;
    if (!dialog) return;
    this.modal = null;
    if (immediate) {
      if (dialog.open) dialog.close();
      dialog.remove();
      return;
    }
    this.dismissDialog(dialog);
  }

  private toast(message: string, kind: 'success' | 'error' | 'info' = 'success'): void {
    const existing = document.querySelectorAll('.cms-toast');
    existing.forEach((node) => node.remove());
    const el = document.createElement('div');
    el.className = `cms-toast cms-toast--${kind}`;
    el.setAttribute('role', 'status');
    el.innerHTML = `${icon(kind === 'error' ? 'alert' : kind === 'info' ? 'info' : 'check', 15)}<span>${escapeHtml(message)}</span>`;
    document.body.appendChild(el);
    window.setTimeout(() => {
      el.classList.add('is-leaving');
      window.setTimeout(() => el.remove(), 200);
    }, 2800);
  }

  /* ---------------------------------------------------------------- */
  /* Action dispatch                                                   */
  /* ---------------------------------------------------------------- */

  private async handleAction(
    action: string,
    el: HTMLElement,
    _event: Event
  ): Promise<void> {
    switch (action) {
      case 'logout':
        this.logout();
        break;
      case 'reset-auth':
        this.deniedUser = null;
        this.authError = '';
        this.renderLogin();
        break;
      case 'retry-route':
        await this.renderRoute();
        break;
      case 'editor-tab': {
        const tab = el.dataset.tab;
        if (tab === 'edit' || tab === 'diff') this.switchEditorTab(tab);
        break;
      }
      case 'site-mode': {
        const mode = el.dataset.mode === 'raw' ? 'raw' : 'form';
        this.setSiteMode(mode);
        break;
      }
      case 'add-site-link': {
        const list = this.root.querySelector<HTMLElement>('[data-site-links]');
        if (!list) break;
        list.insertAdjacentHTML(
          'beforeend',
          this.siteLinkRowHtml({
            platform: 'fa-solid fa-globe',
            url: '',
            priority: '0',
            isCopyable: false,
            copyValue: '',
          })
        );
        this.updateSiteLinksEmpty();
        this.refreshDirtyState();
        const diffPane = this.root.querySelector<HTMLElement>('[data-editor-pane="diff"]');
        if (diffPane && !diffPane.hidden) this.renderEditorDiff();
        break;
      }
      case 'remove-site-link': {
        el.closest('[data-site-link]')?.remove();
        this.updateSiteLinksEmpty();
        this.refreshDirtyState();
        const diffPane = this.root.querySelector<HTMLElement>('[data-editor-pane="diff"]');
        if (diffPane && !diffPane.hidden) this.renderEditorDiff();
        break;
      }
      case 'clear-gpg-key': {
        const area = this.root.querySelector<HTMLTextAreaElement>(
          'textarea[name="site-gpgPublicKey"]'
        );
        if (!area) break;
        area.value = '';
        this.updateGpgFieldState();
        this.handleEditorInput(area);
        break;
      }
      case 'save-editor':
        await this.openCommitModal();
        break;
      case 'delete-file':
        await this.openDeleteModal();
        break;
      case 'open-history': {
        const path = el.dataset.path || this.editor?.path || '';
        if (path) {
          const restore = el.dataset.restore !== 'false';
          await this.openHistoryDialog(path, restore);
        }
        break;
      }
      case 'open-commit': {
        const sha = el.dataset.sha || '';
        if (!sha) break;
        await this.openCommitDialog(sha, {
          filterPath: el.dataset.filterPath || null,
          restorePath:
            el.dataset.restoreEnabled === 'false'
              ? null
              : el.dataset.restorePath || null,
          backHistoryPath: el.dataset.backHistory || null,
        });
        break;
      }
      case 'restore-version': {
        const sha = el.dataset.sha || '';
        const path = el.dataset.path || '';
        if (sha && path) await this.restoreVersion(sha, path);
        break;
      }
      default:
        break;
    }
  }
}

interface ModalHandle {
  dialog: HTMLDialogElement;
  body: HTMLElement;
  close: () => void;
}

function slugifyValue(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}
