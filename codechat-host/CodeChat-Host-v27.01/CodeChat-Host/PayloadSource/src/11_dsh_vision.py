# ============================================================
DSH_PLUGIN_DIR = os.path.join(AGENT_ROOT, 'data', 'dsh_plugin')
DSH_ADAPTER_DIR = os.path.join(AGENT_ROOT, 'data', 'dsh_runtime')
DSH_WORKSPACE_ROOT = os.path.join(DEFAULT_WORKSPACE, 'dsh_plugins')
_DSH_ENTRY_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')
_DSH_EXTENSIONS = ('.js', '.mjs', '.cjs', '.ts', '.mts')
_DSH_LOCK = threading.RLock()
_DSH_CACHE = {'scannedAt': 0, 'items': []}
_DSH_STATE = {'signature': None, 'tools': [], 'reports': [], 'error': ''}

_DSH_LOADER_SOURCE = r'''import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

/* Code Chat 的兼容入口只接管官方 dsh-tools 包。其余依赖仍由插件自己的
   node_modules / Node 解析器处理，不自动下载或执行 npm 包。 */
export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@deepseek-ai/dsh-tools') {
    return { url: 'codechat:dsh-tools', shortCircuit: true }
  }
  return nextResolve(specifier, context)
}

export async function load(url, context, nextLoad) {
  if (url === 'codechat:dsh-tools') {
    return {
      format: 'module', shortCircuit: true,
      source: 'export const defineTool = (...args) => globalThis.__codechatDshDefineTool(...args)',
    }
  }
  if (/\.(?:ts|mts)$/i.test(new URL(url).pathname)) {
    const filename = fileURLToPath(url)
    const source = await readFile(filename, 'utf8')
    let transpiler
    try {
      const requireFromPlugin = createRequire(context.parentURL || pathToFileURL(filename))
      const resolved = requireFromPlugin.resolve('typescript')
      transpiler = (await import(pathToFileURL(resolved).href)).default
    } catch (error) {
      throw new Error('TypeScript entries require an explicitly installed typescript package beside the plugin (or in its parent node_modules); Code Chat never auto-installs npm dependencies. JavaScript .js/.mjs/.cjs entries need no transpiler. ' + error.message)
    }
    const result = transpiler.transpileModule(source, {
      fileName: filename,
      compilerOptions: {
        target: transpiler.ScriptTarget.ES2022,
        module: transpiler.ModuleKind.ESNext,
        moduleResolution: transpiler.ModuleResolutionKind.Bundler,
        esModuleInterop: true,
        experimentalDecorators: true,
        sourceMap: false,
      },
      reportDiagnostics: false,
    })
    return { format: 'module', source: result.outputText, shortCircuit: true }
  }
  return nextLoad(url, context)
}
'''
_DSH_RUNTIME_SOURCE = r'''import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

const stdout = process.stdout.write.bind(process.stdout)
const stderr = process.stderr.write.bind(process.stderr)
const PREFIX = 'CCDS1 '
const MAX_CONTENT = 60000
const loaded = []
const tools = new Map()
let activePlugin = null

/* 插件日志不能污染 stdio RPC。 */
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  console[level] = (...args) => stderr('[dsh-plugin ' + level + '] ' + args.map(String).join(' ') + '\n')
}

function emit(id, payload) {
  let line
  try { line = JSON.stringify({ id, ...payload }) } catch (error) {
    line = JSON.stringify({ id, ok: false, error: 'response serialization failed: ' + error.message })
  }
  stdout(PREFIX + line + '\n')
}

function cleanName(value, fallback = '') {
  const text = String(value || fallback).trim()
  return text.replace(/[^A-Za-z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 48)
}

function compileValue(spec, path = 'schema') {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new TypeError(path + ' must be a schema object')
  if (Array.isArray(spec.oneOf)) {
    if (spec.oneOf.length < 2) throw new TypeError(path + '.oneOf needs at least two branches')
    return { oneOf: spec.oneOf.map((x, i) => compileValue(x, path + '.oneOf[' + i + ']')) }
  }
  const type = spec.type || 'json'
  if (type === 'json') return {}
  if (!['string', 'number', 'integer', 'boolean', 'null', 'array', 'object'].includes(type)) {
    throw new TypeError(path + ' has unsupported type ' + type)
  }
  const out = { type }
  for (const key of ['description', 'title', 'default', 'examples', 'enum', 'const']) {
    if (spec[key] !== undefined) out[key] = spec[key]
  }
  if (type === 'array' && spec.items) out.items = compileValue(spec.items, path + '.items')
  if (type === 'object') {
    if (typeof spec.additionalProperties !== 'boolean') throw new TypeError(path + '.additionalProperties must be explicit')
    const properties = compileProperties(spec.properties || {}, path + '.properties')
    out.properties = properties.properties
    if (properties.required.length) out.required = properties.required
    out.additionalProperties = spec.additionalProperties
  }
  return out
}

function compileProperties(spec, path = 'parameters') {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new TypeError(path + ' must be an object')
  const properties = {}
  const required = []
  for (const [key, raw] of Object.entries(spec)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError(path + '.' + key + ' must be an object')
    const copy = { ...raw }
    delete copy.required
    properties[key] = compileValue(copy, path + '.' + key)
    if (raw.required === true) required.push(key)
  }
  return { properties, required }
}

function parametersToJsonSchema(spec) {
  const compiled = compileProperties(spec || {})
  return {
    type: 'object', properties: compiled.properties,
    ...(compiled.required.length ? { required: compiled.required } : {}),
  }
}

function validate(schema, value, path = '$') {
  const errors = []
  if (!schema || typeof schema !== 'object') return errors
  if (schema.const !== undefined && JSON.stringify(value) !== JSON.stringify(schema.const)) errors.push(path + ' must equal const')
  if (schema.enum && !schema.enum.some(x => JSON.stringify(x) === JSON.stringify(value))) errors.push(path + ' is not in enum')
  if (schema.oneOf) {
    const matches = schema.oneOf.filter(branch => validate(branch, value, path).length === 0).length
    if (matches !== 1) errors.push(path + ' must match exactly one oneOf branch')
    return errors
  }
  const type = schema.type
  if (!type) return errors
  const validType = type === 'array' ? Array.isArray(value) :
    type === 'object' ? !!value && typeof value === 'object' && !Array.isArray(value) :
    type === 'integer' ? typeof value === 'number' && Number.isInteger(value) :
    type === 'number' ? typeof value === 'number' && Number.isFinite(value) :
    type === 'null' ? value === null : typeof value === type
  if (!validType) return [path + ' must be ' + type]
  if (type === 'object') {
    const props = schema.properties || {}
    for (const key of schema.required || []) if (!(key in value)) errors.push(path + '.' + key + ' is required')
    for (const [key, child] of Object.entries(value)) {
      if (props[key]) errors.push(...validate(props[key], child, path + '.' + key))
      else if (schema.additionalProperties === false) errors.push(path + '.' + key + ' is not allowed')
    }
  }
  if (type === 'array' && schema.items) value.forEach((x, i) => errors.push(...validate(schema.items, x, path + '[' + i + ']')))
  return errors
}

function defineTool(options) {
  if (!options || typeof options !== 'object') throw new TypeError('defineTool options must be an object')
  const parameters = parametersToJsonSchema(options.parameters || {})
  const output = options.output || {}
  const outputSchema = output.schema ? compileValue(output.schema, 'output.schema') : {}
  if (typeof options.execute !== 'function') throw new TypeError('defineTool execute must be a function')
  return {
    ...options, parameters,
    output: { ...output, schema: outputSchema },
    __codechatDefineTool: true,
  }
}
globalThis.__codechatDshDefineTool = defineTool

function contentText(blocks) {
  if (typeof blocks === 'string') return blocks
  if (!Array.isArray(blocks)) return JSON.stringify(blocks ?? null)
  return blocks.map(block => {
    if (typeof block === 'string') return block
    if (block && block.type === 'text') return String(block.text || '')
    return JSON.stringify(block)
  }).join('\n')
}

function clipped(text) {
  const value = String(text ?? '')
  return value.length > MAX_CONTENT ? value.slice(0, MAX_CONTENT) + '\n[content truncated by Code Chat]' : value
}

function normalizeModule(mod) {
  let candidate = mod
  if (mod && mod.default !== undefined) {
    if (typeof mod.default === 'function' || (mod.default && typeof mod.default === 'object')) {
      candidate = { ...mod.default, ...(mod.name ? { name: mod.name } : {}), ...(mod.inject ? { inject: mod.inject } : {}) }
      if (typeof mod.default === 'function') candidate.apply = mod.default
    } else if (typeof mod.apply !== 'function') candidate = mod.default
  }
  if (typeof candidate === 'function') return { apply: candidate }
  return candidate
}

async function unloadAll() {
  for (const record of loaded.splice(0).reverse()) {
    for (const cleanup of record.cleanups.splice(0).reverse()) {
      try { await cleanup() } catch (error) { console.warn('cleanup failed:', error.message) }
    }
  }
  tools.clear()
}

function makeContext(record, config) {
  return {
    tools: {
      register(definition) {
        if (!definition || typeof definition.execute !== 'function') throw new TypeError('ctx.tools.register requires a ToolDefinition with execute')
        const originalName = String(definition.name || '').trim()
        if (!originalName) throw new TypeError('tool name is required')
        const cleanToolName = cleanName(originalName)
        if (!cleanToolName) throw new TypeError('tool name must contain letters, digits, underscores or hyphens')
        const publicName = ('dsh__' + cleanName(record.id).slice(0, 20) + '__' + cleanToolName.slice(0, 36)).slice(0, 64)
        if (tools.has(publicName)) throw new Error('duplicate public tool name: ' + publicName)
        const parameters = definition.parameters && definition.parameters.type === 'object' ?
          definition.parameters : parametersToJsonSchema(definition.parameters || {})
        const entry = {
          publicName, originalName, pluginId: record.id, definition,
          schema: {
            type: 'function',
            function: {
              name: publicName,
              description: String(definition.description || '').slice(0, 4000),
              parameters,
            },
          },
        }
        tools.set(publicName, entry)
        record.tools.push(publicName)
        return () => { tools.delete(publicName) }
      },
      get(name) {
        return Array.from(tools.values()).find(x => x.pluginId === record.id && x.originalName === name)?.definition
      },
      getAll() {
        return Array.from(tools.values()).filter(x => x.pluginId === record.id).map(x => x.definition)
      },
    },
    effect(callback) {
      if (typeof callback !== 'function') throw new TypeError('ctx.effect requires a callback')
      const cleanup = callback()
      if (typeof cleanup === 'function') record.cleanups.push(cleanup)
      else if (cleanup && typeof cleanup.then === 'function') {
        cleanup.then(fn => { if (typeof fn === 'function') record.cleanups.push(fn) })
      }
      return cleanup
    },
    config,
    pluginId: record.id,
    workspace: record.workspace,
  }
}

async function loadPlugins(list) {
  await unloadAll()
  const reports = []
  for (const item of list) {
    const record = { id: item.id, workspace: item.workspace, cleanups: [], tools: [] }
    try {
      const digest = createHash('sha256').update(item.entry + ':' + Date.now() + ':' + Math.random()).digest('hex').slice(0, 12)
      const mod = await import(pathToFileURL(item.entry).href + '?codechat=' + digest)
      const plugin = normalizeModule(mod)
      if (!plugin || typeof plugin.apply !== 'function') throw new TypeError('plugin must export apply(ctx) as a named export, default object, function, or CommonJS equivalent')
      const inject = plugin.inject || []
      if (!Array.isArray(inject)) throw new TypeError('inject must be an array')
      const unsupported = inject.filter(x => x !== 'tools')
      if (unsupported.length) throw new Error('unsupported Cordis service inject: ' + unsupported.join(', ') + '; this adapter supports tool plugins with inject=[tools] only')
      activePlugin = record
      const context = makeContext(record, item.config || {})
      await plugin.apply(context, item.config || {})
      loaded.push(record)
      reports.push({ id: record.id, loaded: true, tools: record.tools.slice(), error: '' })
    } catch (error) {
      for (const cleanup of record.cleanups.splice(0).reverse()) {
        try { await cleanup() } catch (_) {}
      }
      for (const name of record.tools) tools.delete(name)
      reports.push({ id: item.id, loaded: false, tools: [], error: String(error && error.message || error).slice(0, 1200) })
    } finally { activePlugin = null }
  }
  return { plugins: reports, tools: Array.from(tools.values()).map(x => ({ ...x.schema, pluginId: x.pluginId, originalName: x.originalName })) }
}

async function executeTool(request) {
  const entry = tools.get(request.name)
  if (!entry) throw new Error('tool is not loaded: ' + request.name)
  const args = request.arguments === undefined ? {} : request.arguments
  const violations = validate(entry.schema.function.parameters, args)
  if (violations.length) throw new Error('INVALID_ARGS: ' + violations.join('; '))
  const controller = new AbortController()
  let timer
  const definition = entry.definition
  const timeout = Math.max(1, Math.min(Number(request.timeout || definition.timeoutMs || 60000), 300000))
  const exec = {
    signal: controller.signal,
    callId: String(request.callId || ''),
    rootCallId: String(request.callId || ''),
    name: entry.originalName,
    arguments: args,
    pluginId: entry.pluginId,
    workspace: request.workspace || '',
  }
  try {
    const work = Promise.resolve().then(() => definition.execute(args, exec))
    const expiry = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(new Error('tool execution timed out')); reject(new Error('tool execution timed out after ' + timeout + 'ms')) }, timeout)
    })
    const value = await Promise.race([work, expiry])
    const outputSchema = definition.output && definition.output.schema
    if (outputSchema) {
      const outputErrors = validate(outputSchema, value, '$.output')
      if (outputErrors.length) throw new Error('INVALID_OUTPUT: ' + outputErrors.join('; '))
    }
    let content
    if (definition.output && typeof definition.output.render === 'function') content = definition.output.render(args, value)
    else content = [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
    let serialValue = value
    try { if (JSON.stringify(value).length > 100000) serialValue = null } catch (_) { serialValue = null }
    return { content: clipped(contentText(content)), value: serialValue }
  } finally { clearTimeout(timer) }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async line => {
  if (!line.trim()) return
  let request
  try { request = JSON.parse(line) } catch (error) { emit('', { ok: false, error: 'invalid RPC JSON: ' + error.message }); return }
  try {
    let result
    if (request.method === 'ping') result = { protocol: 'codechat-dsh-tool-adapter/1', node: process.version }
    else if (request.method === 'load') result = await loadPlugins(Array.isArray(request.plugins) ? request.plugins : [])
    else if (request.method === 'catalog') result = { tools: Array.from(tools.values()).map(x => ({ ...x.schema, pluginId: x.pluginId, originalName: x.originalName })) }
    else if (request.method === 'execute') result = await executeTool(request)
    else if (request.method === 'unload') { await unloadAll(); result = {} }
    else if (request.method === 'shutdown') { await unloadAll(); emit(request.id, { ok: true, result: {} }); process.exit(0); return }
    else throw new Error('unknown method: ' + request.method)
    emit(request.id, { ok: true, result })
  } catch (error) {
    emit(request.id, { ok: false, error: String(error && error.message || error).slice(0, 2000) })
  }
})
rl.on('close', () => { process.exit(0) })
'''
_DSH_CJS_SHIM_SOURCE = 'module.exports.defineTool = (...args) => globalThis.__codechatDshDefineTool(...args)\n'

for _dsh_dir in (DSH_PLUGIN_DIR, DSH_ADAPTER_DIR, DSH_WORKSPACE_ROOT):
    try: os.makedirs(_dsh_dir, exist_ok=True)
    except OSError: pass


def _dsh_enabled_ids():
    return list(dict.fromkeys(str(x) for x in (CONFIG.get('dsh_plugins_enabled') or []) if isinstance(x, str)))


def _dsh_public(item):
    return {k: v for k, v in item.items() if not k.startswith('_')}


def _dsh_item(pid):
    for item in _DSH_CACHE['items']:
        if item['id'] == pid: return item
    return None


def _dsh_read_manifest(base):
    manifest_path = os.path.join(base, 'dsh-plugin.json')
    if not os.path.isfile(manifest_path): manifest_path = os.path.join(base, 'package.json')
    if not os.path.isfile(manifest_path): return {}, 'dsh-plugin.json'
    if os.path.getsize(manifest_path) > 1024 * 1024: raise ValueError('plugin manifest exceeds 1MB')
    with open(manifest_path, 'r', encoding='utf-8-sig') as f: manifest = json.load(f)
    if not isinstance(manifest, dict): raise ValueError('plugin manifest must be a JSON object')
    return manifest, os.path.basename(manifest_path)


def _dsh_scan_item(path, reserved):
    base = os.path.basename(path)
    is_dir = os.path.isdir(path)
    item = {'id': os.path.splitext(base)[0], 'name': base, 'version': '0.0.0', 'description': '',
            'file': base, 'valid': False, 'enabled': False, 'error': '', 'protocol': 'dsh-tools'}
    try:
        if os.path.islink(path): raise ValueError('symbolic-link plugin roots are not accepted')
        if is_dir:
            manifest, manifest_name = _dsh_read_manifest(path)
            raw_id = str(manifest.get('id') or manifest.get('name') or base).strip()
            if raw_id.startswith('@') and '/' in raw_id: raw_id = raw_id.split('/', 1)[1]
            pid = re.sub(r'[^A-Za-z0-9_-]', '_', raw_id)[:64]
            entry = str(manifest.get('entry') or manifest.get('main') or '').strip()
            if not entry and isinstance(manifest.get('exports'), str): entry = manifest['exports']
            if not entry:
                for candidate in ('index.mjs', 'index.js', 'index.cjs', 'index.ts', 'index.mts'):
                    if os.path.isfile(os.path.join(path, candidate)): entry = candidate; break
            config = manifest.get('config') if isinstance(manifest.get('config'), dict) else {}
            item.update({'name': str(manifest.get('name') or pid)[:100], 'version': str(manifest.get('version') or '0.0.0')[:32],
                         'description': str(manifest.get('description') or '')[:500], '_config': config,
                         'manifest': manifest_name})
        else:
            pid, entry, manifest = os.path.splitext(base)[0], '', {}
            item['manifest'] = 'module file'
        if not _DSH_ENTRY_RE.match(pid or ''): raise ValueError('plugin id must be 1-64 letters, digits, underscores or hyphens')
        if pid in reserved: raise ValueError('duplicate plugin id: ' + pid)
        entry_path = os.path.realpath(os.path.join(path, entry)) if is_dir else os.path.realpath(path)
        root = os.path.realpath(path if is_dir else DSH_PLUGIN_DIR)
        if os.path.commonpath([root, entry_path]) != root or os.path.islink(entry_path) or not os.path.isfile(entry_path):
            raise ValueError('entry must be a real file inside the plugin')
        if not entry_path.lower().endswith(_DSH_EXTENSIONS): raise ValueError('entry must be .js/.mjs/.cjs/.ts/.mts')
        if os.path.getsize(entry_path) <= 0 or os.path.getsize(entry_path) > 4 * 1024 * 1024:
            raise ValueError('entry size must be 1 byte to 4MB')
        item.update({'id': pid, '_entry': entry_path, 'valid': True, 'enabled': pid in _dsh_enabled_ids()})
        item.setdefault('name', pid)
    except Exception as e:
        item['id'] = str(item.get('id') or base)[:64]
        item['error'] = str(e)[:500]
    return item


def dsh_scan(force=False):
    """仅读取目录与 JSON 清单，不导入模块，也不启动 Node。"""
    global _DSH_CACHE
    with _DSH_LOCK:
        if not force and _DSH_CACHE['scannedAt']: return dict(directory=DSH_PLUGIN_DIR, plugins=[_dsh_public(x) for x in _DSH_CACHE['items']], scannedAt=_DSH_CACHE['scannedAt'])
        items, reserved = [], set()
        try:
            paths = sorted(os.path.join(DSH_PLUGIN_DIR, x) for x in os.listdir(DSH_PLUGIN_DIR))
        except OSError:
            paths = []
        for path in paths:
            if not (os.path.isdir(path) or (os.path.isfile(path) and path.lower().endswith(_DSH_EXTENSIONS))): continue
            item = _dsh_scan_item(path, reserved)
            items.append(item)
            if item['valid']: reserved.add(item['id'])
        _DSH_CACHE = {'scannedAt': time.time(), 'items': items}
        return dict(directory=DSH_PLUGIN_DIR, plugins=[_dsh_public(x) for x in items], scannedAt=_DSH_CACHE['scannedAt'])


class _DshNodeRuntime:
    def __init__(self):
        self.lock = threading.RLock()
        self.cond = threading.Condition()
        self.proc = None
        self.responses = {}
        self.seq = 0
        self.stderr_file = None

    def _write_runtime(self):
        os.makedirs(DSH_ADAPTER_DIR, exist_ok=True)
        _atomic_write(os.path.join(DSH_ADAPTER_DIR, 'dsh_loader.mjs'), _DSH_LOADER_SOURCE)
        _atomic_write(os.path.join(DSH_ADAPTER_DIR, 'dsh_runtime.mjs'), _DSH_RUNTIME_SOURCE)
        shim_dir = os.path.join(DSH_ADAPTER_DIR, 'node_modules', '@deepseek-ai', 'dsh-tools')
        os.makedirs(shim_dir, exist_ok=True)
        _atomic_write(os.path.join(shim_dir, 'index.cjs'), _DSH_CJS_SHIM_SOURCE)
        _atomic_write(os.path.join(shim_dir, 'package.json'), '{"name":"@deepseek-ai/dsh-tools","version":"0.0.0-codechat-adapter","main":"index.cjs"}')

    def _start_locked(self):
        if self.proc and self.proc.poll() is None: return
        node = shutil.which('node')
        if not node: raise RuntimeError('Node.js was not found on PATH; install Node.js 20+ to load DeepSeek Harness tool plugins')
        self._write_runtime()
        env = {'PATH': os.environ.get('PATH') or '', 'NODE_NO_WARNINGS': '1',
               'NODE_PATH': os.path.join(DSH_ADAPTER_DIR, 'node_modules'),
               'HOME': DSH_WORKSPACE_ROOT, 'TMPDIR': os.path.join(DSH_WORKSPACE_ROOT, 'tmp'),
               'TMP': os.path.join(DSH_WORKSPACE_ROOT, 'tmp'), 'TEMP': os.path.join(DSH_WORKSPACE_ROOT, 'tmp')}
        os.makedirs(env['TMPDIR'], exist_ok=True)
        if os.name == 'nt':
            for key in ('SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT'):
                if os.environ.get(key): env[key] = os.environ[key]
        self.stderr_file = tempfile.TemporaryFile()
        kwargs = dict(cwd=DSH_WORKSPACE_ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                      stderr=self.stderr_file, text=True, encoding='utf-8', errors='replace', bufsize=1)
        if os.name == 'nt': kwargs['creationflags'] = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
        self.proc = subprocess.Popen([node, '--no-warnings', '--experimental-loader',
                                      os.path.join(DSH_ADAPTER_DIR, 'dsh_loader.mjs'),
                                      os.path.join(DSH_ADAPTER_DIR, 'dsh_runtime.mjs')], **kwargs)
        threading.Thread(target=self._reader, args=(self.proc,), daemon=True).start()

    def _reader(self, proc):
        try:
            for line in proc.stdout:
                if not line.startswith('CCDS1 '): continue
                try: payload = json.loads(line[6:])
                except Exception: continue
                with self.cond:
                    self.responses[str(payload.get('id') or '')] = payload
                    self.cond.notify_all()
        finally:
            with self.cond: self.cond.notify_all()

    def request(self, method, payload=None, timeout=30, task_id=''):
        with self.lock:
            self._start_locked()
            proc = self.proc
            if task_id: _task_bind_proc(task_id, proc)
            self.seq += 1
            rid = str(self.seq)
            request = dict(payload or {}, method=method, id=rid)
            try:
                proc.stdin.write(json.dumps(request, ensure_ascii=False) + '\n')
                proc.stdin.flush()
            except Exception as e:
                self._stop_locked()
                raise RuntimeError('DeepSeek plugin runtime is unavailable: %s' % e)
            deadline = time.time() + timeout
            with self.cond:
                while rid not in self.responses:
                    left = deadline - time.time()
                    if left <= 0 or proc.poll() is not None:
                        break
                    self.cond.wait(min(left, 0.5))
                response = self.responses.pop(rid, None)
            if response is None:
                self._stop_locked()
                raise RuntimeError('DeepSeek plugin runtime timed out or exited; the Node process was terminated')
            if not response.get('ok'): raise RuntimeError(str(response.get('error') or 'DeepSeek plugin runtime error'))
            return response.get('result') or {}

    def _stop_locked(self):
        proc = self.proc
        self.proc = None
        if proc and proc.poll() is None:
            try: proc.terminate(); proc.wait(timeout=3)
            except Exception:
                try: proc.kill()
                except Exception: pass
        for stream in (getattr(proc, 'stdin', None), getattr(proc, 'stdout', None)):
            try: stream.close()
            except Exception: pass
        if self.stderr_file:
            try: self.stderr_file.close()
            except Exception: pass
            self.stderr_file = None

    def stop(self):
        with self.lock: self._stop_locked()


_DSH_NODE = _DshNodeRuntime()


def _dsh_signature(items):
    enabled = []
    for item in items:
        if item.get('valid') and item.get('enabled'):
            try: mtime = os.path.getmtime(item['_entry'])
            except OSError: mtime = 0
            enabled.append((item['id'], item['_entry'], mtime, json.dumps(item.get('_config') or {}, sort_keys=True)))
    return enabled


def dsh_load_catalog(force=False):
    """只加载已启用插件；勾选启用/刷新会执行 apply，普通静态扫描不会。"""
    global _DSH_STATE
    with _DSH_LOCK:
        data = dsh_scan(force)
        items = _DSH_CACHE['items']
        signature = _dsh_signature(items)
        if not force and signature == _DSH_STATE['signature'] and _DSH_NODE.proc and _DSH_NODE.proc.poll() is None:
            return dict(directory=DSH_PLUGIN_DIR, plugins=data['plugins'], scannedAt=data['scannedAt'],
                        tools=_DSH_STATE['tools'], runtime=_DSH_STATE['reports'], error=_DSH_STATE['error'])
        if not signature:
            if _DSH_NODE.proc: _DSH_NODE.request('unload')
            _DSH_STATE = {'signature': [], 'tools': [], 'reports': [], 'error': ''}
            return dict(directory=DSH_PLUGIN_DIR, plugins=data['plugins'], scannedAt=data['scannedAt'], tools=[], runtime=[], error='')
        payload = []
        for pid, entry, _mtime, _config in signature:
            item = _dsh_item(pid)
            workspace = os.path.join(DSH_WORKSPACE_ROOT, pid)
            os.makedirs(workspace, exist_ok=True)
            payload.append({'id': pid, 'entry': entry, 'workspace': workspace, 'config': item.get('_config') or {}})
        error = ''
        try:
            result = _DSH_NODE.request('load', {'plugins': payload}, timeout=45)
            _DSH_STATE = {'signature': signature, 'tools': result.get('tools') or [],
                          'reports': result.get('plugins') or [], 'error': ''}
        except Exception as e:
            error = str(e)[:1000]
            _DSH_STATE = {'signature': None, 'tools': [], 'reports': [], 'error': error}
        return dict(directory=DSH_PLUGIN_DIR, plugins=data['plugins'], scannedAt=data['scannedAt'],
                    tools=_DSH_STATE['tools'], runtime=_DSH_STATE['reports'], error=error)


def dsh_set_enabled(pid, enabled):
    with _DSH_LOCK:
        dsh_scan(False)
        item = _dsh_item(pid)
        if not item or not item.get('valid'): return 'plugin missing or validation failed; refresh the plugin directory', None
        ids = _dsh_enabled_ids()
        if enabled and pid not in ids: ids.append(pid)
        if not enabled: ids = [x for x in ids if x != pid]
        CONFIG['dsh_plugins_enabled'] = ids
        save_config(CONFIG)
        dsh_scan(True)
        return None, dsh_load_catalog(True)


def dsh_run(params):
    if not CONFIG.get('terminal_enabled', True): return None, 'DeepSeek plugin execution is disabled along with the terminal master switch'
    pid, name = str(params.get('id') or ''), str(params.get('name') or '')
    args = params.get('arguments')
    if not isinstance(args, dict): return None, 'arguments must be an object'
    if len(json.dumps(args, ensure_ascii=False).encode('utf-8')) > 256 * 1024: return None, 'arguments exceed 256KB'
    catalog = dsh_load_catalog(False)
    tool = next((x for x in catalog['tools'] if x.get('pluginId') == pid and (x.get('function') or {}).get('name') == name), None)
    item = _dsh_item(pid)
    if not item or not item.get('enabled'): return None, 'plugin not enabled'
    if not tool: return None, 'tool is not loaded; check the plugin runtime error and refresh'
    timeout = max(1, min(int(params.get('timeout') or 60), 300))
    task_id = str(params.get('_task_id') or '').strip()
    if task_id and len(task_id) <= 64 and re.fullmatch(r'[\w-]+', task_id): _task_register(task_id)
    else: task_id = ''
    started = time.time()
    try:
        result = _DSH_NODE.request('execute', {'name': name, 'arguments': args, 'timeout': timeout * 1000,
                                               'callId': str(params.get('call_id') or ''),
                                               'workspace': os.path.join(DSH_WORKSPACE_ROOT, pid)}, timeout=timeout + 5, task_id=task_id)
        cancelled = _task_take_cancelled(task_id) if task_id else False
        if cancelled: return None, 'DeepSeek plugin manually stopped by user; Node runtime terminated'
        return {'id': pid, 'name': name, 'content': result.get('content') or '', 'value': result.get('value'),
                'duration_ms': round((time.time() - started) * 1000), 'success': True}, None
    except Exception as e:
        if task_id: _task_take_cancelled(task_id)
        return None, str(e)[:1200]


def unified_plugin_catalog():
    tools = []
    enabled = [x for x in plugin_scan(False)['plugins'] if x.get('valid') and x.get('enabled') and not x.get('hidden')]
    if enabled:
        tools.append({'type': 'function', 'source': 'epip', 'function': {
            'name': 'epip_run', 'description': 'Run an enabled EPIP v1 plugin. Choose the plugin id and pass its documented input object as params.',
            'parameters': {'type': 'object', 'properties': {
                'id': {'type': 'string', 'enum': [x['id'] for x in enabled], 'description': 'Enabled EPIP plugin id'},
                'params': {'type': 'object', 'additionalProperties': True, 'description': 'Plugin-specific input object'}},
                'required': ['id'], 'additionalProperties': False}}})
    dsh = dsh_load_catalog(False)
    for tool in dsh['tools']:
        item = dict(tool)
        item['source'] = 'dsh'
        tools.append(item)
    return {'tools': tools, 'dsh_error': dsh.get('error') or '', 'dsh_runtime': dsh.get('runtime') or []}


# ---------- 原生图像识别（Code Chat 内置，与 EPIP 插件无关） ----------
VISION_MAX_IMAGES = 24
VISION_MAX_IMAGE_BYTES = 20 * 1024 * 1024
VISION_DEFAULT_PROMPT = "Identify image content"
VISION_FIXED_MAX_TOKENS = 32768

_VISION_MIME = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
                '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp'}


def _vision_load_image(path):
    """图片统一转 data URL：本地路径 / http(s) / data URL 三形态。返回 (data_url, bytes)。"""
    path = str(path or '').strip()
    if not path:
        raise ValueError('empty image path')
    if path.startswith('data:'):
        if ';base64,' not in path:
            raise ValueError('data URL must contain ;base64,')
        return path, 0
    if path.startswith('http://') or path.startswith('https://'):
        req = urllib.request.Request(path, headers={'User-Agent': 'codechat-vision/1.0'})
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read(VISION_MAX_IMAGE_BYTES + 1)
            mime = (resp.headers.get('Content-Type') or '').split(';')[0].strip()
        if len(raw) > VISION_MAX_IMAGE_BYTES:
            raise ValueError('remote image over 20MB')
        import base64 as _b64
        return 'data:%s;base64,%s' % (mime or 'image/png', _b64.b64encode(raw).decode('ascii')), len(raw)
    p = os.path.abspath(os.path.expanduser(path))
    if not os.path.isfile(p):
        raise ValueError('image not found: %s' % p)
    size = os.path.getsize(p)
    if size <= 0 or size > VISION_MAX_IMAGE_BYTES:
        raise ValueError('image empty or over 20MB: %s' % p)
    import base64 as _b64
    ext = os.path.splitext(p.lower())[1]
    with open(p, 'rb') as f:
        raw = f.read()
    return 'data:%s;base64,%s' % (_VISION_MIME.get(ext, 'image/png'), _b64.b64encode(raw).decode('ascii')), size


def _vision_expand_paths(images):
    r"""路径展开（& 快速选择）：首项全路径，& 后的项只写文件名时拼到首项目录。
    例: F:\Photo.png&2.png&3.jpg → [F:\Photo.png, F:\Photo.png, F:\Photo.jpg]"""
    out = []
    for raw in images:
        parts = re.split(r'[&＆]', str(raw))
        base_dir = ''
        for k, part in enumerate(parts):
            part = part.strip()
            if not part:
                continue
            if k == 0:
                base_dir = os.path.dirname(part)
                out.append(part)
            else:
                out.append(part if os.path.isabs(part) or os.path.dirname(part) else os.path.join(base_dir, part))
    return out


def tool_vision(params):
    r"""原生图像识别。调度、端口选择、鉴权与释放在CodeChat闭环，
    避免前端忽略 ensure 失败后仍向错误端口/模型发请求。"""
    params = params or {}
    images = params.get('images')
    if not isinstance(images, list) or not images:
        return {'ok': False, 'error': 'images must be a non-empty list (max %d)' % VISION_MAX_IMAGES}
    paths = _vision_expand_paths([x for x in images if str(x).strip()])
    if not paths:
        return {'ok': False, 'error': 'images must contain at least one non-empty path'}
    if len(paths) > VISION_MAX_IMAGES:
        return {'ok': False, 'error': 'too many images (max %d)' % VISION_MAX_IMAGES}
    prompt = str(params.get('prompt') or '').strip() or VISION_DEFAULT_PROMPT
    sched = llama_ensure('vision')
    if not sched.get('ok'):
        return {'ok': False, 'error': sched.get('error') or 'llama.cpp vision scheduling failed',
                'scheduling': sched}
    lease = sched.get('lease') or ''
    port = int(sched.get('port') or 8080)
    server = 'http://127.0.0.1:%d' % port
    info = llama_sched_parse(llama_cmd_path('vision')) or {}
    api_key = info.get('api_key') or ''
    tmp_dir = os.path.join(AGENT_ROOT, 'agent', 'temp')
    staged = []
    try:
        os.makedirs(tmp_dir, exist_ok=True)
        errors = []
        for path in paths:
            try:
                p = os.path.abspath(os.path.expanduser(path))
                if not os.path.isfile(p):
                    raise ValueError('not found')
                if os.path.getsize(p) <= 0 or os.path.getsize(p) > VISION_MAX_IMAGE_BYTES:
                    raise ValueError('empty or over 20MB')
                # 同名不同目录、并发识别均不互相覆盖。
                dst = os.path.join(tmp_dir, secrets.token_hex(6) + '_' + os.path.basename(p))
                shutil.copyfile(p, dst)
                staged.append((os.path.basename(p), dst))
            except Exception as e:
                errors.append('%s: %s' % (path, e))
        if not staged:
            return {'ok': False, 'error': 'no image staged', 'detail': errors[:5]}
        results = []
        for idx, (name, dst) in enumerate(staged, 1):
            try:
                data_url, _sz = _vision_load_image(dst)
                payload = {'messages': [{'role': 'user', 'content': [
                    {'type': 'text', 'text': prompt},
                    {'type': 'image_url', 'image_url': {'url': data_url}}]}],
                    'temperature': 0.2, 'max_tokens': VISION_FIXED_MAX_TOKENS, 'stream': False}
                headers = {'Content-Type': 'application/json'}
                if api_key:
                    headers['Authorization'] = 'Bearer ' + api_key
                req = urllib.request.Request(server + '/v1/chat/completions',
                                             data=json.dumps(payload).encode('utf-8'), method='POST',
                                             headers=headers)
                with urllib.request.urlopen(req, timeout=280) as resp:
                    data = json.loads(resp.read().decode('utf-8'))
                choice = data['choices'][0]
                answer = str(choice['message']['content'] or '')
                tag = '[%d/%d] %s' % (idx, len(staged), name)
                if str(choice.get('finish_reason') or '') == 'length':
                    answer += '\n(truncated: output hit the %d-token limit)' % VISION_FIXED_MAX_TOKENS
                results.append(tag + '\n' + answer)
            except Exception as e:
                results.append('[%d/%d] %s\n<error: %s>' % (idx, len(staged), name, e))
        out = {'ok': True, 'answer': '\n\n'.join(results), 'images': len(staged),
               'prompt': prompt, 'server': server, 'tmp_dir': tmp_dir,
               'scheduling_mode': sched.get('mode')}
        if errors:
            out['skipped'] = errors
        return out
    finally:
        for _name, dst in staged:
            try:
                os.remove(dst)
            except OSError:
                pass
        if lease:
            llama_release('vision', lease)


# AI 面统一: 这些工具保留 API 兼容(旧对话/前端直接调用/控制台仍可调用)，但不再出现在握手工具列表中。
# AI 的文件读写/目录操作统一经 terminal(python/cmd) 完成；加解密(encry/decry)不纳入 AI 工具范畴。
_TOOLS_PUBLIC_HIDDEN = {'cmd', 'read_file', 'write_file', 'list_dir', 'encry', 'decry'}


def tools_public_list():
    return [{'id': k, 'name': v['name'], 'desc': v['desc']}
            for k, v in TOOLS.items() if k not in _TOOLS_PUBLIC_HIDDEN]


