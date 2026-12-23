// =====================================================================
// HariVision — Interactive Snow on Banners & Holiday Ornaments Engine
// Снег на верхних кромках баннеров физически осыпается при наведении,
// движении курсора и нажатии/тапе, а ёлочные украшения мягко покачиваются.
// =====================================================================

const SNOW_CAP_SVG = `
<svg class="hbu-snow-cap-svg" viewBox="0 0 1200 44" preserveAspectRatio="none" aria-hidden="true">
    <defs>
        <linearGradient id="hbuSnowGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#ffffff" stop-opacity="0.96" />
            <stop offset="52%" stop-color="#eef5ff" stop-opacity="0.92" />
            <stop offset="100%" stop-color="#cfe0f5" stop-opacity="0.72" />
        </linearGradient>
        <linearGradient id="hbuSnowSoft" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
            <stop offset="100%" stop-color="#dceaff" stop-opacity="0" />
        </linearGradient>
    </defs>
    <!-- Мягкая морозная подложка -->
    <path d="M0,0 L1200,0 L1200,14 C1140,24 1090,12 1030,22 C965,32 905,13 835,20 C765,28 710,14 645,24 C575,34 510,15 445,22 C380,30 315,12 245,23 C180,33 115,14 55,21 C25,24 10,19 0,15 Z" fill="url(#hbuSnowSoft)" />
    <!-- Основной рельефный сугроб -->
    <path d="M0,0 L1200,0 L1200,9 C1168,14 1132,7 1094,14 C1050,22 1012,9 964,15 C914,22 872,8 820,16 C774,23 732,9 684,15 C636,22 590,10 538,17 C486,24 440,8 386,16 C334,24 292,9 240,16 C188,23 144,10 92,16 C52,20 22,12 0,10 Z" fill="url(#hbuSnowGrad)" />
    <!-- Тонкие снежные блики -->
    <path d="M18,2 C72,6 128,4 190,7 M310,3 C395,7 460,4 548,7 M680,3 C756,7 840,4 926,6 M1020,3 C1082,6 1138,4 1184,5" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" opacity="0.85" fill="none" />
</svg>
`;

export function renderSnowCapMarkup() {
    return `<div class="hbu-snow-cap" aria-hidden="true">${SNOW_CAP_SVG}<span class="hbu-snow-glint"></span></div>`;
}

// Веточки ели с ягодами остролиста для уголков баннеров
export function renderHollyCornerSVG(position = 'top-left') {
    const flipClass = position === 'top-right' ? 'is-right' : (position === 'bottom-left' ? 'is-bottom-left' : '');
    return `
        <div class="hbu-holly-corner ${flipClass}" aria-hidden="true">
            <svg viewBox="0 0 110 86" fill="none" xmlns="http://www.w3.org/2000/svg">
                <!-- Хвойная веточка (тёмно-зелёная) -->
                <path d="M4,6 Q34,12 68,26" stroke="#186e44" stroke-width="2.2" stroke-linecap="round" />
                <path d="M10,8 L22,2 M18,10 L32,3 M26,12 L42,6 M36,15 L52,10 M46,19 L62,15 M56,22 L72,20" stroke="#248f5a" stroke-width="1.5" stroke-linecap="round" opacity="0.9" />
                <path d="M12,10 L18,23 M22,12 L28,26 M32,15 L37,29 M42,18 L46,32 M52,21 L55,34" stroke="#115232" stroke-width="1.5" stroke-linecap="round" opacity="0.95" />
                <!-- Вторая нижняя ветка -->
                <path d="M4,12 Q18,38 28,68" stroke="#145c38" stroke-width="2" stroke-linecap="round" />
                <path d="M8,20 L22,24 M12,30 L26,34 M16,40 L30,43 M20,50 L33,53 M24,60 L35,62" stroke="#1e7d4e" stroke-width="1.4" stroke-linecap="round" />
                <path d="M8,22 L2,33 M12,32 L5,44 M16,42 L10,54 M20,52 L14,64" stroke="#0d3d25" stroke-width="1.4" stroke-linecap="round" />
                <!-- Листья остролиста -->
                <path d="M14,14 C24,8 36,10 44,18 C34,20 26,25 18,26 C15,22 14,18 14,14 Z" fill="#186e44" />
                <path d="M14,14 C10,24 12,36 20,44 C22,34 27,26 26,18 C22,15 18,14 14,14 Z" fill="#125534" />
                <path d="M16,15 L37,18 M16,16 L20,37" stroke="#45b57c" stroke-width="0.9" opacity="0.65" />
                <!-- Бордово-красные ягоды остролиста -->
                <circle cx="17" cy="17" r="4.4" fill="#c41835" />
                <circle cx="15.5" cy="15.5" r="1.4" fill="#ff98a8" opacity="0.85" />
                <circle cx="24" cy="21" r="3.9" fill="#a8122b" />
                <circle cx="22.8" cy="19.8" r="1.2" fill="#ff98a8" opacity="0.8" />
                <circle cx="15" cy="25" r="3.5" fill="#d9203e" />
                <circle cx="14" cy="23.9" r="1.1" fill="#ffc2cc" opacity="0.85" />
                <!-- Золотая искра-звёздочка -->
                <path d="M78,14 L79.5,18.5 L84,20 L79.5,21.5 L78,26 L76.5,21.5 L72,20 L76.5,18.5 Z" fill="#ffe0b2" opacity="0.9" />
            </svg>
        </div>
    `;
}

// Изящные подвесные ёлочные шары и звезда (покачиваются при взаимодействии с баннером)
export function renderHangingBaublesHTML() {
    return `
        <div class="hbu-baubles hidden sm:flex" aria-hidden="true">
            <div class="hbu-bauble hbu-bauble-1">
                <span class="hbu-bauble-string"></span>
                <svg class="hbu-bauble-orb" viewBox="0 0 36 44" fill="none">
                    <rect x="14" y="2" width="8" height="5" rx="1.5" fill="#f5bb7c" />
                    <path d="M16,2 C16,0 20,0 20,2" stroke="#ffe5bf" stroke-width="1.2" />
                    <circle cx="18" cy="24" r="15" fill="url(#baubleCrimson)" />
                    <path d="M7,21 Q18,28 29,21" stroke="#ffd8a6" stroke-width="1.2" opacity="0.6" fill="none" />
                    <circle cx="13" cy="18" r="3.6" fill="#ffffff" opacity="0.28" />
                    <path d="M18,17 L19.2,21 L23,22 L19.2,23 L18,27 L16.8,23 L13,22 L16.8,21 Z" fill="#fff2d6" opacity="0.85" />
                    <defs>
                        <radialGradient id="baubleCrimson" cx="35%" cy="30%" r="70%">
                            <stop offset="0%" stop-color="#f0425c" />
                            <stop offset="55%" stop-color="#b3122d" />
                            <stop offset="100%" stop-color="#5e0716" />
                        </radialGradient>
                    </defs>
                </svg>
            </div>
            <div class="hbu-bauble hbu-bauble-2">
                <span class="hbu-bauble-string"></span>
                <svg class="hbu-bauble-orb" viewBox="0 0 34 42" fill="none">
                    <rect x="13.5" y="2" width="7" height="4.5" rx="1.5" fill="#ffd39e" />
                    <circle cx="17" cy="23" r="13.5" fill="url(#baublePine)" />
                    <path d="M7,23 Q17,17 27,23" stroke="#ffe2b8" stroke-width="1.1" opacity="0.55" fill="none" />
                    <circle cx="12.5" cy="17.5" r="3" fill="#ffffff" opacity="0.24" />
                    <circle cx="17" cy="23" r="2" fill="#ffe7c7" opacity="0.82" />
                    <defs>
                        <radialGradient id="baublePine" cx="35%" cy="30%" r="70%">
                            <stop offset="0%" stop-color="#35ad70" />
                            <stop offset="55%" stop-color="#14633c" />
                            <stop offset="100%" stop-color="#082e1b" />
                        </radialGradient>
                    </defs>
                </svg>
            </div>
            <div class="hbu-bauble hbu-bauble-3">
                <span class="hbu-bauble-string"></span>
                <svg class="hbu-bauble-orb" viewBox="0 0 32 38" fill="none">
                    <path d="M16,3 L19,14 L30,17 L19,20 L16,31 L13,20 L2,17 L13,14 Z" fill="url(#baubleGold)" />
                    <path d="M16,9 L17.6,15.4 L24,17 L17.6,18.6 L16,25 L14.4,18.6 L8,17 L14.4,15.4 Z" fill="#ffffff" opacity="0.7" />
                    <defs>
                        <radialGradient id="baubleGold" cx="40%" cy="35%" r="65%">
                            <stop offset="0%" stop-color="#fffaf0" />
                            <stop offset="55%" stop-color="#ffd39e" />
                            <stop offset="100%" stop-color="#c97d3a" />
                        </radialGradient>
                    </defs>
                </svg>
            </div>
        </div>
    `;
}

// ---------------------------------------------------------------------
// Интерактивный физический движок осыпающегося снега с баннеров
// ---------------------------------------------------------------------
let initialized = false;

export function initBannerSnowEngine() {
    if (initialized || typeof window === 'undefined' || typeof document === 'undefined') return;
    initialized = true;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let fxCanvas = document.getElementById('hbu-snow-fx-canvas');
    if (!fxCanvas) {
        fxCanvas = document.createElement('canvas');
        fxCanvas.id = 'hbu-snow-fx-canvas';
        fxCanvas.className = 'fixed inset-0 w-full h-full pointer-events-none z-[45]';
        fxCanvas.setAttribute('aria-hidden', 'true');
        document.body.appendChild(fxCanvas);
    }

    const ctx = fxCanvas.getContext('2d');
    if (!ctx) return;

    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        fxCanvas.width = Math.floor(window.innerWidth * dpr);
        fxCanvas.height = Math.floor(window.innerHeight * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener('resize', resize, { passive: true });

    const particles = [];
    const MAX_PARTICLES = 260;
    let rafId = null;

    // Состояние снежного покрова на каждом баннере (осыпание + плавное восстановление)
    const bannerState = new WeakMap();
    const lastMoveTime = new WeakMap();

    function getState(el) {
        let st = bannerState.get(el);
        if (!st) {
            st = { level: 1, regrowTimer: null, shakeTimer: null };
            bannerState.set(el, st);
        }
        return st;
    }

    function applySnowLevel(el, level) {
        const clamped = Math.max(0.28, Math.min(1, level));
        el.style.setProperty('--snow-level', clamped.toFixed(2));
        return clamped;
    }

    function triggerBannerTremor(el, strong) {
        const st = getState(el);
        el.classList.remove('hbu-snow-shaking');
        // Перезапуск анимации без принудительного layout-шторма
        if (st.shakeTimer) clearTimeout(st.shakeTimer);
        requestAnimationFrame(() => {
            el.classList.add('hbu-snow-shaking');
            if (strong) el.classList.add('hbu-baubles-sway');
        });
        st.shakeTimer = setTimeout(() => {
            el.classList.remove('hbu-snow-shaking');
            el.classList.remove('hbu-baubles-sway');
        }, strong ? 1500 : 620);
    }

    function scheduleRegrow(el) {
        const st = getState(el);
        if (st.regrowTimer) clearTimeout(st.regrowTimer);
        st.regrowTimer = setTimeout(() => {
            const step = () => {
                if (!document.body.contains(el)) return;
                st.level = Math.min(1, st.level + 0.06);
                applySnowLevel(el, st.level);
                if (st.level < 1) {
                    st.regrowTimer = setTimeout(step, 420);
                }
            };
            step();
        }, 5500);
    }

    function spawnSnowFromBanner(bannerEl, originX, mode = 'hover') {
        if (reduceMotion.matches) return;
        const rect = bannerEl.getBoundingClientRect();
        if (rect.width < 20 || rect.bottom < 0 || rect.top > window.innerHeight) return;

        const st = getState(bannerEl);
        const count = mode === 'burst' ? 34 : (mode === 'enter' ? 18 : 7);
        const spread = mode === 'burst' ? rect.width * 0.92 : (mode === 'enter' ? Math.min(rect.width * 0.65, 280) : 95);
        const centerX = typeof originX === 'number'
            ? Math.max(rect.left + 16, Math.min(rect.right - 16, originX))
            : rect.left + rect.width * 0.5;

        const dropAmount = mode === 'burst' ? 0.22 : (mode === 'enter' ? 0.1 : 0.035);
        st.level = applySnowLevel(bannerEl, st.level - dropAmount);
        scheduleRegrow(bannerEl);

        if (mode === 'burst' || mode === 'enter') {
            triggerBannerTremor(bannerEl, mode === 'burst');
        }

        const topY = rect.top + 6;
        for (let i = 0; i < count; i++) {
            if (particles.length >= MAX_PARTICLES) particles.shift();

            const xOffset = (Math.random() - 0.5) * spread;
            const px = Math.max(rect.left + 10, Math.min(rect.right - 10, centerX + xOffset));
            const py = topY + Math.random() * 12;

            const roll = Math.random();
            // 0 = пушистый комочек снега, 1 = 6-лучевая снежинка, 2 = мелкая морозная пыль
            const kind = roll < 0.34 ? 0 : (roll < 0.66 ? 1 : 2);
            const size = kind === 0
                ? (2.6 + Math.random() * 3.0)
                : (kind === 1 ? (3.2 + Math.random() * 3.2) : (1.1 + Math.random() * 1.5));

            const initialVy = mode === 'burst'
                ? (0.9 + Math.random() * 2.1)
                : (0.45 + Math.random() * 1.35);

            particles.push({
                x: px,
                y: py,
                vx: (Math.random() - 0.5) * (mode === 'burst' ? 2.1 : 1.15),
                vy: initialVy,
                gravity: kind === 0 ? 0.042 : (kind === 1 ? 0.022 : 0.015),
                drag: kind === 0 ? 0.986 : 0.992,
                swayAmp: kind === 0 ? 0.22 : (0.45 + Math.random() * 0.55),
                swayFreq: 0.035 + Math.random() * 0.03,
                phase: Math.random() * Math.PI * 2,
                rot: Math.random() * Math.PI * 2,
                rotSpeed: (Math.random() - 0.5) * 0.06,
                size,
                kind,
                alpha: 0.78 + Math.random() * 0.22,
                life: 0,
                maxLife: 75 + Math.random() * 68,
                tint: Math.random() > 0.22 ? '255, 255, 255' : '226, 240, 255'
            });
        }

        if (!rafId) {
            rafId = requestAnimationFrame(tick);
        }
    }

    function drawCrystalFlake(x, y, r, rot, alpha, tint) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rot);
        ctx.strokeStyle = `rgba(${tint}, ${alpha})`;
        ctx.lineWidth = Math.max(0.8, r * 0.22);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let a = 0; a < 3; a++) {
            const ang = (a * Math.PI) / 3;
            const cx = Math.cos(ang) * r;
            const cy = Math.sin(ang) * r;
            ctx.moveTo(-cx, -cy);
            ctx.lineTo(cx, cy);
        }
        ctx.stroke();
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha * 0.85})`;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    function tick() {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

        for (let i = particles.length - 1; i >= 0; i--) {
            const p = particles[i];
            p.life++;
            if (p.life >= p.maxLife || p.y > window.innerHeight + 24) {
                particles.splice(i, 1);
                continue;
            }

            p.vy = Math.min(p.vy + p.gravity, p.kind === 0 ? 4.2 : 2.6);
            p.vx *= p.drag;
            p.phase += p.swayFreq;
            p.x += p.vx + Math.sin(p.phase) * p.swayAmp;
            p.y += p.vy;
            p.rot += p.rotSpeed;

            const t = p.life / p.maxLife;
            const fade = t < 0.12 ? (t / 0.12) : (t > 0.65 ? Math.max(0, (1 - t) / 0.35) : 1);
            const alpha = p.alpha * fade;

            if (p.kind === 1) {
                drawCrystalFlake(p.x, p.y, p.size, p.rot, alpha, p.tint);
            } else if (p.kind === 0) {
                const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size * 1.45);
                g.addColorStop(0, `rgba(${p.tint}, ${alpha})`);
                g.addColorStop(0.55, `rgba(230, 242, 255, ${alpha * 0.65})`);
                g.addColorStop(1, `rgba(230, 242, 255, 0)`);
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size * 1.45, 0, Math.PI * 2);
                ctx.fill();
            } else {
                ctx.fillStyle = `rgba(${p.tint}, ${alpha * 0.9})`;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        if (particles.length > 0) {
            rafId = requestAnimationFrame(tick);
        } else {
            rafId = null;
        }
    }

    // Автоматически добавляем снежную шапку любому элементу с [data-snow-banner], если её ещё нет
    function ensureSnowCaps() {
        document.querySelectorAll('[data-snow-banner]').forEach(banner => {
            if (!banner.querySelector(':scope > .hbu-snow-cap')) {
                banner.insertAdjacentHTML('afterbegin', renderSnowCapMarkup());
            }
        });
    }
    ensureSnowCaps();

    const observer = new MutationObserver(() => ensureSnowCaps());
    observer.observe(document.body, { childList: true, subtree: true });

    // Делегирование событий — работает на всех динамических экранах (Главная, Сезоны, Артисты, Календарь, Голосование, Спонсор)
    let currentHoveredBanner = null;

    document.addEventListener('pointerover', (e) => {
        const banner = e.target && e.target.closest ? e.target.closest('[data-snow-banner]') : null;
        if (banner && banner !== currentHoveredBanner) {
            currentHoveredBanner = banner;
            spawnSnowFromBanner(banner, e.clientX, 'enter');
        }
    }, { passive: true });

    document.addEventListener('pointerout', (e) => {
        if (!currentHoveredBanner) return;
        const related = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-snow-banner]') : null;
        if (related !== currentHoveredBanner) {
            currentHoveredBanner = null;
        }
    }, { passive: true });

    document.addEventListener('pointermove', (e) => {
        const banner = e.target && e.target.closest ? e.target.closest('[data-snow-banner]') : null;
        if (!banner) return;
        const now = performance.now();
        const prev = lastMoveTime.get(banner) || 0;
        if (now - prev < 95) return;
        lastMoveTime.set(banner, now);
        spawnSnowFromBanner(banner, e.clientX, 'hover');
    }, { passive: true });

    document.addEventListener('pointerdown', (e) => {
        const banner = e.target && e.target.closest ? e.target.closest('[data-snow-banner]') : null;
        if (!banner) return;
        spawnSnowFromBanner(banner, e.clientX, 'burst');
    }, { passive: true });
}
