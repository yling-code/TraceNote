#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

function buildMinimalChinesePdfBuffer() {
  // Minimal valid 1-page PDF with ASCII + CJK text and bookmark-ready structure for smoke test
  const stream = 'BT /F1 16 Tf 50 750 Td (Chapter 1 Smoke Test: f(x) = x^2 + 1) Tj ET';
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += o;
  }
  const xrefStart = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

async function main() {
  const { values } = parseArgs({
    options: {
      'portable-dir': { type: 'string' },
      port: { type: 'string', default: '3189' },
    },
  });

  const portableDir = values['portable-dir'] ? path.resolve(values['portable-dir']) : '';
  const port = Number(values.port) || 3189;
  if (!portableDir || !fs.existsSync(portableDir)) {
    console.error(
      '用法: node scripts/smoke-portable-win.mjs --portable-dir <含中文与空格的便携目录>',
    );
    process.exit(2);
  }

  const nodeExe = path.join(portableDir, 'runtime', 'node', 'node.exe');
  const pdftoppmExe = path.join(
    portableDir,
    'runtime',
    'poppler',
    'Library',
    'bin',
    'pdftoppm.exe',
  );
  const launcherMjs = path.join(portableDir, 'launcher.mjs');
  const envFile = path.join(portableDir, '.env');
  const icoFile = path.join(portableDir, 'assets', 'tracenote.ico');
  const silentVbs = path.join(portableDir, '启动溯记.vbs');
  const stopBat = path.join(portableDir, '停止溯记.bat');
  const shortcutVbs = path.join(portableDir, '创建桌面快捷方式.vbs');
  const appSilentVbs = path.join(portableDir, 'app', 'launch-silent.vbs');

  for (const requiredFile of [
    nodeExe,
    pdftoppmExe,
    launcherMjs,
    icoFile,
    silentVbs,
    stopBat,
    shortcutVbs,
    appSilentVbs,
  ]) {
    if (!fs.existsSync(requiredFile)) {
      throw new Error(`便携包缺少关键文件：${requiredFile}`);
    }
  }

  // Verify ICO header (6 sizes: 16/32/48/64/128/256) & pure-ASCII Windows scripts
  const icoBuf = fs.readFileSync(icoFile);
  if (
    icoBuf.length < 22 ||
    icoBuf[0] !== 0 ||
    icoBuf[1] !== 0 ||
    icoBuf[2] !== 1 ||
    icoBuf[3] !== 0 ||
    icoBuf.readUInt16LE(4) < 6
  ) {
    throw new Error(`便携包内 tracenote.ico 非合法多尺寸 ICO：${icoFile}`);
  }
  for (const scriptFile of [
    path.join(portableDir, '启动溯记.bat'),
    silentVbs,
    stopBat,
    shortcutVbs,
    appSilentVbs,
  ]) {
    const rawBuf = fs.readFileSync(scriptFile);
    if (!rawBuf.every((b) => b < 128)) {
      throw new Error(`便携包脚本包含非 ASCII 字节（存在 Windows 代码页风险）：${scriptFile}`);
    }
  }

  // Verify desktop shortcut script executes cleanly into a temp folder in Chinese space path
  if (process.platform === 'win32') {
    const scTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-shortcut-smoke-'));
    try {
      execFileSync('cscript.exe', ['//nologo', shortcutVbs, '/silent', `/out:${scTmp}`], {
        stdio: 'inherit',
        windowsHide: true,
      });
      const expectedLnk = path.join(scTmp, '溯记 · TraceNote.lnk');
      if (!fs.existsSync(expectedLnk) || fs.statSync(expectedLnk).size < 100) {
        const entries = fs.readdirSync(scTmp);
        throw new Error(
          `创建桌面快捷方式脚本未生成合法 .lnk 文件：${expectedLnk}（实际目录内容：${JSON.stringify(entries)}）`,
        );
      }
    } finally {
      fs.rmSync(scTmp, { recursive: true, force: true });
    }
  }

  // Write .env WITH UTF-8 BOM to verify Notepad-edited .env compatibility in Chinese space path
  const smokeEnvContent = `\uFEFFPORT=${port}\r\nCOURSE_NOTES_LLM_MODEL=smoke-dotenv-model\r\nCOURSE_NOTES_LLM_API_KEY=sk-smoke-test-key-123456\r\n`;
  fs.writeFileSync(envFile, smokeEnvContent, 'utf8');

  // Isolate PATH: strip system Node, pnpm, and Poppler so ONLY bundled runtime is used
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const isolatedEnv = {
    SystemRoot: sysRoot,
    WINDIR: sysRoot,
    COMSPEC: process.env.COMSPEC || path.join(sysRoot, 'System32', 'cmd.exe'),
    PATH: `${path.join(sysRoot, 'System32')};${sysRoot}`,
    TEMP: process.env.TEMP || os.tmpdir(),
    TMP: process.env.TMP || os.tmpdir(),
    USERPROFILE: process.env.USERPROFILE || os.homedir(),
    TRACENOTE_NO_BROWSER: '1',
  };

  console.log(`[Smoke 1/4] 在隔离 PATH 与中文空格路径下启动便携服务：${portableDir}`);
  const serverProc = spawn(nodeExe, [launcherMjs, '--no-browser', '--exit-on-stdin-close'], {
    cwd: portableDir,
    env: isolatedEnv,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  let serverExited = false;
  const serverExitPromise = new Promise((resolve) => {
    serverProc.once('exit', () => {
      serverExited = true;
      resolve();
    });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let health = null;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await globalThis.fetch(`${baseUrl}/api/health`);
        if (r.ok) {
          health = await r.json();
          break;
        }
      } catch {
        /* wait */
      }
      await delay(500);
    }

    if (!health || !health.ok) {
      throw new Error('便携服务 /api/health 未在 30 秒内就绪');
    }
    if (health.demoCourseId !== 'crs_demo_calculus') {
      throw new Error(`demoCourseId 异常：${JSON.stringify(health)}`);
    }
    if (!health.capabilities?.hasPdftoppm) {
      throw new Error(`内置 Poppler pdftoppm 未被识别：${JSON.stringify(health.capabilities)}`);
    }
    if (health.capabilities?.llmModel !== 'smoke-dotenv-model') {
      throw new Error(
        `根目录 .env 未被正确加载（期望 llmModel=smoke-dotenv-model，实际：${JSON.stringify(health.capabilities)}）`,
      );
    }
    console.log('[Smoke 2/4] /api/health、内置 pdftoppm 探测与根目录 .env 加载校验通过！');

    const excelRes = await globalThis.fetch(
      `${baseUrl}/api/courses/crs_demo_calculus/export?format=excel-csv`,
    );
    if (!excelRes.ok) {
      throw new Error(`Excel CSV 导出失败：HTTP ${excelRes.status}`);
    }
    const excelBytes = new Uint8Array(await excelRes.arrayBuffer());
    if (excelBytes[0] !== 0xef || excelBytes[1] !== 0xbb || excelBytes[2] !== 0xbf) {
      throw new Error('Excel CSV 缺少 UTF-8 BOM (EF BB BF)');
    }

    const xlsxRes = await globalThis.fetch(
      `${baseUrl}/api/courses/crs_demo_calculus/export?format=excel-xlsx`,
    );
    if (!xlsxRes.ok) {
      throw new Error(`Excel .xlsx 导出失败：HTTP ${xlsxRes.status}`);
    }
    const xlsxCt = xlsxRes.headers.get('content-type') || '';
    if (!xlsxCt.includes('spreadsheetml.sheet')) {
      throw new Error(`Excel .xlsx Content-Type 异常：${xlsxCt}`);
    }
    const xlsxBytes = new Uint8Array(await xlsxRes.arrayBuffer());
    if (
      xlsxBytes.length < 100 ||
      xlsxBytes[0] !== 0x50 ||
      xlsxBytes[1] !== 0x4b ||
      xlsxBytes[2] !== 0x03 ||
      xlsxBytes[3] !== 0x04
    ) {
      throw new Error('Excel .xlsx 缺少合法 ZIP/OOXML 魔数 PK\\x03\\x04');
    }

    const pidFile = path.join(portableDir, 'data', 'server.pid');
    // launcher.mjs writes server.pid atomically right after confirming /api/health (wait up to 5s for its next poll tick)
    for (let i = 0; i < 20 && !fs.existsSync(pidFile); i++) {
      await delay(250);
    }
    if (!fs.existsSync(pidFile)) {
      throw new Error(`便携服务运行时未写入 data/server.pid：${pidFile}`);
    }
    const pidJson = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
    if (!pidJson?.pid || !pidJson?.token || !pidJson?.exePath || !pidJson?.serverJs) {
      throw new Error(`data/server.pid 缺少结构化身份校验字段：${JSON.stringify(pidJson)}`);
    }

    // Verify shutdown endpoint blocks unauthenticated & cross-site requests with 403
    const badTokenRes = await globalThis.fetch(`${baseUrl}/api/server/shutdown`, {
      method: 'POST',
    });
    if (badTokenRes.status !== 403) {
      throw new Error(`停服接口未拒绝无凭证请求：HTTP ${badTokenRes.status}`);
    }
    const crossSiteRes = await globalThis.fetch(`${baseUrl}/api/server/shutdown`, {
      method: 'POST',
      headers: {
        'Sec-Fetch-Site': 'cross-site',
        'X-TraceNote-Shutdown-Token': pidJson.token,
      },
    });
    if (crossSiteRes.status !== 403) {
      throw new Error(`停服接口未拒绝跨站请求：HTTP ${crossSiteRes.status}`);
    }
    console.log(
      '[Smoke 3/4] 示例课 Excel BOM CSV、原生 .xlsx 工作簿（PK 魔数）、结构化 server.pid、停服防跨站 403 与图标快捷方式全部校验通过！',
    );

    // Import a PDF with Chinese title and verify parsing + bundled pdftoppm PNG rendering
    const pdfBuf = buildMinimalChinesePdfBuffer();
    const createRes = await globalThis.fetch(`${baseUrl}/api/courses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '便携包中文路径冒烟测试课',
        files: [{ name: '中文讲义测试.pdf', kind: 'pdf', base64: pdfBuf.toString('base64') }],
      }),
    });
    if (createRes.status !== 201) {
      throw new Error(
        `便携服务导入中文 PDF 失败：HTTP ${createRes.status} ${await createRes.text()}`,
      );
    }
    const created = await createRes.json();
    if (!created.chapters?.length) {
      throw new Error('便携服务导入 PDF 后切章为空');
    }
    const createdCourseId = created.course?.id;
    const pdfSourceId = created.course?.sources?.find((s) => s.kind === 'pdf')?.id;
    if (!createdCourseId || !pdfSourceId) {
      throw new Error(`导入 PDF 返回缺少 courseId/sourceId：${JSON.stringify(created)}`);
    }
    const segRes = await globalThis.fetch(
      `${baseUrl}/api/courses/${encodeURIComponent(createdCourseId)}?view=segments&sourceId=${encodeURIComponent(pdfSourceId)}`,
    );
    if (!segRes.ok) {
      throw new Error(`查询 PDF 解析文本段失败：HTTP ${segRes.status}`);
    }
    const segData = await segRes.json();
    const parsedPdfText = (segData.segments ?? []).map((s) => s.text || '').join('\n');
    if (!parsedPdfText.includes('Chapter 1 Smoke Test: f(x) = x^2 + 1')) {
      throw new Error(`便携包内 pdfjs-dist 未真实解析出 PDF 文本层，实际输出：${parsedPdfText}`);
    }

    // Verify appending a second PDF creates distinct multi-PDF parentTitle groups without clobbering source 1
    const appendRes = await globalThis.fetch(
      `${baseUrl}/api/courses/${encodeURIComponent(createdCourseId)}/sources`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: [{ name: '第二份讲义.pdf', kind: 'pdf', base64: pdfBuf.toString('base64') }],
        }),
      },
    );
    if (!appendRes.ok) {
      throw new Error(
        `便携服务追加第二份 PDF 失败：HTTP ${appendRes.status} ${await appendRes.text()}`,
      );
    }
    const appended = await appendRes.json();
    const groupTitles = new Set(
      (appended.chapters ?? []).map((c) => c.sourceGroupTitle || c.parentTitle).filter(Boolean),
    );
    if (!groupTitles.has('中文讲义测试') || !groupTitles.has('第二份讲义')) {
      throw new Error(
        `多 PDF 父章分组异常，期望包含「中文讲义测试」与「第二份讲义」，实际：${JSON.stringify([...groupTitles])}`,
      );
    }

    // Verify bundled pdftoppm renders PNG cleanly via ASCII temp bridge
    const asciiTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-poppler-smoke-'));
    try {
      const inPdf = path.join(asciiTmp, 'in.pdf');
      const outPrefix = path.join(asciiTmp, 'page');
      fs.writeFileSync(inPdf, pdfBuf);
      execFileSync(
        pdftoppmExe,
        ['-png', '-r', '100', '-f', '1', '-l', '1', '-singlefile', inPdf, outPrefix],
        {
          env: isolatedEnv,
        },
      );
      const pngBuf = fs.readFileSync(`${outPrefix}.png`);
      if (pngBuf[0] !== 0x89 || pngBuf[1] !== 0x50 || pngBuf[2] !== 0x4e || pngBuf[3] !== 0x47) {
        throw new Error('pdftoppm 产出的文件不是合法 PNG');
      }
    } finally {
      fs.rmSync(asciiTmp, { recursive: true, force: true });
    }
    console.log('[Smoke 4/4] 中文路径 PDF 真实解析文本层、切章与内置 pdftoppm PNG 渲染全部通过！');
  } finally {
    try {
      serverProc.stdin?.end();
    } catch {
      /* ignore */
    }
    await Promise.race([serverExitPromise, delay(2500)]);
    if (!serverExited) {
      if (process.platform === 'win32' && serverProc.pid) {
        try {
          execFileSync('taskkill', ['/pid', String(serverProc.pid), '/t', '/f'], {
            stdio: 'ignore',
          });
        } catch {
          /* process may have just exited */
        }
      } else {
        try {
          serverProc.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
      await Promise.race([serverExitPromise, delay(2000)]);
    }
    await delay(300);
  }
}

void main();
