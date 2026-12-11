import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Picks model and memory settings for this computer. Speed comes from the GPU and model size;
// extra RAM buys a longer conversation memory and keeping the model loaded longer.
export function chooseProfile({ ramGB, gpus = [] }) {
  const names = gpus.join(' | ');
  const nvidia = /nvidia|geforce|rtx|quadro|tesla/iu.test(names);
  // Ollama uses CUDA for NVIDIA by itself; Vulkan helps AMD and newer Intel (Arc, Iris) GPUs.
  // Older Intel UHD/HD graphics are often slower than the CPU, so they stay off.
  const vulkan = !nvidia && /radeon|\bamd\b|\barc\b|iris/iu.test(names);
  const model = ramGB >= 14 ? 'qwen3:8b' : ramGB >= 9 ? 'qwen3:4b' : 'qwen3:1.7b';
  const numCtx = ramGB >= 24 ? 8192 : 4096;
  const keepAlive = ramGB >= 16 ? '2h' : ramGB >= 9 ? '30m' : '10m';
  return { model, numCtx, keepAlive, vulkan, gpu: nvidia ? 'nvidia' : vulkan ? 'vulkan' : 'cpu' };
}

export function detectHardware() {
  const ramGB = Math.round(os.totalmem() / 2 ** 30 * 10) / 10;
  let gpus = [];
  if (process.platform === 'win32') {
    try {
      const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const output = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; @(Get-CimInstance Win32_VideoController | ForEach-Object Name) | ConvertTo-Json -Compress'],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 });
      gpus = [].concat(JSON.parse(output.replace(/^\uFEFF/u, '') || '[]')).filter(name => typeof name === 'string');
    } catch { gpus = []; }
  }
  return { ramGB, gpus };
}
