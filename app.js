import { db, auth, DEFAULT_PARTICIPANTS, TOTAL_USER_VOTES, MAX_VOTES_PER_PARTICIPANT } from './config.js';
import { doc, onSnapshot, collection, addDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { 
    isNotificationsEnabled,
    updateNotificationUI,
    sendSystemNotification,
    toggleNotifications,
    syncPushSubscription
} from './notifications.js';
import { 
    subscribeState, 
    submitVote as submitVoteToService, 
    toggleNewsReaction,
    subscribeAuth,
    loginUser,
    registerUser,
    logoutUser,
    getCurrentAuthUser,
    calculateBlockedIdsForArtist,
    safeJsonStringify,
    renderVideoPlayerHTML,
    sortNewsDescending,
    getUserLocalCalendarNotes,
    saveUserLocalCalendarNote,
    deleteUserLocalCalendarNote,
    saveAdminCalendarNote,
    deleteAdminCalendarNote,
    isAdminUser,
    loginAdminServer,
    loginAdminFirebase,
    enableHeavySync,
    isInitialSyncDone,
    onInitialSync
} from './data-service.js';
import { createArtistViews, parseRuDate, computeArtistStats, esc } from './artist-views.js';
import { createHomeSearch } from './home-search.js';
import { renderRichText, renderRichInline } from './rich-text.js';
import { initBannerSnowEngine, renderHollyCornerSVG, renderHangingBaublesHTML } from './snow-banners.js';

// Состояние редактирования официальных событий админа
let calendarAdminEditingDate = null;
let calendarAdminEditingNoteId = null;

// Доступные эмодзи-реакции
const AVAILABLE_EMOJIS = ['❤️', '🔥', '👏', '🏆', '🤩', '⚡'];

// Состояние авторизованного пользователя
let currentAuthUser = null;
let pendingAuthAction = null; // 'voting' or null

// Состояние приложения
const isNational = window.location.href.toLowerCase().includes('national');

function getInitialViewFromHash() {
    if (isNational) return 'voting';
    const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
    if (hash === 'voting' || hash === 'vote') return 'voting';
    if (hash === 'news') return 'news';
    if (hash === 'contests') return 'contests';
    if (hash === 'calendar') return 'calendar';
    if (hash === 'artists') return 'artists';
    if (hash.startsWith('contest/')) return 'contest-detail';
    if (hash.startsWith('artist/')) return 'artist-detail';
    return 'home';
}

let currentPortalView = getInitialViewFromHash(); // 'home' | 'contests' | 'contest-detail' | 'news' | 'voting' | 'calendar' | 'artists' | 'artist-detail'
let lastRenderedContentHash = '';
let selectedContestId = null;
if (window.location.hash.startsWith('#contest/')) {
    selectedContestId = window.location.hash.replace(/^#contest\//, '');
}
let selectedArtistId = null;
if (window.location.hash.startsWith('#artist/')) {
    selectedArtistId = window.location.hash.replace(/^#artist\//, '');
}
let currentNewsFilter = 'all';
let activeModalNewsId = null;

// Данные портала
let contestsData = [];
let newsData = [];
// Профили карьеры артистов (раздел "Артисты"). НЕ путать с логин-аккаунтами исполнителей —
// та отдельная система авторизации живёт в currentAuthUser/data-service.js и сюда не относится.
let artistProfilesData = [];
let participantsData = DEFAULT_PARTICIPANTS;
let votesData = [];
let calendarNotesData = [];

// Состояние голосования
let selectedRepresentative = null;
let systemState = { status: 'closed', endsAt: null, sessionId: null, featuredContestId: 'auto' };
let currentVotingSubPage = 'home';
let voteSubmitting = false;
let voteSubmitError = '';
const BALLOT_DRAFT_KEY = `harivision_ballot_draft_${isNational ? 'national' : 'public'}`;
let userAllocations = {}; 
let userName = '';
let timerInterval = null;

// -------------------------------------------------------------
// РЕАКЦИИ ПОЛЬЗОВАТЕЛЕЙ (LOCAL STORAGE + СИНХРОНИЗАЦИЯ)
// -------------------------------------------------------------
function getUserReactionsMap() {
    try {
        const stored = localStorage.getItem('harivision_user_reactions');
        return stored ? JSON.parse(stored) : {};
    } catch (e) {
        return {};
    }
}

function hasUserReacted(newsId, emoji) {
    const map = getUserReactionsMap();
    return Boolean(map[newsId] && map[newsId][emoji]);
}

// Пока запрос по этой паре «новость + эмодзи» не завершён, повторные нажатия игнорируются:
// одно нажатие = одна реакция, даже при двойном тапе.
const pendingReactionKeys = new Set();

window.toggleNewsReactionUser = async function(newsId, emoji, event) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }
    const key = `${newsId}|${emoji}`;
    if (pendingReactionKeys.has(key)) return;
    pendingReactionKeys.add(key);

    const map = getUserReactionsMap();
    if (!map[newsId]) map[newsId] = {};
    const alreadyReacted = Boolean(map[newsId][emoji]);
    const action = alreadyReacted ? 'remove' : 'add';

    if (alreadyReacted) {
        delete map[newsId][emoji];
    } else {
        map[newsId][emoji] = true;
    }

    try {
        localStorage.setItem('harivision_user_reactions', safeJsonStringify(map, '{}'));
    } catch (e) {}

    // Счётчик меняет только data-service (один раз); здесь лишь перерисовываем кнопки.
    try {
        const pending = toggleNewsReaction(newsId, emoji, action);
        updateNewsReactionContainers(newsId);
        await pending;
    } catch (e) {
        console.warn('Sync reaction failed:', e);
    } finally {
        pendingReactionKeys.delete(key);
    }
};

function updateNewsReactionContainers(newsId) {
    const article = newsData.find(n => n.id === newsId);
    if (!article) return;

    // 1. Модальное окно
    if (activeModalNewsId === newsId) {
        renderModalReactions(newsId);
    }

    // 2. Карточки в DOM
    const cardReactionsEls = document.querySelectorAll(`[id="news-card-reactions-${newsId}"]`);
    cardReactionsEls.forEach(el => {
        el.outerHTML = renderNewsCardReactionsHTML(article);
    });
}

function renderNewsCardReactionsHTML(article) {
    const reactions = article.reactions || {};
    return `
        <div id="news-card-reactions-${article.id}" class="flex flex-wrap items-center gap-1.5 mt-3 pt-3 border-t border-amber-300/12" onclick="event.stopPropagation()">
            ${AVAILABLE_EMOJIS.map(em => {
                const count = Number(reactions[em]) || 0;
                const active = hasUserReacted(article.id, em);
                return `
                    <button type="button" onclick="toggleNewsReactionUser('${article.id}', '${em}', event)" title="${active ? 'Снять реакцию' : 'Поставить ' + em}" class="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full border transition active:scale-95 cursor-pointer select-none ${
                        active 
                            ? 'bg-amber-300/20 border-amber-300/60 text-amber-200 font-semibold shadow-sm' 
                            : 'bg-[#143627] border-amber-300/15 text-slate-300 hover:border-amber-300/40 hover:text-amber-50'
                    }">
                        <span>${em}</span>
                        <span class="font-mono text-[10px] ${count > 0 ? (active ? 'text-amber-200 font-bold' : 'text-slate-200') : 'text-slate-500'}">${count}</span>
                    </button>
                `;
            }).join('')}
        </div>
    `;
}

function renderModalReactions(newsId) {
    const container = document.getElementById('modal-news-reactions');
    if (!container) return;
    const article = newsData.find(n => n.id === newsId);
    if (!article) return;
    const reactions = article.reactions || {};

    container.innerHTML = `
        <div class="w-full flex flex-col gap-2.5">
            <div class="text-[10px] uppercase font-bold text-amber-300 tracking-widest flex items-center justify-between">
                <span>Реакции к новости</span>
                <span class="text-[10px] text-slate-400 font-normal normal-case tracking-normal">Синхронизируются онлайн</span>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                ${AVAILABLE_EMOJIS.map(em => {
                    const count = Number(reactions[em]) || 0;
                    const active = hasUserReacted(article.id, em);
                    return `
                        <button type="button" onclick="toggleNewsReactionUser('${article.id}', '${em}', event)" class="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border transition active:scale-95 text-xs font-semibold cursor-pointer select-none ${
                            active 
                                ? 'bg-amber-300/25 text-amber-100 shadow-md' 
                                : 'bg-[#143627] border-amber-300/20 text-slate-200 hover:border-amber-300/45 hover:bg-amber-300/10'
                        }">
                            <span class="text-base leading-none">${em}</span>
                            <span class="font-mono text-xs ${count > 0 ? (active ? 'text-amber-200 font-bold' : 'text-slate-200') : 'text-slate-500'}">${count}</span>
                        </button>
                    `;
                }).join('')}
            </div>
        </div>
    `;
}

function resetAllocations() {
    userAllocations = {};
    (participantsData || DEFAULT_PARTICIPANTS).forEach(p => {
        userAllocations[p.id] = 0;
    });
}
resetAllocations();

// Фоновая сцена Winter 2027 (яркий гала-свет: лучи прожекторов + шёлковые ленты + 4-лучевые звёзды + боке + падающие блики)
const canvas = document.getElementById('bg-canvas');
const ctx = canvas ? canvas.getContext('2d') : null;
let starMotes = [];
let glowOrbs = [];
let twinkles = [];
let silkRibbons = [];
let lightBeams = [];
let shimmerStreaks = [];
let ambientSnow = [];
let bgBaseGradient = null;
let bgTime = 0;
let pointerGlow = { x: -999, y: -999, tx: -999, ty: -999, active: false };

function buildBaseGradient() {
    if (!ctx || !canvas) return;
    const w = canvas.width, h = canvas.height;
    bgBaseGradient = ctx.createRadialGradient(w * 0.28, h * 0.24, 40, w * 0.56, h * 0.54, Math.max(w, h) * 0.96);
    bgBaseGradient.addColorStop(0, '#5a0e1d');
    bgBaseGradient.addColorStop(0.38, '#2b0f14');
    bgBaseGradient.addColorStop(0.72, '#0d3623');
    bgBaseGradient.addColorStop(1, '#1b080d');
}

function resizeCanvas() {
    if (!canvas) return;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    buildBaseGradient();
}
window.addEventListener('resize', resizeCanvas);
resizeCanvas();

// Объёмные скользящие лучи гала-прожекторов (рубин / изумруд / золото шампань)
class StageBeam {
    constructor(colorRGB, anchorXFrac, baseAngle, swing, width, alpha) {
        this.color = colorRGB;
        this.anchorXFrac = anchorXFrac;
        this.baseAngle = baseAngle;
        this.swing = swing;
        this.width = width;
        this.alpha = alpha;
        this.phase = Math.random() * Math.PI * 2;
        this.speed = 0.00028 + Math.random() * 0.0002;
    }
    draw(time, w, h) {
        if (!ctx) return;
        const ax = w * this.anchorXFrac;
        const ay = -h * 0.12;
        const angle = this.baseAngle + Math.sin(time * this.speed + this.phase) * this.swing;
        const len = Math.max(w, h) * 1.35;
        const dx = Math.sin(angle) * len;
        const dy = Math.cos(angle) * len;
        const spread = this.width;
        const nx = Math.cos(angle) * spread;
        const ny = -Math.sin(angle) * spread;

        const g = ctx.createLinearGradient(ax, ay, ax + dx, ay + dy);
        g.addColorStop(0, `rgba(${this.color}, ${this.alpha})`);
        g.addColorStop(0.45, `rgba(${this.color}, ${this.alpha * 0.42})`);
        g.addColorStop(1, `rgba(${this.color}, 0)`);

        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(ax - nx * 0.16, ay - ny * 0.16);
        ctx.lineTo(ax + nx * 0.16, ay + ny * 0.16);
        ctx.lineTo(ax + dx + nx, ay + dy + ny);
        ctx.lineTo(ax + dx - nx, ay + dy - ny);
        ctx.closePath();
        ctx.fill();
    }
}

// Крупные сияющие сферы боке (рубиново-розовые, изумрудные и тёплое шампань-золото)
class GlowOrb {
    constructor() { this.reset(true); }
    reset(initial) {
        if (!canvas) return;
        this.x = Math.random() * canvas.width;
        this.y = Math.random() * canvas.height;
        this.baseR = Math.random() * 230 + 160;
        this.speedX = (Math.random() - 0.5) * 0.16;
        this.speedY = -(Math.random() * 0.14 + 0.04);
        this.alpha = Math.random() * 0.11 + 0.065;
        this.phase = Math.random() * Math.PI * 2;
        const roll = Math.random();
        this.color = roll > 0.55 ? '208, 22, 48' : (roll > 0.14 ? '18, 122, 68' : '255, 204, 142');
        if (!initial) { this.x = Math.random() * canvas.width; this.y = canvas.height + this.baseR; }
    }
    update() {
        this.phase += 0.006;
        this.x += this.speedX;
        this.y += this.speedY;
        if (this.x < -this.baseR || this.x > canvas.width + this.baseR || this.y < -this.baseR || this.y > canvas.height + this.baseR * 1.4) this.reset(false);
    }
    draw() {
        if (!ctx) return;
        const r = this.baseR * (1 + Math.sin(this.phase) * 0.09);
        const a = this.alpha * (0.88 + Math.sin(this.phase * 1.3) * 0.16);
        const g = ctx.createRadialGradient(this.x, this.y, 0, this.x, this.y, r);
        g.addColorStop(0, `rgba(${this.color}, ${a})`);
        g.addColorStop(0.55, `rgba(${this.color}, ${a * 0.35})`);
        g.addColorStop(1, `rgba(${this.color}, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(this.x, this.y, r, 0, Math.PI * 2);
        ctx.fill();
    }
}

// Зимняя золотая пыль и искры шампань-света (мягко поднимаются вверх)
class StarMote {
    constructor() {
        this.reset();
        this.y = Math.random() * (canvas ? canvas.height : 800);
    }
    reset() {
        if (!canvas) return;
        this.x = Math.random() * canvas.width;
        this.y = canvas.height + 24;
        this.size = Math.random() * 2.4 + 0.8;
        this.speedY = Math.random() * 0.52 + 0.18;
        this.speedX = (Math.random() - 0.5) * 0.35;
        this.maxAlpha = Math.random() * 0.62 + 0.25;
        this.phase = Math.random() * Math.PI * 2;
        const palette = ['#fffaf0', '#ffe4be', '#ff6e7f', '#3fb578', '#d92b48'];
        this.color = palette[Math.floor(Math.random() * palette.length)];
    }
    update() {
        this.phase += 0.04;
        this.y -= this.speedY;
        this.x += Math.sin(this.y * 0.01 + this.phase * 0.3) * 0.32 + this.speedX;
        if (this.y < -14) this.reset();
    }
    draw() {
        if (!ctx) return;
        const fadeEdge = Math.min(1, this.y / 140, (canvas.height - this.y + 40) / 140);
        const shimmer = 0.65 + Math.sin(this.phase) * 0.35;
        ctx.save();
        ctx.globalAlpha = Math.max(0, this.maxAlpha * fadeEdge * shimmer);
        ctx.fillStyle = this.color;
        ctx.shadowBlur = 10;
        ctx.shadowColor = this.color;
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }
}

// Фирменные 4-лучевые звёзды из референса Winter 2027 (вытянутые лучи + тёплое ядро)
class Starburst {
    constructor() { this.reset(); this.life = Math.random(); }
    reset() {
        if (!canvas) return;
        this.x = Math.random() * canvas.width;
        this.y = Math.random() * canvas.height * 0.94;
        this.size = Math.random() * 8.5 + 5.5;
        this.speed = Math.random() * 0.009 + 0.0045;
        this.life = 0;
        this.tint = Math.random() > 0.22 ? '#fff8eb' : '#ffd8a8';
    }
    update() {
        this.life += this.speed;
        if (this.life >= 1) this.reset();
    }
    draw() {
        if (!ctx) return;
        const a = Math.sin(this.life * Math.PI);
        if (a <= 0.02) return;
        const s = this.size * (0.7 + a * 0.5);
        const vLen = s * 2.3;
        const hLen = s * 1.65;
        const wCore = Math.max(1.2, s * 0.16);
        ctx.save();
        // Мягкий световой ореол вокруг звезды
        const halo = ctx.createRadialGradient(this.x, this.y, 0, this.x, this.y, s * 2.1);
        halo.addColorStop(0, `rgba(255, 224, 178, ${a * 0.42})`);
        halo.addColorStop(1, 'rgba(255, 224, 178, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(this.x, this.y, s * 2.1, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = a * 0.9;
        ctx.fillStyle = this.tint;
        ctx.shadowBlur = 14;
        ctx.shadowColor = '#ffd39e';
        ctx.beginPath();
        ctx.moveTo(this.x, this.y - vLen);
        ctx.quadraticCurveTo(this.x + wCore, this.y - wCore, this.x + hLen, this.y);
        ctx.quadraticCurveTo(this.x + wCore, this.y + wCore, this.x, this.y + vLen);
        ctx.quadraticCurveTo(this.x - wCore, this.y + wCore, this.x - hLen, this.y);
        ctx.quadraticCurveTo(this.x - wCore, this.y - wCore, this.x, this.y - vLen);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    }
}

// Изящные летящие шлейфы света (падающие звёздные дуги в верхней части сцены)
class ShimmerStreak {
    constructor() { this.reset(true); }
    reset(initial) {
        if (!canvas) return;
        this.delay = initial ? Math.random() * 240 : (140 + Math.random() * 260);
        this.x = Math.random() * canvas.width * 0.85;
        this.y = Math.random() * canvas.height * 0.45;
        this.vx = (Math.random() * 3.2 + 2.4) * (Math.random() > 0.35 ? 1 : -1);
        this.vy = Math.random() * 1.1 + 0.45;
        this.len = Math.random() * 90 + 65;
        this.life = 0;
        this.maxLife = 45 + Math.random() * 30;
    }
    update() {
        if (this.delay > 0) { this.delay--; return; }
        this.x += this.vx;
        this.y += this.vy;
        this.life++;
        if (this.life >= this.maxLife) this.reset(false);
    }
    draw() {
        if (!ctx || this.delay > 0) return;
        const p = this.life / this.maxLife;
        const a = Math.sin(p * Math.PI) * 0.65;
        if (a <= 0.01) return;
        const speed = Math.hypot(this.vx, this.vy) || 1;
        const tx = this.x - (this.vx / speed) * this.len;
        const ty = this.y - (this.vy / speed) * this.len;
        const g = ctx.createLinearGradient(this.x, this.y, tx, ty);
        g.addColorStop(0, `rgba(255, 246, 230, ${a})`);
        g.addColorStop(0.35, `rgba(255, 206, 148, ${a * 0.55})`);
        g.addColorStop(1, 'rgba(255, 206, 148, 0)');
        ctx.save();
        ctx.strokeStyle = g;
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(this.x, this.y);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        ctx.restore();
    }
}

// Летящие яркие шёлковые ленты (рубин / хвойный изумруд / шампань) с мягким сатиновым сиянием
class SilkRibbon {
    constructor(colorRGB, sheenRGB, laneFrac, widthPeak, alpha) {
        this.color = colorRGB;
        this.sheen = sheenRGB;
        this.seed = Math.random() * 1000;
        this.laneFrac = laneFrac;
        this.speed = 0.00012 + Math.random() * 0.00006;
        this.ampFrac = 0.12 + Math.random() * 0.06;
        this.vRangeFrac = 0.28 + Math.random() * 0.1;
        this.vSpeed = 0.000032 + Math.random() * 0.00002;
        this.widthPeak = widthPeak || (190 + Math.random() * 90);
        this.alpha = alpha || (0.34 + Math.random() * 0.08);
        this.dir = Math.random() > 0.5 ? 1 : -1;
        this.segments = 28;
    }
    buildAndFill(pts, widthMul, colorRGB, alpha) {
        const n = pts.length;
        const upper = new Array(n), lower = new Array(n);
        for (let i = 0; i < n; i++) {
            const prev = pts[Math.max(0, i - 1)];
            const next = pts[Math.min(n - 1, i + 1)];
            let tx = next.x - prev.x, ty = next.y - prev.y;
            const len = Math.hypot(tx, ty) || 1;
            tx /= len; ty /= len;
            const nx = -ty, ny = tx;
            const halfW = (pts[i].width * widthMul) / 2;
            upper[i] = { x: pts[i].x + nx * halfW, y: pts[i].y + ny * halfW };
            lower[i] = { x: pts[i].x - nx * halfW, y: pts[i].y - ny * halfW };
        }
        ctx.beginPath();
        ctx.moveTo(upper[0].x, upper[0].y);
        for (let i = 1; i < n; i++) ctx.lineTo(upper[i].x, upper[i].y);
        for (let i = n - 1; i >= 0; i--) ctx.lineTo(lower[i].x, lower[i].y);
        ctx.closePath();
        ctx.fillStyle = `rgba(${colorRGB}, ${alpha})`;
        ctx.fill();
    }
    draw(time, w, h) {
        if (!ctx) return;
        const spanX = w * 1.62;
        const cycle = spanX + w;
        const raw = (time * this.speed * this.dir * spanX) % cycle;
        const startX = ((raw + cycle) % cycle) - spanX * 0.54 - w * 0.24;
        const baseY = h * (this.laneFrac + Math.sin(time * this.vSpeed + this.seed) * this.vRangeFrac);
        const ampY = h * this.ampFrac;
        const pts = [];
        for (let i = 0; i <= this.segments; i++) {
            const t = i / this.segments;
            const x = startX + t * spanX;
            const y = baseY
                + Math.sin(t * Math.PI * 2.15 + this.seed + time * 0.00025) * ampY
                + Math.sin(t * Math.PI * 0.9 + time * 0.00013 + this.seed) * ampY * 0.45;
            const widthT = this.widthPeak * Math.pow(Math.sin(Math.PI * t), 1.3);
            pts.push({ x, y, width: Math.max(0, widthT) });
        }
        // Мягкий широкий шлейф + насыщенный центр + шёлковый золотистый блик без резкой белой обводки
        this.buildAndFill(pts, 2.35, this.color, this.alpha * 0.28);
        this.buildAndFill(pts, 1.0, this.color, this.alpha);
        if (this.sheen) {
            this.buildAndFill(pts, 0.28, this.sheen, this.alpha * 0.42);
        }
    }
}

// Атмосферный зимний снегопад (мягкие кружащиеся снежинки на бордово-хвойном фоне)
class AmbientSnowflake {
    constructor() {
        this.reset(true);
    }
    reset(initial) {
        if (!canvas) return;
        this.x = Math.random() * canvas.width;
        this.y = initial ? Math.random() * canvas.height : (-10 - Math.random() * 40);
        this.r = Math.random() * 2.5 + 0.9;
        this.vy = Math.random() * 0.58 + 0.22;
        this.vx = (Math.random() - 0.5) * 0.25;
        this.swayAmp = Math.random() * 0.55 + 0.18;
        this.swayFreq = Math.random() * 0.018 + 0.008;
        this.phase = Math.random() * Math.PI * 2;
        this.rot = Math.random() * Math.PI * 2;
        this.rotSpeed = (Math.random() - 0.5) * 0.018;
        this.isCrystal = this.r > 2.25 && Math.random() > 0.45;
        this.alpha = Math.random() * 0.46 + 0.22;
    }
    update() {
        this.phase += this.swayFreq;
        this.y += this.vy;
        this.x += this.vx + Math.sin(this.phase) * this.swayAmp;
        this.rot += this.rotSpeed;
        if (this.y > canvas.height + 16) this.reset(false);
        if (this.x < -16) this.x = canvas.width + 12;
        if (this.x > canvas.width + 16) this.x = -12;
    }
    draw() {
        if (!ctx) return;
        ctx.save();
        if (this.isCrystal) {
            ctx.translate(this.x, this.y);
            ctx.rotate(this.rot);
            ctx.strokeStyle = `rgba(242, 248, 255, ${this.alpha})`;
            ctx.lineWidth = 0.85;
            ctx.lineCap = 'round';
            const arm = this.r * 1.45;
            ctx.beginPath();
            for (let a = 0; a < 3; a++) {
                const ang = (a * Math.PI) / 3;
                const cx = Math.cos(ang) * arm;
                const cy = Math.sin(ang) * arm;
                ctx.moveTo(-cx, -cy);
                ctx.lineTo(cx, cy);
            }
            ctx.stroke();
        } else {
            const g = ctx.createRadialGradient(this.x, this.y, 0, this.x, this.y, this.r * 1.6);
            g.addColorStop(0, `rgba(255, 255, 255, ${this.alpha})`);
            g.addColorStop(0.6, `rgba(232, 243, 255, ${this.alpha * 0.45})`);
            g.addColorStop(1, 'rgba(232, 243, 255, 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(this.x, this.y, this.r * 1.6, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
    }
}

if (canvas && ctx) {
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const mobilePointer = matchMedia('(pointer: coarse)');
    let lastBgFrame = 0;

    if (!mobilePointer.matches) {
        window.addEventListener('pointermove', (e) => {
            pointerGlow.tx = e.clientX;
            pointerGlow.ty = e.clientY;
            if (!pointerGlow.active) {
                pointerGlow.x = e.clientX;
                pointerGlow.y = e.clientY;
                pointerGlow.active = true;
            }
        }, { passive: true });
    }

    const moteCount = mobilePointer.matches ? 28 : 48;
    const orbCount = mobilePointer.matches ? 7 : 11;
    const starCount = mobilePointer.matches ? 12 : 18;
    const snowCount = mobilePointer.matches ? 34 : 64;
    for (let i = 0; i < moteCount; i++) starMotes.push(new StarMote());
    for (let i = 0; i < orbCount; i++) glowOrbs.push(new GlowOrb());
    for (let i = 0; i < starCount; i++) twinkles.push(new Starburst());
    for (let i = 0; i < 3; i++) shimmerStreaks.push(new ShimmerStreak());
    for (let i = 0; i < snowCount; i++) ambientSnow.push(new AmbientSnowflake());

    // Прожекторы сцены (насыщенный бордово-красный + глубокий тёмно-зелёный + мягкое золото)
    lightBeams.push(new StageBeam('212, 22, 48', 0.14, 0.36, 0.16, 280, 0.24));
    lightBeams.push(new StageBeam('18, 126, 70', 0.86, -0.34, 0.16, 300, 0.24));
    lightBeams.push(new StageBeam('168, 16, 38', 0.42, 0.12, 0.18, 240, 0.16));
    lightBeams.push(new StageBeam('16, 104, 58', 0.62, -0.10, 0.18, 240, 0.16));

    // Шесть выразительных шёлковых лент (бордовый, алый рубин, тёмно-зелёная хвоя и изумруд)
    silkRibbons.push(new SilkRibbon('198, 20, 46', '255, 198, 152', 0.16, 235, 0.38));
    silkRibbons.push(new SilkRibbon('18, 114, 66', '172, 232, 194', 0.42, 250, 0.40));
    silkRibbons.push(new SilkRibbon('146, 12, 34', '246, 166, 138', 0.68, 225, 0.36));
    silkRibbons.push(new SilkRibbon('12, 88, 50', '130, 214, 168', 0.84, 200, 0.34));
    silkRibbons.push(new SilkRibbon('216, 32, 54', '255, 226, 186', 0.30, 125, 0.28));
    silkRibbons.push(new SilkRibbon('24, 132, 76', '255, 236, 196', 0.56, 125, 0.28));

    function animateBg(now) {
        if (!reduceMotion.matches) requestAnimationFrame(animateBg);
        if (mobilePointer.matches && lastBgFrame && now - lastBgFrame < 31) return;
        lastBgFrame = now;
        bgTime += 16;
        if (!bgBaseGradient) buildBaseGradient();
        ctx.fillStyle = bgBaseGradient;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // 1. Скользящие лучи прожекторов
        ctx.globalCompositeOperation = 'screen';
        lightBeams.forEach(b => b.draw(bgTime, canvas.width, canvas.height));

        // 2. Шёлковые переливающиеся ленты
        ctx.globalCompositeOperation = 'source-over';
        silkRibbons.forEach(r => r.draw(bgTime, canvas.width, canvas.height));

        // 3. Светящееся боке и мягкий тёплый отклик курсора
        ctx.globalCompositeOperation = 'lighter';
        glowOrbs.forEach(o => { o.update(); o.draw(); });

        if (pointerGlow.active && !mobilePointer.matches) {
            pointerGlow.x += (pointerGlow.tx - pointerGlow.x) * 0.08;
            pointerGlow.y += (pointerGlow.ty - pointerGlow.y) * 0.08;
            const pg = ctx.createRadialGradient(pointerGlow.x, pointerGlow.y, 0, pointerGlow.x, pointerGlow.y, 240);
            pg.addColorStop(0, 'rgba(255, 212, 158, 0.13)');
            pg.addColorStop(0.45, 'rgba(204, 22, 48, 0.09)');
            pg.addColorStop(1, 'rgba(18, 118, 68, 0)');
            ctx.fillStyle = pg;
            ctx.beginPath();
            ctx.arc(pointerGlow.x, pointerGlow.y, 240, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalCompositeOperation = 'source-over';

        // 4. Падающие световые шлейфы, 4-лучевые звёзды, золотые искры и мягкий зимний снег
        shimmerStreaks.forEach(s => { s.update(); s.draw(); });
        twinkles.forEach(t => { t.update(); t.draw(); });
        starMotes.forEach(m => { m.update(); m.draw(); });
        ambientSnow.forEach(f => { f.update(); f.draw(); });
    }
    requestAnimationFrame(animateBg);
}

// -------------------------------------------------------------
// АВТОРИЗАЦИЯ, ЛИЧНЫЙ КАБИНЕТ И СТАТУС АРТИСТА В ИНТЕРФЕЙСЕ
// -------------------------------------------------------------
function renderAuthHeaderAndDrawer() {
    const headerContainer = document.getElementById('header-auth-container');
    const drawerContainer = document.getElementById('side-menu-auth-container');

    // 1. Шапка сайта (правый верхний угол)
    if (headerContainer) {
        if (!currentAuthUser) {
            headerContainer.innerHTML = `
                <button onclick="openAuthModal()" class="flex items-center gap-1.5 px-3.5 h-10 rounded-xl bg-[#143627]/90 hover:bg-crimson-900/50 text-amber-200 border border-amber-300/25 hover:border-amber-200/50 text-xs font-semibold transition cursor-pointer select-none whitespace-nowrap">
                    <span class="hidden sm:inline">Войти</span>
                    <span class="sm:hidden">👤</span>
                </button>
            `;
        } else if (currentAuthUser.role === 'artist') {
            headerContainer.innerHTML = `
                <div class="flex items-center gap-2 bg-[#143627]/90 border border-amber-300/35 px-3 h-10 rounded-xl">
                    <div class="flex flex-col text-left">
                        <span class="text-[11px] sm:text-xs font-bold text-amber-200 max-w-[90px] sm:max-w-[120px] truncate leading-tight">${currentAuthUser.displayName}</span>
                        <span class="text-[8px] text-amber-300/80 font-semibold uppercase tracking-wider leading-tight">Артист</span>
                    </div>
                    <button onclick="handleLogout()" title="Выйти из аккаунта" class="ml-0.5 text-slate-400 hover:text-rose-400 text-xs font-bold p-0.5 transition cursor-pointer">✕</button>
                </div>
            `;
        } else {
            headerContainer.innerHTML = `
                <div class="flex items-center gap-2 bg-[#143627]/90 border border-amber-300/20 px-3 h-10 rounded-xl">
                    <div class="flex flex-col text-left">
                        <span class="text-[11px] sm:text-xs font-bold text-amber-100 max-w-[90px] sm:max-w-[120px] truncate leading-tight">${currentAuthUser.displayName}</span>
                        <span class="text-[8px] text-slate-400 font-semibold uppercase tracking-wider leading-tight">Зритель</span>
                    </div>
                    <button onclick="handleLogout()" title="Выйти" class="ml-0.5 text-slate-400 hover:text-rose-400 text-xs font-bold p-0.5 transition cursor-pointer">✕</button>
                </div>
            `;
        }
    }

    // 2. Боковое меню (Side Drawer)
    if (drawerContainer) {
        if (!currentAuthUser) {
            drawerContainer.innerHTML = `
                <div class="bg-[#143627] border border-amber-300/20 p-4 rounded-2xl flex flex-col gap-3">
                    <div>
                        <div class="text-xs font-bold text-amber-50 tracking-wide">Личный кабинет</div>
                        <div class="text-[11px] text-amber-200/70 mt-0.5">Для зрителей и артистов</div>
                    </div>
                    <button onclick="toggleSideMenu(false); openAuthModal();" class="w-full py-2.5 hbu-cta-primary hbu-shine font-extrabold text-xs uppercase tracking-wider rounded-xl">
                        Войти / Регистрация
                    </button>
                </div>
            `;
        } else if (currentAuthUser.role === 'artist') {
            drawerContainer.innerHTML = `
                <div class="bg-[#143627] border border-amber-300/30 p-4 rounded-2xl flex flex-col gap-2.5">
                    <div class="flex items-center justify-between">
                        <div>
                            <div class="text-xs font-bold text-amber-50">${currentAuthUser.displayName}</div>
                            <div class="text-[10px] text-amber-300 font-semibold uppercase tracking-wider mt-0.5">Аккаунт артиста</div>
                        </div>
                    </div>
                    <div class="text-[11px] text-amber-100/80 bg-[#0c090d] p-2.5 rounded-xl border border-amber-300/15 leading-relaxed">
                        <span class="text-amber-300 font-semibold block mb-0.5">Правило честного конкурса</span>
                        Голосование за свой номер автоматически заблокировано.
                    </div>
                    <button onclick="handleLogout()" class="w-full py-2 bg-crimson-950/60 hover:bg-crimson-900/70 border border-crimson-500/35 text-crimson-300 font-bold text-xs uppercase tracking-wider rounded-xl transition">
                        Выйти из аккаунта
                    </button>
                </div>
            `;
        } else {
            drawerContainer.innerHTML = `
                <div class="bg-[#143627] border border-amber-300/20 p-4 rounded-2xl flex flex-col gap-2.5">
                    <div>
                        <div class="text-xs font-bold text-amber-50">${currentAuthUser.displayName}</div>
                        <div class="text-[10px] text-slate-400 truncate max-w-[180px] mt-0.5">${currentAuthUser.email || 'Зритель HBU'}</div>
                    </div>
                    <button onclick="handleLogout()" class="w-full py-2 bg-crimson-950/60 hover:bg-crimson-900/70 border border-crimson-500/35 text-crimson-300 font-bold text-xs uppercase tracking-wider rounded-xl transition">
                        Выйти из аккаунта
                    </button>
                </div>
            `;
        }
    }
}

// Управление модальным окном авторизации
window.openAuthModal = function(reason = '') {
    pendingAuthAction = reason;
    const modal = document.getElementById('auth-modal');
    const promptEl = document.getElementById('auth-modal-prompt');
    const errorEl = document.getElementById('auth-form-error');
    if (errorEl) errorEl.classList.add('hidden');

    if (promptEl) {
        if (reason === 'voting') {
            promptEl.innerText = 'Для участия в голосовании необходимо войти под логином артиста или зарегистрироваться как зритель.';
        } else {
            promptEl.innerText = 'Войдите под своим логином или зарегистрируйтесь для участия в жизни конкурса.';
        }
    }
    if (modal) modal.classList.remove('hidden');
};

window.closeAuthModal = function() {
    const modal = document.getElementById('auth-modal');
    if (modal) modal.classList.add('hidden');
};

window.switchAuthTab = function(tab) {
    const tabLogin = document.getElementById('auth-tab-login');
    const tabRegister = document.getElementById('auth-tab-register');
    const formLogin = document.getElementById('auth-login-form');
    const formRegister = document.getElementById('auth-register-form');
    const errorEl = document.getElementById('auth-form-error');
    if (errorEl) errorEl.classList.add('hidden');

    if (tab === 'login') {
        tabLogin.className = 'flex-1 py-2 rounded-xl text-xs font-bold uppercase tracking-wider bg-amber-500 text-slate-950 shadow-md transition';
        tabRegister.className = 'flex-1 py-2 rounded-xl text-xs font-bold uppercase tracking-wider text-slate-400 hover:text-white transition';
        formLogin.classList.remove('hidden');
        formRegister.classList.add('hidden');
    } else {
        tabRegister.className = 'flex-1 py-2 rounded-xl text-xs font-bold uppercase tracking-wider bg-amber-500 text-slate-950 shadow-md transition';
        tabLogin.className = 'flex-1 py-2 rounded-xl text-xs font-bold uppercase tracking-wider text-slate-400 hover:text-white transition';
        formRegister.classList.remove('hidden');
        formLogin.classList.add('hidden');
    }
};

window.handleAuthLoginSubmit = async function(event) {
    event.preventDefault();
    const idEl = document.getElementById('auth-login-identifier');
    const passEl = document.getElementById('auth-login-password');
    const btnEl = document.getElementById('auth-login-submit-btn');
    const errorEl = document.getElementById('auth-form-error');
    if (errorEl) errorEl.classList.add('hidden');

    const originalText = btnEl ? btnEl.innerText : 'Войти';
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerText = 'Проверка данных...';
    }

    try {
        const user = await withLoader(loginUser(idEl.value, passEl.value), 'Входим в аккаунт…');
        closeAuthModal();
        if (pendingAuthAction === 'voting') {
            pendingAuthAction = null;
            navigateToView('voting');
        }
    } catch (err) {
        if (errorEl) {
            errorEl.innerText = err.message || 'Ошибка входа. Проверьте правильность логина и пароля.';
            errorEl.classList.remove('hidden');
        }
    } finally {
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerText = originalText;
        }
    }
};

window.handleAuthRegisterSubmit = async function(event) {
    event.preventDefault();
    const nameEl = document.getElementById('auth-register-name');
    const idEl = document.getElementById('auth-register-identifier');
    const passEl = document.getElementById('auth-register-password');
    const btnEl = document.getElementById('auth-register-submit-btn');
    const errorEl = document.getElementById('auth-form-error');
    if (errorEl) errorEl.classList.add('hidden');

    const originalText = btnEl ? btnEl.innerText : 'Зарегистрироваться';
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerText = 'Создание аккаунта...';
    }

    try {
        const user = await withLoader(registerUser(idEl.value, passEl.value, nameEl ? nameEl.value : ''), 'Создаём аккаунт…');
        closeAuthModal();
        if (pendingAuthAction === 'voting') {
            pendingAuthAction = null;
            navigateToView('voting');
        }
    } catch (err) {
        if (errorEl) {
            errorEl.innerText = err.message || 'Ошибка регистрации';
            errorEl.classList.remove('hidden');
        }
    } finally {
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerText = originalText;
        }
    }
};

window.handleLogout = async function() {
    if (confirm('Вы уверены, что хотите выйти из аккаунта?')) {
        await withLoader(logoutUser(), 'Выходим…');
        userName = '';
        renderVotingCard();
    }
};

// Подписка на изменение статуса авторизации
subscribeAuth((user) => {
    currentAuthUser = user;
    if (user && user.displayName) {
        userName = user.displayName;
    }
    renderAuthHeaderAndDrawer();
    if (currentPortalView === 'voting') {
        renderVotingCard();
    }
});

// -------------------------------------------------------------
// НАВИГАЦИЯ И БОКОВОЕ МЕНЮ
// -------------------------------------------------------------
window.toggleSideMenu = function(force) {
    const drawer = document.getElementById('side-menu-drawer');
    const overlay = document.getElementById('side-menu-overlay');
    if (!drawer || !overlay) return;

    const isOpen = !drawer.classList.contains('translate-x-full');
    const shouldOpen = force !== undefined ? force : !isOpen;

    if (shouldOpen) {
        overlay.classList.remove('hidden');
        setTimeout(() => drawer.classList.remove('translate-x-full'), 10);
    } else {
        drawer.classList.add('translate-x-full');
        setTimeout(() => overlay.classList.add('hidden'), 300);
    }
};

window.navigateToView = function(viewName, param, skipHashUpdate = false) {
    currentPortalView = viewName;
    if (viewName === 'voting') enableHeavySync();
    if (viewName === 'contest-detail' && param) {
        selectedContestId = param;
    }
    if (viewName === 'artist-detail' && param) {
        selectedArtistId = param;
    }

    // Синхронизация с hash для чистых ссылок и закладок
    if (!skipHashUpdate && !isNational && typeof window !== 'undefined') {
        let newHash = '';
        if (viewName === 'voting') newHash = '#voting';
        else if (viewName === 'news') newHash = '#news';
        else if (viewName === 'contests') newHash = '#contests';
        else if (viewName === 'calendar') newHash = '#calendar';
        else if (viewName === 'artists') newHash = '#artists';
        else if (viewName === 'contest-detail' && selectedContestId) newHash = `#contest/${selectedContestId}`;
        else if (viewName === 'artist-detail' && selectedArtistId) newHash = `#artist/${selectedArtistId}`;
        else if (viewName === 'home') newHash = '';

        if (window.location.hash !== newHash) {
            try {
                if (newHash) {
                    history.replaceState(null, '', newHash);
                } else {
                    history.replaceState(null, '', window.location.pathname + window.location.search);
                }
            } catch (e) {
                window.location.hash = newHash;
            }
        }
    }

    // Обновление кнопок шапки
    const navLinks = ['home', 'contests', 'news', 'artists', 'calendar'];
    navLinks.forEach(btn => {
        const el = document.getElementById(`nav-btn-${btn}`);
        if (!el) return;
        const active = btn === viewName ||
            (btn === 'contests' && viewName === 'contest-detail') ||
            (btn === 'artists' && viewName === 'artist-detail');
        el.className = active ? 'hbu-nav-link is-active' : 'hbu-nav-link';
    });
    const votingBtn = document.getElementById('nav-btn-voting');
    if (votingBtn) {
        votingBtn.className = viewName === 'voting'
            ? 'px-3.5 py-1.5 rounded-xl hbu-cta-primary hbu-shine text-[11px] font-extrabold tracking-wider uppercase whitespace-nowrap shrink-0 shadow-[0_0_24px_rgba(255,214,162,0.58)]'
            : 'px-3.5 py-1.5 rounded-xl hbu-cta-primary hbu-shine text-[11px] font-extrabold tracking-wider uppercase whitespace-nowrap shrink-0';
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
    renderMainView();
};

window.filterNews = function(category) {
    currentNewsFilter = category;
    renderMainView();
};

window.openNewsModal = function(newsId) {
    const article = newsData.find(n => n.id === newsId);
    if (!article) return;

    activeModalNewsId = newsId;

    document.getElementById('modal-news-tag').innerText = article.category || article.tag || 'Новость';
    document.getElementById('modal-news-date').innerText = article.date;
    document.getElementById('modal-news-title').innerText = article.title;
    document.getElementById('modal-news-content').innerHTML = renderRichText(article.content);

    const mediaContainer = document.getElementById('modal-news-media');
    let mediaHtml = '';

    // 1. Фотография / Обложка новости (если есть)
    if (article.coverImage && article.coverImage.trim()) {
        mediaHtml += `
            <div class="w-full rounded-2xl overflow-hidden border border-amber-500/20 bg-black/40 shadow-lg relative">
                <img src="${article.coverImage}" alt="${article.title || 'Изображение новости'}" class="w-full max-h-80 object-cover" />
            </div>
        `;
    }

    // 2. Встроенный видеоплеер (если указана ссылка на видео/плеер)
    if (article.videoUrl && article.videoUrl.trim()) {
        const playerHtml = renderVideoPlayerHTML(article.videoUrl, article.title);
        if (playerHtml) {
            mediaHtml += `
                <div class="w-full flex flex-col gap-2">
                    <div class="flex items-center justify-between px-1">
                        <span class="text-[10px] font-bold text-amber-400 uppercase tracking-widest flex items-center gap-1.5">
                            <span class="w-2 h-2 rounded-full bg-red-500 animate-pulse"></span>
                            Видеоплеер / Запись
                        </span>
                        <span class="text-[10px] font-mono text-slate-400">HariVision Media</span>
                    </div>
                    ${playerHtml}
                </div>
            `;
        }
    }

    if (mediaHtml) {
        mediaContainer.innerHTML = mediaHtml;
        mediaContainer.classList.remove('hidden');
    } else {
        mediaContainer.innerHTML = '';
        mediaContainer.classList.add('hidden');
    }

    renderModalReactions(newsId);

    document.getElementById('news-modal').classList.remove('hidden');
};

window.closeNewsModal = function() {
    activeModalNewsId = null;
    const mediaContainer = document.getElementById('modal-news-media');
    if (mediaContainer) {
        mediaContainer.innerHTML = ''; // Немедленно останавливает воспроизведение при закрытии окна
        mediaContainer.classList.add('hidden');
    }
    document.getElementById('news-modal').classList.add('hidden');
};

// -------------------------------------------------------------
// ФУНКЦИИ PUBLIC VOTE
// -------------------------------------------------------------
function getUsedVotesCount() {
    return Object.values(userAllocations).reduce((sum, val) => sum + val, 0);
}

function formatTimer() {
    if (!systemState.endsAt) return "";
    const now = Date.now();
    const endMs = typeof systemState.endsAt === 'string' ? new Date(systemState.endsAt).getTime() : (systemState.endsAt.toMillis ? systemState.endsAt.toMillis() : new Date(systemState.endsAt).getTime());
    const diff = endMs - now;
    if (diff <= 0) return "00:00";
    const m = Math.floor(diff / 60000);
    const s = Math.floor((diff % 60000) / 1000);
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function startTimerLoop() {
    if (timerInterval) return;
    timerInterval = setInterval(() => {
        const el = document.getElementById('voting-timer');
        if (el) el.textContent = formatTimer();
        if (!systemState.endsAt || new Date(systemState.endsAt).getTime() <= Date.now()) {
            clearInterval(timerInterval);
            timerInterval = null;
            if (systemState.endsAt) renderVotingCard();
        }
    }, 1000);
}

function saveBallotDraft() {
    if (!systemState.sessionId) return;
    try {
        sessionStorage.setItem(BALLOT_DRAFT_KEY, JSON.stringify({
            sessionId: systemState.sessionId,
            page: currentVotingSubPage,
            representative: selectedRepresentative,
            allocations: userAllocations,
            name: userName
        }));
    } catch {}
}

function restoreBallotDraft(sessionId) {
    try {
        const draft = JSON.parse(sessionStorage.getItem(BALLOT_DRAFT_KEY));
        if (draft?.sessionId !== sessionId || !['voting', 'confirm', 'recap'].includes(draft.page)) return;
        currentVotingSubPage = draft.page;
        selectedRepresentative = draft.representative;
        userAllocations = draft.allocations || {};
        userName = draft.name || '';
    } catch {}
}

function clearBallotDraft() {
    try { sessionStorage.removeItem(BALLOT_DRAFT_KEY); } catch {}
}

window.updateUserName = function(val) {
    userName = val;
    saveBallotDraft();
};

window.selectRepresentative = function(repName) {
    selectedRepresentative = repName;
    resetAllocations();
    saveBallotDraft();
    renderVotingCard();
};

window.changeVote = function(participantId, delta) {
    if (currentVotingSubPage !== 'voting' || voteSubmitting) return;
    // Если артист пытается голосовать за свой номер
    if (currentAuthUser && currentAuthUser.role === 'artist') {
        const blockedIds = currentAuthUser.blockedParticipantIds || calculateBlockedIdsForArtist(currentAuthUser.artistData, participantsData);
        if (blockedIds.includes(participantId)) {
            return;
        }
    }

    const current = userAllocations[participantId] || 0;
    const used = getUsedVotesCount();

    if (delta > 0) {
        if (used >= TOTAL_USER_VOTES) return;
        if (current >= MAX_VOTES_PER_PARTICIPANT) return;
        userAllocations[participantId] = current + 1;
    } else if (delta < 0) {
        if (current > 0) {
            userAllocations[participantId] = current - 1;
        }
    }
    
    // Плавное обновление счетчиков без пересоздания DOM инпута
    saveBallotDraft();
    updateVoteUIOnly(participantId);
};

function updateVoteUIOnly(targetParticipantId) {
    const usedVotes = getUsedVotesCount();
    const remainingVotes = TOTAL_USER_VOTES - usedVotes;

    // Обновляем общий счетчик
    const remainEl = document.getElementById('remaining-votes-counter');
    if (remainEl) {
        remainEl.innerText = remainingVotes;
        remainEl.className = `text-2xl font-bold font-mono ${remainingVotes === 0 ? 'text-amber-300/45' : 'text-amber-200'}`;
    }

    const reviewBtn = document.getElementById('review-vote-btn');
    if (reviewBtn) reviewBtn.disabled = usedVotes === 0;

    const participants = participantsData || DEFAULT_PARTICIPANTS;
    const artistBlockedIds = (currentAuthUser && currentAuthUser.role === 'artist') 
        ? (currentAuthUser.blockedParticipantIds || calculateBlockedIdsForArtist(currentAuthUser.artistData, participants))
        : [];

    participants.forEach(p => {
        if (artistBlockedIds.includes(p.id)) return;

        const count = userAllocations[p.id] || 0;
        const countEl = document.getElementById(`vote-count-${p.id}`);
        if (countEl) {
            countEl.innerText = count;
            countEl.className = `w-6 text-center font-mono font-bold text-base ${count > 0 ? 'text-amber-200' : 'text-slate-500'}`;
        }
        const rowEl = document.getElementById(`vote-row-${p.id}`);
        if (rowEl) {
            if (count > 0) {
                rowEl.className = 'flex items-center justify-between bg-[#631724] border border-amber-300/40 p-3 rounded-xl transition';
            } else {
                rowEl.className = 'flex items-center justify-between bg-[#143627] border border-amber-300/15 p-3 rounded-xl transition';
            }
        }
        const plusBtn = document.getElementById(`vote-plus-${p.id}`);
        const minusBtn = document.getElementById(`vote-minus-${p.id}`);
        const canAdd = remainingVotes > 0 && count < MAX_VOTES_PER_PARTICIPANT;
        const canSub = count > 0;
        if (plusBtn) {
            plusBtn.className = `w-8 h-8 flex items-center justify-center bg-[#102c1f] border border-amber-300/20 text-amber-200 font-bold rounded-lg ${!canAdd ? 'opacity-30 cursor-not-allowed' : 'hover:bg-amber-300/15 active:scale-95'} transition`;
        }
        if (minusBtn) {
            minusBtn.className = `w-8 h-8 flex items-center justify-center bg-[#102c1f] border border-amber-300/20 text-amber-200 font-bold rounded-lg ${!canSub ? 'opacity-30 cursor-not-allowed' : 'hover:bg-amber-300/15 active:scale-95'} transition`;
        }
    });
}

window.navigateToVotingSubPage = function(subPage) {
    if (voteSubmitting) return;
    currentVotingSubPage = subPage;
    saveBallotDraft();
    renderVotingCard();
};

function getBlockedVoteIds(participants) {
    const blocked = currentAuthUser?.role === 'artist'
        ? currentAuthUser.blockedParticipantIds || calculateBlockedIdsForArtist(currentAuthUser.artistData, participants)
        : [];
    if (isNational && selectedRepresentative) {
        const countryIds = participants
            .filter(p => p.country?.toLowerCase() === selectedRepresentative.toLowerCase() ||
                p.id === selectedRepresentative || p.name === selectedRepresentative)
            .map(p => p.id);
        return [...blocked, ...countryIds].map(String);
    }
    return blocked.map(String);
}

function getBallotRows() {
    const participants = participantsData.length ? participantsData : DEFAULT_PARTICIPANTS;
    const blocked = new Set(getBlockedVoteIds(participants));
    return participants
        .filter(p => !blocked.has(String(p.id)) && userAllocations[p.id] > 0)
        .map(participant => ({ participant, count: userAllocations[participant.id] }));
}

window.reviewVote = function() {
    if (currentVotingSubPage !== 'voting' || !getBallotRows().length) return;
    currentVotingSubPage = 'confirm';
    voteSubmitError = '';
    saveBallotDraft();
    renderVotingCard();
    document.getElementById('vote-confirm-title')?.focus();
};

window.editVote = function() {
    if (voteSubmitting) return;
    currentVotingSubPage = 'voting';
    voteSubmitError = '';
    saveBallotDraft();
    renderVotingCard();
    document.getElementById('review-vote-btn')?.focus();
};

window.submitVote = async function() {
    if (currentVotingSubPage !== 'confirm' || voteSubmitting || systemState.status !== 'open' ||
        !systemState.sessionId || (systemState.endsAt && new Date(systemState.endsAt).getTime() <= Date.now()) ||
        (isNational && !selectedRepresentative)) return;

    const rows = getBallotRows();
    const allocations = Object.fromEntries(rows.map(({ participant, count }) => [participant.id, count]));
    const totalUsed = rows.reduce((sum, { count }) => sum + count, 0);
    if (!totalUsed || totalUsed > TOTAL_USER_VOTES ||
        rows.some(({ count }) => !Number.isInteger(count) || count > MAX_VOTES_PER_PARTICIPANT)) {
        voteSubmitError = 'Проверьте распределение голосов.';
        renderVotingCard();
        return;
    }

    const sessionId = systemState.sessionId;
    const nowIso = new Date().toISOString();
    const votePayload = {
        voterName: userName.trim() || currentAuthUser?.displayName || currentAuthUser?.login ||
            currentAuthUser?.email || 'Зритель ' + Math.floor(100 + Math.random() * 900),
        allocations,
        totalVotesGiven: totalUsed,
        isNational,
        representative: selectedRepresentative || null,
        sessionId,
        userEmail: currentAuthUser?.email || null,
        userRole: currentAuthUser?.role || 'user',
        artistName: currentAuthUser?.role === 'artist' ? currentAuthUser.displayName : null,
        createdAt: nowIso,
        timestamp: nowIso
    };

    voteSubmitting = true;
    voteSubmitError = '';
    renderVotingCard();
    try {
        const savedVote = await withLoader(submitVoteToService(votePayload), 'Отправляем ваши голоса…');
        try {
            localStorage.setItem('harivision_my_vote_id', String(savedVote.id));
            localStorage.setItem('harivision_voted_session', sessionId);
        } catch {}
        if (systemState.sessionId === sessionId) {
            currentVotingSubPage = 'home';
            resetAllocations();
            clearBallotDraft();
        }
    } catch (error) {
        console.warn('Vote submission failed:', error);
        if (systemState.sessionId === sessionId) {
            voteSubmitError = 'Сохранение голосов не подтверждено. Проверьте соединение и попробуйте ещё раз.';
        }
    } finally {
        voteSubmitting = false;
        renderVotingCard();
        document.getElementById(voteSubmitError ? 'vote-submit-error' : 'vote-result-title')?.focus();
    }
};

function getHeartSVG(extraClass = "w-10 h-10") {
    return `
        <svg class="${extraClass} inline-block heart-poly" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <polygon points="12,6 7.5,3.5 3,7.5 12,12.5" fill="#d42657" opacity="0.95" />
            <polygon points="12,6 12,12.5 21,7.5 16.5,3.5" fill="#f6d0a4" opacity="1.0" />
            <polygon points="3,7.5 12,21.5 12,12.5" fill="#8f1035" opacity="0.9" />
            <polygon points="21,7.5 12,12.5 12,21.5" fill="#1b7454" opacity="0.95" />
        </svg>
    `;
}

// Фирменная 4-лучевая звезда из референса Winter 2027
function getSparkleSVG() {
    return `
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 1 Q13.1 10.9 22 12 Q13.1 13.1 12 23 Q10.9 13.1 2 12 Q10.9 10.9 12 1 Z" fill="currentColor" opacity="0.82" />
        </svg>
    `;
}

// -------------------------------------------------------------
// РЕНДЕР ГЛАВНОГО КОНТЕЙНЕРА И СТРАНИЦ
// -------------------------------------------------------------
// -------------------------------------------------------------
// ЭКРАНЫ ЗАГРУЗКИ (loader.js): пока база не ответила и кэша нет,
// вместо пустых разделов показываем анимацию «загружаем».
// -------------------------------------------------------------
function withLoader(promise, label) {
    return window.HBULoader ? window.HBULoader.track(promise, label) : promise;
}

// Поиск на главной (home-search.js): данные берёт из текущего состояния портала.
const homeSearch = createHomeSearch({
    getData: () => ({
        contests: contestsData,
        news: newsData,
        artists: artistProfilesData,
        calendar: calendarNotesData
    }),
    navigate: (view, param) => navigateToView(view, param),
    openNews: (id) => openNewsModal(id),
    openCalendarDay: (date) => {
        navigateToView('calendar');
        setTimeout(() => window.openCalendarDayModal(date), 50);
    }
});

let dataWaitExpired = false;
function showAvailableView() {
    if (document.querySelector('#portal-view-container[data-hbu-loading]')) renderMainView();
}
const dataWaitTimer = setTimeout(() => {
    dataWaitExpired = true;
    showAvailableView();
}, 4000);
onInitialSync(() => {
    clearTimeout(dataWaitTimer);
    setTimeout(showAvailableView, 0);
});

function isDataReady() {
    return dataWaitExpired || isInitialSyncDone() ||
        contestsData.length > 0 || newsData.length > 0 || artistProfilesData.length > 0;
}

// Раздел-деталь открыт по ссылке, а нужного сезона/артиста ещё нет в кэше: ждём базу,
// а не показываем «не найдено».
function isDetailPending() {
    if (dataWaitExpired || isInitialSyncDone()) return false;
    if (currentPortalView === 'contest-detail') return !contestsData.some(c => c.id === selectedContestId);
    if (currentPortalView === 'artist-detail') return !artistProfilesData.some(a => a.id === selectedArtistId);
    return false;
}

function renderMainView() {
    lastRenderedContentHash = getVisibleStateHash();
    const container = document.getElementById('portal-view-container');
    if (!container) {
        if (document.getElementById('app-card')) {
            renderVotingCard();
        }
        return;
    }

    updateSideMenuContests();

    if (window.HBULoader && currentPortalView !== 'home' && currentPortalView !== 'voting' &&
        (!isDataReady() || isDetailPending())) {
        // Не перерисовываем тот же экран загрузки на каждое обновление состояния,
        // иначе анимация и счётчик касаний сбрасываются.
        if (container.dataset.hbuLoading !== currentPortalView) {
            container.innerHTML = window.HBULoader.viewHTML(currentPortalView);
            container.dataset.hbuLoading = currentPortalView;
        }
        return;
    }
    delete container.dataset.hbuLoading;

    if (currentPortalView === 'home') {
        const searchSnap = homeSearch.snapshot();
        container.innerHTML = getHomeHTML();
        homeSearch.restore(searchSnap);
    } else if (currentPortalView === 'contests') {
        container.innerHTML = getContestsListHTML();
    } else if (currentPortalView === 'contest-detail') {
        container.innerHTML = getContestDetailHTML(selectedContestId);
    } else if (currentPortalView === 'news') {
        container.innerHTML = getNewsHTML();
    } else if (currentPortalView === 'calendar') {
        container.innerHTML = getCalendarPageHTML();
    } else if (currentPortalView === 'artists') {
        container.innerHTML = getArtistsListHTML();
    } else if (currentPortalView === 'artist-detail') {
        container.innerHTML = getArtistDetailHTML(selectedArtistId);
    } else if (currentPortalView === 'voting') {
        container.innerHTML = getVotingPageHTML();
        renderVotingCard();
    }
}

function updateSideMenuContests() {
    const listEl = document.getElementById('side-menu-contests-list');
    if (!listEl) return;
    if (contestsData.length === 0) {
        listEl.innerHTML = '<div class="text-[11px] text-slate-500 py-2 px-3">Сезоны ещё не добавлены</div>';
        return;
    }
    listEl.innerHTML = contestsData.map(c => `
        <button onclick="navigateToView('contest-detail', '${c.id}'); toggleSideMenu(false);" class="w-full text-left text-xs text-slate-300 hover:text-amber-300 py-1.5 px-3 rounded-lg hover:bg-amber-500/10 transition flex items-center justify-between">
            <span class="truncate">${c.title}</span>
            <span class="text-[9px] font-mono font-bold text-amber-500/80">${c.date || ''}</span>
        </button>
    `).join('');
}

// -------------------------------------------------------------
// ШАБЛОН ГЛАВНОЙ СТРАНИЦЫ (HOME)
// -------------------------------------------------------------
function getHomeHTML() {
    const fId = systemState.featuredContestId || 'auto';
    const recentContests = [...contestsData].sort((a, b) => contestTime(b) - contestTime(a));
    const pinnedContest = fId === 'auto-live'
        ? recentContests.find(c => c.status === 'live')
        : recentContests.find(c => c.id === fId);
    const featuredContest = pinnedContest ||
        recentContests.find(c => c.status === 'completed') || recentContests[0] || {};

    const completedContests = contestsData.filter(c => c.status === 'completed');
    const sortedNews = sortNewsDescending(newsData);
    const latestNews = sortedNews.slice(0, 3);
    const isLive = featuredContest.status === 'live';
    const isCompleted = featuredContest.status === 'completed';

    const hasContest = Boolean(featuredContest && featuredContest.id);

    const statusLabel = hasContest
        ? (isLive ? 'Прямой эфир' : (isCompleted ? (fId === 'auto' ? 'Последний завершённый сезон' : 'Официальный сезон') : 'Предстоящий выпуск'))
        : 'Performance Contest';

    return `
        <div class="flex flex-col gap-12 page-fade">
            ${homeSearch.html()}

            <!-- Главный баннер в оригинальной композиции HariVision + бордово-хвойная палитра, снег и рождественские детали -->
            <section data-snow-banner="hero" class="hbu-hero-stage hbu-aurora relative rounded-3xl overflow-hidden p-7 pt-10 sm:p-10 sm:pt-12 md:p-12 md:pt-14">
                ${renderHollyCornerSVG('top-left')}
                ${renderHangingBaublesHTML()}
                <div class="hbu-corner bottom-4 right-4 text-amber-200/80 z-10">${getSparkleSVG()}</div>

                <div class="relative z-10 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-8 lg:gap-10">
                    <!-- Основная часть баннера (оригинальная структура HariVision) -->
                    <div class="flex-1 flex flex-col items-start gap-4 min-w-0">
                        <div class="flex flex-wrap items-center gap-2 text-xs text-amber-200/90">
                            <span class="text-amber-200" aria-hidden="true">❄</span>
                            <span class="hbu-eyebrow text-[10px] uppercase text-amber-300">${statusLabel}</span>
                            ${hasContest && featuredContest.date ? `<span aria-hidden="true" class="text-amber-300/45">·</span><span class="font-mono text-amber-100/85">${featuredContest.date}</span>` : `<span aria-hidden="true" class="text-amber-300/45">·</span><span class="font-serif italic text-amber-200">Winter Season</span>`}
                        </div>

                        <h1 class="hbu-display-italic hbu-gold-text text-4xl sm:text-5xl md:text-6xl leading-[1.06]">
                            ${hasContest ? (featuredContest.title || 'HariVision Contest') : 'HariVision'}
                        </h1>

                        ${hasContest && featuredContest.slogan ? `
                            <div class="hbu-season-rule text-sm sm:text-base font-serif italic text-amber-200/95">
                                <span>«${featuredContest.slogan}»</span>
                            </div>
                        ` : `
                            <div class="hbu-season-rule text-sm sm:text-base font-serif italic text-amber-200/95">
                                <span>Performance Contest · Festive Edition</span>
                            </div>
                        `}

                        <p class="text-amber-50/85 text-sm sm:text-[15px] max-w-2xl leading-relaxed">
                            ${hasContest ? (featuredContest.description ? renderRichInline(featuredContest.description) : 'Официальный музыкальный смотр Haribo Broadcasting Union: живые выступления, летопись сезонов и интерактивное голосование зрителей.') : 'Официальная платформа интерактивного зрительского голосования, архива сезонов и прямых трансляций Haribo Broadcasting Union.'}
                        </p>

                        ${hasContest && featuredContest.winner ? `
                            <div class="flex items-center gap-3 bg-[#143627]/90 px-4 py-3 rounded-2xl backdrop-blur-md shadow-lg">
                                <span class="text-lg" aria-hidden="true">🏆</span>
                                <div class="text-xs leading-relaxed">
                                    <span class="text-amber-300 font-semibold">Победитель сезона:</span>
                                    <span class="text-amber-50 font-bold ml-1">${featuredContest.winner.artist}</span>
                                    <span class="text-slate-200">(${featuredContest.winner.country} — «${featuredContest.winner.song}», <span class="font-mono text-amber-200">${featuredContest.winner.points}</span> pts)</span>
                                </div>
                            </div>
                        ` : ''}

                        <div class="flex flex-wrap items-center gap-3 pt-2">
                            <button onclick="navigateToView('voting')" class="hbu-cta-primary hbu-shine px-6 py-3.5 rounded-xl font-extrabold text-xs uppercase tracking-widest whitespace-nowrap">
                                Перейти к голосованию
                            </button>
                            ${hasContest ? `
                                <button onclick="navigateToView('contest-detail', '${featuredContest.id}')" class="hbu-cta-velvet px-5 py-3.5 rounded-xl font-semibold text-xs tracking-wider whitespace-nowrap">
                                    Подробнее о сезоне
                                </button>
                            ` : ''}
                            <button onclick="navigateToView('calendar')" class="hbu-cta-velvet px-5 py-3.5 rounded-xl font-semibold text-xs tracking-wider whitespace-nowrap">
                                Календарь
                            </button>
                            <button onclick="navigateToView('contests')" class="px-3 py-3 text-xs font-semibold text-amber-200/90 hover:text-amber-100 transition whitespace-nowrap">
                                Все сезоны &rarr;
                            </button>
                        </div>
                    </div>

                    <!-- Правая компактная витрина площадки (оригинальная композиция в тёмно-зелёном хвойном бархате) -->
                    <div class="w-full lg:w-72 shrink-0 flex flex-col items-center text-center bg-[#143627]/85 rounded-2xl p-6 backdrop-blur-xl shadow-2xl gap-3.5 mt-2 lg:mt-6">
                        <div class="logo-badge w-16 h-16 rounded-2xl bg-[#3b0e17]/90 flex items-center justify-center">
                            ${getHeartSVG("w-9 h-9")}
                        </div>
                        <div class="w-full min-w-0">
                            <div class="hbu-eyebrow text-[9px] uppercase text-amber-300/85">${hasContest ? 'Площадка сезона' : 'Статус платформы'}</div>
                            <div class="hbu-display text-xl text-amber-50 truncate mt-1">${hasContest ? (featuredContest.hostCity || 'TBD') : 'HBU Live Hub'}</div>
                            <div class="text-xs text-amber-100/75 truncate mt-0.5">${hasContest ? ('Арена: ' + (featuredContest.venue || 'TBD')) : 'Платформа готова к приёму голосов'}</div>
                        </div>
                        <div class="w-full pt-3 border-t border-amber-300/15 flex items-center justify-between text-[11px]">
                            <span class="text-amber-200/70 font-medium">Статус</span>
                            <span class="font-bold uppercase tracking-wider ${hasContest && isLive ? 'text-pine-300' : 'text-amber-200'}">
                                ${hasContest ? (isLive ? 'В эфире' : (isCompleted ? 'Завершён' : 'Скоро')) : 'Онлайн'}
                            </span>
                        </div>
                    </div>
                </div>
            </section>

            <!-- Раздел: Новости и пресс-релизы -->
            <section class="flex flex-col gap-6">
                <div class="flex items-end justify-between border-b border-amber-300/15 pb-4">
                    <div>
                        <div class="hbu-eyebrow text-[10px] text-amber-300 uppercase">Официальный вестник</div>
                        <h2 class="hbu-display text-2xl md:text-3xl text-amber-50 mt-1">Последние новости</h2>
                    </div>
                    <button onclick="navigateToView('news')" class="text-xs font-semibold text-amber-300 hover:text-amber-100 transition flex items-center gap-1 whitespace-nowrap">
                        <span>Все новости</span>
                        <span>&rarr;</span>
                    </button>
                </div>

                ${latestNews.length === 0 ? `
                    <div class="text-center py-12 bg-[#3b0e17]/80 border border-amber-300/15 rounded-3xl p-6">
                        <div class="hbu-display text-lg text-amber-100">Новости пока не опубликованы</div>
                        <div class="text-xs text-slate-400 mt-1.5">Официальные статьи и пресс-релизы появятся здесь после публикации администратором.</div>
                    </div>
                ` : `
                    <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
                        ${latestNews.map(n => `
                            <article onclick="openNewsModal('${n.id}')" class="bg-[#3b0e17]/88 hover:bg-[#143627] border border-amber-300/18 hover:border-amber-300/40 rounded-2xl overflow-hidden backdrop-blur-xl transition shadow-xl cursor-pointer flex flex-col justify-between group">
                                ${n.coverImage ? `
                                    <div class="w-full h-44 overflow-hidden relative bg-[#143627]">
                                        <img src="${n.coverImage}" alt="${esc(n.title)}" class="w-full h-full object-cover group-hover:scale-105 transition duration-500" />
                                        <div class="absolute inset-0 bg-gradient-to-t from-[#3b0e17]/75 via-transparent to-transparent"></div>
                                        ${n.videoUrl ? `
                                            <div class="absolute bottom-3 right-3 bg-crimson-600/90 backdrop-blur-md px-2.5 py-1 rounded-lg border border-white/25 text-[10px] font-bold text-white uppercase tracking-wider">
                                                ▶ Видео
                                            </div>
                                        ` : ''}
                                    </div>
                                ` : (n.videoUrl ? `
                                    <div class="w-full h-44 overflow-hidden relative bg-gradient-to-br from-[#230812] to-[#0a1c16] flex items-center justify-center border-b border-amber-300/15 transition">
                                        <div class="text-center flex flex-col items-center gap-2">
                                            <div class="w-11 h-11 rounded-full bg-crimson-600/25 border border-amber-300/35 flex items-center justify-center text-amber-200 text-sm">▶</div>
                                            <span class="text-[11px] font-semibold text-amber-200">Смотреть видео</span>
                                        </div>
                                    </div>
                                ` : '')}

                                <div class="p-6 flex flex-col justify-between flex-grow">
                                    <div>
                                        <div class="flex items-center gap-2 text-[11px] text-amber-300/80 mb-2">
                                            <span>${esc(n.category || n.tag || 'Новость')}</span>
                                            <span aria-hidden="true" class="text-amber-300/40">·</span>
                                            <span class="font-mono text-slate-400">${esc(n.date || '')}</span>
                                        </div>
                                        <h3 class="hbu-display text-lg text-amber-50 group-hover:text-amber-200 transition line-clamp-2 mb-2">${esc(n.title)}</h3>
                                        <p class="text-xs text-slate-300 font-normal leading-relaxed line-clamp-3">${renderRichInline(n.summary)}</p>
                                    </div>

                                    <div>
                                        ${renderNewsCardReactionsHTML(n)}
                                        <div class="pt-3 mt-3 border-t border-amber-300/12 flex items-center justify-between text-xs font-semibold text-amber-300 group-hover:text-amber-200">
                                            <span>Читать</span>
                                            <span>&rarr;</span>
                                        </div>
                                    </div>
                                </div>
                            </article>
                        `).join('')}
                    </div>
                `}
            </section>

            <!-- Раздел: Зал славы и победители прошлых сезонов -->
            ${completedContests.length > 0 ? `
                <section class="flex flex-col gap-6">
                    <div class="border-b border-amber-300/15 pb-4">
                        <div class="hbu-eyebrow text-[10px] text-amber-300 uppercase">Летопись HariVision</div>
                        <h2 class="hbu-display text-2xl md:text-3xl text-amber-50 mt-1">Победители прошлых сезонов</h2>
                    </div>

                    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                        ${completedContests.map(c => `
                            <article onclick="navigateToView('contest-detail', '${c.id}')" class="hbu-aurora relative bg-[#3b0e17]/90 hover:bg-[#143627] border border-amber-300/18 hover:border-amber-300/40 p-6 md:p-7 rounded-2xl backdrop-blur-xl transition shadow-xl cursor-pointer flex flex-col justify-between">
                                <div>
                                    <div class="flex items-center gap-2 text-xs text-amber-300/85 mb-2.5">
                                        <span class="font-mono">${esc(c.date || '')}</span>
                                        ${c.hostCity ? `<span aria-hidden="true" class="text-amber-300/40">·</span><span>${esc(c.hostCity)}</span>` : ''}
                                    </div>

                                    <h3 class="hbu-display text-xl text-amber-50 mb-1">${esc(c.title)}</h3>
                                    ${c.slogan ? `<div class="font-serif italic text-sm text-amber-200/85 mb-4">«${esc(c.slogan)}»</div>` : '<div class="mb-4"></div>'}
                                </div>

                                ${c.winner ? `
                                    <div class="bg-[#143627]/90 border border-amber-300/18 p-4 rounded-xl flex items-center justify-between gap-4">
                                        <div class="min-w-0">
                                            <div class="text-[10px] text-amber-300 font-semibold uppercase tracking-wider">Победитель</div>
                                            <div class="text-sm font-bold text-amber-50 truncate mt-0.5">${esc(c.winner.country)}: ${esc(c.winner.artist)}</div>
                                            <div class="text-xs text-slate-300 italic truncate">«${esc(c.winner.song)}»</div>
                                        </div>
                                        <div class="text-right font-mono shrink-0">
                                            <span class="text-lg font-bold text-amber-200">${esc(c.winner.points)}</span>
                                            <span class="text-[10px] text-slate-400 block uppercase">Public Pts</span>
                                        </div>
                                    </div>
                                ` : ''}
                            </article>
                        `).join('')}
                    </div>
                </section>
            ` : ''}
        </div>
    `;
}

// -------------------------------------------------------------
// СОРТИРОВКА СПИСКОВ (сезоны, новости, артисты). Выбор запоминается в браузере.
// -------------------------------------------------------------
const LIST_SORT_OPTIONS = {
    contests: [
        { key: 'new', label: 'Сначала новые' },
        { key: 'old', label: 'Сначала старые' },
        { key: 'az', label: 'По названию' }
    ],
    news: [
        { key: 'new', label: 'Сначала новые' },
        { key: 'old', label: 'Сначала старые' },
        { key: 'popular', label: 'Популярные' },
        { key: 'az', label: 'По названию' }
    ],
    artists: [
        { key: 'az', label: 'А → Я' },
        { key: 'za', label: 'Я → А' },
        { key: 'wins', label: 'Больше побед' },
        { key: 'count', label: 'Больше участий' }
    ]
};

const LIST_SORT_STORAGE_KEY = 'harivision_list_sort';
const listSort = (() => {
    const defaults = { contests: 'new', news: 'new', artists: 'az' };
    try {
        const saved = JSON.parse(localStorage.getItem(LIST_SORT_STORAGE_KEY) || '{}');
        Object.keys(defaults).forEach(k => {
            if (LIST_SORT_OPTIONS[k].some(o => o.key === saved[k])) defaults[k] = saved[k];
        });
    } catch (e) {}
    return defaults;
})();

window.setListSort = function(section, key) {
    if (!LIST_SORT_OPTIONS[section] || !LIST_SORT_OPTIONS[section].some(o => o.key === key)) return;
    listSort[section] = key;
    try { localStorage.setItem(LIST_SORT_STORAGE_KEY, JSON.stringify(listSort)); } catch (e) {}
    renderMainView();
};

function renderSortBar(section) {
    return `
        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Сортировка">
            <span class="text-[10px] font-bold uppercase tracking-widest text-amber-300/75 mr-1">Сортировка:</span>
            ${LIST_SORT_OPTIONS[section].map(o => `
                <button type="button" onclick="setListSort('${section}', '${o.key}')" aria-pressed="${listSort[section] === o.key}" class="text-[11px] font-semibold uppercase tracking-wider px-3 py-1.5 rounded-xl transition ${
                    listSort[section] === o.key
                        ? 'bg-amber-300/15 text-amber-100 border border-amber-300/55'
                        : 'bg-[#143627] text-slate-300 hover:text-amber-50 border border-amber-300/15'
                }">${o.label}</button>
            `).join('')}
        </div>
    `;
}

const ruCollator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

// Дата сезона — свободный текст («8 июля 2026»); запасной ключ — timestamp в id.
function contestTime(c) {
    const fromDate = parseRuDate(c && c.date);
    if (fromDate) return fromDate;
    const m = String((c && c.id) || '').match(/(\d{10,})/);
    return m ? parseInt(m[1], 10) : 0;
}

function sortContests(list) {
    const arr = [...list];
    const mode = listSort.contests;
    if (mode === 'az') return arr.sort((a, b) => ruCollator.compare(a.title || '', b.title || ''));
    const dir = mode === 'old' ? 1 : -1;
    return arr.sort((a, b) => (contestTime(a) - contestTime(b)) * dir);
}

function reactionsTotal(n) {
    return Object.values((n && n.reactions) || {}).reduce((sum, v) => sum + (Number(v) || 0), 0);
}

function sortNewsList(list) {
    const mode = listSort.news;
    if (mode === 'new') return sortNewsDescending(list);
    if (mode === 'old') return sortNewsDescending(list).reverse();
    if (mode === 'popular') return sortNewsDescending(list).sort((a, b) => reactionsTotal(b) - reactionsTotal(a));
    return [...list].sort((a, b) => ruCollator.compare(a.title || '', b.title || ''));
}

function sortArtists(list) {
    const arr = [...list];
    const mode = listSort.artists;
    if (mode === 'az' || mode === 'za') {
        const dir = mode === 'za' ? -1 : 1;
        return arr.sort((a, b) => ruCollator.compare(a.name || '', b.name || '') * dir);
    }
    const stats = new Map(arr.map(a => [a.id, computeArtistStats(a, contestsData)]));
    const field = mode === 'wins' ? 'wins' : 'participations';
    return arr.sort((a, b) => (stats.get(b.id)[field] - stats.get(a.id)[field]) || ruCollator.compare(a.name || '', b.name || ''));
}

// -------------------------------------------------------------
// ШАБЛОН СПИСКА ВСЕХ СЕЗОНОВ (CONTESTS LIST)
// -------------------------------------------------------------
function getContestsListHTML() {
    const sortedContests = sortContests(contestsData);
    return `
        <div class="flex flex-col gap-8 page-fade">
            <div class="flex flex-col md:flex-row justify-between items-start md:items-end gap-4 border-b border-amber-300/15 pb-5">
                <div>
                    <div class="hbu-eyebrow text-[10px] text-amber-300 uppercase">Летопись конкурса</div>
                    <h1 class="hbu-display text-3xl md:text-4xl text-amber-50 mt-1">Все сезоны HariVision</h1>
                </div>
                <div class="text-xs text-slate-300 font-medium">
                    Всего изданий: <strong class="text-amber-200 font-mono">${contestsData.length}</strong>
                </div>
            </div>

            ${contestsData.length > 1 ? renderSortBar('contests') : ''}

            <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                ${contestsData.length === 0 ? `
                    <div class="col-span-1 md:col-span-2 text-center py-16 bg-[#3b0e17]/80 border border-amber-300/15 rounded-2xl p-8">
                        <div class="text-base font-bold text-amber-50 uppercase tracking-wider">Сезоны ещё не добавлены</div>
                        <p class="text-xs text-slate-400 mt-2 max-w-md mx-auto">Список конкурсов пуст. Администратор может создать новые сезоны через панель управления.</p>
                    </div>
                ` : sortedContests.map(c => `
                    <article onclick="navigateToView('contest-detail', '${c.id}')" class="hbu-aurora relative bg-[#3b0e17]/90 hover:bg-[#143627] border border-amber-300/18 hover:border-amber-300/40 p-6 md:p-8 rounded-2xl backdrop-blur-xl transition shadow-xl cursor-pointer flex flex-col justify-between group">
                        <div>
                            <div class="flex items-center justify-between gap-2 text-xs mb-3">
                                <span class="font-mono text-amber-300/90">${esc(c.date || '2026')}</span>
                                <span class="text-[11px] font-semibold uppercase tracking-wider ${
                                    c.status === 'live' ? 'text-pine-300' :
                                    (c.status === 'completed' ? 'text-amber-300/80' : 'text-slate-400')
                                }">
                                    ${c.status === 'live' ? 'Прямой эфир' : (c.status === 'completed' ? 'Завершён' : 'Предстоящий')}
                                </span>
                            </div>

                            <h2 class="hbu-display text-2xl text-amber-50 group-hover:text-amber-200 transition mb-1">${esc(c.title)}</h2>
                            ${c.slogan ? `<div class="font-serif italic text-sm text-amber-200/85 mb-3">«${esc(c.slogan)}»</div>` : '<div class="mb-3"></div>'}
                            <p class="text-xs text-slate-300 font-normal leading-relaxed line-clamp-3 mb-4">${renderRichInline(c.description)}</p>
                        </div>

                        <div class="pt-4 border-t border-amber-300/12 flex items-center justify-between text-xs text-slate-400">
                            <div><span class="text-slate-400">Город:</span> <span class="text-slate-200 font-medium">${esc(c.hostCity || 'TBD')}</span></div>
                            <span class="font-semibold text-amber-300 group-hover:text-amber-200 group-hover:translate-x-0.5 transition">Открыть &rarr;</span>
                        </div>
                    </article>
                `).join('')}
            </div>
        </div>
    `;
}

// -------------------------------------------------------------
// РАЗДЕЛ «АРТИСТЫ» — вся разметка и расчёт статистики живут в artist-views.js
// (профили карьеры artistProfiles; не путать с логин-аккаунтами исполнителей).
// -------------------------------------------------------------
const artistViews = createArtistViews({ renderVideoPlayerHTML });
let artistHistoryOrder = 'asc'; // 'asc' — от первых выступлений к последним (как в примере из ТЗ)

window.toggleArtistHistoryOrder = function() {
    artistHistoryOrder = artistHistoryOrder === 'asc' ? 'desc' : 'asc';
    renderMainView();
};

function getArtistsListHTML() {
    const toolbar = artistProfilesData.length > 1 ? renderSortBar('artists') : '';
    return artistViews.getArtistsListHTML(sortArtists(artistProfilesData), contestsData, toolbar);
}

function getArtistDetailHTML(artistId) {
    return artistViews.getArtistDetailHTML(artistId, artistProfilesData, contestsData, { order: artistHistoryOrder });
}

// -------------------------------------------------------------
// ШАБЛОН ДЕТАЛЬНОЙ СТРАНИЦЫ СЕЗОНА (CONTEST DETAIL)
// -------------------------------------------------------------
function getContestDetailHTML(contestId) {
    const c = contestsData.find(item => item.id === contestId) || contestsData[0];
    if (!c) return `<div class="text-center py-20 text-slate-400">Конкурс не найден</div>`;

    return `
        <div class="flex flex-col gap-8 page-fade">
            <!-- Шапка сезона -->
            <div data-snow-banner="contest" class="hbu-aurora relative overflow-hidden flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-[#3b0e17]/90 border border-amber-300/20 p-6 pt-9 md:p-8 md:pt-10 rounded-2xl backdrop-blur-xl">
                ${renderHollyCornerSVG('top-right')}
                <div class="relative z-10">
                    <button onclick="navigateToView('contests')" class="text-xs font-semibold text-amber-300 hover:text-amber-100 uppercase tracking-wider mb-2 flex items-center gap-1 transition">
                        &larr; Все сезоны
                    </button>
                    <h1 class="hbu-display hbu-gold-text text-3xl md:text-4xl">${esc(c.title)}</h1>
                    ${c.slogan ? `<div class="font-serif italic text-base text-amber-200/90 mt-1">«${esc(c.slogan)}»</div>` : ''}
                </div>

                <div class="relative z-10 flex flex-wrap gap-2">
                    <button onclick="navigateToView('voting')" class="hbu-cta-primary hbu-shine px-6 py-3 rounded-xl text-xs font-extrabold uppercase tracking-widest">
                        Голосовать
                    </button>
                </div>
            </div>

            <!-- Основная информация и медиа -->
            <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <!-- Описание и ведущие -->
                <div class="lg:col-span-2 bg-[#3b0e17]/90 border border-amber-300/18 p-6 md:p-8 rounded-2xl backdrop-blur-xl flex flex-col gap-6">
                    <div>
                        <h2 class="hbu-eyebrow text-[10px] text-amber-300 uppercase mb-3">О событии</h2>
                        <div class="text-sm text-slate-200 leading-relaxed font-normal">${c.description ? renderRichText(c.description) : 'Информация о сезоне обновляется.'}</div>
                    </div>

                    ${c.videoUrl ? `
                        <div>
                            <h2 class="hbu-eyebrow text-[10px] text-amber-300 uppercase mb-3">Официальная видеозапись / Рекап</h2>
                            <div class="relative w-full aspect-video bg-black rounded-2xl overflow-hidden border border-amber-300/20 shadow-xl">
                                <iframe class="w-full h-full" src="${c.videoUrl}" frameborder="0" allow="autoplay; encrypted-media" allowfullscreen></iframe>
                            </div>
                        </div>
                    ` : ''}

                    <!-- Факты "What do we know so far?" -->
                    ${c.knownDetails && c.knownDetails.length > 0 ? `
                        <div class="bg-[#143627] border border-amber-300/18 p-6 rounded-2xl">
                            <h2 class="hbu-display text-lg text-amber-100 mb-4">What do we know so far?</h2>
                            <ul class="space-y-2.5 text-xs text-slate-300">
                                ${c.knownDetails.map(detail => `
                                    <li class="flex items-start gap-2.5">
                                        <span class="text-amber-300 font-bold mt-0.5">✦</span>
                                        <span>${detail}</span>
                                    </li>
                                `).join('')}
                            </ul>
                        </div>
                    ` : ''}
                </div>

                <!-- Метаданные (Город, Зал, Победитель) -->
                <div class="flex flex-col gap-6">
                    <div class="bg-[#3b0e17]/90 border border-amber-300/18 p-6 rounded-2xl backdrop-blur-xl flex flex-col gap-4 text-xs">
                        <h2 class="hbu-eyebrow text-[10px] text-amber-300 uppercase border-b border-amber-300/15 pb-2.5">Детали организации</h2>
                        
                        <div>
                            <span class="text-slate-400 block text-[10px] uppercase font-semibold tracking-wider">Город и Страна</span>
                            <span class="text-amber-50 font-semibold text-sm">${esc(c.hostCity || 'TBD')}</span>
                        </div>

                        <div>
                            <span class="text-slate-400 block text-[10px] uppercase font-semibold tracking-wider">Арена / Зал</span>
                            <span class="text-amber-50 font-semibold">${esc(c.venue || 'TBD')}</span>
                        </div>

                        <div>
                            <span class="text-slate-400 block text-[10px] uppercase font-semibold tracking-wider">Ведущие</span>
                            <span class="text-amber-50 font-semibold">${esc((c.hosts || []).join(', ') || 'TBD')}</span>
                        </div>

                        <div>
                            <span class="text-slate-400 block text-[10px] uppercase font-semibold tracking-wider">Дата финала</span>
                            <span class="text-amber-50 font-semibold font-mono">${esc(c.date || 'TBD')}</span>
                        </div>
                    </div>

                    ${c.winner ? `
                        <div class="hbu-aurora relative bg-gradient-to-br from-crimson-900/45 via-[#143627] to-pine-900/35 border border-amber-300/30 p-6 rounded-2xl backdrop-blur-xl">
                            <div class="hbu-eyebrow text-[10px] text-amber-300 uppercase">Победитель сезона</div>
                            <div class="hbu-display text-2xl text-amber-50 mt-1.5">${esc(c.winner.country)}</div>
                            <div class="text-sm font-semibold text-amber-200 mt-0.5">${esc(c.winner.artist)}</div>
                            <div class="text-xs text-slate-300 italic mb-4">«${esc(c.winner.song)}»</div>
                            <div class="text-xs font-mono text-amber-200 font-bold border-t border-amber-300/20 pt-3">
                                Итог: ${esc(c.winner.points)} Public Points
                            </div>
                        </div>
                    ` : ''}
                </div>
            </div>

            <!-- Участвующие страны, видео-открытки и полные выступления -->
            <div class="bg-[#3b0e17]/90 border border-amber-300/18 p-6 md:p-8 rounded-2xl backdrop-blur-xl">
                <div class="flex flex-col sm:flex-row items-start sm:items-end justify-between gap-2 mb-6 border-b border-amber-300/15 pb-4">
                    <div>
                        <div class="hbu-eyebrow text-[10px] text-amber-300 uppercase">Программа конкурса</div>
                        <h2 class="hbu-display text-2xl md:text-3xl text-amber-50 mt-1">
                            Участники, видео-открытки и выступления
                        </h2>
                    </div>
                    <div class="text-xs text-slate-400 font-medium">
                        Участников: <span class="text-amber-200 font-bold font-mono">${(c.countries || []).length}</span>
                    </div>
                </div>

                ${(!c.countries || c.countries.length === 0) ? `
                    <div class="text-center py-12 text-slate-400 text-xs">
                        Информация об участниках этого сезона готовится к публикации.
                    </div>
                ` : `
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                        ${(c.countries || []).map((country, idx) => {
                            const hasPostcardVid = Boolean(country.postcardVideo && country.postcardVideo.trim());
                            const hasPerfVid = Boolean(country.performanceVideo && country.performanceVideo.trim());
                            const hasBoth = hasPostcardVid && hasPerfVid;

                            return `
                            <div class="bg-[#143627]/95 border border-amber-300/18 hover:border-amber-300/38 p-5 rounded-2xl flex flex-col justify-between gap-4 transition shadow-xl">
                                <div>
                                    <!-- Верхняя плашка карточки -->
                                    <div class="flex items-center justify-between gap-2 border-b border-amber-300/12 pb-3 mb-3">
                                        <div class="flex items-center gap-3 min-w-0">
                                            <span class="text-3xl leading-none filter drop-shadow">${country.flag || '🏳️'}</span>
                                            <div class="min-w-0">
                                                <div class="flex items-center gap-2">
                                                    <span class="text-xs font-mono font-bold text-amber-300">#${idx + 1}</span>
                                                    <h3 class="text-base font-bold text-amber-50 uppercase tracking-wide truncate">${esc(country.country)}</h3>
                                                </div>
                                                <div class="text-xs text-amber-200/85 font-semibold tracking-wide truncate">${esc(country.artist || 'Артист не указан')}</div>
                                            </div>
                                        </div>
                                        ${country.rank ? `
                                            <div class="text-right shrink-0">
                                                <span class="text-xs font-mono font-bold text-amber-200 whitespace-nowrap block">
                                                    ${country.rank} место
                                                </span>
                                                ${country.points !== undefined && country.points !== null ? `<span class="text-[10px] text-slate-400 font-mono block mt-0.5">${country.points} pts</span>` : ''}
                                            </div>
                                        ` : ''}
                                    </div>

                                    ${country.song ? `
                                        <div class="text-xs text-slate-300 italic mb-3 flex items-center gap-1.5 bg-[#102c1f]/70 px-3 py-2 rounded-xl border border-amber-300/12">
                                            <span class="text-amber-300">♪</span>
                                            <span class="font-medium text-amber-50">«${esc(country.song)}»</span>
                                        </div>
                                    ` : ''}

                                    <!-- МЕДИА-БЛОК (ВИДЕО-ОТКРЫТКА И/ИЛИ ВЫСТУПЛЕНИЕ) -->
                                    ${hasBoth ? `
                                        <!-- Переключатель вкладок: Открытка / Выступление -->
                                        <div class="flex items-center gap-1.5 p-1 bg-[#102c1f] border border-amber-300/18 rounded-xl mb-3">
                                            <button 
                                                id="tab-btn-postcard-${c.id}-${idx}" 
                                                onclick="switchContestParticipantVideoTab('${c.id}', ${idx}, 'postcard')" 
                                                class="flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold uppercase tracking-wider bg-amber-300 text-[#12090d] shadow-md transition flex items-center justify-center gap-1">
                                                <span>🎬</span>
                                                <span>Видео-открытка</span>
                                            </button>
                                            <button 
                                                id="tab-btn-perf-${c.id}-${idx}" 
                                                onclick="switchContestParticipantVideoTab('${c.id}', ${idx}, 'performance')" 
                                                class="flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold uppercase tracking-wider bg-[#143627] text-slate-300 hover:text-amber-50 border border-amber-300/15 transition flex items-center justify-center gap-1">
                                                <span>🎤</span>
                                                <span>Выступление</span>
                                            </button>
                                        </div>

                                        <div id="media-postcard-${c.id}-${idx}">
                                            ${renderVideoPlayerHTML(country.postcardVideo, 'Видео-открытка: ' + country.country + ' (' + (country.artist || '') + ')', 'w-full aspect-video rounded-2xl overflow-hidden border border-amber-300/18 bg-black')}
                                            <div class="text-[10px] text-amber-300/80 font-mono mt-1.5 flex items-center gap-1">
                                                <span>🎬</span> Видео-открытка артиста
                                            </div>
                                        </div>

                                        <div id="media-performance-${c.id}-${idx}" class="hidden">
                                            ${renderVideoPlayerHTML(country.performanceVideo, 'Выступление: ' + country.country + ' (' + (country.artist || '') + ')', 'w-full aspect-video rounded-2xl overflow-hidden border border-amber-300/18 bg-black')}
                                            <div class="text-[10px] text-amber-300/80 font-mono mt-1.5 flex items-center gap-1">
                                                <span>🎤</span> Полная запись концертного номера
                                            </div>
                                        </div>
                                    ` : (hasPostcardVid ? `
                                        <div class="flex flex-col gap-1.5">
                                            <div class="text-[11px] font-bold text-amber-300 uppercase tracking-wider flex items-center gap-1">
                                                <span>🎬</span> Видео-открытка артиста
                                            </div>
                                            ${renderVideoPlayerHTML(country.postcardVideo, 'Видео-открытка: ' + country.country, 'w-full aspect-video rounded-2xl overflow-hidden border border-amber-300/18 bg-black')}
                                        </div>
                                    ` : (hasPerfVid ? `
                                        <div class="flex flex-col gap-1.5">
                                            <div class="text-[11px] font-bold text-amber-300 uppercase tracking-wider flex items-center gap-1">
                                                <span>🎤</span> Полное выступление (Live Performance)
                                            </div>
                                            ${renderVideoPlayerHTML(country.performanceVideo, 'Выступление: ' + country.country, 'w-full aspect-video rounded-2xl overflow-hidden border border-amber-300/18 bg-black')}
                                        </div>
                                    ` : `
                                        <div class="py-6 px-4 rounded-2xl bg-[#102c1f]/70 border border-dashed border-amber-300/20 text-center flex flex-col items-center justify-center gap-2">
                                            <span class="text-[11px] text-slate-400 font-medium">Видео-открытка и запись выступления готовятся к публикации</span>
                                        </div>
                                    `))}

                                    <!-- Текстовое описание открытки (если есть) -->
                                    ${country.postcard ? `
                                        <div class="text-[11px] text-amber-100/90 bg-[#102c1f] p-3 rounded-xl border border-amber-300/15 mt-3 leading-relaxed">
                                            <span class="font-bold text-amber-300 block mb-0.5 uppercase text-[9px] tracking-widest">Тематика открытки:</span>
                                            ${country.postcard}
                                        </div>
                                    ` : ''}
                                </div>
                            </div>
                            `;
                        }).join('')}
                    </div>
                `}
            </div>
        </div>
    `;
}

window.switchContestParticipantVideoTab = function(contestId, idx, tab) {
    const postcardEl = document.getElementById(`media-postcard-${contestId}-${idx}`);
    const perfEl = document.getElementById(`media-performance-${contestId}-${idx}`);
    const postcardBtn = document.getElementById(`tab-btn-postcard-${contestId}-${idx}`);
    const perfBtn = document.getElementById(`tab-btn-perf-${contestId}-${idx}`);

    if (postcardEl && perfEl && postcardBtn && perfBtn) {
        if (tab === 'postcard') {
            postcardEl.classList.remove('hidden');
            perfEl.classList.add('hidden');
            postcardBtn.className = "flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold uppercase tracking-wider bg-amber-300 text-[#12090d] shadow-md transition flex items-center justify-center gap-1";
            perfBtn.className = "flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold uppercase tracking-wider bg-[#143627] text-slate-300 hover:text-amber-50 border border-amber-300/15 transition flex items-center justify-center gap-1";
        } else {
            postcardEl.classList.add('hidden');
            perfEl.classList.remove('hidden');
            postcardBtn.className = "flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold uppercase tracking-wider bg-[#143627] text-slate-300 hover:text-amber-50 border border-amber-300/15 transition flex items-center justify-center gap-1";
            perfBtn.className = "flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold uppercase tracking-wider bg-amber-300 text-[#12090d] shadow-md transition flex items-center justify-center gap-1";
        }
    }
};

// -------------------------------------------------------------
// ШАБЛОН СТРАНИЦЫ НОВОСТЕЙ
// -------------------------------------------------------------
function getNewsHTML() {
    const categories = ['all', 'Конкурс', 'Анонс', 'Архив', 'Организация'];
    const sortedNews = sortNewsList(newsData);
    const filteredNews = currentNewsFilter === 'all' 
        ? sortedNews 
        : sortedNews.filter(n => (n.category === currentNewsFilter || n.tag === currentNewsFilter));

    return `
        <div class="flex flex-col gap-6 page-fade">
            <div class="flex flex-col md:flex-row justify-between items-start md:items-end gap-4 border-b border-amber-300/15 pb-5">
                <div>
                    <div class="hbu-eyebrow text-[10px] text-amber-300 uppercase">Пресс-служба HBU</div>
                    <h1 class="hbu-display text-3xl md:text-4xl text-amber-50 mt-1">Новости и анонсы</h1>
                </div>
                
                <div class="flex flex-wrap gap-1.5">
                    ${categories.map(cat => `
                        <button onclick="filterNews('${cat}')" class="text-xs font-semibold uppercase tracking-wider px-3.5 py-1.5 rounded-xl transition ${
                            currentNewsFilter === cat 
                                ? 'bg-amber-300 text-[#12090d] shadow-md' 
                                : 'bg-[#143627] text-slate-300 hover:text-amber-50 border border-amber-300/18'
                        }">
                            ${cat === 'all' ? 'Все' : cat}
                        </button>
                    `).join('')}
                </div>
            </div>

            ${newsData.length > 1 ? renderSortBar('news') : ''}

            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                ${filteredNews.length === 0 ? `
                    <div class="col-span-1 md:col-span-2 lg:col-span-3 text-center py-16 bg-[#3b0e17]/80 border border-amber-300/15 rounded-2xl p-8">
                        <div class="text-base font-bold text-amber-50 uppercase tracking-wider">Публикаций пока нет</div>
                        <p class="text-xs text-slate-400 mt-2 max-w-md mx-auto">В этой категории пока нет новостей. Созданные публикации появятся здесь автоматически.</p>
                    </div>
                ` : filteredNews.map(n => `
                    <article onclick="openNewsModal('${n.id}')" class="bg-[#3b0e17]/90 hover:bg-[#143627] border border-amber-300/18 hover:border-amber-300/40 rounded-2xl overflow-hidden backdrop-blur-xl transition shadow-xl cursor-pointer flex flex-col justify-between group">
                        ${n.coverImage ? `
                            <div class="w-full h-48 overflow-hidden relative bg-[#143627]">
                                <img src="${n.coverImage}" alt="${esc(n.title)}" class="w-full h-full object-cover group-hover:scale-105 transition duration-500" />
                                ${n.videoUrl ? `
                                    <div class="absolute bottom-3 right-3 bg-crimson-700/90 backdrop-blur-md px-2.5 py-1 rounded-lg border border-amber-200/30 text-[10px] font-bold text-amber-50 uppercase flex items-center gap-1 shadow-lg">
                                        <span>▶ Видео</span>
                                    </div>
                                ` : ''}
                            </div>
                        ` : (n.videoUrl ? `
                            <div class="w-full h-48 overflow-hidden relative bg-[#143627] flex items-center justify-center border-b border-amber-300/12 group-hover:bg-[#1f1420] transition">
                                <div class="text-center flex flex-col items-center gap-1.5">
                                    <div class="w-10 h-10 rounded-full bg-crimson-600/25 border border-crimson-400/45 flex items-center justify-center text-amber-200 text-sm">▶</div>
                                    <span class="text-[10px] font-bold text-amber-300 uppercase tracking-wider">Смотреть видео</span>
                                </div>
                            </div>
                        ` : '')}

                        <div class="p-6 flex flex-col justify-between flex-grow">
                            <div>
                                <div class="flex items-center gap-2 text-[11px] text-amber-300/85 mb-2">
                                    <span class="font-semibold uppercase tracking-wider">${esc(n.category || n.tag || 'Новость')}</span>
                                    <span aria-hidden="true" class="text-amber-300/40">·</span>
                                    <span class="font-mono text-slate-400">${esc(n.date || '')}</span>
                                </div>
                                <h2 class="hbu-display text-lg text-amber-50 group-hover:text-amber-200 transition line-clamp-2 mb-2">${esc(n.title)}</h2>
                                <p class="text-xs text-slate-300 font-normal leading-relaxed line-clamp-3">${renderRichInline(n.summary)}</p>
                            </div>

                            <div>
                                ${renderNewsCardReactionsHTML(n)}
                                <div class="pt-3 mt-3 border-t border-amber-300/12 flex items-center justify-between text-xs font-semibold text-amber-300 group-hover:text-amber-200">
                                    <span>Читать новость</span>
                                    <span>&rarr;</span>
                                </div>
                            </div>
                        </div>
                    </article>
                `).join('')}
            </div>
        </div>
    `;
}

// -------------------------------------------------------------
// РАЗДЕЛ: КАЛЕНДАРЬ СОБЫТИЙ HARIVISION (3 МЕСЯЦА)
// -------------------------------------------------------------
let selectedCalendarMonthIndex = 0; // 0 = текущий месяц, 1 = следующий, 2 = через один
let calendarFilter = 'all'; // 'all' | 'announcement' | 'contest' | 'event' | 'holiday' | 'personal'
let calendarViewMode = 'single'; // 'single' | 'all3'
let calendarEditingDate = null;

const CALENDAR_TYPE_MAP = {
    announcement: {
        label: 'Анонс',
        icon: '📢',
        cellClass: 'border-sky-500/60 bg-sky-950/25 text-sky-200 hover:border-sky-300 shadow-[inset_0_1px_0_rgba(56,189,248,0.2)]',
        badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
        dotClass: 'bg-sky-400',
        tagTitle: 'Информационный анонс'
    },
    contest: {
        label: 'Конкурс / Шоу',
        icon: '🏆',
        cellClass: 'border-amber-400 bg-amber-950/35 text-amber-200 hover:border-amber-300 shadow-[0_0_16px_rgba(245,158,11,0.25)]',
        badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-400 shadow-[0_0_10px_rgba(245,158,11,0.3)]',
        dotClass: 'bg-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.9)]',
        tagTitle: 'День проведения конкурса'
    },
    event: {
        label: 'Ивент',
        icon: '🎪',
        cellClass: 'border-emerald-500/60 bg-emerald-950/25 text-emerald-200 hover:border-emerald-300 shadow-[inset_0_1px_0_rgba(52,211,153,0.2)]',
        badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
        dotClass: 'bg-emerald-400',
        tagTitle: 'Специальное мероприятие'
    },
    holiday: {
        label: 'Праздник',
        icon: '🎉',
        cellClass: 'border-rose-500/60 bg-rose-950/25 text-rose-200 hover:border-rose-300 shadow-[inset_0_1px_0_rgba(251,113,133,0.2)]',
        badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
        dotClass: 'bg-rose-400',
        tagTitle: 'Праздничный день'
    }
};

function getThreeMonthsList() {
    const now = new Date();
    const months = [];
    for (let i = 0; i < 3; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
        const name = d.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
        const capName = name.charAt(0).toUpperCase() + name.slice(1);
        months.push({
            index: i,
            year: d.getFullYear(),
            month: d.getMonth(),
            fullName: capName,
            shortName: d.toLocaleDateString('ru-RU', { month: 'short' }).toUpperCase()
        });
    }
    return months;
}

function getCalendarPageHTML() {
    const months = getThreeMonthsList();
    const userNotes = getUserLocalCalendarNotes();
    const notes = Array.isArray(calendarNotesData) ? calendarNotesData : [];

    // Подсчет количества событий для бейджей
    const totalAdminNotes = notes.length;
    const totalUserNotes = Object.keys(userNotes).length;

    return `
        <div class="w-full max-w-6xl mx-auto flex flex-col gap-6 page-fade">
            <!-- Шапка раздела -->
            <div data-snow-banner="calendar" class="hbu-aurora bg-[#3b0e17]/90 border border-amber-300/20 p-6 pt-9 sm:p-8 sm:pt-10 rounded-2xl backdrop-blur-xl shadow-2xl relative overflow-hidden flex flex-col md:flex-row md:items-center justify-between gap-6">
                ${renderHollyCornerSVG('top-right')}
                <div class="relative z-10 flex flex-col gap-2 max-w-2xl">
                    <div class="flex items-center gap-2 text-xs text-amber-300">
                        <span class="hbu-eyebrow text-[10px] uppercase">Расписание событий</span>
                        <span aria-hidden="true" class="text-amber-300/40">·</span>
                        <span class="text-[11px] font-medium text-amber-200/80">3 месяца вперёд</span>
                    </div>
                    <h1 class="hbu-display text-3xl sm:text-4xl text-amber-50">
                        Календарь HariVision
                    </h1>
                    <p class="text-xs sm:text-sm text-slate-300 font-normal leading-relaxed">
                        Следите за всеми ключевыми датами: анонсы, дни проведения конкурсов, специальные ивенты и праздники. Вы также можете сохранять личные заметки на любые дни.
                    </p>
                </div>

                <div class="relative z-10 flex flex-wrap md:flex-col items-start md:items-end gap-2 shrink-0">
                    <div class="bg-[#143627] border border-amber-300/18 px-4 py-2.5 rounded-xl flex items-center gap-3 shadow-inner">
                        <span class="text-xs text-slate-300 font-semibold">Официальных событий:</span>
                        <span class="text-sm font-bold font-mono text-amber-200">${totalAdminNotes}</span>
                    </div>
                    <div class="bg-[#143627] border border-purple-400/25 px-4 py-2.5 rounded-xl flex items-center gap-3 shadow-inner">
                        <span class="text-xs text-purple-200 font-semibold">Моих заметок:</span>
                        <span class="text-sm font-bold font-mono text-purple-200">${totalUserNotes}</span>
                    </div>
                    ${isAdminUser() ? `
                        <button type="button" onclick="openAdminCalendarQuickAdd()" class="hbu-cta-primary px-4 py-2.5 text-xs uppercase tracking-wider rounded-xl flex items-center gap-1.5 shrink-0">
                            <span>＋</span>
                            <span>Добавить событие</span>
                        </button>
                    ` : ''}
                </div>

                <!-- Декоративный фоновый полигональный элемент -->
                <div class="absolute -right-8 -bottom-10 opacity-10 pointer-events-none hidden sm:block">
                    ${getHeartSVG("w-64 h-64")}
                </div>
            </div>

            <!-- Панель переключения месяцев и фильтрации -->
            <div class="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
                <!-- Вкладки месяцев -->
                <div class="flex items-center gap-1.5 bg-[#3b0e17]/90 border border-amber-300/18 p-1.5 rounded-2xl backdrop-blur-md overflow-x-auto">
                    ${months.map(m => `
                        <button onclick="setCalendarMonthIndex(${m.index})" class="px-4 py-2.5 rounded-xl text-xs font-semibold uppercase tracking-wider whitespace-nowrap transition flex items-center gap-2 ${
                            calendarViewMode === 'single' && selectedCalendarMonthIndex === m.index
                                ? 'bg-amber-300 text-[#12090d] shadow-md font-bold'
                                : 'text-slate-300 hover:text-amber-100 hover:bg-[#143627]'
                        }">
                            <span>${m.fullName}</span>
                        </button>
                    `).join('')}

                    <div class="w-px h-6 bg-amber-300/18 mx-1"></div>

                    <button onclick="setCalendarViewMode('all3')" class="px-4 py-2.5 rounded-xl text-xs font-semibold uppercase tracking-wider whitespace-nowrap transition flex items-center gap-2 ${
                        calendarViewMode === 'all3'
                            ? 'bg-amber-300 text-[#12090d] shadow-md font-bold'
                            : 'text-slate-300 hover:text-amber-100 hover:bg-[#143627]'
                    }">
                        <span>Все 3 месяца</span>
                    </button>
                </div>

                <!-- Фильтр по видам заметок -->
                <div class="flex items-center gap-1.5 overflow-x-auto pb-1">
                    <button onclick="setCalendarFilter('all')" class="px-3 py-1.5 rounded-xl text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap transition border ${
                        calendarFilter === 'all' 
                            ? 'bg-amber-300 text-[#12090d] border-amber-200 font-bold' 
                            : 'bg-[#3b0e17]/85 text-slate-300 border-amber-300/18 hover:border-amber-300/40'
                    }">Все</button>

                    <button onclick="setCalendarFilter('contest')" class="px-3 py-1.5 rounded-xl text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap transition border ${
                        calendarFilter === 'contest' 
                            ? 'bg-amber-300 text-[#12090d] border-amber-200 font-bold' 
                            : 'bg-[#3b0e17]/85 text-amber-200 border-amber-300/25 hover:border-amber-300/50'
                    }">🏆 Конкурсы</button>

                    <button onclick="setCalendarFilter('announcement')" class="px-3 py-1.5 rounded-xl text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap transition border ${
                        calendarFilter === 'announcement' 
                            ? 'bg-sky-400 text-[#0c1118] border-sky-300 font-bold' 
                            : 'bg-[#3b0e17]/85 text-sky-300 border-sky-500/30 hover:border-sky-400'
                    }">📢 Анонсы</button>

                    <button onclick="setCalendarFilter('event')" class="px-3 py-1.5 rounded-xl text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap transition border ${
                        calendarFilter === 'event' 
                            ? 'bg-emerald-400 text-[#091410] border-emerald-300 font-bold' 
                            : 'bg-[#3b0e17]/85 text-emerald-300 border-emerald-500/30 hover:border-emerald-400'
                    }">🎪 Ивенты</button>

                    <button onclick="setCalendarFilter('holiday')" class="px-3 py-1.5 rounded-xl text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap transition border ${
                        calendarFilter === 'holiday' 
                            ? 'bg-crimson-500 text-amber-50 border-crimson-400 font-bold' 
                            : 'bg-[#3b0e17]/85 text-rose-300 border-rose-500/30 hover:border-rose-400'
                    }">🎉 Праздники</button>

                    <button onclick="setCalendarFilter('personal')" class="px-3 py-1.5 rounded-xl text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap transition border ${
                        calendarFilter === 'personal' 
                            ? 'bg-purple-400 text-[#120c18] border-purple-300 font-bold' 
                            : 'bg-[#3b0e17]/85 text-purple-300 border-purple-500/30 hover:border-purple-400'
                    }">📌 Мои заметки</button>
                </div>
            </div>

            <!-- Легенда видов заметок -->
            <div class="bg-[#3b0e17]/75 border border-amber-300/15 px-4 py-3 rounded-2xl backdrop-blur-md flex flex-wrap items-center justify-between gap-3 text-[11px]">
                <div class="flex flex-wrap items-center gap-3 sm:gap-4">
                    <span class="text-amber-300/80 font-bold uppercase tracking-wider text-[10px]">Виды заметок:</span>
                    <div class="flex items-center gap-1.5 text-sky-300">
                        <span class="w-2 h-2 rounded-full bg-sky-400 inline-block"></span>
                        <span class="font-semibold">Анонс</span>
                    </div>
                    <div class="flex items-center gap-1.5 text-amber-200">
                        <span class="w-2 h-2 rounded-full bg-amber-300 inline-block"></span>
                        <span class="font-semibold">Конкурс / Шоу</span>
                    </div>
                    <div class="flex items-center gap-1.5 text-emerald-300">
                        <span class="w-2 h-2 rounded-full bg-emerald-400 inline-block"></span>
                        <span class="font-semibold">Ивент</span>
                    </div>
                    <div class="flex items-center gap-1.5 text-rose-300">
                        <span class="w-2 h-2 rounded-full bg-rose-400 inline-block"></span>
                        <span class="font-semibold">Праздник</span>
                    </div>
                    <div class="flex items-center gap-1.5 text-purple-300">
                        <span class="w-2 h-2 rounded-full bg-purple-400 inline-block"></span>
                        <span class="font-semibold">Личная заметка</span>
                    </div>
                </div>

                <div class="text-slate-400 text-[11px]">
                    Нажмите на любую дату, чтобы открыть подробности или добавить личную заметку.
                </div>
            </div>

            <!-- Сетка календаря -->
            ${calendarViewMode === 'single' ? `
                <div class="bg-[#3b0e17]/90 border border-amber-300/18 p-4 sm:p-7 rounded-2xl backdrop-blur-xl shadow-2xl">
                    ${renderSingleMonthCalendarHTML(months[selectedCalendarMonthIndex])}
                </div>
            ` : `
                <div class="flex flex-col gap-8">
                    ${months.map(m => `
                        <div class="bg-[#3b0e17]/90 border border-amber-300/18 p-4 sm:p-7 rounded-2xl backdrop-blur-xl shadow-2xl">
                            ${renderSingleMonthCalendarHTML(m)}
                        </div>
                    `).join('')}
                </div>
            `}

            <!-- Список ближайших событий HariVision за выбранный период -->
            ${renderUpcomingEventsListHTML(months)}
        </div>
    `;
}

function renderSingleMonthCalendarHTML(monthObj) {
    const { year, month, fullName } = monthObj;
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const adminNotes = Array.isArray(calendarNotesData) ? calendarNotesData : [];
    const userNotes = getUserLocalCalendarNotes();

    // Количество дней в месяце
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    // День недели первого дня (Пн = 0, Вс = 6)
    const firstDayWeekday = (new Date(year, month, 1).getDay() + 6) % 7;

    const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

    let cellsHtml = '';

    // Пустые ячейки до первого дня
    for (let i = 0; i < firstDayWeekday; i++) {
        cellsHtml += `
            <div class="min-h-[82px] sm:min-h-[105px] p-2 bg-[#09070a]/45 border border-amber-300/8 rounded-2xl opacity-30 pointer-events-none"></div>
        `;
    }

    // Ячейки дней месяца
    for (let day = 1; day <= daysInMonth; day++) {
        const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const isToday = (dateStr === todayStr);

        // Поиск заметок на этот день
        const dayAdminNotes = adminNotes.filter(n => n.date === dateStr);
        const primaryAdminNote = dayAdminNotes[0];
        const userNote = userNotes[dateStr];

        // Проверка фильтра
        let matchesFilter = true;
        if (calendarFilter !== 'all') {
            if (calendarFilter === 'personal') {
                matchesFilter = Boolean(userNote);
            } else {
                matchesFilter = dayAdminNotes.some(n => n.type === calendarFilter);
            }
        }

        const typeCfg = primaryAdminNote ? (CALENDAR_TYPE_MAP[primaryAdminNote.type] || CALENDAR_TYPE_MAP.announcement) : null;

        let cellBorderClass = 'border-amber-300/15 hover:border-amber-300/40 bg-[#143627]/90';
        if (primaryAdminNote && matchesFilter) {
            cellBorderClass = typeCfg.cellClass;
        } else if (userNote && matchesFilter) {
            cellBorderClass = 'border-purple-500/50 hover:border-purple-400 bg-purple-950/20';
        }

        const isDimmed = !matchesFilter && (dayAdminNotes.length > 0 || userNote);
        const hasPhoto = dayAdminNotes.some(n => Boolean(n.photoUrl));
        const hasVideo = dayAdminNotes.some(n => Boolean(n.videoUrl));

        cellsHtml += `
            <button type="button" onclick="openCalendarDayModal('${dateStr}')" class="group min-h-[82px] sm:min-h-[105px] p-2 sm:p-2.5 rounded-2xl border ${cellBorderClass} flex flex-col justify-between text-left transition-all duration-200 relative overflow-hidden ${isDimmed ? 'opacity-35' : ''} hover:scale-[1.02] active:scale-[0.99] focus:outline-none focus:ring-1 focus:ring-amber-400/50">
                <!-- Верхняя строка ячейки (Номер дня + бейджи) -->
                <div class="w-full flex items-center justify-between gap-1">
                    <span class="text-xs sm:text-sm font-black font-mono transition ${
                        isToday 
                            ? 'w-6 h-6 rounded-full bg-amber-500 text-slate-950 flex items-center justify-center shadow-md' 
                            : (primaryAdminNote ? 'text-white' : 'text-slate-300 group-hover:text-amber-300')
                    }">
                        ${day}
                    </span>

                    <div class="flex items-center gap-1">
                        ${isToday ? `
                            <span class="hidden sm:inline-block text-[9px] font-black uppercase tracking-wider text-amber-300 bg-amber-500/15 px-1.5 py-0.5 rounded border border-amber-500/30">
                                Сегодня
                            </span>
                        ` : ''}
                        ${dayAdminNotes.length > 1 ? `
                            <span class="text-[9px] font-mono font-bold bg-amber-500/20 text-amber-300 px-1 rounded border border-amber-500/30" title="${dayAdminNotes.length} событий">
                                +${dayAdminNotes.length}
                            </span>
                        ` : ''}
                        ${userNote ? `
                            <span class="text-[10px]" title="Ваша личная заметка">📌</span>
                        ` : ''}
                        ${hasPhoto ? `
                            <span class="text-[10px]" title="Есть фото">📷</span>
                        ` : ''}
                        ${hasVideo ? `
                            <span class="text-[10px]" title="Есть видео">🎬</span>
                        ` : ''}
                    </div>
                </div>

                <!-- Нижняя часть ячейки (Название и тип события) -->
                <div class="w-full mt-1 flex flex-col gap-0.5">
                    ${primaryAdminNote ? `
                        <div class="w-full flex items-center gap-1">
                            <span class="text-xs">${typeCfg.icon}</span>
                            <span class="text-[10px] font-black uppercase tracking-wider truncate ${primaryAdminNote.type === 'contest' ? 'text-amber-300 font-extrabold' : 'text-slate-200'}">
                                ${primaryAdminNote.title || typeCfg.label}
                            </span>
                        </div>
                        ${dayAdminNotes.length > 1 ? `
                            <span class="text-[9px] text-amber-400/80 font-bold tracking-tight">
                                + ещё ${dayAdminNotes.length - 1} ${dayAdminNotes.length - 1 === 1 ? 'событие' : 'события'}
                            </span>
                        ` : ''}
                        ${userNote ? `
                            <div class="w-full flex items-center gap-0.5 text-purple-300/90 text-[9px] font-medium truncate pt-0.5">
                                <span>📌</span>
                                <span class="truncate">${userNote.text}</span>
                            </div>
                        ` : ''}
                    ` : (userNote ? `
                        <div class="w-full flex items-center gap-1 text-purple-300">
                            <span class="text-[10px]">📌</span>
                            <span class="text-[10px] font-bold truncate">${userNote.text || 'Моя заметка'}</span>
                        </div>
                    ` : `
                        <span class="text-[9px] text-slate-500 opacity-0 group-hover:opacity-100 transition truncate">
                            + Заметка
                        </span>
                    `)}
                </div>
            </button>
        `;
    }

    return `
        <div class="flex flex-col gap-4">
            <div class="flex items-center justify-between border-b border-amber-500/20 pb-3">
                <h3 class="text-base sm:text-lg font-black text-white uppercase tracking-wider flex items-center gap-2">
                    <span>🗓️</span>
                    <span>${fullName}</span>
                </h3>
                <span class="text-xs text-amber-400/80 font-mono font-bold">
                    HariVision Season
                </span>
            </div>

            <!-- Дни недели -->
            <div class="grid grid-cols-7 gap-1.5 sm:gap-2 text-center">
                ${weekdays.map(d => `
                    <div class="py-1.5 text-[10px] sm:text-xs font-black uppercase tracking-wider text-amber-500/70">
                        ${d}
                    </div>
                `).join('')}
            </div>

            <!-- Сетка дней -->
            <div class="grid grid-cols-7 gap-1.5 sm:gap-2">
                ${cellsHtml}
            </div>
        </div>
    `;
}

function renderUpcomingEventsListHTML(months) {
    const adminNotes = Array.isArray(calendarNotesData) ? calendarNotesData : [];
    const userNotes = getUserLocalCalendarNotes();

    // Собираем все события в 3-месячном окне
    const startObj = months[0];
    const endObj = months[months.length - 1];

    const startDateStr = `${startObj.year}-${String(startObj.month + 1).padStart(2, '0')}-01`;
    const lastDayOfEndMonth = new Date(endObj.year, endObj.month + 1, 0).getDate();
    const endDateStr = `${endObj.year}-${String(endObj.month + 1).padStart(2, '0')}-${String(lastDayOfEndMonth).padStart(2, '0')}`;

    let allItems = [];

    adminNotes.forEach(n => {
        if (n.date >= startDateStr && n.date <= endDateStr) {
            allItems.push({
                isUser: false,
                date: n.date,
                type: n.type,
                title: n.title,
                text: n.text,
                photoUrl: n.photoUrl,
                videoUrl: n.videoUrl
            });
        }
    });

    Object.keys(userNotes).forEach(dateStr => {
        if (dateStr >= startDateStr && dateStr <= endDateStr) {
            const u = userNotes[dateStr];
            allItems.push({
                isUser: true,
                date: dateStr,
                type: 'personal',
                title: 'Личная заметка',
                text: u.text,
                photoUrl: '',
                videoUrl: ''
            });
        }
    });

    // Фильтрация
    if (calendarFilter !== 'all') {
        allItems = allItems.filter(item => {
            if (calendarFilter === 'personal') return item.isUser;
            return !item.isUser && item.type === calendarFilter;
        });
    }

    // Сортировка по возрастанию даты
    allItems.sort((a, b) => a.date.localeCompare(b.date));

    return `
        <div class="bg-[#3b0e17]/90 border border-amber-300/18 p-6 sm:p-8 rounded-2xl backdrop-blur-xl shadow-2xl flex flex-col gap-5">
            <div class="flex items-center justify-between border-b border-amber-300/15 pb-3">
                <h3 class="hbu-display text-xl text-amber-50">
                    События на ближайшие 3 месяца
                </h3>
                <span class="text-xs font-mono text-amber-300 font-semibold">
                    Найдено: ${allItems.length}
                </span>
            </div>

            ${allItems.length === 0 ? `
                <div class="p-8 text-center bg-[#143627] border border-dashed border-amber-300/18 rounded-2xl">
                    <p class="text-xs text-slate-400 uppercase font-semibold tracking-wider">
                        Нет запланированных событий по выбранному фильтру
                    </p>
                </div>
            ` : `
                <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                    ${allItems.map(item => {
                        const typeCfg = item.isUser ? {
                            label: 'Личная заметка',
                            icon: '📌',
                            badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/40'
                        } : (CALENDAR_TYPE_MAP[item.type] || CALENDAR_TYPE_MAP.announcement);

                        let formattedDate = item.date;
                        try {
                            const p = item.date.split('-');
                            const d = new Date(parseInt(p[0]), parseInt(p[1]) - 1, parseInt(p[2]));
                            formattedDate = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'short' });
                        } catch (e) {}

                        return `
                            <div onclick="openCalendarDayModal('${item.date}')" class="cursor-pointer group bg-[#143627] hover:bg-[#1f1620] border border-amber-300/15 hover:border-amber-300/40 p-4 sm:p-5 rounded-2xl transition flex flex-col justify-between gap-3 shadow">
                                <div class="flex flex-col gap-2">
                                    <div class="flex items-center justify-between gap-2 flex-wrap">
                                        <span class="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-lg border ${typeCfg.badgeClass}">
                                            ${typeCfg.icon} ${typeCfg.label}
                                        </span>
                                        <span class="text-xs font-mono font-semibold text-amber-300">
                                            ${formattedDate}
                                        </span>
                                    </div>

                                    <h4 class="text-sm font-bold text-amber-50 uppercase tracking-wide group-hover:text-amber-200 transition line-clamp-1">
                                        ${item.title || 'Без названия'}
                                    </h4>

                                    <p class="text-xs text-slate-300 line-clamp-2 leading-relaxed">
                                        ${item.text || 'Нет подробного описания'}
                                    </p>
                                </div>

                                <div class="flex items-center justify-between pt-2 border-t border-amber-300/10 text-[11px] font-semibold text-amber-300">
                                    <div class="flex items-center gap-2 text-slate-300">
                                        ${item.photoUrl ? '<span>📷 Фото</span>' : ''}
                                        ${item.videoUrl ? '<span>🎬 Видео</span>' : ''}
                                    </div>
                                    <span class="group-hover:translate-x-0.5 transition-transform">Открыть &rarr;</span>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            `}
        </div>
    `;
}

window.setCalendarMonthIndex = function(idx) {
    selectedCalendarMonthIndex = idx;
    calendarViewMode = 'single';
    renderMainView();
};

window.setCalendarViewMode = function(mode) {
    calendarViewMode = mode;
    renderMainView();
};

window.setCalendarFilter = function(filter) {
    calendarFilter = filter;
    renderMainView();
};

// -------------------------------------------------------------
// МОДАЛЬНОЕ ОКНО СОБЫТИЯ НА ДАТУ
// -------------------------------------------------------------
window.openCalendarDayModal = function(dateStr) {
    const modal = document.getElementById('calendar-modal');
    if (!modal) return;

    calendarEditingDate = null;
    calendarAdminEditingDate = null;
    calendarAdminEditingNoteId = null;

    let formattedDate = dateStr;
    try {
        const p = dateStr.split('-');
        const d = new Date(parseInt(p[0]), parseInt(p[1]) - 1, parseInt(p[2]));
        formattedDate = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long' });
    } catch (e) {}

    const titleEl = document.getElementById('cal-modal-date-title');
    if (titleEl) titleEl.innerText = formattedDate;

    const iconEl = document.getElementById('cal-modal-icon');
    const badgeEl = document.getElementById('cal-modal-type-badge');

    const adminNotes = Array.isArray(calendarNotesData) ? calendarNotesData : [];
    const dayAdminNotes = adminNotes.filter(n => n.date === dateStr);

    if (dayAdminNotes.length === 1) {
        const typeCfg = CALENDAR_TYPE_MAP[dayAdminNotes[0].type] || CALENDAR_TYPE_MAP.announcement;
        if (iconEl) iconEl.innerText = typeCfg.icon;
        if (badgeEl) {
            badgeEl.className = `text-[10px] font-black uppercase tracking-widest px-2.5 py-0.5 rounded-full border ${typeCfg.badgeClass}`;
            badgeEl.innerText = `${typeCfg.icon} ${typeCfg.label}`;
            badgeEl.classList.remove('hidden');
        }
    } else if (dayAdminNotes.length > 1) {
        if (iconEl) iconEl.innerText = '🌟';
        if (badgeEl) {
            badgeEl.className = 'text-[10px] font-black uppercase tracking-widest px-2.5 py-0.5 rounded-full border bg-amber-500/20 text-amber-300 border-amber-500/40';
            badgeEl.innerText = `🌟 ${dayAdminNotes.length} официальных событий`;
            badgeEl.classList.remove('hidden');
        }
    } else {
        if (iconEl) iconEl.innerText = '📅';
        if (badgeEl) badgeEl.classList.add('hidden');
    }

    renderCalendarModalBody(dateStr);
    modal.classList.remove('hidden');
};

function renderCalendarModalBody(dateStr) {
    const bodyEl = document.getElementById('cal-modal-body');
    if (!bodyEl) return;

    const adminNotes = Array.isArray(calendarNotesData) ? calendarNotesData : [];
    const dayAdminNotes = adminNotes.filter(n => n.date === dateStr);

    const userNotes = getUserLocalCalendarNotes();
    const userNote = userNotes[dateStr];
    const isEditingUserNote = (calendarEditingDate === dateStr);
    const isEditingAdminNote = (calendarAdminEditingDate === dateStr);
    const isAdmin = isAdminUser();

    let html = '';

    // 1. Форма создания / редактирования официального события администратора
    if (isEditingAdminNote) {
        const existingNote = calendarAdminEditingNoteId 
            ? (dayAdminNotes.find(n => n.id === calendarAdminEditingNoteId) || {})
            : {};
        html += `
            <div class="bg-[#18111b] border border-amber-300/35 p-5 sm:p-6 rounded-2xl flex flex-col gap-4 shadow-2xl">
                <div class="flex items-center justify-between border-b border-amber-300/18 pb-3">
                    <div class="flex items-center gap-2">
                        <span class="text-xl">👑</span>
                        <h3 class="text-sm sm:text-base font-bold text-amber-200 uppercase tracking-wider">
                            ${existingNote.id ? 'Редактирование события' : 'Новое официальное событие'}
                        </h3>
                    </div>
                    <span class="text-[10px] font-mono text-amber-300/80 uppercase tracking-widest">
                        Публично для всех
                    </span>
                </div>

                <div class="flex flex-col gap-3.5">
                    <!-- Тип события -->
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 uppercase tracking-wider mb-1.5">Тип события</label>
                        <select id="cal-admin-input-type" class="w-full bg-[#102c1f] border border-amber-300/25 px-3.5 py-2.5 rounded-xl text-xs text-white focus:outline-none focus:border-amber-300 transition font-medium">
                            <option value="announcement" ${existingNote.type === 'announcement' ? 'selected' : ''}>📢 Анонс (Важная информация)</option>
                            <option value="contest" ${existingNote.type === 'contest' ? 'selected' : ''}>🏆 Конкурс HariVision (День соревнований)</option>
                            <option value="event" ${existingNote.type === 'event' ? 'selected' : ''}>🎪 Ивент (Спецпроект, встреча, трансляция)</option>
                            <option value="holiday" ${existingNote.type === 'holiday' ? 'selected' : ''}>🎉 Праздник (Торжественная дата)</option>
                        </select>
                    </div>

                    <!-- Заголовок -->
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 uppercase tracking-wider mb-1.5">Заголовок события *</label>
                        <input type="text" id="cal-admin-input-title" value="${(existingNote.title || '').replace(/"/g, '&quot;')}" placeholder="Например: HariVision Winter 2027: Финал голосования" class="w-full bg-[#102c1f] border border-amber-300/25 px-3.5 py-2.5 rounded-xl text-xs text-white focus:outline-none focus:border-amber-300 transition" />
                    </div>

                    <!-- Описание события -->
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 uppercase tracking-wider mb-1.5">Подробное описание события</label>
                        <textarea id="cal-admin-input-text" rows="4" placeholder="Расскажите подробнее о мероприятии, правилах или времени..." class="w-full bg-[#102c1f] border border-amber-300/25 p-3.5 rounded-xl text-xs text-white focus:outline-none focus:border-amber-300 transition leading-relaxed">${existingNote.text || ''}</textarea>
                    </div>

                    <!-- Фотография (загрузка файла или прямая ссылка) -->
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 uppercase tracking-wider mb-1.5">Изображение или постер</label>
                        <div class="flex flex-col sm:flex-row gap-2">
                            <input type="text" id="cal-admin-input-photo-url" value="${(existingNote.photoUrl || '').replace(/"/g, '&quot;')}" placeholder="https://example.com/poster.jpg или загрузите файл" oninput="updateCalAdminPhotoPreview(this.value)" class="flex-1 bg-[#102c1f] border border-amber-300/25 px-3.5 py-2.5 rounded-xl text-xs text-white focus:outline-none focus:border-amber-300 transition" />
                            <label class="px-4 py-2.5 bg-[#143627] hover:bg-amber-300/15 border border-amber-300/25 text-amber-200 font-bold text-xs uppercase tracking-wider rounded-xl cursor-pointer transition flex items-center justify-center gap-1.5 shrink-0">
                                <span>📁</span>
                                <span>Файл</span>
                                <input type="file" accept="image/*" class="hidden" onchange="handleCalendarAdminImageUpload(event)" />
                            </label>
                        </div>

                        <!-- Превью изображения -->
                        <div id="cal-admin-photo-preview-wrap" class="${existingNote.photoUrl ? '' : 'hidden'} mt-2 relative rounded-xl overflow-hidden border border-amber-300/20 max-h-48 bg-black/60">
                            <img id="cal-admin-photo-preview-img" src="${existingNote.photoUrl || ''}" alt="Превью" class="w-full h-full object-cover" />
                            <button type="button" onclick="clearCalendarAdminPhoto()" class="absolute top-2 right-2 px-2.5 py-1 bg-black/80 hover:bg-crimson-800 border border-white/20 text-white rounded-lg text-xs font-bold transition">
                                ✕ Удалить фото
                            </button>
                        </div>
                    </div>

                    <!-- Видеозапись или трансляция -->
                    <div>
                        <label class="block text-[11px] font-bold text-amber-300 uppercase tracking-wider mb-1.5">Ссылка на видео (YouTube / Rutube / MP4)</label>
                        <input type="text" id="cal-admin-input-video-url" value="${(existingNote.videoUrl || '').replace(/"/g, '&quot;')}" placeholder="https://www.youtube.com/watch?v=... или Rutube" class="w-full bg-[#102c1f] border border-amber-300/25 px-3.5 py-2.5 rounded-xl text-xs text-white focus:outline-none focus:border-amber-300 transition font-mono" />
                    </div>

                    <!-- Чекбокс Web Push уведомления -->
                    <label class="flex items-center gap-3 bg-[#143627] p-3 rounded-xl border border-amber-300/18 cursor-pointer hover:border-amber-300/40 transition">
                        <input type="checkbox" id="cal-admin-input-notify" class="w-4 h-4 rounded text-amber-300 focus:ring-0 bg-[#102c1f] border-amber-300/40" />
                        <span class="text-xs text-slate-200 font-medium leading-tight">
                            <b>Отправить Web Push уведомление</b> всем подписчикам HariVision
                        </span>
                    </label>

                    <!-- Кнопки формы -->
                    <div class="flex items-center justify-end gap-2 pt-2 border-t border-amber-300/18">
                        <button type="button" onclick="cancelEditAdminEvent('${dateStr}')" class="px-4 py-2 bg-[#143627] text-slate-300 font-bold text-xs uppercase rounded-xl border border-white/10 hover:bg-white/5 transition">
                            Отмена
                        </button>
                        <button type="button" id="cal-admin-save-btn" onclick="saveAdminCalendarNoteFromModal('${dateStr}')" class="hbu-cta-primary px-5 py-2 text-xs uppercase tracking-wider rounded-xl flex items-center gap-1.5">
                            <span>Сохранить и опубликовать</span>
                        </button>
                    </div>
                </div>
            </div>
        `;
    }

    // 2. Список официальных событий от Администрации HariVision (Публичные для всех)
    if (dayAdminNotes.length > 0) {
        html += `
            <div class="flex flex-col gap-4">
                <div class="flex items-center justify-between border-b border-amber-300/18 pb-2">
                    <h3 class="text-xs sm:text-sm font-bold text-amber-300 uppercase tracking-wider">
                        Официальные события HariVision (${dayAdminNotes.length})
                    </h3>
                    <span class="text-[10px] font-mono text-amber-300/75 uppercase tracking-widest">
                        Публично для всех
                    </span>
                </div>

                ${dayAdminNotes.map(note => {
                    const typeCfg = CALENDAR_TYPE_MAP[note.type] || CALENDAR_TYPE_MAP.announcement;
                    return `
                        <div class="bg-[#143627] border ${typeCfg.cellClass} p-5 sm:p-6 rounded-2xl flex flex-col gap-4 shadow-xl">
                            <div class="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                                <span class="text-[10px] font-bold uppercase tracking-widest px-3 py-1 rounded-lg border ${typeCfg.badgeClass}">
                                    ${typeCfg.icon} ${typeCfg.label}
                                </span>
                                <span class="text-xs font-mono text-amber-300 font-semibold">
                                    Официально
                                </span>
                            </div>

                            <div>
                                <h2 class="hbu-display text-xl text-amber-50 mb-2">
                                    ${note.title || 'Без названия'}
                                </h2>
                                <div class="text-xs sm:text-sm text-slate-200 font-normal leading-relaxed whitespace-pre-wrap">
                                    ${note.text || ''}
                                </div>
                            </div>

                            <!-- Фотография к событию -->
                            ${note.photoUrl ? `
                                <div class="rounded-xl overflow-hidden border border-amber-300/20 max-h-96 bg-black/60 shadow-lg">
                                    <img src="${note.photoUrl}" alt="${note.title || 'Фото события'}" class="w-full h-full object-cover" />
                                </div>
                            ` : ''}

                            <!-- Встроенный плеер видео -->
                            ${note.videoUrl ? `
                                <div class="w-full flex flex-col gap-2 pt-2">
                                    <span class="text-[10px] font-bold text-amber-300 uppercase tracking-widest">
                                        Видеозапись события
                                    </span>
                                    ${renderVideoPlayerHTML(note.videoUrl, note.title)}
                                </div>
                            ` : ''}

                            <!-- Панель управления администратора для этого события -->
                            <div class="flex items-center justify-between pt-3 border-t border-white/10 mt-1">
                                <span class="text-[10px] text-slate-500 font-mono">
                                    ${note.updatedAt ? `Обновлено: ${new Date(note.updatedAt).toLocaleDateString('ru-RU')}` : ''}
                                </span>
                                ${isAdmin ? `
                                    <div class="flex items-center gap-2">
                                        <button type="button" onclick="startEditAdminEvent('${dateStr}', '${note.id}')" class="px-3.5 py-1.5 bg-[#102c1f] hover:bg-amber-300/15 border border-amber-300/35 text-amber-200 font-bold text-xs uppercase rounded-xl transition flex items-center gap-1.5">
                                            <span>Изменить</span>
                                        </button>
                                        <button type="button" onclick="deleteAdminCalendarNoteFromModal('${note.id}', '${dateStr}')" class="px-3.5 py-1.5 bg-crimson-950/60 hover:bg-crimson-900/70 border border-crimson-500/40 text-rose-200 font-bold text-xs uppercase rounded-xl transition flex items-center gap-1.5">
                                            <span>Удалить</span>
                                        </button>
                                    </div>
                                ` : `
                                    <button type="button" onclick="promptAdminUnlockForCalendar('${dateStr}', '${note.id}')" class="text-[11px] text-amber-300/75 hover:text-amber-200 underline font-medium">
                                        Вы администратор? Изменить
                                    </button>
                                `}
                            </div>
                        </div>
                    `;
                }).join('')}

                ${(!isEditingAdminNote && isAdmin) ? `
                    <div class="flex justify-end pt-1">
                        <button type="button" onclick="startEditAdminEvent('${dateStr}', null)" class="px-4 py-2 bg-[#143627] hover:bg-amber-300/15 border border-amber-300/25 text-amber-200 font-bold text-xs uppercase rounded-xl transition flex items-center gap-1.5 shadow">
                            <span>＋</span>
                            <span>Добавить ещё событие на эту дату</span>
                        </button>
                    </div>
                ` : ''}
            </div>
        `;
    } else if (!isEditingAdminNote) {
        html += `
            <div class="p-5 bg-[#143627]/70 border border-amber-300/18 rounded-2xl flex flex-col items-center justify-center gap-3 text-center">
                <p class="text-xs text-slate-400 font-medium">
                    На эту дату нет запланированных официальных событий HariVision.
                </p>
                ${isAdmin ? `
                    <button type="button" onclick="startEditAdminEvent('${dateStr}', null)" class="hbu-cta-primary px-4 py-2 text-xs uppercase tracking-wider rounded-xl flex items-center gap-1.5">
                        <span>＋</span>
                        <span>Добавить официальное событие на эту дату</span>
                    </button>
                ` : `
                    <button type="button" onclick="promptAdminUnlockForCalendar('${dateStr}')" class="px-3.5 py-1.5 bg-amber-300/10 hover:bg-amber-300/20 border border-amber-300/25 text-amber-200 font-bold text-xs uppercase tracking-wider rounded-xl transition">
                        Добавить событие (Администратор)
                    </button>
                `}
            </div>
        `;
    }

    // 2. Личная заметка пользователя (хранится в localStorage)
    html += `
        <div class="bg-[#4a121d] border border-purple-400/25 p-5 rounded-2xl flex flex-col gap-3 shadow-inner">
            <div class="flex items-center justify-between border-b border-purple-400/18 pb-2.5">
                <div class="flex items-center gap-2">
                    <span class="text-base">📌</span>
                    <h4 class="text-xs font-bold text-purple-200 uppercase tracking-wider">
                        Моя личная заметка
                    </h4>
                </div>
                <span class="text-[10px] text-slate-400">
                    Только на этом устройстве
                </span>
            </div>

            ${isEditingUserNote ? `
                <div class="flex flex-col gap-3 pt-1">
                    <textarea id="cal-user-note-input" rows="3" placeholder="Напишите вашу заметку, напоминание или план..." class="w-full bg-[#102c1f] border border-purple-400/35 p-3 text-xs text-white rounded-xl focus:outline-none focus:border-purple-300 leading-relaxed">${userNote ? userNote.text : ''}</textarea>
                    
                    <div class="flex items-center justify-end gap-2">
                        <button type="button" onclick="cancelEditPersonalNote('${dateStr}')" class="px-4 py-2 bg-[#143627] text-slate-300 font-bold text-xs uppercase rounded-xl border border-white/10 hover:bg-white/5 transition">
                            Отмена
                        </button>
                        <button type="button" onclick="savePersonalNote('${dateStr}')" class="px-5 py-2 bg-gradient-to-r from-purple-500 to-purple-600 hover:from-purple-400 text-white font-bold text-xs uppercase rounded-xl shadow-lg transition">
                            Сохранить
                        </button>
                    </div>
                </div>
            ` : (userNote ? `
                <div class="flex flex-col gap-3 pt-1">
                    <div class="p-3.5 bg-[#102c1f] border border-purple-400/20 rounded-xl text-xs text-slate-200 font-medium whitespace-pre-wrap leading-relaxed">
                        ${userNote.text}
                    </div>

                    <div class="flex items-center justify-between pt-1">
                        <span class="text-[10px] text-slate-500 font-mono">
                            Обновлено: ${userNote.updatedAt ? new Date(userNote.updatedAt).toLocaleDateString('ru-RU') : ''}
                        </span>
                        <div class="flex items-center gap-2">
                            <button type="button" onclick="startEditPersonalNote('${dateStr}')" class="px-3 py-1.5 bg-[#143627] hover:bg-purple-500/20 border border-purple-400/30 text-purple-200 font-bold text-xs uppercase rounded-lg transition">
                                Изменить
                            </button>
                            <button type="button" onclick="deletePersonalNote('${dateStr}')" class="px-3 py-1.5 bg-crimson-950/50 hover:bg-crimson-900/60 border border-crimson-500/30 text-rose-200 font-bold text-xs uppercase rounded-lg transition">
                                Удалить
                            </button>
                        </div>
                    </div>
                </div>
            ` : `
                <div class="flex flex-col items-center justify-center py-3 gap-2 text-center">
                    <p class="text-xs text-slate-400">
                        У вас ещё нет личной заметки на эту дату.
                    </p>
                    <button type="button" onclick="startEditPersonalNote('${dateStr}')" class="px-4 py-2 bg-purple-500/20 hover:bg-purple-500/30 border border-purple-400/30 text-purple-200 font-bold text-xs uppercase rounded-xl transition">
                        + Добавить личную заметку
                    </button>
                </div>
            `)}
        </div>
    `;

    bodyEl.innerHTML = html;
}

// УПРАВЛЕНИЕ ОФИЦИАЛЬНЫМИ СОБЫТИЯМИ ИЗ МОДАЛЬНОГО ОКНА
// -------------------------------------------------------------
window.startEditAdminEvent = function(dateStr, noteId = null) {
    calendarAdminEditingDate = dateStr;
    calendarAdminEditingNoteId = noteId;
    calendarEditingDate = null;
    renderCalendarModalBody(dateStr);
    const titleInput = document.getElementById('cal-admin-input-title');
    if (titleInput) titleInput.focus();
};

window.cancelEditAdminEvent = function(dateStr) {
    calendarAdminEditingDate = null;
    calendarAdminEditingNoteId = null;
    renderCalendarModalBody(dateStr);
};

window.updateCalAdminPhotoPreview = function(url) {
    const previewWrap = document.getElementById('cal-admin-photo-preview-wrap');
    const previewImg = document.getElementById('cal-admin-photo-preview-img');
    if (url && url.trim()) {
        if (previewImg) previewImg.src = url.trim();
        if (previewWrap) previewWrap.classList.remove('hidden');
    } else {
        if (previewWrap) previewWrap.classList.add('hidden');
    }
};

window.handleCalendarAdminImageUpload = function(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
        showToast('Пожалуйста, выберите файл изображения');
        return;
    }
    const reader = new FileReader();
    reader.onload = function(e) {
        const base64 = e.target.result;
        const input = document.getElementById('cal-admin-input-photo-url');
        if (input) input.value = base64;
        window.updateCalAdminPhotoPreview(base64);
    };
    reader.readAsDataURL(file);
};

window.clearCalendarAdminPhoto = function() {
    const input = document.getElementById('cal-admin-input-photo-url');
    if (input) input.value = '';
    window.updateCalAdminPhotoPreview('');
};

window.saveAdminCalendarNoteFromModal = async function(dateStr) {
    const type = document.getElementById('cal-admin-input-type')?.value || 'announcement';
    const title = (document.getElementById('cal-admin-input-title')?.value || '').trim();
    const text = (document.getElementById('cal-admin-input-text')?.value || '').trim();
    const photoUrl = (document.getElementById('cal-admin-input-photo-url')?.value || '').trim();
    const videoUrl = (document.getElementById('cal-admin-input-video-url')?.value || '').trim();
    const notifySubscribers = Boolean(document.getElementById('cal-admin-input-notify')?.checked);

    if (!title) {
        showToast('Пожалуйста, укажите заголовок события');
        return;
    }

    const saveBtn = document.getElementById('cal-admin-save-btn');
    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerHTML = '<span>⏳</span><span>Сохранение...</span>';
    }

    try {
        const noteData = {
            id: calendarAdminEditingNoteId || ('cal-' + Date.now()),
            date: dateStr,
            type,
            title,
            text,
            photoUrl,
            videoUrl,
            notifySubscribers
        };

        await withLoader(saveAdminCalendarNote(noteData), 'Сохраняем событие…');

        // Update local array immediately
        if (!Array.isArray(calendarNotesData)) calendarNotesData = [];
        const idx = calendarNotesData.findIndex(n => n.id === noteData.id);
        if (idx >= 0) calendarNotesData[idx] = { ...noteData };
        else calendarNotesData.push({ ...noteData });
        calendarNotesData.sort((a, b) => (a.date || '').localeCompare(b.date || ''));

        const wasEditing = Boolean(calendarAdminEditingNoteId);
        calendarAdminEditingDate = null;
        calendarAdminEditingNoteId = null;

        showToast(wasEditing ? '✓ Событие в календаре обновлено' : '✓ Официальное событие сохранено и опубликовано для всех');

        renderCalendarModalBody(dateStr);
        renderMainView();
    } catch (e) {
        console.error('Error saving calendar note from modal:', e);
        showToast('✕ Ошибка сохранения: ' + e.message);
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerHTML = '<span>💾</span><span>Сохранить и опубликовать</span>';
        }
    }
};

window.deleteAdminCalendarNoteFromModal = async function(id, dateStr) {
    if (!confirm('Вы уверены, что хотите удалить это официальное событие из календаря?')) {
        return;
    }
    try {
        await withLoader(deleteAdminCalendarNote(id), 'Удаляем событие…');
        if (Array.isArray(calendarNotesData)) {
            calendarNotesData = calendarNotesData.filter(n => n.id !== id);
        }
        showToast('✓ Официальное событие удалено');
        renderCalendarModalBody(dateStr);
        renderMainView();
    } catch (e) {
        console.error('Error deleting calendar note from modal:', e);
        showToast('✕ Ошибка при удалении: ' + e.message);
    }
};

window.promptAdminUnlockForCalendar = async function(dateStr, noteId = null) {
    if (isAdminUser()) {
        window.startEditAdminEvent(dateStr, noteId);
        return;
    }

    const email = prompt('Вход администратора HariVision.\nВведите email администратора:');
    if (!email) return;
    const password = prompt('Введите пароль администратора:');
    if (!password) return;

    try {
        await withLoader(loginAdminFirebase(email, password), 'Проверяем доступ…');
        showToast('✓ Вход администратора выполнен');
        window.startEditAdminEvent(dateStr, noteId);
        renderMainView();
    } catch (e) {
        showToast('✕ Неверный email/пароль или нет прав администратора');
    }
};

window.openAdminCalendarQuickAdd = function() {
    const todayStr = new Date().toISOString().split('T')[0];
    window.openCalendarDayModal(todayStr);
    window.startEditAdminEvent(todayStr);
};

window.startEditPersonalNote = function(dateStr) {
    calendarEditingDate = dateStr;
    renderCalendarModalBody(dateStr);
    const input = document.getElementById('cal-user-note-input');
    if (input) input.focus();
};

window.cancelEditPersonalNote = function(dateStr) {
    calendarEditingDate = null;
    renderCalendarModalBody(dateStr);
};

window.savePersonalNote = function(dateStr) {
    const input = document.getElementById('cal-user-note-input');
    const text = (input ? input.value : '').trim();

    if (!text) {
        showToast('Пожалуйста, напишите текст заметки');
        return;
    }

    saveUserLocalCalendarNote(dateStr, text);
    calendarEditingDate = null;
    renderCalendarModalBody(dateStr);
    renderMainView();
    showToast('✓ Личная заметка сохранена');
};

window.deletePersonalNote = function(dateStr) {
    if (!confirm('Удалить эту личную заметку?')) return;
    deleteUserLocalCalendarNote(dateStr);
    calendarEditingDate = null;
    renderCalendarModalBody(dateStr);
    renderMainView();
    showToast('✓ Заметка удалена');
};

window.closeCalendarModal = function() {
    const modal = document.getElementById('calendar-modal');
    if (modal) modal.classList.add('hidden');
};

// -------------------------------------------------------------
// ШАБЛОН СТРАНИЦЫ ГОЛОСОВАНИЯ
// -------------------------------------------------------------
function getVotingPageHTML() {
    return `
        <div class="w-full max-w-2xl mx-auto flex flex-col gap-4">
            <div id="app-card" data-snow-banner="voting" class="hbu-aurora relative overflow-hidden w-full bg-[#3b0e17]/92 border border-amber-300/20 p-6 pt-9 md:p-8 md:pt-10 rounded-2xl shadow-2xl backdrop-blur-xl flex flex-col justify-between min-h-[480px]">
                <!-- Динамический контент карточки -->
            </div>
        </div>
    `;
}

// -------------------------------------------------------------
// РЕНДЕР КАРТОЧКИ PUBLIC VOTE
// -------------------------------------------------------------
function hasConfirmedBallot(sessionId) {
    if (!sessionId) return false;
    const voterUid = auth?.currentUser?.uid || currentAuthUser?.uid;
    const myVoteId = localStorage.getItem('harivision_my_vote_id');
    return votesData.some(vote =>
        vote && vote.sessionId === sessionId && Boolean(vote.isNational) === isNational &&
        ((voterUid && (vote.voterUid === voterUid || vote.userId === voterUid)) ||
            (myVoteId && vote.id === myVoteId))
    );
}

function renderVotingCard() {
    const card = document.getElementById('app-card');
    if (!card) return;
    lastRenderedContentHash = getVisibleStateHash();

    const endMs = systemState.endsAt ? new Date(systemState.endsAt).getTime() : null;
    const isExpired = endMs && (endMs <= Date.now());
    const currentSessionId = systemState.sessionId;

    // 1. Экран завершения
    if (hasConfirmedBallot(currentSessionId)) {
        card.innerHTML = `
            <div class="flex flex-col items-center text-center my-auto py-8 page-fade">
                <div class="w-16 h-16 bg-pine-700/20 border border-pine-400/40 flex items-center justify-center mb-5 text-amber-200 shadow-[0_0_30px_rgba(31,122,90,0.28)] rounded-2xl">
                    <svg class="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
                </div>
                <h2 id="vote-result-title" tabindex="-1" class="hbu-display hbu-gold-text text-2xl md:text-3xl mb-2">Спасибо за ваш голос!</h2>
                <p class="text-xs text-amber-100/80 font-medium mb-6">Ваши голоса были успешно приняты.</p>
                <div class="border-t border-amber-300/15 pt-4 w-full max-w-sm">
                    <p class="text-xs text-slate-400 font-medium tracking-wide">Наслаждайтесь остальной частью HariVision Performance Contest.</p>
                </div>
            </div>
        `;
        return;
    }

    // 2. Голосование закрыто или в ожидании
    if (systemState.status === 'closed' || (systemState.status === 'open' && isExpired)) {
        if (systemState.status === 'open' && isExpired) {
            card.innerHTML = `
                <div class="flex flex-col items-center text-center my-auto py-10 page-fade">
                    <h1 class="hbu-display hbu-gold-text text-3xl md:text-4xl mb-4">Голосование закрыто</h1>
                    <p class="text-sm text-amber-100/80 font-medium mb-2">Спасибо за поддержку HariVision Performance Contest.</p>
                </div>
            `;
        } else {
            card.innerHTML = `
                <div class="flex flex-col items-center text-center my-auto py-10 page-fade">
                    <div class="mb-6">${getHeartSVG()}</div>
                    <h1 class="hbu-display hbu-gold-text text-3xl md:text-4xl mb-3">Пожалуйста, подождите…</h1>
                    <p class="hbu-eyebrow text-xs text-amber-300 uppercase">Голосование начнётся через несколько минут</p>
                </div>
            `;
        }
        return;
    }

    startTimerLoop();

    // 3. Главный экран голосования
    if (currentVotingSubPage === 'home') {
        card.innerHTML = `
            <div class="flex flex-col items-center text-center my-auto py-8 page-fade">
                <div class="mb-5 scale-110">${getHeartSVG()}</div>
                <h1 class="hbu-wordmark text-3xl md:text-5xl mb-2">Hari<span class="hbu-prism-v">V</span>ision</h1>
                <div class="hbu-eyebrow text-[11px] text-amber-300 uppercase mb-8">${isNational ? 'Национальное голосование участников' : 'Public Voting · Performance Contest'}</div>
                <div class="w-full max-w-md bg-[#143627]/90 border border-amber-300/18 p-7 sm:p-8 rounded-2xl">
                    <h2 class="hbu-display text-xl text-amber-50 mb-2">${isNational ? 'Голосование жителей стран' : 'Голосование зрителей'}</h2>
                    <p class="text-xs text-slate-300 font-normal mb-6 leading-relaxed">Вам доступно 10 голосов. Распределите их между номерами (до 5 голосов одному выступлению).</p>
                    
                    ${!currentAuthUser ? `
                        <div class="mb-5 p-3.5 rounded-xl bg-[#102c1f] border border-amber-300/18 text-left flex items-center justify-between gap-3">
                            <div>
                                <div class="text-xs font-semibold text-amber-200 mb-0.5">Голосование зрителя</div>
                                <div class="text-[11px] text-slate-400">Доступно без входа. Артисты могут войти в аккаунт.</div>
                            </div>
                            <button onclick="openAuthModal('voting')" class="px-3 py-1.5 bg-amber-300/15 hover:bg-amber-300/25 text-amber-200 font-bold text-xs uppercase rounded-lg border border-amber-300/30 transition cursor-pointer shrink-0">Вход</button>
                        </div>
                    ` : (currentAuthUser.role === 'artist' ? `
                        <div class="mb-5 p-3 rounded-xl bg-crimson-900/30 border border-amber-300/30 text-left flex items-center justify-between">
                            <div>
                                <div class="text-xs font-bold text-amber-200 uppercase">🎤 ${currentAuthUser.displayName}</div>
                                <div class="text-[10px] text-amber-300/85 font-medium">Аккаунт Артиста: свой номер заблокирован</div>
                            </div>
                            <button onclick="handleLogout()" class="text-[10px] text-slate-400 hover:text-rose-300 uppercase font-bold transition">Сменить</button>
                        </div>
                    ` : `
                        <div class="mb-5 p-3 rounded-xl bg-[#102c1f] border border-amber-300/18 text-left flex items-center justify-between">
                            <div>
                                <div class="text-xs font-bold text-amber-50 uppercase">${currentAuthUser.displayName}</div>
                                <div class="text-[10px] text-slate-400">Аккаунт Зрителя: доступны все номера</div>
                            </div>
                            <button onclick="handleLogout()" class="text-[10px] text-slate-400 hover:text-rose-300 uppercase font-bold transition">Сменить</button>
                        </div>
                    `)}

                    <button onclick="navigateToVotingSubPage('recap')" class="hbu-cta-primary w-full text-xs uppercase tracking-widest py-4 rounded-xl cursor-pointer">
                        Начать голосование
                    </button>
                </div>
            </div>
        `;
    } 
    // 4. Экран Recap
    else if (currentVotingSubPage === 'recap') {
        const recapUrl = (systemState.recapVideoUrl || 'https://rutube.ru/play/embed/268273f0bf0a34f67bb27790b936619d/?p=NPhZUzeuVzQFYISUpH_dtA').replace(/"/g, '%22');
        const isDirectVideo = /\/recap\/[\w.-]+$/.test(recapUrl) || /\.(mp4|m4v|mov|webm)(\?.*)?$/i.test(recapUrl);
        const recapPlayer = isDirectVideo
            ? `<video class="w-full h-full bg-black" src="${recapUrl}" controls playsinline preload="metadata"></video>`
            : `<iframe class="w-full h-full" src="${recapUrl}" frameborder="0" allow="clipboard-write; autoplay" webkitAllowFullScreen mozallowfullscreen allowfullscreen></iframe>`;
        card.innerHTML = `
            <div class="flex flex-col h-full justify-between gap-6 page-fade">
                <div class="flex items-center justify-between border-b border-amber-300/15 pb-4">
                    <h2 class="hbu-display text-2xl text-amber-50">Повтор выступлений</h2>
                    <span class="text-[11px] font-mono text-amber-300">~02:00</span>
                </div>
                <div class="relative w-full aspect-video bg-[#102c1f] border border-amber-300/20 rounded-2xl overflow-hidden shadow-2xl">
                    ${recapPlayer}
                </div>
                <div class="flex flex-col md:flex-row gap-4 pt-2">
                    <button onclick="navigateToVotingSubPage('voting')" class="hbu-cta-primary w-full text-xs uppercase tracking-widest py-4 rounded-xl cursor-pointer">
                        Перейти к голосованию &rarr;
                    </button>
                </div>
            </div>
        `;
    } 
    else if (currentVotingSubPage === 'confirm') {
        const rows = getBallotRows();
        const total = rows.reduce((sum, { count }) => sum + count, 0);
        card.innerHTML = `
            <section class="flex flex-col gap-5" aria-labelledby="vote-confirm-title">
                <header class="border-b border-amber-300/15 pb-4">
                    <h2 id="vote-confirm-title" tabindex="-1" class="hbu-display text-2xl text-amber-50">Вы подтверждаете свои голоса?</h2>
                    ${isNational ? `<p class="mt-2 text-sm text-slate-300">От имени страны: ${esc(selectedRepresentative)}</p>` : ''}
                </header>
                <ul class="flex flex-col gap-2">
                    ${rows.map(({ participant: p, count }) => `
                        <li class="flex items-center justify-between gap-4 bg-[#143627] border border-amber-300/18 p-3 rounded-xl">
                            <div>
                                <p class="text-sm font-bold text-amber-50">${esc([p.flag, p.artist || p.name || p.country].filter(Boolean).join(' '))}</p>
                                ${p.song ? `<p class="text-xs text-slate-300 italic">«${esc(p.song)}»</p>` : ''}
                            </div>
                            <span class="text-sm font-mono font-bold text-amber-200">Голоса: ${count}</span>
                        </li>
                    `).join('')}
                </ul>
                <p class="text-sm text-amber-200">Всего голосов: <strong class="font-mono">${total} из ${TOTAL_USER_VOTES}</strong></p>
                ${voteSubmitError ? `<p id="vote-submit-error" tabindex="-1" role="alert" class="text-sm text-rose-300">${esc(voteSubmitError)}</p>` : ''}
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                    <button type="button" onclick="editVote()" ${voteSubmitting ? 'disabled' : ''} class="hbu-cta-velvet rounded-xl px-4 py-3 text-xs uppercase tracking-wider">Изменить голоса</button>
                    <button type="button" id="submit-vote-btn" onclick="submitVote()" ${voteSubmitting || !total || !currentSessionId ? 'disabled' : ''} class="hbu-cta-primary rounded-xl px-4 py-3 text-xs uppercase tracking-wider">${voteSubmitting ? 'Отправляем…' : 'Отправить голоса'}</button>
                </div>
            </section>
        `;
    }
    // 5. Экран выбора номеров и распределения
    else if (currentVotingSubPage === 'voting') {
        const participants = participantsData || DEFAULT_PARTICIPANTS;

        if (isNational && !selectedRepresentative) {
            const uniqueCountries = [];
            const seen = new Set();
            participants.forEach(p => {
                const cName = p.country || p.name || `Номер ${p.number || p.id}`;
                if (!seen.has(cName)) {
                    seen.add(cName);
                    uniqueCountries.push({ country: cName, flag: p.flag || '🏳️', participantId: p.id, artist: p.artist || '' });
                }
            });

            card.innerHTML = `
                <div class="flex flex-col gap-6 page-fade">
                    <div class="border-b border-amber-300/15 pb-4">
                        <h2 class="hbu-display text-2xl text-amber-50">Выберите страну представительства</h2>
                        <p class="text-xs text-amber-100/75 mt-1">В национальном голосовании голос за свою страну исключается автоматически.</p>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                        ${uniqueCountries.map(item => `
                            <button onclick="selectRepresentative('${item.country.replace(/'/g, "\\'")}')" class="bg-[#143627] hover:bg-amber-300/10 border border-amber-300/18 hover:border-amber-300/45 p-4 text-left transition rounded-2xl flex items-center gap-3">
                                <span class="text-2xl">${item.flag}</span>
                                <div class="truncate">
                                    <div class="text-sm font-bold text-amber-50 uppercase truncate">${item.country}</div>
                                    ${item.artist ? `<div class="text-[10px] text-amber-300 truncate">${item.artist}</div>` : `<div class="text-[10px] text-slate-400">Исключается номер страны</div>`}
                                </div>
                            </button>
                        `).join('')}
                    </div>
                </div>
            `;
            return;
        }

        const blockedIds = getBlockedVoteIds(participants);

        const usedVotes = getUsedVotesCount();
        const remainingVotes = TOTAL_USER_VOTES - usedVotes;

        card.innerHTML = `
            <div class="flex flex-col gap-5 page-fade">
                <div class="flex items-center justify-between border-b border-amber-300/15 pb-3">
                    <div>
                        <h2 class="hbu-display text-2xl text-amber-50">Public Vote</h2>
                        <div class="text-[11px] text-amber-300/85 font-medium">Максимум 5 голосов на одно выступление</div>
                    </div>
                    <div class="flex items-center gap-3">
                        <span class="text-xs font-mono font-bold text-amber-200 bg-[#143627] border border-amber-300/25 px-3 py-1 rounded-lg"><span id="voting-timer">${formatTimer()}</span></span>
                        <button onclick="navigateToVotingSubPage('recap')" class="text-[11px] font-semibold uppercase tracking-wider text-amber-300 hover:text-amber-100 transition">↺ Повтор</button>
                    </div>
                </div>

                ${isNational ? `
                    <div class="flex items-center justify-between bg-amber-300/10 border border-amber-300/25 p-3 text-xs text-amber-100 rounded-xl">
                        <span>Страна: <strong>${selectedRepresentative}</strong></span>
                        <button onclick="selectRepresentative(null)" class="text-[10px] uppercase font-bold text-amber-300 hover:underline">Сменить</button>
                    </div>
                ` : (currentAuthUser ? (currentAuthUser.role === 'artist' ? `
                    <div class="flex items-center justify-between bg-crimson-900/30 border border-amber-300/30 p-3 rounded-xl">
                        <div class="flex items-center gap-2">
                            <span class="text-base">🎤</span>
                            <div>
                                <div class="text-xs font-bold text-amber-200 uppercase">${currentAuthUser.displayName} · Артист</div>
                                <div class="text-[10px] text-amber-300/85">Ваш номер отмечен значком 🚫 и заблокирован</div>
                            </div>
                        </div>
                        <button onclick="handleLogout()" class="text-[10px] uppercase font-bold text-slate-400 hover:text-rose-300 transition">Сменить</button>
                    </div>
                ` : `
                    <div class="flex items-center justify-between bg-[#143627] border border-amber-300/18 p-3 rounded-xl">
                        <div>
                            <div class="text-xs font-bold text-amber-50 uppercase">${currentAuthUser.displayName} · Зритель</div>
                            <div class="text-[10px] text-slate-400">Доступно голосование за любые номера</div>
                        </div>
                        <button onclick="handleLogout()" class="text-[10px] uppercase font-bold text-slate-400 hover:text-rose-300 transition">Сменить</button>
                    </div>
                `) : `
                    <div class="flex items-center justify-between bg-[#143627] border border-amber-300/18 p-3 rounded-xl text-xs">
                        <span class="text-slate-300 font-medium">Голосование зрителя</span>
                        <button onclick="openAuthModal('voting')" class="text-[11px] font-semibold text-amber-300 hover:text-amber-100 uppercase underline">Войти как артист</button>
                    </div>
                `)}

                <div class="bg-[#143627] border border-amber-300/18 p-3.5 rounded-xl">
                    <label class="block text-[10px] font-bold text-amber-300 uppercase tracking-widest mb-1.5">Ваше имя / Псевдоним</label>
                    <input type="text" id="voter-name-input" value="${esc(userName || currentAuthUser?.displayName || '')}" oninput="updateUserName(this.value)" placeholder="Введите ваше имя..." class="w-full bg-[#102c1f] border border-amber-300/20 px-3.5 py-2 text-xs text-white focus:outline-none focus:border-amber-300 rounded-lg" />
                </div>

                <div class="bg-[#143627] border border-amber-300/18 p-3.5 rounded-xl flex items-center justify-between">
                    <span class="text-xs font-semibold uppercase tracking-wider text-amber-100">Доступно голосов:</span>
                    <div class="flex items-center gap-2">
                        <span id="remaining-votes-counter" class="text-2xl font-bold font-mono ${remainingVotes === 0 ? 'text-amber-300/45' : 'text-amber-200'}">${remainingVotes}</span>
                        <span class="text-xs text-amber-300/60 font-mono">/ 10</span>
                    </div>
                </div>

                <div class="space-y-2 max-h-[290px] overflow-y-auto pr-1">
                    ${participants.map((p, idx) => {
                        const isBlocked = blockedIds.includes(String(p.id));
                        const displayNumber = p.number || (idx + 1);
                        const displayName = p.name || `Number ${displayNumber}`;

                        if (isBlocked) {
                            return `
                                <div id="vote-row-${p.id}" class="flex items-center justify-between bg-[#130b12]/80 border border-crimson-500/25 p-3 rounded-xl opacity-75">
                                    <div class="flex items-center gap-3 truncate min-w-0 pr-2">
                                        <span class="text-xs font-mono font-bold text-slate-500 px-2 py-0.5 bg-[#102c1f] rounded border border-slate-800">#${displayNumber}</span>
                                        ${p.flag ? `<span class="text-base opacity-70">${p.flag}</span>` : ''}
                                        <div class="truncate">
                                            <div class="text-sm font-bold text-slate-300 truncate">${displayName}</div>
                                            ${p.song ? `<div class="text-[11px] text-slate-400 italic truncate">«${p.song}» ${p.artist ? '— ' + p.artist : ''}</div>` : ''}
                                        </div>
                                    </div>
                                    
                                    <div class="flex items-center gap-2 shrink-0">
                                        <span class="text-[10px] font-bold text-rose-200 bg-crimson-950/70 border border-crimson-500/30 px-2.5 py-1 rounded-lg">🚫 Свой номер</span>
                                    </div>
                                </div>
                            `;
                        }

                        const count = userAllocations[p.id] || 0;
                        const canAdd = remainingVotes > 0 && count < MAX_VOTES_PER_PARTICIPANT;
                        const canSub = count > 0;

                        return `
                            <div id="vote-row-${p.id}" class="flex items-center justify-between ${count > 0 ? 'bg-[#631724] border border-amber-300/40' : 'bg-[#143627] border border-amber-300/15'} p-3 rounded-xl transition">
                                <div class="flex items-center gap-3 truncate min-w-0 pr-2">
                                    <span class="text-xs font-mono font-bold text-amber-300 px-2 py-0.5 bg-[#102c1f] rounded border border-amber-300/20">#${displayNumber}</span>
                                    ${p.flag ? `<span class="text-base">${p.flag}</span>` : ''}
                                    <div class="truncate">
                                        <div class="text-sm font-bold text-amber-50 truncate">${displayName}</div>
                                        ${p.song ? `<div class="text-[11px] text-amber-200/80 italic truncate">«${p.song}» ${p.artist ? '— ' + p.artist : ''}</div>` : ''}
                                    </div>
                                </div>
                                
                                <div class="flex items-center gap-3 shrink-0">
                                    <button id="vote-minus-${p.id}" onclick="changeVote('${p.id}', -1)" class="w-8 h-8 flex items-center justify-center bg-[#102c1f] border border-amber-300/20 text-amber-200 font-bold rounded-lg ${!canSub ? 'opacity-30 cursor-not-allowed' : 'hover:bg-amber-300/15 active:scale-95'} transition">-</button>
                                    <span id="vote-count-${p.id}" class="w-6 text-center font-mono font-bold text-base ${count > 0 ? 'text-amber-200' : 'text-slate-500'}">${count}</span>
                                    <button id="vote-plus-${p.id}" onclick="changeVote('${p.id}', 1)" class="w-8 h-8 flex items-center justify-center bg-[#102c1f] border border-amber-300/20 text-amber-200 font-bold rounded-lg ${!canAdd ? 'opacity-30 cursor-not-allowed' : 'hover:bg-amber-300/15 active:scale-95'} transition">+</button>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>

                <div class="pt-2 border-t border-amber-300/15">
                    <button type="button" id="review-vote-btn" onclick="reviewVote()" ${usedVotes ? '' : 'disabled'} class="hbu-cta-primary w-full text-xs uppercase tracking-widest py-3.5 rounded-xl cursor-pointer">
                        Проверить голоса
                    </button>
                </div>
            </div>
        `;
    }
}

// -------------------------------------------------------------
// ИНИЦИАЛИЗАЦИЯ И ПОДПИСКА НА СОСТОЯНИЕ (БЕЗ МЕРЦАНИЯ)
// -------------------------------------------------------------
function getVisibleStateHash() {
    if (viewingVotingPage()) {
        return safeJsonStringify([
            systemState.status, systemState.sessionId, systemState.endsAt, systemState.recapVideoUrl,
            participantsData, hasConfirmedBallot(systemState.sessionId)
        ]);
    }
    const newsContent = () => newsData.map(({ reactions, ...article }) => article);
    switch (currentPortalView) {
        case 'home':
            return safeJsonStringify([contestsData, newsContent(), systemState.featuredContestId]);
        case 'contests':
        case 'contest-detail':
            return safeJsonStringify(contestsData);
        case 'news':
            return safeJsonStringify(newsContent());
        case 'calendar':
            return safeJsonStringify([calendarNotesData, contestsData]);
        case 'artists':
        case 'artist-detail':
            return safeJsonStringify([artistProfilesData, contestsData]);
        default:
            return '';
    }
}

function viewingVotingPage() {
    return isNational || currentPortalView === 'voting';
}

// Переменные для отслеживания событий и отправки уведомлений
let isInitialStateLoad = true;
let prevNewsCount = null;
let prevRevealMode = false;
// Приложение подписано на НЕСКОЛЬКО параллельных источников состояния (SSE-канал сервера
// и прямые слушатели Firestore для разных коллекций). При холодном запуске (особенно PWA
// с домашнего экрана) subscribeState() сперва отдаёт закэшированный в localStorage снимок,
// а через мгновение — уже свежие данные с сервера/Firestore. Раньше это читалось как
// "количество новостей выросло" и слало пользователю дублирующее уведомление о последней
// новости, хотя реальный Push для неё уже был доставлен раньше отдельным каналом.
// Поэтому не шлём локальные "догоняющие" уведомления, пока начальная синхронизация не
// устоится (первые несколько секунд после запуска).
const APP_BOOT_TIME = Date.now();
const NOTIFY_GRACE_MS = 6000;

subscribeState((state) => {
    const prevStatus = systemState.status;
    const prevSession = systemState.sessionId;

    // Защита от "мигания" на пустое состояние (например, наблюдалось как экран-заглушка
    // "HBU Live Hub" вместо баннера сезона): у приложения несколько параллельных
    // источников состояния (SSE сервера + прямые слушатели Firestore), и при
    // переподключении/рестарте сервера один из них может на мгновение прислать
    // ПУСТОЙ список — это не значит, что данные реально исчезли. Если у нас уже
    // есть непустые данные, транзиентный пустой снимок просто игнорируется —
    // старые данные остаются на экране до следующего снимка с реальным содержимым.
    if (Array.isArray(state.contests) && (state.contests.length > 0 || contestsData.length === 0)) {
        contestsData = state.contests;
    }
    if (Array.isArray(state.news) && (state.news.length > 0 || newsData.length === 0)) {
        newsData = sortNewsDescending(state.news);
    }
    if (Array.isArray(state.artistProfiles) && (state.artistProfiles.length > 0 || artistProfilesData.length === 0)) {
        artistProfilesData = state.artistProfiles;
    }
    participantsData = (Array.isArray(state.participants) && state.participants.length > 0) ? state.participants : (participantsData.length ? participantsData : DEFAULT_PARTICIPANTS);
    votesData = state.votes || [];
    // Начальный вид по хэшу (#voting) или национальная страница: тяжёлую синхронизацию включаем сразу.
    if (viewingVotingPage()) enableHeavySync();
    calendarNotesData = state.calendarNotes || [];

    const newVotingState = state.votingState || { status: 'closed', endsAt: null, sessionId: null };
    const savedSession = localStorage.getItem('harivision_voted_session');

    if (newVotingState.sessionId && newVotingState.sessionId !== prevSession) {
        currentVotingSubPage = 'home';
        voteSubmitError = '';
        resetAllocations();
        userName = '';
        selectedRepresentative = null;
        restoreBallotDraft(newVotingState.sessionId);
        if (savedSession && savedSession !== newVotingState.sessionId) {
            localStorage.removeItem('harivision_voted_session');
            localStorage.removeItem('harivision_my_vote_id');
        }
    }

    // Системные уведомления при изменении статуса и публикации новостей
    if (!isInitialStateLoad && isNotificationsEnabled() && (Date.now() - APP_BOOT_TIME > NOTIFY_GRACE_MS)) {
        // 1. Старт или закрытие голосования
        if (prevStatus && prevStatus !== newVotingState.status) {
            if (newVotingState.status === 'open') {
                sendSystemNotification(
                    'Голосование открыто! 🗳️',
                    'Начался прием зрительских голосов HariVision 2026. Поддержите своих фаворитов!',
                    '/#voting',
                    'voting-status-open'
                );
            } else if (newVotingState.status === 'closed') {
                sendSystemNotification(
                    'Голосование завершено 🏁',
                    'Прием голосов остановлен. Ждем объявления официальных итогов!',
                    '/',
                    'voting-status-closed'
                );
            }
        }

        // 2. Новая опубликованная новость
        if (prevNewsCount !== null && newsData.length > prevNewsCount && newsData[0]) {
            const latestArticle = newsData[0];
            sendSystemNotification(
                'Новая новость HBU 📰',
                latestArticle.title || 'Опубликована свежая статья о конкурсе HariVision',
                '/#news',
                'news-' + latestArticle.id
            );
        }

        // 3. Объявление итогов (reveal mode)
        const isRevealMode = Boolean(state.settings?.revealMode || state.revealMode);
        if (isRevealMode && !prevRevealMode) {
            sendSystemNotification(
                'Итоги HariVision объявлены! 🏆',
                'Результаты голосования и победитель уже доступны на портале!',
                '/',
                'reveal-results'
            );
        }
    }

    isInitialStateLoad = false;
    prevNewsCount = newsData.length;
    prevRevealMode = Boolean(state.settings?.revealMode || state.revealMode);

    systemState = { ...newVotingState, recapVideoUrl: state.recapVideoUrl, featuredContestId: state.featuredContestId || 'auto' };

    // Если открыто модальное окно новости, обновляем его реакции
    if (activeModalNewsId) {
        renderModalReactions(activeModalNewsId);
    }

    // Обновляем счётчики реакций без перерисовки карточек.
    for (const article of newsData) {
        const reactions = document.getElementById(`news-card-reactions-${article.id}`);
        if (!reactions) continue;
        const next = safeJsonStringify(article.reactions || {});
        if (reactions.dataset.renderedReactions === next) continue;
        reactions.outerHTML = renderNewsCardReactionsHTML(article);
        const updated = document.getElementById(`news-card-reactions-${article.id}`);
        if (updated) updated.dataset.renderedReactions = next;
    }

    // Обновляем бейдж в шапке
    const badge = document.getElementById('header-vote-badge');
    if (badge) {
        const endMs = systemState.endsAt ? (typeof systemState.endsAt === 'string' ? new Date(systemState.endsAt).getTime() : (systemState.endsAt.toMillis ? systemState.endsAt.toMillis() : new Date(systemState.endsAt).getTime())) : null;
        const isLive = systemState.status === 'open' && (!endMs || endMs > Date.now());
        if (isLive) {
            badge.className = "flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-pine-300 uppercase px-3 py-1.5 rounded-xl border border-pine-500/35 bg-pine-950/60";
            badge.innerHTML = `<span class="w-1.5 h-1.5 bg-pine-400 rounded-full"></span><span>Голосование открыто</span>`;
        } else {
            badge.className = "hidden";
            badge.innerHTML = ``;
        }
    }

    const viewingBallot = viewingVotingPage();
    const currentContentHash = getVisibleStateHash();

    if (currentContentHash !== lastRenderedContentHash) {
        lastRenderedContentHash = currentContentHash;
        if (viewingBallot) {
            renderVotingCard();
        } else {
            renderMainView();
        }
    }
});

// Первоначальный рендер и запуск интерактивного снега на баннерах
renderMainView();
initBannerSnowEngine();

// Инициализация отображения статуса уведомлений и фоновой подписки Web Push
updateNotificationUI();
if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    syncPushSubscription().then(res => {
        if (res && res.success) {
            console.log('[WebPush] Auto-synced push subscription on startup. Subscribers:', res.subscribersCount);
        } else {
            console.log('[WebPush] Startup sync status:', res);
        }
    });
}
export function showToast(title, body = '', url = '') {
    if (typeof document === 'undefined') return;
    let container = document.getElementById('global-toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'global-toast-container';
        container.className = 'fixed bottom-5 right-5 z-[9999] flex flex-col gap-2.5 max-w-sm w-full pointer-events-none px-4';
        document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = 'bg-[#143627]/95 border border-amber-300/35 text-amber-50 p-3.5 rounded-2xl shadow-2xl backdrop-blur-xl flex items-start gap-3 transition-all duration-300 transform translate-y-3 opacity-0 pointer-events-auto cursor-pointer';
    toast.innerHTML = `
        <span class="text-amber-300 text-base flex-shrink-0 mt-0.5">✦</span>
        <div class="flex-1 min-w-0">
            <div class="text-xs font-bold text-amber-200 leading-tight">${title}</div>
            ${body ? `<div class="text-[11px] text-slate-300 mt-1 leading-snug break-words">${body}</div>` : ''}
            ${url ? `<div class="text-[10px] text-amber-300/85 underline mt-1 font-semibold">Нажмите для перехода &rarr;</div>` : ''}
        </div>
        <button class="text-slate-400 hover:text-amber-50 text-xs p-1 -mr-1 -mt-1 flex-shrink-0" title="Закрыть">✕</button>
    `;
    const closeBtn = toast.querySelector('button');
    closeBtn.onclick = (e) => {
        e.stopPropagation();
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(3px)';
        setTimeout(() => toast.remove(), 300);
    };
    if (url) {
        toast.onclick = () => {
            if (url.startsWith('#')) {
                window.location.hash = url;
            } else if (url.includes('#')) {
                window.location.hash = '#' + url.split('#')[1];
            } else {
                window.location.href = url;
            }
            toast.remove();
        };
    }
    container.appendChild(toast);
    requestAnimationFrame(() => {
        toast.style.transform = 'translateY(0)';
        toast.style.opacity = '1';
    });
    setTimeout(() => {
        if (toast.parentElement) {
            toast.style.transform = 'translateY(3px)';
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 300);
        }
    }, 6000);
}

if (typeof window !== 'undefined') {
    window.showToast = showToast;
    window.handleNotificationToggle = toggleNotifications;
    window.addEventListener('harivision:notification', (e) => {
        if (e.detail) {
            const { title, body, url, tag } = e.detail;
            sendSystemNotification(title, body, url, tag);
            showToast(title, body, url);
        }
    });

    // Обработка перехода по хэшу браузера (клик по ссылке из уведомления или закладка)
    window.addEventListener('hashchange', () => {
        if (isNational) return;
        const view = getInitialViewFromHash();
        let param = null;
        if (window.location.hash.startsWith('#contest/')) {
            param = window.location.hash.replace(/^#contest\//, '');
        }
        window.navigateToView(view, param, true);
    });

    // Прием сообщений от Service Worker (при клике на фоновое push-уведомление)
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data && event.data.type === 'NOTIFICATION_CLICK') {
                const targetHash = event.data.hash;
                if (targetHash) {
                    window.location.hash = targetHash;
                }
            }
        });
    }
}
