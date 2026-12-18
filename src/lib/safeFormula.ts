/**
 * 安全声明式数学表达式求值器（P1-5 · 零 eval / 零 Function）。
 *
 * 支持：
 * - 四则运算与幂运算：`+`, `-`, `*`, `/`, `^`，一元正负号，圆括号；
 * - 变量名：`[a-zA-Z_][a-zA-Z0-9_]*`；
 * - 安全内置函数：`min`, `max`, `round`, `floor`, `ceil`, `abs`, `sqrt`, `pow`, `log`, `clamp`。
 */

type Token =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '^' }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' };

const MAX_EXPR_LENGTH = 240;

function tokenize(expr: string): Token[] {
  if (expr.length > MAX_EXPR_LENGTH) {
    throw new Error('公式过长');
  }
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let end = i;
      while (end < expr.length && /[0-9.]/.test(expr[end])) end += 1;
      const num = Number(expr.slice(i, end));
      if (!Number.isFinite(num)) throw new Error(`无效数字: ${expr.slice(i, end)}`);
      tokens.push({ type: 'num', value: num });
      i = end;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let end = i;
      while (end < expr.length && /[a-zA-Z0-9_]/.test(expr[end])) end += 1;
      tokens.push({ type: 'ident', value: expr.slice(i, end) });
      i = end;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i += 1;
      continue;
    }
    throw new Error(`公式包含不支持的字符: ${ch}`);
  }
  return tokens;
}

function callSafeFn(name: string, args: number[]): number {
  switch (name.toLowerCase()) {
    case 'min':
      return args.length > 0 ? Math.min(...args) : 0;
    case 'max':
      return args.length > 0 ? Math.max(...args) : 0;
    case 'round':
      return Math.round(args[0] ?? 0);
    case 'floor':
      return Math.floor(args[0] ?? 0);
    case 'ceil':
      return Math.ceil(args[0] ?? 0);
    case 'abs':
      return Math.abs(args[0] ?? 0);
    case 'sqrt':
      return Math.sqrt(Math.max(0, args[0] ?? 0));
    case 'pow':
      return Math.pow(args[0] ?? 0, args[1] ?? 1);
    case 'log':
      return Math.log(Math.max(1e-9, args[0] ?? 1));
    case 'clamp': {
      const v = args[0] ?? 0;
      const a = args[1] ?? 0;
      const b = args[2] ?? 100;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      return Math.min(hi, Math.max(lo, v));
    }
    default:
      throw new Error(`未知公式函数: ${name}`);
  }
}

export function evaluateFormula(
  expression: string,
  variables: Record<string, number>,
): number {
  const tokens = tokenize(String(expression ?? '').trim());
  if (tokens.length === 0) return 0;
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseExpr = (): number => {
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek() as { value: string }).value.match(/^[+-]$/)) {
      const op = (consume() as { type: 'op'; value: '+' | '-' }).value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parsePower();
    while (peek()?.type === 'op' && (peek() as { value: string }).value.match(/^[*/]$/)) {
      const op = (consume() as { type: 'op'; value: '*' | '/' }).value;
      const right = parsePower();
      if (op === '/') {
        left = Math.abs(right) < 1e-12 ? 0 : left / right;
      } else {
        left *= right;
      }
    }
    return left;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    if (peek()?.type === 'op' && (peek() as { value: string }).value === '^') {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    const tok = peek();
    if (tok?.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      consume();
      const val = parseUnary();
      return tok.value === '-' ? -val : val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) throw new Error('公式不完整');
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    if (tok.type === 'ident') {
      consume();
      if (peek()?.type === 'lparen') {
        consume();
        const args: number[] = [];
        if (peek()?.type !== 'rparen') {
          args.push(parseExpr());
          while (peek()?.type === 'comma') {
            consume();
            args.push(parseExpr());
          }
        }
        if (peek()?.type !== 'rparen') throw new Error('函数缺少右括号');
        consume();
        return callSafeFn(tok.value, args);
      }
      const val =
        variables && Object.prototype.hasOwnProperty.call(variables, tok.value)
          ? variables[tok.value]
          : undefined;
      return typeof val === 'number' && Number.isFinite(val) ? val : 0;
    }
    if (tok.type === 'lparen') {
      consume();
      const val = parseExpr();
      if (peek()?.type !== 'rparen') throw new Error('括号未闭合');
      consume();
      return val;
    }
    throw new Error('公式语法错误');
  };

  const result = parseExpr();
  if (pos < tokens.length) throw new Error('公式包含多余标记');
  return Number.isFinite(result) ? result : 0;
}
