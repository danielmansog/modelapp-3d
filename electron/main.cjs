const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow = null;
let currentFilePath = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'ModelApp 3D — Sin título',
    autoHideMenuBar: true,
    backgroundColor: '#CDCDCB',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

ipcMain.handle('file:open', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Abrir modelo 3D',
    filters: [
      { name: 'Modelos ModelApp 3D', extensions: ['skm', 'json'] },
      { name: 'Todos los archivos', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  const filePath = result.filePaths[0];
  const content = fs.readFileSync(filePath, 'utf-8');
  currentFilePath = filePath;
  return { filePath, name: path.basename(filePath), content };
});

ipcMain.handle('file:save', async (_event, { content, filePath }) => {
  let targetPath = filePath || currentFilePath;
  if (!targetPath) {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Guardar modelo 3D',
      defaultPath: 'modelo.skm',
      filters: [
        { name: 'Modelo ModelApp 3D (*.skm)', extensions: ['skm'] },
        { name: 'JSON (*.json)', extensions: ['json'] },
      ],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    targetPath = result.filePath;
  }
  fs.writeFileSync(targetPath, content, 'utf-8');
  currentFilePath = targetPath;
  return { filePath: targetPath, name: path.basename(targetPath) };
});

ipcMain.handle('file:saveAs', async (_event, { content, suggestedName }) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Guardar modelo 3D como',
    defaultPath: suggestedName || 'modelo.skm',
    filters: [
      { name: 'Modelo ModelApp 3D (*.skm)', extensions: ['skm'] },
      { name: 'JSON (*.json)', extensions: ['json'] },
    ],
  });
  if (result.canceled || !result.filePath) {
    return null;
  }
  fs.writeFileSync(result.filePath, content, 'utf-8');
  currentFilePath = result.filePath;
  return { filePath: result.filePath, name: path.basename(result.filePath) };
});

ipcMain.handle('file:export', async (_event, { content, extension, filterName, isBase64 }) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: `Exportar ${extension.toUpperCase()}`,
    defaultPath: `modelo.${extension}`,
    filters: [{ name: filterName, extensions: [extension] }],
  });
  if (result.canceled || !result.filePath) {
    return null;
  }
  if (isBase64) {
    const buffer = Buffer.from(content, 'base64');
    fs.writeFileSync(result.filePath, buffer);
  } else {
    fs.writeFileSync(result.filePath, content, 'utf-8');
  }
  return { filePath: result.filePath, name: path.basename(result.filePath) };
});

ipcMain.handle('file:import', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Importar objeto 3D',
    filters: [
      { name: 'Objetos 3D compatibles', extensions: ['obj', 'stl', 'glb', 'gltf', 'skm', 'json'] },
      { name: 'Wavefront OBJ (*.obj)', extensions: ['obj'] },
      { name: 'STL (*.stl)', extensions: ['stl'] },
      { name: 'glTF / GLB (*.glb, *.gltf)', extensions: ['glb', 'gltf'] },
      { name: 'ModelApp 3D (*.skm)', extensions: ['skm', 'json'] },
    ],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  const filePath = result.filePaths[0];
  const ext = path.extname(filePath).toLowerCase().replace(/^\./, '');
  const isBinary = ext === 'stl' || ext === 'glb';
  const content = isBinary
    ? fs.readFileSync(filePath).toString('base64')
    : fs.readFileSync(filePath, 'utf-8');
  return { name: path.basename(filePath), extension: ext, content, isBase64: isBinary };
});

ipcMain.handle('file:resetCurrentPath', () => {
  currentFilePath = null;
});

ipcMain.handle('window:setTitle', (_event, title) => {
  if (mainWindow) {
    mainWindow.setTitle(title);
  }
});
