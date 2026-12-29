        /* ---------------- 外部库按需加载（PDF / Excel / Word / Pyodide） ---------------- */
        const _scriptCache = {};

        function loadScript(url) {
            if (!_scriptCache[url]) {
                _scriptCache[url] = new Promise((resolve, reject) => {
                    const s = document.createElement('script');
                    const timer = setTimeout(() => {
                        s.remove();
                        delete _scriptCache[url];
                        reject(new Error('Network script loading timed out: ' + url));
                    }, 20000);
                    s.src = url;
                    s.onload = () => { clearTimeout(timer); resolve(); };
                    s.onerror = () => {
                        clearTimeout(timer);
                        s.remove();
                        delete _scriptCache[url];   /* 允许下次重试，不缓存永久失败 */
                        reject(new Error('Network script loading failed: ' + url));
                    };
                    document.head.appendChild(s);
                });
            }
            return _scriptCache[url];
        }

        const SciCalc = (() => {
            const FUNCS = {
                sin: Math.sin, cos: Math.cos, tan: Math.tan,
                asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
                sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
                asinh: Math.asinh, acosh: Math.acosh, atanh: Math.atanh,
                ln: Math.log, log: Math.log10, log2: Math.log2, exp: Math.exp,
                sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, sign: Math.sign,
                floor: Math.floor, ceil: Math.ceil, round: Math.round, trunc: Math.trunc,
                min: Math.min, max: Math.max, pow: Math.pow, hypot: Math.hypot,
                deg: x => x * 180 / Math.PI,
                rad: x => x * Math.PI / 180,
                sind: x => Math.sin(x * Math.PI / 180),
                cosd: x => Math.cos(x * Math.PI / 180),
                tand: x => Math.tan(x * Math.PI / 180),
                ncr(n, r) { return fact(n) / (fact(r) * fact(n - r)); },
                npr(n, r) { return fact(n) / fact(n - r); }
            };
            const CONSTS = { pi: Math.PI, e: Math.E, tau: Math.PI * 2, phi: (1 + Math.sqrt(5)) / 2, inf: Infinity };

            function fact(n) {
                if (n < 0 || n > 170 || Math.round(n) !== n) throw new Error('Factorial supports integers from 0 to 170 only');
                let r = 1;
                for (let i = 2; i <= n; i++) r *= i;
                return r;
            }

            function tokenize(src) {
                const toks = [];
                let i = 0;
                while (i < src.length) {
                    const c = src[i];
                    if (/\s/.test(c)) { i++; continue; }
                    if (/[\d.]/.test(c)) {
                        let j = i,
                            dot = 0;
                        while (j < src.length && /[\d.]/.test(src[j])) { if (src[j] === '.') dot++; j++; }
                        if (dot > 1) throw new Error('Invalid number format: ' + src.slice(i, j));
                        let num = src.slice(i, j);
                        if (src[j] === 'e' || src[j] === 'E') {
                            let k = j + 1;
                            if (src[k] === '+' || src[k] === '-') k++;
                            if (/[\d]/.test(src[k] || '')) { while (k < src.length && /[\d]/.test(src[k])) k++; num += src.slice(j, k); j = k; }
                        }
                        toks.push({ t: 'num', v: parseFloat(num) });
                        i = j;
                        continue;
                    }
                    if (/[a-zA-Z_π]/.test(c)) {
                        let j = i;
                        while (j < src.length && /[\wπ]/.test(src[j])) j++;
                        toks.push({ t: 'id', v: src.slice(i, j).toLowerCase() });
                        i = j;
                        continue;
                    }
                    if ('+-*/%^(),!'.includes(c)) { toks.push({ t: 'op', v: c }); i++; continue; }
                    if (c === '×') { toks.push({ t: 'op', v: '*' }); i++; continue; }
                    if (c === '÷') { toks.push({ t: 'op', v: '/' }); i++; continue; }
                    throw new Error('Unrecognized character "' + c + '"');
                }
                return toks;
            }

            function evaluate(src) {
                const toks = tokenize(String(src));
                if (!toks.length) throw new Error('Empty expression');
                let p = 0;
                const peek = () => toks[p];
                const eat = v => { if (peek() && peek().v === v) { p++; return true; } return false; };

                function parseExpr() {
                    let left = parseTerm();
                    while (peek() && (peek().v === '+' || peek().v === '-')) {
                        const op = toks[p++].v;
                        const right = parseTerm();
                        left = op === '+' ? left + right : left - right;
                    }
                    return left;
                }

                function startsPrimary(tok) {
                    return tok && (tok.t === 'num' || tok.t === 'id' || tok.v === '(');
                }

                function parseTerm() {
                    let left = parseFactor();
                    while (peek()) {
                        const t = peek();
                        if (t.v === '*' || t.v === '/' || t.v === '%') {
                            p++;
                            const right = parseFactor();
                            if (t.v === '*') left *= right;
                            else if (t.v === '/') left /= right;
                            else left %= right;
                        } else if (startsPrimary(t)) {
                            left *= parseFactor();
                        } else break;
                    }
                    return left;
                }

                function parseFactor() { /* 幂运算：右结合 */
                    const base = parseUnary();
                    if (peek() && peek().v === '^') {
                        p++;
                        const ex = parseFactor();
                        return Math.pow(base, ex);
                    }
                    return base;
                }

                function parseUnary() {
                    if (eat('-')) return -parseUnary();
                    if (eat('+')) return parseUnary();
                    return parsePostfix();
                }

                function parsePostfix() {
                    let v = parsePrimary();
                    while (eat('!')) v = fact(v);
                    return v;
                }

                function parsePrimary() {
                    const tok = peek();
                    if (!tok) throw new Error('Incomplete expression');
                    if (tok.t === 'num') { p++; return tok.v; }
                    if (eat('(')) {
                        const v = parseExpr();
                        if (!eat(')')) throw new Error('Missing closing parenthesis');
                        return v;
                    }
                    if (tok.t === 'id') {
                        p++;
                        if (CONSTS[tok.v] !== undefined) return CONSTS[tok.v];
                        const fn = FUNCS[tok.v];
                        if (!fn) throw new Error('Unknown function or constant "' + tok.v + '"');
                        if (!eat('(')) throw new Error('Function "' + tok.v + '" must be followed by parentheses');
                        const args = [parseExpr()];
                        while (eat(',')) args.push(parseExpr());
                        if (!eat(')')) throw new Error('Function "' + tok.v + '" is missing a closing parenthesis');
                        return fn.apply(null, args);
                    }
                    throw new Error('Unexpected token "' + tok.v + '"');
                }

                const result = parseExpr();
                if (p < toks.length) throw new Error('Expression cannot be parsed near "' + toks[p].v + '"');
                return result;
            }

            function formatNum(v) {
                if (typeof v !== 'number') return String(v);
                if (Number.isNaN(v)) return 'NaN';
                if (!isFinite(v)) return String(v);
                if (Math.abs(v) < 1e-12) return '0';
                const a = Math.abs(v);
                if (a >= 1e15 || a < 1e-9) return v.toExponential(8).replace(/\.?0+e/, 'e');
                return String(parseFloat(v.toPrecision(12)));
            }

            return { evaluate, formatNum };
        })();
