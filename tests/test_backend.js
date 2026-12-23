/* MarkdownY 双后端端到端集成测试 (MarkdownY.exe + app/server.ps1) */
'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const exePath = path.join(rootDir, 'MarkdownY.exe');
const psScriptPath = path.join(rootDir, 'app', 'server.ps1');

// 最小 1x1 透明 PNG
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function httpReq({ port, method, reqPath, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method: method || 'GET',
        headers: headers || {}
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: buf,
            text: buf.toString('utf8')
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function waitForReady(proc, timeoutMs) {
  return new Promise((resolve, reject) => {
    let stdoutBuf = '';
    let stderrBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`等待 MDY_READY 超时 (${timeoutMs}ms)\nstdout=${stdoutBuf}\nstderr=${stderrBuf}`));
    }, timeoutMs);

    proc.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const m = stdoutBuf.match(/MDY_READY port=(\d+) token=([0-9a-fA-F]+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ port: Number(m[1]), token: m[2] });
      }
    });
    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`进程提前退出 code=${code}\nstdout=${stdoutBuf}\nstderr=${stderrBuf}`));
    });
  });
}

function waitForExit(proc, timeoutMs) {
  return new Promise((resolve) => {
    if (proc.exitCode !== null) return resolve(true);
    const timer = setTimeout(() => resolve(false), timeoutMs);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function writeGb18030File(filePath, text) {
  // 通过 PowerShell .NET Encoding 54936 精确生成 GB18030 字节
  return new Promise((resolve, reject) => {
    const b64Text = Buffer.from(text, 'utf8').toString('base64');
    const cmd =
      `$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Text}'));` +
      `[IO.File]::WriteAllBytes('${filePath.replace(/'/g, "''")}',[Text.Encoding]::GetEncoding(54936).GetBytes($t))`;
    const p = spawn('powershell.exe', ['-NoProfile', '-Command', cmd]);
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`生成 GB18030 文件失败 code=${code}`))));
  });
}

async function runSuite(label, cmd, args) {
  console.log(`\n========== 测试后端: ${label} ==========`);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdy_test_'));
  const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`[PASS] ${name}`);
    } catch (err) {
      failed++;
      console.error(`[FAIL] ${name}`);
      console.error(`       ${err.stack || err.message}`);
    }
  }

  try {
    const { port, token } = await waitForReady(proc, 12000);
    console.log(`[INFO] 服务就绪 port=${port} token=${token.slice(0, 8)}...`);
    const authHeaders = { 'X-MDY-Token': token };

    await test('首页注入 Token 与安全响应头', async () => {
      const res = await httpReq({ port, reqPath: '/' });
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.headers['x-frame-options'], 'DENY');
      assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
      assert.ok(res.text.includes(`<meta name="mdy-token" content="${token}">`), '未注入正确 token');
    });

    await test('鉴权校验：无 token / 错误 token / 伪造 Origin 返回 403', async () => {
      const r1 = await httpReq({ port, reqPath: '/api/init' });
      assert.strictEqual(r1.statusCode, 403);
      const r2 = await httpReq({ port, reqPath: '/api/file?path=C:\\nonexist.md' });
      assert.strictEqual(r2.statusCode, 403);
      const r3 = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/file/save',
        headers: { 'Content-Type': 'application/json' },
        body: { path: path.join(tmpDir, 'x.md'), content: 'x' }
      });
      assert.strictEqual(r3.statusCode, 403);
      const r4 = await httpReq({
        port,
        reqPath: '/api/init',
        headers: { 'X-MDY-Token': 'wrong_token' }
      });
      assert.strictEqual(r4.statusCode, 403);
      const r5 = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/heartbeat',
        headers: { 'X-MDY-Token': token, Origin: 'https://evil.example' }
      });
      assert.strictEqual(r5.statusCode, 403);
    });

    await test('静态资源路径穿越拦截', async () => {
      const res = await httpReq({ port, reqPath: '/../config/settings.json' });
      assert.ok(res.statusCode === 403 || res.statusCode === 404, `意外状态码: ${res.statusCode}`);
      const res2 = await httpReq({ port, reqPath: '/..%2fconfig%2fsettings.json' });
      assert.ok(res2.statusCode === 403 || res2.statusCode === 404, `意外状态码: ${res2.statusCode}`);
    });

    await test('/api/init 返回基础路径', async () => {
      const res = await httpReq({ port, reqPath: '/api/init', headers: authHeaders });
      assert.strictEqual(res.statusCode, 200);
      const data = JSON.parse(res.text);
      assert.strictEqual(data.ok, true);
      assert.ok(data.appRoot && data.docsDir);
    });

    await test('文件 CRUD 与 /api/tree 目录树（含中文文件名）', async () => {
      const rFolder = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/file/create',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { dir: tmpDir, name: '笔记目录', isFolder: true }
      });
      assert.strictEqual(rFolder.statusCode, 200);
      const folderPath = path.join(tmpDir, '笔记目录');

      const rCreate = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/file/create',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { dir: folderPath, name: '测试文档.md', isFolder: false, content: '# 你好\n' }
      });
      assert.strictEqual(rCreate.statusCode, 200);
      const filePath = JSON.parse(rCreate.text).path;

      const rRead = await httpReq({
        port,
        reqPath: '/api/file?path=' + encodeURIComponent(filePath),
        headers: authHeaders
      });
      assert.strictEqual(rRead.statusCode, 200, `读取失败: ${rRead.text} (filePath=${filePath})`);
      const readData = JSON.parse(rRead.text);
      assert.strictEqual(readData.content, '# 你好\n');
      assert.strictEqual(readData.encoding, 'UTF-8');

      const rSave = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/file/save',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { path: filePath, content: '# 已修改\n正文内容' }
      });
      assert.strictEqual(rSave.statusCode, 200);

      const rRename = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/file/rename',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { oldPath: filePath, newName: '重命名文档.md' }
      });
      assert.strictEqual(rRename.statusCode, 200);
      const renamedPath = JSON.parse(rRename.text).path;
      assert.ok(fs.existsSync(renamedPath));

      const rTree = await httpReq({
        port,
        reqPath: '/api/tree?dir=' + encodeURIComponent(tmpDir),
        headers: authHeaders
      });
      assert.strictEqual(rTree.statusCode, 200);
      const treeData = JSON.parse(rTree.text);
      assert.strictEqual(treeData.ok, true);
      const sub = treeData.items.find((x) => x.name === '笔记目录');
      assert.ok(sub && sub.children.some((c) => c.name === '重命名文档.md'), rTree.text);
    });

    await test('路径注入与非法扩展名拦截', async () => {
      for (const bad of ['../hack.md', 'sub\\a.md', 'bad:name.md', '..']) {
        const res = await httpReq({
          port,
          method: 'POST',
          reqPath: '/api/file/create',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: { dir: tmpDir, name: bad, isFolder: false, content: 'x' }
        });
        assert.strictEqual(res.statusCode, 400, `非法创建名未被拦截: ${bad} => ${res.statusCode}`);
      }
      const dummyFile = path.join(tmpDir, 'dummy.md');
      fs.writeFileSync(dummyFile, 'ok', 'utf8');
      const rRen = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/file/rename',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { oldPath: dummyFile, newName: '../hack.md' }
      });
      assert.strictEqual(rRen.statusCode, 400);

      const rImg = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/image/save',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { docDir: tmpDir, ext: '../../evil.exe', base64: TINY_PNG_B64 }
      });
      assert.strictEqual(rImg.statusCode, 400);
    });

    await test('多编码智能读取（UTF-8 / UTF-8 BOM / GB18030）', async () => {
      const sample = '你好世界 - 中文编码测试 123';
      const fUtf8 = path.join(tmpDir, 'utf8.md');
      const fBom = path.join(tmpDir, 'utf8_bom.md');
      const fGb = path.join(tmpDir, 'gb18030.md');
      fs.writeFileSync(fUtf8, Buffer.from(sample, 'utf8'));
      fs.writeFileSync(fBom, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(sample, 'utf8')]));
      await writeGb18030File(fGb, sample);

      const r1 = JSON.parse((await httpReq({ port, reqPath: '/api/file?path=' + encodeURIComponent(fUtf8), headers: authHeaders })).text);
      assert.strictEqual(r1.content, sample);
      assert.strictEqual(r1.encoding, 'UTF-8');

      const r2 = JSON.parse((await httpReq({ port, reqPath: '/api/file?path=' + encodeURIComponent(fBom), headers: authHeaders })).text);
      assert.strictEqual(r2.content, sample);
      assert.strictEqual(r2.encoding, 'UTF-8 BOM');

      const r3 = JSON.parse((await httpReq({ port, reqPath: '/api/file?path=' + encodeURIComponent(fGb), headers: authHeaders })).text);
      assert.strictEqual(r3.content, sample);
      assert.strictEqual(r3.encoding, 'GB18030');
    });

    await test('图片保存与 /api/asset 鉴权读取', async () => {
      const rSave = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/image/save',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { docDir: tmpDir, ext: 'png', base64: `data:image/png;base64,${TINY_PNG_B64}` }
      });
      assert.strictEqual(rSave.statusCode, 200);
      const saved = JSON.parse(rSave.text);
      assert.ok(saved.relativePath.startsWith('assets/') && saved.relativePath.endsWith('.png'));

      const qNoTok = `/api/asset?path=${encodeURIComponent(saved.relativePath)}&baseDir=${encodeURIComponent(tmpDir)}`;
      const rDeny = await httpReq({ port, reqPath: qNoTok });
      assert.strictEqual(rDeny.statusCode, 403);

      const rOk = await httpReq({ port, reqPath: `${qNoTok}&token=${encodeURIComponent(token)}` });
      assert.strictEqual(rOk.statusCode, 200);
      assert.ok((rOk.headers['content-type'] || '').includes('image/png'));
      assert.ok(rOk.body.equals(Buffer.from(TINY_PNG_B64, 'base64')));
    });

    await test('静态内嵌资源校验：favicon.ico / math.js / diagram.js / graph.js', async () => {
      const fav = await httpReq({ port, reqPath: '/favicon.ico' });
      assert.strictEqual(fav.statusCode, 200, `favicon.ico 返回 ${fav.statusCode}`);
      assert.ok((fav.headers['content-type'] || '').includes('image/x-icon'), fav.headers['content-type']);
      assert.ok(fav.body.length > 1000 && fav.body[0] === 0 && fav.body[1] === 0 && fav.body[2] === 1 && fav.body[3] === 0, 'ICO 文件头无效');

      for (const jsPath of ['/js/math.js', '/js/diagram.js', '/js/graph.js']) {
        const res = await httpReq({ port, reqPath: jsPath });
        assert.strictEqual(res.statusCode, 200, `${jsPath} 返回 ${res.statusCode}`);
        assert.ok(res.text.length > 500, `${jsPath} 内容异常短`);
      }
    });

    await test('知识库索引 /api/workspace/index（双链/标签/代码块隔离）', async () => {
      const wsDir = path.join(tmpDir, 'vault');
      fs.mkdirSync(wsDir, { recursive: true });
      fs.writeFileSync(
        path.join(wsDir, 'Alpha.md'),
        [
          '---',
          'tags: [核心, 架构]',
          '---',
          '# Alpha',
          '关联 [[Beta|乙]] 与 [Gamma](Gamma.md) 正文 #项目/一阶段',
          '```cpp',
          '#include <stdio.h>',
          '```'
        ].join('\n'),
        'utf8'
      );
      fs.writeFileSync(path.join(wsDir, 'Beta.md'), '# Beta\n回链 [[Alpha]]\n', 'utf8');
      fs.writeFileSync(path.join(wsDir, 'Gamma.md'), '# Gamma\n测试关键词 XYZ_UNIQUE_42\n', 'utf8');

      const rDeny = await httpReq({ port, reqPath: '/api/workspace/index?dir=' + encodeURIComponent(wsDir) });
      assert.strictEqual(rDeny.statusCode, 403);

      const res = await httpReq({
        port,
        reqPath: '/api/workspace/index?dir=' + encodeURIComponent(wsDir),
        headers: authHeaders
      });
      assert.strictEqual(res.statusCode, 200);
      const data = JSON.parse(res.text);
      assert.strictEqual(data.ok, true);
      assert.strictEqual(data.count, 3);
      const alpha = data.files.find((f) => f.stem === 'Alpha');
      assert.ok(alpha, res.text);
      assert.ok(alpha.wikiLinks.some((w) => w.target === 'Beta'), JSON.stringify(alpha.wikiLinks));
      assert.ok(alpha.mdLinks.includes('Gamma.md'), JSON.stringify(alpha.mdLinks));
      assert.ok(alpha.tags.includes('核心') && alpha.tags.includes('架构') && alpha.tags.includes('项目/一阶段'), JSON.stringify(alpha.tags));
      assert.ok(!alpha.tags.includes('include'), '代码块内的 #include 不应识别为标签');
    });

    await test('全工作区全文搜索 /api/workspace/search 与外部变更 /api/file/stat', async () => {
      const wsDir = path.join(tmpDir, 'vault');
      const rDeny = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/workspace/search',
        headers: { 'Content-Type': 'application/json' },
        body: { dir: wsDir, query: 'XYZ' }
      });
      assert.strictEqual(rDeny.statusCode, 403);

      const rSearch = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/workspace/search',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { dir: wsDir, query: 'xyz_unique_42', caseSensitive: false, regex: false }
      });
      assert.strictEqual(rSearch.statusCode, 200);
      const sData = JSON.parse(rSearch.text);
      assert.strictEqual(sData.totalMatches, 1);
      assert.strictEqual(sData.results[0].name, 'Gamma.md');

      const rCase = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/workspace/search',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { dir: wsDir, query: 'xyz_unique_42', caseSensitive: true, regex: false }
      });
      assert.strictEqual(JSON.parse(rCase.text).totalMatches, 0);

      const rRegex = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/workspace/search',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { dir: wsDir, query: 'XYZ_UNIQUE_\\d+', caseSensitive: false, regex: true }
      });
      assert.strictEqual(JSON.parse(rRegex.text).totalMatches, 1);

      const gPath = path.join(wsDir, 'Gamma.md');
      const st1 = JSON.parse((await httpReq({ port, reqPath: '/api/file/stat?path=' + encodeURIComponent(gPath), headers: authHeaders })).text);
      assert.strictEqual(st1.exists, true);
      fs.appendFileSync(gPath, '\n追加一行变更内容', 'utf8');
      const st2 = JSON.parse((await httpReq({ port, reqPath: '/api/file/stat?path=' + encodeURIComponent(gPath), headers: authHeaders })).text);
      assert.ok(st2.size > st1.size, 'file/stat size 未反映变更');
    });

    await test('增量索引缓存一致性与单实例外部打开队列 /api/external/open', async () => {
      const wsDir = path.join(tmpDir, 'vault');
      // 第二次请求命中内存缓存，结果一致
      const cachedRes = JSON.parse(
        (await httpReq({ port, reqPath: '/api/workspace/index?dir=' + encodeURIComponent(wsDir), headers: authHeaders })).text
      );
      assert.strictEqual(cachedRes.count, 3);

      // 修改 Beta.md 增加新标签，缓存应自动失效并反映最新标签
      const betaPath = path.join(wsDir, 'Beta.md');
      fs.appendFileSync(betaPath, '\n新增标签 #增量刷新验证\n', 'utf8');
      const updatedRes = JSON.parse(
        (await httpReq({ port, reqPath: '/api/workspace/index?dir=' + encodeURIComponent(wsDir), headers: authHeaders })).text
      );
      const betaEntry = updatedRes.files.find((f) => f.stem === 'Beta');
      assert.ok(betaEntry && betaEntry.tags.includes('增量刷新验证'), JSON.stringify(betaEntry));

      // 单实例外部转发鉴权与队列投递
      const rDeny = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/external/open',
        headers: { 'Content-Type': 'application/json' },
        body: { path: betaPath }
      });
      assert.strictEqual(rDeny.statusCode, 403);

      const rOpen = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/external/open',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: { path: betaPath }
      });
      assert.strictEqual(rOpen.statusCode, 200);

      const hb1 = JSON.parse(
        (await httpReq({ port, method: 'POST', reqPath: '/api/heartbeat', headers: authHeaders })).text
      );
      assert.ok(Array.isArray(hb1.pendingFiles) && hb1.pendingFiles.length === 1, JSON.stringify(hb1));
      assert.strictEqual(hb1.pendingFiles[0].toLowerCase(), betaPath.toLowerCase());

      const hb2 = JSON.parse(
        (await httpReq({ port, method: 'POST', reqPath: '/api/heartbeat', headers: authHeaders })).text
      );
      assert.ok(Array.isArray(hb2.pendingFiles) && hb2.pendingFiles.length === 0, JSON.stringify(hb2));
    });

    await test('刷新保活回归：shutdown -> init -> 等待 2.5s 仍存活', async () => {
      const s = await httpReq({ port, method: 'POST', reqPath: '/api/shutdown', headers: authHeaders });
      assert.strictEqual(s.statusCode, 200);
      await new Promise((r) => setTimeout(r, 300));
      const init = await httpReq({ port, reqPath: '/api/init', headers: authHeaders });
      assert.strictEqual(init.statusCode, 200);
      await new Promise((r) => setTimeout(r, 2500));
      const hb = await httpReq({ port, method: 'POST', reqPath: '/api/heartbeat', headers: authHeaders });
      assert.strictEqual(hb.statusCode, 200);
    });

    await test('优雅退出：shutdown 后 5s 内进程自动退出', async () => {
      const s = await httpReq({ port, method: 'POST', reqPath: '/api/shutdown', headers: authHeaders });
      assert.strictEqual(s.statusCode, 200);
      const exited = await waitForExit(proc, 5000);
      assert.strictEqual(exited, true, '进程未在 5 秒内自动退出');
    });
  } catch (err) {
    failed++;
    console.error(`[FAIL] ${label} 初始化或执行异常: ${err.stack || err.message}`);
  } finally {
    if (proc.exitCode === null) {
      try { proc.kill(); } catch {}
      await waitForExit(proc, 2000);
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  console.log(`[SUMMARY] ${label}: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

(async () => {
  const r1 = await runSuite('MarkdownY.exe (C#)', exePath, ['--no-browser', '--port', '0']);
  const r2 = await runSuite('server.ps1 (PowerShell)', 'powershell.exe', [
    '-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScriptPath, '-NoBrowser', '-Port', '0'
  ]);
  const totalPass = r1.passed + r2.passed;
  const totalFail = r1.failed + r2.failed;
  console.log(`\n总计: ${totalPass} passed, ${totalFail} failed`);
  if (totalFail > 0) process.exit(1);
})();
