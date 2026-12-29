# Library: a personal knowledge archive

Markdown notes that work offline on your phone and computer and sync through your own private GitHub repository.

## Setup

You need a free GitHub account and **two repositories**:

| Repository | Visibility | Holds |
|---|---|---|
| `library-app` | Public (GitHub Pages on the free plan needs this) | The app code only, never your notes |
| `my-notes` | **Private** | Your notes. The app refuses a public one |

### 1. Put the app online (once)
1. Create `library-app`. Choose *Add file → Upload files* and drag in **everything inside** the unzipped folder, keeping the folders (`js`, `vendor`, `icons`, `tests`). Uploading from a computer is easiest.
2. In that repository: *Settings → Pages → Source: Deploy from a branch → main, / (root) → Save*.
3. After a minute or two the app is at `https://YOURNAME.github.io/library-app/`.

### 2. Create the notes repository and a token
1. Create `my-notes`, set to **Private**. It can be empty.
2. Open <https://github.com/settings/personal-access-tokens/new>.
3. Repository access: **Only select repositories → my-notes**.
4. Permissions: **Contents → Read and write**. Nothing else is needed.
5. Choose an expiry, generate, and copy the token. When it expires, make a new one and paste it in; notes are unaffected.

### 3. Connect each device
Open the app address, then *Sync & backup*, enter `YOURNAME/my-notes` and the token, and press *Connect and sync*.
On a phone, open the browser's *☰* list button first to find *Sync & backup*.

Install it for quick access and offline use:
- **iPhone:** Safari → Share → *Add to Home Screen*. Connect inside the installed app.
- **Android:** Chrome menu → *Install app* / *Add to Home screen*.
- **Computer:** the install icon in Chrome or Edge's address bar, or just bookmark it.

## Everyday use
- **New note:** *New*, or press `n`. `/` jumps to search. Saving is automatic.
- **Search** matches every word across titles, text, categories and tags. Use "quotes" for a phrase.
- **Browse:** select several tags to narrow (all must match) or several categories to widen. ✎ renames one everywhere.
- **Sync** runs on opening, a few seconds after edits, and every minute while open. A closed app does not sync, so glance at "Synced" before switching devices.
- **Delete** moves a note to Trash, where it can be restored.

## How your notes are protected
- Two devices changing **different parts** of a note (title, text, tags and so on) are merged.
- Two devices changing **the same text or title**: the newer one stays, the other is kept as a "conflicted copy". Nothing is discarded.
- A note missing from GitHub is uploaded again; it is never removed from your device for that reason.
- **Backups:** GitHub keeps every synced version (*Version history* under a note), the app keeps 14 daily snapshots on each device, and *Export* gives you a zip of plain `.md` files. Export now and then and keep a copy outside GitHub.

## Good to know
- Deleted notes stay in Trash and in Git history. There is no "erase forever" button.
- Text only: no image attachments. Images linked by web address do show.
- Notes and the token are stored unencrypted in the browser and in your private repository. Don't use a shared computer.
- All your GitHub Pages sites share one web origin, so only publish pages you trust under the same account.
- Clearing browser data removes the local copy. Anything already synced comes back when you reconnect.
- Importing never overwrites; differing notes arrive as "imported copy".

## Changing the app
No build step: edit the files, then raise `library-v1` in `sw.js` and reopen the app twice.
Tests: `node --test tests/*.test.mjs` and `python3 tests/e2e.py`.

Not included yet: the Thought Analysis assistant. It can be added as a separate panel that only reads notes.
