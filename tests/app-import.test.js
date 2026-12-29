import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';

test('importing app.js opens no external connections and exits cleanly', async () => {
  const result = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import('./app.js').then(() => console.log('APP_IMPORT_CLEAN'));",
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, NODE_ENV: 'test' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Importing app.js kept the process alive past 15000ms'));
    }, 15000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });

  assert.equal(result.code, 0, `Expected exit code 0, got ${result.code}. stderr: ${result.stderr}`);
  assert.match(result.stdout, /APP_IMPORT_CLEAN/);
  assert.equal(result.stderr.includes('Redis'), false);
  assert.equal(result.stderr.includes('Mongo'), false);
});
