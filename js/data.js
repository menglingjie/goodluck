/* ============================================================
 * 星愿物语 · 游戏配置
 * ------------------------------------------------------------
 * 想改任务、活动时间、卡池或卡牌？直接编辑这个文件保存即可。
 * 详细说明见 README.md
 * ============================================================ */
window.GAME_DATA = {
  version: 1,
  title: '星愿物语',
  subtitle: 'GOOD LUCK · 星海祈愿',

  /* ---------------- 祈愿规则 ---------------- */
  gacha: {
    costPerPull: 160,            // 每抽消耗原石
    startPrimogems: 1600,        // 初始赠送原石（刚好十连）
    resetHour: 4,                // 每日刷新时间：凌晨 4 点
    featuredFiveChance: 0.5,     // 5★ 抽到 UP 的概率（歪了下次必中）
    featuredFourChance: 0.5,     // 4★ 抽到 UP 的概率
    firstPullFeaturedFive: true, // 新手祝福：第一次祈愿必得当期 UP 5★
    dupStarlight: { 5: 10, 4: 2, 3: 0 }, // 重复卡牌转化的星辉
    starlightToPrimogems: 16,    // 1 星辉可兑换 16 原石
    skillWishRewards: { 5: 160, 4: 80, 3: 0 }, // 卡牌技能星愿的默认原石奖励（4★ / 5★ 可发动，3★ 不可发动）
    skillWishCoins: { 5: 30000, 4: 3000, 3: 0 }, // 卡牌「奖励星愿币」默认值（每张卡可在运维端单独设置）
    synthesis: { copiesRequired: 6, fullMultiplier: 10 }, // 6 张同卡合成 1 张满命卡；满命发动技能奖励 = 基础奖励 × 配置倍率
    five: { baseRate: 0.006, softPityStart: 74, softPityStep: 0.06, hardPity: 90 },
    four: { baseRate: 0.051, softPityStart: 9, softPityStep: 0.51, hardPity: 10 },
  },

  /* ---------------- 当期祈愿卡池 ---------------- */
  banner: {
    id: 'winter-frost',
    name: '冬日星霜',
    tag: '限定祈愿',
    subtitle: '5★ 霜华 概率 UP',
    featuredFive: ['shuanghua'],
    featuredFour: ['dad', 'mom', 'cat'],
  },

  /* ---------------- 卡牌图鉴 ----------------
   * rarity: 3 / 4 / 5
   * element: 火 水 风 雷 草 冰 岩
   * image: 卡面图片路径（留空则显示 emoji 卡面）
   * emoji: 默认卡面表情（也会作为图片加载失败时的兜底）
   * 家长可以把自己的照片/孩子的画拍下来，在游戏里点开卡片上传替换卡面。
   */
  cards: [
    // ===== 5★ 原创角色（山珍海味 AI 生成立绘，之后可换成孩子自己的画） =====
    {
      id: 'shuanghua', name: '霜华', title: '凛冬的咏叹', rarity: 5, wishCoins: 30000, element: '冰', type: '角色',
      emoji: '❄️', image: 'images/cards/shuanghua.svg',
      quote: '雪落无声，但约定一定会被记住。',
      skill: '霜华之愿', skillDesc: '初雪降临的夜晚，会为真诚的愿望带来一颗最亮的星。',
      wish: '愿每一个真诚的愿望，都能被星光温柔回应。', wishReward: 160,
    },
    {
      id: 'yanli', name: '焰璃', title: '灯火的祝词', rarity: 5, wishCoins: 30000, element: '火', type: '角色',
      emoji: '🔥', image: 'images/cards/yanli.svg',
      quote: '把愿望写在灯笼上，它就会飞到星星那里去！',
      skill: '流火灯笼', skillDesc: '点亮一盏小灯笼，再黑的夜晚也会变得暖洋洋。',
      wish: '愿黑夜里的每一盏小灯笼，都能照亮回家的路。', wishReward: 160,
    },
    {
      id: 'lanxi', name: '澜汐', title: '潮汐的耳语', rarity: 5, wishCoins: 30000, element: '水', type: '角色',
      emoji: '🌊', image: 'images/cards/lanxi.svg',
      quote: '大海不会忘记每一个认真许下的心愿。',
      skill: '潮汐回响', skillDesc: '听，浪花正把悄悄话送到岸边。',
      wish: '愿每一句悄悄话，都能被大海温柔记住。', wishReward: 160,
    },
    {
      id: 'lange', name: '岚歌', title: '逐风的旅人', rarity: 5, wishCoins: 30000, element: '风', type: '角色',
      emoji: '🍃', image: 'images/cards/lange.svg',
      quote: '风没有方向，所以哪里都可以去！',
      skill: '纸鸢逐风', skillDesc: '乘着风，把烦恼都放到天上去。',
      wish: '愿所有烦恼都乘着风飞走，只留下轻松和快乐。', wishReward: 160,
    },
    {
      id: 'tingyu', name: '霆羽', title: '惊雷的羽翼', rarity: 5, wishCoins: 30000, element: '雷', type: '角色',
      emoji: '⚡', image: 'images/cards/tingyu.svg',
      quote: '别眨眼，闪电可比你跑得快。',
      skill: '雷羽疾闪', skillDesc: '雷鸟掠过的地方，乌云都会乖乖让路。',
      wish: '愿乌云快快散去，前方的路一片晴朗。', wishReward: 160,
    },

    // ===== 4★ 家人与伙伴（默认 emoji，可上传照片换成专属卡面） =====
    {
      id: 'dad', name: '爸爸', title: '全能的靠山', rarity: 4, wishCoins: 3000, element: '岩', type: '家人',
      emoji: '👨', image: '',
      quote: '有事就找爸爸，爸爸什么都会修！',
      skill: '坚实护盾', skillDesc: '周末带你去吃好吃的，风雨无阻。',
      wish: '愿周末的餐桌上，总有一家人开心的笑声。', wishReward: 80,
    },
    {
      id: 'mom', name: '妈妈', title: '温柔的魔法师', rarity: 4, wishCoins: 3000, element: '草', type: '家人',
      emoji: '👩', image: '',
      quote: '妈妈的怀抱是世界上最温暖的地方。',
      skill: '暖心料理', skillDesc: '一碗热汤，治愈所有不开心。',
      wish: '愿一碗热汤，能治愈所有的不开心。', wishReward: 80,
    },
    {
      id: 'cat', name: '猫咪', title: '毛茸茸的监督员', rarity: 4, wishCoins: 3000, element: '冰', type: '伙伴',
      emoji: '🐱', image: '',
      quote: '喵～（翻译：该给我开罐头啦。）',
      skill: '呼噜呼噜', skillDesc: '在你写作业时，安静地趴在桌角陪着你。',
      wish: '愿写作业的夜晚，都有毛茸茸的陪伴。', wishReward: 80,
    },
    {
      id: 'grandpa', name: '爷爷', title: '故事收藏家', rarity: 4, wishCoins: 3000, element: '雷', type: '家人',
      emoji: '👴', image: '',
      quote: '从前啊，有一片会发光的海……',
      skill: '陈年故事', skillDesc: '每个故事里，都藏着一个小小的道理。',
      wish: '愿每一个故事，都能陪你慢慢长大。', wishReward: 80,
    },
    {
      id: 'friend', name: '好朋友', title: '并肩的伙伴', rarity: 4, wishCoins: 3000, element: '水', type: '伙伴',
      emoji: '🧒', image: '',
      quote: '放学一起走，秘密只告诉你！',
      skill: '心有灵犀', skillDesc: '一个眼神，就懂对方在想什么。',
      wish: '愿你和好朋友永远心有灵犀，一起分享小秘密。', wishReward: 80,
    },
    {
      id: 'hamster', name: '小仓鼠', title: '囤囤小能手', rarity: 4, wishCoins: 3000, element: '风', type: '伙伴',
      emoji: '🐹', image: '',
      quote: '腮帮子鼓鼓的，里面全是好吃的。',
      skill: '腮帮子仓库', skillDesc: '把快乐和瓜子都藏进口袋里。',
      wish: '愿你的口袋里，永远装满快乐和好吃的。', wishReward: 80,
    },

    // ===== 3★ 旅途小物 =====
    {
      id: 'icecream', name: '冰淇淋', title: '夏日之星', rarity: 3, wishCoins: 0, element: '冰', type: '小物',
      emoji: '🍦', image: '', quote: '第一口最甜！', skill: '甜滋滋', skillDesc: '夏天和冬天的好朋友。',
    },
    {
      id: 'kite', name: '风筝', title: '云端的信使', rarity: 3, wishCoins: 0, element: '风', type: '小物',
      emoji: '🪁', image: '', quote: '飞呀飞，飞到云朵上去。', skill: '乘风', skillDesc: '周末去公园放风筝吧。',
    },
    {
      id: 'storybook', name: '故事书', title: '新世界的门', rarity: 3, wishCoins: 0, element: '草', type: '小物',
      emoji: '📚', image: '', quote: '每一页都藏着一个新世界。', skill: '阅读时光', skillDesc: '每天读 30 分钟，就能遇见更多故事。',
    },
    {
      id: 'blocks', name: '积木', title: '小小建筑师', rarity: 3, wishCoins: 0, element: '岩', type: '小物',
      emoji: '🧱', image: '', quote: '搭一座属于自己的城堡。', skill: '层层叠叠', skillDesc: '一块一块，搭出天马行空的世界。',
    },
    {
      id: 'nightlight', name: '小夜灯', title: '驱散黑暗的光', rarity: 3, wishCoins: 0, element: '雷', type: '小物',
      emoji: '🏮', image: '', quote: '夜里有它，就不怕黑啦。', skill: '暖光', skillDesc: '小小一盏灯，陪你安心入睡。',
    },
    {
      id: 'paintbrush', name: '画笔', title: '色彩的魔法棒', rarity: 3, wishCoins: 0, element: '水', type: '小物',
      emoji: '🖌️', image: '', quote: '把心里的颜色画出来。', skill: '灵感一挥', skillDesc: '画出只属于你的星空。',
    },
    {
      id: 'sticker', name: '星星贴纸', title: '闪闪的奖励', rarity: 3, wishCoins: 0, element: '火', type: '小物',
      emoji: '⭐', image: '', quote: '集满一整页，会有好事发生。', skill: '亮晶晶', skillDesc: '贴在作业本上，今天也很棒。',
    },
    {
      id: 'plush', name: '毛绒玩偶', title: '枕边的守护者', rarity: 3, wishCoins: 0, element: '草', type: '小物',
      emoji: '🧸', image: '', quote: '抱着它就能安心入睡。', skill: '软绵绵', skillDesc: '所有秘密都可以讲给它听。',
    },
  ],

  /* ---------------- 连签奖励 ----------------
   * 第 1 天签到领取 initialReward；之后每天按指数增长，第 rampDays 天达到 maxReward，
   * 之后单日奖励保持不超过 maxReward。每日增长倍率 = (maxReward / initialReward) ^ (1 / (rampDays - 1))。
   * 中断后未补签则重新从 initialReward 开始。三项都可在运维端「任务与活动」里修改。
   */
  checkin: {
    enabled: true,
    initialReward: 160,
    maxReward: 1600,
    rampDays: 10,
  },

  /* ---------------- 每日委托任务 ----------------
   * reward: 基础原石奖励；周末双倍活动期间翻倍。
   * weekdays（可选）：只在指定星期几显示和可领取，0=周日，1=周一 … 6=周六；不填或空数组表示每天有效。
   * 任务每天凌晨 4 点刷新，点击「领取」表示完成啦。
   */
  tasks: [
    { id: 'read', name: '阅读 30 分钟', desc: '读一本喜欢的书或故事', icon: '📖', reward: 80 },
    { id: 'homework', name: '认真完成作业', desc: '字迹工整，不会的题弄明白', icon: '✏️', reward: 160 },
    { id: 'room', name: '整理房间', desc: '把书桌和床铺收拾干净', icon: '🧹', reward: 80 },
    { id: 'sport', name: '运动 20 分钟', desc: '跳绳、跑步、打球都可以', icon: '🏃', reward: 80 },
    { id: 'help', name: '帮家里做家务', desc: '洗碗、浇花或者摆碗筷', icon: '🍽️', reward: 80 },
    { id: 'hobby', name: '练习才艺', desc: '练琴、画画、跳舞都算', icon: '🎨', reward: 80 },
  ],

  /* ---------------- 限时活动 ----------------
   * type: 'login'        每天可领取一次签到奖励（限时免费送原石）
   *       'weekendBonus' 指定星期几完成委托获得双倍奖励
   * start / end 使用 ISO 时间格式，每次领取以每日刷新时间（04:00）为界。
   */
  events: [
    {
      id: 'winter_festival_2026',
      type: 'login',
      name: '冬日星霜 · 庆典签到',
      badge: '限时活动',
      desc: '冬日庆典开始啦！活动期间每天登录可领取一次原石奖励，连续 7 天，最多可领取 1520 原石！',
      start: '2026-12-24T04:00:00+08:00',
      end: '2027-01-04T04:00:00+08:00',
      rewards: [
        { primogems: 160 },
        { primogems: 160 },
        { primogems: 160 },
        { primogems: 240 },
        { primogems: 160 },
        { primogems: 160 },
        { primogems: 480 },
      ],
    },
    {
      id: 'weekend_double',
      type: 'weekendBonus',
      name: '周末双倍委托',
      badge: '每周活动',
      desc: '每周六、周日完成任意每日委托，原石奖励翻倍！',
      weekendDays: [0, 6],
      active: true,
    },
  ],
};
