// Ultra-fast, lightweight syntax highlighter mimicking VS Code Dark+ theme.
// Zero dependencies, runs in ~0.1ms per block.

export function highlightCode(code: string, lang = ""): string {
  const normalizedLang = (lang || "").toLowerCase().trim();

  // Escape HTML entities first to avoid XSS
  const safe = code
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  const isHtml = /^(html|xml|svg|vue|svelte|jsx|tsx)$/i.test(normalizedLang);
  const isPython = /^(py|python)$/i.test(normalizedLang);

  // Mask strings and comments first so keywords inside strings aren't highlighted
  const tokenList: { id: string; html: string }[] = [];
  let tokenCounter = 0;

  let processed = safe;

  // Mask Comments
  const commentRegex = (isPython || normalizedLang === "bash" || normalizedLang === "sh" || normalizedLang === "yaml")
    ? /(#.*$)/gm
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)/g;

  processed = processed.replace(commentRegex, (m) => {
    const id = `__TOK_${tokenCounter++}__`;
    tokenList.push({ id, html: `<span class="tok-comment">${m}</span>` });
    return id;
  });

  // Mask Strings
  const strRegex = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[\s\S]*?`)/g;
  processed = processed.replace(strRegex, (m) => {
    const id = `__TOK_${tokenCounter++}__`;
    tokenList.push({ id, html: `<span class="tok-str">${m}</span>` });
    return id;
  });

  // Highlight HTML tags if markup
  if (isHtml) {
    processed = processed.replace(/(&lt;\/?)([a-zA-Z0-9_-]+)/g, (_m, p1, p2) => {
      return `${p1}<span class="tok-tag">${p2}</span>`;
    });
    processed = processed.replace(/([a-zA-Z0-9_-]+)(?==&quot;|=&#39;|=")/g, (m) => {
      return `<span class="tok-attr">${m}</span>`;
    });
  }

  // Keywords
  processed = processed.replace(
    /\b(const|let|var|function|return|if|else|elif|for|while|do|switch|case|break|continue|import|export|from|as|default|class|extends|super|new|this|typeof|instanceof|try|catch|finally|throw|async|await|yield|def|pass|lambda|in|is|not|and|or|raise|fn|mut|pub|use|mod|struct|enum|impl|trait|match|loop|move|ref|self|Self|crate|where|type|interface|select|insert|update|delete|table)\b/g,
    '<span class="tok-kw">$1</span>',
  );

  // Booleans
  processed = processed.replace(
    /\b(true|false|null|undefined|None|True|False|nil|Some|Ok|Err)\b/g,
    '<span class="tok-bool">$1</span>',
  );

  // Types
  processed = processed.replace(
    /\b(string|number|boolean|any|void|unknown|never|int|float|str|bool|list|dict|tuple|i8|i16|i32|i64|u8|u16|u32|u64|f32|f64|usize|isize|Vec|Option|Result|String|Promise|Record|Array|Set|Map|Object)\b/g,
    '<span class="tok-type">$1</span>',
  );

  // Numbers
  processed = processed.replace(
    /\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?:u8|u16|u32|u64|i8|i16|i32|i64|f32|f64|usize)?)\b/g,
    '<span class="tok-num">$1</span>',
  );

  // Functions
  processed = processed.replace(
    /\b([a-zA-Z_$][a-zA-Z0-9_$]*)(?=\s*\()/g,
    '<span class="tok-fn">$1</span>',
  );

  // Restore comments and strings
  for (let k = tokenList.length - 1; k >= 0; k--) {
    const item = tokenList[k];
    processed = processed.replace(item.id, item.html);
  }

  return processed;
}
