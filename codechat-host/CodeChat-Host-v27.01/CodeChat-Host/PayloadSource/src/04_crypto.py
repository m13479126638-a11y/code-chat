# ---------------------------- Base36 编解码 (字符集: A~Z, 0~9) ----------------------------
BASE36_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"

def base36_encode(data: bytes) -> str:
    if not data:
        return "A"
    num = int.from_bytes(b'\x01' + data, 'big')
    chars = []
    while num > 0:
        num, rem = divmod(num, 36)
        chars.append(BASE36_ALPHABET[rem])
    return ''.join(reversed(chars))

def base36_decode(s: str) -> bytes:
    if not s:
        return b''
    num = 0
    for ch in s:
        num = num * 36 + BASE36_ALPHABET.index(ch)
    raw = num.to_bytes((num.bit_length() + 7) // 8, 'big')
    if raw and raw[0] == 1:
        return raw[1:]
    raise ValueError("Invalid Base36 data")

# ---------------------------- 核心加密参数 ----------------------------
SALT_SIZE = 16
NONCE_SIZE = 12
KEY_SIZE = 32
HMAC_SIZE = 32
PBKDF2_ITERATIONS = 200000

# ---------------------------- 密钥派生与流加密 ----------------------------
def derive_key(password: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac(
        'sha256',
        password.encode('utf-8'),
        salt,
        PBKDF2_ITERATIONS,
        dklen=KEY_SIZE
    )

def xor_stream(data: bytes, key: bytes, nonce: bytes) -> bytes:
    out = bytearray()
    counter = 0
    for i in range(0, len(data), 32):
        chunk = data[i:i+32]
        keystream = hashlib.sha256(key + nonce + counter.to_bytes(8, 'big')).digest()
        for j in range(len(chunk)):
            out.append(chunk[j] ^ keystream[j])
        counter += 1
    return bytes(out)

# ---------------------------- 指定顺序置换 ----------------------------
def _get_permutation_indices(length: int, key: bytes, nonce: bytes) -> list:
    if length == 0:
        return []
    rand_bytes = hashlib.shake_256(key + nonce).digest(length * 8)
    pairs = []
    for i in range(length):
        val = int.from_bytes(rand_bytes[i*8:(i+1)*8], 'big')
        pairs.append((val, i))
    pairs.sort(key=lambda x: x[0])
    return [idx for _, idx in pairs]

def shuffle_data(data: bytes, key: bytes, nonce: bytes) -> bytes:
    indices = _get_permutation_indices(len(data), key, nonce)
    return bytes(data[idx] for idx in indices)

def unshuffle_data(shuffled: bytes, key: bytes, nonce: bytes) -> bytes:
    length = len(shuffled)
    if length == 0:
        return b''
    indices = _get_permutation_indices(length, key, nonce)
    result = bytearray(length)
    for new_pos, old_pos in enumerate(indices):
        result[old_pos] = shuffled[new_pos]
    return bytes(result)

# ---------------------------- 加密 / 解密 ----------------------------
def encrypt(plaintext: str, password: str) -> str:
    plain_bytes = plaintext.encode('utf-8')
    salt = os.urandom(SALT_SIZE)
    nonce = os.urandom(NONCE_SIZE)
    key = derive_key(password, salt)
    cipher_bytes = xor_stream(plain_bytes, key, nonce)
    mac = hmac.new(key, cipher_bytes, hashlib.sha256).digest()
    data_to_shuffle = cipher_bytes + mac
    shuffled = shuffle_data(data_to_shuffle, key, nonce)
    payload = salt + nonce + shuffled
    return base36_encode(payload)

def decrypt(encoded: str, password: str) -> str:
    payload = base36_decode(encoded)
    if len(payload) < SALT_SIZE + NONCE_SIZE + HMAC_SIZE:
        raise ValueError("Ciphertext is damaged or the password is incorrect")
    salt = payload[:SALT_SIZE]
    nonce = payload[SALT_SIZE:SALT_SIZE + NONCE_SIZE]
    shuffled = payload[SALT_SIZE + NONCE_SIZE:]
    key = derive_key(password, salt)
    data = unshuffle_data(shuffled, key, nonce)
    if len(data) < HMAC_SIZE:
        raise ValueError("Ciphertext is damaged or the password is incorrect")
    cipher_bytes = data[:-HMAC_SIZE]
    provided_mac = data[-HMAC_SIZE:]
    expected_mac = hmac.new(key, cipher_bytes, hashlib.sha256).digest()
    if not hmac.compare_digest(provided_mac, expected_mac):
        raise ValueError("Authentication failed: incorrect password or tampered ciphertext")
    plain_bytes = xor_stream(cipher_bytes, key, nonce)
    return plain_bytes.decode('utf-8')

_SK_RE = re.compile(r'sk-[A-Za-z0-9_\-]{8,}')

# ---------------------------- C63 密码器（内部函数块） ----------------------------
import struct

_C63_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.'
_C63_BASE = len(_C63_ALPHABET)
_C63_IDX = {c: i for i, c in enumerate(_C63_ALPHABET)}
_C63_BYTES_PER_BLOCK = 8
_C63_CHARS_PER_BLOCK = 11
_C63_MAX_KEY_BYTES = 128 * 1024
_C63_SALT_LEN = 16
_C63_NONCE_LEN = 12
_C63_TAG_LEN = 32
_C63_HEADER_LEN = _C63_SALT_LEN + _C63_NONCE_LEN + 4
_C63_HEADER_CHARS = (_C63_HEADER_LEN + _C63_BYTES_PER_BLOCK - 1) // _C63_BYTES_PER_BLOCK * _C63_CHARS_PER_BLOCK
_C63_PAD_BLOCK = 256
_C63_DEFAULT_NOISE_RATIO = 3.0
_C63_MAX_NOISE_RATIO = 20.0
_C63_SCRYPT_N = 1 << 16
_C63_SCRYPT_R = 8
_C63_SCRYPT_P = 1
_C63_SCRYPT_MAXMEM = 256 * 1024 * 1024
_C63_PBKDF2_ROUNDS = 600000
def _c63_b63_encode(data: bytes) -> str:
    pad = -len(data) % _C63_BYTES_PER_BLOCK
    if pad:
        data = data + b'\x00' * pad
    out = []
    for i in range(0, len(data), _C63_BYTES_PER_BLOCK):
        v = int.from_bytes(data[i:i + _C63_BYTES_PER_BLOCK], 'big')
        chunk = [None] * _C63_CHARS_PER_BLOCK
        for j in range(_C63_CHARS_PER_BLOCK - 1, -1, -1):
            v, r = divmod(v, _C63_BASE)
            chunk[j] = _C63_ALPHABET[r]
        out.append(''.join(chunk))
    return ''.join(out)
def _c63_b63_decode(s: str) -> bytes:
    if len(s) % _C63_CHARS_PER_BLOCK:
        raise ValueError('base63 长度非法')
    out = bytearray()
    for i in range(0, len(s), _C63_CHARS_PER_BLOCK):
        v = 0
        for c in s[i:i + _C63_CHARS_PER_BLOCK]:
            d = _C63_IDX.get(c)
            if d is None:
                raise ValueError(f'非法 base63 字符: {c!r}')
            v = v * _C63_BASE + d
        if v >= 1 << _C63_BYTES_PER_BLOCK * 8:
            raise ValueError('base63 块溢出')
        out += v.to_bytes(_C63_BYTES_PER_BLOCK, 'big')
    return bytes(out)
class _C63_PRF:
    """HMAC-SHA256 计数器模式伪随机流，密码学安全。"""
    __slots__ = ('_key', '_ctr', '_buf', '_pos')

    def __init__(self, key: bytes):
        self._key = key
        self._ctr = 0
        self._buf = b''
        self._pos = 0

    def _refill(self):
        self._buf = hmac.new(self._key, struct.pack('>Q', self._ctr), hashlib.sha256).digest()
        self._ctr += 1
        self._pos = 0

    def u32(self) -> int:
        if self._pos + 4 > len(self._buf):
            self._refill()
        v = int.from_bytes(self._buf[self._pos:self._pos + 4], 'big')
        self._pos += 4
        return v

    def byte(self) -> int:
        if self._pos >= len(self._buf):
            self._refill()
        v = self._buf[self._pos]
        self._pos += 1
        return v

    def below(self, n: int) -> int:
        """无偏均匀随机 [0, n)。n<=1 时返回 0 且不消耗流。"""
        if n <= 1:
            return 0
        limit = (1 << 32) - (1 << 32) % n
        while True:
            v = self.u32()
            if v < limit:
                return v % n
def _c63_noise_mask(real_len: int, noise_len: int, prf: _C63_PRF) -> bytearray:
    """标记总长 real_len+noise_len 中哪些位置是噪声。加解密结果完全一致。"""
    total = real_len + noise_len
    mask = bytearray(total)
    rem_real, rem_noise = (real_len, noise_len)
    for i in range(total):
        if rem_real == 0:
            mask[i] = 1
            rem_noise -= 1
        elif rem_noise == 0:
            rem_real -= 1
        elif prf.below(rem_real + rem_noise) < rem_real:
            rem_real -= 1
        else:
            mask[i] = 1
            rem_noise -= 1
    return mask
def _c63_obfuscate(body: str, noise_key: bytes, noise_len: int) -> str:
    L = len(body)
    if noise_len <= 0:
        return body
    pos_prf = _C63_PRF(noise_key + b'|pos')
    chr_prf = _C63_PRF(noise_key + b'|chr')
    mask = _c63_noise_mask(L, noise_len, pos_prf)
    out = []
    ri = 0
    for i in range(L + noise_len):
        if mask[i]:
            out.append(_C63_ALPHABET[chr_prf.byte() % _C63_BASE])
        else:
            out.append(body[ri])
            ri += 1
    return ''.join(out)
def _c63_deobfuscate(obf: str, noise_key: bytes, noise_len: int) -> str:
    T = len(obf)
    L = T - noise_len
    if L < 0:
        raise ValueError('噪声长度越界')
    if noise_len == 0:
        return obf
    pos_prf = _C63_PRF(noise_key + b'|pos')
    mask = _c63_noise_mask(L, noise_len, pos_prf)
    out = []
    for i, c in enumerate(obf):
        if not mask[i]:
            out.append(c)
    return ''.join(out)
def _c63_derive_keys(key_bytes: bytes, salt: bytes):
    """返回 (enc_key, mac_key)，各 32 字节。"""
    dk = hashlib.sha512(key_bytes).digest()
    try:
        master = hashlib.scrypt(dk, salt=salt, n=_C63_SCRYPT_N, r=_C63_SCRYPT_R, p=_C63_SCRYPT_P, dklen=64, maxmem=_C63_SCRYPT_MAXMEM)
    except (AttributeError, ValueError):
        master = hashlib.pbkdf2_hmac('sha256', dk, salt, _C63_PBKDF2_ROUNDS, dklen=64)
    return (master[:32], master[32:])
def _c63_derive_noise_key(mac_key: bytes) -> bytes:
    return hmac.new(mac_key, b'c63|noise-key|v1', hashlib.sha256).digest()
def _c63_encrypt(plaintext: bytes, key_bytes: bytes, noise_ratio: float=_C63_DEFAULT_NOISE_RATIO) -> str:
    if not 0.0 <= noise_ratio <= _C63_MAX_NOISE_RATIO:
        raise ValueError(f'noise_ratio 需在 0~{_C63_MAX_NOISE_RATIO}')
    salt = os.urandom(_C63_SALT_LEN)
    nonce = os.urandom(_C63_NONCE_LEN)
    enc_key, mac_key = _c63_derive_keys(key_bytes, salt)
    body = struct.pack('>I', len(plaintext)) + plaintext
    pad = -len(body) % _C63_PAD_BLOCK
    if pad:
        body = body + bytes([pad]) * pad
    ks = hashlib.shake_256(enc_key + nonce).digest(len(body))
    ct = bytes((a ^ b for a, b in zip(body, ks)))
    tag = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()
    payload = ct + tag
    b64 = _c63_b63_encode(payload)
    noise_key = _c63_derive_noise_key(mac_key)
    noise_len = int(len(b64) * noise_ratio)
    if noise_len > 4294967295:
        raise ValueError('数据过大，噪声长度溢出')
    obf = _c63_obfuscate(b64, noise_key, noise_len)
    header = salt + nonce + struct.pack('>I', noise_len)
    return _c63_b63_encode(header) + obf
def _c63_decrypt(cipher_text: str, key_bytes: bytes) -> bytes:
    text = cipher_text.rstrip('\r\n ')
    if len(text) < _C63_HEADER_CHARS:
        raise ValueError('密文过短')
    for c in text:
        if c not in _C63_IDX:
            raise ValueError(f'密文包含非法字符: {c!r}')
    header = _c63_b63_decode(text[:_C63_HEADER_CHARS])[:_C63_HEADER_LEN]
    salt = header[:_C63_SALT_LEN]
    nonce = header[_C63_SALT_LEN:_C63_SALT_LEN + _C63_NONCE_LEN]
    noise_len = struct.unpack('>I', header[_C63_SALT_LEN + _C63_NONCE_LEN:])[0]
    enc_key, mac_key = _c63_derive_keys(key_bytes, salt)
    noise_key = _c63_derive_noise_key(mac_key)
    b64 = _c63_deobfuscate(text[_C63_HEADER_CHARS:], noise_key, noise_len)
    payload = _c63_b63_decode(b64)
    if len(payload) < _C63_TAG_LEN:
        raise ValueError('载荷过短')
    ct, tag = (payload[:-_C63_TAG_LEN], payload[-_C63_TAG_LEN:])
    expect = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expect):
        raise ValueError('认证失败：密钥错误或数据被篡改')
    ks = hashlib.shake_256(enc_key + nonce).digest(len(ct))
    body = bytes((a ^ b for a, b in zip(ct, ks)))
    if len(body) < 4:
        raise ValueError('明文长度字段缺失')
    plen = struct.unpack('>I', body[:4])[0]
    if plen > len(body) - 4:
        raise ValueError('明文长度非法')
    return body[4:4 + plen]

# ============================================================
# C63 密码器：仅 API Key 内部流水线使用。绝不注册进 TOOLS、ToolImpl、
# 工具目录或任何 HTTP 工具路由。C63 密钥由内嵌 .t 原始字节 SHA-256 派生。
# ============================================================
_C63_KEY_BYTES = hashlib.sha256(TOOL_MANUAL_BYTES).digest()

# ============================================================
# API 凭据：C63 加密后存回 core_config.json；内存缓存只保留在进程内。
# ============================================================
_API_STORE_LOCK = threading.RLock()
_API_STORE_CACHE = None


def _api_store_ensure_shape():
    cfg = CONFIG.get('api_credentials')
    if not isinstance(cfg, dict) or cfg.get('version') != 2 or not isinstance(cfg.get('items'), dict):
        cfg = {'version': 2, 'cipher': 'C63', 'lastProvider': 'bailian', 'items': {}}
        CONFIG['api_credentials'] = cfg
    return cfg


def _api_store_read_all():
    global _API_STORE_CACHE
    with _API_STORE_LOCK:
        if _API_STORE_CACHE is not None:
            return json.loads(json.dumps(_API_STORE_CACHE, ensure_ascii=False))
        cfg = _api_store_ensure_shape()
        items = {}
        invalid = []
        for prov, saved in list(cfg['items'].items()):
            if not isinstance(saved, dict) or not saved.get('key_c63'):
                invalid.append(prov)
                continue
            try:
                key = _c63_decrypt(str(saved['key_c63']), _C63_KEY_BYTES).decode('utf-8')
            except Exception:
                # 内嵌 .t 变化或密文损坏都会走到这里；只清理失败项，不影响其他服务商。
                invalid.append(prov)
                continue
            items[str(prov)] = {
                'provider': str(prov),
                'key': key,
                'base': str(saved.get('base') or ''),
                'model': str(saved.get('model') or ''),
            }
        for prov in invalid:
            cfg['items'].pop(prov, None)
        if invalid:
            log('WARN', 'C63 API credential entries removed because they cannot be authenticated (re-entry required): %s' %
                ', '.join(sorted(invalid)))
            save_config(CONFIG)
        data = {'version': 2, 'lastProvider': cfg.get('lastProvider') or 'bailian', 'items': items}
        _API_STORE_CACHE = data
        return json.loads(json.dumps(data, ensure_ascii=False))


def _api_store_upsert(llm):
    global _API_STORE_CACHE
    prov = str(llm.get('provider') or 'bailian').strip()
    key = str(llm.get('key') or '').strip()
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', prov):
        raise ValueError('invalid provider name')
    if not key or len(key.encode('utf-8')) > 8192:
        raise ValueError('API key is empty or too long')
    # 只有 key 字段经过 C63；base/model 属于非敏感设置。
    encrypted_key = _c63_encrypt(key.encode('utf-8'), _C63_KEY_BYTES)
    with _API_STORE_LOCK:
        cfg = _api_store_ensure_shape()
        cfg['items'][prov] = {
            'key_c63': encrypted_key,
            'base': str(llm.get('base') or '').strip()[:1024],
            'model': str(llm.get('model') or '').strip()[:128],
        }
        cfg['lastProvider'] = prov
        save_config(CONFIG)
        _API_STORE_CACHE = None
        return _api_store_read_all()


def _api_store_public_summary(data):
    items = data['items']
    provider = data.get('lastProvider') if data.get('lastProvider') in items else (next(iter(items), 'bailian'))
    item = items.get(provider) or {}
    return {
        'provider': item.get('provider') or provider,
        'base': item.get('base') or '',
        'model': item.get('model') or '',
        'key_set': bool(item.get('key')),
    }


def _api_store_migrate_plaintext_config():
    """把历史明文转入 C63；清除 b9 已废弃的独立 .t / 主密钥文件。"""
    global _API_STORE_CACHE
    for obsolete in (os.path.join(AGENT_DATA_DIR, 'api_credentials.t'),
                     os.path.join(AGENT_DATA_DIR, 'host', 'api-store.key')):
        try:
            if os.path.isfile(obsolete):
                os.remove(obsolete)
        except OSError as e:
            log('WARN', 'Could not remove obsolete credential storage file: %s' % e)
    legacy = CONFIG.pop('llm', None)
    try:
        if isinstance(legacy, dict) and str(legacy.get('key') or '').strip():
            _api_store_upsert(legacy)
            log('OK', 'Legacy plaintext API key migrated into C63 core_config storage')
        save_config(CONFIG)
    except Exception:
        save_config(CONFIG)
        raise
    _API_STORE_CACHE = None


_api_store_migrate_plaintext_config()


# ============================================================
# uploads 独立存储：实际目录由 05_storage.py 按 UID＋用户名档案计算。
# 每个会话的 _manifest.json 记录文件清单，原始内容按需读取，不预载。
# ============================================================
UPLOAD_MAX_BYTES = 20 * 1024 * 1024

