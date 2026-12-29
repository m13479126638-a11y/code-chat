/* ===== KaTeX 由 CodeChat /static/ 提供；
           核心未启动时静默降级为 LaTeX 原文，零报错 ===== */
        window.__loadCoreMath = function (base) {
            if (window.renderMathInElement || window.__mathLoading) return;
            window.__mathLoading = true;
            base = String(base || '').replace(/\/+$/, '');
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = base + '/static/katex.min.css';
            document.head.appendChild(link);
            const load = src => new Promise(res => {
                const s = document.createElement('script');
                s.src = src;
                s.onload = res;
                s.onerror = res;
                document.head.appendChild(s);
            });
            load(base + '/static/katex.min.js').then(() =>
                load(base + '/static/auto-render.min.js')
            ).then(() => {
                window.__mathLoading = false;
                try { if (window.renderMathInElement && typeof renderAll === 'function') renderAll(); } catch (e) { }
            });
        };
