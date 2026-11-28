import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAW_PRINT_SCRIPT = path.resolve(__dirname, 'rawPrint.ps1');

const ZPL_PRINTER_PATTERN =
  /bpl-z|zpl|zebra|bixolon|tsc|xprinter|thermal|barcode|label|rongta|godex|hprt/i;

function runPowerShell(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
      { windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr?.trim() || error.message));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function readJsonBody(req: IncomingMessage, maxBytes = 30 * 1024 * 1024): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function attachPrintRoutes(middlewares: Connect.Server): void {
  middlewares.use('/api/printers', async (req, res, next) => {
    if (req.method !== 'GET') {
      next();
      return;
    }
    try {
      const { stdout } = await runPowerShell([
        '-Command',
        'Get-Printer | Select-Object Name,DriverName,PortName,@{Name="Status";Expression={$_.PrinterStatus.ToString()}} | ConvertTo-Json -Compress',
      ]);
      const trimmed = stdout.trim();
      const parsed = trimmed ? JSON.parse(trimmed) : [];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const printers = list
        .filter((p) => p && p.Name)
        .map((p) => {
          const name = String(p.Name);
          const driverName = String(p.DriverName || '');
          const portName = String(p.PortName || '');
          const status = String(p.Status || 'Normal');
          const isZpl = ZPL_PRINTER_PATTERN.test(`${name} ${driverName}`);
          return { name, driverName, portName, status, isZpl };
        });

      sendJson(res, 200, { ok: true, printers });
    } catch (err: any) {
      sendJson(res, 500, {
        ok: false,
        error: err?.message || 'Failed to query Windows printers',
        printers: [],
      });
    }
  });

  middlewares.use('/api/print-raw', async (req, res, next) => {
    if (req.method !== 'POST') {
      next();
      return;
    }

    let tmpFile = '';
    try {
      const body = await readJsonBody(req);
      const printerName = typeof body?.printerName === 'string' ? body.printerName.trim() : '';
      const data = typeof body?.data === 'string' ? body.data : '';

      if (!printerName || !data) {
        sendJson(res, 400, { ok: false, error: 'printerName and data are required' });
        return;
      }

      tmpFile = path.join(
        os.tmpdir(),
        `pricetag_raw_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.prn`
      );
      await fs.writeFile(tmpFile, Buffer.from(data, 'utf8'));

      const { stdout } = await runPowerShell([
        '-File',
        RAW_PRINT_SCRIPT,
        '-PrinterName',
        printerName,
        '-FilePath',
        tmpFile,
      ]);

      sendJson(res, 200, { ok: true, message: stdout.trim() });
    } catch (err: any) {
      sendJson(res, 500, {
        ok: false,
        error: err?.message || 'Failed to send RAW print job',
      });
    } finally {
      if (tmpFile) {
        await fs.unlink(tmpFile).catch(() => {});
      }
    }
  });
}

export function localPrintPlugin(): Plugin {
  return {
    name: 'local-raw-printer-bridge',
    configureServer(server) {
      attachPrintRoutes(server.middlewares);
    },
    configurePreviewServer(server) {
      attachPrintRoutes(server.middlewares);
    },
  };
}
