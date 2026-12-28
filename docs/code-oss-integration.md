# Code-OSS Integration — CodeForge

## Goal

Run CodeForge as a **branded Code-OSS** with the embedded AI extension loaded.

## Architecture

```
CodeForge/
├── vscode/                      # microsoft/vscode clone (gitignored)
│   └── product.json             # patched → CodeForge branding
├── extensions/codeforge/        # AI sidebar + full AI platform (source of truth)
└── scripts/
    ├── setup-vscode.mjs         # clone + brand + patches + npm install
    ├── apply-branding.mjs       # product.json branding + Windows/Linux/macOS icons
    ├── apply-vscode-patches.mjs # VS 2026 toolchain recognition, etc.
    ├── sync-builtin-extension.mjs
    ├── bundle-bench-runtime.mjs # Playwright + Chromium into the packaged extension
    └── dev-vscode.mjs           # launch Code-OSS + extension
```

> All AI runtime code lives in `extensions/codeforge/`.

## Prerequisites (Windows)

| Requirement | Details |
|-------------|---------|
| **Node.js** | Exact major from `vscode/.nvmrc` (currently **24.x ≥ 24.18.0**). Extension-only work needs `>= 22.5.0` from root `package.json`. |
| **npm** | Comes with Node 24 |
| **Python 3** | For node-gyp |
| **Visual Studio** | C++ desktop workload + **MSVC Spectre-mitigated libs** (x64/x86) |

### Install Spectre libs (required)

Visual Studio Installer → Modify → Individual components → search **Spectre**:

- MSVC v14x - VS 202x C++ x64/x86 Spectre-mitigated libs
- C++ ATL / MFC Spectre-mitigated libs (if prompted)

Or via elevated installer:

```powershell
$setup = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\setup.exe"
$vs = "C:\Program Files\Microsoft Visual Studio\18\Community"  # adjust path
Start-Process $setup -Verb RunAs -Wait -ArgumentList @(
  "modify","--installPath",$vs,
  "--add","Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre",
  "--add","Microsoft.VisualStudio.Component.VC.ATL.Spectre",
  "--add","Microsoft.VisualStudio.Component.VC.ATLMFC.Spectre",
  "--passive","--norestart"
)
```

> CodeForge patches Code-OSS `preinstall.ts` to accept **Visual Studio 2026** (`18`), which upstream does not list yet.

## One-time setup

```bash
npm run vscode:setup
```

This will:

1. Clone `microsoft/vscode` into `vscode/` (shallow)
2. Apply CodeForge branding
3. Apply toolchain patches (VS 2026)
4. Run full `npm install` (native modules included)

If Code-OSS is already cloned:

```bash
npm run vscode:brand
node scripts/apply-vscode-patches.mjs
npm run vscode:install
```

## Develop / launch

```bash
npm run build:extensions   # compile AI extension
npm run vscode:compile     # compile editor (first time is slow)
npm run vscode:dev         # launch CodeForge with AI sidebar
```

What you should see:

- Product name: **CodeForge**
- Layout: **Explorer left · Editor center · AI Agent right** (Secondary Side Bar)
- Chat modes: **Ask** / **Explore** / **Plan** / **Agent**, model chip, `Ctrl+L` to focus
- Command Palette → **CodeForge AI: Settings**
- Agents window: **CodeForge AI: Open Agents Window**

## Scripts

| Script | Purpose |
|--------|---------|
| `npm run vscode:setup` | Clone + brand + patch + install |
| `npm run vscode:brand` | Re-apply product.json branding and patches |
| `npm run vscode:install` | `npm install` inside `vscode/` |
| `npm run vscode:compile` | `compile-client` |
| `npm run vscode:compile:all` | Full Code-OSS compile |
| `npm run vscode:dev` | Launch the branded editor |
| `npm run vscode:sync-ext` | Copy AI extension into the IDE as built-in |
| `npm run vscode:package:win` | Build portable app + zip + user installer (Windows x64) |
| `npm run vscode:package:win:portable` | Portable folder + zip only |
| `npm run installer:win` | Inno Setup installer from an existing portable folder |
| `npm run vscode:package:mac` | macOS package |
| `npm run vscode:package:linux` | Linux portable folder + tar.gz + zip + `.deb` |
| `npm run vscode:package:linux:portable` | Linux portable folder + tar.gz + zip only |

## Installable product (Windows)

Distribution artifact is an **Inno Setup installer**:

```bash
# Full pipeline (portable + zip + Setup.exe) — 30–90+ min first time
npm run vscode:package:win

# If portable folder already exists:
npm run installer:win
```

Requires [Inno Setup 6+](https://jrsoftware.org/isdl.php) (`winget install JRSoftware.InnoSetup`).

Outputs:

| Artifact | Location |
|----------|----------|
| **Installer (primary)** | `dist/codeforge-win32-x64/CodeForge-Setup-<ver>-win32-x64.exe` |
| Portable app | `VSCode-win32-x64/CodeForge.exe` |
| ZIP | `dist/codeforge-win32-x64/CodeForge-<ver>-win32-x64.zip` |

Installer features: per-user install (no admin by default), Start Menu, optional desktop icon + PATH (`codeforge`), `codeforge://` protocol, uninstaller.

The Windows zip and installer include Playwright and Chromium. The AI sidebar ships **built-in**.

On Windows, Inno Setup can fail with “The system cannot find the path specified” when a Playwright Chromium path exceeds 260 characters. Build the installer from a shorter source path if that happens.

Script reference: [`build/windows/codeforge.iss`](../build/windows/codeforge.iss), [`scripts/build-installer-windows.mjs`](../scripts/build-installer-windows.mjs), [`scripts/package-windows.mjs`](../scripts/package-windows.mjs).

## Installable product (Linux)

Build on Linux or WSL. A Windows `vscode/node_modules` tree cannot be reused.

```bash
# Full pipeline (portable + tar.gz + zip + .deb)
npm run vscode:package:linux
```

Requires `fakeroot`, `dpkg-deb`, `tar`, `zip`, and `unzip`.

Outputs:

| Artifact | Location |
|----------|----------|
| **Installer (primary)** | `dist/codeforge-linux-x64/CodeForge-<ver>-linux-amd64.deb` |
| Portable app | `VSCode-linux-x64/codeforge` |
| tar.gz | `dist/codeforge-linux-x64/CodeForge-<ver>-linux-x64.tar.gz` |
| ZIP | `dist/codeforge-linux-x64/CodeForge-<ver>-linux-x64.zip` |

The `.deb` installs `codeforge` under `/usr/share/codeforge` and does not register a third-party apt repository. Branding overlays live in [`build/linux/`](../build/linux/).

Script reference: [`scripts/package-linux.mjs`](../scripts/package-linux.mjs), [`scripts/build-deb-linux.mjs`](../scripts/build-deb-linux.mjs), [`scripts/smoke-linux-package.mjs`](../scripts/smoke-linux-package.mjs).

## Installable product (macOS)

Build on macOS. The target architecture must match the host: Apple Silicon builds `arm64`, Intel builds `x64`.

```bash
# Full pipeline (CodeForge.app + zip + dmg)
npm run vscode:package:mac -- --arm64
npm run vscode:package:mac -- --x64
```

Requires `ditto` and `hdiutil`.

Outputs:

| Artifact | Location |
|----------|----------|
| **Installer (primary)** | `dist/codeforge-darwin-<arch>/CodeForge-<ver>-darwin-<arch>.dmg` |
| App bundle | `VSCode-darwin-<arch>/CodeForge.app` |
| ZIP | `dist/codeforge-darwin-<arch>/CodeForge-<ver>-darwin-<arch>.zip` |

Open the `.dmg` and drag `CodeForge.app` to Applications. The current build is unsigned, so Gatekeeper may require right-click → Open on first launch. The branded icon is [`resources/icons/mac/code.icns`](../resources/icons/mac/code.icns).

Script reference: [`scripts/package-macos.mjs`](../scripts/package-macos.mjs), [`scripts/smoke-macos-package.mjs`](../scripts/smoke-macos-package.mjs), [`scripts/build-mac-icns.mjs`](../scripts/build-mac-icns.mjs).

## Notes

- `vscode/` is **not committed** (too large). Use `npm run vscode:setup` on each machine.
- Do **not** use `--ignore-scripts` for vscode install — native modules must build.
- First Windows package can take **30–90+ minutes** (Electron download, minify, extensions).
- Version for the installer comes from root `package.json`, not from `product.json`.
- GitHub Release assets are published by [`scripts/publish-github-release.mjs`](../scripts/publish-github-release.mjs): one file at a time, `--clobber`, timeout, and retries.
