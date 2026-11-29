const waitOn = require('wait-on');
const { spawn } = require('child_process');
const path = require('path');

const DEV_URL = 'http://localhost:5173';

waitOn({ resources: [DEV_URL], timeout: 30000 })
  .then(() => {
    const electronPath = require('electron');
    const child = spawn(electronPath, ['.'], {
      cwd: path.resolve(__dirname, '..'),
      stdio: 'inherit',
      env: {
        ...process.env,
        VITE_DEV_SERVER_URL: DEV_URL,
      },
    });
    child.on('exit', (code) => {
      process.exit(code ?? 0);
    });
  })
  .catch((err) => {
    console.error('Error waiting for Vite dev server:', err);
    process.exit(1);
  });
