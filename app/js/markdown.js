/* MarkdownY GFM + Obsidian + Math + Mermaid 解析与渲染引擎 */
(function (global) {
  'use strict';

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function unescHtml(str) {
    return String(str)
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&amp;/g, '&');
  }

  function slugify(text, usedSlugs) {
    let base = String(text || '')
      .toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^\u4e00-\u9fa5a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-');
    if (!base) base = 'section';
    let slug = base;
    let count = 1;
    while (usedSlugs.has(slug)) {
      slug = `${base}-${count++}`;
    }
    usedSlugs.add(slug);
    return slug;
  }

  const EMOJI_MAP = {
    rocket: '🚀', bulb: '💡', warning: '⚠️', white_check_mark: '✅', check: '✅',
    x: '❌', fire: '🔥', sparkles: '✨', memo: '📝', tada: '🎉', star: '⭐',
    heart: '❤️', thumbsup: '👍', '+1': '👍', thumbsdown: '👎', '-1': '👎',
    bug: '🐛', wrench: '🔧', hammer: '🔨', gear: '⚙️', book: '📖', books: '📚',
    bookmark: '🔖', link: '🔗', pin: '📌', pushpin: '📌', clock: '🕒',
    calendar: '📅', folder: '📁', file: '📄', search: '🔍', lock: '🔒',
    key: '🔑', zap: '⚡', boom: '💥', eyes: '👀', thinking: '🤔',
    smile: '😄', grin: '😁', joy: '😂', wink: '😉', cool: '😎',
    cry: '😢', heart_eyes: '😍', party: '🥳', clap: '👏', ok_hand: '👌',
    wave: '👋', pray: '🙏', muscle: '💪', trophy: '🏆', medal: '🏅',
    target: '🎯', dart: '🎯', chart: '📊', bar_chart: '📊', graph: '📈',
    checkered_flag: '🏁', flag: '🚩', bell: '🔔', mute: '🔇', megaphone: '📢',
    speech_balloon: '💬', mail: '✉️', email: '📧', inbox: '📥', outbox: '📤',
    package: '📦', hourglass: '⏳', stopwatch: '⏱️', alarm_clock: '⏰',
    coffee: '☕', tea: '🍵', sun: '☀️', moon: '🌙', cloud: '☁️', rainbow: '🌈',
    snowflake: '❄️', umbrella: '☔', computer: '💻', desktop: '🖥️',
    globe: '🌐', house: '🏠', arrow_right: '➡️', arrow_left: '⬅️',
    arrow_up: '⬆️', arrow_down: '⬇️', info: 'ℹ️', question: '❓',
    exclamation: '❗', recycle: '♻️', shield: '🛡️', crown: '👑', gem: '💎',
    seedling: '🌱', tree: '🌳', music: '🎵', art: '🎨', camera: '📷',
    video: '🎬', microscope: '🔬', telescope: '🔭', compass: '🧭'
  };

  const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i;

  function isSafeHref(href) {
    if (!href) return false;
    const normalized = String(href).replace(/[\u0000-\u0020\u007f]+/g, '');
    if (!normalized) return false;
    if (normalized.startsWith('#') || normalized.startsWith('/') || normalized.startsWith('./') || normalized.startsWith('../')) {
      return true;
    }
    const colonIdx = normalized.indexOf(':');
    if (colonIdx === -1) return true;
    const slashIdx = normalized.indexOf('/');
    const qIdx = normalized.indexOf('?');
    const hashIdx = normalized.indexOf('#');
    const firstDelim = Math.min(
      slashIdx === -1 ? Infinity : slashIdx,
      qIdx === -1 ? Infinity : qIdx,
      hashIdx === -1 ? Infinity : hashIdx
    );
    if (firstDelim < colonIdx) return true;
    const scheme = normalized.slice(0, colonIdx + 1).toLowerCase();
    return scheme === 'https:' || scheme === 'http:' || scheme === 'mailto:' || scheme === 'tel:';
  }

  function isSafeImgSrc(src) {
    if (!src) return false;
    const normalized = String(src).replace(/[\u0000-\u0020\u007f]+/g, '');
    if (!normalized) return false;
    if (/^(?:javascript:|vbscript:|data:text\/html)/i.test(normalized)) {
      return false;
    }
    if (/^data:/i.test(normalized)) {
      return /^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml);/i.test(normalized);
    }
    return true;
  }

  function resolveAssetSrc(src, baseDir, assetToken) {
    let s = (src || '').trim();
    if (s.startsWith('<') && s.endsWith('>')) {
      s = s.slice(1, -1).trim();
    }
    if (!s) return '';
    if (/^(?:https?:|data:|blob:)/i.test(s)) {
      return s;
    }
    if (/^\/api\//i.test(s)) {
      if (assetToken && !/[?&]token=/.test(s)) {
        const sep = s.indexOf('?') >= 0 ? '&' : '?';
        return `${s}${sep}token=${encodeURIComponent(assetToken)}`;
      }
      return s;
    }
    const q = new URLSearchParams();
    q.set('path', s);
    if (baseDir) q.set('baseDir', baseDir);
    if (assetToken) q.set('token', assetToken);
    return `/api/asset?${q.toString()}`;
  }

  function normNoteKey(s) {
    return String(s || '').trim().toLowerCase().replace(/\\/g, '/').replace(/\.(?:md|markdown|mdown|mkd|txt)$/i, '');
  }

  function isKnownNote(target, knownNotes) {
    if (!knownNotes || typeof knownNotes.has !== 'function') return true;
    if (knownNotes.size === 0) return false;
    const key = normNoteKey(target);
    if (knownNotes.has(key)) return true;
    const leaf = key.split('/').pop();
    return knownNotes.has(leaf);
  }

  function readLinkDest(str, openParenIdx) {
    let i = openParenIdx + 1;
    const n = str.length;
    while (i < n && (str[i] === ' ' || str[i] === '\t')) i++;
    if (i >= n) return null;

    let url = '';
    if (str[i] === '<') {
      const closeAngle = str.indexOf('>', i + 1);
      if (closeAngle === -1) return null;
      url = str.slice(i + 1, closeAngle).trim();
      i = closeAngle + 1;
    } else {
      let depth = 0;
      const start = i;
      while (i < n) {
        const ch = str[i];
        if (ch === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (ch === '(') {
          depth++;
          i++;
          continue;
        }
        if (ch === ')') {
          if (depth === 0) break;
          depth--;
          i++;
          continue;
        }
        if (ch === ' ') break;
        i++;
      }
      url = str.slice(start, i);
    }

    while (i < n && (str[i] === ' ' || str[i] === '\t')) i++;
    let title = '';
    if (i < n && str[i] === '"') {
      const closeQuote = str.indexOf('"', i + 1);
      if (closeQuote !== -1) {
        title = str.slice(i + 1, closeQuote);
        i = closeQuote + 1;
        while (i < n && (str[i] === ' ' || str[i] === '\t')) i++;
      }
    }
    if (i < n && str[i] === ')') {
      return { url, title, endIdx: i };
    }
    return null;
  }

  // 解析 [label](dest "title") 与 ![alt](dest "title")
  function parseLinksAndImages(str, ctx, stash) {
    let out = '';
    let i = 0;
    const n = str.length;

    while (i < n) {
      const isImg = str[i] === '!' && str[i + 1] === '[';
      const isLink = str[i] === '[';
      if (!isImg && !isLink) {
        out += str[i++];
        continue;
      }

      const labelStart = isImg ? i + 2 : i + 1;
      let j = labelStart;
      let bracketDepth = 1;
      while (j < n && bracketDepth > 0) {
        if (str[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (str[j] === '[') bracketDepth++;
        else if (str[j] === ']') bracketDepth--;
        j++;
      }

      if (bracketDepth === 0 && str[j] === '(') {
        const dest = readLinkDest(str, j);
        if (dest) {
          const label = str.slice(labelStart, j - 1);
          if (isImg) {
            if (!isSafeImgSrc(dest.url)) {
              out += stash(escHtml(label));
            } else {
              const resolved = resolveAssetSrc(dest.url, ctx.baseDir, ctx.assetToken);
              const t = dest.title ? ` title="${escHtml(dest.title)}"` : '';
              out += stash(`<img class="md-img" src="${escHtml(resolved)}" alt="${escHtml(label)}"${t} loading="lazy">`);
            }
          } else {
            const inner = parseInline(label, ctx);
            if (!isSafeHref(dest.url)) {
              out += stash(inner);
            } else {
              const safeHref = dest.url.trim();
              const t = dest.title ? ` title="${escHtml(dest.title)}"` : '';
              const target = /^https?:/i.test(safeHref) ? ' target="_blank" rel="noopener noreferrer"' : '';
              out += stash(`<a href="${escHtml(safeHref)}"${t}${target}>${inner}</a>`);
            }
          }
          i = dest.endIdx + 1;
          continue;
        }
      }

      out += str[i++];
    }

    return out;
  }

  // 解析行内 LaTeX $...$，严格避免货币误判（$100, $50 到 $80, \$5）
  function parseInlineMath(str, ctx, stash) {
    if (!ctx.enableMath || !global.MarkdownYMath) return str;
    let out = '';
    let i = 0;
    const n = str.length;

    while (i < n) {
      if (str[i] === '\\' && str[i + 1] === '$') {
        out += stash('$');
        i += 2;
        continue;
      }
      if (str[i] === '$' && str[i + 1] !== '$' && str[i + 1] !== undefined && !/\s/.test(str[i + 1])) {
        // 起始 $ 后是非空白；扫描闭合 $
        let j = i + 1;
        let found = -1;
        while (j < n) {
          if (str[j] === '\\' && j + 1 < n) {
            j += 2;
            continue;
          }
          if (str[j] === '\n') break;
          if (str[j] === '$') {
            const prev = str[j - 1];
            const next = str[j + 1];
            // 闭合 $ 前不得是空白，且后方不得紧跟数字（防 "$50 到 $80"）
            if (!/\s/.test(prev) && !(next && /[0-9]/.test(next)) && next !== '$') {
              found = j;
              break;
            }
            break;
          }
          j++;
        }
        if (found !== -1) {
          const tex = str.slice(i + 1, found);
          // 纯数字或带逗号/小数点且无运算符的情况视为货币而非公式
          const looksLikeCurrency = /^\d[\d,.]*(?:\s*(?:到|至|-|and|or)\s*\$?\d[\d,.]*)?$/i.test(tex.trim());
          // 含空格且两侧是纯金额（如 "50 到 "）也不匹配（已通过前字符空白排除）
          if (!looksLikeCurrency && tex.length > 0 && !/\u0000/.test(tex)) {
            const mml = global.MarkdownYMath.render(tex, false);
            out += stash(`<span class="md-math-inline">${mml}</span>`);
            i = found + 1;
            continue;
          }
        }
      }
      out += str[i++];
    }
    return out;
  }

  function parseInline(text, ctx) {
    if (!text) return '';
    const tokens = [];
    function stash(html) {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000T${idx}\u0000`;
    }

    let s = String(text);

    // 1. 行内代码（先保护成对双反斜杠和转义反引号）
    s = s.replace(/\\\\/g, () => '\u0000BS\u0000');
    s = s.replace(/\\`/g, () => stash('`'));
    s = s.replace(/(`+)([\s\S]*?)\1/g, (_, _ticks, code) => {
      return stash(`<code class="inline-code">${escHtml(code.replace(/\u0000BS\u0000/g, '\\\\').trim())}</code>`);
    });
    s = s.replace(/\u0000BS\u0000/g, '\\\\');

    // 2. 行内数学公式 $...$
    s = parseInlineMath(s, ctx, stash);

    // 3. 尖括号自动链接 <https://...>
    s = s.replace(/<(https?:\/\/[^\s<>]+)>/gi, (_, url) => {
      if (!isSafeHref(url)) return escHtml(`<${url}>`);
      return stash(`<a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${escHtml(url)}</a>`);
    });

    // 4. 允许安全内联标签 <kbd>, <br>, <sup>, <sub>, <mark>
    s = s.replace(/<kbd>([^<]+)<\/kbd>/gi, (_, inner) => stash(`<kbd>${escHtml(inner)}</kbd>`));
    s = s.replace(/<br\s*\/?>/gi, () => stash('<br>'));
    s = s.replace(/<(sup|sub|mark)>([^<]+)<\/\1>/gi, (_, tag, inner) => stash(`<${tag.toLowerCase()}>${escHtml(inner)}</${tag.toLowerCase()}>`));

    // 5. Obsidian 嵌入 ![[target]] / ![[target|alias]]
    if (ctx.enableWikiLinks) {
      s = s.replace(/!\[\[([^\]\n]+)\]\]/g, (_, rawInner) => {
        const pipeIdx = rawInner.indexOf('|');
        const targetPart = (pipeIdx >= 0 ? rawInner.slice(0, pipeIdx) : rawInner).trim();
        const alias = pipeIdx >= 0 ? rawInner.slice(pipeIdx + 1).trim() : '';
        const hashIdx = targetPart.indexOf('#');
        const noteTarget = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim();
        const heading = hashIdx >= 0 ? targetPart.slice(hashIdx + 1).trim() : '';
        if (!noteTarget) return escHtml(`![[${rawInner}]]`);

        if (IMAGE_EXT_RE.test(noteTarget)) {
          const resolved = resolveAssetSrc(noteTarget, ctx.baseDir, ctx.assetToken);
          const alt = alias || noteTarget;
          return stash(`<img class="md-img" src="${escHtml(resolved)}" alt="${escHtml(alt)}" loading="lazy">`);
        }

        ctx.linksSet.add(noteTarget);
        const label = alias || targetPart;
        const unresolved = !isKnownNote(noteTarget, ctx.knownNotes);
        if (ctx.isEmbedPass) {
          return stash(
            `<a class="wiki-link${unresolved ? ' is-unresolved' : ''}" href="#" data-wiki-target="${escHtml(noteTarget)}" data-wiki-heading="${escHtml(heading)}">📎 ${escHtml(label)}</a>`
          );
        }
        return stash(
          `<div class="wiki-embed${unresolved ? ' is-unresolved' : ''}" data-wiki-target="${escHtml(noteTarget)}" data-wiki-heading="${escHtml(heading)}">` +
            `<div class="wiki-embed-header">` +
              `<span class="wiki-embed-icon">📎</span>` +
              `<span class="wiki-embed-title">${escHtml(label)}</span>` +
              `<a class="wiki-link wiki-embed-open${unresolved ? ' is-unresolved' : ''}" href="#" data-wiki-target="${escHtml(noteTarget)}" data-wiki-heading="${escHtml(heading)}">${unresolved ? '创建笔记' : '打开笔记'}</a>` +
            `</div>` +
            (unresolved ? '' : `<div class="wiki-embed-body"></div>`) +
          `</div>`
        );
      });

      // 6. Obsidian 双向链接 [[target#heading|alias]]
      s = s.replace(/\[\[([^\]\n]+)\]\]/g, (_, rawInner) => {
        const pipeIdx = rawInner.indexOf('|');
        const targetPart = (pipeIdx >= 0 ? rawInner.slice(0, pipeIdx) : rawInner).trim();
        const alias = pipeIdx >= 0 ? rawInner.slice(pipeIdx + 1).trim() : '';
        const hashIdx = targetPart.indexOf('#');
        const noteTarget = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim();
        const heading = hashIdx >= 0 ? targetPart.slice(hashIdx + 1).trim() : '';
        if (!noteTarget && !heading) return escHtml(`[[${rawInner}]]`);
        if (noteTarget) ctx.linksSet.add(noteTarget);
        const display = alias || (noteTarget ? (heading ? `${noteTarget} > ${heading}` : noteTarget) : heading);
        const unresolved = noteTarget ? !isKnownNote(noteTarget, ctx.knownNotes) : false;
        return stash(
          `<a class="wiki-link${unresolved ? ' is-unresolved' : ''}" href="#" data-wiki-target="${escHtml(noteTarget)}" data-wiki-heading="${escHtml(heading)}">${escHtml(display)}</a>`
        );
      });
    }

    // 7. 标准 Markdown 图片与链接
    s = parseLinksAndImages(s, ctx, stash);

    // 8. 脚注引用 [^id]
    s = s.replace(/\[\^([^\]]+)\]/g, (_, id) => {
      if (ctx.footnotes && Object.prototype.hasOwnProperty.call(ctx.footnotes, id)) {
        return stash(`<sup class="fn-ref"><a href="#fn-${escHtml(id)}" id="fnref-${escHtml(id)}">[${escHtml(id)}]</a></sup>`);
      }
      return `[^${id}]`;
    });

    // 9. 反斜杠转义输出字面字符
    s = s.replace(/\\([\\`*_{}[\]()#+\-.!~=|<>^$])/g, (_, ch) => stash(escHtml(ch)));

    // 10. 裸 URL 自动链接
    s = s.replace(/(^|[\s(>])(https?:\/\/[^\s<>"')\u0000\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]+)/gi, (full, prefix, rawUrl) => {
      let url = rawUrl;
      let trailing = '';
      const trailMatch = url.match(/[.,;:!?]+$/);
      if (trailMatch) {
        trailing = trailMatch[0];
        url = url.slice(0, -trailing.length);
      }
      if (!url || !isSafeHref(url)) return full;
      return `${prefix}${stash(`<a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${escHtml(url)}</a>`)}${trailing}`;
    });

    // 11. Obsidian 标签 #tag / #parent/child（排除纯 3/6 位十六进制颜色）
    if (ctx.enableWikiLinks) {
      s = s.replace(/(^|[\s(\uff08\u3001\uff0c,;])#([A-Za-z\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5/-]*)/g, (full, prefix, tag) => {
        if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(tag)) return full;
        ctx.tagsSet.add(tag);
        return `${prefix}${stash(`<span class="md-tag" data-tag="${escHtml(tag)}">#${escHtml(tag)}</span>`)}`;
      });
    }

    // 12. 常用 Emoji 短码
    s = s.replace(/:([a-z0-9_+-]+):/g, (full, name) => {
      const emoji = EMOJI_MAP[name];
      return emoji ? stash(emoji) : full;
    });

    // 转义剩余 HTML
    s = escHtml(s);

    // 13. 粗斜体 / 粗体 / 斜体 / 删除线 / 高亮 / 上下标
    s = s.replace(/\*\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/___([^\s_](?:[\s\S]*?[^\s_])?)___/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^\s_](?:[\s\S]*?[^\s_])?)__/g, '<strong>$1</strong>');
    s = s.replace(/\*([^\s*](?:[^*]*?[^\s*])?)\*/g, '<em>$1</em>');
    s = s.replace(/(^|[^a-zA-Z0-9])_([^\s_](?:[^_]*?[^\s_])?)_(?=[^a-zA-Z0-9]|$)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/==([^=]+)==/g, '<mark>$1</mark>');
    s = s.replace(/(^|[^~])~([^\s~][^~\n]{0,30}?)~(?!~)/g, '$1<sub>$2</sub>');
    s = s.replace(/(^|[^^])\^([^\s^][^^\n]{0,30}?)\^(?!\^)/g, '$1<sup>$2</sup>');

    // 恢复占位符
    s = s.replace(/\u0000T(\d+)\u0000/g, (_, idx) => tokens[Number(idx)]);
    return s;
  }

  function stripHtmlToText(html) {
    return unescHtml(String(html || '').replace(/<[^>]+>/g, ''));
  }

  function splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

    const cells = [];
    let cur = '';
    let i = 0;
    const n = trimmed.length;
    while (i < n) {
      const ch = trimmed[i];
      if (ch === '\\' && i + 1 < n && trimmed[i + 1] === '|') {
        cur += '|';
        i += 2;
        continue;
      }
      if (ch === '`') {
        let tickLen = 1;
        while (i + tickLen < n && trimmed[i + tickLen] === '`') tickLen++;
        const ticks = '`'.repeat(tickLen);
        const closeIdx = trimmed.indexOf(ticks, i + tickLen);
        if (closeIdx !== -1) {
          cur += trimmed.slice(i, closeIdx + tickLen);
          i = closeIdx + tickLen;
          continue;
        }
        cur += ticks;
        i += tickLen;
        continue;
      }
      if (ch === '|') {
        cells.push(cur.trim());
        cur = '';
        i++;
        continue;
      }
      cur += ch;
      i++;
    }
    cells.push(cur.trim());
    return cells;
  }

  function isTableSeparator(line) {
    const trimmed = line.trim();
    if (!trimmed.includes('-')) return false;
    const cells = splitTableRow(trimmed);
    return cells.length > 0 && cells.every(c => /^:?-{3,}:?$/.test(c));
  }

  function parseTableAlignments(line) {
    return splitTableRow(line).map(c => {
      const left = c.startsWith(':');
      const right = c.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      return 'left';
    });
  }

  const CALLOUT_MAP = {
    NOTE: { label: '说明', cls: 'callout-note', icon: 'ℹ️' },
    TIP: { label: '提示', cls: 'callout-tip', icon: '💡' },
    IMPORTANT: { label: '重要', cls: 'callout-important', icon: '📌' },
    WARNING: { label: '警告', cls: 'callout-warning', icon: '⚠️' },
    CAUTION: { label: '注意', cls: 'callout-caution', icon: '🔥' }
  };

  function parseFrontMatter(lines) {
    if (!lines.length || lines[0].trim() !== '---') return null;
    let endIdx = -1;
    let hasKv = false;
    const entries = [];
    const tags = [];
    let inTagsList = false;

    for (let i = 1; i < Math.min(lines.length, 60); i++) {
      const l = lines[i];
      if (l.trim() === '---' || l.trim() === '...') {
        endIdx = i;
        break;
      }
      if (inTagsList) {
        const lm = l.match(/^\s*-\s+(.+)$/);
        if (lm) {
          const tv = lm[1].trim().replace(/^["'#]+|["']+$/g, '');
          if (tv) tags.push(tv);
          continue;
        }
        inTagsList = false;
      }
      const kv = l.match(/^([A-Za-z0-9_\u4e00-\u9fa5-]+)\s*:\s*(.*)$/);
      if (kv) {
        hasKv = true;
        const key = kv[1];
        const val = kv[2].trim();
        entries.push({ key, value: val });
        if (/^tags?$/i.test(key)) {
          if (!val) {
            inTagsList = true;
          } else {
            const cleaned = val.replace(/^\[|\]$/g, '');
            cleaned.split(/[,\s]+/).forEach((t) => {
              const tv = t.trim().replace(/^["'#]+|["']+$/g, '');
              if (tv) tags.push(tv);
            });
          }
        }
      } else if (l.trim() !== '' && !/^\s+/.test(l) && !/^\s*-\s+/.test(l) && !l.trim().startsWith('#')) {
        return null;
      }
    }
    if (endIdx === -1 || !hasKv) return null;
    return {
      endIdx,
      raw: lines.slice(1, endIdx).join('\n'),
      entries,
      tags
    };
  }

  function renderFrontMatterHtml(fm) {
    const rows = fm.entries.map(e =>
      `<div class="fm-row"><span class="fm-key">${escHtml(e.key)}</span><span class="fm-val">${escHtml(e.value)}</span></div>`
    ).join('');
    return (
      `<details class="md-frontmatter" data-line="1">` +
        `<summary>文档元信息 (${fm.entries.length})</summary>` +
        `<div class="fm-body">${rows}</div>` +
      `</details>`
    );
  }

  function renderNestedList(items, ctx) {
    if (!items.length) return '';

    function renderNode(node) {
      const taskMatch = node.content.match(/^\[([ xX])\]\s*(.*)$/);
      let innerHtml;
      let liClass = '';
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === 'x';
        const disabled = ctx.interactiveTasks ? '' : ' disabled';
        liClass = ` class="task-item${checked ? ' is-done' : ''}"`;
        innerHtml =
          `<label class="task-label">` +
            `<input type="checkbox" class="task-checkbox" data-line="${node.line}"${checked ? ' checked' : ''}${disabled}>` +
            `<span>${parseInline(taskMatch[2], ctx)}</span>` +
          `</label>`;
      } else {
        innerHtml = parseInline(node.content, ctx);
      }

      let childrenHtml = '';
      if (node.children.length > 0) {
        childrenHtml = renderGroup(node.children);
      }
      return `<li${liClass} data-line="${node.line}">${innerHtml}${childrenHtml}</li>`;
    }

    function renderGroup(nodes) {
      if (!nodes.length) return '';
      const segments = [];
      let i = 0;
      while (i < nodes.length) {
        const ordered = nodes[i].ordered;
        const startNum = nodes[i].orderNum;
        const groupNodes = [];
        while (i < nodes.length && nodes[i].ordered === ordered) {
          groupNodes.push(nodes[i]);
          i++;
        }
        const tag = ordered ? 'ol' : 'ul';
        const hasTasks = groupNodes.some(n => /^\[([ xX])\]\s*/.test(n.content));
        const clsAttr = hasTasks ? ' class="task-list"' : '';
        const startAttr = (ordered && startNum !== 1) ? ` start="${startNum}"` : '';
        const lineAttr = ` data-line="${groupNodes[0].line}"`;
        segments.push(`<${tag}${clsAttr}${startAttr}${lineAttr}>${groupNodes.map(renderNode).join('')}</${tag}>`);
      }
      return segments.join('');
    }

    const roots = [];
    const stack = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const node = {
        indent: it.indent,
        ordered: it.ordered,
        orderNum: it.orderNum,
        content: it.content,
        line: it.line,
        children: []
      };

      while (stack.length > 0 && node.indent < stack[stack.length - 1].indent) {
        stack.pop();
      }

      if (stack.length === 0) {
        roots.push(node);
        stack.push({ indent: node.indent, node });
      } else {
        const top = stack[stack.length - 1];
        if (node.indent > top.indent) {
          top.node.children.push(node);
          stack.push({ indent: node.indent, node });
        } else {
          stack.pop();
          if (stack.length > 0) {
            stack[stack.length - 1].node.children.push(node);
          } else {
            roots.push(node);
          }
          stack.push({ indent: node.indent, node });
        }
      }
    }

    return renderGroup(roots);
  }

  const TOC_PLACEHOLDER = '\u0000MDY_INLINE_TOC\u0000';

  function parseBlocks(bodyLines, ctx, toc) {
    const htmlParts = [];
    let i = 0;

    while (i < bodyLines.length) {
      const cur = bodyLines[i];
      if (cur.skip || cur.text.trim() === '') {
        i++;
        continue;
      }

      const line = cur.text;
      const lineNum = cur.line;

      // 0. [TOC] 自动目录占位符
      if (/^\s*(?:\[TOC\]|\[\[_TOC_\]\])\s*$/i.test(line)) {
        htmlParts.push(`<div class="md-inline-toc-wrap" data-line="${lineNum}">${TOC_PLACEHOLDER}</div>`);
        i++;
        continue;
      }

      // 0.5 块级数学公式 $$ ... $$
      if (ctx.enableMath && global.MarkdownYMath && /^\s*\$\$/.test(line)) {
        const trimmed = line.trim();
        const singleMatch = trimmed.match(/^\$\$(.+?)\$\$\s*$/);
        if (singleMatch) {
          const mml = global.MarkdownYMath.render(singleMatch[1], true);
          htmlParts.push(`<div class="md-math-block" data-line="${lineNum}">${mml}</div>`);
          i++;
          continue;
        }
        const texLines = [];
        const startLine = lineNum;
        const firstRest = trimmed.slice(2).trim();
        if (firstRest) texLines.push(firstRest);
        i++;
        while (i < bodyLines.length && !/\$\$\s*$/.test(bodyLines[i].text.trim())) {
          texLines.push(bodyLines[i].text);
          i++;
        }
        if (i < bodyLines.length) {
          const closing = bodyLines[i].text.trim().replace(/\$\$\s*$/, '').trim();
          if (closing) texLines.push(closing);
          i++;
        }
        const mml = global.MarkdownYMath.render(texLines.join('\n'), true);
        htmlParts.push(`<div class="md-math-block" data-line="${startLine}">${mml}</div>`);
        continue;
      }

      // 1. 围栏代码块 ``` 或 ~~~（支持 math/latex/mermaid）
      const fenceMatch = line.match(/^\s*(`{3,}|~{3,})\s*([^\s`]*).*$/);
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0];
        const fenceLen = fenceMatch[1].length;
        const lang = (fenceMatch[2] || '').toLowerCase();
        const codeLines = [];
        i++;
        const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
        while (i < bodyLines.length && !closeRe.test(bodyLines[i].text)) {
          codeLines.push(bodyLines[i].text);
          i++;
        }
        if (i < bodyLines.length) i++;
        const rawCode = codeLines.join('\n');

        if ((lang === 'math' || lang === 'latex' || lang === 'katex') && ctx.enableMath && global.MarkdownYMath) {
          const mml = global.MarkdownYMath.render(rawCode, true);
          htmlParts.push(`<div class="md-math-block" data-line="${lineNum}">${mml}</div>`);
          continue;
        }

        if (lang === 'mermaid' && ctx.enableDiagrams && global.MarkdownYDiagram) {
          const svg = global.MarkdownYDiagram.render(rawCode);
          if (svg) {
            const sourceHtml = global.MarkdownYHighlighter.renderCodeBlock(rawCode, 'plaintext', {
              lineNumbers: false
            });
            htmlParts.push(
              `<div class="md-diagram-card" data-line="${lineNum}">` +
                `<div class="diagram-card-header">` +
                  `<span class="code-lang-badge">MERMAID</span>` +
                  `<button class="diagram-toggle-btn" type="button">查看源码</button>` +
                `</div>` +
                `<div class="diagram-view">${svg}</div>` +
                `<div class="diagram-source hidden">${sourceHtml}</div>` +
              `</div>`
            );
            continue;
          }
        }

        const codeHtml = global.MarkdownYHighlighter.renderCodeBlock(rawCode, lang, {
          lineNumbers: ctx.lineNumbers
        });
        htmlParts.push(`<div class="md-block" data-line="${lineNum}">${codeHtml}</div>`);
        continue;
      }

      // 2. 标题 # H1 ~ ###### H6
      const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const rawText = headingMatch[2].trim();
        const inlineHtml = parseInline(rawText, ctx);
        const plainText = stripHtmlToText(inlineHtml).trim();
        const id = slugify(plainText || rawText, ctx.usedSlugs);
        toc.push({ level, text: plainText, id, line: lineNum });
        htmlParts.push(
          `<h${level} id="${escHtml(id)}" data-line="${lineNum}">${inlineHtml}</h${level}>`
        );
        i++;
        continue;
      }

      // 3. 分割线
      if (/^\s*(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line)) {
        htmlParts.push(`<hr data-line="${lineNum}">`);
        i++;
        continue;
      }

      // 4. 引用块 / GitHub Callouts
      if (/^\s*>\s?/.test(line)) {
        const quoteEntries = [];
        const startLine = lineNum;
        while (
          i < bodyLines.length &&
          (/^\s*>\s?/.test(bodyLines[i].text) ||
            (quoteEntries.length > 0 &&
              bodyLines[i].text.trim() !== '' &&
              !/^(?:#|```|~~~|[-*+]\s|\d+\.\s|\$\$)/.test(bodyLines[i].text)))
        ) {
          quoteEntries.push({
            text: bodyLines[i].text.replace(/^\s*>\s?/, ''),
            line: bodyLines[i].line,
            skip: false
          });
          i++;
        }
        const calloutMatch = quoteEntries[0] && quoteEntries[0].text.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
        if (calloutMatch) {
          const typeKey = calloutMatch[1].toUpperCase();
          const meta = CALLOUT_MAP[typeKey] || CALLOUT_MAP.NOTE;
          const customTitle = calloutMatch[2].trim() || meta.label;
          const innerHtml = parseBlocks(quoteEntries.slice(1), ctx, toc);
          htmlParts.push(
            `<div class="md-callout ${meta.cls}" data-line="${startLine}">` +
              `<div class="callout-title"><span class="callout-icon">${meta.icon}</span>${escHtml(customTitle)}</div>` +
              `<div class="callout-body">${innerHtml}</div>` +
            `</div>`
          );
        } else {
          const innerHtml = parseBlocks(quoteEntries, ctx, toc);
          htmlParts.push(`<blockquote data-line="${startLine}">${innerHtml}</blockquote>`);
        }
        continue;
      }

      // 5. GFM 表格
      if (i + 1 < bodyLines.length && line.includes('|') && isTableSeparator(bodyLines[i + 1].text)) {
        const headers = splitTableRow(line);
        const aligns = parseTableAlignments(bodyLines[i + 1].text);
        const startLine = lineNum;
        i += 2;
        const rows = [];
        while (i < bodyLines.length && bodyLines[i].text.trim() !== '' && bodyLines[i].text.includes('|')) {
          rows.push(splitTableRow(bodyLines[i].text));
          i++;
        }
        const ths = headers.map((h, idx) =>
          `<th style="text-align:${aligns[idx] || 'left'}">${parseInline(h, ctx)}</th>`
        ).join('');
        const trs = rows.map(r => {
          const tds = headers.map((_, idx) =>
            `<td style="text-align:${aligns[idx] || 'left'}">${parseInline(r[idx] || '', ctx)}</td>`
          ).join('');
          return `<tr>${tds}</tr>`;
        }).join('');
        htmlParts.push(
          `<div class="md-table-wrap" data-line="${startLine}"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`
        );
        continue;
      }

      // 6. 无序 / 有序 / 任务列表（真实嵌套）
      const listMatch = line.match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/);
      if (listMatch) {
        const listItems = [];
        while (i < bodyLines.length) {
          const m = bodyLines[i].text.match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/);
          if (!m) break;
          listItems.push({
            indent: m[1].replace(/\t/g, '    ').length,
            ordered: Boolean(m[3]),
            orderNum: m[3] ? parseInt(m[3], 10) : 1,
            content: m[4],
            line: bodyLines[i].line
          });
          i++;
        }
        htmlParts.push(renderNestedList(listItems, ctx));
        continue;
      }

      // 7. 普通段落
      const paraLines = [];
      const startLine = lineNum;
      while (
        i < bodyLines.length &&
        !bodyLines[i].skip &&
        bodyLines[i].text.trim() !== '' &&
        !/^(?:#{1,6}\s|```|~~~|\s*\$\$|\s*>\s?|\s*[-*+]\s|\s*\d+\.\s|\s*(?:\[TOC\]|\[\[_TOC_\]\])\s*$|\s*(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$)/i.test(bodyLines[i].text)
      ) {
        if (i + 1 < bodyLines.length && bodyLines[i].text.includes('|') && isTableSeparator(bodyLines[i + 1].text)) {
          break;
        }
        paraLines.push(bodyLines[i].text);
        i++;
      }
      if (paraLines.length > 0) {
        const paraHtml = paraLines.map(l => parseInline(l, ctx)).join('<br>');
        htmlParts.push(`<p data-line="${startLine}">${paraHtml}</p>`);
      } else {
        i++;
      }
    }

    return htmlParts.join('\n');
  }

  function renderInlineTocHtml(toc) {
    if (!toc.length) return '<nav class="md-inline-toc"><div class="toc-title">目录</div><div class="toc-empty">暂无标题</div></nav>';
    const items = toc.map(h =>
      `<li class="toc-lv-${h.level}"><a href="#${escHtml(h.id)}">${escHtml(h.text)}</a></li>`
    ).join('');
    return `<nav class="md-inline-toc"><div class="toc-title">目录</div><ul>${items}</ul></nav>`;
  }

  function parseMarkdown(source, options) {
    const opts = options || {};
    const lines = String(source || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const toc = [];
    const usedSlugs = new Set();
    const footnotes = {};
    const footnoteOrder = [];
    const linksSet = new Set();
    const tagsSet = new Set();

    let startIdx = 0;
    let frontMatterHtml = '';
    const fm = parseFrontMatter(lines);
    if (fm) {
      frontMatterHtml = renderFrontMatterHtml(fm);
      fm.tags.forEach((t) => tagsSet.add(t));
      startIdx = fm.endIdx + 1;
    }

    // 预处理脚注定义 [^id]: content（跳过围栏代码块内部）
    const bodyLines = [];
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    for (let i = startIdx; i < lines.length; i++) {
      const curLine = lines[i];
      if (!inFence) {
        const fmStart = curLine.match(/^\s*(`{3,}|~{3,})\s*([^\s`]*).*$/);
        if (fmStart) {
          inFence = true;
          fenceChar = fmStart[1][0];
          fenceLen = fmStart[1].length;
          bodyLines.push({ text: curLine, line: i + 1, skip: false });
          continue;
        }
        const fnMatch = curLine.match(/^\[\^([^\]]+)\]:\s*(.*)$/);
        if (fnMatch) {
          const id = fnMatch[1];
          footnotes[id] = fnMatch[2];
          footnoteOrder.push(id);
          bodyLines.push({ text: '', line: i + 1, skip: true });
          continue;
        }
      } else {
        const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(curLine)) {
          inFence = false;
        }
      }
      bodyLines.push({ text: curLine, line: i + 1, skip: false });
    }

    const ctx = {
      baseDir: opts.baseDir || '',
      assetToken: opts.assetToken || '',
      lineNumbers: opts.codeLineNumbers !== false,
      interactiveTasks: opts.interactiveTasks !== false,
      enableMath: opts.enableMath !== false,
      enableDiagrams: opts.enableDiagrams !== false,
      enableWikiLinks: opts.enableWikiLinks !== false,
      isEmbedPass: Boolean(opts.isEmbedPass),
      knownNotes: opts.knownNotes || null,
      footnotes,
      usedSlugs,
      linksSet,
      tagsSet
    };

    const parts = [];
    if (frontMatterHtml) parts.push(frontMatterHtml);
    let bodyHtml = parseBlocks(bodyLines, ctx, toc);
    if (bodyHtml && bodyHtml.indexOf(TOC_PLACEHOLDER) >= 0) {
      bodyHtml = bodyHtml.split(TOC_PLACEHOLDER).join(renderInlineTocHtml(toc));
    }
    if (bodyHtml) parts.push(bodyHtml);

    if (footnoteOrder.length > 0) {
      const fnItems = footnoteOrder.map(id =>
        `<li id="fn-${escHtml(id)}">${parseInline(footnotes[id], ctx)} <a class="fn-back" href="#fnref-${escHtml(id)}">↩</a></li>`
      ).join('');
      parts.push(`<section class="md-footnotes"><hr><ol>${fnItems}</ol></section>`);
    }

    return {
      html: parts.join('\n'),
      toc,
      links: Array.from(linksSet),
      tags: Array.from(tagsSet)
    };
  }

  global.MarkdownYParser = {
    parse: parseMarkdown
  };
})(window);
