/* MarkdownY 纯离线 LaTeX -> 原生 MathML 数学公式渲染引擎 */
(function (global) {
  'use strict';

  function escHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const GREEK_AND_SYMBOLS = {
    // 小写希腊字母
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
    rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
    phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    // 大写希腊字母
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    // 运算符与关系符
    pm: '±', mp: '∓', times: '×', div: '÷', cdot: '⋅', ast: '∗', star: '⋆',
    circ: '∘', bullet: '∙', oplus: '⊕', ominus: '⊖', otimes: '⊗', oslash: '⊘',
    le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
    approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
    ll: '≪', gg: '≫', prec: '≺', succ: '≻', preceq: '⪯', succeq: '⪰',
    perp: '⊥', parallel: '∥', mid: '∣', nmid: '∤',
    // 集合与逻辑
    in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃',
    supseteq: '⊇', nsubset: '⊄', cup: '∪', cap: '∩', setminus: '∖',
    emptyset: '∅', varnothing: '∅', forall: '∀', exists: '∃', nexists: '∄',
    neg: '¬', lnot: '¬', land: '∧', lor: '∨', top: '⊤', bot: '⊥',
    therefore: '∴', because: '∵',
    // 箭头
    to: '→', rightarrow: '→', leftarrow: '←', gets: '←', leftrightarrow: '↔',
    Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', iff: '⟺',
    implies: '⟹', mapsto: '↦', longrightarrow: '⟶', longleftarrow: '⟵',
    uparrow: '↑', downarrow: '↓', updownarrow: '↕',
    // 省略号与微积分/杂项
    ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱',
    infty: '∞', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ',
    Re: 'ℜ', Im: 'ℑ', wp: '℘', aleph: 'ℵ', deg: '°', angle: '∠',
    triangle: '△', square: '□', prime: '′', checkmark: '✓',
    // 大型算子
    sum: '∑', prod: '∏', coprod: '∐',
    int: '∫', iint: '∬', iiint: '∭', oint: '∮',
    bigcup: '⋃', bigcap: '⋂', bigoplus: 'bigoplus', bigotimes: '⨂',
    // 分隔符
    langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋',
    lbrace: '{', rbrace: '}', Vert: '‖', vert: '|'
  };
  GREEK_AND_SYMBOLS.bigoplus = '⨁';

  const LARGE_OPS = new Set([
    'sum', 'prod', 'coprod', 'int', 'iint', 'iiint', 'oint', 'bigcup', 'bigcap',
    'bigoplus', 'bigotimes', 'lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf'
  ]);

  const FUNCTIONS = new Set([
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
    'sinh', 'cosh', 'tanh', 'log', 'ln', 'lg', 'exp', 'lim', 'limsup', 'liminf',
    'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'lcm', 'mod', 'Pr', 'arg'
  ]);

  const ACCENTS = {
    hat: '^', widehat: '^', bar: '¯', overline: '¯', vec: '→',
    tilde: '~', widetilde: '~', dot: '˙', ddot: '¨', underline: '_'
  };

  const BLACKBOARD = {
    R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', E: '𝔼', F: '𝔽', H: 'ℍ'
  };

  const CALLIGRAPHIC = {
    A: '𝒜', B: 'ℬ', C: '𝒞', D: '𝒟', E: 'ℰ', F: 'ℱ', G: '𝒢', H: 'ℋ',
    I: 'ℐ', J: '𝒥', K: '𝒦', L: 'ℒ', M: 'ℳ', N: '𝒩', O: '𝒪', P: '𝒫',
    Q: '𝒬', R: 'ℛ', S: '𝒮', T: '𝒯', U: '𝒰', V: '𝒱', W: '𝒲', X: '𝒳', Y: '𝒴', Z: '𝒵'
  };

  const ENV_DELIMS = {
    matrix: ['', ''],
    pmatrix: ['(', ')'],
    bmatrix: ['[', ']'],
    Bmatrix: ['{', '}'],
    vmatrix: ['|', '|'],
    Vmatrix: ['‖', '‖'],
    cases: ['{', ''],
    aligned: ['', ''],
    align: ['', ''],
    gather: ['', '']
  };

  class TexParser {
    constructor(input, displayMode) {
      this.s = String(input || '');
      this.i = 0;
      this.n = this.s.length;
      this.display = Boolean(displayMode);
    }

    skipSpaces() {
      while (this.i < this.n && /\s/.test(this.s[this.i])) this.i++;
    }

    readCommand() {
      this.i++; // skip '\'
      if (this.i >= this.n) return '';
      const ch = this.s[this.i];
      if (/[A-Za-z]/.test(ch)) {
        const start = this.i;
        while (this.i < this.n && /[A-Za-z]/.test(this.s[this.i])) this.i++;
        return this.s.slice(start, this.i);
      }
      this.i++;
      return ch;
    }

    readRawGroup() {
      this.skipSpaces();
      if (this.i >= this.n) return '';
      if (this.s[this.i] === '{') {
        this.i++;
        let depth = 1;
        const start = this.i;
        while (this.i < this.n && depth > 0) {
          if (this.s[this.i] === '\\' && this.i + 1 < this.n) {
            this.i += 2;
            continue;
          }
          if (this.s[this.i] === '{') depth++;
          else if (this.s[this.i] === '}') depth--;
          if (depth > 0) this.i++;
        }
        const out = this.s.slice(start, this.i);
        if (this.i < this.n && this.s[this.i] === '}') this.i++;
        return out;
      }
      if (this.s[this.i] === '\\') {
        return '\\' + this.readCommand();
      }
      return this.s[this.i++];
    }

    readOptionalBracket() {
      this.skipSpaces();
      if (this.i >= this.n || this.s[this.i] !== '[') return null;
      this.i++;
      let depth = 1;
      const start = this.i;
      while (this.i < this.n && depth > 0) {
        if (this.s[this.i] === '[') depth++;
        else if (this.s[this.i] === ']') depth--;
        if (depth > 0) this.i++;
      }
      const out = this.s.slice(start, this.i);
      if (this.i < this.n && this.s[this.i] === ']') this.i++;
      return out;
    }

    readDelimiterToken() {
      this.skipSpaces();
      if (this.i >= this.n) return '';
      if (this.s[this.i] === '\\') {
        const cmd = this.readCommand();
        if (cmd === '{' || cmd === 'lbrace') return '{';
        if (cmd === '}' || cmd === 'rbrace') return '}';
        if (cmd === '|' || cmd === 'Vert') return '‖';
        if (GREEK_AND_SYMBOLS[cmd]) return GREEK_AND_SYMBOLS[cmd];
        return cmd;
      }
      const ch = this.s[this.i++];
      return ch === '.' ? '' : ch;
    }

    parseSequence(stopChar) {
      const nodes = [];
      while (this.i < this.n) {
        this.skipSpaces();
        if (this.i >= this.n) break;
        const ch = this.s[this.i];
        if (stopChar && ch === stopChar) {
          this.i++;
          break;
        }
        if (ch === '\\') {
          const save = this.i;
          const cmd = this.readCommand();
          if (cmd === 'right') {
            if (stopChar === '\\right') {
              break;
            }
            this.i = save;
            break;
          }
          const node = this.parseCommand(cmd);
          nodes.push(this.attachScripts(node.html, node.isLargeOp));
          continue;
        }
        const atom = this.parseAtom(ch);
        nodes.push(this.attachScripts(atom, false));
      }
      if (nodes.length === 0) return '<mrow></mrow>';
      if (nodes.length === 1) return nodes[0];
      return `<mrow>${nodes.join('')}</mrow>`;
    }

    parseSingleArg() {
      this.skipSpaces();
      if (this.i >= this.n) return '<mrow></mrow>';
      const ch = this.s[this.i];
      if (ch === '{') {
        this.i++;
        return this.parseSequence('}');
      }
      if (ch === '\\') {
        const cmd = this.readCommand();
        return this.parseCommand(cmd).html;
      }
      // TeX 标准：未用花括号包裹时，数字/字母参数仅消费单个字符（如 \frac12、x_12）
      if (/[0-9]/.test(ch)) {
        this.i++;
        return `<mn>${escHtml(ch)}</mn>`;
      }
      return this.parseAtom(ch);
    }

    attachScripts(baseHtml, isLargeOp) {
      let sub = null;
      let sup = null;
      for (let k = 0; k < 2; k++) {
        this.skipSpaces();
        if (this.i >= this.n) break;
        const ch = this.s[this.i];
        if (ch === '_' && sub === null) {
          this.i++;
          sub = this.parseSingleArg();
        } else if (ch === '^' && sup === null) {
          this.i++;
          sup = this.parseSingleArg();
        } else {
          break;
        }
      }
      if (sub === null && sup === null) return baseHtml;
      const useUnderOver = this.display && isLargeOp;
      if (sub !== null && sup !== null) {
        return useUnderOver
          ? `<munderover>${baseHtml}${sub}${sup}</munderover>`
          : `<msubsup>${baseHtml}${sub}${sup}</msubsup>`;
      }
      if (sub !== null) {
        return useUnderOver
          ? `<munder>${baseHtml}${sub}</munder>`
          : `<msub>${baseHtml}${sub}</msub>`;
      }
      return useUnderOver
        ? `<mover>${baseHtml}${sup}</mover>`
        : `<msup>${baseHtml}${sup}</msup>`;
    }

    parseAtom(ch) {
      if (ch === '{') {
        this.i++;
        return this.parseSequence('}');
      }
      if (ch === '}') {
        this.i++;
        return '';
      }
      if (/[0-9]/.test(ch)) {
        const start = this.i;
        while (this.i < this.n && /[0-9.]/.test(this.s[this.i])) this.i++;
        return `<mn>${escHtml(this.s.slice(start, this.i))}</mn>`;
      }
      if (/[A-Za-z]/.test(ch)) {
        this.i++;
        return `<mi>${escHtml(ch)}</mi>`;
      }
      this.i++;
      if (ch === '-') return '<mo>−</mo>';
      if (ch === '+') return '<mo>+</mo>';
      if (ch === '=') return '<mo>=</mo>';
      if (ch === '\'') return '<mo>′</mo>';
      if (ch === ',') return '<mo>,</mo>';
      return `<mo>${escHtml(ch)}</mo>`;
    }

    parseEnvironment(envName) {
      const endTag = `\\end{${envName}}`;
      const endIdx = this.s.indexOf(endTag, this.i);
      let body;
      if (endIdx === -1) {
        body = this.s.slice(this.i);
        this.i = this.n;
      } else {
        body = this.s.slice(this.i, endIdx);
        this.i = endIdx + endTag.length;
      }

      const rowStrs = body.split(/\\\\(?:\[[^\]]*\])?/);
      const trs = rowStrs
        .map((r) => r.trim())
        .filter((r, idx, arr) => r !== '' || arr.length === 1 || idx < arr.length - 1)
        .map((row) => {
          const cells = row.split('&');
          const tds = cells.map((cell) => {
            const p = new TexParser(cell.trim(), this.display);
            return `<mtd>${p.parseSequence(null)}</mtd>`;
          }).join('');
          return `<mtr>${tds}</mtr>`;
        }).join('');

      const table = `<mtable${envName === 'cases' ? ' columnalign="left left"' : ''}>${trs}</mtable>`;
      const delims = ENV_DELIMS[envName] || ['', ''];
      if (delims[0] || delims[1]) {
        const l = delims[0] ? `<mo stretchy="true">${escHtml(delims[0])}</mo>` : '';
        const r = delims[1] ? `<mo stretchy="true">${escHtml(delims[1])}</mo>` : '';
        return `<mrow>${l}${table}${r}</mrow>`;
      }
      return table;
    }

    parseCommand(cmd) {
      if (!cmd) return { html: '', isLargeOp: false };

      if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
        const num = this.parseSingleArg();
        const den = this.parseSingleArg();
        return { html: `<mfrac>${num}${den}</mfrac>`, isLargeOp: false };
      }

      if (cmd === 'sqrt') {
        const opt = this.readOptionalBracket();
        const body = this.parseSingleArg();
        if (opt !== null) {
          const idxHtml = new TexParser(opt, false).parseSequence(null);
          return { html: `<mroot>${body}${idxHtml}</mroot>`, isLargeOp: false };
        }
        return { html: `<msqrt>${body}</msqrt>`, isLargeOp: false };
      }

      if (cmd === 'left') {
        const open = this.readDelimiterToken();
        const inner = this.parseSequence('\\right');
        const close = this.readDelimiterToken();
        const l = open ? `<mo stretchy="true">${escHtml(open)}</mo>` : '';
        const r = close ? `<mo stretchy="true">${escHtml(close)}</mo>` : '';
        return { html: `<mrow>${l}${inner}${r}</mrow>`, isLargeOp: false };
      }

      if (cmd === 'begin') {
        const envName = this.readRawGroup().trim();
        return { html: this.parseEnvironment(envName), isLargeOp: false };
      }

      if (cmd === 'text' || cmd === 'textrm' || cmd === 'textup' || cmd === 'mbox') {
        const txt = this.readRawGroup();
        return { html: `<mtext>${escHtml(txt)}</mtext>`, isLargeOp: false };
      }

      if (cmd === 'operatorname') {
        const txt = this.readRawGroup();
        return { html: `<mi mathvariant="normal">${escHtml(txt)}</mi>`, isLargeOp: LARGE_OPS.has(txt) };
      }

      if (cmd === 'mathrm' || cmd === 'rm') {
        const raw = this.readRawGroup();
        return { html: `<mi mathvariant="normal">${escHtml(raw)}</mi>`, isLargeOp: false };
      }

      if (cmd === 'mathbf' || cmd === 'boldsymbol' || cmd === 'bm') {
        const inner = this.parseSingleArg();
        return { html: `<mstyle mathvariant="bold">${inner}</mstyle>`, isLargeOp: false };
      }

      if (cmd === 'mathit') {
        const inner = this.parseSingleArg();
        return { html: `<mstyle mathvariant="italic">${inner}</mstyle>`, isLargeOp: false };
      }

      if (cmd === 'mathbb') {
        const raw = this.readRawGroup();
        const mapped = raw.split('').map((ch) => BLACKBOARD[ch] || ch).join('');
        return { html: `<mi mathvariant="double-struck">${escHtml(mapped)}</mi>`, isLargeOp: false };
      }

      if (cmd === 'mathcal') {
        const raw = this.readRawGroup();
        const mapped = raw.split('').map((ch) => CALLIGRAPHIC[ch] || ch).join('');
        return { html: `<mi mathvariant="script">${escHtml(mapped)}</mi>`, isLargeOp: false };
      }

      if (ACCENTS[cmd]) {
        const base = this.parseSingleArg();
        const sym = ACCENTS[cmd];
        if (cmd === 'underline') {
          return { html: `<munder accentunder="true">${base}<mo stretchy="true">${sym}</mo></munder>`, isLargeOp: false };
        }
        const stretchy = (cmd === 'overline' || cmd === 'bar' || cmd === 'widehat' || cmd === 'widetilde' || cmd === 'vec');
        return {
          html: `<mover accent="true">${base}<mo${stretchy ? ' stretchy="true"' : ''}>${sym}</mo></mover>`,
          isLargeOp: false
        };
      }

      if (cmd === ',' || cmd === ';' || cmd === ':' || cmd === 'quad' || cmd === 'qquad' || cmd === ' ') {
        const w = cmd === 'qquad' ? '2em' : (cmd === 'quad' ? '1em' : (cmd === ';' ? '0.28em' : '0.18em'));
        return { html: `<mspace width="${w}"/>`, isLargeOp: false };
      }

      if (cmd === '!') {
        return { html: '', isLargeOp: false };
      }

      if (cmd === '\\') {
        return { html: '<mspace linebreak="newline"/>', isLargeOp: false };
      }

      if (cmd === '{' || cmd === '}' || cmd === '%' || cmd === '$' || cmd === '&' || cmd === '#' || cmd === '_') {
        return { html: `<mo>${escHtml(cmd)}</mo>`, isLargeOp: false };
      }

      if (FUNCTIONS.has(cmd)) {
        return { html: `<mi mathvariant="normal">${escHtml(cmd)}</mi>`, isLargeOp: LARGE_OPS.has(cmd) };
      }

      if (Object.prototype.hasOwnProperty.call(GREEK_AND_SYMBOLS, cmd)) {
        const sym = GREEK_AND_SYMBOLS[cmd];
        const isOp = LARGE_OPS.has(cmd);
        const isGreek = /^[α-ωΑ-Ωϵεϑϖϱςϕφ]$/.test(sym);
        return {
          html: isGreek ? `<mi>${escHtml(sym)}</mi>` : `<mo${isOp ? ' largeop="true"' : ''}>${escHtml(sym)}</mo>`,
          isLargeOp: isOp
        };
      }

      if (cmd === 'binom') {
        const n = this.parseSingleArg();
        const k = this.parseSingleArg();
        return { html: `<mrow><mo stretchy="true">(</mo><mfrac linethickness="0">${n}${k}</mfrac><mo stretchy="true">)</mo></mrow>`, isLargeOp: false };
      }

      return { html: `<mi mathvariant="normal">${escHtml(cmd)}</mi>`, isLargeOp: false };
    }
  }

  function render(tex, displayMode) {
    const raw = String(tex || '').trim();
    if (!raw) return '';
    try {
      const parser = new TexParser(raw, displayMode);
      const body = parser.parseSequence(null);
      const modeAttr = displayMode ? 'block' : 'inline';
      return `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${modeAttr}">${body}</math>`;
    } catch {
      return `<span class="math-fallback">${escHtml(raw)}</span>`;
    }
  }

  global.MarkdownYMath = { render };
})(window);
