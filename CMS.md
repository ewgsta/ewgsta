# Content Studio (`/cms`)

A small Git-based CMS for this site. It edits files in `ewgsta/ewgsta` through the GitHub API and commits each change to the default branch, so every edit is versioned by Git and triggers the normal Pages deploy workflow. It is fully static: no server, OAuth app, or proxy is required.

## Sign in

Open `/cms/` on the site (or `http://localhost:4321/cms/` locally) and paste a GitHub **Personal Access Token**.

After sign-in the CMS checks that your GitHub account has **push** access to `ewgsta/ewgsta`. Accounts without write access are refused.

### Creating a token

Fine-grained token (recommended — least privilege):

1. Open GitHub **Settings → Developer settings → Personal access tokens → Fine-grained tokens** and click **Generate new token**.
   Shortcut: <https://github.com/settings/personal-access-tokens/new>
2. Under **Repository access** choose **Only select repositories** and select `ewgsta/ewgsta`.
3. Under **Repository permissions** set **Contents** to **Read and write**. **Metadata** stays read-only automatically.
4. Pick an expiration you are comfortable with, generate the token, copy it, and paste it into `/cms/`.

Classic token (faster setup, broader scope):

1. Open <https://github.com/settings/tokens/new?scopes=public_repo&description=ewgsta.me%20CMS>.
2. Confirm the **`public_repo`** scope is selected and generate the token.
3. Copy the `ghp_…` value and paste it into `/cms/`.

Tokens can be revoked at any time from GitHub's token settings; the CMS login stops working once the token is revoked or expired.

### How the token is stored

- **Keep me signed in on this device** is checked by default: the token is stored in `localStorage` and survives reloads and browser restarts.
- Uncheck it to store the token in `sessionStorage` only (cleared when the tab closes).
- The token is only kept in this browser and is removed when you click **Sign out** or when GitHub rejects it.
- **Use Sign out on shared devices.** The site is static, so anyone with access to the browser profile can use the stored token until it is revoked or signed out.

## What you can edit

- **Posts** (`src/content/posts/*.md`) — title, slug, description, dates, thumbnail, keywords, draft flag and Markdown body.
- **Projects** (`src/content/projects/*.md`) — all frontmatter fields (links, version/license, tech tags, featured, priority, draft) and Markdown body.
- **Site settings** (`src/content/site/config.yaml`) — structured form or raw YAML with validation before commit. Upload an ASCII-armored `.asc` GPG public key here to show a verified badge and download link (`/ewgsta.asc`) on the home page.

## Versioning & diffs

- **Changes tab** shows a live line-by-line diff of unsaved edits.
- **Save changes** opens a commit dialog with the diff and a prefilled commit message in the form `[e-cms] (section) filename - YYYY-MM-DD` before writing to GitHub.
- **History** on any file lists its commits; open one to inspect the exact patch or **Load this version** back into the editor as an unsaved change.
- The overview lists recent repository commits with full commit diffs.

Files can be created and deleted; every operation is a normal Git commit on the branch you are editing.
