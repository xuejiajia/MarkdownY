/* MarkdownY 离线多语言代码语法高亮引擎 */
(function (global) {
  'use strict';

  function escHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  const ALIASES = {
    js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    ts: 'typescript', tsx: 'typescript',
    py: 'python', python3: 'python',
    'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', h: 'c',
    cs: 'csharp', 'c#': 'csharp',
    golang: 'go',
    rs: 'rust',
    xml: 'html', svg: 'html', vue: 'html', xhtml: 'html',
    scss: 'css', less: 'css', sass: 'css',
    jsonc: 'json',
    sh: 'bash', shell: 'bash', zsh: 'bash',
    ps1: 'powershell', pwsh: 'powershell', ps: 'powershell',
    yml: 'yaml',
    toml: 'ini', conf: 'ini', cfg: 'ini',
    md: 'markdown',
    patch: 'diff',
    rb: 'ruby',
    plc: 'st', scl: 'st', iec: 'st'
  };

  const LANG_NAMES = {
    javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python',
    c: 'C', cpp: 'C++', csharp: 'C#', java: 'Java', go: 'Go', rust: 'Rust',
    html: 'HTML', css: 'CSS', json: 'JSON', sql: 'SQL', bash: 'Bash',
    powershell: 'PowerShell', yaml: 'YAML', ini: 'INI / TOML',
    markdown: 'Markdown', diff: 'Diff', php: 'PHP', ruby: 'Ruby',
    lua: 'Lua', st: 'Structured Text (PLC)', plaintext: 'Plain Text'
  };

  function resolveLang(raw) {
    if (!raw) return 'plaintext';
    const key = String(raw).trim().toLowerCase();
    const mapped = ALIASES[key] || key;
    return LANG_NAMES[mapped] ? mapped : key;
  }

  function displayLang(raw) {
    const resolved = resolveLang(raw);
    return LANG_NAMES[resolved] || (raw ? String(raw).toUpperCase() : 'TEXT');
  }

  const COMPILED_CACHE = Object.create(null);
  const CASE_INSENSITIVE_LANGS = new Set(['sql', 'powershell', 'st']);

  // 通用单遍词法扫描器（支持缓存编译与多行 token 安全切片）
  function scanTokens(code, rules, langKey) {
    const cacheKey = langKey || '';
    let combined = cacheKey ? COMPILED_CACHE[cacheKey] : null;
    if (!combined) {
      const parts = rules.map((r, i) => `(?<g${i}>${r.re.source})`);
      const flags = CASE_INSENSITIVE_LANGS.has(cacheKey) ? 'gim' : 'gm';
      combined = new RegExp(parts.join('|'), flags);
      if (cacheKey) COMPILED_CACHE[cacheKey] = combined;
    }
    combined.lastIndex = 0;

    let out = '';
    let lastIndex = 0;
    let match;

    while ((match = combined.exec(code)) !== null) {
      if (match.index > lastIndex) {
        out += escHtml(code.slice(lastIndex, match.index));
      }
      const text = match[0];
      let cls = null;
      for (let i = 0; i < rules.length; i++) {
        if (match.groups && match.groups['g' + i] !== undefined) {
          cls = typeof rules[i].cls === 'function' ? rules[i].cls(text) : rules[i].cls;
          break;
        }
      }
      if (cls) {
        if (text.indexOf('\n') >= 0) {
          out += text.split('\n').map(seg => seg ? `<span class="${cls}">${escHtml(seg)}</span>` : '').join('\n');
        } else {
          out += `<span class="${cls}">${escHtml(text)}</span>`;
        }
      } else {
        out += escHtml(text);
      }
      lastIndex = combined.lastIndex;
      if (match[0].length === 0) combined.lastIndex++;
    }
    if (lastIndex < code.length) {
      out += escHtml(code.slice(lastIndex));
    }
    return out;
  }

  function buildWordRule(words, cls) {
    const body = words.join('|');
    return {
      re: new RegExp(`\\b(?:${body})\\b`),
      cls
    };
  }

  const C_LIKE_COMMENT_BLOCK = { re: /\/\*[\s\S]*?\*\//, cls: 'hl-comment' };
  const C_LIKE_COMMENT_LINE = { re: /\/\/[^\n]*/, cls: 'hl-comment' };
  const HASH_COMMENT = { re: /#[^\n]*/, cls: 'hl-comment' };
  const NUMBER_RULE = { re: /\b(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)\b/, cls: 'hl-number' };
  const DOUBLE_STR = { re: /"(?:\\.|[^"\\\n])*"/, cls: 'hl-string' };
  const SINGLE_STR = { re: /'(?:\\.|[^'\\\n])*'/, cls: 'hl-string' };
  const TEMPLATE_STR = { re: /`(?:\\.|[^`\\])*`/, cls: 'hl-string' };
  const FUNC_CALL = { re: /\b[A-Za-z_$][A-Za-z0-9_$]*(?=\s*\()/, cls: 'hl-func' };

  const RULES = {
    javascript: [
      C_LIKE_COMMENT_BLOCK, C_LIKE_COMMENT_LINE, TEMPLATE_STR, DOUBLE_STR, SINGLE_STR,
      buildWordRule(['async','await','break','case','catch','class','const','continue','debugger','default','delete','do','else','export','extends','finally','for','from','function','if','import','in','instanceof','let','new','of','return','static','super','switch','this','throw','try','typeof','var','void','while','with','yield'], 'hl-keyword'),
      buildWordRule(['true','false','null','undefined','NaN','Infinity','console','window','document','Math','JSON','Promise','Array','Object','Map','Set','Date','RegExp','Error','Number','String','Boolean'], 'hl-builtin'),
      NUMBER_RULE, FUNC_CALL
    ],
    typescript: [
      C_LIKE_COMMENT_BLOCK, C_LIKE_COMMENT_LINE, TEMPLATE_STR, DOUBLE_STR, SINGLE_STR,
      { re: /@[A-Za-z_][A-Za-z0-9_]*/, cls: 'hl-meta' },
      buildWordRule(['abstract','as','async','await','break','case','catch','class','const','continue','declare','default','delete','do','else','enum','export','extends','finally','for','from','function','if','implements','import','in','infer','instanceof','interface','is','keyof','let','module','namespace','new','of','override','private','protected','public','readonly','return','satisfies','static','super','switch','this','throw','try','type','typeof','var','void','while','yield'], 'hl-keyword'),
      buildWordRule(['any','boolean','never','number','object','string','symbol','unknown','bigint','Record','Partial','Required','Readonly','Pick','Omit','Promise','Array'], 'hl-type'),
      buildWordRule(['true','false','null','undefined','console','Math','JSON'], 'hl-builtin'),
      NUMBER_RULE, FUNC_CALL
    ],
    python: [
      HASH_COMMENT,
      { re: /"""[\s\S]*?"""|'''[\s\S]*?'''/, cls: 'hl-string' },
      { re: /[furbFURB]{0,2}"(?:\\.|[^"\\\n])*"|[furbFURB]{0,2}'(?:\\.|[^'\\\n])*'/, cls: 'hl-string' },
      { re: /@[A-Za-z_][A-Za-z0-9_.]*/, cls: 'hl-meta' },
      buildWordRule(['and','as','assert','async','await','break','case','class','continue','def','del','elif','else','except','finally','for','from','global','if','import','in','is','lambda','match','nonlocal','not','or','pass','raise','return','try','while','with','yield'], 'hl-keyword'),
      buildWordRule(['True','False','None','self','cls','print','len','range','int','str','float','list','dict','set','tuple','bool','open','enumerate','zip','map','filter','isinstance','type','super','Exception'], 'hl-builtin'),
      NUMBER_RULE, FUNC_CALL
    ],
    c: [
      C_LIKE_COMMENT_BLOCK, C_LIKE_COMMENT_LINE,
      { re: /^\s*#\s*[a-zA-Z_]+[^\n]*/, cls: 'hl-meta' },
      DOUBLE_STR, SINGLE_STR,
      buildWordRule(['auto','break','case','const','continue','default','do','else','enum','extern','for','goto','if','inline','register','restrict','return','sizeof','static','struct','switch','typedef','union','volatile','while'], 'hl-keyword'),
      buildWordRule(['void','char','short','int','long','float','double','signed','unsigned','size_t','uint8_t','uint16_t','uint32_t','int32_t','bool','FILE'], 'hl-type'),
      buildWordRule(['NULL','true','false','printf','scanf','malloc','free','memcpy','memset','sizeof'], 'hl-builtin'),
      NUMBER_RULE, FUNC_CALL
    ],
    cpp: [
      C_LIKE_COMMENT_BLOCK, C_LIKE_COMMENT_LINE,
      { re: /^\s*#\s*[a-zA-Z_]+[^\n]*/, cls: 'hl-meta' },
      DOUBLE_STR, SINGLE_STR,
      buildWordRule(['alignas','alignof','auto','break','case','catch','class','concept','const','constexpr','consteval','continue','co_await','co_return','co_yield','decltype','default','delete','do','else','enum','explicit','export','extern','final','for','friend','goto','if','inline','mutable','namespace','new','noexcept','operator','override','private','protected','public','requires','return','sizeof','static','static_cast','dynamic_cast','reinterpret_cast','struct','switch','template','this','throw','try','typedef','typename','union','using','virtual','volatile','while'], 'hl-keyword'),
      buildWordRule(['void','bool','char','short','int','long','float','double','size_t','string','vector','map','unordered_map','shared_ptr','unique_ptr','std'], 'hl-type'),
      buildWordRule(['nullptr','true','false','NULL','cout','cin','endl'], 'hl-builtin'),
      NUMBER_RULE, FUNC_CALL
    ],
    csharp: [
      C_LIKE_COMMENT_BLOCK, C_LIKE_COMMENT_LINE,
      { re: /\$?"(?:\\.|[^"\\\n])*"/, cls: 'hl-string' },
      SINGLE_STR,
      buildWordRule(['abstract','as','async','await','base','break','case','catch','checked','class','const','continue','default','delegate','do','else','enum','event','explicit','extern','finally','fixed','for','foreach','goto','if','implicit','in','interface','internal','is','lock','namespace','new','operator','out','override','params','private','protected','public','readonly','record','ref','return','sealed','sizeof','stackalloc','static','struct','switch','this','throw','try','typeof','unchecked','unsafe','using','var','virtual','volatile','while','yield'], 'hl-keyword'),
      buildWordRule(['bool','byte','char','decimal','double','float','int','long','object','sbyte','short','string','uint','ulong','ushort','void','Task','List','Dictionary'], 'hl-type'),
      buildWordRule(['true','false','null','Console'], 'hl-builtin'),
      NUMBER_RULE, FUNC_CALL
    ],
    java: [
      C_LIKE_COMMENT_BLOCK, C_LIKE_COMMENT_LINE, DOUBLE_STR, SINGLE_STR,
      { re: /@[A-Za-z_][A-Za-z0-9_]*/, cls: 'hl-meta' },
      buildWordRule(['abstract','assert','break','case','catch','class','continue','default','do','else','enum','extends','final','finally','for','if','implements','import','instanceof','interface','native','new','package','private','protected','public','record','return','sealed','static','strictfp','super','switch','synchronized','this','throw','throws','transient','try','var','volatile','while'], 'hl-keyword'),
      buildWordRule(['boolean','byte','char','double','float','int','long','short','void','String','Integer','List','Map','Set','Object','Optional'], 'hl-type'),
      buildWordRule(['true','false','null','System'], 'hl-builtin'),
      NUMBER_RULE, FUNC_CALL
    ],
    go: [
      C_LIKE_COMMENT_BLOCK, C_LIKE_COMMENT_LINE, TEMPLATE_STR, DOUBLE_STR, SINGLE_STR,
      buildWordRule(['break','case','chan','const','continue','default','defer','else','fallthrough','for','func','go','goto','if','import','interface','map','package','range','return','select','struct','switch','type','var'], 'hl-keyword'),
      buildWordRule(['bool','byte','complex64','complex128','error','float32','float64','int','int8','int16','int32','int64','rune','string','uint','uint8','uint16','uint32','uint64','uintptr','any'], 'hl-type'),
      buildWordRule(['true','false','nil','iota','append','cap','close','copy','delete','len','make','new','panic','recover','fmt'], 'hl-builtin'),
      NUMBER_RULE, FUNC_CALL
    ],
    rust: [
      C_LIKE_COMMENT_BLOCK, C_LIKE_COMMENT_LINE, DOUBLE_STR,
      { re: /#!?\[[^\]]*\]/, cls: 'hl-meta' },
      { re: /\b[a-z_][a-z0-9_]*!/, cls: 'hl-macro' },
      buildWordRule(['as','async','await','break','const','continue','crate','dyn','else','enum','extern','fn','for','if','impl','in','let','loop','match','mod','move','mut','pub','ref','return','self','Self','static','struct','super','trait','type','unsafe','use','where','while'], 'hl-keyword'),
      buildWordRule(['bool','char','f32','f64','i8','i16','i32','i64','i128','isize','str','u8','u16','u32','u64','u128','usize','String','Vec','Option','Result','Box','Rc','Arc'], 'hl-type'),
      buildWordRule(['true','false','Some','None','Ok','Err'], 'hl-builtin'),
      NUMBER_RULE, FUNC_CALL
    ],
    json: [
      { re: /"(?:\\.|[^"\\\n])*"(?=\s*:)/, cls: 'hl-prop' },
      DOUBLE_STR,
      buildWordRule(['true','false','null'], 'hl-builtin'),
      { re: /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, cls: 'hl-number' }
    ],
    css: [
      C_LIKE_COMMENT_BLOCK, DOUBLE_STR, SINGLE_STR,
      { re: /@[a-zA-Z-]+/, cls: 'hl-keyword' },
      { re: /#[0-9a-fA-F]{3,8}\b/, cls: 'hl-number' },
      { re: /[a-zA-Z-]+(?=\s*:)/, cls: 'hl-prop' },
      { re: /\b\d+(?:\.\d+)?(?:px|em|rem|vh|vw|%|s|ms|deg|fr)\b/, cls: 'hl-number' },
      NUMBER_RULE
    ],
    html: [
      { re: /<!--[\s\S]*?-->/, cls: 'hl-comment' },
      { re: /<![Dd][Oo][Cc][Tt][Yy][Pp][Ee][^>]*>/, cls: 'hl-meta' },
      { re: /<\/?[A-Za-z][A-Za-z0-9:-]*/, cls: 'hl-tag' },
      { re: /\/?>/, cls: 'hl-tag' },
      { re: /\b[a-zA-Z_:][-a-zA-Z0-9_:.]*(?=\s*=)/, cls: 'hl-attr' },
      DOUBLE_STR, SINGLE_STR
    ],
    sql: [
      { re: /--[^\n]*/, cls: 'hl-comment' },
      C_LIKE_COMMENT_BLOCK, SINGLE_STR, DOUBLE_STR,
      { re: /\b(?:SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|ALTER|DROP|INDEX|VIEW|JOIN|INNER|LEFT|RIGHT|FULL|OUTER|ON|AS|AND|OR|NOT|IN|IS|NULL|ORDER|BY|GROUP|HAVING|LIMIT|OFFSET|DISTINCT|UNION|ALL|CASE|WHEN|THEN|ELSE|END|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|COUNT|SUM|AVG|MIN|MAX|ASC|DESC|EXISTS|LIKE|BETWEEN)\b/i, cls: 'hl-keyword' },
      { re: /\b(?:INT|INTEGER|BIGINT|VARCHAR|CHAR|TEXT|BOOLEAN|DATE|TIMESTAMP|DECIMAL|FLOAT|DOUBLE|JSON|BLOB)\b/i, cls: 'hl-type' },
      NUMBER_RULE
    ],
    bash: [
      HASH_COMMENT, DOUBLE_STR, SINGLE_STR,
      { re: /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$[0-9@*#?$!]/, cls: 'hl-prop' },
      buildWordRule(['if','then','else','elif','fi','for','in','do','done','while','until','case','esac','function','return','local','export','readonly','shift','exit','break','continue'], 'hl-keyword'),
      buildWordRule(['echo','printf','cd','ls','pwd','cat','grep','sed','awk','find','chmod','chown','mkdir','rm','cp','mv','touch','curl','wget','git','npm','node','python','pip','docker','sudo'], 'hl-builtin'),
      NUMBER_RULE
    ],
    powershell: [
      { re: /<#[\s\S]*?#>/, cls: 'hl-comment' },
      HASH_COMMENT, DOUBLE_STR, SINGLE_STR,
      { re: /\$[A-Za-z_][A-Za-z0-9_:]*/, cls: 'hl-prop' },
      { re: /\b(?:function|param|if|elseif|else|switch|for|foreach|while|do|until|break|continue|return|try|catch|finally|throw|class|enum|using|filter|begin|process|end)\b/i, cls: 'hl-keyword' },
      { re: /\b[A-Z][a-z]+-[A-Z][A-Za-z0-9]+\b/, cls: 'hl-func' },
      { re: /\s-(?:eq|ne|gt|ge|lt|le|like|match|contains|and|or|not|in|replace|split|f)\b/i, cls: 'hl-operator' },
      NUMBER_RULE
    ],
    yaml: [
      HASH_COMMENT, DOUBLE_STR, SINGLE_STR,
      { re: /^[ \t]*[A-Za-z0-9_.-]+(?=\s*:)/, cls: 'hl-prop' },
      buildWordRule(['true','false','null','yes','no','on','off'], 'hl-builtin'),
      NUMBER_RULE
    ],
    ini: [
      { re: /[;#][^\n]*/, cls: 'hl-comment' },
      { re: /^\s*\[[^\]]+\]/, cls: 'hl-meta' },
      { re: /^[ \t]*[A-Za-z0-9_.-]+(?=\s*=)/, cls: 'hl-prop' },
      DOUBLE_STR, SINGLE_STR,
      buildWordRule(['true','false'], 'hl-builtin'),
      NUMBER_RULE
    ],
    diff: [
      { re: /^\+[^\n]*/, cls: 'hl-add' },
      { re: /^-[^\n]*/, cls: 'hl-del' },
      { re: /^@@[^\n]*@@/, cls: 'hl-meta' }
    ],
    markdown: [
      { re: /^#{1,6}\s+[^\n]*/, cls: 'hl-keyword' },
      { re: /`[^`\n]+`/, cls: 'hl-string' },
      { re: /\*\*[^*\n]+\*\*/, cls: 'hl-func' },
      { re: /\[[^\]]+\]\([^)]+\)/, cls: 'hl-prop' }
    ],
    php: [
      C_LIKE_COMMENT_BLOCK, C_LIKE_COMMENT_LINE, HASH_COMMENT, DOUBLE_STR, SINGLE_STR,
      { re: /\$[A-Za-z_][A-Za-z0-9_]*/, cls: 'hl-prop' },
      buildWordRule(['abstract','and','array','as','break','callable','case','catch','class','clone','const','continue','declare','default','do','echo','else','elseif','empty','extends','final','finally','fn','for','foreach','function','global','if','implements','include','instanceof','interface','isset','match','namespace','new','or','print','private','protected','public','readonly','require','return','static','switch','throw','trait','try','unset','use','var','while','yield'], 'hl-keyword'),
      NUMBER_RULE, FUNC_CALL
    ],
    ruby: [
      HASH_COMMENT, DOUBLE_STR, SINGLE_STR,
      { re: /:[A-Za-z_][A-Za-z0-9_]*/, cls: 'hl-prop' },
      buildWordRule(['alias','and','begin','break','case','class','def','defined?','do','else','elsif','end','ensure','false','for','if','in','module','next','nil','not','or','redo','rescue','retry','return','self','super','then','true','undef','unless','until','when','while','yield'], 'hl-keyword'),
      NUMBER_RULE, FUNC_CALL
    ],
    lua: [
      { re: /--\[\[[\s\S]*?\]\]/, cls: 'hl-comment' },
      { re: /--[^\n]*/, cls: 'hl-comment' },
      DOUBLE_STR, SINGLE_STR,
      buildWordRule(['and','break','do','else','elseif','end','false','for','function','goto','if','in','local','nil','not','or','repeat','return','then','true','until','while'], 'hl-keyword'),
      NUMBER_RULE, FUNC_CALL
    ],
    st: [
      { re: /\(\*[\s\S]*?\*\)/, cls: 'hl-comment' },
      C_LIKE_COMMENT_LINE, SINGLE_STR, DOUBLE_STR,
      { re: /\b(?:PROGRAM|END_PROGRAM|FUNCTION|END_FUNCTION|FUNCTION_BLOCK|END_FUNCTION_BLOCK|VAR|VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR_TEMP|VAR_GLOBAL|END_VAR|IF|THEN|ELSIF|ELSE|END_IF|CASE|OF|END_CASE|FOR|TO|BY|DO|END_FOR|WHILE|END_WHILE|REPEAT|UNTIL|END_REPEAT|RETURN|EXIT|AND|OR|XOR|NOT|MOD|TRUE|FALSE)\b/i, cls: 'hl-keyword' },
      { re: /\b(?:BOOL|BYTE|WORD|DWORD|SINT|INT|DINT|LINT|USINT|UINT|UDINT|REAL|LREAL|TIME|STRING|ARRAY|STRUCT)\b/i, cls: 'hl-type' },
      NUMBER_RULE, FUNC_CALL
    ]
  };

  function highlight(code, lang) {
    const resolved = resolveLang(lang);
    const rules = RULES[resolved];
    if (!rules) {
      return escHtml(code);
    }
    return scanTokens(code, rules, resolved);
  }

  function renderCodeBlock(code, lang, options) {
    const opts = options || {};
    const showLineNumbers = opts.lineNumbers !== false;
    const label = displayLang(lang);
    const trimmed = code.replace(/\n$/, '');
    const highlighted = highlight(trimmed, lang);

    let bodyHtml;
    if (showLineNumbers) {
      const lines = highlighted.split('\n');
      const rows = lines.map((line, idx) =>
        `<span class="code-line"><span class="code-ln">${idx + 1}</span><span class="code-text">${line || ' '}</span></span>`
      ).join('');
      bodyHtml = `<pre class="md-pre has-ln"><code class="md-code lang-${escHtml(resolveLang(lang))}">${rows}</code></pre>`;
    } else {
      bodyHtml = `<pre class="md-pre"><code class="md-code lang-${escHtml(resolveLang(lang))}">${highlighted}</code></pre>`;
    }

    const encodedRaw = encodeURIComponent(trimmed);
    return (
      `<div class="code-block-wrapper" data-lang="${escHtml(resolveLang(lang))}">` +
        `<div class="code-block-header">` +
          `<span class="code-lang-badge">${escHtml(label)}</span>` +
          `<button class="code-copy-btn" type="button" data-code="${encodedRaw}" title="复制代码">复制</button>` +
        `</div>` +
        bodyHtml +
      `</div>`
    );
  }

  global.MarkdownYHighlighter = {
    highlight,
    renderCodeBlock,
    resolveLang,
    displayLang,
    supportedLanguages: Object.keys(LANG_NAMES)
  };
})(window);
