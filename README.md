# ZIP2DESKTOP — Cloud & Desktop Windows Application Converter

ZIP2DESKTOP converts website and web application `.zip` archives into genuine, installable Windows 10/11 (64-bit) desktop applications (`.exe` NSIS installer, Portable `.exe`, and `.msi`) powered by Electron and `electron-builder`.

## Architecture

1. **Web Application + Cloud Windows Build Backend (`src/`, `server.ts`, `server/`)**:
   - Express server running on port `3000` (`tsx server.ts`) with Vite middleware in development and static `dist/` serving in production.
   - Validates uploaded `.zip` archives server-side (`server/zipValidator.ts`) for magic bytes, path traversal (ZIP Slip), symlinks, encryption, disallowed binaries, and decompression bomb thresholds.
   - Stores project payloads securely in temporary GitHub draft Release assets and dispatches `.github/workflows/windows-cloud-build.yml` on `windows-latest` runners (`server/githubCloudBuilder.ts`).
   - Streams live workflow/step progress, fetches real runner logs, supports build cancellation, and verifies downloaded `.exe` PE (`MZ`) headers before streaming to the browser.

2. **GitHub Actions Windows Cloud Worker (`.github/workflows/windows-cloud-build.yml`, `.github/scripts/cloud-win-build.mjs`)**:
   - Runs on `windows-latest` GitHub-hosted Windows runners.
   - Executes: **Analysing Project → Installing Dependencies → Building Website → Packaging Windows Application → Verifying Installer**.
   - Packages the uploaded web project with `electron-template/` using `electron-builder` into NSIS Setup (`.exe`), Portable (`.exe`), and/or `.msi`.

3. **Self-Contained Windows Desktop Software (`desktop-app/`, `.github/workflows/build-zip2desktop-installer.yml`)**:
   - Packages ZIP2DESKTOP itself into `ZIP2DESKTOP-Setup-1.0.0-x64.exe` via `electron-builder` on `windows-latest`.

## Cloud Build Configuration (Server Secrets)

Configure these environment variables on the backend server (never in client/frontend code):

| Variable | Description |
| --- | --- |
| `GITHUB_TOKEN` | GitHub Personal Access Token or Fine-Grained Token with `repo` and `workflow` (`actions:write`, `contents:write`) permissions |
| `GITHUB_OWNER` | GitHub username or organization owning the build repository |
| `GITHUB_REPO` | Repository name containing `.github/workflows/windows-cloud-build.yml` and `.github/scripts/cloud-win-build.mjs` |
| `GITHUB_WORKFLOW_ID` | Optional workflow filename (defaults to `windows-cloud-build.yml`) |
| `GITHUB_REF` | Optional branch/ref to dispatch (defaults to `main`) |

When all required variables are set and the workflow file exists in the repository, the dashboard reports **Cloud Build Engine: Ready**. If any variables are missing, the UI reports **Cloud Build Engine: Not Configured** along with the exact missing variables.

## Backend API Endpoints

- `GET /api/cloud/status` — Checks server-side GitHub Actions readiness without exposing credentials.
- `POST /api/cloud/builds` — Accepts multipart `file` (`.zip`), `config`, and `analysis`, validates the archive, stages `payload.zip`, and dispatches `windows-cloud-build.yml`.
- `GET /api/cloud/builds/:id` — Syncs real workflow run & step status (`Uploading Project`, `Analysing Project`, `Installing Dependencies`, `Building Website`, `Packaging Windows Application`, `Verifying Installer`, `Build Completed`, `Build Failed`).
- `GET /api/cloud/builds/:id/logs` — Returns real runner log output for the build job.
- `POST /api/cloud/builds/:id/cancel` — Cancels the active GitHub Actions run.
- `GET /api/cloud/builds/:id/download` — Downloads and PE-verifies the compiled `.exe` / `.msi` installer from GitHub Actions artifacts.
- `GET /api/cloud/projects` / `DELETE /api/cloud/projects/:id` — Lists or deletes persisted cloud build project records.

## Local Development & Production Start

```bash
npm install
npm run dev       # Runs Express + Vite on port 3000
npm run build     # Builds frontend bundle to dist/
npm run start     # Serves production dist/ + /api/cloud/* on port 3000
```
