const { app, BrowserWindow, Menu, shell, ipcMain, nativeTheme, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');

const CONFIG_PATH = path.join(__dirname, 'app.config.json');
const DIST_DIR = path.join(__dirname, 'app-dist');

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (err) {
    return {
      appName: 'Desktop Application',
      appId: 'com.zip2desktop.app',
      version: '1.0.0',
      description: '',
      window: {
        width: 1280,
        height: 800,
        minWidth: 800,
        minHeight: 600,
        fullscreen: false,
        resizable: true,
        maximizable: true,
        minimizable: true,
        customTitleBar: false,
        startMaximized: false,
        backgroundColor: '#0f172a',
        showMenuBar: false,
        theme: 'dark',
      },
      externalLinks: 'external-browser',
      splashScreen: {
        enabled: false,
        durationMs: 1200,
      },
      entryFile: 'index.html',
    };
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

function startLocalAssetServer(distDir, entryFile) {
  return new Promise((resolve, reject) => {
    const resolvedDist = path.resolve(distDir);
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(reqUrl.pathname);
        if (pathname === '/') {
          pathname = '/' + entryFile;
        }
        const safeRelPath = pathname.replace(/^\/+/, '');
        let targetPath = path.resolve(resolvedDist, safeRelPath);

        // Enforce directory confinement
        if (targetPath !== resolvedDist && !targetPath.startsWith(resolvedDist + path.sep)) {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('Forbidden');
          return;
        }

        if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
          const indexInDir = path.join(targetPath, 'index.html');
          if (fs.existsSync(indexInDir) && fs.statSync(indexInDir).isFile()) {
            targetPath = indexInDir;
          } else {
            // SPA fallback to entryFile
            targetPath = path.resolve(resolvedDist, entryFile);
          }
        }

        const ext = path.extname(targetPath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const headers = {
          'Content-Type': contentType,
          'X-Content-Type-Options': 'nosniff',
        };
        if (ext === '.html') {
          headers['Content-Security-Policy'] =
            "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: http://127.0.0.1:* https:; img-src 'self' data: blob: https:; font-src 'self' data: https:;";
        }

        res.writeHead(200, headers);
        fs.createReadStream(targetPath).pipe(res);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Error');
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function isAllowedExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const config = loadConfig();
let mainWindow = null;
let splashWindow = null;
let assetServer = null;
let localOrigin = '';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function verifyIpcSender(event) {
  if (!localOrigin) return false;
  const frameUrl = event.senderFrame && event.senderFrame.url ? event.senderFrame.url : '';
  return frameUrl.startsWith(localOrigin) || frameUrl.startsWith('file://');
}

function registerIpcHandlers() {
  ipcMain.handle('zip2desktop:get-app-info', (event) => {
    if (!verifyIpcSender(event)) return null;
    return {
      appName: config.appName,
      appId: config.appId,
      version: config.version,
      description: config.description,
      customTitleBar: Boolean(config.window && config.window.customTitleBar),
      theme: (config.window && config.window.theme) || 'dark',
    };
  });

  ipcMain.handle('zip2desktop:window-control', (event, action) => {
    if (!verifyIpcSender(event) || !mainWindow) return false;
    if (typeof action !== 'string') return false;
    switch (action) {
      case 'minimize':
        if (mainWindow.isMinimizable()) mainWindow.minimize();
        return true;
      case 'toggle-maximize':
        if (mainWindow.isMaximizable()) {
          if (mainWindow.isMaximized()) mainWindow.unmaximize();
          else mainWindow.maximize();
        }
        return mainWindow.isMaximized();
      case 'close':
        mainWindow.close();
        return true;
      case 'is-maximized':
        return mainWindow.isMaximized();
      default:
        return false;
    }
  });

  ipcMain.handle('zip2desktop:open-external', async (event, targetUrl) => {
    if (!verifyIpcSender(event)) return false;
    if (typeof targetUrl !== 'string' || !isAllowedExternalUrl(targetUrl)) return false;
    await shell.openExternal(targetUrl);
    return true;
  });
}

async function createWindows() {
  const winCfg = config.window || {};
  if (winCfg.theme === 'light' || winCfg.theme === 'dark') {
    nativeTheme.themeSource = winCfg.theme;
  }

  const assetServerInfo = await startLocalAssetServer(DIST_DIR, config.entryFile || 'index.html');
  assetServer = assetServerInfo.server;
  localOrigin = assetServerInfo.origin;

  const iconPath = fs.existsSync(path.join(__dirname, 'build', 'icon.ico'))
    ? path.join(__dirname, 'build', 'icon.ico')
    : fs.existsSync(path.join(__dirname, 'build', 'icon.png'))
      ? path.join(__dirname, 'build', 'icon.png')
      : undefined;

  if (config.splashScreen && config.splashScreen.enabled && fs.existsSync(path.join(__dirname, 'splash.html'))) {
    splashWindow = new BrowserWindow({
      width: 440,
      height: 280,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      transparent: false,
      backgroundColor: winCfg.backgroundColor || '#0f172a',
      icon: iconPath,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    splashWindow.loadFile(path.join(__dirname, 'splash.html'));
  }

  mainWindow = new BrowserWindow({
    width: Number(winCfg.width) || 1280,
    height: Number(winCfg.height) || 800,
    minWidth: Number(winCfg.minWidth) || 800,
    minHeight: Number(winCfg.minHeight) || 600,
    fullscreen: Boolean(winCfg.fullscreen),
    resizable: winCfg.resizable !== false,
    maximizable: winCfg.maximizable !== false,
    minimizable: winCfg.minimizable !== false,
    frame: !winCfg.customTitleBar,
    titleBarStyle: winCfg.customTitleBar ? 'hidden' : 'default',
    titleBarOverlay: winCfg.customTitleBar
      ? {
          color: winCfg.backgroundColor || '#0f172a',
          symbolColor: winCfg.theme === 'light' ? '#0f172a' : '#f8fafc',
          height: 36,
        }
      : false,
    backgroundColor: winCfg.backgroundColor || '#0f172a',
    autoHideMenuBar: !winCfg.showMenuBar,
    show: !splashWindow,
    title: config.appName || 'Desktop Application',
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  if (!winCfg.showMenuBar) {
    Menu.setApplicationMenu(null);
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!isAllowedExternalUrl(url)) {
      return { action: 'deny' };
    }
    if (url.startsWith(localOrigin)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (config.externalLinks === 'external-browser') {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    if (config.externalLinks === 'in-app-window') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1024,
          height: 720,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(localOrigin) && isAllowedExternalUrl(targetUrl)) {
      if (config.externalLinks === 'external-browser') {
        event.preventDefault();
        shell.openExternal(targetUrl);
      } else if (config.externalLinks === 'block') {
        event.preventDefault();
      }
    }
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    dialog.showErrorBox(
      `${config.appName} — Process Error`,
      `The application renderer stopped unexpectedly (${details.reason}). Click OK to reload.`
    );
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    }
  });

  mainWindow.on('maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('zip2desktop:maximize-changed', true);
    }
  });

  mainWindow.on('unmaximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('zip2desktop:maximize-changed', false);
    }
  });

  mainWindow.once('ready-to-show', () => {
    const finishShow = () => {
      if (splashWindow && !splashWindow.isDestroyed()) {
        splashWindow.close();
        splashWindow = null;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (winCfg.startMaximized && winCfg.maximizable !== false) {
          mainWindow.maximize();
        }
        mainWindow.show();
      }
    };

    if (splashWindow) {
      const delay = Number(config.splashScreen && config.splashScreen.durationMs) || 1200;
      setTimeout(finishShow, Math.min(Math.max(delay, 400), 4000));
    } else {
      finishShow();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(`${localOrigin}/${config.entryFile || 'index.html'}`);
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createWindows().catch((err) => {
    dialog.showErrorBox('Startup Error', `Failed to start application: ${err.message}`);
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindows();
    }
  });
});

app.on('window-all-closed', () => {
  if (assetServer) {
    assetServer.close();
    assetServer = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

process.on('uncaughtException', (err) => {
  console.error('[ZIP2DESKTOP App Error]', err);
});
