/* MarkdownY 前端引擎单元测试 (highlighter.js + markdown.js) */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const rootDir = path.resolve(__dirname, '..');
const highlighterCode = fs.readFileSync(path.join(rootDir, 'app/js/highlighter.js'), 'utf8');
const mathCode = fs.readFileSync(path.join(rootDir, 'app/js/math.js'), 'utf8');
const diagramCode = fs.readFileSync(path.join(rootDir, 'app/js/diagram.js'), 'utf8');
const graphCode = fs.readFileSync(path.join(rootDir, 'app/js/graph.js'), 'utf8');
const markdownCode = fs.readFileSync(path.join(rootDir, 'app/js/markdown.js'), 'utf8');

const sandbox = {
  window: {},
  URLSearchParams,
  console
};
sandbox.global = sandbox.window;
vm.createContext(sandbox);
vm.runInContext(highlighterCode, sandbox, { filename: 'highlighter.js' });
vm.runInContext(mathCode, sandbox, { filename: 'math.js' });
vm.runInContext(diagramCode, sandbox, { filename: 'diagram.js' });
vm.runInContext(graphCode, sandbox, { filename: 'graph.js' });
vm.runInContext(markdownCode, sandbox, { filename: 'markdown.js' });

const hl = sandbox.window.MarkdownYHighlighter;
const math = sandbox.window.MarkdownYMath;
const diagram = sandbox.window.MarkdownYDiagram;
const graph = sandbox.window.MarkdownYGraph;
const md = sandbox.window.MarkdownYParser;

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`[FAIL] ${name}`);
    console.error(`       ${err.stack || err.message}`);
  }
}

function assertBalancedSpans(html, context) {
  const opens = (html.match(/<span\b[^>]*>/g) || []).length;
  const closes = (html.match(/<\/span>/g) || []).length;
  assert.strictEqual(opens, closes, `${context}: span 标签不平衡 (open=${opens}, close=${closes})\n${html}`);
}

// ===== 1. highlighter.js 测试 =====
test('高亮引擎 - 小写 SQL 关键字高亮', () => {
  const out = hl.highlight("select id from users where name = 'alice'", 'sql');
  assert.ok(out.includes('<span class="hl-keyword">select</span>'), out);
  assert.ok(out.includes('<span class="hl-keyword">from</span>'), out);
  assert.ok(out.includes('<span class="hl-keyword">where</span>'), out);
  assert.ok(out.includes("<span class=\"hl-string\">'alice'</span>"), out);
});

test('高亮引擎 - 混合大小写 PowerShell 关键字与运算符', () => {
  const out = hl.highlight('If ($x -EQ 1) { Write-Host "ok" }', 'powershell');
  assert.ok(out.includes('<span class="hl-keyword">If</span>'), out);
  assert.ok(out.includes('<span class="hl-operator"> -EQ</span>'), out);
  assert.ok(out.includes('<span class="hl-func">Write-Host</span>'), out);
});

test('高亮引擎 - 小写 PLC ST 语言高亮', () => {
  const out = hl.highlight('if a then b := true; end_if;', 'st');
  assert.ok(out.includes('<span class="hl-keyword">if</span>'), out);
  assert.ok(out.includes('<span class="hl-keyword">then</span>'), out);
  assert.ok(out.includes('<span class="hl-keyword">true</span>'), out);
  assert.ok(out.includes('<span class="hl-keyword">end_if</span>'), out);
});

test('高亮引擎 - 小写 HTML <!doctype html>', () => {
  const out = hl.highlight('<!doctype html><html></html>', 'html');
  assert.ok(out.includes('<span class="hl-meta">&lt;!doctype html&gt;</span>'), out);
});

test('高亮引擎 - 多行注释/三引号/模板字符串开启行号不破坏 span 嵌套', () => {
  const cases = [
    { lang: 'cpp', cls: 'hl-comment', code: '/* line1\nline2\nline3 */\nint x = 1;' },
    { lang: 'python', cls: 'hl-string', code: 's = """hello\nworld\n!"""\nprint(s)' },
    { lang: 'javascript', cls: 'hl-string', code: 'const t = `a\nb\nc`;\nconsole.log(t);' }
  ];
  for (const c of cases) {
    const html = hl.renderCodeBlock(c.code, c.lang, { lineNumbers: true });
    const lineChunks = html.split('<span class="code-line"><span class="code-ln">').slice(1);
    assert.strictEqual(lineChunks.length, 4, `${c.lang} 行数不符`);
    for (let i = 0; i < 3; i++) {
      const m = lineChunks[i].match(/<span class="code-text">([\s\S]*)<\/span><\/span>(?:<\/code>)?/);
      assert.ok(m, `${c.lang} line ${i + 1} 结构异常: ${lineChunks[i]}`);
      assertBalancedSpans(m[1], `${c.lang} line ${i + 1}`);
      assert.ok(m[1].includes(`class="${c.cls}"`), `${c.lang} line ${i + 1} 缺少 ${c.cls}: ${m[1]}`);
    }
  }
});

test('高亮引擎 - XSS 转义', () => {
  const out = hl.highlight('<script>alert(1)</script>', 'plaintext');
  assert.ok(!out.includes('<script>'), out);
  assert.ok(out.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), out);
});

test('高亮引擎 - 公共 API 与缓存稳定性（重复调用结果一致）', () => {
  const a = hl.highlight('select * from t', 'sql');
  const b = hl.highlight('select * from t', 'sql');
  assert.strictEqual(a, b);
  assert.strictEqual(hl.resolveLang('js'), 'javascript');
  assert.strictEqual(hl.displayLang('ts'), 'TypeScript');
  assert.ok(Array.isArray(hl.supportedLanguages) && hl.supportedLanguages.length >= 20);
});

// ===== 2. markdown.js 测试 =====
test('解析引擎 - 真实嵌套列表与有序 start 属性', () => {
  const src = [
    '- 一级 A',
    '  1. 二级 1',
    '  2. 二级 2',
    '    - 三级 x',
    '- 一级 B',
    '',
    '3. 从三开始',
    '4. 第四项'
  ].join('\n');
  const res = md.parse(src);
  assert.ok(res.html.includes('<li data-line="1">一级 A<ol data-line="2">'), res.html);
  assert.ok(res.html.includes('<li data-line="3">二级 2<ul data-line="4">'), res.html);
  assert.ok(res.html.includes('<ol start="3" data-line="7">'), res.html);
});

test('解析引擎 - 表格支持行内代码管道符与转义 \\|', () => {
  const src = [
    '| 语法 | 说明 | 数值 |',
    '| :--- | :---: | ---: |',
    '| `a | b` | 转义 \\| 管道 | 42 |'
  ].join('\n');
  const res = md.parse(src);
  const tdMatches = [...res.html.matchAll(/<td style="text-align:([^"]+)">([\s\S]*?)<\/td>/g)];
  assert.strictEqual(tdMatches.length, 3, `应为 3 列，实际 ${tdMatches.length}: ${res.html}`);
  assert.strictEqual(tdMatches[0][1], 'left');
  assert.ok(tdMatches[0][2].includes('a | b'), tdMatches[0][2]);
  assert.strictEqual(tdMatches[1][1], 'center');
  assert.ok(tdMatches[1][2].includes('转义 | 管道'), tdMatches[1][2]);
  assert.strictEqual(tdMatches[2][1], 'right');
  assert.strictEqual(tdMatches[2][2], '42');
});

test('解析引擎 - 含空格图片路径、平衡括号 URL、自动链接、Token 与安全拦截', () => {
  const src = [
    '![图](<assets/my pic.png> "标题")',
    '[Wiki](https://en.wikipedia.org/wiki/Foo_(bar))',
    '访问 https://example.com/a?b=1。',
    '[坏链接1](javascript:alert(1))',
    '[坏链接2](java\tscript:alert(1))',
    '[坏链接3](data:text/html,<script>alert(1)</script>)',
    '[坏链接4](vbscript:msgbox(1))'
  ].join('\n\n');
  const res = md.parse(src, { baseDir: 'C:\\docs', assetToken: 'tok123' });
  assert.ok(res.html.includes('token=tok123'), res.html);
  assert.ok(res.html.includes('path=assets%2Fmy+pic.png') || res.html.includes('path=assets%2Fmy%20pic.png'), res.html);
  assert.ok(res.html.includes('href="https://en.wikipedia.org/wiki/Foo_(bar)"'), res.html);
  assert.ok(res.html.includes('<a href="https://example.com/a?b=1" target="_blank" rel="noopener noreferrer">https://example.com/a?b=1</a>。'), res.html);
  assert.ok(!/href="javascript:/i.test(res.html), res.html);
  assert.ok(!/href="java\s*script:/i.test(res.html), res.html);
  assert.ok(!/href="data:/i.test(res.html), res.html);
  assert.ok(!/href="vbscript:/i.test(res.html), res.html);
});

test('解析引擎 - 代码块内的脚注定义不被误吞', () => {
  const src = [
    '正文引用[^1]。',
    '',
    '```markdown',
    '[^1]: fake footnote inside code',
    '```',
    '',
    '[^1]: 真正的脚注'
  ].join('\n');
  const res = md.parse(src);
  assert.ok(res.html.includes('fake footnote inside code'), '代码块内的假脚注被误删');
  assert.ok(res.html.includes('<li id="fn-1">真正的脚注'), res.html);
  assert.ok(!res.html.includes('<li id="fn-1">fake'), res.html);
});

test('解析引擎 - 反斜杠转义', () => {
  const res = md.parse('\\*not italic\\* and \\_a\\_ and \\`code\\`');
  assert.ok(res.html.includes('*not italic*'), res.html);
  assert.ok(!res.html.includes('<em>'), res.html);
  assert.ok(res.html.includes('_a_'), res.html);
  assert.ok(res.html.includes('`code`'), res.html);
  assert.ok(!res.html.includes('<code class="inline-code">'), res.html);
});

test('解析引擎 - 引用块/Callout 内任务清单精确保留原始行号', () => {
  const src = [
    '第一行',
    '',
    '> [!TIP] 小贴士',
    '> - [ ] 第一项任务',
    '> - [x] 第二项任务'
  ].join('\n');
  const res = md.parse(src);
  assert.ok(res.html.includes('class="task-checkbox" data-line="4"'), res.html);
  assert.ok(res.html.includes('class="task-checkbox" data-line="5" checked'), res.html);
});

test('解析引擎 - YAML Front Matter 与普通 hr 区分', () => {
  const src = [
    '---',
    'title: 测试文章',
    'author: 张三',
    '---',
    '',
    '正文',
    '',
    '---',
    '',
    '底部'
  ].join('\n');
  const res = md.parse(src);
  assert.ok(res.html.includes('class="md-frontmatter"'), res.html);
  assert.ok(res.html.includes('测试文章'), res.html);
  assert.ok(res.html.includes('<hr data-line="8">'), res.html);
});

test('解析引擎 - TOC 纯文本提取保留下划线且去掉链接 URL', () => {
  const res = md.parse('## 使用 `my_func` [文档](https://a.b)');
  assert.strictEqual(res.toc.length, 1);
  assert.strictEqual(res.toc[0].text, '使用 my_func 文档');
});

test('解析引擎 - 性能基线（1000+ 行混合文档 < 300ms）', () => {
  const chunk = [
    '## 章节示例',
    '这是一段 **加粗**、`行内代码` 以及 [链接](https://example.com) 的混合文本。',
    '- 项目 A',
    '  1. 子项 1',
    '  2. 子项 2',
    '```sql',
    "select id, name from users where status = 'active';",
    '```',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    ''
  ].join('\n');
  const bigDoc = chunk.repeat(100); // ~1200 行
  const t0 = Date.now();
  const res = md.parse(bigDoc, { codeLineNumbers: true });
  const elapsed = Date.now() - t0;
  assert.ok(res.html.length > 10000);
  assert.ok(elapsed < 300, `解析耗时过高: ${elapsed}ms`);
  console.log(`       (1200 行混合文档解析耗时: ${elapsed}ms)`);
});

// ===== 3. math.js 测试 =====
test('数学公式引擎 - 分数/根号/求和/矩阵/希腊字母', () => {
  const frac = math.render('\\frac{a+b}{c}', true);
  assert.ok(frac.includes('<math') && frac.includes('<mfrac>') && frac.includes('display="block"'), frac);

  const root = math.render('\\sqrt[3]{x}', false);
  assert.ok(root.includes('<mroot>'), root);

  const sum = math.render('\\sum_{i=1}^n \\alpha_i', true);
  assert.ok(sum.includes('<munderover>') && sum.includes('∑') && sum.includes('α'), sum);

  const mat = math.render('\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}', true);
  assert.ok(mat.includes('<mtable>') && mat.includes('<mtr>') && mat.includes('<mtd>') && mat.includes('('), mat);
});

test('解析引擎 - 数学公式渲染与货币防误判', () => {
  const src = [
    '质能方程 $E=mc^2$ 是经典公式。',
    '',
    '$$',
    '\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}',
    '$$',
    '',
    '价格 $100，区间 $50 到 $80，以及转义 \\$5 均不应成为公式。'
  ].join('\n');
  const res = md.parse(src);
  assert.ok(res.html.includes('class="md-math-inline"'), res.html);
  assert.ok(res.html.includes('class="md-math-block"'), res.html);
  assert.ok(res.html.includes('价格 $100'), res.html);
  assert.ok(res.html.includes('区间 $50 到 $80'), res.html);
  assert.ok(res.html.includes('$5 均不应成为公式'), res.html);
});

// ===== 4. diagram.js 测试 =====
test('图表引擎 - flowchart/sequence/pie 输出有效 SVG 且未知类型回退 null', () => {
  const flow = diagram.render('flowchart LR\n  A[开始] --> B{判断}\n  B -->|是| C((完成))');
  assert.ok(flow && flow.startsWith('<svg') && flow.includes('md-diagram-svg') && flow.includes('完成'), flow);

  const seq = diagram.render('sequenceDiagram\n  Alice->>Bob: 你好\n  Bob-->>Alice: 收到');
  assert.ok(seq && seq.startsWith('<svg') && seq.includes('Alice') && seq.includes('收到'), seq);

  const pie = diagram.render('pie title 分布\n  "A": 60\n  "B": 40');
  assert.ok(pie && pie.startsWith('<svg') && pie.includes('60.0%') && pie.includes('分布'), pie);

  assert.strictEqual(diagram.render('gantt\n  title 计划'), null);
});

// ===== 5. Obsidian 扩展语法测试 =====
test('解析引擎 - 双链/嵌入/标签/FrontMatter tags/[TOC]/Emoji/上下标', () => {
  const src = [
    '---',
    'title: 知识网络',
    'tags: [知识库, 索引]',
    '---',
    '',
    '[TOC]',
    '',
    '# 总览 :rocket:',
    '',
    '参考 [[笔记A]]、[[笔记A|别名]]、[[笔记A#小节]] 与 ![[笔记B]]，图片 ![[pic.png]]。',
    '',
    '分类 #开发/前端 颜色 #ff00aa 水分子 H~2~O 与 2^10^。'
  ].join('\n');
  const known = new Set(['笔记a']);
  const res = md.parse(src, { knownNotes: known, baseDir: 'C:\\vault', assetToken: 't1' });
  assert.ok(res.html.includes('class="md-inline-toc"'), res.html);
  assert.ok(res.html.includes('🚀'), res.html);
  assert.ok(res.html.includes('data-wiki-target="笔记A"'), res.html);
  assert.ok(res.html.includes('data-wiki-target="笔记A"') && res.html.includes('>别名</a>'), res.html);
  assert.ok(res.html.includes('data-wiki-heading="小节"'), res.html);
  assert.ok(res.html.includes('class="wiki-embed is-unresolved" data-wiki-target="笔记B"'), res.html);
  assert.ok(res.html.includes('class="md-img"') && res.html.includes('pic.png'), res.html);
  assert.ok(res.html.includes('class="md-tag" data-tag="开发/前端"'), res.html);
  assert.ok(res.html.includes('#ff00aa') && !res.html.includes('data-tag="ff00aa"'), res.html);
  assert.ok(res.html.includes('H<sub>2</sub>O') && res.html.includes('2<sup>10</sup>'), res.html);
  assert.ok(res.links.includes('笔记A') && res.links.includes('笔记B'), JSON.stringify(res.links));
  assert.ok(res.tags.includes('知识库') && res.tags.includes('索引') && res.tags.includes('开发/前端'), JSON.stringify(res.tags));
});

// ===== 6. graph.js 测试 =====
test('知识图谱引擎 - 全局/局部构建与 50 步物理迭代无 NaN', () => {
  const indexFiles = [
    { path: 'C:\\v\\a.md', stem: 'a', relPath: 'a.md', wikiLinks: [{ target: 'b' }, { target: 'missing' }], mdLinks: [], tags: ['t1'] },
    { path: 'C:\\v\\b.md', stem: 'b', relPath: 'b.md', wikiLinks: [{ target: 'c' }], mdLinks: [], tags: ['t2'] },
    { path: 'C:\\v\\c.md', stem: 'c', relPath: 'c.md', wikiLinks: [], mdLinks: [], tags: [] },
    { path: 'C:\\v\\orphan.md', stem: 'orphan', relPath: 'orphan.md', wikiLinks: [], mdLinks: [], tags: [] }
  ];
  const gAll = graph.buildGraphData(indexFiles, 'C:\\v\\a.md', 'global', true);
  assert.strictEqual(gAll.nodes.length, 5); // a, b, c, orphan, missing
  assert.strictEqual(gAll.edges.length, 3);

  const gNoOrphan = graph.buildGraphData(indexFiles, 'C:\\v\\a.md', 'global', false);
  assert.strictEqual(gNoOrphan.nodes.length, 4);

  const gLocal = graph.buildGraphData(indexFiles, 'C:\\v\\a.md', 'local', true);
  assert.ok(!gLocal.nodes.some((n) => n.label === 'orphan'), '局部图谱不应包含孤立节点');

  const simNodes = gAll.nodes.map((n, i) => Object.assign({}, n, { x: i * 10, y: i * 5, vx: 0, vy: 0, fixed: false }));
  const byId = new Map(simNodes.map((n) => [n.id, n]));
  for (let step = 0; step < 50; step++) {
    graph.stepSimulation(simNodes, gAll.edges, byId, 0.84);
  }
  simNodes.forEach((n) => {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), `节点坐标异常: ${JSON.stringify(n)}`);
  });
});

test('数学公式引擎 - 单字符参数 \\frac12 与 x_12 严格符合 TeX 规范', () => {
  const f12 = math.render('\\frac12', false);
  assert.ok(f12.includes('<mfrac><mn>1</mn><mn>2</mn></mfrac>'), f12);

  const subSingle = math.render('x_12', false);
  assert.ok(subSingle.includes('<msub><mi>x</mi><mn>1</mn></msub><mn>2</mn>'), subSingle);

  const subGroup = math.render('x_{12}', false);
  assert.ok(subGroup.includes('<msub><mi>x</mi><mn>12</mn></msub>'), subGroup);
});

test('解析引擎 - ![[笔记]] 嵌入卡片结构与 isEmbedPass 防死循环', () => {
  const known = new Set(['notea']);
  const topPass = md.parse('![[NoteA]]', { knownNotes: known, isEmbedPass: false });
  assert.ok(topPass.html.includes('class="wiki-embed"') && topPass.html.includes('class="wiki-embed-body"'), topPass.html);

  const subPass = md.parse('![[NoteA]]', { knownNotes: known, isEmbedPass: true });
  assert.ok(!subPass.html.includes('class="wiki-embed"'), 'isEmbedPass 不应递归生成 .wiki-embed 容器');
  assert.ok(subPass.html.includes('class="wiki-link"') && subPass.html.includes('data-wiki-target="NoteA"'), subPass.html);
});

console.log(`\n测试汇总: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
