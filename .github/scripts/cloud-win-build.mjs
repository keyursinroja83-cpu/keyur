import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';

const require = createRequire(path.resolve('work-tools', 'package.json'));
const JSZip = require('jszip');
const pngToIco = require('png-to-ico');

const EXTRACTED_DIR = path.resolve('work-payload', 'extracted');
const SOURCE_DIR = path.resolve('work-source');
const ELECTRON_DIR = path.resolve('work-electron');
const OUTPUT_DIR = path.resolve('work-output');
const STATE_FILE = path.resolve('work-state.json');

const step = process.argv[2];

function readState() {
  if (!fs.existsSync(STATE_FILE)) return {};
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
}

function writeState(next) {
  fs.writeFileSync(STATE_FILE, JSON.stringify({ ...readState(), ...next }, null, 2));
}

function runCmd(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    throw new Error(`Command "${cmd} ${args.join(' ')}" failed with exit code ${res.status}.`);
  }
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

async function stepAnalyze() {
  const sourceZipBuf = fs.readFileSync(path.join(EXTRACTED_DIR, 'source.zip'));
  const zip = await JSZip.loadAsync(sourceZipBuf);
  const files = Object.values(zip.files).filter((e) => !e.dir && !e.name.startsWith('__MACOSX/'));

  const topSegments = new Set(files.map((e) => e.name.replace(/\\/g, '/').split('/')[0]).filter(Boolean));
  let stripPrefix = '';
  if (topSegments.size === 1) {
    const single = Array.from(topSegments)[0];
    if (files.some((e) => e.name.replace(/\\/g, '/').startsWith(`${single}/`))) {
      stripPrefix = `${single}/`;
    }
  }

  fs.mkdirSync(SOURCE_DIR, { recursive: true });
  for (const entry of files) {
    let rel = entry.name.replace(/\\/g, '/');
    if (stripPrefix && rel.startsWith(stripPrefix)) rel = rel.slice(stripPrefix.length);
    if (!rel || rel.includes('..') || path.isAbsolute(rel)) continue;
    const dest = path.resolve(SOURCE_DIR, rel);
    if (!dest.startsWith(SOURCE_DIR + path.sep)) throw new Error(`Blocked unsafe path: ${rel}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, await entry.async('nodebuffer'));
  }

  const hasPkg = fs.existsSync(path.join(SOURCE_DIR, 'package.json'));
  const pkg = hasPkg ? JSON.parse(fs.readFileSync(path.join(SOURCE_DIR, 'package.json'), 'utf8')) : null;
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const requiresBuild = Boolean(pkg?.scripts?.build);

  let buildOutputDir = '.';
  if (requiresBuild) {
    if (deps['react-scripts']) buildOutputDir = 'build';
    else if (deps.next) buildOutputDir = 'out';
    else buildOutputDir = 'dist';
  } else if (fs.existsSync(path.join(SOURCE_DIR, 'dist', 'index.html'))) {
    buildOutputDir = 'dist';
  } else if (fs.existsSync(path.join(SOURCE_DIR, 'build', 'index.html'))) {
    buildOutputDir = 'build';
  }

  const pm = fs.existsSync(path.join(SOURCE_DIR, 'pnpm-lock.yaml'))
    ? 'pnpm'
    : fs.existsSync(path.join(SOURCE_DIR, 'yarn.lock'))
      ? 'yarn'
      : 'npm';

  writeState({ requiresBuild, buildOutputDir, pm });
  console.log('Analysis complete:', { requiresBuild, buildOutputDir, pm });
}

function stepInstall() {
  const { requiresBuild, pm } = readState();
  if (!requiresBuild) {
    console.log('Static/pre-built project detected; skipping npm install.');
    return;
  }
  if (pm === 'npm') {
    const first = spawnSync('npm', ['install', '--no-audit', '--no-fund'], {
      cwd: SOURCE_DIR,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    if (first.status !== 0) {
      console.warn('Standard npm install failed (possible peer dependency conflict). Retrying with --legacy-peer-deps...');
      runCmd('npm', ['install', '--legacy-peer-deps', '--no-audit', '--no-fund'], SOURCE_DIR);
    }
    return;
  }
  runCmd(pm, ['install'], SOURCE_DIR);
}

function stepBuildWeb() {
  const { requiresBuild, pm, buildOutputDir } = readState();
  if (requiresBuild) {
    runCmd(pm, ['run', 'build'], SOURCE_DIR);
  }
  const builtDir = buildOutputDir === '.' ? SOURCE_DIR : path.join(SOURCE_DIR, buildOutputDir);
  if (!fs.existsSync(path.join(builtDir, 'index.html'))) {
    throw new Error(`Expected built index.html missing in "${buildOutputDir}".`);
  }
  writeState({ builtDir });
}

async function stepPackageElectron() {
  const { builtDir } = readState();
  const config = JSON.parse(fs.readFileSync(path.join(EXTRACTED_DIR, 'build-config.json'), 'utf8'));

  fs.mkdirSync(ELECTRON_DIR, { recursive: true });
  copyDir(builtDir, path.join(ELECTRON_DIR, 'app-dist'));

  const tplDir = path.join(EXTRACTED_DIR, 'electron-template');
  for (const name of ['main.js', 'preload.js', 'splash.html']) {
    fs.copyFileSync(path.join(tplDir, name), path.join(ELECTRON_DIR, name));
  }

  const buildResDir = path.join(ELECTRON_DIR, 'build');
  fs.mkdirSync(buildResDir, { recursive: true });

  let hasIco = false;
  if (typeof config.iconDataUrl === 'string' && config.iconDataUrl.startsWith('data:image/')) {
    const base64 = config.iconDataUrl.split(',')[1];
    const buf = Buffer.from(base64, 'base64');
    if (config.iconDataUrl.includes('image/png')) {
      const pngPath = path.join(buildResDir, 'icon.png');
      fs.writeFileSync(pngPath, buf);
      try {
        fs.writeFileSync(path.join(buildResDir, 'icon.ico'), await pngToIco(pngPath));
        hasIco = true;
      } catch {
        // fallback skipped
      }
    } else {
      fs.writeFileSync(path.join(buildResDir, 'icon.ico'), buf);
      hasIco = true;
    }
  }

  const appConfig = {
    appName: config.appName,
    appId: config.appId,
    version: config.version,
    description: config.description,
    developer: config.developerName,
    window: {
      width: Number(config.windowWidth) || 1280,
      height: Number(config.windowHeight) || 800,
      minWidth: Number(config.minWidth) || 800,
      minHeight: Number(config.minHeight) || 600,
      fullscreen: Boolean(config.fullscreen),
      resizable: config.resizable !== false,
      maximizable: config.maximizable !== false,
      minimizable: config.minimizable !== false,
      customTitleBar: Boolean(config.customTitleBar),
      startMaximized: Boolean(config.startMaximized),
      backgroundColor: config.backgroundColor || '#0f172a',
      showMenuBar: Boolean(config.showMenuBar),
      theme: config.theme || 'dark',
    },
    externalLinks: config.externalLinks || 'external-browser',
    splashScreen: {
      enabled: Boolean(config.splashEnabled),
      durationMs: Number(config.splashDurationMs) || 1200,
    },
    entryFile: 'index.html',
  };
  fs.writeFileSync(path.join(ELECTRON_DIR, 'app.config.json'), JSON.stringify(appConfig, null, 2));

  const formats = Array.isArray(config.installerFormats) && config.installerFormats.length > 0
    ? config.installerFormats
    : ['nsis'];
  const targets = formats
    .filter((f) => ['nsis', 'portable', 'msi'].includes(f))
    .map((f) => ({ target: f, arch: ['x64'] }));

  const slug = (config.appName || 'desktop-app').toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'desktop-app';
  const pkg = {
    name: slug,
    productName: config.appName,
    version: config.version || '1.0.0',
    description: config.description || config.appName,
    author: config.developerName || 'ZIP2DESKTOP',
    main: 'main.js',
    private: true,
    build: {
      appId: config.appId || 'com.zip2desktop.app',
      productName: config.appName,
      directories: { output: 'dist-installer', buildResources: 'build' },
      files: ['main.js', 'preload.js', 'app.config.json', 'splash.html', 'app-dist/**/*', 'build/**/*'],
      win: {
        target: targets,
        ...(hasIco ? { icon: 'build/icon.ico' } : {}),
      },
      nsis: {
        oneClick: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: config.desktopShortcut !== false,
        createStartMenuShortcut: config.startMenuShortcut !== false,
        artifactName: '${productName}-Setup-${version}-${arch}.${ext}',
      },
      portable: { artifactName: '${productName}-Portable-${version}-${arch}.${ext}' },
      msi: { artifactName: '${productName}-Installer-${version}-${arch}.${ext}' },
    },
  };
  fs.writeFileSync(path.join(ELECTRON_DIR, 'package.json'), JSON.stringify(pkg, null, 2));

  const builderCli = path.resolve('work-tools', 'node_modules', '.bin', 'electron-builder.cmd');
  const electronPkg = JSON.parse(
    fs.readFileSync(path.resolve('work-tools', 'node_modules', 'electron', 'package.json'), 'utf8')
  );
  runCmd(builderCli, ['--win', `--config.electronVersion=${electronPkg.version}`], ELECTRON_DIR);
}

function stepVerify() {
  const distInstaller = path.join(ELECTRON_DIR, 'dist-installer');
  if (!fs.existsSync(distInstaller)) {
    throw new Error('dist-installer directory missing.');
  }
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  let count = 0;

  for (const name of fs.readdirSync(distInstaller)) {
    const ext = path.extname(name).toLowerCase();
    if (ext !== '.exe' && ext !== '.msi') continue;
    const full = path.join(distInstaller, name);
    const buf = fs.readFileSync(full);
    if (buf.length < 500000) {
      throw new Error(`Generated installer "${name}" is too small (${buf.length} bytes).`);
    }
    if (ext === '.exe' && (buf[0] !== 0x4d || buf[1] !== 0x5a)) {
      throw new Error(`Generated file "${name}" is not a valid Windows PE executable.`);
    }
    fs.copyFileSync(full, path.join(OUTPUT_DIR, name));
    console.log(`Verified Windows artifact: ${name} (${buf.length} bytes)`);
    count++;
  }

  if (count === 0) {
    throw new Error('No .exe or .msi installers were found after electron-builder.');
  }
}

(async () => {
  switch (step) {
    case 'analyze':
      await stepAnalyze();
      break;
    case 'install':
      stepInstall();
      break;
    case 'build-web':
      stepBuildWeb();
      break;
    case 'package-electron':
      await stepPackageElectron();
      break;
    case 'verify':
      stepVerify();
      break;
    default:
      throw new Error(`Unknown step: ${step}`);
  }
})();
