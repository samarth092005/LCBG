import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export function getRepoRoot(): string {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'services', 'engine'))) return cwd;
  const up2 = path.resolve(cwd, '../..');
  if (fs.existsSync(path.join(up2, 'services', 'engine'))) return up2;
  return cwd;
}

export function runPythonJson<T = Record<string, unknown>>(
  script: string,
  stdinPayload?: unknown,
  timeoutMs = 15000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn('python', ['-c', script], {
      env: { ...process.env, PYTHONPATH: 'services/engine' },
      cwd: getRepoRoot(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`Python subprocess timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `Python exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()) as T);
      } catch (e) {
        reject(new Error(`Invalid JSON from Python: ${(e as Error).message}`));
      }
    });

    if (stdinPayload !== undefined) {
      child.stdin.write(JSON.stringify(stdinPayload), 'utf-8');
    }
    child.stdin.end();
  });
}
