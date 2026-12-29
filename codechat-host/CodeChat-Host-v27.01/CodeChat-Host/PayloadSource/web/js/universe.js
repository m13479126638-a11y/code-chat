/* 宇宙欢迎页：上传的宇宙沙盒动画，封装为可按欢迎页生命周期启停的画布控制器。 */
function createCodeChatUniverse(canvas) {
  if (!canvas) throw new Error('缺少宇宙画布');
  return (function () {
  'use strict';

  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, DPR = 1;

  /* ================= 环绕工具 ================= */
  function wrapDx(dx) {
    if (dx > W / 2) dx -= W;
    if (dx < -W / 2) dx += W;
    return dx;
  }
  function wrapDy(dy) {
    if (dy > H / 2) dy -= H;
    if (dy < -H / 2) dy += H;
    return dy;
  }

  function drawWrappedLine(x1, y1, x2, y2) {
    const dx = wrapDx(x2 - x1);
    const dy = wrapDy(y2 - y1);
    const ex = x1 + dx;
    const ey = y1 + dy;

    ctx.moveTo(x1, y1);
    ctx.lineTo(ex, ey);

    let shiftX = 0, shiftY = 0, needH = false, needV = false;

    if (ex < 0)      { shiftX = W;  needH = true; }
    else if (ex > W) { shiftX = -W; needH = true; }

    if (ey < 0)      { shiftY = H;  needV = true; }
    else if (ey > H) { shiftY = -H; needV = true; }

    if (needH) {
      ctx.moveTo(x1 + shiftX, y1);
      ctx.lineTo(ex + shiftX, ey);
    }
    if (needV) {
      ctx.moveTo(x1, y1 + shiftY);
      ctx.lineTo(ex, ey + shiftY);
    }
    if (needH && needV) {
      ctx.moveTo(x1 + shiftX, y1 + shiftY);
      ctx.lineTo(ex + shiftX, ey + shiftY);
    }
  }

  /* ================= 常量 ================= */
  const DT = 1 / 60;
  const MAX_ENTITIES = 520;
  const MAX_BLACKHOLES = 18;      // 空格手动添加黑洞上限（支持多黑洞）
  const MIN_ACTIVE_BH  = 5;       // 活性黑洞目标下限：提高以增大黑洞对相遇频率（配合 95% 公转触发概率）

  const SIZE_MASS   = { small: 1, medium: 2, large: 4 };
  const SIZE_RADIUS = { small: 1, medium: 1.5, large: 2.6 }; /* B小直径2pix，B中=B小+1pix，C小=B中+2pix(直径5) */

  const COLLAPSE_THRESHOLD = 18;
  const EXPLODE_THRESHOLD  = 70;
  const EXPLODE_DIVISOR    = 2;
  const EVAP_DURATION       = 10;   // 秒：黑洞达到阈值后的蒸发衰亡时长（期间持续吐出物质、缩小直至消失）

  /* 黑洞爆炸释放粒子的速度上限：0.9c */
  const BH_EXPLODE_SPEED_RATIO = 0.9;

  /* 高速反应概率与冷却：防止无限裂变 */
  const SPEED_EXPLODE_CHANCE       = 0.22;
  const HIGH_SPEED_REACTION_CHANCE = 0.32;
  const REACTION_COOLDOWN          = 0.14;

  const C = 340; /* 固定 c = 340 pix/s */

  const G       = 1600;
  const BH_G    = 48000;
  const BOUND_G = 14000;

  const MAX_CONN_DIST  = 170;
  const MAX_CONN_DIST2 = MAX_CONN_DIST * MAX_CONN_DIST;
  const CONN_PER       = 2;

  const BOUND_ATTRACT_R  = 150;
  const BOUND_ATTRACT_R2 = BOUND_ATTRACT_R * BOUND_ATTRACT_R;
  const BOUND_ABSORB_R   = 14;
  const BOUND_ABSORB_R2  = BOUND_ABSORB_R * BOUND_ABSORB_R;
  const COLLISION_MARGIN = 6;
  const MERGE_BASE       = 8;

  const DAMP_PARTICLE = 0.9990;
  const DAMP_BH       = 0.999; /* 黑洞速度损失为百分比形式：每次乘以 99.9% */

  const MOUSE_ATTRACT = 20000;

  /* 吸积盘参数 */
  const ORBIT_K            = 850;   // 开普勒角速度系数：ω = K*√M / r^1.5
  const CAPTURE_SPEED_RATIO = 0.99; // 相对速度大于 0.99c 无法被黑洞捕获（<0.99c 可捕获）
  const BH_ACCRETE_EFF     = 0.40;  // 吞噬质量并入黑洞的比例，其余进入喷流池（拉长寿命避免秒蒸发）
  const TIDAL_TO_C_CHANCE  = 0.0012; // 黑洞附近绕飞 B 被引力压缩结晶为束缚 C 的概率/帧
  const NATURAL_BH_SOFTCAP = 4;     // 自然坍缩黑洞的软上限（手动空格仍可加到 MAX_BLACKHOLES）

  /* 喷流事件与吹拂参数 */
  const JET_TRIGGER_POOL = 3.0;    // jetPool 积攒到该值且冷却结束时才触发喷流（不直接常驻）
  const MAX_ACTIVE_JETS  = 3;      // 同时处于伸出/持续阶段的喷流组上限（正在淡出的不占位）
  const JET_GROW_DUR     = 1.3;    // 秒：两端同时伸出耗时
  const JET_HOLD_DUR     = 4.2;    // 秒：满长持续时长
  const JET_FADE_DUR     = 3.8;    // 秒：逐渐消失时长
  const JET_BLOW_RATIO   = 0.65;   // 吹拂目标速度上限相对 c 的比例（近大远小）
  const JET_BLOW_P       = 0.36;   // 吹飞事件触发概率：喷流覆盖范围内每 100 个物质 36 个被吹飞

  /* 双黑洞旋进合并与引力波参数 */
  const BINARY_CAPTURE_D = 380;    // 进入相互绕行的俘获距离上限（大幅放宽，提高双黑洞公转出现率）
  const BINARY_MIN_D     = 80;    // 小于该距离的近邻黑洞直接普通合并，不绕行（略降，更多近邻进入旋进）
  const BINARY_ORBIT_KEEP_P = 0.8; // 双星成员触发"定住"判定时：80% 裁决为正常公转予以保留，20% 踢出解散
  const BINARY_FORM_P = 0.95;      // 双黑洞进入公转（旋进）的触发概率：满足候选条件即 95% 建立相互公转
  const BH_OVERLAP_MERGE_T = 0.08; // 小黑洞处于大黑洞图像半径内的持续时长：超过即立刻并合（解决卡死）
  const BH_HITBOX_PAD = 6;         // 碰撞箱外扩像素：以黑洞视觉半径为半边的轴对齐方箱，两箱相碰即默认合并
  const MAX_TOTAL_BH     = 9;     // 总黑洞软上限（含蒸发衰亡中的黑洞，多黑洞场景）
  const MAX_DYING_BH     = 5;      // 同时处于蒸发衰亡阶段的黑洞并发上限
  const PETERS_K         = 60;     // Peters 引力辐射系数（大幅降低：公转持续数分钟，旋进成为主体，chirp 只在最末段）
  const KEPLER_GM        = 200000; // 开普勒等效引力常数 GM：ω = √(GM/r^3)，距减半角速度约 ×2.83
  const KEPLER_VMAX_R    = 0.7;    // 相对论旋进线速度上限（相对 c 的比例）
  const GW_RING_SPEED    = 270;    // 引力波环扩散速度 px/s

  /* 喷流最低质量门槛：低于该质量不再有任何喷流动作 */
  const MIN_JET_MASS     = 15;

  /* 连续霍金式蒸发：质量越大蒸发越快，小黑洞蒸发慢、寿命更长 */
  /* 恒星体系：不同光谱与三个临界阈值 */
  const STAR_MIN_MASS      = 9.5;   // 恒星阈值：低于它就炸成碎片
  const DEGEN_THRESHOLD    = 15;   // 简并阈值：达到它（未达黑洞临界）变成全新粒子 B 并抛弃部分物质
  const BH_CRITICAL_MASS   = 28;   // 黑洞临界值：达到就变成黑洞，不释放冲击波
  const STAR_FEED_EFF      = 0.11;
  const STAR_ATTRACT_R     = 115;
  const SUPERNOVA_PROB     = 0.22;
  const MERGE_LOSS_MIN     = 0.30;
  const MERGE_LOSS_SPAN    = 0.24;
  const BH_MIN_DRIFT       = 6;

  const EVAP_EXP         = 2;       // 蒸发幂指数（二次：大质量黑洞流失显著加快）
  const RADIATE_THRESHOLD = 55;   // 质量超过该阈值才开启吐出物质（低于则不吐，快速积累生长）
  const RADIATE_POWER     = 2.2;  // 恒定吐出功率：每秒固定吐出 2.2 个质量单位，与质量无关且温和不大
  const MIN_BH_MASS            = 8;   // 最小质量下限：黑洞不再蒸发死成"死黑洞"，小黑洞持续存在参与合并

  /* 宇宙纪元循环：chaos 多黑洞创生 -> merge 合并收敛 -> final 唯一大黑洞冲刺 -> 终极爆发重启 */
  const CHAOS_TARGET_BH    = 8;     // 创生期目标活性黑洞数（多黑洞）
  const CHAOS_MIN_TIME     = 6;     // 秒：创生期最短持续时间
  const CHAOS_MAX_TIME     = 18;    // 秒：创生窗口上限，到点即使未凑满目标数也进入收敛期
  const FINAL_BURST_MASS   = 85;    // 唯一最大黑洞的默认爆发参考质量
  const FINAL_MIN_TIME     = 4;     // 秒：进入终极冲刺后最短吸积蓄势时间
  const FINAL_MAX_TIME     = 40;    // 秒：终极冲刺超时兜底
  const MERGE_PULL_ACCEL   = 7;    // merge 期黑洞间远程聚合加速度，促使其相互靠拢合并

  /* 漏勺式合并：死亡黑洞参与合并时，保留的质量比例（其余变成粒子漏出） */

  /* 反停滞 / 生态保底参数 */
  const MIN_B_PARTICLES = 85;      // 提高背景粒子保底密度，防止久跑后粒子稀薄画面空荡
  const MIN_C_PARTICLES = 4;
  const NO_BH_GRACE     = 0.35;      // 秒：创生期活性黑洞补充间隔

  /* 环绕参数 */
  const BH_ORBIT_RANGE   = 420;
  const MAX_TANGENT_ANGLE = Math.PI * 0.44;

  /* 速度爆炸 */
  const SPEED_EXPLODE_RATIO = 0.999;
  const SPEED_EXPLODE_BURST = 12;

  /* ================= 新增体系：寿命 / 虚粒子 D / 区域坍缩 / 终局事件 ================= */
  const D_LIFETIME = 2;               // 虚粒子 D 寿命 2s
  const D_RADIUS = 1;                 // 半径 1px → 像素大小 2pix
  const D_MAX = 260;                  // 虚粒子上限
  const D_PAIR_CHECK_INTERVAL = 0.1;  // 成对检测 10Hz
  const D_PAIR_ANNIHILATE_P = 0.03;   // 虚粒子相撞直接湮灭概率
  const D_PAIR_SYNTH_P = 0.0015;      // 相撞合成 B 小概率（极低，目标 600s 内 40~100 个）

  const BH_LIFESPAN = 600;            // 黑洞寿命 600s（终局黑洞除外）
  const BH_D_EMIT_INTERVAL = 1.4;     // 虚粒子喷射基准间隔（质量越大越频繁）
  const BH_D_MASS_LOSS = 0.0002;      // 每释放一个虚粒子 D 损失 0.02% 质量

  const STAR_D_EMIT_MIN = 0.7;        // 恒星发出 D 的间隔范围（秒）
  const STAR_D_EMIT_MAX = 2.2;

  const CELL_SIZE = 110;              // 单位区域边长 px
  const CELL_CHECK_INTERVAL = 0.5;    // 区域检测 2Hz
  const CELL_B_FRACTION = 0.6;        // B 粒子质量分数阈值
  const CELL_BH_MASS = 26;            // 区域 B 质量 ≥ 该值 → 坍缩为黑洞
  const CELL_STAR_MASS = 9.5;         // 区域 B 质量 ≥ 该值 → 坍缩为恒星

  const FINAL_APPROACH_SPEED = C * 0.99; // 终局：所有物质以 0.99c 接近
  const FINAL_COLLAPSE_DUR = 1.6;     // 坍缩白色圆环：屏幕外 → 中心 1pix（0-1600ms）
  const FINAL_STAR_DUR = 0.8;         // 四棱星特效（1600-2400ms）
  const FINAL_STARSHRINK_DUR = 0.2;   // 四棱星缩小特效（2400-2600ms）
  const FINAL_EXPAND_DUR = 0.4;       // 膨胀蓝色圆环（2600-3000ms）：坍缩动画的反向播放
  const INIT_PARTICLES = 160;         // 初始页面加载时的固定粒子数（均匀分布）
  const SOLO_BH_TRIGGER_TIME = 60;    // 唯一黑洞伴物质持续该时长后触发坍缩
  /* 终局坍缩完成后调用 init() 全量初始化重启宇宙（替代原有的定点爆发），清除长期运行的渲染残留 */

  /* ================= 稳定轨道 ================= */
  const STAB_ORBIT_K = 900;         // 开普勒角速度系数（圆轨道 ω = K√M / r^1.5）
  const STAB_BH_CIRC_P = 0.25;      // 黑洞宿主俘获圆轨道的概率（其余为椭圆轨道）
  const STAB_B_STAR_P = 0.25;       // B 被恒星捕获进稳定轨道的概率（黑洞永不给 B 稳定轨道）
  const STAB_MAX_PER_HOST = 12;     // 每个宿主的稳定轨道上限
  const STAB_STAR_CAPR = 95;        // 恒星相关俘获判定距离
  const STAB_LOSE_P = 0.9;          // 公转中发生碰撞时失去稳定轨道的概率
  const STAB_BH_VCAP = 0.9;         // 黑洞稳定轨道线速度顶值：圆轨道速度顶到 0.9c

  /* 恒星光谱调色板 */
  const SPECTRAL_RGB = [
    [236, 92, 84], [242, 148, 72], [242, 212, 98], [246, 238, 206],
    [202, 226, 255], [126, 176, 255], [162, 132, 255]
  ];
  const SPECTRAL_CORE = SPECTRAL_RGB.map(function (c) { return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')'; });
  const SPECTRAL_GLOW = SPECTRAL_RGB.map(function (c) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',0.18)'; });
  const SPECTRAL_RING = SPECTRAL_RGB.map(function (c) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',0.55)'; });

  /* ================= 内存优化：预生成调色板与连接缓冲（消除每帧字符串/对象分配） ================= */
  function makePalette(n, fn) {
    const arr = new Array(n);
    for (let i = 0; i < n; i++) arr[i] = fn(i / (n - 1));
    return arr;
  }
  const PAL_B_CORE = [
    makePalette(11, function (t) { return 'rgba(18,165,148,' + (0.88 + t * 0.12).toFixed(3) + ')'; }),
    makePalette(11, function (t) { return 'rgba(46,134,216,' + (0.88 + t * 0.12).toFixed(3) + ')'; }),
    makePalette(11, function (t) { return 'rgba(76,70,200,' + (0.88 + t * 0.12).toFixed(3) + ')'; })
  ];
  const PAL_B_GLOW = [
    makePalette(11, function (t) { return 'rgba(18,165,148,' + (0.10 + t * 0.14).toFixed(3) + ')'; }),
    makePalette(11, function (t) { return 'rgba(46,134,216,' + (0.10 + t * 0.14).toFixed(3) + ')'; }),
    makePalette(11, function (t) { return 'rgba(90,80,220,' + (0.10 + t * 0.14).toFixed(3) + ')'; })
  ];
  const PAL_B_RING = makePalette(11, function (t) { return 'rgba(10,120,110,' + (t * 0.55).toFixed(3) + ')'; });

  const PAL_ORB_TRAIL = makePalette(17, function (t) { return 'rgba(255,140,60,' + (0.10 + t * 0.32).toFixed(3) + ')'; });
  const PAL_ORB_GLOW  = makePalette(17, function (t) { return 'rgba(255,150,70,' + (t * 0.22).toFixed(3) + ')'; });
  const PAL_ORB_CORE = [
    makePalette(17, function (t) { return 'rgb(' + Math.round(18 + (255 - 18) * t) + ',' + Math.round(165 + (138 - 165) * t) + ',' + Math.round(148 + (52 - 148) * t) + ')'; }),
    makePalette(17, function (t) { return 'rgb(' + Math.round(46 + (255 - 46) * t) + ',' + Math.round(134 + (138 - 134) * t) + ',' + Math.round(216 + (52 - 216) * t) + ')'; }),
    makePalette(17, function (t) { return 'rgb(' + Math.round(76 + (255 - 76) * t) + ',' + Math.round(70 + (138 - 70) * t) + ',' + Math.round(200 + (52 - 200) * t) + ')'; })
  ];
  const PAL_CF_STROKE = makePalette(11, function (t) { return 'rgba(46,110,210,' + (0.85 + t * 0.15).toFixed(3) + ')'; });
  const PAL_CF_RING   = makePalette(11, function (t) { return 'rgba(60,130,220,' + (t * 0.5).toFixed(3) + ')'; });
  const PAL_CB_GLOW   = makePalette(11, function (t) { return 'rgba(122,92,240,' + (0.10 + t * 0.14).toFixed(3) + ')'; });

  const _topC = new Array(CONN_PER);
  const _topD = new Array(CONN_PER);

  /* ================= 状态 ================= */
  let entities = [];
  let nextId = 1;
  let frameCount = 0;
  let effects = [];
  let regenClock = 0, cClock = 0, noBHTime = 0;
  let collisionClock = 0;
  let universePhase = 'chaos';
  let finalState = null;      // 终局事件状态 {bh, phase, t}
  let endgameCooldown = 0;    // 终局爆发后冷却，给宇宙重建生态的时间
  let soloBHTime = 0;         // 唯一黑洞（伴有物质）的持续计时
  let dPairT = 0, cellClock = 0, stabClock = 0, bStarClock = 0;
  let phaseTime = 0;
  let burstCounter = 0;
  let jets = [];
  let nextJetId = 1;
  let binaries = [];
  let gwRings = [];
  /* 内存优化：复用缓冲数组，避免每帧 filter/slice 新建数组与对象造成 GC 分配压力 */
  const _bhsBuf = [], _boundsBuf = [], _blistBuf = [], _snapBuf = [];
  const _bsColBuf = [], _csColBuf = [], _candBHBuf = [], _dBuf = [];

  /* ================= 生成 ================= */
  function spawn(type, x, y, vx, vy, opts) {
    if (entities.length >= MAX_ENTITIES) return null;
    const e = {
      id: nextId++,
      type: type,
      x: ((x % W) + W) % W,
      y: ((y % H) + H) % H,
      vx: vx || 0,
      vy: vy || 0,
      alive: true,
      conns: [],
      mass: 1,
      radius: 3,
      reactionCooldown: 0,
      grace: 0,
      orb: null
    };
    if (opts) Object.assign(e, opts);
    if (e.type === 'C') {
      e.stellar = true;
      e.mass = (e.mass > STAR_MIN_MASS) ? e.mass : (11 + Math.random() * 5);
      e.radius = starRadiusFor(e.mass);
      e.state = 'bound';
      e.massIntegral = 0;
      e.life = starLifespanFor(e.mass); /* 恒星寿命体系 */
    }
    if (e.type === 'D') {
      let dn = 0;
      for (const q of entities) if (q.alive && q.type === 'D') dn++;
      if (dn >= D_MAX) return null; /* 虚粒子上限 */
      e.radius = D_RADIUS;
      e.life = D_LIFETIME;
      e.conns = [];
    }
    if (e.type === 'A') {
      e.spin = e.spin || (Math.random() < 0.5 ? 1 : -1);
      e.age = 0; /* 黑洞寿命计时 */
      e.jetPool = 0;
      e.glow = 0;
      e.captureR = 50 + e.radius * 4.5;
      e.hawkingPool = 0;
      e.isUltimate = false;
      e.jetAngle = Math.random() * Math.PI * 2;
      e.jetBoost = 0;
      e.inBinary = false;
      e.binaryPartner = null;
      e.jetCooldown = 3.5; /* 新黑洞短冷却 */
      e.leakBudget = 0;
      e.evapElapsed = 0;
      e.evapDuration = EVAP_DURATION;
      e.startRadius = e.radius;
      e.startMass = e.mass;
      e.totalSpit = 0;
      e.spitAcc = 0;
      e.sparkTimer = 0;
    }
    entities.push(e);
    return e;
  }

  function blackholeCount() {
    let n = 0;
    for (const e of entities) {
      if (e.alive && e.type === 'A') n++;
    }
    return n;
  }

  /* 活性黑洞数：不计入正在蒸发衰亡的黑洞（它们不再吸积且即将消失） */
  function activeBlackholeCount() {
    return blackholeCount(); /* 新体系下所有黑洞均为活性黑洞 */
  }

  /* ================= 初始化 ================= */
  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.clientWidth  || innerWidth;
    H = canvas.clientHeight || innerHeight;
    canvas.width  = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    init();
  }

  function init() {
    entities = [];
    nextId = 1;
    frameCount = 0;
    effects = [];
    jets = []; binaries = []; gwRings = [];
    regenClock = 0; cClock = 0; noBHTime = 0;
    universePhase = 'chaos'; phaseTime = 0; burstCounter = 0;
    finalState = null; soloBHTime = 0; /* 终局状态复位：坍缩后初始化 / 窗口缩放均回到干净起点 */

    /* 初始只有固定的 INIT_PARTICLES 个粒子，抖动网格均匀分布（无预设黑洞/恒星，宇宙完全自组织） */
    const cols = Math.max(1, Math.round(Math.sqrt(INIT_PARTICLES * W / Math.max(1, H))));
    const rows = Math.ceil(INIT_PARTICLES / cols);
    let placed = 0;
    for (let r = 0; r < rows && placed < INIT_PARTICLES; r++) {
      for (let c = 0; c < cols && placed < INIT_PARTICLES; c++) {
        const x = (c + 0.5) * W / cols + (Math.random() - 0.5) * (W / cols) * 0.5;
        const y = (r + 0.5) * H / rows + (Math.random() - 0.5) * (H / rows) * 0.5;
        spawn('B', x, y, (Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60, {
          mass: SIZE_MASS.small, radius: SIZE_RADIUS.small, state: 'small'
        });
        placed++;
      }
    }

    buildConnections();
  }

  /* ================= 连接构建 ================= */
  function buildConnections() {
    for (const e of entities) {
      if (e.alive) e.conns.length = 0;
    }

    for (let i = 0; i < entities.length; i++) {
      const a = entities[i];
      if (!a.alive || a.orb || a.type === 'D') continue;

      let found = 0;
      for (let j = 0; j < entities.length; j++) {
        if (i === j) continue;
        const b = entities[j];
        if (!b.alive || b.orb || b.type === 'D') continue;
        const dx = wrapDx(b.x - a.x);
        const dy = wrapDy(b.y - a.y);
        const d2 = dx * dx + dy * dy;
        if (d2 >= MAX_CONN_DIST2) continue;

        /* 插入式维护最近的前 CONN_PER 个邻居：不创建 {c,d2} 对象、不 sort、零临时分配 */
        if (found < CONN_PER) {
          let k = found++;
          while (k > 0 && _topD[k - 1] > d2) { _topD[k] = _topD[k - 1]; _topC[k] = _topC[k - 1]; k--; }
          _topD[k] = d2; _topC[k] = b;
        } else if (d2 < _topD[CONN_PER - 1]) {
          let k = CONN_PER - 1;
          while (k > 0 && _topD[k - 1] > d2) { _topD[k] = _topD[k - 1]; _topC[k] = _topC[k - 1]; k--; }
          _topD[k] = d2; _topC[k] = b;
        }
      }

      for (let k = 0; k < found; k++) {
        const c = _topC[k];
        if (!a.conns.includes(c)) a.conns.push(c);
        if (!c.conns.includes(a)) c.conns.push(a);
      }
    }

    for (const e of entities) {
      if (!e.alive || e.type !== 'B' || e.orb) continue;
      if (e.conns.length === 0) {
        let best = null, bestD2 = Infinity;
        for (const c of entities) {
          if (c === e || !c.alive || c.orb || c.type === 'D') continue;
          const dx = wrapDx(c.x - e.x);
          const dy = wrapDy(c.y - e.y);
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) { bestD2 = d2; best = c; }
        }
        if (best) {
          e.conns.push(best);
          if (!best.conns.includes(e)) best.conns.push(e);
        }
      }
    }
  }

  /* ================= 力 ================= */
  function applyForces() {
    for (const e of entities) {
      if (e.alive && e.type === 'A') {
        e.captureR = (50 + e.radius * 4.5) * (e.inBinary ? 1.45 : 1) * (e.isUltimate ? 1.55 : 1);
        e.glow = (e.glow || 0) * 0.985;
        e.jetAngle = (e.jetAngle || 0) + (e.spin || 1) * 0.045 * DT;
        e.jetBoost = (e.jetBoost || 0) * 0.985;
        if (e.jetCooldown > 0) e.jetCooldown -= DT;
      }
    }

    /* 连接引力（邻接表双向对称，用 id 大小去重，零 Set/字符串分配） */
    for (const e of entities) {
      if (!e.alive || e.orb) continue;
      for (const c of e.conns) {
        if (!c.alive || c.orb || e.id >= c.id) continue;

        const dx = wrapDx(c.x - e.x);
        const dy = wrapDy(c.y - e.y);
        const d2 = dx * dx + dy * dy;
        if (d2 < 1) continue;
        const d = Math.sqrt(d2);

        const f = G * e.mass * c.mass / d2;
        const fx = dx / d * f;
        const fy = dy / d * f;

        e.vx += fx / e.mass * DT;
        e.vy += fy / e.mass * DT;
        c.vx -= fx / c.mass * DT;
        c.vy -= fy / c.mass * DT;
      }
    }

    /* 黑洞引力 + 环绕偏转 + 吸积捕获 */
    const bhs = _bhsBuf; bhs.length = 0;
    const snap = _snapBuf; snap.length = 0;
    for (const e of entities) {
      if (e.alive && e.type === 'A') bhs.push(e);
      snap.push(e);
    }

    /* 各黑洞当前吸积盘粒子数：盘满后不再捕获，剩余物质继续绕飞 */
    const orbitCounts = new Map();
    for (const e of entities) {
      if (e.alive && e.orb) {
        orbitCounts.set(e.orb.bh.id, (orbitCounts.get(e.orb.bh.id) || 0) + 1);
      }
    }

    for (const bh of bhs) {
      if (!bh.alive) continue;
      for (const e of snap) {
        if (!e.alive || e === bh || e.orb || e.stab) continue; /* 稳定轨道实体不受力场影响 */
        if (e.type === 'D') continue; /* 虚粒子无法被黑洞吸收 */
        if (e.type !== 'A' && e.grace > 0) continue;

        const dx = wrapDx(bh.x - e.x);
        const dy = wrapDy(bh.y - e.y);
        const d2 = dx * dx + dy * dy;
        if (d2 < 1) continue;
        const d = Math.sqrt(d2);

        /* 与黑洞的相互作用 */
        if (e.type === 'B') {
          const relSp = Math.hypot(e.vx - bh.vx, e.vy - bh.vy);
          /* 速度 >0.99c 的物质无法被黑洞捕获（含视界直接吞噬），只会高速掠过 */
          if (relSp >= C * 0.99) continue;
          if (d < bh.radius * 0.7) {
            accreteParticle(bh, e, true);
            continue;
          }
          const capUsed = orbitCounts.get(bh.id) || 0;
          const maxOrbit = bh.isUltimate ? 60 : (bh.inBinary ? 45 : Math.min(30, Math.round(8 + bh.mass * 0.35)));
          if (d < bh.captureR && relSp < C * CAPTURE_SPEED_RATIO && capUsed < maxOrbit) {
            /* 黑洞永不给 B 稳定轨道：只能进吸积盘或直接被吃掉 */
            const added = captureIntoDisk(bh, e, d);
            orbitCounts.set(bh.id, capUsed + added);
            continue;
          }
          /* 引力结晶：黑洞附近绕飞 B 被压缩为束缚 C，维持黑洞诞生循环。
             唯一黑洞倒计时期间暂停：恒星只减不增，"恒星全部被吞噬"的坍缩门控可达 */
          if (d < bh.captureR * 1.4 && Math.random() < TIDAL_TO_C_CHANCE && !loneBHCountdownActive()) {
            e.type = 'C';
            e.stellar = true;
            e.state = 'bound';
            e.mass = 11.5 + Math.random() * 6;
            e.radius = starRadiusFor(e.mass);
            e.massIntegral = 0;
            e.conns = [];
            effects.push({
              type: 'ring', x: e.x, y: e.y, r0: 2, r1: 22,
              life: 0.45, max: 0.45, col: '122,92,240'
            });
            continue;
          }
        } else if (e.type === 'C') {
          if (d < bh.radius + e.radius) {
            e.alive = false;
            bh.mass += e.mass; /* 无增长上限 */
            bh.radius = bhRadiusForMass(bh.mass);
            bh.glow = Math.min(1, (bh.glow || 0) + 0.5);
            bh.jetPool = (bh.jetPool || 0) + e.mass * 0.2;
            effects.push({
              type: 'ring', x: e.x, y: e.y, r0: 4, r1: bh.radius * 3 + 16,
              life: 0.7, max: 0.7, col: '122,92,240'
            });
            continue;
          }
        }

        const accel = BH_G * bh.mass / d2;

        let dirX, dirY;

        if (e.type === 'A') {
          dirX = dx / d;
          dirY = dy / d;
        } else {
          /* 盘外物质：万有引力 + 切向偏转（高速掠过形成引力弹弓与绕飞加速） */
          const theta = MAX_TANGENT_ANGLE *
                        Math.max(0, 1 - d / BH_ORBIT_RANGE);

          const cosT = Math.cos(theta);
          const sinT = Math.sin(theta);

          const ux = dx / d;
          const uy = dy / d;

          const tx = -uy;
          const ty = ux;

          dirX = ux * cosT + tx * sinT;
          dirY = uy * cosT + ty * sinT;
        }

        /* 黑洞之间的引力系数：伴星由轨迹引导主导；第三方黑洞对绕行黑洞有强引力（可截胡拉走） */
        let fScale = 1;
        if (e.type === 'A' && bh !== e) {
          if (e.binaryPartner === bh) fScale = 0.12;
          else if (e.inBinary) fScale = 0.45; /* 第三方引力可拉扯干扰轨道 */
          else fScale = 0.25;
        }
        e.vx += dirX * accel * DT * fScale;
        e.vy += dirY * accel * DT * fScale;
      }
    }

  }

  /* 统一黑洞合并（新体系无死亡黑洞）：动量守恒、一黑洞一帧最多合并一次，避免连锁滚雪球 */
  function mergeBlackholes() {
    const bhs = [];
    for (const e of entities) {
      if (e.alive && e.type === 'A') bhs.push(e); /* 双星成员也纳入：与第三方的箱体相碰照样合并 */
    }
    const merged = new Set();

    for (let i = 0; i < bhs.length; i++) {
      if (merged.has(bhs[i].id)) continue;

      for (let j = i + 1; j < bhs.length; j++) {
        if (merged.has(bhs[j].id)) continue;

        const a = bhs[i], b = bhs[j];
        if (!a.alive || !b.alive) continue;
        if (a.binaryPartner === b || b.binaryPartner === a) continue; /* 伴星留给旋进终点合并 */

        const dx = wrapDx(b.x - a.x);
        const dy = wrapDy(b.y - a.y);
        /* 碰撞箱逻辑：以各自视觉半径为半边的轴对齐方箱，两轴均重叠（箱体相碰）即默认合并。
           概率系统（5% 放走 / 20% 解散）漏掉的黑洞对，只要物理上撞上就一定合并，杜绝卡住 */
        const box = a.radius + b.radius + BH_HITBOX_PAD;
        if (Math.abs(dx) > box || Math.abs(dy) > box) continue;

        const totalMass = a.mass + b.mass;
        const keepMass = totalMass; /* 无增长上限 */
        const newX = a.x + dx * (b.mass / totalMass);
        const newY = a.y + dy * (b.mass / totalMass);

        a.x  = ((newX % W) + W) % W;
        a.y  = ((newY % H) + H) % H;
        a.vx = (a.vx * a.mass + b.vx * b.mass) / totalMass;
        a.vy = (a.vy * a.mass + b.vy * b.mass) / totalMass;
        a.mass = keepMass;
        a.age = Math.max(a.age || 0, b.age || 0); /* 寿命继承较大者 */
        a.radius = bhRadiusForMass(keepMass);
        a.jetPool = (a.jetPool || 0) + (b.jetPool || 0);
        a.glow = Math.max(a.glow || 0, b.glow || 0);
        for (const e of entities) {
          if (e.alive && e.orb && e.orb.bh === b) e.orb.bh = a;
        }

        b.alive = false;
        detachFromBinary(a);
        detachFromBinary(b);
        merged.add(b.id);
        merged.add(a.id);
        break; /* 本黑洞本帧合并结束，防止一帧内多代连锁合并 */
      }
    }
  }

  /* 黑洞图像重叠判定：小黑洞中心连续 80ms 处在大质量黑洞的视觉半径内 → 立即并合。
     专门处置各类卡死僵持（绕飞不进合并距离、定住裁决反复横跳等），健康旋进会在进入半径后
     数毫秒内即按 Peters 衰减并合，不会被本规则提前打断。 */
  function updateBHOverlapMerge() {
    const bhs = _bhsBuf; bhs.length = 0;
    for (const e of entities) {
      if (e.alive && e.type === 'A') bhs.push(e);
    }
    for (let i = 0; i < bhs.length; i++) {
      const s = bhs[i];
      if (!s.alive) continue;
      /* 找最近的更大黑洞 */
      let big = null, bestD = Infinity;
      for (let j = 0; j < bhs.length; j++) {
        if (i === j) continue;
        const g = bhs[j];
        if (!g.alive || g.mass < s.mass) continue;
        if (g.mass === s.mass && g.id < s.id) continue; /* 等质量只按一个方向判定 */
        if (s.binaryPartner === g) continue; /* 仅豁免正牌伴星对（由旋进终点并合）；第三方接触仍按重叠规则处置 */
        const dx = wrapDx(g.x - s.x), dy = wrapDy(g.y - s.y);
        const d = Math.hypot(dx, dy);
        if (d < bestD) { bestD = d; big = g; }
      }
      if (big && bestD < big.radius) {
        s.ovT = (s.ovT || 0) + DT;
        if (s.ovT > BH_OVERLAP_MERGE_T) {
          /* 立即并合：小黑洞并入大黑洞（动量守恒） */
          const tm = big.mass + s.mass;
          big.vx = (big.vx * big.mass + s.vx * s.mass) / tm;
          big.vy = (big.vy * big.mass + s.vy * s.mass) / tm;
          big.mass = tm;
          big.age = Math.max(big.age || 0, s.age || 0);
          big.radius = bhRadiusForMass(tm);
          big.glow = 1;
          detachFromBinary(big);
          detachFromBinary(s);
          s.alive = false;
          s.ovT = 0;
          effects.push({ type: 'ring', x: big.x, y: big.y, r0: big.radius, r1: big.radius * 3.2 + 20,
            life: 0.7, max: 0.7, col: '150,130,255' });
        }
      } else {
        s.ovT = 0; /* 离开覆盖范围：计时清零 */
      }
    }
  }

  /* ================= 积分 ================= */
  function integrate() {
    for (const e of entities) {
      if (!e.alive) continue;

      if (e.grace > 0) e.grace = Math.max(0, e.grace - DT);
      if (e.orb) continue; /* 吸积盘内粒子由轨道方程驱动位置 */

      if (e.reactionCooldown > 0) {
        e.reactionCooldown -= DT;
        if (e.reactionCooldown < 0) e.reactionCooldown = 0;
      }
      if (e.stabCd > 0) e.stabCd -= DT;

      if (e.type === 'A') {
        if (e.mass < MIN_BH_MASS) e.mass = MIN_BH_MASS;
        /* 位移锚点防定住：按时间窗口检测净位移，原地抖动也算定住 */
        if (e.anchorT === undefined) { e.anchorX = e.x; e.anchorY = e.y; e.anchorT = 0; }
        e.anchorT += DT;
        const adx = wrapDx(e.x - e.anchorX), ady = wrapDy(e.y - e.anchorY);
        const aD2 = adx * adx + ady * ady;
        if (aD2 > 22 * 22) {
          if (e.anchorT > 1.2) { e.anchorX = e.x; e.anchorY = e.y; e.anchorT = 0; }
          else {
            /* 环绕安全的锚点平滑跟进 */
            e.anchorX = ((e.anchorX + adx * -0.12) % W + W) % W;
            e.anchorY = ((e.anchorY + ady * -0.12) % H + H) % H;
          }
        } else if (e.anchorT > 2.0) {
          /* 2 秒内净位移始终在 22px 圈内 */
          if (e.inBinary) {
            /* 环绕逻辑（定住判定）与公转逻辑（双星旋进）冲突裁决：概率决策。
               双星 tight 内圈成员绕质心的净位移天然小于 22px，多数是正常公转而非卡死 */
            if (Math.random() < BINARY_ORBIT_KEEP_P) {
              /* 裁决为正常公转：不踢出、不解散，仅重置锚点继续观测 */
              e.anchorX = e.x; e.anchorY = e.y; e.anchorT = 0;
            } else {
              /* 裁决为卡死：赋予脱离速度并解散双星 */
              const da = Math.random() * Math.PI * 2;
              e.vx = Math.cos(da) * 95;
              e.vy = Math.sin(da) * 95;
              e.anchorX = e.x; e.anchorY = e.y; e.anchorT = 0;
              detachFromBinary(e);
            }
          } else {
            /* 非双星成员维持原定住处理 */
            const da = Math.random() * Math.PI * 2;
            e.vx = Math.cos(da) * 95;
            e.vy = Math.sin(da) * 95;
            e.anchorX = e.x; e.anchorY = e.y; e.anchorT = 0;
          }
        }
      }

      const damp = e.type === 'A' ? DAMP_BH : ((e.cSpeedEmit && e.grace > 0) ? 1.0 : DAMP_PARTICLE);
      e.vx *= damp;
      e.vy *= damp;

      const sp = Math.hypot(e.vx, e.vy);
      if (sp > C) {
        e.vx *= C / sp;
        e.vy *= C / sp;
      }

      e.x += e.vx * DT;
      e.y += e.vy * DT;

      e.x = ((e.x % W) + W) % W;
      e.y = ((e.y % H) + H) % H;
    }
  }

  /* ================= 吸积盘：公转 / 螺旋内落 / 潮汐瓦解 / 吸积与喷流 ================= */
  /* 开普勒角速度：万有引力提供向心力 GMm/r^2 = mω^2r => ω = √(GM)/r^1.5
     内圈公转最大线速度严格小于 0.99c（0.95c 封顶） */
  function orbitOmega(bh, r) {
    const m = Math.max(1, bh.mass);
    let w = ORBIT_K * Math.sqrt(m) * (1 + Math.min(1.6, m * 0.016)) / Math.pow(Math.max(r, 2), 1.5);
    const maxV = C * 0.95; /* 环绕公转最大线速度 < 0.99c */
    if (w * r > maxV) w = maxV / r;
    return w;
  }

  /* 吞噬事件：物质进入视界。一部分并入黑洞质量，其余进入喷流能量池回流宇宙 */
  function accreteParticle(bh, e, direct) {
    e.alive = false;
    e.orb = null;
    /* 无增长上限：吸积物质全部转化为黑洞质量，允许持续长大 */
    bh.mass += e.mass * BH_ACCRETE_EFF;
    bh.jetPool = (bh.jetPool || 0) + e.mass * 0.15;
    bh.radius = bhRadiusForMass(bh.mass);
    bh.glow = Math.min(1, (bh.glow || 0) + (direct ? 0.35 : 0.28));
    effects.push({
      type: 'ring', x: e.x, y: e.y, r0: 2, r1: bh.radius * 2.4 + 12,
      life: 0.55, max: 0.55, col: '255,150,70'
    });
  }

  /* 捕获事件：满足条件的 B 进入吸积盘；medium/large 发生潮汐瓦解成 small 碎片流 */
  function captureIntoDisk(bh, e, d) {
    const baseR = Math.max(bh.radius + 16, Math.min(d, bh.captureR - 6));
    const theta0 = Math.atan2(e.y - bh.y, e.x - bh.x);

    if (e.state !== 'small' && e.mass > 1) {
      const n = e.state === 'medium' ? 3 : 5;
      e.state = 'small';
      e.mass = 1;
      e.radius = SIZE_RADIUS.small;
      e.vx = 0; e.vy = 0;
      e.conns = [];
      e.orb = { bh: bh, r: baseR, theta: theta0 };

      for (let i = 1; i < n; i++) {
        const f = spawn('B', e.x, e.y, 0, 0, {
          mass: 1, radius: SIZE_RADIUS.small, state: 'small'
        });
        if (!f) break;
        f.orb = {
          bh: bh,
          r: Math.max(bh.radius + 14, baseR + (i - (n - 1) / 2) * 4.5),
          theta: theta0 - bh.spin * i * 0.14
        };
        f.vx = 0; f.vy = 0;
      }
      effects.push({
        type: 'ring', x: e.x, y: e.y, r0: 4, r1: baseR * 0.5 + 18,
        life: 0.4, max: 0.4, col: '255,180,110'
      });
      return n;
    }

    e.orb = { bh: bh, r: baseR, theta: theta0 };
    e.vx = 0; e.vy = 0;
    e.conns = [];
    return 1;
  }

  /* 盘内轨道积分：公转 + 粘滞耗散，每公转一圈半径乘以 (1-k)，严格一圈比一圈近 */
  function updateDisk() {
    for (const e of entities) {
      if (!e.alive || !e.orb) continue;
      const orb = e.orb;
      const bh = orb.bh;

      /* 黑洞死亡/被合并消失：不再束缚物质，吸积盘物质沿切向+向外抛射回宇宙 */
      if (!bh || !bh.alive) {
        e.orb = null;
        const dx = bh ? wrapDx(e.x - bh.x) : (Math.random() - 0.5);
        const dy = bh ? wrapDy(e.y - bh.y) : (Math.random() - 0.5);
        const d = Math.hypot(dx, dy) || 1;
        const s = Math.random() < 0.5 ? 1 : -1;
        e.vx = dx / d * C * 0.5 + (-dy / d) * s * C * 0.2;
        e.vy = dy / d * C * 0.5 + (dx / d) * s * C * 0.2;
        e.grace = 0.9;
        e.conns = [];
        continue;
      }

      const r = orb.r;
      const w = orbitOmega(bh, r);
      const dTheta = w * DT;
      const spin = bh.spin || 1;

      orb.theta += spin * dTheta;
      /* 黑洞越大每圈缩小比例越大：大黑洞来不及公转几圈就被吃掉 */
      const k = 0.42 + Math.min(0.46, bh.mass * 0.0055);
      orb.r = r * Math.pow(1 - k, dTheta / (Math.PI * 2));

      e.x = ((bh.x + Math.cos(orb.theta) * orb.r) % W + W) % W;
      e.y = ((bh.y + Math.sin(orb.theta) * orb.r) % H + H) % H;

      /* 内落视界：吞噬事件 */
      if (orb.r <= bh.radius * 1.2) {
        accreteParticle(bh, e, false);
      }
    }
  }

  /* 喷流事件：喷流池攒满后向双极方向抛出高速 small B，把物质送回宇宙 */
  function updateEffects() {
    let w = 0;
    for (let i = 0; i < effects.length; i++) {
      const f = effects[i];
      f.life -= DT;
      if (f.life > 0) effects[w++] = f;
    }
    if (w > 320) { /* 超上限时保留最新的一部分 */
      const shift = w - 320;
      for (let i = 0; i < 320; i++) effects[i] = effects[i + shift];
      w = 320;
    }
    effects.length = w;
  }

  /* ================= 恒星体系：光谱 / 吸积 / 合并超星爆发 / 三阈值归宿 ================= */
  const _starBuf = [];
  const _bornBuf = [];

  function starRadiusFor(m) {
    return Math.min(30, Math.max(2.5, 2.5 + Math.sqrt(Math.max(1, m)) * 0.62)); /* C小直径5pix；恒星最大直径 60pix */
  }

  /* 恒星寿命：质量越大寿命越短（24s ~ 160s） */
  function starLifespanFor(m) {
    return Math.max(24, Math.min(160, 150 * Math.pow(12 / Math.max(1, m), 1.6)));
  }

  function spectralIndexFor(m) {
    if (m < 11)   return 0;
    if (m < 13.5) return 1;
    if (m < 16)   return 2;
    if (m < 19)   return 3;
    if (m < 22.5) return 4;
    if (m < 25.5) return 5;
    return 6;
  }

  function spawnStar(x, y, vx, vy, mass) {
    const m = Math.max(10.5, mass || (12 + Math.random() * 8));
    return spawn('C', x, y, vx, vy, {
      mass: m, radius: starRadiusFor(m), state: 'bound', massIntegral: 0, stellar: true
    });
  }

  function turnStarIntoBlackhole(e) {
    e.type = 'A';
    e.age = 0; /* 黑洞寿命重新计时 */
    e.state = undefined;
    e.degenerate = false;
    e.stellarBorn = false;
    e.orb = null;
    e.conns.length = 0;
    e.mass = Math.max(MIN_BH_MASS, e.mass);
    e.radius = bhRadiusForMass(e.mass);
    e.spin = Math.random() < 0.5 ? 1 : -1;
    e.jetAngle = Math.random() * Math.PI * 2;
    e.jetBoost = 0; e.inBinary = false; e.binaryPartner = null; e.jetCooldown = 4;
    e.jetPool = 0; e.glow = 0.4; e.hawkingPool = 0; e.isUltimate = false;
    e.reactionCooldown = 0.5;
    if (e.vx * e.vx + e.vy * e.vy < 20) { e.vx += (Math.random() - 0.5) * 20; e.vy += (Math.random() - 0.5) * 20; }
  }

  /* 统一的物质抛弃/辐射函数：向 360° 随机方向射出 count 个小 B 粒子（每个小 B = 1 质量）
     只发射不凭空加质量——调用方按实际返回的发射数扣除自身质量（返回实际成功射出的粒子数） */
  /* 统一的物质抛弃/辐射函数：默认 360° 随机方向射出 x 个小 B；传入 dirAngle 时沿喷流双极方向射出。
     每个小 B = 1 质量，按实际成功射出数量返回，由调用方按数扣除质量（不凭空出现） */
  function emitBParticles(x, y, count, opts) {
    if (typeof opts === 'number') opts = { radius: opts };
    const n = Math.max(0, Math.floor(count));
    const rr = opts.radius || 0;
    const sp = (opts.speed !== undefined) ? opts.speed : C * 0.35;
    const grace = opts.grace !== undefined ? opts.grace : 0.5;
    let emitted = 0;
    for (let i = 0; i < n; i++) {
      /* dirAngle 存在时沿喷流方向（双极交替），否则 360° 随机 */
      const ang = (typeof opts.dirAngle === 'number')
        ? opts.dirAngle + (i % 2) * Math.PI
        : Math.random() * Math.PI * 2;
      const p = spawn('B', x + Math.cos(ang) * rr, y + Math.sin(ang) * rr,
        Math.cos(ang) * sp, Math.sin(ang) * sp, {
          mass: 1, radius: SIZE_RADIUS.small, state: 'small',
          grace: grace, cSpeedEmit: !!opts.cSpeed, stellarBorn: true
        });
      if (p) emitted++; else break;
    }
    return emitted;
  }

  function pushShockwave(x, y, radius, strength) {
    for (const p of entities) {
      if (!p.alive || p.type === 'A' || p.type === 'D' || p.orb) continue;
      const dx = wrapDx(p.x - x), dy = wrapDy(p.y - x);
      const d = Math.hypot(dx, dy);
      if (d < radius && d > 1) {
        const kick = strength * (1 - d / radius);
        p.vx += (dx / d) * kick;
        p.vy += (dy / d) * kick;
      }
    }
  }

  function explodeIntoFragments(x, y, count) {
    emitBParticles(x, y, count, 0); /* 炸出的碎片全部经统一函数射出，数量即质量 */
    pushShockwave(x, y, 150 + count * 2, 150);
    effects.push({ type: 'ring', x: x, y: y, r0: 6, r1: 110 + count * 2, life: 0.8, max: 0.8, col: '255,140,70' });
  }

  function updateStars() {
    if (finalState) return; /* 终局事件中恒星由终局系统统一吸收 */
    for (const s of entities) {
      if (!s.alive || s.type !== 'C') continue;
      s.radius = starRadiusFor(s.mass);

      /* 稳定轨道俘获：恒星绕黑洞 / 绕较重恒星公转 */
      tryStableCaptureStar(s);

      /* 恒星也会发出虚粒子 D（虚粒子不带走质量、无法被吸收） */
      if (s.dEmitT === undefined) s.dEmitT = STAR_D_EMIT_MIN + Math.random() * (STAR_D_EMIT_MAX - STAR_D_EMIT_MIN);
      s.dEmitT -= DT;
      if (s.dEmitT <= 0) {
        s.dEmitT = STAR_D_EMIT_MIN + Math.random() * (STAR_D_EMIT_MAX - STAR_D_EMIT_MIN);
        const dAng = Math.random() * Math.PI * 2;
        spawn('D', s.x + Math.cos(dAng) * (s.radius + 2), s.y + Math.sin(dAng) * (s.radius + 2),
          Math.cos(dAng) * (40 + Math.random() * 60), Math.sin(dAng) * (40 + Math.random() * 60), {});
      }

      /* 恒星寿命：到期按归宿消亡（够重→黑洞，否则炸成碎片） */
      s.life -= DT;
      if (s.life <= 0) {
        if (s.mass >= BH_CRITICAL_MASS) {
          turnStarIntoBlackhole(s);
        } else {
          const nx = s.x, ny = s.y;
          const n = Math.max(6, Math.round(s.mass));
          s.alive = false;
          explodeIntoFragments(nx, ny, n);
        }
        continue;
      }

      if (s.reactionCooldown <= 0) {
        for (const p of entities) {
          if (!p.alive || p.type !== 'B' || p.orb || p.stab) continue;
          const dx = wrapDx(s.x - p.x), dy = wrapDy(s.y - p.y);
          const d2 = dx * dx + dy * dy;
          if (d2 > STAR_ATTRACT_R * STAR_ATTRACT_R || d2 < 1) continue;
          const d = Math.sqrt(d2);
          const f = BOUND_G / d;
          p.vx += (dx / d) * (f / p.mass) * DT;
          p.vy += (dy / d) * (f / p.mass) * DT;
          if (d < s.radius + p.radius + 2) {
            p.alive = false;
            s.mass += p.mass * STAR_FEED_EFF;
          }
        }
      }

      if (s.mass >= BH_CRITICAL_MASS) {
        if (loneBHCountdownActive()) {
          s.mass = BH_CRITICAL_MASS - 0.01; /* 唯一黑洞倒计时期间：暂停新黑洞诞生 */
        } else {
          turnStarIntoBlackhole(s);
          continue;
        }
      }
      if (s.mass < STAR_MIN_MASS) {
        const n = Math.max(6, Math.round(s.mass)); /* x 个小 B 对应 x 质量 */
        const x = s.x, y = s.y;
        s.alive = false;
        explodeIntoFragments(x, y, n);
      }
    }

    _starBuf.length = 0;
    for (const e of entities) if (e.alive && e.type === 'C') _starBuf.push(e);

    for (let i = 0; i < _starBuf.length; i++) {
      const a = _starBuf[i];
      if (!a.alive || a.type !== 'C' || a.reactionCooldown > 0) continue;
      for (let j = i + 1; j < _starBuf.length; j++) {
        const b = _starBuf[j];
        if (!b.alive || b.type !== 'C' || b.reactionCooldown > 0) continue;

        const dx = wrapDx(b.x - a.x), dy = wrapDy(b.y - a.y);
        const d = Math.hypot(dx, dy);
        if (d > a.radius + b.radius + 3) continue;

        const totalM = a.mass + b.mass;
        const relSp = Math.hypot(b.vx - a.vx, b.vy - a.vy);
        const cx = ((a.x + dx * 0.5) % W + W) % W;
        const cy = ((a.y + dy * 0.5) % H + H) % H;

        if (Math.random() < SUPERNOVA_PROB || relSp >= C * 0.6) {
          const n = Math.min(60, Math.max(10, Math.round(totalM)));
          a.alive = false; b.alive = false;
          emitBParticles(cx, cy, n, 0); /* 全部质量化为 x 个小 B，无系数折损 */
          pushShockwave(cx, cy, 250, 250);
          effects.push({ type: 'ring', x: cx, y: cy, r0: 10, r1: 230, life: 1.2, max: 1.2, col: '255,130,60' });
          effects.push({ type: 'ring', x: cx, y: cy, r0: 6, r1: 320, life: 1.5, max: 1.5, col: '110,160,255' });
          continue;
        }

        /* 统一抛弃逻辑：先定射出 x 个小 B（x = 损失质量，每个 1 质量），剩余核心 coreM = totalM - x 严格守恒 */
        const lossFrac = MERGE_LOSS_MIN + Math.random() * MERGE_LOSS_SPAN;
        let xLoss = Math.round(totalM * lossFrac);
        xLoss = Math.min(xLoss, Math.floor(totalM) - 1);
        xLoss = Math.max(1, xLoss);
        const emittedLoss = emitBParticles(cx, cy, xLoss, 0); /* 实际射出多少个 */
        const lossActual = emittedLoss > 0 ? emittedLoss : 1;
        const coreM = totalM - lossActual; /* 核心保留质量 = 总质量 - 实际射出的粒子质量 */

        const nvx = (a.vx + b.vx) * 0.5, nvy = (a.vy + b.vy) * 0.5;

        if (coreM >= BH_CRITICAL_MASS) {
          a.x = cx; a.y = cy; a.vx = nvx; a.vy = nvy;
          b.alive = false;
          if (loneBHCountdownActive()) {
            /* 唯一黑洞倒计时期间：合并产物压回临界以下，保持单黑洞 */
            a.mass = BH_CRITICAL_MASS - 0.01;
            a.radius = starRadiusFor(a.mass);
          } else {
            a.mass = coreM;
            turnStarIntoBlackhole(a);
          }
        } else if (coreM >= DEGEN_THRESHOLD) {
          /* 抛弃 x 个小 B 对应 x 质量，简并核保留剩余质量（coreM = x + 核质量，严格守恒不凭空消失） */
          const wantDiscard = Math.max(1, Math.min(Math.max(1, Math.floor(coreM) - 1), Math.round(coreM * 0.5)));
          const emittedD = emitBParticles(cx, cy, wantDiscard, 0);
          a.x = cx; a.y = cy; a.vx = nvx; a.vy = nvy;
          a.type = 'B';
          a.state = 'small';
          a.degenerate = true;
          a.stellarBorn = true;
          a.mass = coreM - emittedD; /* 核质量 = 原核心质量 - 已射出粒子质量（>=1，严格守恒） */
          a.radius = 3.2;
          a.orb = null;
          a.conns.length = 0;
          a.reactionCooldown = 0.4;
          b.alive = false;
        } else if (coreM < STAR_MIN_MASS) {
          const n = Math.max(5, Math.round(coreM));
          a.alive = false; b.alive = false;
          explodeIntoFragments(cx, cy, n);
        } else {
          a.x = cx; a.y = cy; a.vx = nvx; a.vy = nvy;
          a.mass = coreM; a.radius = starRadiusFor(coreM);
          a.reactionCooldown = 0.5;
          b.alive = false;
        }
        break;
      }
    }
  }

  function updateEqualMassOrbits() {
    _bornBuf.length = 0;
    for (const e of entities) {
      if (e.alive && e.type === 'B' && e.stellarBorn && !e.orb && !e.stab) _bornBuf.push(e);
    }
    const n = _bornBuf.length;
    for (let i = 0; i < n; i++) {
      const a = _bornBuf[i];
      let partner = null, bestD2 = 110 * 110;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const b = _bornBuf[j];
        if (Math.abs(a.mass - b.mass) > 0.001) continue;
        const dx = wrapDx(b.x - a.x), dy = wrapDy(b.y - a.y);
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) { bestD2 = d2; partner = b; }
      }
      if (partner && partner.id > a.id && partner.alive) {
        const dx = wrapDx(partner.x - a.x), dy = wrapDy(partner.y - a.y);
        const d = Math.sqrt(bestD2);
        if (d < 5) continue;
        const ux = dx / d, uy = dy / d;
        /* 切向单位向量：两者施加大小相等方向相反的轨道速度 → 距离恒定、绕中点稳定圆周互绕 */
        const tx = -uy, ty = ux;
        const vOrb = 72; /* 切向公转线速度 px/s */
        const tvX = tx * vOrb, tvY = ty * vOrb;
        a.vx += (tvX - a.vx) * 0.35; a.vy += (tvY - a.vy) * 0.35;
        partner.vx += (-tvX - partner.vx) * 0.35; partner.vy += (-tvY - partner.vy) * 0.35;
      }
    }
  }

  /* ================= 反停滞：宇宙生态保底 ================= */
  function maintainUniverse() {
    if (finalState) return; /* 终局事件期间暂停生态保底 */
    let bCount = 0, cCount = 0;
    for (const e of entities) {
      if (!e.alive) continue;
      if (e.type === 'B') bCount++;
      else if (e.type === 'C') cCount++;
    }
    const aCount = activeBlackholeCount();

    /* 1) B 粒子保底：过少时按冷却补充，位置尽量避开黑洞附近 */
    if (bCount < MIN_B_PARTICLES) {
      regenClock += DT;
      if (regenClock >= 0.25) {
        regenClock = 0;
        const bhs = _bhsBuf; bhs.length = 0;
        for (const e of entities) if (e.alive && e.type === 'A') bhs.push(e);
        const batch = Math.min(4, MIN_B_PARTICLES - bCount);
        for (let i = 0; i < batch; i++) {
          let x = Math.random() * W, y = Math.random() * H;
          for (let t = 0; t < 8; t++) {
            const tx = Math.random() * W, ty = Math.random() * H;
            let far = true;
            for (const bh of bhs) {
              if (Math.hypot(wrapDx(tx - bh.x), wrapDy(ty - bh.y)) < 150) { far = false; break; }
            }
            if (far) { x = tx; y = ty; break; }
          }
          const r = Math.random();
          const st = r < 0.7 ? 'small' : (r < 0.92 ? 'medium' : 'large');
          spawn('B', x, y, (Math.random() - 0.5) * 80, (Math.random() - 0.5) * 80, {
            mass: SIZE_MASS[st], radius: SIZE_RADIUS[st], state: st, grace: 0.6
          });
        }
      }
    } else {
      regenClock = 0;
    }

    /* 2) C 粒子保底：反应链需要 C，过少时缓慢补充。
       唯一黑洞倒计时期间暂停：让"恒星全部被吞噬"的坍缩门控真正可达（恒星只减不增） */
    if (cCount < 10 && !loneBHCountdownActive()) {
      cClock += DT; /* 恒星目标下限提高到 10，维持丰富恒星光谱生态 */
      if (cClock >= 1.5) {
        cClock = 0;
        /* 恒星优先在远离现有黑洞的位置诞生（类星云产星），避免刚诞生就被巨黑洞吃掉 */
        const bhsNow = [];
        for (const q of entities) if (q.alive && q.type === 'A') bhsNow.push(q);
        let bx = Math.random() * W, by = Math.random() * H, bestD = -1;
        for (let t = 0; t < 14; t++) {
          const tx = Math.random() * W, ty = Math.random() * H;
          let md = 1e9;
          for (const h of bhsNow) { const d = Math.hypot(wrapDx(tx - h.x), wrapDy(ty - h.y)); if (d < md) md = d; }
          if (md > bestD) { bestD = md; bx = tx; by = ty; }
        }
        const st0 = spawnStar(bx, by, (Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60, 12 + Math.random() * 6);
        if (st0) st0.grace = 1.5;
      }
    } else {
      cClock = 0;
    }

    /* 3) 多黑洞创生维持：仅在 chaos 创生期补充活性黑洞，merge 收敛期不补充以收敛到唯一黑洞 */
    if (universePhase === 'chaos' && aCount < MIN_ACTIVE_BH && bCount >= 24 && (aCount !== 1 || endgameCooldown > 0)) { /* chaos 期维持多黑洞生态；唯一黑洞倒计时期间不再补充 */
      noBHTime += DT;
      if (noBHTime >= 2.2 && blackholeCount() < MAX_TOTAL_BH) {
        /* chaos 补充间隔由常量控制 */
        noBHTime = 0;
        const list = entities.filter(function (e) { return e.alive && e.type === 'B'; });
        const bhsNow = [];
        for (const q of entities) if (q.alive && q.type === 'A') bhsNow.push(q);
        let best = null, bestScore = -1e9;
        for (let t = 0; t < 24; t++) {
          const cand = list[Math.floor(Math.random() * list.length)];
          if (!cand) break;
          let minD = 1e9;
          for (const h of bhsNow) {
            const d = Math.hypot(wrapDx(h.x - cand.x), wrapDy(h.y - cand.y));
            if (d < minD) minD = d;
          }
          let n = 0;
          for (const p of list) {
            if (Math.hypot(wrapDx(p.x - cand.x), wrapDy(p.y - cand.y)) < 130) n++;
          }
          /* 既要有足够物质凝聚，又要远离现有黑洞，保证多黑洞分居各地再演化合并 */
          const score = (minD > 160 ? 500 : minD * 2) + Math.min(n, 25) * 8;
          if (score > bestScore) { bestScore = score; best = cand; }
        }
        if (best) {
          const near = [];
          for (const p of list) {
            if (Math.hypot(wrapDx(p.x - best.x), wrapDy(p.y - best.y)) < 140) near.push(p);
          }
          near.sort(function (p, q) {
            return Math.hypot(wrapDx(p.x - best.x), wrapDy(p.y - best.y)) -
                   Math.hypot(wrapDx(q.x - best.x), wrapDy(q.y - best.y));
          });
          let massSum = 0, vxSum = 0, vySum = 0, used = 0;
          for (const p of near) {
            if (massSum >= 14 || used >= 18) break;
            massSum += p.mass;
            vxSum += p.vx * p.mass; vySum += p.vy * p.mass;
            used++;
            const idx = entities.indexOf(p);
            if (idx >= 0) entities.splice(idx, 1);
          }
          if (used > 0 && massSum > 0) {
            const bh = spawn('A', best.x, best.y, vxSum / massSum + (Math.random() - 0.5) * 50, vySum / massSum + (Math.random() - 0.5) * 50, {
              mass: massSum, radius: bhRadiusForMass(massSum)
            });
            effects.push({
              type: 'ring', x: best.x, y: best.y, r0: 10, r1: 160,
              life: 1.1, max: 1.1, col: '120,100,240'
            });
            if (bh) bh.glow = 0.8;
          }
        }
      }
    } else {
      noBHTime = 0;
    }
  }

  /* ================= 速度爆炸（概率触发）================= */
  function checkSpeedExplosions() {
    const toExplode = [];

    for (const e of entities) {
      if (!e.alive || e.type === 'A' || e.type === 'D' || e.orb) continue;
      if (e.reactionCooldown > 0 || e.grace > 0 || e.cSpeedEmit) continue;

      const sp = Math.hypot(e.vx, e.vy);
      if (sp >= C * SPEED_EXPLODE_RATIO) {
        if (Math.random() < SPEED_EXPLODE_CHANCE) {
          toExplode.push(e);
        } else {
          e.reactionCooldown = REACTION_COOLDOWN;
        }
      }
    }

    for (const e of toExplode) {
      if (!e.alive) continue;

      e.alive = false;
      const cx = e.x;
      const cy = e.y;

      for (let i = 0; i < SPEED_EXPLODE_BURST; i++) {
        const ang = Math.random() * Math.PI * 2;
        spawn('B', cx, cy,
          Math.cos(ang) * C * 0.85,
          Math.sin(ang) * C * 0.85, {
            mass: 1,
            radius: SIZE_RADIUS.small,
            state: 'small'
          });
      }
    }
  }

  /* ================= 碰撞 ================= */
  function canReact(a, b) {
    if (a.reactionCooldown > 0 || b.reactionCooldown > 0) return false;
    return true;
  }

  function setCooldown(a, b) {
    a.reactionCooldown = REACTION_COOLDOWN;
    b.reactionCooldown = REACTION_COOLDOWN;
  }

  function checkCollisions() {
    const bs = _bsColBuf; bs.length = 0;
    const cs = _csColBuf; cs.length = 0;
    for (const e of entities) {
      if (!e.alive) continue;
      if (e.type === 'B' && !e.orb && !e.stab) bs.push(e);
      else if (e.type === 'C') cs.push(e);
    }
    const collided = new Set();

    /* B - B */
    for (let i = 0; i < bs.length; i++) {
      if (collided.has(bs[i].id)) continue;
      for (let j = i + 1; j < bs.length; j++) {
        if (collided.has(bs[j].id)) continue;

        const a = bs[i];
        const b = bs[j];

        const dx = wrapDx(b.x - a.x);
        const dy = wrapDy(b.y - a.y);
        const d2 = dx * dx + dy * dy;
        const r = a.radius + b.radius + COLLISION_MARGIN;
        if (d2 > r * r) continue;

        const relSp = Math.hypot(b.vx - a.vx, b.vy - a.vy);

        /* 同状态合并：小→中，中→大，大→解体 */
        if (a.state === b.state) {
          if (!canReact(a, b)) continue;

          const cx = ((a.x + b.x) / 2 + (Math.random() - 0.5) * 10 + W) % W;
          const cy = ((a.y + b.y) / 2 + (Math.random() - 0.5) * 10 + H) % H;

          const totalMass = a.mass + b.mass;
          const nvx = (a.vx * a.mass + b.vx * b.mass) / totalMass + (Math.random() - 0.5) * 90;
          const nvy = (a.vy * a.mass + b.vy * b.mass) / totalMass + (Math.random() - 0.5) * 90;

          collided.add(a.id);
          collided.add(b.id);
          a.alive = false;
          b.alive = false;

          if (a.state === 'small') {
            spawn('B', cx, cy, nvx, nvy, {
              mass: SIZE_MASS.medium,
              radius: SIZE_RADIUS.medium,
              state: 'medium'
            });

          } else if (a.state === 'medium') {
            spawn('B', cx, cy, nvx, nvy, {
              mass: SIZE_MASS.large,
              radius: SIZE_RADIUS.large,
              state: 'large'
            });

          } else {
            for (let k = 0; k < 8; k++) {
              const ang = Math.random() * Math.PI * 2;
              spawn('B', cx, cy,
                Math.cos(ang) * C * 0.75,
                Math.sin(ang) * C * 0.75, {
                  mass: 1,
                  radius: SIZE_RADIUS.small,
                  state: 'small'
                });
            }
          }

          continue;
        }

        /* 小 + 中/大，且相对速度 ≥ 0.9c */
        const isSmallA = a.state === 'small' && b.state !== 'small';
        const isSmallB = b.state === 'small' && a.state !== 'small';

        if ((isSmallA || isSmallB) && relSp >= C * 0.9) {
          if (!canReact(a, b)) continue;
          if (Math.random() > HIGH_SPEED_REACTION_CHANCE) {
            setCooldown(a, b);
            continue;
          }

          collided.add(a.id);
          collided.add(b.id);
          a.alive = false;
          b.alive = false;

          const cx = ((a.x + b.x) / 2 + W) % W;
          const cy = ((a.y + b.y) / 2 + H) % H;

          for (let k = 0; k < 2; k++) {
            const ang = Math.random() * Math.PI * 2;
            spawn('B', cx, cy,
              Math.cos(ang) * C * 0.9,
              Math.sin(ang) * C * 0.9, {
                mass: 1,
                radius: SIZE_RADIUS.small,
                state: 'small'
              });
          }

          const ang = Math.random() * Math.PI * 2;
          spawn('C', cx, cy,
            Math.cos(ang) * C * 0.4,
            Math.sin(ang) * C * 0.4, {
              mass: 1,
              radius: 2.5,
              state: 'bound',
              massIntegral: 0
            });
        }
      }
    }

    /* 恒星（C）由 updateStars 统一处理 */

  }

  /* 统一半径公式：随当前质量平滑变化 */
  function bhRadiusForMass(m) {
    return Math.min(37.5, Math.max(5, 5 + Math.log2(1 + Math.max(1, m) / 8) * 3.6)); /* 直径限制 10 ~ 75pix */
  }

  /* 黑洞衰亡与新体系：黑洞不再吐出物质，而是沿双极方向喷射虚粒子 D。
     质量大的黑洞喷射更频繁；每释放一个 D 损失 0.02% 质量；黑洞寿命 600s。 */
  function updateCosmicEvolution() {
    for (const e of entities) {
      if (!e.alive || e.type !== 'A') continue;

      /* 黑洞寿命 600s（终局黑洞除外）：到期向四周喷发虚粒子后消亡 */
      e.age = (e.age || 0) + DT;
      if (e.age > BH_LIFESPAN && !e.isFinal) {
        const nD = Math.min(60, Math.max(10, Math.round(e.mass)));
        for (let i = 0; i < nD; i++) {
          const ang = Math.random() * Math.PI * 2;
          spawn('D', e.x + Math.cos(ang) * e.radius, e.y + Math.sin(ang) * e.radius,
            Math.cos(ang) * C * 0.3, Math.sin(ang) * C * 0.3, {});
        }
        effects.push({ type: 'ring', x: e.x, y: e.y, r0: e.radius, r1: 220, life: 1.0, max: 1.0, col: '150,130,255' });
        e.alive = false;
        continue;
      }

      /* 双极方向频繁喷射虚粒子 D（不转化为物质，纯喷发） */
      if (!e.inBinary) {
        if (e.dEmitT === undefined) e.dEmitT = Math.random() * BH_D_EMIT_INTERVAL;
        e.dEmitT -= DT;
        if (e.dEmitT <= 0 && e.mass > 4) {
          /* 质量越大喷射越频繁 */
          const interval = Math.max(0.12, BH_D_EMIT_INTERVAL * 18 / Math.max(6, e.mass));
          e.dEmitT = interval * (0.7 + Math.random() * 0.6);
          const jr = Math.max(e.radius + 4, e.captureR * 0.55);
          let emitted = 0;
          for (let p = 0; p < 2; p++) {
            const ang = (e.jetAngle || 0) + p * Math.PI;
            const jit = (Math.random() - 0.5) * 0.35;
            const dx = Math.cos(ang), dy = Math.sin(ang);
            const d = spawn('D',
              e.x + dx * jr, e.y + dy * jr,
              dx * C * 0.45 - dy * jit * C * 0.2,
              dy * C * 0.45 + dx * jit * C * 0.2, {});
            if (d) emitted++;
          }
          if (emitted > 0) {
            e.mass *= Math.pow(1 - BH_D_MASS_LOSS, emitted); /* 每粒 D 损失 0.02% 质量 */
            e.jetBoost = 1;
            e.glow = Math.min(1, (e.glow || 0) + 0.12);
          }
        }
      }

      /* 终局事件中 shrink/star/burst 阶段半径由事件系统接管 */
      if (!(finalState && finalState.bh === e && finalState.phase !== 'gather')) {
        const tr = bhRadiusForMass(e.mass);
        e.radius += (tr - e.radius) * 0.2;
        e.captureR = 50 + e.radius * 4.5;
      }
    }
  }

  /* ================= 虚粒子 D：漂移 / 2s 寿命 / 无法被吸收 ================= */
  function updateVirtualParticles() {
    for (const e of entities) {
      if (!e.alive || e.type !== 'D') continue;
      e.life -= DT;
      if (e.life <= 0) { e.alive = false; continue; }
      e.vx *= 0.999;
      e.vy *= 0.999;
      e.x = ((e.x + e.vx * DT) % W + W) % W;
      e.y = ((e.y + e.vy * DT) % H + H) % H;
    }
  }

  /* 虚粒子相撞：大概率擦肩而过 / 概率直接湮灭 / 极低概率合成 B 小（目标 600s 内 40~100 个） */
  function checkVirtualCollisions() {
    dPairT += DT;
    if (dPairT < D_PAIR_CHECK_INTERVAL) return;
    dPairT = 0;
    const ds = _dBuf; ds.length = 0;
    for (const e of entities) {
      if (e.alive && e.type === 'D') ds.push(e);
    }
    const r2 = (D_RADIUS * 2 + 1) * (D_RADIUS * 2 + 1);
    for (let i = 0; i < ds.length; i++) {
      const a = ds[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < ds.length; j++) {
        const b = ds[j];
        if (!b.alive) continue;
        const dx = wrapDx(b.x - a.x), dy = wrapDy(b.y - a.y);
        if (dx * dx + dy * dy > r2) continue;
        const roll = Math.random();
        if (!finalState && roll < D_PAIR_SYNTH_P) {
          /* 极低概率合成一个 B 小（每个 1 质量） */
          const mx = (((a.x + b.x) / 2) % W + W) % W;
          const my = (((a.y + b.y) / 2) % H + H) % H;
          a.alive = false; b.alive = false;
          const ang = Math.random() * Math.PI * 2;
          spawn('B', mx, my, Math.cos(ang) * 30, Math.sin(ang) * 30, {
            mass: 1, radius: SIZE_RADIUS.small, state: 'small', grace: 0.5, stellarBorn: true
          });
          effects.push({ type: 'ring', x: mx, y: my, r0: 2, r1: 14, life: 0.4, max: 0.4, col: '90,210,255' });
        } else if (roll < D_PAIR_SYNTH_P + D_PAIR_ANNIHILATE_P) {
          /* 直接湮灭：成对消失，微光一闪 */
          const mx = (((a.x + b.x) / 2) % W + W) % W;
          const my = (((a.y + b.y) / 2) % H + H) % H;
          a.alive = false; b.alive = false;
          effects.push({ type: 'ring', x: mx, y: my, r0: 1, r1: 9, life: 0.3, max: 0.3, col: '150,235,255' });
        }
      }
    }
  }

  /* ================= 单位区域坍缩：B 质量分数超阈值 → 瞬间坍缩为黑洞或恒星 ================= */
  function updateCellCollapse() {
    cellClock += DT;
    if (cellClock < CELL_CHECK_INTERVAL) return;
    cellClock = 0;
    if (loneBHCountdownActive()) return; /* 唯一黑洞倒计时期间暂停区域坍缩：恒星只减不增，吞噬门控可达 */
    const bMass = new Map(), tMass = new Map();
    for (const e of entities) {
      if (!e.alive) continue;
      const key = Math.floor(e.x / CELL_SIZE) + Math.floor(e.y / CELL_SIZE) * 4096;
      tMass.set(key, (tMass.get(key) || 0) + e.mass);
      if (e.type === 'B' && !e.orb) bMass.set(key, (bMass.get(key) || 0) + e.mass);
    }
    let collapsed = 0;
    for (const key of bMass.keys()) {
      if (collapsed >= 2) break;
      const bm = bMass.get(key), tm = tMass.get(key) || 0;
      if (bm < CELL_STAR_MASS || tm <= 0) continue;
      if (bm / tm < CELL_B_FRACTION) continue; /* 质量分数未达阈值 */
      const cx0 = (key % 4096) * CELL_SIZE + CELL_SIZE / 2;
      const cy0 = Math.floor(key / 4096) * CELL_SIZE + CELL_SIZE / 2;
      let mSum = 0, vxS = 0, vyS = 0;
      for (const e of entities) {
        if (!e.alive || e.type !== 'B' || e.orb) continue;
        if (Math.floor(e.x / CELL_SIZE) + Math.floor(e.y / CELL_SIZE) * 4096 !== key) continue;
        mSum += e.mass; vxS += e.vx * e.mass; vyS += e.vy * e.mass;
        e.alive = false;
      }
      if (mSum <= 0) continue;
      const pvx = vxS / mSum, pvy = vyS / mSum;
      if (mSum >= CELL_BH_MASS && !loneBHCountdownActive()) {
        const bh = spawn('A', cx0, cy0, pvx, pvy, { mass: mSum, radius: bhRadiusForMass(mSum) });
        if (bh) {
          bh.glow = 0.9;
          effects.push({ type: 'ring', x: cx0, y: cy0, r0: 6, r1: 170, life: 1.0, max: 1.0, col: '120,100,240' });
        }
      } else {
        const stM = Math.min(Math.max(10.5, mSum), BH_CRITICAL_MASS - 1);
        const st = spawnStar(cx0, cy0, pvx, pvy, stM);
        if (st) {
          st.grace = 1.2;
          effects.push({ type: 'ring', x: cx0, y: cy0, r0: 4, r1: 120, life: 0.9, max: 0.9, col: '255,170,90' });
        }
      }
      collapsed++;
    }
  }

  /* 唯一黑洞倒计时是否进行中：此时暂停一切新黑洞的诞生通道，
     保证"只有 1 个黑洞"的状态可以稳定持续，60s 计时真正可达 */
  function loneBHCountdownActive() {
    if (endgameCooldown > 0) return false;
    let n = 0;
    for (const e of entities) {
      if (e.alive && e.type === 'A') n++;
    }
    return n === 1;
  }

  /* ================= 终局事件：在场黑洞只剩 1 个时触发 ================= */
  function updateFinalEvent() {
    if (!finalState) {
      if (endgameCooldown > 0) { endgameCooldown -= DT; soloBHTime = 0; return; }
      if (universePhase === 'final') return;
      const bhs = _bhsBuf; bhs.length = 0;
      let starCount = 0;
      for (const e of entities) {
        if (!e.alive) continue;
        if (e.type === 'A') bhs.push(e);
        else if (e.type === 'C') starCount++; /* 虚粒子 D 与 B 不计：门控只看恒星 */
      }
      let trigger = false;
      if (bhs.length === 1 && !bhs[0].inBinary) {
        /* 坍缩条件：恒星也被全部吞噬（场上一颗恒星都不剩）才触发；
           只要还有恒星存在，无论多久都不会触发坍缩 */
        if (starCount === 0) trigger = true;
      }
      if (!trigger) { soloBHTime = 0; return; }
      {
        const bh = bhs[0];
        bh.isFinal = true;
        detachFromBinary(bh);
        finalState = { bh: bh, phase: 'gather', t: 0, ringT: 0, startR: bh.radius, ballR0: 0 };
        universePhase = 'final';
        /* 终局黑洞的喷流立刻转入消散，不再吹拂物质 */
        for (const j of jets) {
          if (j.bh === bh) { j.blow = 0; if (j.stage !== 'fading') { j.stage = 'fading'; j.t = 0; } }
        }
        effects.push({ type: 'ring', x: bh.x, y: bh.y, r0: bh.radius, r1: 320, life: 1.4, max: 1.4, col: '90,140,255' });
      }
      return;
    }

    const fs = finalState, bh = fs.bh;
    if (!bh || !bh.alive) {
      finalState = null; universePhase = 'chaos'; endgameCooldown = 25;
      return;
    }
    fs.t += DT;

    if (fs.phase === 'gather') {
      /* 引力瞬间无穷大：所有物质以 0.99c 被拉向黑洞（≤ C，全局速度上限之内） */
      let matterLeft = 0;
      for (const e of entities) {
        if (!e.alive) continue;
        if (e.type !== 'B' && e.type !== 'C') continue;
        matterLeft++;
        const dx = wrapDx(bh.x - e.x), dy = wrapDy(bh.y - e.y);
        const d = Math.hypot(dx, dy) || 1;
        if (d < bh.radius + e.radius + 5) {
          e.alive = false;
          e.orb = null;
          bh.mass += e.mass * (e.type === 'C' ? 0.6 : 1);
          bh.glow = 1;
        } else {
          e.orb = null;
          e.vx = dx / d * FINAL_APPROACH_SPEED;
          e.vy = dy / d * FINAL_APPROACH_SPEED;
        }
      }
      bh.glow = Math.min(1, (bh.glow || 0) + 0.05);
      fs.ringT += DT;
      if (fs.ringT >= 0.5 && effects.length < 300) {
        fs.ringT = 0;
        effects.push({ type: 'ring', x: bh.x, y: bh.y, r0: bh.radius + 10, r1: bh.radius + 300, life: 1.0, max: 1.0, col: '80,130,250' });
      }
      if (matterLeft === 0) {
        /* 物质吸干：坍缩白色圆环从屏幕外向中心点收缩 */
        fs.phase = 'collapse'; fs.t = 0;
        const d1 = Math.hypot(bh.x, bh.y), d2 = Math.hypot(W - bh.x, bh.y),
              d3 = Math.hypot(bh.x, H - bh.y), d4 = Math.hypot(W - bh.x, H - bh.y);
        fs.ballR0 = Math.max(d1, d2, d3, d4) + 60; /* 保证起始于屏幕之外 */
      }
    } else if (fs.phase === 'collapse') {
      /* 白色圆环从屏幕外收缩至中心 1pix（渲染层处理） */
      if (fs.t >= FINAL_COLLAPSE_DUR) { fs.phase = 'star'; fs.t = 0; }
    } else if (fs.phase === 'star') {
      /* 四棱星特效 800ms（渲染层处理） */
      if (fs.t >= FINAL_STAR_DUR) { fs.phase = 'starshrink'; fs.t = 0; }
    } else if (fs.phase === 'starshrink') {
      /* 四棱星缩小 200ms（渲染层处理） */
      if (fs.t >= FINAL_STARSHRINK_DUR) { fs.phase = 'expand'; fs.t = 0; }
    } else if (fs.phase === 'expand') {
      /* 蓝色圆环膨胀 = 坍缩动画的反向播放；胀到屏幕外即坍缩完成：
         立刻全量初始化重启宇宙，清空实体/特效/喷流/双星/引力波与终局状态，
         消除长期运行可能积累的网页渲染错误 */
      if (fs.t >= FINAL_EXPAND_DUR) {
        init();
        finalState = null;
        universePhase = 'chaos';
        endgameCooldown = 8; /* 短暂冷却：全新宇宙从均匀粒子重新自组织 */
      }
    }
  }

  /* 全局速度上限修理：任何力施加后的速度都不能超越 C（虚粒子另行限制在 0.6c） */
  function clampAllSpeeds() {
    for (const e of entities) {
      if (!e.alive) continue;
      const cap = e.type === 'D' ? C * 0.6 : C;
      const sp = Math.hypot(e.vx, e.vy);
      if (sp > cap) {
        e.vx *= cap / sp;
        e.vy *= cap / sp;
      }
    }
  }

  /* 终局圆环：坍缩为白色，膨胀（坍缩动画的反向播放）为蓝色 */
  function drawEventRing(x, y, R, rgb, u) {
    if (R <= 0.5) return;
    const a = 0.3 + 0.55 * u;
    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(' + rgb + ',' + a.toFixed(3) + ')';
    ctx.lineWidth = 2.5 + 4 * u;
    ctx.stroke();
    /* 内侧微光环 */
    ctx.beginPath(); ctx.arc(x, y, Math.max(0.5, R * 0.96), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(' + rgb + ',' + (a * 0.4).toFixed(3) + ')';
    ctx.lineWidth = 1 + 2 * u;
    ctx.stroke();
  }

  /* 终局四棱星（✦ 四尖星形） */
  function drawFinalSparkle(x, y, r, alpha, rot) {
    if (alpha <= 0.01 || r <= 0.1) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.5);
    g.addColorStop(0, 'rgba(255,240,200,' + (0.55 * alpha).toFixed(3) + ')');
    g.addColorStop(0.5, 'rgba(255,200,120,' + (0.22 * alpha).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(255,200,120,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, r * 1.5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const ang = i * Math.PI / 4;
      const rad = (i % 2 === 0) ? r : r * 0.18;
      const px = Math.cos(ang) * rad, py = Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    const fg = ctx.createLinearGradient(-r, 0, r, 0);
    fg.addColorStop(0, 'rgba(255,205,110,' + (0.95 * alpha).toFixed(3) + ')');
    fg.addColorStop(0.5, 'rgba(255,253,242,' + alpha.toFixed(3) + ')');
    fg.addColorStop(1, 'rgba(255,185,100,' + (0.95 * alpha).toFixed(3) + ')');
    ctx.fillStyle = fg;
    ctx.fill();
    ctx.restore();
  }

  /* ================= 清理 ================= */
  function cleanup() {
    let w = 0;
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (e.alive) entities[w++] = e;
      else e.conns.length = 0; /* 立即断开死亡实体连接引用，使其可被 GC 回收 */
    }
    entities.length = w;
  }

  /* ================= 稳定轨道：绕黑洞 / 恒星公转（不内落，碰撞 / 喷流可破坏） ================= */
  function stabCount(host) {
    let n = 0;
    for (const e of entities) {
      if (e.alive && e.stab && e.stab.host === host) n++;
    }
    return n;
  }

  /* 防止层级链成环：宿主链上若已有 e 则不可俘获 */
  function chainHas(e, host) {
    let h = host, d = 0;
    while (h && h.stab && d < 4) {
      h = h.stab.host;
      if (h === e) return true;
      d++;
    }
    return false;
  }

  function captureStableOrbit(host, e2, d) {
    const rot0 = Math.atan2(e2.y - host.y, e2.x - host.x); /* 俘获点近似为近心点 */
    const isBH = host.type === 'A';
    /* 黑洞更容易建立椭圆轨道；恒星稳定轨道也存在椭圆；圆轨道速度顶到 0.9c */
    let ecc;
    if (isBH) {
      ecc = Math.random() < STAB_BH_CIRC_P ? Math.random() * 0.1 : 0.35 + Math.random() * 0.45;
    } else {
      ecc = Math.random() < 0.4 ? Math.random() * 0.15 : 0.2 + Math.random() * 0.35;
    }
    const rMin = (host.radius || 4) + e2.radius + 8;
    const rP = Math.max(rMin, Math.min(d, (host.captureR || STAB_STAR_CAPR) * 0.95)); /* 近心半径 */
    const p = rP * (1 + ecc); /* 半通径 */
    const cap = C * (isBH ? STAB_BH_VCAP : 0.5);
    let h = STAB_ORBIT_K * Math.sqrt(Math.max(1, host.mass)) * Math.sqrt(p);
    if (h / rP > cap) h = cap * rP; /* 近心线速度上限：圆轨道速度顶到 0.9c */
    e2.stab = {
      host: host, p: p, e: ecc, h: h,
      theta: 0, rot: rot0,
      dir: host.spin || (Math.random() < 0.5 ? 1 : -1)
    };
    e2.vx = 0; e2.vy = 0;
    e2.conns = [];
    e2.grace = 0.2;
  }

  /* 失去稳定轨道：把公转切向速度交还给实体，沿切线飞离 */
  function destabilizeStab(e) {
    const s = e.stab;
    if (!s) return;
    const r = s.p / (1 + s.e * Math.cos(s.theta));
    const w = s.h / (r * r);
    const ang = s.theta + s.rot;
    const tvx = -Math.sin(ang) * (s.dir || 1) * w * r;
    const tvy = Math.cos(ang) * (s.dir || 1) * w * r;
    e.vx = (s.host.vx || 0) + tvx;
    e.vy = (s.host.vy || 0) + tvy;
    e.stab = null;
  }

  /* 稳定轨道积分：角推进 → 两级位置解算（恒星绕恒星再绕黑洞的层级链） */
  function updateStableOrbits() {
    for (const e of entities) {
      if (!e.alive) continue;
      if (e.stabCd > 0) e.stabCd -= DT;
      const s = e.stab;
      if (!s) continue;
      const h = s.host;
      if (!h || !h.alive) { destabilizeStab(e); continue; } /* 宿主死亡/合并：轨道解体 */
      /* 角动量守恒：ω = h / r²，r 随近心角按椭圆方程变化 */
      const r = s.p / (1 + s.e * Math.cos(s.theta));
      s.theta += (s.dir || 1) * (s.h / (r * r)) * DT;
    }
    for (let pass = 0; pass < 2; pass++) {
      for (const e of entities) {
        if (!e.alive || !e.stab) continue;
        const s = e.stab, h = s.host;
        if (!h || !h.alive) continue;
        let hx = h.x, hy = h.y;
        if (h.stab && h._sx !== undefined) { hx = h._sx; hy = h._sy; }
        const r = s.p / (1 + s.e * Math.cos(s.theta));
        const ang = s.theta + s.rot;
        e._sx = hx + Math.cos(ang) * r;
        e._sy = hy + Math.sin(ang) * r;
      }
    }
    for (const e of entities) {
      if (!e.alive || !e.stab || e._sx === undefined) continue;
      e.x = ((e._sx % W) + W) % W;
      e.y = ((e._sy % H) + H) % H;
      e._sx = undefined;
      e._sy = undefined;
    }
  }

  /* 公转中发生碰撞：90% 几率失去稳定轨道 */
  function checkStableOrbitStrikes() {
    stabClock += DT;
    if (stabClock < 0.1) return;
    stabClock = 0;
    for (const e of entities) {
      if (!e.alive || !e.stab) continue;
      const s = e.stab;
      for (const o of entities) {
        if (!o.alive || o === e || o === s.host) continue;
        const dx = wrapDx(o.x - e.x), dy = wrapDy(o.y - e.y);
        const rr = o.radius + e.radius + 2;
        if (dx * dx + dy * dy < rr * rr) {
          if (Math.random() < STAB_LOSE_P) {
            destabilizeStab(e);
            e.grace = 0.4;
          }
          break;
        }
      }
    }
  }

  /* B 只可能被恒星捕获进稳定轨道（黑洞永不给 B 稳定轨道） */
  function updateBStarCapture() {
    bStarClock += DT;
    if (bStarClock < 0.1) return;
    bStarClock = 0;
    for (const e of entities) {
      if (!e.alive || e.type !== 'B' || e.orb || e.stab || e.grace > 0) continue;
      for (const h of entities) {
        if (!h.alive || h.type !== 'C') continue;
        const dx = wrapDx(h.x - e.x), dy = wrapDy(h.y - e.y);
        const d = Math.hypot(dx, dy);
        if (d > STAB_STAR_CAPR || d < h.radius + e.radius + 6) continue;
        const relSp = Math.hypot(e.vx - (h.vx || 0), e.vy - (h.vy || 0));
        if (relSp > C * 0.45) continue;
        if (stabCount(h) >= STAB_MAX_PER_HOST) continue;
        if (Math.random() < STAB_B_STAR_P) {
          captureStableOrbit(h, e, d);
          break;
        }
      }
    }
  }

  /* 恒星俘获：绕黑洞公转 / 绕较重恒星公转（再随宿主绕黑洞，形成层级链） */
  function tryStableCaptureStar(s) {
    if (s.stab || (s.stabCd || 0) > 0 || s.grace > 0) return;
    for (const h of entities) {
      if (!h.alive || h === s) continue;
      const isBH = h.type === 'A', isStar = h.type === 'C';
      if (!isBH && !isStar) continue;
      if (isStar && s.mass > h.mass) continue; /* 只让较轻者绕较重者 */
      if (chainHas(s, h)) continue;
      const dx = wrapDx(h.x - s.x), dy = wrapDy(h.y - s.y);
      const d = Math.hypot(dx, dy);
      const capR = isBH ? (h.captureR || 120) * 0.9 : STAB_STAR_CAPR;
      if (d > capR || d < (h.radius + s.radius + 10)) continue;
      const relSp = Math.hypot(s.vx - (h.vx || 0), s.vy - (h.vy || 0));
      if (relSp > C * (isBH ? 0.5 : 0.35)) continue; /* 相对速度过高无法俘获 */
      if (stabCount(h) >= STAB_MAX_PER_HOST) continue;
      captureStableOrbit(h, s, d);
      s.stabCd = 2;
      break;
    }
  }

  /* ================= 双极喷流事件：生命周期 / 吹走粒子 / 死亡喷流 ================= */
  function hasJetFor(bh) {
    for (const j of jets) if (j.bh === bh) return true;
    return false;
  }

  function spawnJetPair(bh, death) {
    /* 硬性一对一：一颗黑洞同时最多只挂载一组双极喷流 */
    for (const j of jets) if (j.bh === bh) return j;

    const jet = {
      id: nextJetId++,
      bh: bh,
      x: bh.x, y: bh.y,
      driftX: (bh.vx || 0) * 0.2,
      driftY: (bh.vy || 0) * 0.2,
      ang: bh.jetAngle || 0,
      r: Math.max(8, bh.radius),
      curR: Math.max(8, bh.radius),
      L: jetLengthOf(bh),
      stage: 'growing',   // growing(两端同时伸出) -> active(持续) -> fading(逐渐消失)
      t: 0,
      growDur: death ? 1.4 : JET_GROW_DUR,
      holdDur: death ? 6.0 : JET_HOLD_DUR,
      fadeDur: death ? 5.0 : JET_FADE_DUR,
      extend: 0,
      alpha: 0,
      blow: 0,
      death: !!death
    };
    jets.push(jet);
    bh.jetBoost = 1;
    return jet;
  }

  function countNonFadingJets() {
    let n = 0;
    for (const j of jets) if (j.stage !== 'fading') n++;
    return n;
  }

  /* 吹走被喷流覆盖的粒子：沿流束轴向向外吹 + 横向拨开；离喷流源头越近推得越狠 */
  function applyJetBlow(j) {
    if (j.blow <= 0.01) return;
    const Lcur = j.L * j.extend;
    if (Lcur < 4) return;
    const strength = j.blow;
    const rScale = j.curR || j.r;

    /* 喷流威力随黑洞质量增强：质量越大推力越猛 */
    const bhMass = (j.bh && j.bh.mass) || 20;
    const powerMul = Math.min(8, 1 + bhMass * 0.06);

    for (const e of entities) {
      if (!e.alive || e.type === 'A' || e.type === 'D') continue;
      const dx = wrapDx(e.x - j.bh.x);
      const dy = wrapDy(e.y - j.bh.y);
      if (dx * dx + dy * dy < 4) continue;

      for (let p = 0; p < 2; p++) {
        const ang = j.ang + p * Math.PI;
        const ux = Math.cos(ang), uy = Math.sin(ang);
        const s = dx * ux + dy * uy;
        if (s < 2 || s > Lcur) continue;
        const lat = -dx * uy + dy * ux;
        const halfW = (jetEnvelope(s, rScale) * 1.25 + 12) * (1 + Math.min(0.7, bhMass * 0.005));
        const absLat = Math.abs(lat);
        if (absLat >= halfW) continue;

        /* 吹飞事件概率决策：每 100 个覆盖范围内的物质 36 个被吹飞（稳定轨道 B 的必吹规则见下） */
        if (Math.random() > JET_BLOW_P) continue;

        /* 稳定轨道上的粒子 B 一旦被吹飞必然失去稳定轨道（是否被吹飞由上面的 36% 概率决策） */
        if (e.stab && e.type === 'B') {
          destabilizeStab(e);
          e.grace = 0.6;
          const kickS = C * 0.45 * Math.min(1.6, powerMul * 0.5);
          e.vx = ux * kickS + (-uy) * (Math.random() - 0.5) * C * 0.2;
          e.vy = uy * kickS + ux * (Math.random() - 0.5) * C * 0.2;
        }

        /* 喷流把向黑洞公转（吸积盘内）的物质吹飞：解除公转轨道并向外推离 */
        if (e.orb) {
          e.orb = null;
          e.conns.length = 0;
          e.grace = 0.45; /* 短暂脱离保护避免刚被吹飞立刻又被吸回 */
          const kick0 = C * 0.45 * Math.min(1.6, powerMul * 0.5);
          e.vx = ux * kick0 + (-uy) * (Math.random() - 0.5) * C * 0.2;
          e.vy = uy * kick0 + ux * (Math.random() - 0.5) * C * 0.2;
        }

        const near = 1 / (1 + s / 65);
        const latFac = 1 - (absLat / halfW) * 0.5;
        const str = strength * near * latFac;

        const targetV = Math.min(C * 0.92, C * JET_BLOW_RATIO * (0.35 + 0.65 * near) * strength * (0.6 + powerMul * 0.35));
        const vAlong = e.vx * ux + e.vy * uy;
        if (vAlong < targetV) {
          const dv = Math.min(targetV - vAlong, 420 * str * powerMul * DT);
          e.vx += ux * dv;
          e.vy += uy * dv;
        }

        const latDir = lat >= 0 ? 1 : -1;
        const dvLat = (65 * latDir + (Math.random() - 0.5) * 60) * str * Math.sqrt(powerMul) * DT;
        e.vx += (-uy) * dvLat;
        e.vy += ux * dvLat;
      }
    }
  }

  function updateJets() {
    /* 1) 触发条件：不是直接产生。活性黑洞吸积能量池攒满且冷却结束才产生喷流 */
    let activeGroups = countNonFadingJets();
    if (activeGroups < MAX_ACTIVE_JETS) {
      for (const bh of entities) {
        if (!bh.alive || bh.type !== 'A' || bh.inBinary) continue;
        if ((bh.jetCooldown || 0) > 0) continue;
        if ((bh.mass || 0) < MIN_JET_MASS) continue; /* 质量太小不触发喷流 */
        if (hasJetFor(bh)) continue;                 /* 已有一组喷流（含消散中）时不再生成第二组 */
        if ((bh.jetPool || 0) < JET_TRIGGER_POOL) continue;

        bh.jetPool = 0;
        bh.jetCooldown = 5 + Math.random() * 3;
        spawnJetPair(bh, false);
        activeGroups++;
        if (activeGroups >= MAX_ACTIVE_JETS) break;
      }
    }

    /* 2) 生命周期推进（原地压缩写回，零新数组分配） */
    let jw = 0;
    for (let ji = 0; ji < jets.length; ji++) {
      const j = jets[ji];
      /* 存在性检测：所属黑洞不存在（死亡/被合并吸走/已移除）时，喷流立即移除，绝不原地悬空残留 */
      if (!j.bh || j.bh.type !== 'A' || !j.bh.alive || entities.indexOf(j.bh) === -1) continue;

      j.t += DT;
      if (j.stage === 'growing') {
        const u = Math.min(1, j.t / j.growDur);
        j.extend = u * u * (3 - 2 * u);
        j.alpha = Math.min(1, j.t / (j.growDur * 0.3));
        j.blow = j.extend;
        if (u >= 1) { j.stage = 'active'; j.t = 0; j.extend = 1; j.alpha = 1; }
      } else if (j.stage === 'active') {
        j.extend = 1; j.alpha = 1; j.blow = 1;
        if (j.t >= j.holdDur) { j.stage = 'fading'; j.t = 0; }
      } else {
        const u = Math.min(1, j.t / j.fadeDur);
        j.alpha = Math.pow(1 - u, 1.4);
        j.extend = 1 - 0.15 * u;
        j.blow = (1 - u) * (1 - u);
        if (u >= 1) continue;
      }

      if (j.bh && j.bh.alive && j.bh.mass < MIN_JET_MASS) {
        /* 质量小到一定程度：不再有任何喷流动作（停止吹走粒子并转入消散） */
        if (j.stage !== 'fading') { j.stage = 'fading'; j.t = 0; }
        j.blow = 0;
        j.alpha = Math.min(j.alpha, 0.6);
      }

      /* 通过存在性检测后，喷流中心始终与源黑洞中心绑定重合 */
      j.x = j.bh.x; j.y = j.bh.y;
      const targetR = Math.max(6, Math.min(j.r, j.bh.radius));
      j.curR += (targetR - j.curR) * 0.15;

      applyJetBlow(j);
      jets[jw++] = j;
    }
    jets.length = jw;
  }

  /* ================= 双黑洞旋进合并与引力波 ================= */
  function releaseBinary(bn) {
    if (bn.a.alive) bn.a.inBinary = false;
    if (bn.b.alive) bn.b.inBinary = false;
  }

  function detachFromBinary(bh) {
    if (bh.binaryPartner) {
      const p = bh.binaryPartner;
      p.binaryPartner = null;
      p.inBinary = false;
      bh.binaryPartner = null;
    }
    bh.inBinary = false;
  }

  function releaseBinary(bn) {
    detachFromBinary(bn.a);
    detachFromBinary(bn.b);
  }

  /* 轨道轨迹引导（只给有限引导加速度、不锁死位置）：外力更强时可把黑洞拉离轨道 */
  function steerToOrbit(e, tx, ty, vTx, vTy) {
    const ex = wrapDx(tx - e.x), ey = wrapDy(ty - e.y);
    const wantVx = vTx + ex * 4.0, wantVy = vTy + ey * 4.0;
    const dvx = wantVx - e.vx, dvy = wantVy - e.vy;
    const maxDv = 2200 * DT;
    const m = Math.hypot(dvx, dvy);
    if (m > maxDv && m > 0) {
      e.vx += (dvx / m) * maxDv;
      e.vy += (dvy / m) * maxDv;
    } else {
      e.vx += dvx; e.vy += dvy;
    }
  }

  function updateBinaries() {
    /* 1) 特定条件下俘获：距离与束缚能量判据 */
    if (binaries.length < 4) { /* 放宽：最多同时 4 组双黑洞旋进 */
      const cand = _candBHBuf; cand.length = 0;
      for (const e of entities) {
        if (e.alive && e.type === 'A' && !e.inBinary) cand.push(e);
      }
      for (let i = 0; i < cand.length; i++) {
        let matched = false;
        for (let j = i + 1; j < cand.length; j++) {
          const a = cand[i], b = cand[j];
          if (a.inBinary || b.inBinary) continue;
          const dx = wrapDx(b.x - a.x), dy = wrapDy(b.y - a.y);
          const d = Math.hypot(dx, dy);
          if (d < BINARY_MIN_D || d > BINARY_CAPTURE_D) continue;
          if (a.mass > EXPLODE_THRESHOLD * 6 || b.mass > EXPLODE_THRESHOLD * 6) continue; /* 质量上限大幅放宽，巨型黑洞也能相互绕转 */
          /* 概率决策：进入距离窗口的黑洞对 95% 触发相互公转，5% 放走。
             仅保留温和的相对速度 sanity 闸（<0.8c）：600px/s 的双逃逸擦肩飞掠不是"相遇"，
             强征进双星只会横穿全屏并被无关巨黑洞半路吃掉，造成秒级假双星 */
          const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
          const relSp0 = Math.hypot(rvx, rvy);
          if (relSp0 > C * 0.8) continue;
          if (Math.random() > BINARY_FORM_P) continue;

          const cross = dx * rvy - dy * rvx;
          const dir = Math.abs(cross) < 1e-3 ? (Math.random() < 0.5 ? 1 : -1) : (cross > 0 ? 1 : -1);
          const M = a.mass + b.mass;
          /* 入轨圆化：高速冲入对保留径向速度会在 0.2s 内直接撞并，公转来不及展示。
             抹掉径向分量，保留切向（近平直落时补一个基础切速），保证每次都从干净圆轨道起步 */
          {
            const ux0 = dx / d, uy0 = dy / d;
            const tx0 = -uy0, ty0 = ux0;
            let vt = rvx * tx0 + rvy * ty0;
            if (Math.abs(vt) < 30) vt = (Math.random() < 0.5 ? 1 : -1) * 60;
            b.vx = a.vx + tx0 * vt;
            b.vy = a.vy + ty0 * vt;
          }
          a.inBinary = true; b.inBinary = true;
          a.binaryPartner = b; b.binaryPartner = a;
          a.anchorT = 0; b.anchorT = 0; /* 组成双星即重置定住锚点：形成前的滞留计时不得带入公转 */
          a.anchorX = a.x; a.anchorY = a.y; b.anchorX = b.x; b.anchorY = b.y;
          binaries.push({
            a: a, b: b,
            cx: ((a.x + dx * (b.mass / M)) % W + W) % W,
            cy: ((a.y + dy * (b.mass / M)) % H + H) % H,
            ang: Math.atan2(dy, dx), dir: dir,
            rSep: d, ringAcc: 0
          });
          matched = true;
          break;
        }
        if (matched || binaries.length >= 2) break;
      }
    }

    /* 2) 真实天体开普勒-Peters 旋进 + 吞噬轨道物质（原地压缩写回，零新数组分配） */
    let bw = 0;
    for (let bi = 0; bi < binaries.length; bi++) {
      const bin = binaries[bi];
      const a = bin.a, b = bin.b;
      bin.lifeT = (bin.lifeT || 0) + DT;
      if (!a.alive || !b.alive || bin.lifeT > 150) {
        /* 成员被截胡消失或双星超过30秒僵持未合并：解散恢复自由 */
        releaseBinary(bin);
        continue;
      }

      const mA = a.mass, mB = b.mass, M = mA + mB;

      const dxAB = wrapDx(b.x - a.x), dyAB = wrapDy(b.y - a.y);
      bin.cx = ((a.x + dxAB * (mB / M)) % W + W) % W;
      bin.cy = ((a.y + dyAB * (mB / M)) % H + H) % H;

      const mergeR = (a.radius + b.radius) * 0.85;

      /* 旋进收缩：改用近质量无关的恒定收缩率（3px/s）。原 Peters 公式随 m1*m2*M 爆炸式增长，
         重黑洞对会在 1 秒内并合，公转根本来不及展示；恒率下任何质量的黑洞对都能互绕约两分钟，
         只在最末段因开普勒角速度激增形成 chirp 塌缩 */
      const rOld = Math.max(bin.rSep, mergeR);
      const dr = 3.0 * DT;
      const r = Math.max(mergeR, rOld - dr);
      bin.rSep = r;

      /* 开普勒第三定律角速度：ω = √(GM / r^3)，距越近角速度按 r^-3/2 急剧增大；
         切向线速度受 0.7c 相对论速度帽限制 */
      const omegaK = Math.sqrt((KEPLER_GM * M) / Math.pow(Math.max(r, 4), 3));
      const maxW = (C * KEPLER_VMAX_R) / Math.max(r * 0.5, 2);
      const w = Math.min(omegaK, maxW);
      bin.ang += bin.dir * w * DT;

      const r1 = r * (mB / M), r2 = r * (mA / M);
      const ca = Math.cos(bin.ang), sa = Math.sin(bin.ang);
      const txA = ((bin.cx + ca * r1) % W + W) % W;
      const tyA = ((bin.cy + sa * r1) % H + H) % H;
      const txB = ((bin.cx - ca * r2) % W + W) % W;
      const tyB = ((bin.cy - sa * r2) % H + H) % H;

      /* 轨道轨迹引导（有限强度，允许被第三方引力扰动与截胡） */
      const exA = wrapDx(txA - a.x), eyA = wrapDy(tyA - a.y);
      const exB = wrapDx(txB - b.x), eyB = wrapDy(tyB - b.y);
      steerToOrbitFast(a, exA, eyA, -sa * bin.dir * w * r1, ca * bin.dir * w * r1);
      steerToOrbitFast(b, exB, eyB, sa * bin.dir * w * r2, -ca * bin.dir * w * r2);

      /* ===== 吞噬对方轨道上的物质 =====
         统计当前两黑洞吸积盘内粒子数，把公转轨道环带附近的自由物质剥离收入黑洞吸积盘，
         由吸积盘螺旋内落一圈圈落入视界吞噬（黑洞在盘内仍按吸积规则发光、涨能量） */
      let oa = 0, ob = 0;
      for (const q of entities) {
        if (q.alive && q.orb && q.orb.bh === a) oa++;
        else if (q.alive && q.orb && q.orb.bh === b) ob++;
      }
      const capROn = 160 * 1.4; /* 对轨道附近物质的捕获作用距离 */
      for (const e of entities) {
        if (!e.alive || e.type !== 'B' || e.orb) continue;
        const pdx = wrapDx(e.x - bin.cx), pdy = wrapDy(e.y - bin.cy);
        const dOrb = Math.hypot(pdx, pdy);
        /* 处于彼此公转轨道环带附近，或位于两颗黑洞之一的轨道吸积范围内 */
        const onRing = Math.abs(dOrb - r1) < 26 || Math.abs(dOrb - r2) < 26;
        const dA = Math.hypot(wrapDx(a.x - e.x), wrapDy(a.y - e.y));
        const dB = Math.hypot(wrapDx(b.x - e.x), wrapDy(b.y - e.y));
        const nearBH = Math.min(dA, dB) < Math.max(a.captureR, b.captureR) * 0.9;
        if (!onRing && !nearBH) continue;

        /* 归距离最近的绕行黑洞吸积（对高速掠过轨道物质也放宽捕获） */
        const target = dA <= dB ? a : b;
        const dTarget = dA <= dB ? dA : dB;
        const occ = target === a ? oa : ob;
        if (occ >= 45) continue;
        if (dTarget > Math.max(a.captureR, b.captureR) * 1.3 && !onRing) continue;

        const added = captureIntoDisk(target, e, Math.max(dTarget, target.radius + 18));
        if (target === a) oa += added; else ob += added;
      }

      /* 引力波物理推力（不绘制视觉特效，但对周围粒子的引力扰动仍保留） */
      for (const e of entities) {
        if (!e.alive || e.type === 'A' || e.type === 'D' || e.orb) continue;
        const pdx = wrapDx(e.x - bin.cx), pdy = wrapDy(e.y - bin.cy);
        const dw2 = pdx * pdx + pdy * pdy;
        if (dw2 < 196 || dw2 > 90000) continue;
        const dw = Math.sqrt(dw2);
        if (e.vx * e.vx + e.vy * e.vy > (C * 0.8) * (C * 0.8)) continue;
        const amp = (110 * (Math.sqrt(mA * mB) / 25)) / (1 + dw / 70);
        const ph = Math.cos(2 * bin.ang - dw * 0.03);
        e.vx += (pdx / dw) * amp * ph * DT;
        e.vy += (pdy / dw) * amp * ph * DT;
      }

      /* 引力波发射频率与轨道频率同步（每公转半圈一道）：靠得越近转得越快，波前也越密 */
      bin.ringAcc = (bin.ringAcc || 0) + w * DT;
      if (bin.ringAcc >= Math.PI) {
        bin.ringAcc -= Math.PI;
        if (gwRings.length < 40) {
          gwRings.push({
            x: bin.cx, y: bin.cy, r: Math.max(14, r * 0.35),
            v: GW_RING_SPEED, amp: 1, life: 0, maxLife: 2.6, kind: 'wave'
          });
        }
      }

      /* 最终合并：轨道塌缩至接触或实际距离已达并合尺度 */
      const actualD = Math.hypot(wrapDx(b.x - a.x), wrapDy(b.y - a.y));
      if (actualD <= Math.max(mergeR, (a.radius + b.radius) * 1.05)) {
        const totalM = mA + mB;
        a.vx = (a.vx * mA + b.vx * mB) / totalM + (Math.random() - 0.5) * C * 0.2;
        a.vy = (a.vy * mA + b.vy * mB) / totalM + (Math.random() - 0.5) * C * 0.2;
        a.x = bin.cx; a.y = bin.cy;
        a.mass = totalM;
        a.radius = bhRadiusForMass(a.mass);
        a.glow = Math.min(1, (a.glow || 0) + 0.6);
        detachFromBinary(a);
        detachFromBinary(b);
        b.alive = false;

        /* 合并冲击波（只物理推开粒子，不绘制圆环特效） */
        if (gwRings.length < 40) {
          gwRings.push({
            x: a.x, y: a.y, r: a.radius, v: GW_RING_SPEED * 1.35,
            amp: 2.6, life: 0, maxLife: 2.0, kind: 'burst'
          });
        }
        continue;
      }

      binaries[bw++] = bin;
    }
    binaries.length = bw;
  }

  /* 高速旋进用的紧凑引导：由目标偏差与目标切向速度计算有限加速度 */
  function steerToOrbitFast(e, ex, ey, vTx, vTy) {
    const wantVx = vTx + ex * 6, wantVy = vTy + ey * 6;
    const dvx = wantVx - e.vx, dvy = wantVy - e.vy;
    const maxDv = 3000 * DT;
    const m = Math.sqrt(dvx * dvx + dvy * dvy);
    if (m > maxDv && m > 0) {
      e.vx += (dvx / m) * maxDv;
      e.vy += (dvy / m) * maxDv;
    } else {
      e.vx += dvx; e.vy += dvy;
    }
  }

  /* 引力波环推进：扩散过程中波前扫过的粒子受到径向推力 */
  function updateGWRings() {
    let gw = 0;
    for (let gi = 0; gi < gwRings.length; gi++) {
      const ring = gwRings[gi];
      ring.life += DT;
      ring.r += ring.v * DT;
      if (ring.life >= ring.maxLife) continue;

      const fade = 1 - ring.life / ring.maxLife;
      const band = ring.kind === 'burst' ? 30 : 18;
      const acc0 = 540 * ring.amp * fade;

      for (const e of entities) {
        if (!e.alive || e.type === 'A' || e.orb) continue;
        const dx = wrapDx(e.x - ring.x), dy = wrapDy(e.y - ring.y);
        const outer = ring.r + band;
        if (dx > outer || dx < -outer || dy > outer || dy < -outer) continue;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < 1) continue;
        const off = d - ring.r;
        if (off >= band || off <= -band) continue;
        if (e.vx * e.vx + e.vy * e.vy > (C * 0.85) * (C * 0.85)) continue;

        const acc = acc0 * (1 - off / band);
        e.vx += (dx / d) * acc * DT;
        e.vy += (dy / d) * acc * DT;
      }
      gwRings[gw++] = ring;
    }
    gwRings.length = gw;
  }

  /* 尚未达到阈值的活性黑洞，吸引并吞噬正在蒸发衰亡的死亡黑洞 */
  /* ================= 双极螺旋喷流（参考包络模型移植） ================= */
  const JET_ROOT_GAP = 4;
  const JET_CFG = {
    arcLen: 5, neckLen: 9, transLen: 125,
    portR_ratio: 0.30, D_NECK_ratio: 0.20, dFast_ratio: 0.60,
    farLen: 60, decayP: 0.22,
    wavelength: 105,          // 螺旋波长 λ（世界像素）
    phaseSpeed: 4.2,          // 行波相位速度 rad/s：theta = OMEGA*s - phaseSpeed*t + ph
    strands: 6,               // 曲线股数
    particlesPerStrand: 15,   // 每股流动光点数
    flowSpeed: 95             // 光点轴向流动速度 px/s
  };
  const JET_OMEGA = (Math.PI * 2) / JET_CFG.wavelength;
  const JET_S1 = JET_CFG.arcLen + JET_CFG.neckLen;
  const JET_S2 = JET_S1 + JET_CFG.transLen;
  const JET_S_ROOT = [];
  for (let i = 0; i <= 64; i++) JET_S_ROOT.push((JET_S2 * i) / 64);

  /* 按需求：喷流线条上不绘制装饰光点 */

  /* 四段连续包络 w(s)：根部圆弧开口 → 细颈三次缓扩 → 过渡平滑扩张 → 远段幂律 s^p 缓扩 */
  function jetEnvelope(s, r) {
    const c = JET_CFG;
    const portR = c.portR_ratio * r;
    const dNeck = c.D_NECK_ratio * r;
    const dFast = c.dFast_ratio * r;

    if (s <= c.arcLen) {
      const u = s / c.arcLen;
      return portR * Math.sqrt(Math.max(0, 1 - (1 - u) * (1 - u)));
    }
    if (s <= JET_S1) {
      const u = (s - c.arcLen) / c.neckLen;
      return portR + dNeck * u * u * u;
    }
    if (s <= JET_S2) {
      const u = (s - JET_S1) / c.transLen;
      const f = 0.5 * (3 * u * u - u * u * u);
      return portR + dNeck + dFast * f;
    }
    const w2 = portR + dNeck + dFast;
    const kPeak = (1.5 * dFast) / c.transLen;
    const p = c.decayP;
    const xi = (s - JET_S2) / c.farLen;
    return w2 + (kPeak * c.farLen / p) * (Math.pow(1 + xi, p) - 1);
  }

  function jetLengthOf(bh) {
    return 380 + Math.min(260, bh.mass * 3);
  }

  /* 绘制双极螺旋流束（纯曲线束，无装饰点；按 extend 两端同时伸出，alpha 逐渐变淡） */
  function drawBlackholeJets(time) {
    const c = JET_CFG;

    for (const j of jets) {
      /* 渲染层二次存在性检测：无源黑洞或已不在实体列表中的，一律不绘制 */
      if (!j.bh || j.bh.type !== 'A' || !j.bh.alive || entities.indexOf(j.bh) === -1) continue;
      /* 坍缩阶段（终局动画期间）停止播放该黑洞的喷流动画 */
      if (finalState && finalState.bh === j.bh && finalState.phase !== 'gather') continue;
      if (j.alpha <= 0.01 || j.extend <= 0.001) continue;

      /* 实时读取源黑洞当前位置作为喷流中心（杜绝帧内黑洞被移动后中心错位） */
      const jx = j.bh.x, jy = j.bh.y;

      const r = j.curR || j.r;
      const Lcur = j.L * j.extend;
      const yOff = r + JET_ROOT_GAP;
      const lineAlpha = Math.min(0.62, 0.46 * j.alpha);
      const lineW = 0.8 + 0.4 * j.alpha;

      for (const dir of [-1, 1]) {
        const ang = j.ang + (dir > 0 ? 0 : Math.PI);
        const axX = Math.cos(ang), axY = Math.sin(ang);
        const pxX = -axY, pxY = axX;

        const x0 = jx + axX * yOff, y0 = jy + axY * yOff;
        const x1 = jx + axX * (yOff + Lcur), y1 = jy + axY * (yOff + Lcur);
        const grad = ctx.createLinearGradient(x0, y0, x1, y1);
        grad.addColorStop(0, 'rgba(26,115,201,' + lineAlpha.toFixed(3) + ')');
        grad.addColorStop(0.55, 'rgba(26,115,201,' + (lineAlpha * 0.85).toFixed(3) + ')');
        grad.addColorStop(1, 'rgba(26,115,201,0)');

        /* 根部两侧包络外轮廓弧（长度不超过当前伸出的长度） */
        const rootMax = Math.min(JET_S1, Lcur);
        ctx.beginPath();
        for (const side of [-1, 1]) {
          for (let i = 0; i <= 14; i++) {
            const s = (rootMax * i) / 14;
            const lat = side * jetEnvelope(s, r);
            const wx = jx + axX * (yOff + s) + pxX * lat;
            const wy = jy + axY * (yOff + s) + pxY * lat;
            if (i === 0) ctx.moveTo(wx, wy); else ctx.lineTo(wx, wy);
          }
        }
        ctx.strokeStyle = 'rgba(43,95,158,' + Math.min(0.8, 0.62 * j.alpha).toFixed(3) + ')';
        ctx.lineWidth = lineW;
        ctx.lineCap = 'round';
        ctx.stroke();

        /* 螺旋股曲线束 */
        ctx.strokeStyle = grad;
        ctx.lineWidth = lineW;
        ctx.lineJoin = 'round';
        for (let k = 0; k < c.strands; k++) {
          const ph = (k * Math.PI * 2) / c.strands;
          ctx.beginPath();
          let started = false;
          for (let i = 0; i <= 64; i++) {
            const s = JET_S_ROOT[i];
            if (s > Lcur) break;
            const lat = jetEnvelope(s, r) * Math.cos(JET_OMEGA * s - time * c.phaseSpeed + ph);
            const wx = jx + axX * (yOff + s) + pxX * lat;
            const wy = jy + axY * (yOff + s) + pxY * lat;
            if (!started) { ctx.moveTo(wx, wy); started = true; }
            else ctx.lineTo(wx, wy);
          }
          /* 精确连到当前伸出的端点 */
          if (Lcur <= JET_S2) {
            const lat = jetEnvelope(Lcur, r) * Math.cos(JET_OMEGA * Lcur - time * c.phaseSpeed + ph);
            const wx = jx + axX * (yOff + Lcur) + pxX * lat;
            const wy = jy + axY * (yOff + Lcur) + pxY * lat;
            if (!started) ctx.moveTo(wx, wy); else ctx.lineTo(wx, wy);
          } else {
            for (let i = 1; i <= 110; i++) {
              const s = JET_S2 + ((Lcur - JET_S2) * i) / 110;
              const lat = jetEnvelope(s, r) * Math.cos(JET_OMEGA * s - time * c.phaseSpeed + ph);
              const wx = jx + axX * (yOff + s) + pxX * lat;
              const wy = jy + axY * (yOff + s) + pxY * lat;
              ctx.lineTo(wx, wy);
            }
          }
          ctx.stroke();
        }
      }
    }
  }

  /* ================= 渲染 ================= */
  /* 黑洞图层渲染函数：单独在全部粒子之后调用，保证黑洞始终覆盖在最上层 */
  function renderBlackholeEntity(e) {
    const near = 0;

        const r = e.radius;

        if ((e.glow || 0) > 0.02) {
          const gl = e.glow;
          const gr = r * 6 + gl * 55;
          const gg = ctx.createRadialGradient(e.x, e.y, r, e.x, e.y, gr);
          gg.addColorStop(0, 'rgba(255,175,85,' + (0.30 * gl).toFixed(3) + ')');
          gg.addColorStop(0.5, 'rgba(255,150,100,' + (0.12 * gl).toFixed(3) + ')');
          gg.addColorStop(1, 'rgba(255,150,100,0)');
          ctx.fillStyle = gg;
          ctx.beginPath();
          ctx.arc(e.x, e.y, gr, 0, Math.PI * 2);
          ctx.fill();
        }

        const g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, r * 4.5);
        g.addColorStop(0,    'rgba(120,105,240,0.30)');
        g.addColorStop(0.45, 'rgba(120,105,240,0.10)');
        g.addColorStop(1,    'rgba(120,105,240,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(e.x, e.y, r * 4.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.beginPath();
        ctx.arc(e.x, e.y, r, 0, Math.PI * 2);
        ctx.fillStyle = '#14142a';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(e.x, e.y, r + 2, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(107,92,240,0.90)';
        ctx.lineWidth = 2;
        ctx.stroke();

        /* 质量环：普通黑洞按当前规模显示；终极黑洞显示金色冲刺进度 */
        const progress = Math.min(1, e.mass / (RADIATE_THRESHOLD * 3));
        ctx.beginPath();
        ctx.arc(e.x, e.y, r + 8,
                -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
        ctx.strokeStyle = e.mass > RADIATE_THRESHOLD ? 'rgba(255,150,60,0.85)' : 'rgba(220,80,140,0.85)';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        /* 吸积盘旋转光环 */
        const rot = performance.now() * 0.0012;
        ctx.beginPath();
        ctx.arc(e.x, e.y, r + 15, rot, rot + Math.PI * 1.15);
        ctx.strokeStyle = 'rgba(107,92,240,0.32)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(e.x, e.y, r + 19, rot + Math.PI, rot + Math.PI * 2.1);
        ctx.strokeStyle = 'rgba(107,92,240,0.18)';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        if (near > 0.05) {
          ctx.beginPath();
          ctx.arc(e.x, e.y, r + 24, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(120,100,240,' + (near * 0.45).toFixed(3) + ')';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

  }

  function render() {
    applyForces();
    mergeBlackholes();
    updateBHOverlapMerge();
    integrate();
    updateDisk();
    updateStableOrbits();
    updateJets();
    updateBinaries();
    updateGWRings();

    checkSpeedExplosions();
    /* B 粒子碰撞检测限制为 10Hz（每 0.1s 一次）；黑洞吞噬/捕获/合并每帧满速处理不受限 */
    collisionClock += DT;
    if (collisionClock >= 0.1) {
      collisionClock -= 0.1;
      if (collisionClock < 0) collisionClock = 0;
      checkCollisions();
    }
    updateStars();
    updateEqualMassOrbits();
    cleanup();
    maintainUniverse();
    updateCosmicEvolution();
    updateVirtualParticles();
    checkVirtualCollisions();
    checkStableOrbitStrikes();
    updateBStarCapture();
    updateCellCollapse();
    updateFinalEvent();
    clampAllSpeeds();
    /* 帧末一致化：先剔除源黑洞已不存在的喷流，再保证低质量黑洞的喷流吹拂力为 0 */
    { let jw2 = 0; for (let ji = 0; ji < jets.length; ji++) { const j = jets[ji];
        if (j.bh && j.bh.alive && j.bh.type === 'A') jets[jw2++] = j; } jets.length = jw2; }
    for (const j of jets) {
      if (j.bh && j.bh.alive && j.bh.mass < MIN_JET_MASS) {
        j.blow = 0;
        if (j.stage !== 'fading') { j.stage = 'fading'; j.t = 0; }
      }
    }
    updateEffects();

    frameCount++;
    if (frameCount % 5 === 0) buildConnections();

    ctx.clearRect(0, 0, W, H);

    const bgG = ctx.createRadialGradient(
      W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.75
    );
    bgG.addColorStop(0, '#f9fcff');
    bgG.addColorStop(0.6, '#eef4fb');
    bgG.addColorStop(1, '#e3ecf7');
    ctx.fillStyle = bgG;
    ctx.fillRect(0, 0, W, H);


    /* 吸积盘背景光晕 */
    for (const e of entities) {
      if (!e.alive || e.type !== 'A') continue;
      const R = e.captureR || 120;
      const dg = ctx.createRadialGradient(e.x, e.y, e.radius, e.x, e.y, R);
      dg.addColorStop(0, 'rgba(255,165,85,0.13)');
      dg.addColorStop(0.45, 'rgba(215,135,150,0.06)');
      dg.addColorStop(1, 'rgba(215,135,150,0)');
      ctx.fillStyle = dg;
      ctx.beginPath();
      ctx.arc(e.x, e.y, R, 0, Math.PI * 2);
      ctx.fill();
    }


    /* 黑洞双极螺旋喷流束（位于实体下层） */
    drawBlackholeJets(performance.now() * 0.001);

    /* 实体 */
    for (const e of entities) {
      if (!e.alive) continue;

      const near = 0;

      if (e.type === 'B') {
        if (e.degenerate) {
          ctx.beginPath();
          ctx.arc(e.x, e.y, e.radius * 2.8, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(180,235,255,0.22)';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(e.x, e.y, e.radius, 0, Math.PI * 2);
          ctx.fillStyle = '#e8fbff';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(e.x, e.y, e.radius + 3, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(90,190,230,0.75)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          continue;
        }
        if (e.orb) {
          const orb = e.orb, bh = orb.bh;
          const r = e.radius;
          const range = Math.max(20, (bh.captureR || 120) - bh.radius);
          const heat = Math.max(0, Math.min(1, 1 - (orb.r - bh.radius) / range));
          const spin = bh.spin || 1;

          /* 沿轨道的弧形拖尾 */
          const w = orbitOmega(bh, Math.max(orb.r, 2));
          const span = Math.min(1.1, w * 0.085);
          ctx.beginPath();
          ctx.arc(bh.x, bh.y, orb.r,
                  orb.theta - spin * span, orb.theta, spin < 0);
          ctx.strokeStyle = PAL_ORB_TRAIL[Math.min(16, (heat * 16 + 0.5) | 0)];
          ctx.lineWidth = 1.1;
          ctx.stroke();

          /* 查表取预计算的发热颜色，零字符串分配 */
          const hi = Math.min(16, (heat * 16 + 0.5) | 0);
          const pi = e.state === 'small' ? 0 : (e.state === 'medium' ? 1 : 2);
          if (heat > 0.4) {
            ctx.beginPath();
            ctx.arc(e.x, e.y, r * (2.2 + heat * 1.6), 0, Math.PI * 2);
            ctx.fillStyle = PAL_ORB_GLOW[hi];
            ctx.fill();
          }

          ctx.beginPath();
          ctx.arc(e.x, e.y, r * (0.85 + heat * 0.45), 0, Math.PI * 2);
          ctx.fillStyle = PAL_ORB_CORE[pi][hi];
          ctx.fill();
          continue;
        }

        const r = e.radius;
        const ni = Math.min(10, (near * 10 + 0.5) | 0);
        const pi = e.state === 'small' ? 0 : (e.state === 'medium' ? 1 : 2);

        ctx.beginPath();
        ctx.arc(e.x, e.y, r * 2.1, 0, Math.PI * 2);
        ctx.fillStyle = PAL_B_GLOW[pi][ni];
        ctx.fill();

        ctx.beginPath();
        ctx.arc(e.x, e.y, r + near * 0.8, 0, Math.PI * 2);
        ctx.fillStyle = PAL_B_CORE[pi][ni];
        ctx.fill();

        if (near > 0.05) {
          ctx.beginPath();
          ctx.arc(e.x, e.y, r + 5, 0, Math.PI * 2);
          ctx.strokeStyle = PAL_B_RING[ni];
          ctx.lineWidth = 1;
          ctx.stroke();
        }

      } else if (e.type === 'C') {
        const si = spectralIndexFor(e.mass);
        const sr = e.radius;

        ctx.beginPath();
        ctx.arc(e.x, e.y, sr * (2.3 + near * 0.6), 0, Math.PI * 2);
        ctx.fillStyle = SPECTRAL_GLOW[si];
        ctx.fill();

        ctx.beginPath();
        ctx.arc(e.x, e.y, sr + near * 0.6, 0, Math.PI * 2);
        ctx.fillStyle = SPECTRAL_CORE[si];
        ctx.fill();

        ctx.beginPath();
        ctx.arc(e.x, e.y, sr + 3, 0, Math.PI * 2);
        ctx.strokeStyle = SPECTRAL_RING[si];
        ctx.lineWidth = 1.2;
        ctx.stroke();

      } else if (e.type === 'D') {
        /* 虚粒子 D：2pix 核心，寿命尾段淡出 */
        const da = Math.max(0, Math.min(1, e.life / 0.5));
        ctx.beginPath();
        ctx.arc(e.x, e.y, 2.4, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(120,215,255,' + (0.30 * da).toFixed(3) + ')';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(e.x, e.y, 1, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(205,248,255,' + (0.9 * da).toFixed(3) + ')';
        ctx.fill();
      }
    }

    /* 黑洞图层最上覆盖：所有粒子绘制完毕后再画黑洞，盖住重叠粒子 */
    for (const e of entities) {
      if (e.alive && e.type === 'A' &&
          !(finalState && finalState.bh === e && finalState.phase !== 'gather')) {
        renderBlackholeEntity(e);
      }
    }

    /* 终局动画：白环坍缩(0-1.6s) → 四棱星(1.6-2.4s) → 星缩小(2.4-2.6s) → 蓝环膨胀(2.6-3.0s) */
    if (finalState && finalState.phase !== 'gather') {
      const fsx = finalState;
      const bx = fsx.bh.x, by = fsx.bh.y;
      if (fsx.phase === 'collapse') {
        const u = Math.min(1, fsx.t / FINAL_COLLAPSE_DUR);
        const e2 = u * u * (3 - 2 * u);
        drawEventRing(bx, by, Math.max(1, fsx.ballR0 * (1 - e2)), '255,255,255', u); /* 白色坍缩环 */
      } else if (fsx.phase === 'star') {
        const u = Math.min(1, fsx.t / FINAL_STAR_DUR);
        const e2 = u * u * (3 - 2 * u);
        drawFinalSparkle(bx, by, 12 + 96 * e2, Math.min(1, u * 2.2), fsx.t * 2.2);
      } else if (fsx.phase === 'starshrink') {
        const u = Math.min(1, fsx.t / FINAL_STARSHRINK_DUR);
        drawFinalSparkle(bx, by, 108 * (1 - u * u), 1 - u, fsx.t * 2.2);
      } else if (fsx.phase === 'expand') {
        const u = Math.min(1, fsx.t / FINAL_EXPAND_DUR);
        const e2 = u * u * (3 - 2 * u);
        drawEventRing(bx, by, Math.max(1, fsx.ballR0 * e2), '80,160,255', u); /* 蓝色膨胀环：坍缩的反向播放 */
      }
    }

    /* 事件特效：吸积光环 / 喷流光束 / 坍缩新星环 */
    for (const f of effects) {
      const t = 1 - f.life / f.max;
      if (f.type === 'ring') {
        const rr = f.r0 + (f.r1 - f.r0) * t;
        ctx.beginPath();
        ctx.arc(f.x, f.y, rr, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(' + f.col + ',' + ((1 - t) * 0.55).toFixed(3) + ')';
        ctx.lineWidth = 2 * (1 - t) + 0.5;
        ctx.stroke();
      }
    }

  }

  /* ================= CodeChat 欢迎页生命周期 ================= */
  let running = false;
  let rafId = 0;
  function loop() {
    if (!running) return;
    render();
    rafId = requestAnimationFrame(loop);
  }
  function start() {
    if (running) return;
    running = true;
    resize();
    rafId = requestAnimationFrame(loop);
  }
  function stop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }
  window.addEventListener('resize', function () { if (running) resize(); });
  return { start: start, stop: stop, resize: resize };

})();
}
